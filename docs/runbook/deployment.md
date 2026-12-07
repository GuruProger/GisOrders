# Runbook: развёртывание

Практические шаги для production-контура на Docker Compose. Стек: PostGIS,
Redis, FastAPI backend (2 воркера uvicorn), nginx + собранный React SPA.

## Предварительные требования

- Linux-сервер с Docker Engine и Compose plugin (`docker compose version`).
- Git и доступ к репозиторию.
- Свободные порты: `BACKEND_PORT` (по умолчанию 8000) и `FRONTEND_PORT`
  (по умолчанию 8080).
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
- при необходимости `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
  `VAPID_SUBJECT` для Web Push;
- `BACKEND_PORT`, `FRONTEND_PORT`, если стандартные порты заняты.

`.env` не коммитится. В production compose `DB_URL` собирается из
`POSTGRES_*` и указывает на сервис `postgres_db`, поэтому локальный `DB_URL`
из `.env.example` для контейнера не используется.

## Первый запуск

```bash
git clone git@github.com:GuruProger/GisOrders.git
cd GisOrders
cp .env.example .env
# отредактировать .env
docker compose -f docker-compose.prod.yml up -d --build
```

Проверка:

```bash
docker compose -f docker-compose.prod.yml ps
curl -fsS "http://127.0.0.1:${BACKEND_PORT:-8000}/health"
curl -fsSI "http://127.0.0.1:${FRONTEND_PORT:-8080}/"
docker compose -f docker-compose.prod.yml logs --tail=100 backend
```

Миграции выполняются автоматически: entrypoint backend запускает
`alembic upgrade head` до старта uvicorn. Если контейнер перезапускается,
смотрите логи backend — вероятна ошибка миграции или подключения к БД.

Frontend в production раздаётся nginx и проксирует `/api/` и `/media/` на
backend. Порт backend опубликован отдельно для health-check и отладки; при
необходимости закройте его файрволом.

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
curl -fsS "http://127.0.0.1:${BACKEND_PORT:-8000}/health"
docker compose -f docker-compose.prod.yml logs --tail=200 backend
```

`up -d --build` пересоздаёт только изменившиеся сервисы. Postgres и Redis
продолжают работать, данные сохраняются в томах.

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
- [ ] `/health` отвечает 200.
- [ ] Frontend открывается, вход и список заказов работают.
- [ ] В логах нет ошибок миграций и подключения к БД.
- [ ] Свежая резервная копия существует и не пустая.
