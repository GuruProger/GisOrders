# Runbook: развёртывание

Практические шаги для production-контура на Docker Compose. Стек: PostGIS,
Redis, FastAPI backend (2 воркера uvicorn), nginx + собранный React SPA.

## Предварительные требования

- Linux-сервер с Docker Engine и Compose plugin (`docker compose version`).
- Git и доступ к репозиторию.
- Свободный порт `FRONTEND_PORT` (по умолчанию 8080). Backend порт наружу не
  публикует и доступен только внутри сети `gis-network`; весь трафик идёт
  через nginx.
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
- `MEDIA_SIGNING_KEY` — отдельный ключ HMAC для ссылок на `/media` (без него
  используется `JWT_SECRET_KEY`; его ротация инвалидирует выданные ссылки) и
  `MEDIA_URL_TTL_SECONDS` — срок их жизни, по умолчанию 86400;
- при необходимости `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
  `VAPID_SUBJECT` для Web Push;
- `FRONTEND_PORT`, если стандартный порт 8080 занят. `BACKEND_PORT` нужен
  только dev-compose/локальному запуску: production backend не публикует.

`.env` не коммитится. В production compose `DB_URL` собирается из
`POSTGRES_*` и указывает на сервис `postgres_db`, поэтому локальный `DB_URL`
из `.env.example` для контейнера не используется.

## Первый запуск

```bash
git clone git@github.com:GuruProger/GisOrders.git
cd GisOrders
cp .env.example .env
# отредактировать .env
# Обязательно для production:
#   CORS_ORIGINS=["https://<публичный-домен-UI>"] — явный список без "*",
#   иначе backend не стартует (APP_ENV=production задан в compose).
#   Refresh-cookie требует HTTPS; при UI и API на разных поддоменах задайте
#   REFRESH_COOKIE_DOMAIN, а внешний прокси должен передавать X-Forwarded-Proto.
docker compose -f docker-compose.prod.yml up -d --build
```

Проверка:

```bash
docker compose -f docker-compose.prod.yml ps
curl -fsS "http://127.0.0.1:${FRONTEND_PORT:-8080}/health"
curl -fsSI "http://127.0.0.1:${FRONTEND_PORT:-8080}/"
docker compose -f docker-compose.prod.yml logs --tail=100 backend
```

Миграции выполняются автоматически: entrypoint backend запускает
`alembic upgrade head` до старта uvicorn. Если контейнер перезапускается,
смотрите логи backend — вероятна ошибка миграции или подключения к БД.

Frontend в production раздаётся nginx и проксирует `/api/`, `/media/` и
`/health` на backend. Backend не публикует порт: он доступен только внутри
сети `gis-network`, весь внешний трафик идёт через nginx. nginx перезаписывает
`X-Forwarded-For` значением `$remote_addr`, а backend доверяет proxy-заголовкам
только со статического адреса nginx (`172.28.0.10`), поэтому клиент не может
подделать IP для rate limiting.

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
curl -fsS "http://127.0.0.1:${FRONTEND_PORT:-8080}/health"
docker compose -f docker-compose.prod.yml logs --tail=200 backend
```

`up -d --build` пересоздаёт только изменившиеся сервисы. Postgres и Redis
продолжают работать, данные сохраняются в томах. У сервисов выставлен
`build.pull: true`, поэтому базовые образы (`python:3.12-slim`, `nginx`, `node`)
перезатягиваются при каждой сборке. CI дополнительно сканирует образы Trivy
(CRITICAL/HIGH) и проверяет зависимости через `pip-audit`/`pnpm audit`.

В production интерактивная документация API не регистрируется: `/docs`,
`/redoc` и `/openapi.json` возвращают 404 (Swagger доступен только при
локальном запуске). Backend работает с read-only root — писать можно в `/tmp`
и в том `/app/media`; nginx держит cache/run/log в tmpfs и пишет access-логи в
stdout, поэтому они видны в `docker compose logs frontend`.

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
- [ ] `CORS_ORIGINS` — явный список с публичным origin (backend не стартует с `*`).
- [ ] Внешний прокси терминирует HTTPS и передаёт `X-Forwarded-Proto`.
- [ ] Свежая резервная копия существует и не пустая.
