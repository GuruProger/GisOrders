# Runbook: резервное копирование и восстановление

Бэкапятся два тома:

- `postgres_data` — база PostGIS (логический дамп через `pg_dump`);
- `media_data` — загруженные изображения (tar-архив).

Redis не архивируется: там лимиты и pub/sub, данные не являются источником
истины. После восстановления лимиты просто начнутся заново.

## Скрипты

- `scripts/backup.sh` — дамп БД + архив медиа в каталог `backups/<timestamp>/`.
- `scripts/restore.sh` — восстановление из такого каталога.

Скрипты читают `.env` из корня репозитория. Пароли в команды не хардкодятся:
`pg_dump`/`pg_restore` работают внутри контейнера `postgres_db`.

### Имя тома media

По умолчанию скрипт использует `<project>_media_data` (обычно
`gisorders_media_data`). Проверьте фактическое имя:

```bash
docker volume ls | grep media
```

Если имя другое, задайте его в `.env` или при запуске:

```bash
MEDIA_VOLUME=myproject_media_data scripts/backup.sh
```

`COMPOSE_PROJECT_NAME` также учитывается при вычислении имени по умолчанию.

## Создание копии

```bash
scripts/backup.sh
```

Результат:

```
backups/20261208T120000Z/
├── db.dump          # pg_dump --format=custom
├── media.tar.gz     # содержимое media_data
└── manifest.txt     # дата, БД, имя тома (без секретов)
```

Каталог вывода настраивается через `BACKUP_DIR`:

```bash
BACKUP_DIR=/srv/backups/gisorders scripts/backup.sh
```

Скрипт завершается с ошибкой, если нет `.env`, контейнера `postgres_db`,
тома media или если дамп/архив пустые.

### Расписание

Ежедневный запуск в 03:15 через cron:

```cron
15 3 * * * cd /opt/gisorders && BACKUP_DIR=/srv/backups/gisorders ./scripts/backup.sh >> /var/log/gisorders-backup.log 2>&1
```

Держите минимум одну копию вне сервера (`rsync`/S3/объектное хранилище).
Проверяйте возраст последней копии и свободное место.

## Восстановление

**Внимание:** восстановление перезаписывает текущую БД и медиа. Сначала
остановите запись, предупредите пользователей и сделайте свежий backup
текущего состояния, если это возможно.

```bash
scripts/restore.sh backups/20261208T120000Z
```

Скрипт:

1. требует подтверждение (`yes`) или флаг `--yes`;
2. останавливает `backend`;
3. выполняет `pg_restore --clean --if-exists --no-owner`;
4. очищает `media_data` и распаковывает архив;
5. запускает `backend` обратно.

Неинтерактивный запуск:

```bash
scripts/restore.sh backups/20261208T120000Z --yes
```

После восстановления:

```bash
docker compose -f docker-compose.prod.yml ps
curl -fsS "http://127.0.0.1:${FRONTEND_PORT:-8080}/health"
docker compose -f docker-compose.prod.yml logs --tail=100 backend
```

Проверьте вход, список заказов и отображение изображений. Если restore
завершился ошибкой, backend остаётся остановленным: разберитесь с причиной
(несовместимая версия, повреждённый дамп, нет прав) и повторите.

## Регулярная проверка

Раз в месяц восстанавливайте копию на staging или отдельной БД. Непроверенный
backup считается отсутствующим. Храните несколько поколений копий с учётом
срока хранения персональных данных.
