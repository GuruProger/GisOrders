# Changelog

Все заметные изменения проекта GisOrders. Формат основан на
[Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии следуют
[Semantic Versioning](https://semver.org/lang/ru/).

## [Unreleased]

### Изменено

- Refresh-токен браузерам выдаётся в HttpOnly `SameSite` cookie и больше не
  попадает в `localStorage`; браузерный ответ не содержит `refresh_token`.
  Для API-клиентов остаётся доставка в теле по заголовку
  `X-Refresh-Token-Delivery: body`.
- Смена email и удаление аккаунта теперь требуют текущий пароль. После смены
  email все refresh-токены пользователя отзываются. `DELETE /users/me`
  принимает тело с `current_password`.
- Отправка email (сброс пароля и подтверждение адреса) отложена до появления
  production-окружения. Сейчас используется заглушка, которая пишет токены в
  лог; SMTP/провайдер не подключён. Решение и план описаны в
  [`docs/decisions/email-delivery.md`](docs/decisions/email-delivery.md).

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
