# API GisOrders

Справочник по HTTP/WebSocket API. Источник истины — код и OpenAPI
(`/docs` в dev-окружении); бизнес-правила вынесены в
[`domain-rules.md`](domain-rules.md), переменные окружения и эксплуатация — в
[`operations.md`](operations.md). Навигация по проекту — в
[`../README.md`](../README.md).

- HTTP/WebSocket-маршруты API смонтированы под префиксом `/api/v1`
  (`backend/api/__init__.py`). Исключения: `/health`, `/media` и
  OpenAPI-документация.
- Авторизация — `Authorization: Bearer <access_token>` (JWT, HS256). Публичные
  маршруты: регистрация, вход, refresh/logout (по refresh-токену), сброс
  пароля и подтверждение email.
- Тела запросов и ответов — JSON (`Content-Type: application/json`), кроме
  `POST /uploads/images` (multipart) и OAuth2-формы `POST /users/login`.
- OpenAPI: `/docs` (Swagger UI), `/redoc`, `/openapi.json` — только вне
  production; в production эти маршруты отключены.
- Каждый HTTP-ответ содержит `X-Request-ID`; CORS-ответы отдают
  `X-Total-Count` наружу.

## Ошибки и статусы

Ошибки приложения возвращаются как JSON:

```json
{"detail": "Текст ошибки", "error_code": "some_error_code"}
```

Дополнительно могут присутствовать `field`, `resource`, `resource_id`.
Ошибки валидации FastAPI/Pydantic имеют формат
`{"detail": [{"msg": "...", "loc": [...]}]}`.

| Статус | Когда используется |
|---|---|
| `400` | Нарушение бизнес-правила или некорректный запрос (например, собственный заказ, пустой файл, невалидное изображение, превышение квоты загрузок) |
| `401` | Неверные учётные данные (`invalid_credentials`), нет токена, токен истёк/недействителен, неверный или отсутствующий refresh-токен, неверный `current_password` (`invalid_password`, `password_required`), недействительный/истёкший токен сброса пароля (`password_reset_token_invalid`) или подтверждения email (`email_verification_token_invalid`) |
| `403` | Недостаточно прав, аккаунт заблокирован, неверный `Origin` для cookie-запроса, недействительная подпись `/media`. На краю nginx возвращается JSON `403` с `error_code`: `ip_blocked` — IP в блоклисте Tor exit/Spamhaus DROP (`{"detail":"Доступ с вашего IP ограничен","error_code":"ip_blocked"}`), `forbidden` — метод не разрешён для `/health`/`/media/` (`limit_except GET`, разрешены только `GET`/`HEAD`) |
| `404` | Ресурс не найден |
| `409` | Конфликт состояния (заказ/отклик/чат уже закрыт или уже обработан, дубликат отклика, лимит/ограничение состояния) |
| `413` | Тело запроса больше `MAX_REQUEST_BODY_BYTES` (`error_code: payload_too_large`, включая ответ nginx на краю) или файл больше `MEDIA_MAX_UPLOAD_SIZE_MB` (`error_code: file_too_large`) |
| `422` | Ошибка валидации схемы запроса |
| `429` | Сработал rate limit (`error_code: rate_limited`, заголовок `Retry-After`, включая ответы nginx на краю) или исчерпан суточный лимит откликов (`daily_proposal_limit`; без `Retry-After`) |
| `503` | `GET /health` не смог подключиться к БД (`database_unavailable`) |

## Маршруты

### Пользователи

| Метод и путь | Примечание |
|---|---|
| `POST /users/register` | Регистрация; возвращает `UserResponse`. Лимит `REGISTER_RATE_LIMIT` на IP |
| `POST /users/login` | OAuth2 form-data (`username`, `password`); возвращает `access_token` и `user` (refresh в cookie) |
| `POST /users/login/json` | JSON `{email, password}`; то же, что `/login` |
| `POST /users/refresh` | Ротация refresh-токена из тела или cookie; возвращает новую пару |
| `POST /users/logout` | Отзыв refresh-токена текущей сессии и очистка cookie; `204` |
| `POST /users/forgot-password` | Запрос сброса пароля; не раскрывает существование email |
| `POST /users/reset-password` | Установка нового пароля по одноразовому токену |
| `POST /users/verify-email` | Подтверждение email по токену |
| `GET /users/me` | Текущий пользователь |
| `PATCH /users/me` | Частичное обновление; смена email требует `current_password` и отзывает все refresh-токены |
| `DELETE /users/me` | Удаление своего аккаунта; в теле обязателен `current_password`; `204` |
| `POST /users/me/password` | Смена пароля (`current_password`, `new_password`); отзывает все refresh-токены; `204` |
| `GET /users/{user_id}` | Себе/админу — полный `UserResponse`, остальным — публичный `{id, username}` |
| `GET /users/` | **admin**: `page`, `per_page`, `search`, `is_active`, `is_admin`; `X-Total-Count`; ответ `{users, total}` |
| `PATCH /users/{user_id}` | **admin**: обновление, включая `is_admin`/`is_active`; свой аккаунт нельзя (`400`, `self_update_forbidden`); `is_active=false` здесь не отзывает refresh-токены (в отличие от `/block`) |
| `DELETE /users/{user_id}` | **admin**: удаление; себя нельзя (`400`, `self_deletion_forbidden`); `204` |
| `POST /users/{user_id}/block` | **admin**: блокировка и отзыв всех refresh-токенов; себя нельзя (`400`, `self_block_forbidden`) |
| `POST /users/{user_id}/unblock` | **admin**: разблокировка; изменение статуса своего аккаунта запрещено (`400`, `self_block_forbidden`) |

### Автопоиск и push

| Метод и путь | Примечание |
|---|---|
| `GET /users/me/auto-search` | Настройки автопоиска `{enabled, lat, lon, radius_km}` или `null` |
| `PUT /users/me/auto-search` | Тело `{lat, lon, radius_km}`; создаёт/обновляет и включает автопоиск |
| `DELETE /users/me/auto-search` | Удаляет настройку автопоиска идемпотентно; `204` |
| `POST /users/push/subscribe` | Подписка на Web Push: `endpoint`, `p256dh_key`, `auth_key`, `user_agent` |
| `DELETE /users/push/subscribe?endpoint=<url>` | Отписка текущего пользователя по query-параметру `endpoint`; `204`, если подписка не найдена — `404` |
| `GET /users/push/subscriptions` | Список подписок текущего пользователя; голый массив |

### Заказы

| Метод и путь | Примечание |
|---|---|
| `POST /orders/` | Создание заказа; после коммита запускается push для автопоиска |
| `GET /orders/my?order_status=<статус>` | Заказы текущего заказчика; `order_status` необязателен; голый массив |
| `GET /orders/available` | Доступные заказы; `user_lat` и `user_lon` обязательны, `radius_km` (1–50, по умолчанию 10), `min_price`, `max_price`, `tree_type`, `search`, `max_height`, `page`, `per_page`, `sort_by` (`created_at\|deadline\|min_price`), `sort_order` (`asc\|desc`); `X-Total-Count`; голый массив |
| `GET /orders/{order_id}` | Заказ по ID |
| `PATCH /orders/{order_id}` | Обновление: владелец только для `open`, админ — в любом статусе; `lat`/`lon` передаются вместе |
| `DELETE /orders/{order_id}` | Удаление: владелец (кроме `assigned`) или админ; `204` |
| `POST /orders/{order_id}/close` | Закрытие: владелец или админ; тело `{cancellation_reason?}` обязательно (даже `{}`; без тела — `422`). Владелец не может закрыть `assigned` до подтверждения исполнителя, админ может |
| `POST /orders/{order_id}/confirm` | Подтверждение выполнения исполнителем (автор принятого отклика, статус `assigned`); возвращает `{id, status, executor_confirmed_at}` |
| `GET /orders/admin` | **admin**: `page`, `per_page`, `status`, `customer_id`, `tree_type`, `search`, `sort_by` (`created_at\|deadline\|min_price`), `sort_order` (`asc\|desc`); `X-Total-Count`; ответ `{orders, total}` |

### Админ-панель

| Метод и путь | Примечание |
|---|---|
| `GET /admin/stats` | **admin**: `users {total, active, blocked, admins}`, `orders {total, open, assigned, completed, closed}`, `proposals {total, pending, accepted, rejected}`, `chats {total, active, inactive}`, `messages {total, unread}`; `orders_daily [{date, created}]` — 14 UTC-дней по `created_at` (нулевые дни заполнены) |
| `GET /admin/audit` | **admin**: журнал административных действий; `page`, `per_page`, `action`, `actor_id`, `target_type`, `target_id`, `date_from`, `date_to`, `sort_order` (`asc\|desc`); `X-Total-Count`; ответ `{entries, total}` |

### Отклики

| Метод и путь | Примечание |
|---|---|
| `POST /orders/{order_id}/proposals` | Создание отклика: `proposed_price` (>0), `message` (необязательно, до 1000) |
| `GET /orders/{order_id}/proposals` | Отклики заказа (владелец заказа или админ); голый массив |
| `GET /orders/proposals/my` | Отклики текущего исполнителя с вложенным `order`; голый массив |
| `GET /orders/proposals/{proposal_id}` | Отклик по ID (автор, владелец заказа или админ) |
| `PATCH /orders/proposals/{proposal_id}` | Редактирование (автор или админ); только `pending` и открытый заказ |
| `DELETE /orders/proposals/{proposal_id}` | Отзыв (автор или админ); только `pending`; закрывает связанный чат; `204` |
| `POST /orders/{order_id}/proposals/{proposal_id}/accept` | **владелец заказа или admin**: выбор исполнителя; заказ становится `assigned`, остальные отклики отклоняются, их чаты закрываются |

### Чаты

| Метод и путь | Примечание |
|---|---|
| `GET /chats/my` | Активные чаты текущего пользователя; голый массив |
| `GET /chats/unread/count` | Общее число непрочитанных: `{unread_count}` |
| `GET /chats/{chat_id}?limit=50&offset=0` | Чат с сообщениями (участник чата); `limit` 1–200, `offset` ≥ 0; сообщения от старых к новым |
| `POST /chats/{chat_id}/messages` | Отправка сообщения: `{text}` (1–2000 символов) |
| `POST /chats/{chat_id}/read` | Помечает сообщения собеседника прочитанными; возвращает `{message}` |
| `POST /chats/{chat_id}/close` | Закрытие чата участником; у принятого отклика напрямую закрыть нельзя |

### Загрузки

| Метод и путь | Примечание |
|---|---|
| `POST /uploads/images` | multipart-поле `file`; ответ `{url, width, height, size, content_type}` с уже подписанным `url` |
| `/media/...` | Статика только по подписанной ссылке `?exp=...&sig=...` (см. раздел «Медиа») |

### Realtime

| Метод и путь | Примечание |
|---|---|
| `WS /ws/chats/{chat_id}` | Полный путь `/api/v1/ws/chats/{chat_id}`; авторизация первым кадром `auth` (см. раздел «Realtime») |

### Система

| Метод и путь | Примечание |
|---|---|
| `GET /health` | Вне `/api/v1`; проверяет соединение с БД (`SELECT 1`). Успех — `{status: "ok", database: "ok"}`, ошибка — `503` |
| `GET /docs`, `GET /redoc`, `GET /openapi.json` | Только вне production; в production маршруты отсутствуют |

## Контракты списковых ответов

Backend использует два формата списков; фронтенд для части админских экранов
терпит оба.

**Обёрнутые ответы:**

- `GET /users/` → `{"users": [...], "total": N}` и заголовок
  `X-Total-Count: N`;
- `GET /orders/admin` → `{"orders": [...], "total": N}` и
  `X-Total-Count: N`;
- `GET /admin/audit` → `{"entries": [...], "total": N}` и
  `X-Total-Count: N`.

**Голые массивы:**

- `GET /orders/my` → `[...]`;
- `GET /orders/available` → `[...]`, при этом общее число совпадений (с учётом
  фильтров, без пагинации) отдаётся в `X-Total-Count`;
- `GET /orders/proposals/my` → `[...]`;
- `GET /orders/{order_id}/proposals` → `[...]`;
- `GET /chats/my` → `[...]`;
- `GET /users/push/subscriptions` → `[...]`.

Фронтенд принимает и обёрнутый ответ, и голый массив (с `X-Total-Count` как
источником `total`) для `GET /users/` (`frontend/src/api/users.ts`) и
`GET /orders/admin` (`frontend/src/api/orders.ts`); аналогично для
`GET /admin/audit` (`frontend/src/api/audit.ts`). `X-Total-Count` проброшен
через CORS (`expose_headers` в `backend/main.py`).

## Realtime

WebSocket-канал событий конкретного чата:
`ws://<host>/api/v1/ws/chats/{chat_id}` (за TLS —
`wss://<host>/api/v1/ws/chats/{chat_id}`; для production префикс задаётся
через `VITE_WS_URL` или выводится из текущего хоста). Браузерный WebSocket не
передаёт `Authorization`, поэтому после подключения клиент первым кадром
отправляет:

```json
{"type": "auth", "token": "<access_token>"}
```

На ожидание кадра даётся `WS_AUTH_TIMEOUT_SECONDS` (по умолчанию 10 секунд).
При успехе сервер присылает:

```json
{"type": "auth.ok", "chat_id": 1, "user_id": 2}
```

Клиентские события:

- `{"type": "typing", "is_typing": true}` — рассылается другим подключениям
  чата как `{"type": "typing", "chat_id": ..., "user_id": ..., "is_typing": ...}`;
- `{"type": "read"}` — помечает сообщения прочитанными и рассылает
  `{"type": "message.read", "chat_id": ..., "user_id": ..., "count": ...}`;
- `{"type": "ping"}` — сервер отвечает `{"type": "pong"}`; штатный клиент
  отправляет `ping` каждые 25 секунд, чтобы поддерживать соединение живым.

Серверные события:

- `message.created` — после отправки сообщения через REST
  (`POST /chats/{chat_id}/messages`), содержит `message`;
- `message.read`, `typing`, `pong`, `auth.ok`;
- `error` — например, `unknown_event` (с `event_type`), `invalid_json`,
  `invalid_event`, `rate_limited` (с `retry_after`);
- сервис также публикует события заказов/откликов (`order.assigned`,
  `order.closed`, `order.completed_by_executor`, `proposal.created`,
  `proposal.accepted`) с индексами `user_id`/`order_id`; их получают
  подключения соответствующих пользователей/заказов.

Лимиты соединения по умолчанию: размер входящего кадра — 4096 байт,
60 событий за 10 секунд, простой — 90 секунд; они настраиваются через
`WS_MAX_MESSAGE_BYTES`, `WS_EVENT_RATE_LIMIT`,
`WS_EVENT_RATE_WINDOW_SECONDS` и `WS_IDLE_TIMEOUT_SECONDS`. При превышении
лимита частоты сервер присылает `error` с `error_code: "rate_limited"` и
`retry_after`, затем закрывает соединение. Протокольный предел uvicorn —
`--ws-max-size 65536`: кадры больше `WS_MAX_MESSAGE_BYTES` (4096), но не
больше 65536 байт приложение закрывает кодом `4409`, а кадры больше 65536
байт отклоняет uvicorn кодом `1009`.

Сама отправка сообщений остаётся REST-эндпоинтом. Коды закрытия:

| Код | Причина |
|---|---|
| `4401` | Токен не передан/недействителен/истёк, неверный первый кадр или таймаут авторизации |
| `4403` | Пользователь не участник чата или аккаунт заблокирован |
| `4404` | Чат не найден |
| `4408` | Простой: клиент не присылал кадры дольше `WS_IDLE_TIMEOUT_SECONDS` (`idle_timeout`) |
| `4409` | Входящий кадр больше `WS_MAX_MESSAGE_BYTES` байт (`message_too_large`) |
| `4429` | Превышен лимит событий `WS_EVENT_RATE_LIMIT` за `WS_EVENT_RATE_WINDOW_SECONDS` (`rate_limited`) |

## Медиа

Каталог `/media` не публичен. API отдаёт ссылки вида
`/media/images/<uuid>.webp?exp=<unix>&sig=<hmac>`:

- `exp` — Unix-время истечения; TTL задаётся `MEDIA_URL_TTL_SECONDS`
  (по умолчанию 86400, минимум 60);
- `sig` — HMAC-SHA256 в hex от строки `f"{path}:{exp}"` с ключом
  `b"media:" + secret`, где `secret` — `MEDIA_SIGNING_KEY`, а если он не
  задан — `JWT_SECRET_KEY`.

Подпись проверяется при каждом запросе `/media`; без `exp`/`sig`, при
неверной подписи или истечении срока отдаётся `403` (текст «Ссылка
недействительна или истекла»). Успешный ответ получает
`Cache-Control: private, max-age=300`.

В БД и входящих запросах хранится канонический путь без query
(`/media/images/<uuid>.webp`): ответы API подписывают его на лету, а
`POST /uploads/images` возвращает подписанный URL для немедленного preview.
Внешние URL (не начинающиеся с `/media/`) не подписываются и не изменяются.
При отсутствии `MEDIA_SIGNING_KEY` используется `JWT_SECRET_KEY`; его ротация
инвалидирует уже выданные ссылки до повторной подписи через API. Подробнее —
[`decisions/media-access.md`](decisions/media-access.md) и
[`domain-rules.md`](domain-rules.md#загрузки-и-медиа).

## Связанные документы

- [`domain-rules.md`](domain-rules.md) — статусы, лимиты, безопасность,
  автопоиск/push и realtime-семантика.
- [`operations.md`](operations.md) — переменные окружения, топология, миграции
  и CI.
- [`../README.md`](../README.md) — быстрый старт и обзор проекта.
- [`../backend/api/v1/users/routers.py`](../backend/api/v1/users/routers.py),
  [`../backend/api/v1/orders/routers.py`](../backend/api/v1/orders/routers.py),
  [`../backend/api/v1/chat/routers.py`](../backend/api/v1/chat/routers.py),
  [`../backend/api/v1/admin/routers.py`](../backend/api/v1/admin/routers.py),
  [`../backend/api/v1/uploads/routers.py`](../backend/api/v1/uploads/routers.py),
  [`../backend/api/v1/ws/routers.py`](../backend/api/v1/ws/routers.py) — код
  маршрутов.
- [`../backend/core/media.py`](../backend/core/media.py),
  [`../backend/core/errors.py`](../backend/core/errors.py) — подпись медиа и
  формат ошибок.
