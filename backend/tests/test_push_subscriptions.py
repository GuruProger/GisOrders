import base64
import os

import pytest
from sqlalchemy import select, text

import api.v1.users.services as users_services
from api.v1.users.models import PushSubscription
from api.v1.users.services import PushSubscriptionService
from core.config import settings
from core.errors import BusinessRuleError

SUBSCRIBE_API = "/api/v1/users/push/subscribe"
SUBSCRIPTIONS_API = "/api/v1/users/push/subscriptions"

PASSWORD = "test1234"


@pytest.fixture(autouse=True)
def _isolate_push_delivery(monkeypatch):
	"""Изолирует тесты от реальной сети даже при заданных в .env VAPID ключах."""
	monkeypatch.setattr(settings, "vapid_private_key", None)
	monkeypatch.setattr(settings, "vapid_public_key", None)
	attempts: list[tuple] = []

	def _no_network(*args, **kwargs):
		attempts.append((args, kwargs))

	monkeypatch.setattr(users_services, "webpush", _no_network)
	yield
	assert attempts == [], "Тест попытался отправить реальный Web Push"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def make_p256dh_key() -> str:
    # Валидный несжатый P-256 public key: 0x04 + 64 байта координат.
    return _b64(b"\x04" + os.urandom(64))


def make_auth_key() -> str:
    return _b64(os.urandom(16))


SUBSCRIPTION_PAYLOAD = {
    "endpoint": "https://fcm.googleapis.com/fcm/send/test-endpoint-1",
    "p256dh_key": make_p256dh_key(),
    "auth_key": make_auth_key(),
    "user_agent": "Mozilla/5.0",
}


@pytest.mark.asyncio
async def test_subscribe_push_creates_subscription(client, db, customer, cust_headers):
    """Пользователь может подписаться на Web Push уведомления."""
    resp = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["endpoint"] == SUBSCRIPTION_PAYLOAD["endpoint"]
    assert data["user_agent"] == SUBSCRIPTION_PAYLOAD["user_agent"]
    assert "id" in data
    assert "created_at" in data


@pytest.mark.asyncio
async def test_subscribe_push_accepts_chrome_fcm_host(client, db, customer, cust_headers):
    """Chrome выдаёт endpoint на jmt*.google.com — он должен проходить allowlist."""
    resp = await client.post(
        SUBSCRIBE_API,
        json={
            **SUBSCRIPTION_PAYLOAD,
            "endpoint": "https://jmt17.google.com/fcm/send/chrome-endpoint",
        },
        headers=cust_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["endpoint"] == "https://jmt17.google.com/fcm/send/chrome-endpoint"


@pytest.mark.asyncio
async def test_subscribe_push_duplicate_updates_keys(
    client, db, customer, cust_headers
):
    """Повторная подписка с тем же endpoint обновляет ключи, не дублируя запись."""
    resp1 = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )
    assert resp1.status_code == 200
    sub_id = resp1.json()["id"]

    updated = {**SUBSCRIPTION_PAYLOAD, "p256dh_key": make_p256dh_key()}
    resp2 = await client.post(
        SUBSCRIBE_API,
        json=updated,
        headers=cust_headers,
    )
    assert resp2.status_code == 200, resp2.text
    # Та же запись (ключи не возвращаются клиенту)
    assert resp2.json()["id"] == sub_id
    assert resp2.json()["endpoint"] == SUBSCRIPTION_PAYLOAD["endpoint"]

    # В БД только одна подписка на этого пользователя
    get_resp = await client.get(SUBSCRIPTIONS_API, headers=cust_headers)
    assert get_resp.status_code == 200
    subs = get_resp.json()
    assert len(subs) == 1
    assert subs[0]["endpoint"] == SUBSCRIPTION_PAYLOAD["endpoint"]


@pytest.mark.asyncio
async def test_get_push_subscriptions(client, db, customer, cust_headers):
    """GET /users/push/subscriptions возвращает подписки текущего пользователя."""
    resp = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )
    assert resp.status_code == 200

    get_resp = await client.get(SUBSCRIPTIONS_API, headers=cust_headers)
    assert get_resp.status_code == 200
    subs = get_resp.json()
    assert len(subs) == 1
    assert subs[0]["endpoint"] == SUBSCRIPTION_PAYLOAD["endpoint"]


@pytest.mark.asyncio
async def test_delete_push_subscription(client, db, customer, cust_headers):
    """DELETE /users/push/subscribe удаляет подписку по endpoint."""
    await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )

    resp = await client.delete(
        SUBSCRIBE_API,
        params={"endpoint": SUBSCRIPTION_PAYLOAD["endpoint"]},
        headers=cust_headers,
    )
    assert resp.status_code == 204, resp.text

    # Подписка больше не возвращается
    get_resp = await client.get(SUBSCRIPTIONS_API, headers=cust_headers)
    assert get_resp.status_code == 200
    assert get_resp.json() == []


@pytest.mark.asyncio
async def test_delete_nonexistent_push_subscription(
    client, db, customer, cust_headers
):
    """Удаление несуществующей подписки возвращает 404."""
    resp = await client.delete(
        SUBSCRIBE_API,
        params={"endpoint": "https://nonexistent.endpoint"},
        headers=cust_headers,
    )
    assert resp.status_code == 404, resp.text


@pytest.mark.asyncio
async def test_subscribe_push_requires_auth(client, db, customer):
    """Без авторизации подписка на push отклоняется с 401."""
    resp = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
    )
    assert resp.status_code == 401, resp.text


@pytest.mark.asyncio
async def test_delete_push_requires_auth(client, db, customer):
    """Без авторизации отписка отклоняется с 401."""
    resp = await client.delete(
        SUBSCRIBE_API,
        params={"endpoint": SUBSCRIPTION_PAYLOAD["endpoint"]},
    )
    assert resp.status_code == 401, resp.text


@pytest.mark.asyncio
async def test_get_subscriptions_requires_auth(client, db, customer):
    """Без авторизации получение списка подписок отклоняется с 401."""
    resp = await client.get(SUBSCRIPTIONS_API)
    assert resp.status_code == 401, resp.text


@pytest.mark.asyncio
async def test_push_integration_on_close_order(
    client, db, customer, order, cust_headers
):
    """При закрытии заказа push отправляется без ошибок даже без VAPID ключей."""
    # Подписываем customer на push
    await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )

    # Закрываем заказ — не должно падать, даже без VAPID настроек
    close_resp = await client.post(
        f"/api/v1/orders/{order.id}/close",
        json={},
        headers=cust_headers,
    )
    assert close_resp.status_code == 200, close_resp.text


@pytest.mark.asyncio
async def test_push_integration_on_create_proposal(
    client, db, customer, order, cust_headers, exec_headers
):
    """При создании отклика push отправляется заказчику без ошибок."""
    # customer подписан на push
    await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )

    create_resp = await client.post(
        f"/api/v1/orders/{order.id}/proposals",
        json={"proposed_price": 5000, "message": "Готов выполнить"},
        headers=exec_headers,
    )
    assert create_resp.status_code == 200, create_resp.text


@pytest.mark.asyncio
async def test_push_integration_on_accept_proposal(
    client, db, customer, order, exec_headers, cust_headers
):
    """При принятии отклика push отправляется исполнителю без ошибок."""
    # executor подписан на push
    await client.post(
        SUBSCRIBE_API,
        json={**SUBSCRIPTION_PAYLOAD, "endpoint": "https://fcm.googleapis.com/fcm/send/exec-endpoint"},
        headers=exec_headers,
    )

    # Сначала создаём отклик
    create_resp = await client.post(
        f"/api/v1/orders/{order.id}/proposals",
        json={"proposed_price": 5000, "message": "Готов выполнить"},
        headers=exec_headers,
    )
    assert create_resp.status_code == 200
    proposal_id = create_resp.json()["id"]

    # customer принимает отклик
    accept_resp = await client.post(
        f"/api/v1/orders/{order.id}/proposals/{proposal_id}/accept",
        headers=cust_headers,
    )
    assert accept_resp.status_code == 200, accept_resp.text


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://fcm.googleapis.com/fcm/send/insecure",
        "https://169.254.169.254/latest/meta-data",
        "https://fcm.googleapis.com.evil.com/fcm/send/evil",
        "https://evil.example/x",
    ],
)
@pytest.mark.asyncio
async def test_subscribe_push_rejects_untrusted_endpoint(
    client, db, customer, cust_headers, endpoint
):
    """Push endpoint должен быть https и входить в allowlist хостов."""
    resp = await client.post(
        SUBSCRIBE_API,
        json={**SUBSCRIPTION_PAYLOAD, "endpoint": endpoint},
        headers=cust_headers,
    )
    assert resp.status_code == 422, resp.text


@pytest.mark.parametrize(
    "field,value",
    [
        ("p256dh_key", _b64(b"\x04" + b"\x00" * 63)),
        ("p256dh_key", "not-base64!"),
        ("auth_key", _b64(b"\x00" * 15)),
        ("auth_key", _b64(b"\x00" * 17)),
    ],
)
@pytest.mark.asyncio
async def test_subscribe_push_rejects_invalid_keys(
    client, db, customer, cust_headers, field, value
):
    """p256dh должен быть 65 байт, auth — 16 байт после base64url-декодирования."""
    resp = await client.post(
        SUBSCRIBE_API,
        json={**SUBSCRIPTION_PAYLOAD, field: value},
        headers=cust_headers,
    )
    assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_push_subscription_limit_is_enforced(
    client, db, customer, cust_headers
):
    """Не больше push_max_subscriptions_per_user новых endpoint, апдейт работает.

    Лимит подписок (400) не зависит от часового лимитера (429): запросов здесь
    заведомо меньше 60.
    """
    limit = settings.push_max_subscriptions_per_user
    endpoints = [
        f"https://fcm.googleapis.com/fcm/send/limit-{i}"
        for i in range(limit)
    ]
    for endpoint in endpoints:
        resp = await client.post(
            SUBSCRIBE_API,
            json={**SUBSCRIPTION_PAYLOAD, "endpoint": endpoint},
            headers=cust_headers,
        )
        assert resp.status_code == 200, resp.text

    resp = await client.post(
        SUBSCRIBE_API,
        json={
            **SUBSCRIPTION_PAYLOAD,
            "endpoint": "https://fcm.googleapis.com/fcm/send/limit-overflow",
        },
        headers=cust_headers,
    )
    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "push_subscription_limit"

    # Повторная подписка на уже существующий endpoint не считается новой.
    resp = await client.post(
        SUBSCRIBE_API,
        json={**SUBSCRIPTION_PAYLOAD, "endpoint": endpoints[0]},
        headers=cust_headers,
    )
    assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_push_subscribe_rate_limit_allows_repeated_mounts(
    client, db, customer, cust_headers
):
    """Идемпотентный registerPush при каждом монтировании UI не упирается в 429."""
    from api.v1.users.routers import push_subscribe_limiter

    assert push_subscribe_limiter.limit == 60

    for _ in range(push_subscribe_limiter.limit):
        resp = await client.post(
            SUBSCRIBE_API,
            json=SUBSCRIPTION_PAYLOAD,
            headers=cust_headers,
        )
        assert resp.status_code == 200, resp.text

    limited = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )
    assert limited.status_code == 429, limited.text
    assert limited.json()["error_code"] == "rate_limited"


@pytest.mark.asyncio
async def test_send_push_notification_passes_configured_timeout(
    monkeypatch, db
):
    """send_push_notification передаёт webpush таймаут из настроек."""
    captured: dict = {}

    def fake_webpush(**kwargs):
        captured.update(kwargs)
        return None

    monkeypatch.setattr(users_services, "webpush", fake_webpush)
    monkeypatch.setattr(settings, "vapid_private_key", "test-private-key")
    monkeypatch.setattr(settings, "vapid_public_key", "test-public-key")
    monkeypatch.setattr(settings, "push_timeout_seconds", 7.5)

    subscription = PushSubscription(
        user_id=1,
        endpoint=SUBSCRIPTION_PAYLOAD["endpoint"],
        p256dh_key=SUBSCRIPTION_PAYLOAD["p256dh_key"],
        auth_key=SUBSCRIPTION_PAYLOAD["auth_key"],
    )

    result = await PushSubscriptionService.send_push_notification(
        subscription, {"type": "test"}
    )

    assert result is True
    assert captured["timeout"] == 7.5


@pytest.mark.asyncio
async def test_push_subscription_unique_constraint_exists(db):
    """Endpoint глобально уникален: одна подписка на устройство."""
    result = await db.execute(
        text(
            """
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'push_subscriptions'::regclass
              AND contype = 'u'
            """
        )
    )
    names = {row[0] for row in result.all()}
    assert "uq_push_subscriptions_endpoint" in names
    assert "uq_push_subscriptions_user_id_endpoint" not in names


@pytest.mark.asyncio
async def test_duplicate_endpoint_insert_is_rejected_by_db(db, customer, executor):
    """БД не даёт сохранить один endpoint за двумя аккаунтами."""
    from sqlalchemy.exc import IntegrityError

    await PushSubscriptionService.create_or_update(
        db,
        customer.id,
        SUBSCRIPTION_PAYLOAD["endpoint"],
        SUBSCRIPTION_PAYLOAD["p256dh_key"],
        SUBSCRIPTION_PAYLOAD["auth_key"],
    )

    duplicate = PushSubscription(
        user_id=executor.id,
        endpoint=SUBSCRIPTION_PAYLOAD["endpoint"],
        p256dh_key=make_p256dh_key(),
        auth_key=make_auth_key(),
    )
    with pytest.raises(IntegrityError):
        async with db.begin_nested():
            db.add(duplicate)
            await db.flush()


@pytest.mark.asyncio
async def test_create_or_update_upserts_existing_endpoint_atomically(db, customer):
    """Повторный create_or_update обновляет ту же строку через ON CONFLICT."""
    first = await PushSubscriptionService.create_or_update(
        db,
        customer.id,
        SUBSCRIPTION_PAYLOAD["endpoint"],
        SUBSCRIPTION_PAYLOAD["p256dh_key"],
        SUBSCRIPTION_PAYLOAD["auth_key"],
        "UA-1",
    )
    first_id = first.id
    created_at = first.created_at

    new_p256dh = make_p256dh_key()
    new_auth = make_auth_key()
    second = await PushSubscriptionService.create_or_update(
        db,
        customer.id,
        SUBSCRIPTION_PAYLOAD["endpoint"],
        new_p256dh,
        new_auth,
        "UA-2",
    )

    assert second.id == first_id
    assert second.p256dh_key == new_p256dh
    assert second.auth_key == new_auth
    assert second.user_agent == "UA-2"
    assert second.created_at == created_at

    rows = (
        await db.execute(
            select(PushSubscription).where(
                PushSubscription.user_id == customer.id,
                PushSubscription.endpoint == SUBSCRIPTION_PAYLOAD["endpoint"],
            )
        )
    ).scalars().all()
    assert len(rows) == 1
    assert rows[0].p256dh_key == new_p256dh


@pytest.mark.asyncio
async def test_create_or_update_enforces_limit_only_for_new_endpoint(
    db, customer, monkeypatch
):
    """Лимит срабатывает только на новый endpoint, обновление — нет."""
    monkeypatch.setattr(settings, "push_max_subscriptions_per_user", 2)
    endpoint_one = "https://fcm.googleapis.com/fcm/send/limit-service-1"
    endpoint_two = "https://fcm.googleapis.com/fcm/send/limit-service-2"
    endpoint_three = "https://fcm.googleapis.com/fcm/send/limit-service-3"

    await PushSubscriptionService.create_or_update(
        db,
        customer.id,
        endpoint_one,
        make_p256dh_key(),
        make_auth_key(),
    )
    await PushSubscriptionService.create_or_update(
        db,
        customer.id,
        endpoint_two,
        make_p256dh_key(),
        make_auth_key(),
    )

    # Обновление существующего endpoint при достигнутом лимите разрешено.
    updated = await PushSubscriptionService.create_or_update(
        db,
        customer.id,
        endpoint_one,
        make_p256dh_key(),
        make_auth_key(),
        "UA-updated",
    )
    assert updated.endpoint == endpoint_one

    with pytest.raises(BusinessRuleError) as exc_info:
        await PushSubscriptionService.create_or_update(
            db,
            customer.id,
            endpoint_three,
            make_p256dh_key(),
            make_auth_key(),
        )
    assert exc_info.value.code == "push_subscription_limit"


@pytest.mark.asyncio
async def test_push_subscription_is_isolated_between_users(
    client, db, customer, executor, cust_headers, exec_headers
):
    """Чужой пользователь не видит и не может удалить подписку владельца."""
    resp = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )
    assert resp.status_code == 200, resp.text

    other_list = await client.get(SUBSCRIPTIONS_API, headers=exec_headers)
    assert other_list.status_code == 200
    assert other_list.json() == []

    foreign_delete = await client.delete(
        SUBSCRIBE_API,
        params={"endpoint": SUBSCRIPTION_PAYLOAD["endpoint"]},
        headers=exec_headers,
    )
    assert foreign_delete.status_code == 404, foreign_delete.text

    own_list = await client.get(SUBSCRIPTIONS_API, headers=cust_headers)
    assert own_list.status_code == 200
    assert [sub["endpoint"] for sub in own_list.json()] == [
        SUBSCRIPTION_PAYLOAD["endpoint"]
    ]


@pytest.mark.asyncio
async def test_subscribe_moves_endpoint_from_another_user(
    client, db, customer, executor, cust_headers, exec_headers
):
    """Один browser endpoint принадлежит только последнему подписавшемуся аккаунту."""
    first = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=cust_headers,
    )
    assert first.status_code == 200, first.text

    second = await client.post(
        SUBSCRIBE_API,
        json=SUBSCRIPTION_PAYLOAD,
        headers=exec_headers,
    )
    assert second.status_code == 200, second.text

    rows = (
        await db.execute(
            select(PushSubscription).where(
                PushSubscription.endpoint == SUBSCRIPTION_PAYLOAD["endpoint"]
            )
        )
    ).scalars().all()
    assert len(rows) == 1
    assert rows[0].user_id == executor.id

    old_owner_list = await client.get(SUBSCRIPTIONS_API, headers=cust_headers)
    assert old_owner_list.status_code == 200
    assert old_owner_list.json() == []

    new_owner_list = await client.get(SUBSCRIPTIONS_API, headers=exec_headers)
    assert new_owner_list.status_code == 200
    assert [sub["endpoint"] for sub in new_owner_list.json()] == [
        SUBSCRIPTION_PAYLOAD["endpoint"]
    ]


@pytest.mark.asyncio
async def test_reassigned_endpoint_is_not_used_for_old_owner(
    client, db, customer, executor, cust_headers, exec_headers, monkeypatch
):
    """После переноса endpoint push старому владельцу не уходит на это устройство."""
    calls: list[dict] = []

    def fake_webpush(**kwargs):
        calls.append(kwargs)

    monkeypatch.setattr(users_services, "webpush", fake_webpush)
    monkeypatch.setattr(settings, "vapid_private_key", "test-private")
    monkeypatch.setattr(settings, "vapid_public_key", "test-public")

    for headers in (cust_headers, exec_headers):
        resp = await client.post(
            SUBSCRIBE_API,
            json=SUBSCRIPTION_PAYLOAD,
            headers=headers,
        )
        assert resp.status_code == 200, resp.text

    await PushSubscriptionService.notify_user(db, customer.id, {"type": "test"})
    assert calls == []

    await PushSubscriptionService.notify_user(db, executor.id, {"type": "test"})
    assert len(calls) == 1
    assert calls[0]["subscription_info"]["endpoint"] == SUBSCRIPTION_PAYLOAD["endpoint"]

