# GisOrders

Сервис для заказа валки и спила деревьев: заказчик создаёт заказ с координатами
и характеристиками дерева, исполнители отправляют отклики, а по каждому отклику
автоматически открывается чат между участниками.

Проект состоит из FastAPI-бэкенда и React SPA (PWA) с картой, чатами и
real-time обновлениями.

## Стек

### Бэкенд

- Python 3.12+, FastAPI, Uvicorn
- SQLAlchemy 2.0 (async) + asyncpg
- PostgreSQL + PostGIS (GeoAlchemy2, Shapely)
- Alembic, Pydantic v2 + pydantic-settings
- JWT (PyJWT, HS256), bcrypt
- Redis (rate limiting, WebSocket pub/sub) — опционально
- pytest + httpx, uv

### Фронтенд

- React 19, Vite, TypeScript
- React Query, React Router, Zustand
- Leaflet + OpenStreetMap
- Tailwind CSS, PWA (vite-plugin-pwa)
- Vitest + Testing Library, Playwright

## Структура

```
backend/
├── main.py                  # точка входа, CORS, lifespan
├── core/                    # конфиг, БД, JWT, ошибки, работа со временем
├── api/v1/
│   ├── users/               # регистрация, вход, профиль
│   ├── orders/              # заказы и отклики
│   ├── chat/                # чаты и сообщения
│   ├── uploads/             # загрузка изображений
│   └── ws/                  # WebSocket-события чатов
├── alembic/versions/        # миграции
└── tests/                   # pytest: фикстуры и интеграционные тесты
```

```
frontend/
├── e2e/                     # Playwright-сценарии
└── src/
    ├── app/                 # провайдеры, роутинг, глобальные стили
    ├── pages/               # экраны приложения
    ├── widgets/             # композитные блоки (шапка, карта, карточки)
    ├── features/            # пользовательские действия
    ├── entities/            # модели и API-клиенты
    └── shared/              # UI-кит и утилиты
```

Каждый модуль разделён на `models` (SQLAlchemy), `schemas` (Pydantic),
`services` (бизнес-логика) и `routers` (HTTP + проверка прав).

## Быстрый старт (Docker)

```bash
cp .env.example .env          # заполнить POSTGRES_* и JWT_SECRET_KEY
docker compose up -d --build  # postgres + backend (dev)

# миграции выполняются автоматически в entrypoint контейнера
curl http://localhost:8000/health
```

В dev-контуре (`docker-compose.yml`) API доступно на `http://localhost:8000`
(порт задаётся `BACKEND_PORT`), OpenAPI — на `/docs`. Production-контур
(`docker-compose.prod.yml`) backend наружу не публикует — см. раздел
«Production».
При первом создании тома Postgres скрипт `backend/init-db.sh` создаёт
тестовую БД `gisorders_test` с расширением PostGIS.

### Frontend

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm dev
```

Приложение откроется на `http://127.0.0.1:5173`. Vite проксирует `/api` и
`/media` на бэкенд `http://127.0.0.1:8000`, поэтому backend должен быть
запущен. Подробности — в `frontend/README.md`.

### Production

Отдельный образ без dev-зависимостей и `--reload`, non-root пользователь,
два воркера uvicorn, Redis для общих лимитов и WebSocket-событий:

```bash
cp .env.example .env
docker compose -f docker-compose.prod.yml up -d --build
curl http://localhost:${FRONTEND_PORT:-8080}/health
```

Миграции применяются автоматически при старте контейнера. В production
включён JSON-формат логов (`LOG_JSON=true`), а `REDIS_URL` задаётся compose-файлом.

В production compose наружу публикуется только nginx на
`${FRONTEND_PORT:-8080}` (внутри контейнера порт 80): nginx отдаёт собранный
SPA и проксирует `/api` (включая WebSocket), `/media` и `/health` на backend.
Backend не публикует порт и доступен только внутри сети `gis-network`,
поэтому прямой доступ к `:8000` снаружи невозможен — весь трафик идёт через
nginx. nginx перезаписывает `X-Forwarded-For` значением `$remote_addr`
(а не дописывает клиентский заголовок), после чего backend доверяет
proxy-заголовкам только со статического адреса nginx (`172.28.0.10`), так
что подделать IP для rate limiting нельзя. Дополнительно nginx выставляет
CSP, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` и HSTS
(последний применяется, когда перед контейнером стоит TLS-прокси).

### Нормализация пород деревьев

Скрипт `backend/scripts/normalize_tree_types.py` приводит уже сохранённые
заказы к единому виду (регистр, пробелы, «ё»). Запускайте его **один раз
после применения миграций и до того**, как полагаться на фильтры по породе и
datalist: старые записи иначе не совпадут с нормализованными значениями.

```bash
cd backend
uv run alembic upgrade head
uv run python scripts/normalize_tree_types.py
```

## Локальный запуск

```bash
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn main:app --reload
```

## Администратор

Выдать права админа существующему пользователю или создать нового:

```bash
cd backend
# существующий пользователь: находится по email и получает is_admin=true
uv run python scripts/create_admin.py --email admin@example.com

# новый пользователь: нужны --username и пароль
uv run python scripts/create_admin.py --email admin@example.com --username admin
# пароль спросит интерактивно; для CI/скриптов его можно передать явно
uv run python scripts/create_admin.py --email admin@example.com \
  --username admin --password 'StrongPass123'
```

Флаг `--password` делает запуск полностью неинтерактивным (getpass остаётся
запасным вариантом). Повторный запуск для существующего email не меняет
пароль, а только выдаёт права администратора и включает аккаунт.

Для e2e-набора администратор должен существовать до запуска Playwright:

```bash
cd backend
uv run python scripts/create_admin.py --email admin_test@example.com \
  --username admin_test --password Testpass123
```

## Админ-панель

Администратору доступны отдельные экраны и API:

- `/admin` — дашборд со сводной статистикой (`GET /admin/stats`);
- `/admin/users` — поиск, фильтры по активности и роли, блокировка и
  разблокировка, выдача и снятие прав администратора, удаление пользователей
  (с подтверждением в диалоге). Собственный аккаунт защищён от этих действий;
- `/admin/orders` — все заказы сервиса с расширенной информацией о статусе,
  закрытии и подтверждении исполнителем.

Модерация выполняется через админские эндпоинты: список и изменение
пользователей, блокировка/разблокировка, удаление, а также просмотр всех
заказов. Не-администратор видит на страницах панели «Доступ запрещён».

## Переменные окружения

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

## Web Push (VAPID)

Push-уведомления (в том числе «Новый заказ рядом» для автопоиска)
подписываются VAPID. Сгенерировать пару ключей:

```bash
cd backend
uv run python scripts/generate_vapid_keys.py
```

Скрипт печатает `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` и
`VITE_VAPID_PUBLIC_KEY` (тот же публичный ключ). В окружении backend задайте
`VAPID_PUBLIC_KEY` и `VAPID_PRIVATE_KEY` вместе, а также `VAPID_SUBJECT`
(контакт отправителя, по умолчанию `mailto:admin@gisorders.local`).

Фронтенду нужен только публичный ключ `VITE_VAPID_PUBLIC_KEY`: он должен
совпадать с `VAPID_PUBLIC_KEY` и быть из той же пары, что и
`VAPID_PRIVATE_KEY`. Vite вшивает значение в сборку, поэтому локально его
кладут в `frontend/.env.local`, а для production compose — в корневой `.env`
(оттуда `docker-compose.prod.yml` передаёт его как build-arg). Указывайте все
ключи в корневом `.env` до `docker compose -f docker-compose.prod.yml up -d
--build`; `frontend/.env.local` в Docker-образ не попадает.

В production Web Push и service worker требуют secure context — нужен HTTPS
(исключение для `localhost` действует только в dev). Если
`VITE_VAPID_PUBLIC_KEY` не задан при сборке, включение push недоступно и UI
показывает «Уведомления не настроены»; если ключей нет на backend, отправка
пропускается с предупреждением в логе.

Активный service worker — `/push-sw.js`: он регистрируется вручную из
`frontend/public/push-sw.js` со scope `/`. Сгенерированный `vite-plugin-pwa`
файл `/sw.js` не регистрируется. Смена VAPID-ключей требует пересборки
frontend (значение `VITE_VAPID_PUBLIC_KEY` уже вшито в бандл) и инвалидирует
старые браузерные подписки, созданные с прежним `applicationServerKey` — их
нужно оформить заново.

## API

Все маршруты имеют префикс `/api/v1`; авторизация — `Authorization: Bearer <token>`.

| Группа | Маршруты |
|---|---|
| Пользователи | `POST /users/register`, `POST /users/login`, `POST /users/login/json`, `POST /users/refresh`, `POST /users/logout`, `GET/PATCH/DELETE /users/me`, `POST /users/me/password`, `GET /users/{id}`, `GET /users/` (admin: `page`, `per_page`, `search`, `is_active`, `is_admin`; `X-Total-Count`), `PATCH /users/{id}` (admin, включая `is_admin`/`is_active`), `DELETE /users/{id}` (admin), `POST /users/{id}/block`, `POST /users/{id}/unblock` (admin) |
| Автопоиск и push | `GET/PUT/DELETE /users/me/auto-search`, `POST/DELETE /users/push/subscribe` (`DELETE` принимает query `endpoint`), `GET /users/push/subscriptions` |
| Заказы | `POST /orders/`, `GET /orders/my`, `GET /orders/available`, `GET/PATCH/DELETE /orders/{id}`, `POST /orders/{id}/close`, `GET /orders/admin` (admin: `page`, `per_page`, `status`, `customer_id`, `tree_type`, `search`, `sort_by`, `sort_order`; `X-Total-Count`) |
| Админ-панель | `GET /admin/stats` (admin; счётчики пользователей, заказов, откликов, чатов и сообщений, `orders_daily` — 14 дней по `created_at`) |
| Отклики | `POST/GET /orders/{id}/proposals`, `GET /orders/proposals/my`, `GET/PATCH/DELETE /orders/proposals/{id}`, `POST /orders/{id}/proposals/{proposal_id}/accept` |
| Чаты | `GET /chats/my`, `GET /chats/unread/count`, `GET /chats/{id}`, `POST /chats/{id}/messages`, `POST /chats/{id}/read`, `POST /chats/{id}/close` |
| Загрузки | `POST /uploads/images` (multipart `file`); файлы отдаются с `/media/...` по подписанной ссылке |
| Realtime | `WS /ws/chats/{chat_id}` (авторизация первым кадром) |
| Система | `GET /health` — вне `/api/v1`, проверяет соединение с БД |

## Медиа

Каталог `/media` не публичен. API отдаёт ссылки вида
`/media/images/<uuid>.webp?exp=<unix>&sig=<hmac>`: `exp` — срок действия
(по умолчанию `MEDIA_URL_TTL_SECONDS=86400`), `sig` — HMAC-SHA256 от пути и
срока. Подпись проверяется при каждом запросе; без неё или после истечения
отдаётся `403`.

В БД и во входящих запросах хранится канонический путь без query
(`/media/images/<uuid>.webp`): ответы API подписывают его на лету, а загрузка
возвращает подписанный URL для немедленного preview. Внешние URL (не
начинающиеся с `MEDIA_URL/`) не подписываются и не изменяются. Если
`MEDIA_SIGNING_KEY` не задан, используется `JWT_SECRET_KEY`; его ротация
инвалидирует уже выданные ссылки до повторной подписи через API.

## Realtime

`ws://<host>/api/v1/ws/chats/{chat_id}` — события конкретного чата.
Браузерный WebSocket не умеет передавать `Authorization`, поэтому после
подключения клиент отправляет первым кадром:

```json
{"type": "auth", "token": "<access_token>"}
```

Сервер отвечает `{"type": "auth.ok", ...}`. Коды закрытия: `4401` — токен не
передан/недействителен, `4403` — не участник или аккаунт заблокирован,
`4404` — чат не найден.

Клиент может отправлять `{"type": "typing", "is_typing": true}`,
`{"type": "read"}` и `{"type": "ping"}`. Сервер присылает `typing`,
`message.read`, `pong`, а также `message.created` после отправки сообщения
через REST. Сама отправка сообщений остаётся REST-эндпоинтом.

## Бизнес-правила

Статусы заказа: `open → assigned → closed`, статусы отклика: `pending → accepted | rejected`.

- `POST /users/login*` возвращает `access_token` (15 минут) и выставляет refresh-токен (30 дней) в HttpOnly `SameSite` cookie; в теле ответа refresh-токена нет. API-клиенты получают его явно, с заголовком `X-Refresh-Token-Delivery: body`. Refresh-токен opaque, в БД хранится только его SHA-256.
- `POST /users/refresh` берёт refresh-токен из cookie или тела, ротирует его: старый отзывается, выдаётся новый. Повторное использование отозванного токена считается компрометацией и отзывает все сессии пользователя. Для cookie-запросов при заданном `CORS_ORIGINS` проверяется `Origin`.
- `POST /users/logout` отзывает refresh-токен текущей сессии (cookie или тело) и всегда очищает cookie.
- `POST /users/me/password` требует текущий пароль, меняет его и отзывает все refresh-токены. Ранее выданные access-токены живут до 15 минут.
- Вход и регистрация ограничены по частоте: попытки входа — на IP+email, регистрации — на IP. Ответ `429` содержит `Retry-After`. С `REDIS_URL` счётчики общие для всех воркеров; без Redis используется in-memory fallback.

- Исполнитель может отправить не больше `MAX_PROPOSALS_PER_DAY` откликов за скользящие 24 часа.
- На один заказ — один отклик от исполнителя (защищено уникальным индексом); нельзя откликаться на свой или закрытый заказ.
- Отклик автоматически создаёт чат, а текст отклика становится первым сообщением.
- `POST /orders/{id}/proposals/{proposal_id}/accept` выбирает исполнителя: заказ переходит в `assigned`, выбранный отклик — в `accepted`, остальные — в `rejected`, их чаты закрываются. Заказ пропадает из `/available`.
- `assigned` — это факт выбора исполнителя, а не статус оплаты или хода работ: оплата происходит вне сервиса.
- Принятый отклик нельзя редактировать или отозвать, а его чат нельзя закрыть напрямую — только вместе с заказом.
- Закрытие заказа (`POST /orders/{id}/close`) закрывает все его чаты и отклоняет отклики без решения; `closed_at` фиксирует время.
- `assigned`-заказ нельзя редактировать или удалить: сначала закройте его.
- Редактировать и отзывать можно только `pending`-отклики.
- В закрытый чат писать нельзя; доступ к чату есть только у его участников.
- Заблокированный пользователь (`is_active=false`) не может войти, а выданные ранее токены перестают работать; блокировка доступна только админам.
- `POST /uploads/images` принимает только JPEG, PNG и WebP до `MEDIA_MAX_UPLOAD_SIZE_MB`. Файл проверяется через Pillow (а не по расширению), поворачивается по EXIF, уменьшается до 1920 px по длинной стороне и сохраняется как WebP с UUID-именем; ответ содержит подписанный `url` для поля `photos` заказа. Загрузки ограничены по частоте (`UPLOAD_RATE_LIMIT` за `UPLOAD_RATE_WINDOW_SECONDS` на пользователя) и по суммарному объёму (`MAX_UPLOAD_BYTES_PER_USER`); в заказе допускается не более `MAX_PHOTOS_PER_ORDER` фотографий.
- `/media/*` отдаётся только по подписанной и неистёкшей ссылке (`exp` + `sig`); без неё — `403`. В БД хранится канонический путь без query.
- Realtime с `REDIS_URL` использует общий pub/sub-канал: событие, отправленное в одном воркере, получают клиенты всех воркеров. Без Redis события доставляются только внутри процесса (in-memory fallback).
- Каждый HTTP-ответ содержит `X-Request-ID` (значение клиента сохраняется), а в логах есть request_id, метод, путь, статус и длительность запроса.
- Заказы с истёкшим дедлайном не попадают в список доступных.
- Время хранится в UTC (`timestamptz`); `deadline` без таймзоны трактуется как UTC.

### Автопоиск и Web Push

- Автопоиск доступен только исполнителю: переключатель «Автопоиск»
  (`role="switch"`) на экранах ленты и карты сохраняет точку и радиус 1–50 км
  через `PUT /users/me/auto-search`. Настройка одна на пользователя (первичный
  ключ `user_id`); `GET /users/me/auto-search` возвращает
  `{enabled, lat, lon, radius_km}` или `null`, если автопоиск выключен,
  `DELETE` удаляет её идемпотентно.
- Включение из UI требует разрешения `Notification` и успешной push-подписки:
  браузер регистрирует `/push-sw.js`, получает подписку и отправляет её на
  `POST /users/push/subscribe`. При отказе или ошибке автопоиск не включается
  и показывается причина, включая «Уведомления не настроены» без
  `VITE_VAPID_PUBLIC_KEY`. Сам `PUT /users/me/auto-search` проверяет только
  координаты и радиус.
- Автопоиск хранится на сервере и не сбрасывается при выходе из аккаунта;
  push-подписка при выходе снимается в браузере и на бэкенде и оформляется
  заново при следующем входе.
- После создания нового открытого заказа с неистёкшим дедлайном push
  `{type: "order.nearby", title: "Новый заказ рядом", body: "<название> ·
  <адрес>", tag: "order-<id>", data: {url: "/orders/<id>"}}` отправляется
  пользователям с включённым автопоиском, чья точка попадает в радиус заказа
  (PostGIS `ST_DWithin`). Владелец заказа и заблокированные пользователи
  исключаются.
- Подписка уникальна по паре `(user_id, endpoint)`: повторный `POST` обновляет
  ключи, а не создаёт дубль; число подписок ограничено
  `PUSH_MAX_SUBSCRIPTIONS_PER_USER`. Недействительные подписки (ответ
  push-сервиса 400/404/410/413 — невалидные ключи/размер или истёкшая
  подписка) удаляются автоматически; при прочих ошибках (`401`/`403`/`429`/`5xx`)
  подписка сохраняется.

## Тесты

### Бэкенд

Тестам нужна отдельная БД `gisorders_test` с PostGIS (создаётся `init-db.sh`).
Каждый тест выполняется в транзакции с откатом, поэтому данные не накапливаются.

```bash
cd backend
uv run pytest --cov=api --cov=core --cov-report=term-missing
uv run ruff check .
```

### Фронтенд

```bash
cd frontend
pnpm test            # unit/component-тесты (Vitest + MSW)
pnpm typecheck       # tsc -b
pnpm build           # production-сборка

pnpm exec playwright install chromium webkit  # один раз
pnpm e2e                                      # e2e: backend :8000 + Vite :5173
```

E2E-сценарии сами создают тестовые аккаунты через API
(`customer_test@example.com` / `executor_test@example.com`, пароль
`Testpass123`). Администратора `admin_test@example.com` нужно создать заранее
через `backend/scripts/create_admin.py` (см. раздел «Администратор»): публичная
регистрация не выдаёт права администратора. Vite Playwright запускает
автоматически, бэкенд должен быть запущен заранее.

### CI

GitHub Actions (`.github/workflows/ci.yml`) проверяет:

- `test` — миграции, `alembic check`, `ruff`, pytest с порогом покрытия 75% и
  `pip-audit` по production-зависимостям;
- `frontend` — `pnpm audit --prod`, unit-тесты, typecheck и production-сборку;
- `e2e` — Playwright на PostGIS-сервисе с живым бэкендом и Vite;
- `docker` — сборку production-образов с `--pull` и Trivy-скан (CRITICAL/HIGH);
- `security` — Trivy по сторонним образам (`postgis`, `redis`, `nginx`, `node`).

Обновления зависимостей и тегов образов приходят через Dependabot
(`.github/dependabot.yml`).

## Документация

- [`CHANGELOG.md`](CHANGELOG.md) — история изменений по версиям.
- [`docs/releases/`](docs/releases/) — подготовленные заметки релизов.
- [`docs/decisions/README.md`](docs/decisions/README.md) — индекс архитектурных
  решений, включая отложенную доставку email.
- [`docs/runbook/README.md`](docs/runbook/README.md) — деплой, backup/restore,
  обслуживание, мониторинг и инциденты.
- [`scripts/README.md`](scripts/README.md) — скрипты резервного копирования и
  восстановления.

## Обслуживание

```bash
cd backend
# Удалить истёкшие refresh-токены (cron, например раз в сутки)
uv run python scripts/purge_refresh_tokens.py

# Посмотреть неиспользуемые изображения старше 24 часов
uv run python scripts/cleanup_media.py --dry-run

# Удалить их
uv run python scripts/cleanup_media.py --min-age-hours 24
```

Линтер и проверка YAML также запускаются через pre-commit:

```bash
pre-commit install   # один раз после клонирования
```

## Миграции

```bash
cd backend
uv run alembic upgrade head
uv run alembic revision --autogenerate -m "change description"
uv run alembic check   # нет ли расхождений между моделями и БД
```
