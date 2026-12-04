import pytest
from conftest import auth_headers

SUBSCRIBE_API = "/api/v1/users/push/subscribe"
SUBSCRIPTIONS_API = "/api/v1/users/push/subscriptions"

PASSWORD = "test1234"

SUBSCRIPTION_PAYLOAD = {
    "endpoint": "https://fcm.googleapis.com/fcm/send/test-endpoint-1",
    "p256dh_key": "BPcd...p256dh",
    "auth_key": "auth...key",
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

    updated = {**SUBSCRIPTION_PAYLOAD, "p256dh_key": "new-p256dh-key"}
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
