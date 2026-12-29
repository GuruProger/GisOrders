# Runbook: мониторинг

Цель — быстро узнать о недоступности и деградации. Начинаем с внешней проверки
`/health`, затем добавляем логи. Prometheus и новые runtime-зависимости не
вводятся.

## 1. Внешняя проверка доступности

`GET /health` проверяет соединение с БД и возвращает 200, когда приложение
готово. Настройте внешний uptime-сервис (UptimeRobot, Better Stack,
healthchecks.io и т.п.) или собственный монитор вне сервера:

- URL: `http://<host>:${FRONTEND_PORT:-8080}/health`;
- интервал: 1–5 минут;
- тревога после 2–3 неудачных проверок подряд;
- проверка должна идти снаружи, чтобы ловить падение сервера/сети, а не только
  процесса.

Backend не публикует порт: единственная внешняя точка входа — nginx на
`${FRONTEND_PORT:-8080}`, который проксирует `/health` на backend. Проверять
`http://<host>:8000/health` напрямую нельзя — этот порт закрыт. IP внешнего
монитора при необходимости добавьте в `IP_BLOCKLIST_ALLOW`, чтобы
IP-блоклист nginx не отрезал проверки `/health`.

Если `/health` отвечает `403` с JSON `error_code: ip_blocked`, значит IP
монитора попал в блоклист (Tor exit/Spamhaus DROP) — проверьте
`data/ip-blocklists/blocked-ips.conf` и `IP_BLOCKLIST_ALLOW`.

Дополнительно проверяйте frontend: `GET http://<host>:${FRONTEND_PORT:-8080}/`
должен отдавать HTML. Это ловит падение nginx/сборки.

## 2. Состояние контейнеров

```bash
docker compose -f docker-compose.prod.yml ps
docker inspect --format '{{.Name}} {{.State.Health.Status}}' \
  $(docker compose -f docker-compose.prod.yml ps -q)
```

Тревожные признаки:

- `unhealthy` или частые `Restarting`;
- backend не стартует после деплоя (смотрите миграции);
- `postgres_db` или `redis` в состоянии `unhealthy`.

Docker healthcheck backend обращается к `/health`; Postgres проверяется через
`pg_isready`, Redis — через `redis-cli ping`.

## 3. Логи

```bash
docker compose -f docker-compose.prod.yml logs -f --tail=200 backend
docker compose -f docker-compose.prod.yml logs --tail=200 postgres_db redis frontend
```

В production включён `LOG_JSON=true`. В логах есть `request_id`, метод, путь,
статус и длительность запроса; клиентский `X-Request-ID` сохраняется. По нему
удобно искать конкретный запрос.

Что искать:

- `ERROR`/`CRITICAL`, traceback;
- ошибки подключения к БД (`asyncpg`, `postgres_db`);
- предупреждения Redis (при недоступности Redis приложение переходит на
  in-memory fallback: лимиты и WebSocket-события перестают быть общими между
  воркерами);
- предупреждения push (`VAPID`, `WebPushException`);
- 5xx и всплески 429.

## 4. Ресурсы

```bash
df -h
free -h
docker stats --no-stream
docker system df
```

Пороговые ориентиры (настройте под сервер):

- диск > 80% — предупреждение, > 90% — тревога;
- backend/postgres перезапускался за последний час;
- резервная копия старше 26 часов;
- рост `media_data` или `postgres_data` без объяснения.

## 5. Метрики БД и Redis

```bash
docker compose -f docker-compose.prod.yml exec -T postgres_db \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c 'select 1;'
docker compose -f docker-compose.prod.yml exec -T redis redis-cli ping
```

`POSTGRES_USER`/`POSTGRES_DB` подставьте из `.env` (или выполните команду
из корня, где переменные экспортированы). Redis отвечает `PONG`.

## 6. Агрегация логов (опционально)

Если одного сервера и `docker logs` мало, добавьте Loki + Promtail (или другой
внешний сборщик) и читайте JSON-логи Docker. Это не меняет приложение и не
добавляет runtime-зависимостей. Настройте:

- хранение и ротацию логов;
- алерты на 5xx, `ERROR`, падение `/health`, отсутствие логов;
- ограничение доступа: в логах могут быть персональные данные и временно
  токены сброса пароля (см. `docs/decisions/email-delivery.md`).

## 7. Алерты, которые стоит включить первыми

1. `/health` недоступен 2 проверки подряд.
2. Контейнер backend перезапускается или `unhealthy` > 5 минут.
3. Диск > 90%.
4. Backup не создавался > 26 часов.
5. Всплеск 5xx за 5 минут.
