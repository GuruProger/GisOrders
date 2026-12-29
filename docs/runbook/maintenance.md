# Runbook: обслуживание

Регулярные операции выполняются внутри production-контейнера backend. В образе
есть venv, поэтому используется `python`, а не `uv run`.

## Ежедневная очистка

### Истёкшие refresh-токены

```bash
docker compose -f docker-compose.prod.yml exec -T backend \
  python scripts/purge_refresh_tokens.py
```

Скрипт удаляет истёкшие refresh-токены. Запускайте раз в сутки.

### Неиспользуемые изображения

Сначала безопасная проверка без удаления:

```bash
docker compose -f docker-compose.prod.yml exec -T backend \
  python scripts/cleanup_media.py --dry-run
```

Затем удаление файлов старше 24 часов, на которые не ссылается ни один заказ:

```bash
docker compose -f docker-compose.prod.yml exec -T backend \
  python scripts/cleanup_media.py --min-age-hours 24
```

Порог `--min-age-hours` защищает свежие загрузки, которые ещё не успели
попасть в заказ. Не уменьшайте его без необходимости. Скрипт также удаляет
строки учёта `uploaded_images` для удалённых файлов, чтобы квота пользователя
(`MAX_UPLOAD_BYTES_PER_USER`) не оставалась занятой.

## IP-блоклист

Nginx на краю блокирует IP из geo-карты `$ip_blocked` (Tor exit nodes и
Spamhaus DROP). Список генерирует `scripts/update-ip-blocklists.sh` в
`${IP_BLOCKLIST_DIR:-data/ip-blocklists}/blocked-ips.conf`; каталог
смонтирован в `frontend` как `/etc/nginx/blocklists:ro`.

Ручное обновление из корня репозитория (нужны заполненный `.env` и
запущенный сервис `frontend`):

```bash
scripts/update-ip-blocklists.sh
IP_BLOCKLIST_FORCE_REFRESH=1 scripts/update-ip-blocklists.sh   # обновить источники, игнорируя кэш
IP_BLOCKLIST_SKIP_RELOAD=1 scripts/update-ip-blocklists.sh     # только сгенерировать файл, без nginx -t/reload
```

- Источники: Tor Project bulk exit list (IPv4, обновление раз в час) и
  Spamhaus DROP IPv4/IPv6 (не чаще раза в сутки — fair use, атрибуция
  «(c) The Spamhaus Project SLU» в шапке файла). Кэш —
  `data/ip-blocklists/cache/`.
- Если источник недоступен, используется кэш; без кэша скрипт завершается
  ошибкой. Невалидный IP/CIDR в `IP_BLOCKLIST_ALLOW` — тоже ошибка.
- `IP_BLOCKLIST_ALLOW` (IP/CIDR через пробел, читается из окружения или
  `.env`) исключает адреса из блокировки: добавляйте IP внешнего прокси и
  внешнего монитора `/health`.
- Если `nginx -t` или `nginx -s reload` не прошли, скрипт возвращает
  предыдущий `blocked-ips.conf` (или удаляет новый, если предыдущего не было),
  пытается перезагрузить nginx со старым файлом и завершается ошибкой. При
  неизменном списке перезагрузки нет.
- Просмотр результата и логов (скрипт пишет с префиксом `[ip-blocklists]`):

```bash
head -5 data/ip-blocklists/blocked-ips.conf
wc -l data/ip-blocklists/blocked-ips.conf
ls -l data/ip-blocklists/cache/
journalctl -u gisorders-update-ip-blocklists.service -n 50 --no-pager
```

## Расписание через cron

Пример для пользователя с доступом к Docker (путь замените на свой):

```cron
# Очистка истёкших refresh-токенов — каждый день в 03:40
40 3 * * * cd /opt/gisorders && docker compose -f docker-compose.prod.yml exec -T backend python scripts/purge_refresh_tokens.py >> /var/log/gisorders-maintenance.log 2>&1

# Очистка неиспользуемых изображений — каждый день в 04:10
10 4 * * * cd /opt/gisorders && docker compose -f docker-compose.prod.yml exec -T backend python scripts/cleanup_media.py --min-age-hours 24 >> /var/log/gisorders-maintenance.log 2>&1

# Резервная копия — каждый день в 03:15
15 3 * * * cd /opt/gisorders && BACKUP_DIR=/srv/backups/gisorders ./scripts/backup.sh >> /var/log/gisorders-backup.log 2>&1

# IP-блоклист (Tor + Spamhaus DROP) — ежечасно; лучше через systemd-таймер,
# но при использовании cron:
# 7 * * * * cd /opt/gisorders && ./scripts/update-ip-blocklists.sh >> /var/log/gisorders-ip-blocklist.log 2>&1
```

`docker compose exec` не требует TTY благодаря `-T`; это важно для cron.
Если Docker доступен только через sudo, используйте `sudo -n docker compose ...`
и настройте sudoers явно.

## Расписание через systemd

Готовые юниты и таймеры лежат в [`scripts/systemd/`](../../scripts/systemd/):

- `gisorders-purge-tokens.service` + `gisorders-purge-tokens.timer` — очистка
  истёкших refresh-токенов ежедневно в 03:40;
- `gisorders-cleanup-media.service` + `gisorders-cleanup-media.timer` — очистка
  неиспользуемых изображений ежедневно в 04:10;
- `gisorders-update-ip-blocklists.service` + `gisorders-update-ip-blocklists.timer`
  — обновление IP-блоклиста ежечасно (скрипт сам обновляет Tor раз в час,
  Spamhaus DROP — раз в сутки; таймер с `RandomizedDelaySec=5m` и
  `Persistent=true`).

Скопируйте файлы в `/etc/systemd/system/` и поправьте `WorkingDirectory=` в
`.service`-файлах под фактический каталог приложения (в шаблонах указан
`/opt/gisorders`):

```bash
sudo cp scripts/systemd/gisorders-*.service scripts/systemd/gisorders-*.timer /etc/systemd/system/
sudoedit /etc/systemd/system/gisorders-purge-tokens.service
sudoedit /etc/systemd/system/gisorders-cleanup-media.service
sudoedit /etc/systemd/system/gisorders-update-ip-blocklists.service
```

`--dry-run` поддерживается только в `cleanup_media.py`: перед первым включением
таймера очистки медиа выполните ручную проверку из раздела выше. У
`purge_refresh_tokens.py` `--dry-run` нет (токены удаляются сразу), поэтому
безопасная проверка для него — запуск
`sudo systemctl start gisorders-purge-tokens.service` и просмотр журнала
(`journalctl`).

Активация:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now gisorders-purge-tokens.timer
sudo systemctl enable --now gisorders-cleanup-media.timer
sudo systemctl enable --now gisorders-update-ip-blocklists.timer
systemctl list-timers 'gisorders-*'
```

Проверка ручного запуска и логов:

```bash
sudo systemctl start gisorders-purge-tokens.service
journalctl -u gisorders-purge-tokens.service -n 50 --no-pager
sudo systemctl start gisorders-update-ip-blocklists.service
journalctl -u gisorders-update-ip-blocklists.service -n 50 --no-pager
```

## Логи и диск

- Docker пишет логи контейнеров; настройте ротацию в `/etc/docker/daemon.json`
  (`log-driver`, `log-opts`) или используйте внешний сборщик.
- Следите за местом: `df -h`, `docker system df`.
- `docker system prune` безопасен только для остановленных контейнеров и
  неиспользуемых образов; **не** запускайте `--volumes`, пока не сделали
  backup.
- Проверяйте размер `media_data` и каталога `backups`.

## Обновления и миграции

- Миграции применяются автоматически при старте backend
  (`alembic upgrade head` в entrypoint).
- Перед обновлением сделайте backup и проверьте `docker compose ... ps`.
- После обновления проверьте `/health` и логи backend.
- Не запускайте `alembic downgrade` на production без backup и согласования.

## Ежемесячно

- Восстановить backup на staging и убедиться, что он рабочий.
- Проверить свободное место и срок хранения логов/бэкапов.
- Проверить, что cron/systemd-таймеры действительно выполнялись.
- Просмотреть предупреждения в логах (ошибки push, Redis, БД).
