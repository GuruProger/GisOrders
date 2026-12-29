#!/usr/bin/env bash
#
# Обновление nginx IP-блоклиста: Tor exit-ноды + Spamhaus DROP (IPv4/IPv6).
# Генерирует geo-карту для nginx-map.conf (`$ip_blocked`) в
# ${IP_BLOCKLIST_DIR:-data/ip-blocklists}/blocked-ips.conf и перезагружает
# nginx во frontend-контейнере, только если список изменился.
#
# Использование:
#   scripts/update-ip-blocklists.sh
#   IP_BLOCKLIST_ALLOW="203.0.113.10 198.51.100.0/24" scripts/update-ip-blocklists.sh
#   IP_BLOCKLIST_SKIP_RELOAD=1 scripts/update-ip-blocklists.sh  # только сгенерировать
#
# Настройки читаются из переменных окружения, затем из .env (ENV_FILE):
#   IP_BLOCKLIST_DIR, IP_BLOCKLIST_ALLOW.
# Источники можно переопределить через TOR_EXIT_URL,
# SPAMHAUS_DROP_V4_URL, SPAMHAUS_DROP_V6_URL (по умолчанию официальные).
# Кэш источников: ${IP_BLOCKLIST_DIR}/cache; Tor обновляется раз в час,
# Spamhaus DROP — раз в сутки (требование fair use Spamhaus).

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-.env}"

log() {
	printf '[ip-blocklists] %s\n' "$*"
}

warn() {
	printf '[ip-blocklists] Предупреждение: %s\n' "$*" >&2
}

die() {
	printf '[ip-blocklists] Ошибка: %s\n' "$*" >&2
	exit 1
}

env_file_value() {
	local name="$1" line value
	[[ -f "$ENV_FILE" ]] || return 0
	line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${name}=" "$ENV_FILE" | tail -n 1 || true)"
	[[ -n "$line" ]] || return 0
	value="${line#*=}"
	value="${value%$'\r'}"
	if [[ "$value" == \"*\" && "$value" == *\" ]]; then
		value="${value:1:${#value}-2}"
	elif [[ "$value" == \'*\' && "$value" == *\' ]]; then
		value="${value:1:${#value}-2}"
	fi
	printf '%s' "$value"
}

TOR_EXIT_URL="${TOR_EXIT_URL:-https://check.torproject.org/torbulkexitlist}"
SPAMHAUS_DROP_V4_URL="${SPAMHAUS_DROP_V4_URL:-https://www.spamhaus.org/drop/drop.txt}"
SPAMHAUS_DROP_V6_URL="${SPAMHAUS_DROP_V6_URL:-https://www.spamhaus.org/drop/dropv6.txt}"
TOR_REFRESH_SECONDS="${TOR_REFRESH_SECONDS:-3600}"
SPAMHAUS_REFRESH_SECONDS="${SPAMHAUS_REFRESH_SECONDS:-86400}"

blocklist_dir_value="${IP_BLOCKLIST_DIR:-$(env_file_value IP_BLOCKLIST_DIR)}"
BLOCKLIST_DIR="${blocklist_dir_value:-$ROOT_DIR/data/ip-blocklists}"
if [[ "$BLOCKLIST_DIR" != /* ]]; then
	BLOCKLIST_DIR="$ROOT_DIR/$BLOCKLIST_DIR"
fi
CACHE_DIR="$BLOCKLIST_DIR/cache"
OUTPUT_FILE="$BLOCKLIST_DIR/blocked-ips.conf"

IP_ALLOW="${IP_BLOCKLIST_ALLOW:-$(env_file_value IP_BLOCKLIST_ALLOW)}"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/gisorders-ip-blocklist.XXXXXX")"
cleanup() {
	rm -rf "$TMP_DIR"
}
trap cleanup EXIT

mkdir -p "$BLOCKLIST_DIR" "$CACHE_DIR"

fetch_url() {
	local url="$1" dest="$2" tmp="${2}.tmp.$$"
	if curl -fsSL \
		--proto '=https,http,file' \
		--proto-redir '=https,http' \
		--connect-timeout 10 \
		--max-time 60 \
		--retry 2 \
		--retry-delay 3 \
		--max-filesize 5242880 \
		-A 'GisOrders-IPBlocklistUpdater/1.0' \
		-o "$tmp" \
		"$url" && [[ -s "$tmp" ]]; then
		mv -f "$tmp" "$dest"
		return 0
	fi
	rm -f "$tmp"
	return 1
}

is_cache_fresh() {
	local file="$1" max_age="$2" now mtime age
	[[ -s "$file" ]] || return 1
	now="$(date +%s)"
	mtime="$(stat -c %Y "$file" 2>/dev/null || printf '0')"
	age=$((now - mtime))
	((age >= 0 && age < max_age))
}

refresh_source() {
	local label="$1" url="$2" dest="$3" max_age="$4"
	if [[ "${IP_BLOCKLIST_FORCE_REFRESH:-0}" != "1" ]] && is_cache_fresh "$dest" "$max_age"; then
		return 0
	fi
	if fetch_url "$url" "$dest"; then
		log "обновлён источник: $label"
	elif [[ -s "$dest" ]]; then
		warn "не удалось обновить $label — используется кэш"
	else
		die "не удалось получить $label и кэш отсутствует"
	fi
}

# Строгий фильтр IPv4 (список Tor: по одному адресу на строку).
filter_ipv4() {
	awk '
		{
			line = $0
			sub(/\r$/, "", line)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
			if (line == "" || line ~ /^#/) next
			if (line !~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) next
			n = split(line, o, ".")
			if (n != 4) next
			ok = 1
			for (i = 1; i <= 4; i++) {
				if (length(o[i]) > 1 && substr(o[i], 1, 1) == "0") { ok = 0; break }
				if ((o[i] + 0) > 255) { ok = 0; break }
			}
			if (ok) print line
		}
	'
}

# Фильтр IP/CIDR из Spamhaus DROP (строки «CIDR ; SBL...» и комментарии «; ...»).
# Печатает только валидные IPv4/IPv6 адреса и сети, без комментариев.
filter_ip_or_cidr() {
	awk '
		function valid_v4(s, o, n, i) {
			if (s !~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) return 0
			n = split(s, o, ".")
			if (n != 4) return 0
			for (i = 1; i <= 4; i++) {
				if (length(o[i]) > 1 && substr(o[i], 1, 1) == "0") return 0
				if ((o[i] + 0) > 255) return 0
			}
			return 1
		}
		function valid_v6(s, parts) {
			if (s !~ /^[0-9a-fA-F:]+$/) return 0
			if (index(s, ":") == 0) return 0
			if (index(s, ":::") > 0) return 0
			if (split(s, parts, "::") > 2) return 0
			return 1
		}
		{
			line = $0
			sub(/\r$/, "", line)
			sub(/[[:space:]]*;.*/, "", line)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
			if (line == "") next
			addr = line
			prefix = ""
			slash = index(line, "/")
			if (slash > 0) {
				addr = substr(line, 1, slash - 1)
				prefix = substr(line, slash + 1)
				if (prefix !~ /^[0-9]+$/ || length(prefix) > 3) next
			}
			if (index(addr, ":") > 0) {
				if (!valid_v6(addr)) next
				if (prefix != "" && (prefix + 0) > 128) next
			} else {
				if (!valid_v4(addr)) next
				if (prefix != "" && (prefix + 0) > 32) next
			}
			print line
		}
	'
}

reload_nginx() {
	if [[ "${IP_BLOCKLIST_SKIP_RELOAD:-0}" == "1" ]]; then
		log "перезагрузка nginx пропущена (IP_BLOCKLIST_SKIP_RELOAD=1)"
		return 0
	fi
	if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T frontend nginx -t -q; then
		warn "nginx -t во frontend не прошёл"
		return 1
	fi
	if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T frontend nginx -s reload; then
		warn "не удалось перезагрузить nginx"
		return 1
	fi
}

refresh_source "Tor exit list" "$TOR_EXIT_URL" "$CACHE_DIR/tor-exits.txt" "$TOR_REFRESH_SECONDS"
refresh_source "Spamhaus DROP IPv4" "$SPAMHAUS_DROP_V4_URL" "$CACHE_DIR/spamhaus-drop-v4.txt" "$SPAMHAUS_REFRESH_SECONDS"
refresh_source "Spamhaus DROP IPv6" "$SPAMHAUS_DROP_V6_URL" "$CACHE_DIR/spamhaus-drop-v6.txt" "$SPAMHAUS_REFRESH_SECONDS"

filter_ipv4 < "$CACHE_DIR/tor-exits.txt" > "$TMP_DIR/tor.valid"
[[ -s "$TMP_DIR/tor.valid" ]] || die "в списке Tor нет валидных IPv4-адресов"

filter_ip_or_cidr < "$CACHE_DIR/spamhaus-drop-v4.txt" > "$TMP_DIR/drop4.valid"
filter_ip_or_cidr < "$CACHE_DIR/spamhaus-drop-v6.txt" > "$TMP_DIR/drop6.valid"
cat "$TMP_DIR/drop4.valid" "$TMP_DIR/drop6.valid" > "$TMP_DIR/spamhaus.valid"
[[ -s "$TMP_DIR/spamhaus.valid" ]] || die "в Spamhaus DROP нет валидных IP/CIDR"

{
	awk '{ print $1 " 1" }' "$TMP_DIR/tor.valid"
	awk '{ print $1 " 1" }' "$TMP_DIR/spamhaus.valid"
} > "$TMP_DIR/deny.entries"

: > "$TMP_DIR/allow.entries"
for entry in ${IP_ALLOW:-}; do
	valid_entry="$(printf '%s\n' "$entry" | filter_ip_or_cidr)"
	if [[ -z "$valid_entry" ]]; then
		die "некорректный IP/CIDR в IP_BLOCKLIST_ALLOW: $entry"
	fi
	printf '%s 0\n' "$entry" >> "$TMP_DIR/allow.entries"
done

# Allowlist обрабатывается последним и перекрывает точные совпадения; для
# вложенных сетей nginx geo выбирает наиболее специфичное совпадение.
awk '
	NR == FNR { entries[$1] = $2; next }
	{ entries[$1] = $2 }
	END {
		for (key in entries) printf "%s %s;\n", key, entries[key]
	}
' "$TMP_DIR/deny.entries" "$TMP_DIR/allow.entries" | LC_ALL=C sort > "$TMP_DIR/entries.conf"

entries_count="$(awk 'END { print NR }' "$TMP_DIR/entries.conf")"

{
	printf '%s\n' '# Generated by scripts/update-ip-blocklists.sh. Do not edit.'
	printf '%s\n' '# Sources: Tor Project bulk exit list, Spamhaus DROP (c) The Spamhaus Project SLU.'
	cat "$TMP_DIR/entries.conf"
} > "$TMP_DIR/blocked-ips.conf"

if [[ -f "$OUTPUT_FILE" ]] && cmp -s "$TMP_DIR/blocked-ips.conf" "$OUTPUT_FILE"; then
	log "список не изменился: $entries_count записей"
	exit 0
fi

backup=""
if [[ -f "$OUTPUT_FILE" ]]; then
	backup="$TMP_DIR/previous.conf"
	cp -p "$OUTPUT_FILE" "$backup"
fi

chmod 0644 "$TMP_DIR/blocked-ips.conf"
mv -f "$TMP_DIR/blocked-ips.conf" "$OUTPUT_FILE"

if ! reload_nginx; then
	warn "nginx не принял обновлённый список — возвращаю предыдущий"
	if [[ -n "$backup" && -f "$backup" ]]; then
		mv -f "$backup" "$OUTPUT_FILE"
		reload_nginx >/dev/null 2>&1 || true
	else
		rm -f "$OUTPUT_FILE"
	fi
	exit 1
fi

log "обновлено: $entries_count записей (Tor exit nodes + Spamhaus DROP)"
