# scripts

Операционные скрипты для production-контура. Запускать из корня репозитория;
скрипты сами читают `.env`.

## backup.sh

Создаёт резервную копию:

- `db.dump` — `pg_dump --format=custom` из сервиса `postgres_db`;
- `media.tar.gz` — архив тома `media_data`;
- `manifest.txt` — дата и имена (без секретов).

```bash
scripts/backup.sh
BACKUP_DIR=/srv/backups/gisorders scripts/backup.sh
```

Каталог по умолчанию — `backups/<UTC timestamp>/` (игнорируется git).
Имя тома медиа по умолчанию — `<project>_media_data`, обычно
`gisorders_media_data`. Если фактическое имя другое, проверьте:

```bash
docker volume ls | grep media
MEDIA_VOLUME=myproject_media_data scripts/backup.sh
```

`COMPOSE_FILE` и `ENV_FILE` можно переопределить переменными окружения.

## restore.sh

Восстанавливает БД и медиа из каталога, созданного `backup.sh`:

```bash
scripts/restore.sh backups/20261208T120000Z
scripts/restore.sh backups/20261208T120000Z --yes
```

Скрипт требует подтверждение (кроме `--yes`), останавливает backend,
выполняет `pg_restore --clean --if-exists --no-owner`, очищает и распаковывает
том медиа, затем запускает backend. При ошибке backend остаётся остановленным —
смотрите сообщение и [`docs/runbook/backup-restore.md`](../docs/runbook/backup-restore.md).

## update-ip-blocklists.sh

Обновляет nginx-блоклист IP и генерирует
`${IP_BLOCKLIST_DIR:-data/ip-blocklists}/blocked-ips.conf` (строки
`<ip|cidr> 1;`, адреса из allowlist — `<entry> 0;`). Каталог монтируется в
`frontend` как `/etc/nginx/blocklists:ro` и подключается в
`frontend/nginx-map.conf` (`geo $ip_blocked`).

- Источники: Tor Project bulk exit list (только IPv4, обновление раз в час) и
  Spamhaus DROP IPv4/IPv6 (не чаще раза в сутки — fair use Spamhaus; атрибуция
  «(c) The Spamhaus Project SLU» остаётся в шапке файла). Кэш источников —
  `${IP_BLOCKLIST_DIR}/cache`; при ошибке скачивания используется кэш, без
  кэша скрипт завершается ошибкой.
- `IP_BLOCKLIST_DIR` и `IP_BLOCKLIST_ALLOW` читаются из окружения или `.env`
  (`ENV_FILE`). `IP_BLOCKLIST_ALLOW` — IP/CIDR через пробел, которые не
  блокируются (например, IP внешнего прокси или монитора `/health`);
  невалидное значение — ошибка.
- Новый список применяется только при изменении файла: скрипт проверяет
  `nginx -t -q` и делает `nginx -s reload` в контейнере `frontend` через
  `docker compose`; при ошибке возвращает предыдущий `blocked-ips.conf` и
  перезагружает nginx с ним. Для этого нужны заполненный `.env` и запущенный
  сервис `frontend`.
- Переопределения: `TOR_EXIT_URL`, `SPAMHAUS_DROP_V4_URL`,
  `SPAMHAUS_DROP_V6_URL`, `TOR_REFRESH_SECONDS` (3600),
  `SPAMHAUS_REFRESH_SECONDS` (86400), `IP_BLOCKLIST_FORCE_REFRESH=1` (обновить
  источники, игнорируя кэш), `IP_BLOCKLIST_SKIP_RELOAD=1` (только
  сгенерировать файл), `COMPOSE_FILE` (`docker-compose.prod.yml`), `ENV_FILE`
  (`.env`).
- В production запускается по systemd-таймеру
  `scripts/systemd/gisorders-update-ip-blocklists.timer` (ежечасно); ручной
  запуск, логи и откат — в
  [`docs/runbook/maintenance.md`](../docs/runbook/maintenance.md#ip-блоклист).

```bash
scripts/update-ip-blocklists.sh
IP_BLOCKLIST_SKIP_RELOAD=1 scripts/update-ip-blocklists.sh
IP_BLOCKLIST_FORCE_REFRESH=1 scripts/update-ip-blocklists.sh
```

## Требования

- Docker Engine с Compose plugin;
- доступ к Docker у пользователя, запускающего скрипт;
- заполненный `.env`;
- запущенный сервис `postgres_db` и существующий том медиа — для
  `backup.sh`/`restore.sh`;
- запущенный сервис `frontend` и исходящий HTTPS к источникам Tor/Spamhaus —
  для `update-ip-blocklists.sh` (при `IP_BLOCKLIST_SKIP_RELOAD=1` сервис
  `frontend` не нужен).

Перед восстановлением на production сделайте свежий backup текущего состояния,
если это возможно.
