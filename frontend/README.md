# GisOrders — фронтенд

SPA на React 19, Vite и TypeScript. Приложение работает с API бэкенда через
`/api/v1`; в dev-режиме Vite проксирует `/api` и `/media` на
`http://127.0.0.1:8000` (см. `vite.config.ts`).

**Документация проекта:** [API](../docs/api.md) ·
[бизнес-правила](../docs/domain-rules.md) ·
[эксплуатация](../docs/operations.md) · [AGENTS.md](../AGENTS.md).

## Требования

- Node.js 22+ и pnpm 12.5.1
- запущенный бэкенд на `http://127.0.0.1:8000` (подробности — в корневом
  `README.md`)
- для e2e — браузеры Playwright (ставятся отдельной командой, см. ниже)

## Установка

```bash
cd frontend
pnpm install --frozen-lockfile
cp .env.example .env.local   # при необходимости: VITE_API_BASE_URL, VITE_FEATURE_SEARCH, VITE_WS_URL, VITE_VAPID_PUBLIC_KEY
```

Для Web Push (автопоиск) нужен `VITE_VAPID_PUBLIC_KEY` — тот же публичный
ключ, что `VAPID_PUBLIC_KEY` бэкенда (из пары с `VAPID_PRIVATE_KEY`).
Сгенерировать пару: `cd ../backend && uv run python scripts/generate_vapid_keys.py`.
Локально положите ключ в `frontend/.env.local` (в Git и Docker-образ не
попадает); для production-сборки `docker-compose.prod.yml` передаёт его как
build-arg из корневого `.env`. Без ключа включение push недоступно и UI
показывает «Уведомления не настроены». После смены ключа фронтенд нужно
пересобрать.

## Разработка

```bash
pnpm dev
```

Приложение откроется на `http://127.0.0.1:5173`. Бэкенд должен быть запущен
отдельно; Vite сам проксирует API и WebSocket-соединения чата.

## Тесты и проверки

```bash
pnpm test          # unit/component-тесты (Vitest + MSW)
pnpm typecheck     # проверка типов (tsc -b)
pnpm build         # production-сборка в dist/
```

`pnpm test` намеренно исключает каталог `e2e/`: сценарии Playwright запускаются
отдельной командой и не должны попадать в jsdom-окружение Vitest.

## E2E-тесты

```bash
# один раз: скачать браузеры
pnpm exec playwright install chromium webkit
# если системе не хватает библиотек (Linux): pnpm exec playwright install-deps

pnpm e2e
```

Конфигурация — `playwright.config.ts`. Сценарии лежат в `e2e/`:

| Файл | Что проверяет |
|---|---|
| `auth-feed-proposal.spec.ts` | вход исполнителя, поиск заказа в ленте, отправка отклика |
| `create-order.spec.ts` | создание заказа через форму и его удаление |
| `accept-and-chat.spec.ts` | принятие отклика, открытие чата и доставка сообщения исполнителю |
| `close-order.spec.ts` | закрытие заказа заказчиком через диалог подтверждения |
| `password-reset.spec.ts` | запрос сброса пароля через форму |
| `admin-users.spec.ts` | модерация пользователя в админ-панели и запрет доступа для не-администратора |
| `auto-search-push.spec.ts` | включение автопоиска исполнителем и регистрация push-подписки в мокнутом Push API (только Chromium) |

Тесты запускаются в двух проектах: `desktop-chrome` (Chromium) и
`mobile-safari` (эмуляция iPhone 13 в WebKit). Один worker выбран специально:
это не превышает лимит попыток входа и дневной лимит откликов на бэкенде.

В `auto-search-push.spec.ts` браузерный Push API не используется по-настоящему:
`page.addInitScript` до входа подменяет `Notification.requestPermission`
(возвращает `granted`), `navigator.serviceWorker.register`,
`pushManager.getSubscription`/`subscribe` и `getKey`; подписка получает
стабильный endpoint на разрешённом хосте `fcm.googleapis.com`, поэтому
автоматическая регистрация при входе и клик по переключателю не создают две
разные подписки. В WebKit подменить Push API для проверки не удаётся, поэтому
сценарий там пропускается (`test.skip`). Для запуска Vite в
`playwright.config.ts` подставляется тестовый `VITE_VAPID_PUBLIC_KEY`, если
переменная не задана в окружении (в CI она задаётся явно).

Playwright сам запускает `pnpm dev`, если сервер ещё не работает, и
переиспользует уже запущенный (`reuseExistingServer`). Перед запуском должны
быть подняты бэкенд и база данных.

### Переменные окружения

| Переменная | По умолчанию |
|---|---|
| `E2E_BASE_URL` | `http://127.0.0.1:5173` |
| `E2E_API_URL` | `http://127.0.0.1:8000` (используется `globalSetup`) |
| `E2E_CUSTOMER_EMAIL` | `customer_test@example.com` |
| `E2E_EXECUTOR_EMAIL` | `executor_test@example.com` |
| `E2E_ADMIN_EMAIL` | `admin_test@example.com` |
| `E2E_CUSTOMER_USERNAME` / `E2E_EXECUTOR_USERNAME` | выводятся из email при регистрации |
| `E2E_PASSWORD` | `Testpass123` |

### Тестовые аккаунты

Перед прогоном Playwright выполняет `globalSetup` (`e2e/global-setup.ts`):
он пытается войти в аккаунты заказчика и исполнителя, а если их нет —
регистрирует через API (`POST /api/v1/users/register`), терпимо относясь к
`409` при повторном запуске. Поэтому для e2e достаточно поднять бэкенд и
Postgres: отдельный сид-скрипт не нужен.

Администратора `globalSetup` не создаёт: публичная регистрация не может выдать
`is_admin`. Перед первым запуском (и в CI) создайте его неинтерактивно:

```bash
cd ../backend
uv run python scripts/create_admin.py --email admin_test@example.com \
  --username admin_test --password Testpass123
```

`admin-users.spec.ts` дополнительно регистрирует одноразового пользователя
через API, модерирует его и удаляет. Если аккаунт уже существует, скрипт
`create_admin.py` просто выдаст ему права администратора.

E2E-тесты создают собственные заказы с уникальными названиями (метка времени)
и удаляют их после проверки, поэтому повторные прогоны не засоряют ленту.
Исключение — неудачный прогон: созданные данные могут остаться, их можно
удалить через «Мои заказы» или API.

Полный набор (16 тестов: 8 сценариев × 2 проекта; сценарий автопоиска в
WebKit пропускается, поэтому фактически выполняется 15) выполняет больше
десяти входов за минуту и регистрирует одноразовых пользователей, поэтому для
локального прогона поднимите бэкенд с поднятыми лимитами, как это делает CI:

```bash
LOGIN_RATE_LIMIT=1000 \
FORGOT_PASSWORD_RATE_LIMIT=1000 \
REGISTER_RATE_LIMIT=1000 \
  uv run uvicorn main:app --host 127.0.0.1 --port 8000
```

Артефакты Playwright (`test-results/`, `playwright-report/`) не коммитятся.
