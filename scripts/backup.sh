#!/usr/bin/env bash
#
# Резервная копия production-контура GisOrders.
# Создаёт каталог backups/<UTC timestamp>/ с дампом БД и архивом медиа.
#
# Использование:
#   scripts/backup.sh
#   BACKUP_DIR=/srv/backups/gisorders scripts/backup.sh
#   MEDIA_VOLUME=myproject_media_data scripts/backup.sh
#
# Настройки читаются из .env в корне репозитория, переменные окружения
# (BACKUP_DIR, MEDIA_VOLUME, COMPOSE_FILE, ENV_FILE) имеют приоритет.

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-.env}"

log() {
	printf '[backup] %s\n' "$*"
}

die() {
	printf '[backup] Ошибка: %s\n' "$*" >&2
	exit 1
}

if [[ ! -f "$COMPOSE_FILE" ]]; then
	die "не найден compose-файл $COMPOSE_FILE"
fi

if [[ ! -f "$ENV_FILE" ]]; then
	die "не найден $ENV_FILE; скопируйте .env.example и заполните переменные"
fi

# shellcheck disable=SC1090
set -a
. "$ENV_FILE"
set +a

: "${POSTGRES_DB:?POSTGRES_DB не задан в $ENV_FILE}"
: "${POSTGRES_USER:?POSTGRES_USER не задан в $ENV_FILE}"

project_name="${COMPOSE_PROJECT_NAME:-$(basename "$ROOT_DIR" | tr '[:upper:]' '[:lower:]')}"
media_volume="${MEDIA_VOLUME:-${project_name}_media_data}"
backup_dir="${BACKUP_DIR:-backups}"

# Приводим относительный путь к абсолютному до смены каталога в контейнере.
if [[ "$backup_dir" != /* ]]; then
	backup_dir="$ROOT_DIR/$backup_dir"
fi

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
destination="$backup_dir/$timestamp"
partial="$backup_dir/.partial-$timestamp-$$"

if [[ -e "$destination" ]]; then
	die "каталог $destination уже существует"
fi

cleanup_partial() {
	local status=$?
	if [[ -d "$partial" ]]; then
		rm -rf "$partial"
	fi
	exit "$status"
}
trap cleanup_partial EXIT

mkdir -p "$backup_dir"
mkdir "$partial"

if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps --status running --services 2>/dev/null \
	| grep -qx 'postgres_db'; then
	die "сервис postgres_db не запущен. Проверьте: docker compose -f $COMPOSE_FILE ps"
fi

if ! docker volume inspect "$media_volume" >/dev/null 2>&1; then
	die "том $media_volume не найден. Укажите MEDIA_VOLUME или проверьте: docker volume ls | grep media"
fi

log "База: $POSTGRES_DB, пользователь: $POSTGRES_USER"
log "Дамп Postgres -> $destination/db.dump"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres_db \
	pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner \
	> "$partial/db.dump"

if [[ ! -s "$partial/db.dump" ]]; then
	die "pg_dump создал пустой файл"
fi

log "Архив тома $media_volume -> $destination/media.tar.gz"
# Запускаем от текущего пользователя, чтобы файл архива принадлежал ему на хосте.
docker run --rm \
	--user "$(id -u):$(id -g)" \
	-v "${media_volume}:/media:ro" \
	-v "${partial}:/backup" \
	alpine:3 \
	tar -czf /backup/media.tar.gz -C /media .

if [[ ! -s "$partial/media.tar.gz" ]]; then
	die "архив медиа пустой или не создан"
fi

{
	printf 'created_at=%s\n' "$timestamp"
	printf 'postgres_db=%s\n' "$POSTGRES_DB"
	printf 'postgres_user=%s\n' "$POSTGRES_USER"
	printf 'media_volume=%s\n' "$media_volume"
} > "$partial/manifest.txt"

mv "$partial" "$destination"
trap - EXIT

log "Готово: $destination"
du -h "$destination/db.dump" "$destination/media.tar.gz"
log "Скопируйте каталог за пределы сервера, если это ещё не настроено."
