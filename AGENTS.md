# AGENTS.md

Практический гид для AI-агентов и контрибьюторов. Не второй README: здесь
команды, инварианты и ловушки, а не описание продукта.

## Источники истины

- Код и тесты — окончательный источник поведения; OpenAPI (`/docs` на
  backend) — источник схем API.
- `README.md` — вход и быстрый старт; `docs/api.md` — маршруты и форматы;
  `docs/domain-rules.md` — бизнес-правила; `docs/operations.md` — переменные
  окружения, топология, миграции и CI; `frontend/README.md` — фронтенд и e2e;
  `docs/runbook/` — эксплуатация; `docs/decisions/` — ADR.
- Меняете контракт API, правило или переменную окружения — обновите
  соответствующий документ и тесты в том же изменении.

## Карта репозитория

```text
backend/
  main.py                 # FastAPI, CORS, lifespan
  core/                   # config, database, auth/JWT, media, rate limit, logging
  api/v1/
    users/                # регистрация, вход, профиль, автопоиск, push
    orders/               # заказы и отклики
    chat/                 # чаты и сообщения
    uploads/              # загрузка изображений
    ws/                   # WebSocket чатов
    admin/                # админ-статистика и аудит
  alembic/versions/       # миграции
  tests/                  # pytest (транзакции с откатом)
  scripts/                # create_admin, generate_vapid_keys, normalize_tree_types,
                          # purge_refresh_tokens, cleanup_media
frontend/
  src/app|pages|widgets|features|entities|api|shared
  e2e/                    # Playwright-сценарии
docs/                     # api, domain-rules, operations, runbook, decisions, releases
```

Backend-модули обычно делятся на `models` (SQLAlchemy), `schemas` (Pydantic),
`services` (бизнес-логика) и `routers` (HTTP + проверка прав).

## Команды

### Backend

```bash
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn main:app --reload
uv run pytest --cov=api --cov=core
uv run ruff check .
uv run alembic check
uv run python scripts/create_admin.py --email admin@example.com --username admin
uv run python scripts/generate_vapid_keys.py
```

`create_admin.py` спрашивает пароль интерактивно; для CI/скриптов добавьте
`--password 'StrongPass123'`. Тестам нужна БД `gisorders_test` с PostGIS
(создаётся `backend/init-db.sh`).

### Frontend

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm dev
pnpm test
pnpm typecheck
pnpm build
pnpm exec playwright install chromium webkit
pnpm e2e
```

E2E требуют запущенных backend и Postgres, а также администратора
`admin_test@example.com` (см. `frontend/README.md`). Для Linux при нехватке
системных библиотек: `pnpm exec playwright install-deps`.

## Инварианты

- **Пакетный менеджер — pnpm.** Node 22+, pnpm 12.5.1 (поле `packageManager`
  в `frontend/package.json`). Не используйте npm/yarn; зависимости и lock-файл
  меняйте через pnpm.
- **Backend коммитит мутации до ответа.** Эндпоинты, меняющие данные, вызывают
  `await session.commit()` до возврата; `session_getter` коммитит после
  успешного запроса и откатывает при исключении. Не полагайтесь только на
  «неявный» коммит в фоне — это ломало регистрацию и сброс пароля.
- **Форматы списков.** `/users/` и `/orders/admin` возвращают объект
  `{users|orders, total}` и `X-Total-Count`; остальные списки — голые массивы.
  Фронтенд терпит оба формата для users и admin orders. Детали — `docs/api.md`.
- **Web Push.** `endpoint` глобально уникален (индекс
  `uq_push_subscriptions_endpoint`), а не уникален по паре `(user_id,
  endpoint)`. Ответы push-сервиса 400/404/410/413 удаляют подписку;
  401/403/429/5xx — сохраняют. VAPID-ключи задаются парой и валидируются при
  старте. Активный service worker — `/push-sw.js`; сгенерированный `/sw.js`
  не регистрируется.
- **Миграции.** Добавляйте новую ревизию, не редактируйте применённую.
  Запускайте `uv run alembic check`. Dev-БД может оказаться «впереди» после
  правки ещё не выпущенной ревизии — пересоздайте её или откатитесь/`stamp` до
  предыдущей.
- **Тесты.** На каждый багфикс — регрессионный тест. Порог покрытия backend —
  75% (`backend/pyproject.toml`). `pnpm test` намеренно исключает `e2e/`.
- **UI и docs — на русском**, интерфейс mobile-first.
- **Не коммитьте** `.env`, секреты, `frontend/test-results/`,
  `frontend/playwright-report/`, `dist/`, `node_modules`.
- **Коммиты — Conventional Commits** (`feat(scope): ...`, `fix(scope): ...`).

## Чек-лист изменения

1. Прочитайте контекст: `README.md`, профильный документ из `docs/`, код и
   тесты рядом.
2. Воспроизведите баг или напишите падающий тест до фикса.
3. Запустите focused-тесты затронутого модуля.
4. Прогоните полные гейты: backend — `ruff` + `pytest`; frontend — `test`,
   `typecheck`, `build`; при изменении UI/e2e — `pnpm e2e`.
5. Просмотрите `git diff` и `git diff --check`; убедитесь, что нет секретов и
   артефактов.
6. Сделайте коммит в Conventional Commits; не смешивайте несвязанные правки.

## Известные ловушки

- WebKit в e2e требует системных библиотек:
  `pnpm exec playwright install-deps`.
- E2E создают больше десяти входов за минуту: поднимайте backend с лимитами
  `LOGIN_RATE_LIMIT=1000`, `FORGOT_PASSWORD_RATE_LIMIT=1000`,
  `REGISTER_RATE_LIMIT=1000` (см. `frontend/README.md`).
- `globalSetup` сам регистрирует заказчика и исполнителя, но администратора
  нужно создать заранее через `scripts/create_admin.py`.
- Автопоиск и Web Push вне `localhost` работают только по HTTPS; смена
  VAPID-ключей требует пересборки frontend и повторной подписки.
- В production backend не публикует порт: проверяйте `/health` через nginx
  (`${FRONTEND_PORT:-8080}`), а не `:8000`.
- Сгенерированный `/sw.js` не используется; не «починяйте» push, регистрируя
  его вместо `/push-sw.js`.
