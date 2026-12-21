# Runbooks

Короткие операционные инструкции для production-контура GisOrders. Команды
предполагают запуск из корня репозитория и наличие `.env`.

| Документ | Когда использовать |
|---|---|
| [`deployment.md`](deployment.md) | Первый запуск, обновление версии, откат приложения |
| [`backup-restore.md`](backup-restore.md) | Резервные копии и восстановление БД/медиа |
| [`maintenance.md`](maintenance.md) | Очистка токенов и медиа, cron/systemd, обслуживание |
| [`monitoring.md`](monitoring.md) | Health-check, логи, ресурсы, алерты |
| [`incidents.md`](incidents.md) | Действия при сбое и разбор инцидента |

Связанные документы:

- [`../api.md`](../api.md) — маршруты API и форматы ответов;
- [`../domain-rules.md`](../domain-rules.md) — бизнес-правила;
- [`../operations.md`](../operations.md) — переменные окружения, топология,
  миграции и CI;
- [`../decisions/README.md`](../decisions/README.md) — архитектурные решения;
- [`../releases/v1.1.0.md`](../releases/v1.1.0.md) — заметки текущего релиза;
- [`../../CHANGELOG.md`](../../CHANGELOG.md) — история изменений.

## Базовые команды

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs --tail=200 backend
curl -fsS "http://127.0.0.1:${FRONTEND_PORT:-8080}/health"
```

Перед любыми изменениями на production сделайте backup:
`scripts/backup.sh`.
