# Эксплуатация

Операционный справочник: переменные окружения, production-топология,
миграции, обслуживание и CI. Источник истины — код (`backend/core/config.py`,
`frontend/nginx.conf`, `.github/workflows/ci.yml`); пошаговый деплой — в
[`runbook/deployment.md`](runbook/deployment.md), бизнес-правила — в
[`domain-rules.md`](domain-rules.md), маршруты API — в [`api.md`](api.md).

## Переменные окружения

Значения по умолчанию — из `backend/core/config.py` и `.env.example`. Секреты
(`JWT_SECRET_KEY`, `MEDIA_SIGNING_KEY`, VAPID, пароли Postgres) в Git не
попадают.

| Переменная | Назначение | По умолчанию |
|---|---|---|
| `DB_URL` | DSN для asyncpg (`postgresql+asyncpg://...`) | обязательна |
| `POSTGRES_*` | параметры контейнера Postgres | — |
| `BACKEND_PORT` | порт backend в dev-compose и локальном запуске; в production backend не публикуется | `8000` |
| `FRONTEND_PORT` | хост-порт nginx в production | `8080` |
| `IP_BLOCKLIST_DIR` | хостовая переменная nginx-блоклиста (не backend `Settings`): каталог с кэшем и `blocked-ips.conf`, монтируется в `frontend` как `/etc/nginx/blocklists:ro` | `./data/ip-blocklists` |
| `IP_BLOCKLIST_ALLOW` | хостовая переменная блоклиста (не backend `Settings`): IP/CIDR через пробел, которые не блокируются (перекрывает блоклист) | не задан (пусто) |
| `JWT_SECRET_KEY` | ключ подписи JWT (минимум 32 символа) | обязательна |
| `JWT_ALGORITHM` | алгоритм подписи JWT (разрешён только `HS256`) | `HS256` |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | время жизни access-токена | `15` |
| `REFRESH_TOKEN_EXPIRE_DAYS` | время жизни refresh-токена | `30` |
| `REFRESH_COOKIE_NAME` | имя HttpOnly cookie с refresh-токеном | `gisorders_refresh` |
| `REFRESH_COOKIE_DOMAIN` | домен cookie (нужен, если API и UI на поддоменах) | не задан |
| `REFRESH_COOKIE_SAMESITE` | `SameSite` для cookie (`lax` или `strict`) | `lax` |
| `REDIS_URL` | Redis для общих лимитов и WebSocket pub/sub | не задан (in-memory) |
| `LOGIN_RATE_LIMIT` / `LOGIN_RATE_WINDOW_SECONDS` | попытки входа на IP+email | `10` / `60` |
| `REGISTER_RATE_LIMIT` / `REGISTER_RATE_WINDOW_SECONDS` | регистрации на IP | `5` / `3600` |
| `FORGOT_PASSWORD_RATE_LIMIT` / `FORGOT_PASSWORD_RATE_WINDOW_SECONDS` | запросы сброса пароля на IP+email | `5` / `3600` |
| `REFRESH_RATE_LIMIT` / `REFRESH_RATE_WINDOW_SECONDS` | обновление access-токена (refresh) | `30` / `60` |
| `RESET_PASSWORD_RATE_LIMIT` / `RESET_PASSWORD_RATE_WINDOW_SECONDS` | сброс пароля по токену | `10` / `900` |
| `VERIFY_EMAIL_RATE_LIMIT` / `VERIFY_EMAIL_RATE_WINDOW_SECONDS` | подтверждение email по токену | `10` / `900` |
| `ORDER_WRITE_RATE_LIMIT` / `ORDER_WRITE_RATE_WINDOW_SECONDS` | изменяющие запросы по заказам | `30` / `60` |
| `MESSAGE_RATE_LIMIT` / `MESSAGE_RATE_WINDOW_SECONDS` | отправка сообщений в чатах | `60` / `60` |
| `MAX_REQUEST_BODY_BYTES` | глобальный лимит тела HTTP-запроса в backend; при превышении — `413` с `error_code` `payload_too_large` (внешний `client_max_body_size 10m` в nginx совпадает с этим лимитом) | `10485760` (10 МБ) |
| `LOG_LEVEL` | минимальный уровень логов | `INFO` |
| `LOG_JSON` | писать логи одной JSON-строкой | `false` |
| `WS_AUTH_TIMEOUT_SECONDS` | ожидание кадра авторизации WebSocket | `10` |
| `WS_MAX_MESSAGE_BYTES` | максимальный размер одного WebSocket-сообщения, байт | `4096` |
| `WS_EVENT_RATE_LIMIT` / `WS_EVENT_RATE_WINDOW_SECONDS` | лимит входящих событий WebSocket за окно | `60` / `10` |
| `WS_IDLE_TIMEOUT_SECONDS` | простой WebSocket без событий до закрытия | `90` |
| `MAX_PROPOSALS_PER_DAY` | лимит откликов за 24 часа | `3` |
| `PUSH_TIMEOUT_SECONDS` / `PUSH_MAX_SUBSCRIPTIONS_PER_USER` | таймаут Web Push и лимит подписок | `5` / `10` |
| `PUSH_ALLOWED_HOSTS` | JSON-массив разрешённых хостов push-сервисов | встроенный список |
| `PUSH_NEARBY_MAX_RECIPIENTS` | максимум получателей рассылки `notify_nearby_users` на один заказ | `500` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | пара VAPID-ключей для Web Push (base64url); задаются только вместе, иначе backend не стартует; без них push не отправляется | не заданы |
| `VAPID_SUBJECT` | контакт отправителя в VAPID claims (`mailto:` или URL) | `mailto:admin@gisorders.local` |
| `VITE_VAPID_PUBLIC_KEY` | публичный VAPID-ключ для сборки фронтенда; должен совпадать с `VAPID_PUBLIC_KEY` и быть из той же пары, что `VAPID_PRIVATE_KEY` | не задан |
| `MEDIA_ROOT` | каталог для загруженных изображений | `backend/media` |
| `MEDIA_MAX_UPLOAD_SIZE_MB` | максимальный размер загружаемого файла | `5` |
| `MEDIA_URL_TTL_SECONDS` | срок жизни подписанной ссылки на файл, секунды (минимум 60) | `86400` |
| `MEDIA_SIGNING_KEY` | ключ HMAC для ссылок `/media`; пусто — используется `JWT_SECRET_KEY` | не задан |
| `UPLOAD_RATE_LIMIT` / `UPLOAD_RATE_WINDOW_SECONDS` | загрузок с одного пользователя за окно | `20` / `3600` |
| `MAX_UPLOAD_BYTES_PER_USER` | квота учтённых загрузок пользователя, байт | `524288000` (500 МБ) |
| `MAX_PHOTOS_PER_ORDER` | максимум фотографий в заказе | `5` |
| `APP_ENV` | окружение; в `production` запрещает wildcard CORS и требует явный `CORS_ORIGINS` | `development` |
| `CORS_ORIGINS` | JSON-массив источников (в production — только явный список) | `["*"]` |
| `CORS_ALLOW_CREDENTIALS` | credentialed CORS (для Bearer не нужен) | `false` |

`POSTGRES_*` читаются контейнером Postgres; production compose собирает
`DB_URL` из этих переменных. `BACKEND_PORT` нужен только dev-compose и
локальному запуску — production backend порт не публикует. `IP_BLOCKLIST_DIR`
и `IP_BLOCKLIST_ALLOW` читает `scripts/update-ip-blocklists.sh` (а каталог
монтирует `docker-compose.prod.yml`), в `backend/core/config.py` их нет.

### Web Push (VAPID)

```bash
cd backend
uv run python scripts/generate_vapid_keys.py
```

Скрипт печатает `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` и
`VITE_VAPID_PUBLIC_KEY`. Backend принимает ключи только парой и проверяет,
что публичный ключ соответствует приватному; иначе не стартует.
`VITE_VAPID_PUBLIC_KEY` должен совпадать с `VAPID_PUBLIC_KEY`: Vite вшивает
его в сборку, поэтому для production ключ задаётся в корневом `.env` до
`docker compose -f docker-compose.prod.yml up -d --build`, а
`frontend/.env.local` в образ не попадает.
Вне `localhost` push и service worker требуют HTTPS. Смена ключей требует
пересборки frontend и повторной подписки пользователей. Правила автопоиска и
payload уведомлений — в [`domain-rules.md`](domain-rules.md).

## Production-топология

- Наружу опубликован только nginx на `${FRONTEND_PORT:-8080}` (в контейнере —
  80). Backend доступен только внутри сети `gis-network`; прямой доступ к
  `:8000` снаружи невозможен.
- nginx отдаёт собранный SPA и проксирует `/api` (включая WebSocket
  `/api/v1/ws/`), `/media` и `/health` на backend.
- `X-Forwarded-For` перезаписывается значением `$remote_addr`, а не
  дописывается: подделать IP для rate limiting нельзя. Backend доверяет
  proxy-заголовкам только со статического адреса nginx (`172.28.0.10`).
- `X-Forwarded-Proto` пробрасывается дальше; только при `https` refresh-cookie
  получает `Secure`.
- nginx выставляет CSP, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy` и HSTS. HSTS применяется браузером только по HTTPS,
  поэтому TLS завершается на внешнем прокси.
- nginx ограничивает частоту и число соединений по IP (зоны в
  `frontend/nginx-map.conf`): `/api/` — `10r/s` с `burst=20 nodelay` и
  `limit_conn api_conn 20`; `/api/v1/ws/` — `5r/s` с `burst=10 nodelay` и
  `limit_conn ws_conn 5`; `/media/` — `30r/s` с `burst=60 nodelay` и
  `limit_conn api_conn 20`. Превышение возвращает `429` с JSON-телом
  `{"detail":"Слишком много запросов. Попробуйте позже","error_code":"rate_limited"}`
  и заголовком `Retry-After: 1`, как у backend.
- `client_max_body_size 10m` в nginx совпадает с backend-лимитом
  `MAX_REQUEST_BODY_BYTES` (10 МБ); превышение на краю nginx тоже отдаёт JSON
  `413` с `error_code` `payload_too_large`, а backend дополнительно отклоняет
  тела больше этого лимита с тем же `413`. На уровне `server` включён
  `proxy_request_buffering off`, поэтому все проксируемые локации (`/api/`,
  `/health`, `/media/`, WebSocket) потоково передают тело в backend без
  буферизации в tmpfs `/var/cache/nginx` (иначе параллельные загрузки могли бы
  исчерпать память/tmpfs nginx). `/health` и `/media/` — read-only эндпоинты:
  через `limit_except GET` разрешены только `GET`/`HEAD`, остальные методы
  получают `403` до проксирования. Лимит тела при этом проверяют и nginx, и
  backend; `proxy_intercept_errors` выключен, поэтому `413` backend (например,
  `file_too_large` для файла больше 5 МБ) проходят без подмены.
- WebSocket-чаты ограничены на стороне backend: размер сообщения
  `WS_MAX_MESSAGE_BYTES=4096`, частота входящих событий `WS_EVENT_RATE_LIMIT=60`
  за `WS_EVENT_RATE_WINDOW_SECONDS=10`, простой `WS_IDLE_TIMEOUT_SECONDS=90`.
  Клиент отправляет app-level ping каждые 25 с; uvicorn запускается с
  `--ws-max-size 65536 --ws-ping-interval 25 --ws-ping-timeout 20`. Протокольный
  потолок uvicorn 65536 байт задан с запасом: кадры больше
  `WS_MAX_MESSAGE_BYTES=4096` до 65536 обрабатывает приложение и закрывает
  соединение кодом `4409`, а кадры больше 65536 отклоняет uvicorn кодом `1009`.
  Нарушения лимитов закрывают соединение close-кодами `4408`, `4409` или `4429`.
- В `docker-compose.prod.yml` каждому сервису заданы лимиты ресурсов
  (`mem_limit`/`cpus`/`pids_limit`) как защита от исчерпания памяти, CPU и
  процессов: `postgres_db` — 1g / 1.0 / 256, `redis` — 256m / 0.5 / 128,
  `backend` — 512m / 1.0 / 256, `frontend` — 128m / 0.5 / 128. Redis запущен с
  `--maxmemory 128mb --maxmemory-policy noeviction`, чтобы лимиты частоты и
  pub/sub не вытеснялись молча; переполнение ограничивается лимитом контейнера.

### IP-блоклист (Tor exit nodes + Spamhaus DROP)

- nginx на краю блокирует запросы по geo-карте `$ip_blocked`
  (`frontend/nginx-map.conf`: `geo $ip_blocked { default 0; include
  /etc/nginx/blocklists/*.conf; }`). Проверка `if ($ip_blocked)` выполняется до
  проксирования и rate limiting (`limit_req`/`limit_conn`) и через
  `error_page 403 = @forbidden` возвращает JSON
  `{"detail":"Доступ с вашего IP ограничен","error_code":"ip_blocked"}`.
  Тот же обработчик отдаёт JSON `403`
  `{"detail":"Доступ запрещён","error_code":"forbidden"}` для методов, не
  разрешённых `limit_except GET` на `/health` и `/media/` (`GET`/`HEAD`
  разрешены). Ответы backend `403` не перехватываются
  (`proxy_intercept_errors off`).
- Источники: Tor Project bulk exit list (только IPv4, обновление раз в час) и
  Spamhaus DROP (`drop.txt` IPv4 и `dropv6.txt` IPv6, не чаще раза в сутки —
  fair use Spamhaus; атрибуция «(c) The Spamhaus Project SLU» остаётся в шапке
  сгенерированного файла). Датацентры/облака не блокируются.
- `scripts/update-ip-blocklists.sh` читает `.env`/окружение
  (`IP_BLOCKLIST_DIR`, `IP_BLOCKLIST_ALLOW`), кэширует источники в
  `${IP_BLOCKLIST_DIR}/cache` и генерирует
  `${IP_BLOCKLIST_DIR}/blocked-ips.conf` (строки `<ip|cidr> 1;`, allowlist —
  `<entry> 0;`, записи отсортированы). Каталог монтируется в `frontend` как
  `/etc/nginx/blocklists:ro`; `frontend/Dockerfile` создаёт его, отсутствие
  файлов nginx не ломает. При неизменном файле перезагрузки нет; при
  изменении скрипт проверяет `nginx -t -q` и делает `nginx -s reload` в
  контейнере `frontend`, а при ошибке откатывает предыдущий файл и
  перезагружает nginx с ним. Недоступный источник заменяется кэшем; без кэша
  скрипт завершается ошибкой. Невалидный IP/CIDR в `IP_BLOCKLIST_ALLOW` —
  ошибка.
- В production скрипт запускается таймером
  `gisorders-update-ip-blocklists.timer` (ежечасно; сам скрипт обновляет Tor
  раз в час, Spamhaus — раз в сутки, поэтому ежечасный запуск корректен) или
  вручную (см. [`runbook/maintenance.md`](runbook/maintenance.md)).
- За доверенным внешним прокси обязателен `real_ip`
  (`set_real_ip_from`/`real_ip_header`), иначе nginx видит IP прокси: rate
  limit и `ip_blocked` работают некорректно, а попадание IP прокси в список
  заблокирует всех клиентов. IP прокси и внешнего монитора добавляйте в
  `IP_BLOCKLIST_ALLOW`. Подробнее —
  [`runbook/tls-termination.md`](runbook/tls-termination.md).

Пошаговый первый запуск, обновление и откат — в
[`runbook/deployment.md`](runbook/deployment.md). TLS, `X-Forwarded-Proto` и
`real_ip` — в [`runbook/tls-termination.md`](runbook/tls-termination.md).

## Миграции

```bash
cd backend
uv run alembic upgrade head
uv run alembic revision --autogenerate -m "change description"
uv run alembic check   # расхождения моделей и БД
```

- Добавляйте новую ревизию; применённую ревизию не редактируйте.
- `alembic check` обязателен перед коммитом: CI падает на drift.
- Если dev-БД уже применила ещё не выпущенную ревизию, которую вы затем
  отредактировали, она может оказаться «впереди»: пересоздайте dev-том или
  откатитесь/`stamp` до предыдущей ревизии и снова выполните `upgrade head`.
  Production-БД так не «чинят» — для неё нужна новая ревизия.

После миграций один раз нормализуйте породы деревьев, иначе старые записи не
совпадут с фильтрами и datalist:

```bash
cd backend
uv run python scripts/normalize_tree_types.py
```

## Обслуживание

```bash
cd backend
uv run python scripts/purge_refresh_tokens.py              # истёкшие refresh-токены
uv run python scripts/cleanup_media.py --dry-run           # показать кандидатов
uv run python scripts/cleanup_media.py --min-age-hours 24  # удалить
```

Запускайте раз в сутки по cron; в production команды выполняются внутри
контейнера через `python`, а не `uv run`. Полные команды, cron/systemd и
порог `--min-age-hours` — в [`runbook/maintenance.md`](runbook/maintenance.md).
Готовые systemd-юниты и таймеры для этой очистки и обновления IP-блоклиста
лежат в [`scripts/systemd/`](../scripts/systemd/).

## CI-гейты

GitHub Actions ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):

- `test` — миграции, `alembic check`, `ruff`, pytest с порогом покрытия 75%
  (`backend/pyproject.toml`) и `pip-audit` по production-зависимостям;
- `frontend` — `pnpm audit --prod`, unit-тесты, typecheck и production-сборка;
- `e2e` — Playwright на PostGIS-сервисе с живым backend и Vite;
- `docker` — сборка production-образов с `--pull`, проверка
  `nginx -t` для frontend-образа и Trivy-скан (CRITICAL/HIGH);
- `security` — Trivy по сторонним образам (`postgis`, `redis`, `nginx`,
  `node`).

Обновления зависимостей и тегов образов приходят через Dependabot
([`.github/dependabot.yml`](../.github/dependabot.yml)). Локальные команды —
в [`../AGENTS.md`](../AGENTS.md).

## Связанные документы

- [`runbook/deployment.md`](runbook/deployment.md) — деплой, обновление, откат;
- [`runbook/tls-termination.md`](runbook/tls-termination.md) — TLS и внешний
  reverse proxy;
- [`runbook/backup-restore.md`](runbook/backup-restore.md) — backup/restore БД
  и медиа;
- [`runbook/maintenance.md`](runbook/maintenance.md) — очистка, cron/systemd;
- [`runbook/monitoring.md`](runbook/monitoring.md) — health, логи, алерты;
- [`runbook/incidents.md`](runbook/incidents.md) — действия при сбое;
- [`api.md`](api.md) — маршруты API и форматы ответов;
- [`domain-rules.md`](domain-rules.md) — бизнес-правила;
- [`../AGENTS.md`](../AGENTS.md) — команды и инварианты для агентов;
- [`../frontend/README.md`](../frontend/README.md) — фронтенд и e2e.
