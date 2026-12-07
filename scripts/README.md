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

## Требования

- Docker Engine с Compose plugin;
- доступ к Docker у пользователя, запускающего скрипт;
- заполненный `.env`;
- запущенный сервис `postgres_db` и существующий том медиа.

Перед восстановлением на production сделайте свежий backup текущего состояния,
если это возможно.
