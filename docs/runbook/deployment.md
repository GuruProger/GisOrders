# Runbook: развёртывание

Практические шаги для production-контура на Docker Compose. Стек: PostGIS,
Redis, FastAPI backend (2 воркера uvicorn), nginx + собранный React SPA.

## Предварительные требования

- Linux-сервер с Docker Engine и Compose plugin (`docker compose version`).
- Git и доступ к репозиторию.
- Свободный порт `FRONTEND_PORT` (по умолчанию 8080). Backend порт наружу не
  публикует и доступен только внутри сети `gis-network`; весь трафик идёт
  через nginx.
- Достаточно места под тома `postgres_data`, `redis_data`, `media_data` и
  каталог резервных копий.

## Переменные окружения

```bash
cp .env.example .env
```

Заполните как минимум:

- `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` — БД и пароль;
- `JWT_SECRET_KEY` — случайная строка не короче 32 символов
  (`openssl rand -hex 32`);
- `MEDIA_SIGNING_KEY` — отдельный ключ HMAC для ссылок на `/media` (без него
  используется `JWT_SECRET_KEY`; его ротация инвалидирует выданные ссылки) и
  `MEDIA_URL_TTL_SECONDS` — срок их жизни, по умолчанию 86400;
- Web Push (VAPID): сгенерируйте пару ключей и пропишите в корневой `.env`
  `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, а также
  `VITE_VAPID_PUBLIC_KEY` — тот же публичный ключ (см. ниже);
- `FRONTEND_PORT`, если стандартный порт 8080 занят. `BACKEND_PORT` нужен
  только dev-compose/локальному запуску: production backend не публикует.
- `IP_BLOCKLIST_DIR` (по умолчанию `./data/ip-blocklists`) и, при
  необходимости, `IP_BLOCKLIST_ALLOW` — IP/CIDR через пробел, которые не
  блокируются (например, IP внешнего прокси и внешнего монитора `/health`).
  Это хост-переменные nginx-блоклиста, а не `Settings` backend; см. «IP-блоклист»
  в [`../operations.md`](../operations.md#ip-блоклист-tor-exit-nodes--spamhaus-drop).

### Web Push (VAPID)

```bash
cd backend
uv run python scripts/generate_vapid_keys.py
```

Скрипт печатает `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` и
`VITE_VAPID_PUBLIC_KEY`. Скопируйте все три значения в **корневой** `.env`
рядом с `docker-compose.prod.yml`:

```dotenv
VAPID_PUBLIC_KEY=<публичный ключ из вывода>
VAPID_PRIVATE_KEY=<приватный ключ из вывода>
VAPID_SUBJECT=mailto:admin@example.com
VITE_VAPID_PUBLIC_KEY=<тот же публичный ключ, что VAPID_PUBLIC_KEY>
```

Требования и ограничения:

- `VAPID_PUBLIC_KEY` и `VAPID_PRIVATE_KEY` задаются только парой — иначе
  backend не стартует. `VITE_VAPID_PUBLIC_KEY` обязан совпадать с
  `VAPID_PUBLIC_KEY` и быть из той же пары, что `VAPID_PRIVATE_KEY`.
- `VITE_VAPID_PUBLIC_KEY` вшивается в фронтенд при сборке. В production
  compose он передаётся как build-arg именно из корневого `.env`
  (`docker-compose.prod.yml`), поэтому указывайте его в корневом `.env` до
  `docker compose -f docker-compose.prod.yml up -d --build`.
  `frontend/.env.local` нужен только для локальной разработки и в образ не
  попадает.
- Web Push и service worker работают только по HTTPS; снаружи должен быть
  настроен TLS-прокси (см. `X-Forwarded-Proto` ниже).
- После изменения любого из ключей пересоберите frontend:
  `docker compose -f docker-compose.prod.yml up -d --build frontend`
  (или весь стек). Смена ключей инвалидирует старые браузерные подписки —
  пользователям придётся включить уведомления заново.

`.env` не коммитится. В production compose `DB_URL` собирается из
`POSTGRES_*` и указывает на сервис `postgres_db`, поэтому локальный `DB_URL`
из `.env.example` для контейнера не используется.

## Первый запуск

```bash
git clone git@github.com:GuruProger/GisOrders.git
cd GisOrders
cp .env.example .env
# отредактировать .env
# Обязательно для production:
#   CORS_ORIGINS=["https://<публичный-домен-UI>"] — явный список без "*",
#   иначе backend не стартует (APP_ENV=production задан в compose).
#   Refresh-cookie требует HTTPS; при UI и API на разных поддоменах задайте
#   REFRESH_COOKIE_DOMAIN, а внешний прокси должен передавать X-Forwarded-Proto.
#   VAPID_* и VITE_VAPID_PUBLIC_KEY (тот же публичный ключ) — в этом же .env.
mkdir -p data/ip-blocklists
docker compose -f docker-compose.prod.yml up -d --build
scripts/update-ip-blocklists.sh
```

Проверка:

```bash
docker compose -f docker-compose.prod.yml ps
curl -fsS "http://127.0.0.1:${FRONTEND_PORT:-8080}/health"
curl -fsSI "http://127.0.0.1:${FRONTEND_PORT:-8080}/"
docker compose -f docker-compose.prod.yml logs --tail=100 backend
head -5 data/ip-blocklists/blocked-ips.conf
```

Включите таймер обновления блоклиста (юниты из `scripts/systemd/`, см.
[`maintenance.md`](maintenance.md#расписание-через-systemd)):

```bash
sudo cp scripts/systemd/gisorders-update-ip-blocklists.service \
  scripts/systemd/gisorders-update-ip-blocklists.timer /etc/systemd/system/
sudoedit /etc/systemd/system/gisorders-update-ip-blocklists.service
sudo systemctl daemon-reload
sudo systemctl enable --now gisorders-update-ip-blocklists.timer
```

С адреса из `blocked-ips.conf` (Tor exit или диапазон Spamhaus DROP) nginx
должен вернуть `403` с JSON `{"detail":"Доступ с вашего IP ограничен","error_code":"ip_blocked"}`;
обычные клиенты получают `200` на `/health`.

Миграции выполняются автоматически: entrypoint backend запускает
`alembic upgrade head` до старта uvicorn. Если контейнер перезапускается,
смотрите логи backend — вероятна ошибка миграции или подключения к БД.

Frontend в production раздаётся nginx и проксирует `/api/`, `/media/` и
`/health` на backend. Backend не публикует порт: он доступен только внутри
сети `gis-network`, весь внешний трафик идёт через nginx. nginx перезаписывает
`X-Forwarded-For` значением `$remote_addr`, а backend доверяет proxy-заголовкам
только со статического адреса nginx (`172.28.0.10`), поэтому клиент не может
подделать IP для rate limiting.

nginx скрывает версию (`server_tokens off`) и задаёт явные таймауты
проксирования: `proxy_connect_timeout 5s`, `proxy_read_timeout`/`proxy_send_timeout`
30s для HTTP-локаций и 3600s для WebSocket-чатов. Дополнительно nginx ограничивает
частоту и число соединений по IP через `limit_req`/`limit_conn` (зоны `api_req`,
`api_conn`, `ws_req`, `media_req` в `nginx-map.conf`) и возвращает `429` с
JSON-телом в формате приложения (`error_code: rate_limited`) и `Retry-After: 1`;
список зон и burst — в [`../operations.md`](../operations.md). Лимит тела
`client_max_body_size 10m` совпадает с backend `MAX_REQUEST_BODY_BYTES`;
превышение на краю nginx возвращает JSON `413` (`payload_too_large`) через
`error_page`. На уровне `server` включён `proxy_request_buffering off`, чтобы не
буферизовать тела в tmpfs nginx и стримить их в backend; `/health` и `/media/`
принимают только `GET`/`HEAD` (`limit_except GET`), остальные методы получают
`403` (JSON `forbidden`).

Каталог `data/ip-blocklists` монтируется в `frontend` как
`/etc/nginx/blocklists:ro`. `scripts/update-ip-blocklists.sh` генерирует
`blocked-ips.conf` из Tor exit list и Spamhaus DROP, кэширует источники в
`data/ip-blocklists/cache/` и перезагружает nginx только при изменении файла
(с откатом при ошибке `nginx -t`/`reload`); источники и allowlist описаны в
[`../operations.md`](../operations.md). Дальше блоклист обновляется по
systemd-таймеру `gisorders-update-ip-blocklists.timer` (ежечасно; Tor — раз в
час, Spamhaus — раз в сутки).

uvicorn запускается с двумя воркерами, `--limit-concurrency 100`,
`--backlog 2048`, `--timeout-keep-alive 5`, `--timeout-graceful-shutdown 20`, а
также с WebSocket-лимитами `--ws-max-size 65536`, `--ws-ping-interval 25` и
`--ws-ping-timeout 20` (в дополнение к backend-лимитам `WS_MAX_MESSAGE_BYTES`,
`WS_EVENT_RATE_LIMIT*`, `WS_IDLE_TIMEOUT_SECONDS` и close-кодам `4408`/`4409`/
`4429`). Протокольный потолок uvicorn 65536 байт оставляет приложению обработку
кадров больше `WS_MAX_MESSAGE_BYTES=4096` (закрытие кодом `4409`), а кадры
больше 65536 закрывает сам uvicorn кодом `1009`. Это ограничивает одновременные
запросы, размер WebSocket-сообщений и корректно завершает соединения при
перезапуске; в `docker-compose.prod.yml` для
backend задан `stop_grace_period: 25s`, чтобы Docker ждал дольше этого таймаута.
Там же каждому сервису заданы `mem_limit`/`cpus`/`pids_limit` (защита от
исчерпания ресурсов), а Redis — `--maxmemory 128mb --maxmemory-policy noeviction`,
чтобы не вытеснять счётчики rate limiting и pub/sub; значения — в
[`../operations.md`](../operations.md).

## Обновление версии

1. Сделайте резервную копию: `scripts/backup.sh`.
2. Получите нужный тег и пересоберите:

```bash
git fetch --tags
git checkout v1.1.0
docker compose -f docker-compose.prod.yml up -d --build
```

3. Проверьте health, логи миграций и основные сценарии:

```bash
docker compose -f docker-compose.prod.yml ps
curl -fsS "http://127.0.0.1:${FRONTEND_PORT:-8080}/health"
docker compose -f docker-compose.prod.yml logs --tail=200 backend
```

`up -d --build` пересоздаёт только изменившиеся сервисы. Postgres и Redis
продолжают работать, данные сохраняются в томах. У сервисов выставлен
`build.pull: true`, поэтому базовые образы (`python:3.12-slim`, `nginx`, `node`)
перезатягиваются при каждой сборке. CI дополнительно сканирует образы Trivy
(CRITICAL/HIGH) и проверяет зависимости через `pip-audit`/`pnpm audit`.

В production интерактивная документация API не регистрируется: `/docs`,
`/redoc` и `/openapi.json` возвращают 404 (Swagger доступен только при
локальном запуске). Backend работает с read-only root — писать можно в `/tmp`
и в том `/app/media`; nginx держит cache/run/log в tmpfs и пишет access-логи в
stdout, поэтому они видны в `docker compose logs frontend`.

Если менялись VAPID-ключи, после `up -d --build` frontend пересобран с новым
`VITE_VAPID_PUBLIC_KEY`: проверьте, что `/push-sw.js` отдаётся (см. чек-лист),
а backend и frontend используют согласованные ключи (`VAPID_PUBLIC_KEY` ==
`VITE_VAPID_PUBLIC_KEY`, приватный ключ из той же пары).

## Откат

Откат приложения:

```bash
git checkout v1.0.0
docker compose -f docker-compose.prod.yml up -d --build
```

Откат схемы БД сложнее: миграции могут быть необратимыми. Предпочтительный
путь — восстановить резервную копию, снятую перед обновлением, по
[`backup-restore.md`](backup-restore.md). Если миграция обратима и это
согласовано, можно выполнить `alembic downgrade -1` внутри контейнера, но
сначала сделайте backup.

## Чек-лист после деплоя

- [ ] Все контейнеры `running`/`healthy`.
- [ ] `/health` отвечает 200 (для IP не из блоклиста; заблокированным nginx
  отдаёт JSON `403` `error_code: ip_blocked`).
- [ ] Frontend открывается, вход и список заказов работают.
- [ ] В логах нет ошибок миграций и подключения к БД.
- [ ] `CORS_ORIGINS` — явный список с публичным origin (backend не стартует с `*`).
- [ ] Внешний прокси терминирует HTTPS и передаёт `X-Forwarded-Proto`.
- [ ] `/push-sw.js` отдаётся nginx (`curl -fsSI
  "http://127.0.0.1:${FRONTEND_PORT:-8080}/push-sw.js"` → 200, не HTML SPA) —
  активный service worker для Web Push.
- [ ] При включённом Web Push в корневом `.env` заданы `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY` (парой), `VAPID_SUBJECT` и `VITE_VAPID_PUBLIC_KEY`,
  причём `VITE_VAPID_PUBLIC_KEY` совпадает с `VAPID_PUBLIC_KEY`; в логах
  backend нет предупреждений «VAPID ключи не настроены».
- [ ] `data/ip-blocklists/blocked-ips.conf` не пуст, `scripts/update-ip-blocklists.sh`
  отрабатывает без ошибок, а `gisorders-update-ip-blocklists.timer` активен
  (`systemctl list-timers 'gisorders-*'`).
- [ ] Заблокированный IP получает `403` JSON `ip_blocked`, а IP внешнего
  прокси/монитора (если нужно) добавлен в `IP_BLOCKLIST_ALLOW`.
- [ ] Свежая резервная копия существует и не пустая.
