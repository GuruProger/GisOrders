# TLS и внешний reverse proxy

Production-контур GisOrders не терминирует TLS сам: nginx отдаёт HTTP на
`FRONTEND_PORT` (по умолчанию `8080`), backend вообще не публикует порт.
TLS должен завершать внешний прокси на том же хосте (Caddy, Traefik, HAProxy)
или отдельный балансировщик.

## Требования

1. Наружу открыт только `443` внешнего прокси. Порт nginx (`8080`) и backend
   (`8000`) доступны только с loopback/приватной сети.
2. Прокси обязан передавать `X-Forwarded-Proto: https`. nginx уже пробрасывает
   его в backend (`map $http_x_forwarded_proto $forwarded_proto`), и только при
   `https` приложение выставляет `Secure` у refresh-cookie.
3. `X-Forwarded-For` должен содержать исходный IP клиента. Nginx перезаписывает
   заголовок значением `$remote_addr`, поэтому за прокси нужно включить
   `real_ip`, иначе все клиенты получат один ключ rate limit (IP прокси).
   `real_ip` обязателен и для IP-блоклиста (`$ip_blocked`): без него nginx
   проверяет IP прокси, а не клиента, и блокирует/пропускает не тот адрес.
   Если IP прокси попадёт в блоклист, будут заблокированы все клиенты —
   добавьте IP прокси в `IP_BLOCKLIST_ALLOW`.
4. HSTS включается только после того, как HTTPS реально проверен на всём сайте.

## Пример: Caddy на хосте

```caddyfile
app.example.com {
    encode zstd gzip

    reverse_proxy 127.0.0.1:8080 {
        header_up X-Forwarded-Proto https
        header_up X-Real-IP {remote_host}
    }
}
```

Caddy сам получает и продлевает сертификат. `X-Forwarded-For` он добавляет
автоматически; `X-Forwarded-Proto` фиксируем явно, чтобы клиент не мог его
подменить.

## Nginx за доверенным прокси

Если перед nginx стоит Caddy/Traefik на том же хосте, добавьте в http-контекст
(рядом с `nginx-map.conf`, например отдельным `10-real-ip.conf`):

```nginx
set_real_ip_from 127.0.0.1;
real_ip_header X-Forwarded-For;
real_ip_recursive on;
```

После этого `$remote_addr` — реальный клиент, существующая перезапись
`X-Forwarded-For $remote_addr` остаётся безопасной, а rate limiting и
IP-блоклист (`$ip_blocked`) работают по IP клиента.

> Важно: `set_real_ip_from` доверяет заголовку. Включайте его только если порт
> nginx недоступен напрямую (bind на `127.0.0.1` или firewall). Иначе клиент
> подделает `X-Forwarded-For`, обойдёт rate limit и подменит IP в логах.

## Проверка

```bash
# сертификат и HSTS
curl -sI https://app.example.com/ | grep -i strict-transport-security

# refresh-cookie должна быть Secure
curl -si -X POST https://app.example.com/api/v1/users/login/json \
  -H 'Content-Type: application/json' \
  -d '{"email":"...","password":"..."}' | grep -i set-cookie

# прямой backend недоступен снаружи
curl -m 2 http://<host>:8000/health || echo "backend port closed"

# подмена X-Forwarded-For не меняет ключ rate limit
curl -s -o /dev/null -w '%{http_code}\n' \
  -H 'X-Forwarded-For: 203.0.113.10' \
  https://app.example.com/api/v1/users/login/json

# IP-блоклист: с заблокированного IP (Tor exit / Spamhaus DROP) /health
# должен вернуть 403 с JSON {"detail":"Доступ с вашего IP ограничен","error_code":"ip_blocked"};
# обычный клиент (и IP из IP_BLOCKLIST_ALLOW) получает 200
curl -si https://app.example.com/health
```

## Связанные настройки

- `REFRESH_COOKIE_DOMAIN` — если UI и API на разных поддоменах.
- `CORS_ORIGINS` — явный список origin'ов; wildcard в production запрещён.
- `MEDIA_URL_TTL_SECONDS` / `MEDIA_SIGNING_KEY` — подписанные ссылки на медиа
  работают и через HTTPS-прокси без изменений.

## Остаточный риск

TLS-конфигурация живёт вне репозитория, поэтому её нельзя проверить CI. При
деплое пройдите чек-лист выше; без `X-Forwarded-Proto: https` вход сломается
(браузер не отправит `Secure`-cookie), а без `real_ip` rate limit будет
общим на всех пользователей, и IP-блоклист будет проверять IP прокси вместо
клиента (а попадание IP прокси в блоклист заблокирует весь трафик).
