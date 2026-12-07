#!/usr/bin/env bash
#
# Восстановление production-контура GisOrders из резервной копии.
#
# Использование:
#   scripts/restore.sh backups/20261208T120000Z
#   scripts/restore.sh /srv/backups/gisorders/20261208T120000Z --yes
#
# ВНИМАНИЕ: перезаписывает текущую БД и содержимое тома media_data.
# Скрипт останавливает backend, выполняет pg_restore --clean --if-exists,
# восстанавливает медиа и запускает backend обратно.

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-.env}"

log() {
	printf '[restore] %s\n' "$*"
}

die() {
	printf '[restore] Ошибка: %s\n' "$*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Использование: scripts/restore.sh <каталог-backup> [--yes]

  <каталог-backup>  каталог, созданный scripts/backup.sh
                    (содержит db.dump и media.tar.gz)
  --yes, -y         не спрашивать подтверждение
EOF
}

backup_path=""
assume_yes=0

for arg in "$@"; do
	case "$arg" in
		--yes | -y)
			assume_yes=1
			;;
		-h | --help)
			usage
			exit 0
			;;
		-*)
			printf '[restore] Неизвестный аргумент: %s\n' "$arg" >&2
			usage >&2
			exit 2
			;;
		*)
			if [[ -n "$backup_path" ]]; then
				printf '[restore] Указано больше одного каталога\n' >&2
				usage >&2
				exit 2
			fi
			backup_path="$arg"
			;;
	esac
done

if [[ -z "$backup_path" ]]; then
	usage >&2
	exit 2
fi

if [[ "$backup_path" != /* ]]; then
	backup_path="$ROOT_DIR/$backup_path"
fi

if [[ ! -d "$backup_path" ]]; then
	die "каталог $backup_path не найден"
fi

db_dump="$backup_path/db.dump"
media_archive="$backup_path/media.tar.gz"

[[ -s "$db_dump" ]] || die "не найден или пуст $db_dump"
[[ -s "$media_archive" ]] || die "не найден или пуст $media_archive"

if [[ ! -f "$COMPOSE_FILE" ]]; then
	die "не найден compose-файл $COMPOSE_FILE"
fi

if [[ ! -f "$ENV_FILE" ]]; then
	die "не найден $ENV_FILE"
fi

# shellcheck disable=SC1090
set -a
. "$ENV_FILE"
set +a

: "${POSTGRES_DB:?POSTGRES_DB не задан в $ENV_FILE}"
: "${POSTGRES_USER:?POSTGRES_USER не задан в $ENV_FILE}"

project_name="${COMPOSE_PROJECT_NAME:-$(basename "$ROOT_DIR" | tr '[:upper:]' '[:lower:]')}"
media_volume="${MEDIA_VOLUME:-${project_name}_media_data}"

if ! docker volume inspect "$media_volume" >/dev/null 2>&1; then
	die "том $media_volume не найден. Укажите MEDIA_VOLUME или проверьте: docker volume ls | grep media"
fi

log "Проверяю читаемость дампа и архива..."
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres_db \
	pg_restore --list < "$db_dump" >/dev/null
docker run --rm \
	-v "${backup_path}:/backup:ro" \
	alpine:3 \
	tar -tzf /backup/media.tar.gz >/dev/null

log "Будет восстановлено:"
log "  БД: $POSTGRES_DB (пользователь $POSTGRES_USER)"
log "  медиа: том $media_volume"
log "  источник: $backup_path"

if [[ "$assume_yes" -ne 1 ]]; then
	printf "Текущие данные будут перезаписаны. Введите 'yes' для продолжения: "
	read -r answer
	if [[ "$answer" != "yes" ]]; then
		log "Отменено."
		exit 1
	fi
fi

backend_stopped=0
restore_ok=0

cleanup() {
	local status=$?
	if [[ "$backend_stopped" -eq 1 ]]; then
		if [[ "$restore_ok" -eq 1 ]]; then
			log "Запускаю backend..."
			docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d backend || true
		else
			log "Восстановление не завершено; backend оставлен остановленным."
			log "Разберитесь с ошибкой и запустите: docker compose -f $COMPOSE_FILE up -d backend"
		fi
	fi
	exit "$status"
}
trap cleanup EXIT

log "Останавливаю backend..."
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" stop backend
backend_stopped=1

log "Восстанавливаю Postgres (pg_restore --clean --if-exists --no-owner)..."
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres_db \
	pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
	--clean --if-exists --no-owner < "$db_dump"

log "Восстанавливаю медиа в том $media_volume..."
docker run --rm \
	-v "${media_volume}:/media" \
	-v "${backup_path}:/backup:ro" \
	alpine:3 \
	sh -euc 'find /media -mindepth 1 -delete && tar -xzf /backup/media.tar.gz -C /media'

restore_ok=1
log "Готово. Backend будет запущен при выходе."
log "После старта проверьте: curl -fsS http://127.0.0.1:\${BACKEND_PORT:-8000}/health"
