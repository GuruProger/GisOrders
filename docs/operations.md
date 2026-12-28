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
| `LOG_LEVEL` | минимальный уровень логов | `INFO` |
| `LOG_JSON` | писать логи одной JSON-строкой | `false` |
| `WS_AUTH_TIMEOUT_SECONDS` | ожидание кадра авторизации WebSocket | `10` |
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
локальному запуску — production backend порт не публикует.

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
Готовые systemd-юниты и таймеры для этой очистки лежат в
[`scripts/systemd/`](../scripts/systemd/).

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
