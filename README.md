# GisOrders

Сервис для заказа валки и спила деревьев: заказчик создаёт заказ с координатами
и характеристиками дерева, исполнители отправляют отклики, а по каждому отклику
автоматически открывается чат между участниками.

Проект состоит из FastAPI-бэкенда и React SPA (PWA) с картой, чатами и
real-time обновлениями.

## Что умеет

- **Заказчик** — публикует заказ с координатами на карте, фотографиями и
  характеристиками дерева, выбирает исполнителя из откликов, общается в чате
  и закрывает заказ (в работе — после подтверждения выполнения исполнителем).
- **Исполнитель** — ищет доступные заказы в ленте и на карте, отправляет
  отклики, общается с заказчиком в чате и подтверждает выполнение работы.
- **Админ-панель** — сводная статистика, управление пользователями (поиск,
  блокировка, права, удаление), все заказы сервиса и журнал действий.
- **Realtime-чаты** — WebSocket-события чата: новые сообщения, прочтение и
  индикатор набора текста; чат создаётся автоматически при отклике.
- **PWA** — манифест, иконки и standalone-режим приложения.
- **Автопоиск и Web Push** — настройка точки и радиуса для исполнителя,
  браузерные уведомления о новых заказах рядом, событиях заказа и чата.

## Как это выглядит

<p>
  <a href="docs/images/feed-mobile.webp"><img src="docs/images/feed-mobile.webp" alt="Лента исполнителя: автопоиск включён, заказы рядом" width="280"></a>
  <a href="docs/images/map-auto-search.webp"><img src="docs/images/map-auto-search.webp" alt="Карта заказов с включённым автопоиском" width="280"></a>
</p>
<p>
  <a href="docs/images/admin-dashboard.webp"><img src="docs/images/admin-dashboard.webp" alt="Админ-панель: статистика и динамика заказов" width="720"></a>
</p>

Лента и карта — мобильный вид исполнителя; дашборд — админ-панель.

## Быстрый старт

### Требования

- Docker и Docker Compose — dev-контур и production;
- Python 3.12+ и uv — локальный запуск backend;
- Node.js 22+ и pnpm 12.5.1 — frontend.

### Dev-контур (Docker)

```bash
cp .env.example .env          # заполнить POSTGRES_* и JWT_SECRET_KEY
docker compose up -d --build  # postgres + backend (dev)
curl http://localhost:8000/health
```

API доступно на `http://localhost:8000/api/v1` (порт — `BACKEND_PORT`),
интерактивная документация OpenAPI — на `http://localhost:8000/docs`.
Миграции выполняются автоматически при старте backend; при первом создании
тома Postgres скрипт `backend/init-db.sh` создаёт тестовую БД `gisorders_test`
с PostGIS.

### Локальный backend

Нужны запущенный PostgreSQL (например, из dev-контура) и заполненный корневой
`.env` с `DB_URL` и `JWT_SECRET_KEY`; backend читает `.env` из корня проекта.

```bash
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn main:app --reload
```

### Frontend

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm dev
```

Приложение откроется на `http://127.0.0.1:5173`. Vite проксирует `/api`
(включая WebSocket) и `/media` на `http://127.0.0.1:8000`, поэтому backend
должен быть уже запущен. Подробности, включая `.env.local` и e2e, — в
[`frontend/README.md`](frontend/README.md).

### Production

Production-контур поднимает PostGIS, Redis, backend (2 воркера uvicorn) и nginx
с собранным SPA; наружу публикуется только nginx на `${FRONTEND_PORT:-8080}`,
а backend доступен лишь внутри сети `gis-network`. Миграции применяются
автоматически при старте контейнера.

```bash
cp .env.example .env
docker compose -f docker-compose.prod.yml up -d --build
curl http://localhost:${FRONTEND_PORT:-8080}/health
```

Переменные окружения, нормализация пород и эксплуатационные детали — в
[`docs/operations.md`](docs/operations.md), пошаговый деплой — в
[`docs/runbook/deployment.md`](docs/runbook/deployment.md).

## Стек

| Слой | Технологии |
|---|---|
| Бэкенд | Python 3.12+, FastAPI, Uvicorn, SQLAlchemy 2.0 (async) + asyncpg, PostgreSQL + PostGIS (GeoAlchemy2, Shapely), Alembic, Pydantic v2 + pydantic-settings, JWT (PyJWT, HS256), bcrypt, Web Push (pywebpush), Redis (опционально), pytest + httpx, uv |
| Фронтенд | React 19, Vite, TypeScript, React Query, React Router, Zustand, Leaflet + OpenStreetMap, Tailwind CSS, PWA (vite-plugin-pwa), Vitest + Testing Library, Playwright |

## Структура

```text
backend/
├── main.py                  # точка входа, CORS, lifespan
├── core/                    # конфиг, БД, JWT, медиа, rate limiting, логирование
├── api/v1/
│   ├── users/               # регистрация, вход, профиль, автопоиск, push
│   ├── orders/              # заказы и отклики
│   ├── chat/                # чаты и сообщения
│   ├── uploads/             # загрузка изображений
│   ├── ws/                  # WebSocket-события чатов
│   └── admin/               # статистика и журнал административных действий
├── alembic/versions/        # миграции
├── tests/                   # pytest: фикстуры и интеграционные тесты
└── scripts/                 # create_admin, VAPID, нормализация, очистка
```

```text
frontend/
├── e2e/                     # Playwright-сценарии
├── public/push-sw.js        # service worker Web Push
└── src/
    ├── api/                 # HTTP-клиенты, токены и ошибки
    ├── app/                 # провайдеры, роутинг, глобальные стили
    ├── pages/               # экраны приложения
    ├── widgets/             # композитные блоки (шапка, карта, карточки)
    ├── features/            # действия: auto-search, notifications (push) и др.
    ├── entities/            # модели и утилиты сущностей
    └── shared/              # UI-кит, конфиг и утилиты
```

Backend-модули обычно делятся на `models` (SQLAlchemy), `schemas` (Pydantic),
`services` (бизнес-логика) и `routers` (HTTP + проверка прав).

## Тесты и CI

### Бэкенд

Тестам нужна отдельная БД `gisorders_test` с PostGIS (создаётся
`backend/init-db.sh` в dev-контуре); каждый тест выполняется в транзакции с
откатом.

```bash
cd backend
uv run pytest --cov=api --cov=core --cov-report=term-missing  # порог покрытия 75%
uv run ruff check .
```

### Фронтенд

```bash
cd frontend
pnpm test          # unit/component-тесты (Vitest + MSW)
pnpm typecheck     # tsc -b
pnpm build         # production-сборка
pnpm e2e           # Playwright: backend :8000 + Vite :5173
```

E2E требуют запущенного backend и администратора, созданного заранее:

```bash
cd backend
uv run python scripts/create_admin.py --email admin_test@example.com \
  --username admin_test --password Testpass123
```

Для полного локального прогона поднимите backend с лимитами как в CI
(`LOGIN_RATE_LIMIT=1000`, `FORGOT_PASSWORD_RATE_LIMIT=1000`,
`REGISTER_RATE_LIMIT=1000`). Сценарии и переменные e2e описаны в
[`frontend/README.md`](frontend/README.md).

CI (`.github/workflows/ci.yml`): `test` — миграции, `alembic check`, `ruff`,
pytest с покрытием ≥75% и `pip-audit`; `frontend` — `pnpm audit --prod`,
unit-тесты, typecheck и build; `e2e` — Playwright; `docker` — сборка
production-образов и Trivy (CRITICAL/HIGH); `security` — информационный Trivy
по сторонним образам.

## Документация

- [`docs/api.md`](docs/api.md) — API, форматы списков, realtime и медиа.
- [`docs/domain-rules.md`](docs/domain-rules.md) — статусы, аутентификация,
  заказы и отклики, автопоиск и Web Push.
- [`docs/operations.md`](docs/operations.md) — переменные окружения,
  production-топология, миграции, обслуживание и CI.
- [`frontend/README.md`](frontend/README.md) — фронтенд, Vite, тесты и e2e.
- [`docs/runbook/README.md`](docs/runbook/README.md) — деплой, backup/restore,
  обслуживание, мониторинг и инциденты.
- [`docs/decisions/README.md`](docs/decisions/README.md) — индекс архитектурных
  решений (ADR).
- [`docs/releases/`](docs/releases/) — заметки релизов; [`CHANGELOG.md`](CHANGELOG.md)
  — история изменений.
- [`scripts/README.md`](scripts/README.md) — скрипты резервного копирования и
  восстановления.
- [`AGENTS.md`](AGENTS.md) — команды, инварианты и чек-лист для агентов.

## Обслуживание

```bash
cd backend
# раз в сутки: удалить истёкшие refresh-токены
uv run python scripts/purge_refresh_tokens.py

# неиспользуемые изображения: сначала посмотреть, затем удалить старше 24 часов
uv run python scripts/cleanup_media.py --dry-run
uv run python scripts/cleanup_media.py --min-age-hours 24
```

В production команды выполняются внутри контейнера backend; расписание и
детали — в [`docs/runbook/maintenance.md`](docs/runbook/maintenance.md) и
[`docs/operations.md`](docs/operations.md).
