# Changelog

Все заметные изменения проекта GisOrders. Формат основан на
[Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии следуют
[Semantic Versioning](https://semver.org/lang/ru/).

## [Unreleased]

### Добавлено

- Проверки безопасности в CI: Trivy для собранных и сторонних образов,
  `pip-audit` по production-зависимостям, `pnpm audit --prod` и Dependabot для
  обновления зависимостей и тегов образов.
- Серверные лимиты загрузок: частота запросов на пользователя, квота объёма
  хранилища и максимум фотографий в заказе.
- Автопоиск для исполнителей: переключатель «Автопоиск» на ленте и карте
  сохраняет точку и радиус (1–50 км) через `GET/PUT/DELETE /users/me/auto-search`
  и присылает Web Push `order.nearby` о новых открытых заказах в радиусе
  (кроме собственных и с истёкшим дедлайном).
- Эндпоинты управления Web Push-подписками: `POST /users/push/subscribe`,
  `DELETE /users/push/subscribe?endpoint=...` и
  `GET /users/push/subscriptions`; недействительные подписки (400/404/410/413)
  удаляются автоматически, при `401`/`403`/`429`/`5xx` подписка сохраняется.

### Изменено

- Push-подписка уникальна по паре `(user_id, endpoint)`: миграция удаляет
  дубли (оставляя самую новую запись) и добавляет уникальное ограничение,
  повторный `POST` обновляет ключи существующей подписки через upsert.
- Интерактивная документация API (`/docs`, `/redoc`, `/openapi.json`) при
  `APP_ENV=production` не регистрируется; локально и в dev она остаётся.
- Nginx ограничивает пять одновременных WebSocket-соединений с одного IP, а
  access-логи в санитизированном формате пишет в stdout (`docker logs`).
- Production-контейнеры запускаются с read-only root и
  `no-new-privileges`; backend — без Linux capabilities, nginx — с tmpfs для
  cache/run/log.
- В production запрещён wildcard CORS: при `APP_ENV=production` backend не
  стартует без явного непустого `CORS_ORIGINS`.
- Ссылки сброса пароля и подтверждения email используют фрагмент
  (`#token=…`), а не query string; фронтенд читает его и сразу очищает
  адресную строку, nginx не пишет query в access-логи.
- Образы собираются с `--pull`, dev-образ Postgres закреплён на
  `postgis/postgis:17-3.5`.
- Refresh-токен браузерам выдаётся в HttpOnly `SameSite` cookie и больше не
  попадает в `localStorage`; браузерный ответ не содержит `refresh_token`.
  Для API-клиентов остаётся доставка в теле по заголовку
  `X-Refresh-Token-Delivery: body`.
- Смена email и удаление аккаунта теперь требуют текущий пароль. После смены
  email все refresh-токены пользователя отзываются. `DELETE /users/me`
  принимает тело с `current_password`.
- Отправка email (сброс пароля и подтверждение адреса) отложена до появления
  production-окружения. Заглушка не отправляет письма и не логирует токены;
  SMTP/провайдер не подключён. Решение и план описаны в
  [`docs/decisions/email-delivery.md`](docs/decisions/email-delivery.md).
- Ссылки на `/media` защищены HMAC-подписью и сроком действия
  (`MEDIA_URL_TTL_SECONDS`): API отдаёт подписанные URL, в БД и входящих
  запросах остаётся канонический путь. Ключ задаётся в `MEDIA_SIGNING_KEY`, по
  умолчанию используется `JWT_SECRET_KEY`. Обоснование — в
  [`docs/decisions/media-access.md`](docs/decisions/media-access.md).

## [1.1.0] - 2026-12-08

### Добавлено

- Админ-панель: дашборд со сводной статистикой (`/admin`), управление
  пользователями (`/admin/users`) и модерация заказов (`/admin/orders`).
- Модерация пользователей: поиск и фильтры, блокировка и разблокировка,
  выдача и снятие прав администратора, удаление с подтверждением.
- Модерация заказов: список всех заказов с расширенной информацией о статусе,
  закрытии и подтверждении исполнителем.
- Двустороннее завершение заказа: исполнитель подтверждает выполнение, после
  чего заказчик закрывает заказ.
- Интерфейс сброса пароля и подтверждения email.
- Web Push (VAPID) для событий заказа и новых сообщений в чате.
- Журнал действий администраторов (admin audit log).
- График динамики заказов за последние 14 дней на дашборде.
- Мобильная навигация админ-панели.
- Регрессионные тесты для `AdminUsersPage`.

### Изменено

- Фронтенд переведён с npm на pnpm, включая CI, Docker-сборку и e2e.
- GitHub Actions обновлены до Node 24-совместимых мажоров:
  `actions/checkout@v7`, `astral-sh/setup-uv@v10.4.2`,
  `pnpm/action-setup@v6`, `actions/setup-node@v7`,
  `actions/upload-artifact@v7`.
- Release workflow использует подготовленные заметки
  `docs/releases/<tag>.md`, если файл существует, иначе генерирует заметки по
  коммитам.
- Версия проекта поднята до `1.1.0` в backend и frontend.

[Unreleased]: https://github.com/GuruProger/GisOrders/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/GuruProger/GisOrders/compare/v1.0.0...v1.1.0
