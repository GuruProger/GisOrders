"""Авто-поиск заказов рядом и Web Push о новом заказе поблизости."""

import base64
import json
import os
from datetime import timedelta
from types import SimpleNamespace

import pytest
from conftest import make_order, make_user
from sqlalchemy import select

import api.v1.users.services as users_services
from api.v1.orders.models import OrderStatus
from api.v1.orders.services import OrderService
from api.v1.users.models import AutoSearchSubscription, PushSubscription
from core.config import settings
from core.time import utcnow

AUTO_SEARCH_API = "/api/v1/users/me/auto-search"
ORDERS_API = "/api/v1/orders/"

ORDER_PAYLOAD = {
	"title": "Спилить сухую сосну",
	"description": "Дерево во дворе, доступ свободный",
	"min_price": 1000,
	"max_price": 5000,
	"deadline": "2030-01-01T10:00:00Z",
	"address": "Москва, тестовый адрес",
	"tree_type": "Сосна",
	"tree_height": 12,
	"tree_diameter": 35,
	"lat": 55.7558,
	"lon": 37.6173,
}

AUTO_SEARCH_PAYLOAD = {"lat": 55.7558, "lon": 37.6173, "radius_km": 5}


def _b64(raw: bytes) -> str:
	return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def enable_push(monkeypatch, calls: list[dict]) -> None:
	"""Подменяет pywebpush фейком с реальной сигнатурой и включает VAPID."""
	def fake_webpush(
		subscription_info,
		data=None,
		vapid_private_key=None,
		vapid_claims=None,
		**kwargs,
	):
		calls.append(
			{
				"subscription_info": subscription_info,
				"data": data,
				"vapid_private_key": vapid_private_key,
				"vapid_claims": vapid_claims,
				**kwargs,
			}
		)

	monkeypatch.setattr(users_services, "webpush", fake_webpush)
	monkeypatch.setattr(settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(settings, "vapid_public_key", "test-public")


async def set_auto_search(
	db,
	user_id: int,
	*,
	lat: float = AUTO_SEARCH_PAYLOAD["lat"],
	lon: float = AUTO_SEARCH_PAYLOAD["lon"],
	radius_km: int = AUTO_SEARCH_PAYLOAD["radius_km"],
	enabled: bool = True,
) -> AutoSearchSubscription:
	subscription = AutoSearchSubscription(
		user_id=user_id,
		enabled=enabled,
		lat=lat,
		lon=lon,
		radius_km=radius_km,
	)
	db.add(subscription)
	await db.flush()
	return subscription


async def add_push_subscription(db, user_id: int) -> PushSubscription:
	subscription = PushSubscription(
		user_id=user_id,
		endpoint=f"https://fcm.googleapis.com/fcm/send/auto-search-{user_id}",
		p256dh_key=_b64(b"\x04" + os.urandom(64)),
		auth_key=_b64(os.urandom(16)),
	)
	db.add(subscription)
	await db.flush()
	return subscription


async def create_order(client, headers, **overrides) -> dict:
	resp = await client.post(
		ORDERS_API,
		json={**ORDER_PAYLOAD, **overrides},
		headers=headers,
	)
	assert resp.status_code == 200, resp.text
	return resp.json()


# --- Эндпоинты авто-поиска ---

@pytest.mark.asyncio
async def test_auto_search_requires_auth(client, db, customer):
	assert (await client.get(AUTO_SEARCH_API)).status_code == 401
	assert (
		await client.put(AUTO_SEARCH_API, json=AUTO_SEARCH_PAYLOAD)
	).status_code == 401
	assert (await client.delete(AUTO_SEARCH_API)).status_code == 401


@pytest.mark.asyncio
async def test_get_auto_search_returns_null_when_absent(
	client, db, customer, cust_headers
):
	resp = await client.get(AUTO_SEARCH_API, headers=cust_headers)
	assert resp.status_code == 200, resp.text
	assert resp.json() is None


@pytest.mark.asyncio
async def test_put_auto_search_creates_and_get_returns_it(
	client, db, customer, cust_headers
):
	resp = await client.put(
		AUTO_SEARCH_API, json=AUTO_SEARCH_PAYLOAD, headers=cust_headers
	)
	assert resp.status_code == 200, resp.text
	assert resp.json() == {
		"enabled": True,
		"lat": 55.7558,
		"lon": 37.6173,
		"radius_km": 5,
	}

	get_resp = await client.get(AUTO_SEARCH_API, headers=cust_headers)
	assert get_resp.status_code == 200, get_resp.text
	assert get_resp.json() == {
		"enabled": True,
		"lat": 55.7558,
		"lon": 37.6173,
		"radius_km": 5,
	}

	rows = (
		await db.execute(
			select(AutoSearchSubscription).where(
				AutoSearchSubscription.user_id == customer.id
			)
		)
	).scalars().all()
	assert len(rows) == 1
	assert rows[0].enabled is True
	assert rows[0].lat == 55.7558
	assert rows[0].lon == 37.6173
	assert rows[0].radius_km == 5


@pytest.mark.parametrize(
	"payload",
	[
		{"lat": 90.1, "lon": 0, "radius_km": 5},
		{"lat": -90.1, "lon": 0, "radius_km": 5},
		{"lat": 0, "lon": 180.1, "radius_km": 5},
		{"lat": 0, "lon": -180.1, "radius_km": 5},
		{"lat": 0, "lon": 0, "radius_km": 0},
		{"lat": 0, "lon": 0, "radius_km": 51},
		{"lat": 0, "lon": 0},
	],
)
@pytest.mark.asyncio
async def test_put_auto_search_validates_bounds(
	client, db, customer, cust_headers, payload
):
	resp = await client.put(AUTO_SEARCH_API, json=payload, headers=cust_headers)
	assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_put_auto_search_updates_existing_and_enables(
	client, db, customer, cust_headers
):
	await set_auto_search(
		db, customer.id, lat=10.0, lon=20.0, radius_km=1, enabled=False
	)

	resp = await client.put(
		AUTO_SEARCH_API,
		json={"lat": 59.93, "lon": 30.33, "radius_km": 20},
		headers=cust_headers,
	)
	assert resp.status_code == 200, resp.text
	assert resp.json() == {
		"enabled": True,
		"lat": 59.93,
		"lon": 30.33,
		"radius_km": 20,
	}

	rows = (
		await db.execute(
			select(AutoSearchSubscription).where(
				AutoSearchSubscription.user_id == customer.id
			)
		)
	).scalars().all()
	assert len(rows) == 1
	assert rows[0].enabled is True
	assert rows[0].lat == 59.93
	assert rows[0].lon == 30.33
	assert rows[0].radius_km == 20


@pytest.mark.asyncio
async def test_delete_auto_search_is_idempotent(client, db, customer, cust_headers):
	await client.put(
		AUTO_SEARCH_API, json=AUTO_SEARCH_PAYLOAD, headers=cust_headers
	)

	resp = await client.delete(AUTO_SEARCH_API, headers=cust_headers)
	assert resp.status_code == 204, resp.text

	get_resp = await client.get(AUTO_SEARCH_API, headers=cust_headers)
	assert get_resp.status_code == 200
	assert get_resp.json() is None

	# Повторное удаление отсутствующей настройки — тоже 204.
	second = await client.delete(AUTO_SEARCH_API, headers=cust_headers)
	assert second.status_code == 204, second.text


# --- Push о новом заказе рядом ---

@pytest.mark.asyncio
async def test_new_order_notifies_nearby_subscriber(
	client, db, customer, executor, cust_headers, monkeypatch
):
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id)
	push_subscription = await add_push_subscription(db, executor.id)

	order = await create_order(client, cust_headers)

	assert len(calls) == 1
	call = calls[0]
	assert call["subscription_info"]["endpoint"] == push_subscription.endpoint
	# pywebpush выводит публичный ключ из приватного: такого аргумента нет.
	assert "vapid_public_key" not in call
	assert call["vapid_private_key"] == "test-private"

	payload = json.loads(call["data"])
	assert payload["type"] == "order.nearby"
	assert payload["title"] == "Новый заказ рядом"
	assert payload["body"] == f"{order['title']} · {order['address']}"
	assert payload["tag"] == f"order-{order['id']}"
	assert payload["data"] == {"url": f"/orders/{order['id']}"}
	assert payload["order_id"] == order["id"]


@pytest.mark.asyncio
async def test_new_order_skips_subscriber_outside_radius(
	client, db, customer, executor, cust_headers, monkeypatch
):
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id, lat=0.0, lon=0.0, radius_km=5)
	await add_push_subscription(db, executor.id)

	await create_order(client, cust_headers)

	assert calls == []


@pytest.mark.asyncio
async def test_new_order_does_not_notify_owner(
	client, db, customer, cust_headers, monkeypatch
):
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, customer.id)
	await add_push_subscription(db, customer.id)

	await create_order(client, cust_headers)

	assert calls == []


@pytest.mark.asyncio
async def test_new_order_skips_inactive_user(
	client, db, customer, executor, cust_headers, monkeypatch
):
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id)
	await add_push_subscription(db, executor.id)
	executor.is_active = False
	await db.flush()

	await create_order(client, cust_headers)

	assert calls == []


@pytest.mark.asyncio
async def test_new_order_skips_disabled_auto_search(
	client, db, customer, executor, cust_headers, monkeypatch
):
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id, enabled=False)
	await add_push_subscription(db, executor.id)

	await create_order(client, cust_headers)

	assert calls == []


@pytest.mark.asyncio
async def test_new_order_skips_user_without_push_subscription(
	client, db, customer, executor, cust_headers, monkeypatch
):
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id)

	await create_order(client, cust_headers)

	assert calls == []


@pytest.mark.asyncio
async def test_new_order_push_failure_does_not_fail_creation(
	client, db, customer, executor, cust_headers, monkeypatch
):
	calls: list[dict] = []

	def failing_webpush(subscription_info, data=None, **kwargs):
		calls.append(subscription_info)
		raise RuntimeError("push service unavailable")

	monkeypatch.setattr(users_services, "webpush", failing_webpush)
	monkeypatch.setattr(settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(settings, "vapid_public_key", "test-public")
	await set_auto_search(db, executor.id)
	await add_push_subscription(db, executor.id)

	order = await create_order(client, cust_headers)

	assert order["id"] > 0
	assert len(calls) == 1


@pytest.mark.asyncio
async def test_rejected_order_does_not_notify(
	client, db, customer, executor, cust_headers, monkeypatch
):
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id)
	await add_push_subscription(db, executor.id)

	resp = await client.post(
		ORDERS_API,
		json={**ORDER_PAYLOAD, "title": "x"},
		headers=cust_headers,
	)
	assert resp.status_code == 422, resp.text
	assert calls == []


# --- Изоляция пользователей, лимит и граничные случаи ---

@pytest.mark.asyncio
async def test_auto_search_is_isolated_between_users(
	client, db, customer, executor, cust_headers, exec_headers
):
	"""Каждый пользователь видит и меняет только свои настройки авто-поиска."""
	resp = await client.put(
		AUTO_SEARCH_API, json=AUTO_SEARCH_PAYLOAD, headers=cust_headers
	)
	assert resp.status_code == 200, resp.text

	other_get = await client.get(AUTO_SEARCH_API, headers=exec_headers)
	assert other_get.status_code == 200
	assert other_get.json() is None

	other_put = await client.put(
		AUTO_SEARCH_API,
		json={"lat": 10.0, "lon": 20.0, "radius_km": 3},
		headers=exec_headers,
	)
	assert other_put.status_code == 200, other_put.text

	# Настройки владельца не изменились чужим PUT.
	owner = await client.get(AUTO_SEARCH_API, headers=cust_headers)
	assert owner.status_code == 200
	assert owner.json() == {
		"enabled": True,
		"lat": 55.7558,
		"lon": 37.6173,
		"radius_km": 5,
	}

	# DELETE другого пользователя не трогает настройки владельца.
	other_delete = await client.delete(AUTO_SEARCH_API, headers=exec_headers)
	assert other_delete.status_code == 204, other_delete.text
	owner_after = await client.get(AUTO_SEARCH_API, headers=cust_headers)
	assert owner_after.status_code == 200
	assert owner_after.json() == {
		"enabled": True,
		"lat": 55.7558,
		"lon": 37.6173,
		"radius_km": 5,
	}

	rows = (
		await db.execute(
			select(AutoSearchSubscription).where(
				AutoSearchSubscription.user_id == executor.id
			)
		)
	).scalars().all()
	assert rows == []


@pytest.mark.asyncio
async def test_put_auto_search_is_rate_limited(client, db, customer, cust_headers):
	"""PUT /me/auto-search ограничен 30 запросами в час на пользователя."""
	for _ in range(30):
		resp = await client.put(
			AUTO_SEARCH_API, json=AUTO_SEARCH_PAYLOAD, headers=cust_headers
		)
		assert resp.status_code == 200, resp.text

	limited = await client.put(
		AUTO_SEARCH_API, json=AUTO_SEARCH_PAYLOAD, headers=cust_headers
	)
	assert limited.status_code == 429, limited.text
	assert limited.json()["error_code"] == "rate_limited"


@pytest.mark.asyncio
async def test_notify_nearby_skips_closed_and_expired_orders(
	db, customer, executor, monkeypatch
):
	"""Не-OPEN и просроченный заказ не порождают push о новом заказе рядом."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id)
	await add_push_subscription(db, executor.id)

	closed = await make_order(
		db, customer_id=customer.id, status=OrderStatus.CLOSED
	)
	assert await OrderService.notify_nearby_users(db, closed) == 0

	expired = await make_order(db, customer_id=customer.id)
	expired.deadline = utcnow() - timedelta(minutes=1)
	await db.flush()
	assert await OrderService.notify_nearby_users(db, expired) == 0

	assert calls == []


@pytest.mark.parametrize(
	"lat_offset,expected",
	[
		# 0.03° по широте ≈ 3.3 км — внутри радиуса 5 км.
		(0.03, 1),
		# 0.06° по широте ≈ 6.7 км — снаружи радиуса 5 км.
		(0.06, 0),
	],
)
@pytest.mark.asyncio
async def test_new_order_radius_boundary(
	client, db, customer, executor, cust_headers, monkeypatch, lat_offset, expected
):
	"""Заказ чуть внутри радиуса уведомляет, чуть снаружи — нет."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(
		db,
		executor.id,
		lat=AUTO_SEARCH_PAYLOAD["lat"],
		lon=AUTO_SEARCH_PAYLOAD["lon"],
		radius_km=5,
	)
	await add_push_subscription(db, executor.id)

	await create_order(
		client,
		cust_headers,
		lat=AUTO_SEARCH_PAYLOAD["lat"] + lat_offset,
		lon=AUTO_SEARCH_PAYLOAD["lon"],
	)

	assert len(calls) == expected


@pytest.mark.asyncio
async def test_notify_nearby_counts_only_users_with_push_subscriptions(
	db, customer, executor, monkeypatch
):
	"""Возвращается число пользователей, у которых есть push-подписки."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	second = await make_user(
		db, email="executor2@test.com", username="executor2"
	)
	await set_auto_search(db, executor.id)
	await set_auto_search(db, second.id)
	await add_push_subscription(db, executor.id)

	order = await make_order(db, customer_id=customer.id)
	executor_id = executor.id
	# Заказ в роутере уже закоммичен к моменту рассылки: фиксируем фикстуры,
	# чтобы внутренний rollback notify_nearby_users не откатил их.
	await db.commit()

	assert await OrderService.notify_nearby_users(db, order) == 1
	assert len(calls) == 1
	assert calls[0]["subscription_info"]["endpoint"].endswith(
		f"auto-search-{executor_id}"
	)


@pytest.mark.asyncio
async def test_notify_nearby_limits_recipients_per_order(
	db, customer, executor, monkeypatch
):
	"""Рассылка о новом заказе ограничена лимитом получателей."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	monkeypatch.setattr(settings, "push_nearby_max_recipients", 2)

	second = await make_user(
		db, email="executor2@test.com", username="executor2"
	)
	third = await make_user(
		db, email="executor3@test.com", username="executor3"
	)
	for user in (executor, second, third):
		await set_auto_search(db, user.id)
		await add_push_subscription(db, user.id)

	order = await make_order(db, customer_id=customer.id)
	# rollback внутри notify_nearby_users истекает ORM-объекты: сохраняем id заранее.
	expected = sorted([executor.id, second.id, third.id])[:2]
	# Фиксируем фикстуры: внутренний rollback notify_nearby_users их не откатит.
	await db.commit()

	assert await OrderService.notify_nearby_users(db, order) == 2
	assert len(calls) == 2
	notified = sorted(
		int(call["subscription_info"]["endpoint"].rsplit("-", 1)[-1])
		for call in calls
	)
	assert notified == expected


@pytest.mark.asyncio
async def test_notify_nearby_rolls_back_session_on_search_error():
	"""Ошибка поиска подписчиков откатывает незавершённую транзакцию сессии."""
	rolled_back: list[bool] = []
	refreshed: list[object] = []

	class _FailingSession:
		async def execute(self, *args, **kwargs):
			raise RuntimeError("database is down")

		async def rollback(self):
			rolled_back.append(True)

		async def refresh(self, instance):
			refreshed.append(instance)

	order = SimpleNamespace(
		id=1,
		customer_id=2,
		status=OrderStatus.OPEN,
		deadline=utcnow() + timedelta(days=1),
		title="Спилить сухую сосну",
		address="Москва, тестовый адрес",
	)
	assert await OrderService.notify_nearby_users(_FailingSession(), order) == 0
	assert rolled_back == [True]
	assert refreshed == [order]


@pytest.mark.asyncio
async def test_notify_nearby_rolls_back_session_when_delivery_raises(monkeypatch):
	"""Падение notify_users тоже откатывает сессию и перечитывает заказ."""
	rolled_back: list[bool] = []
	refreshed: list[object] = []

	class _Result:
		def scalars(self):
			return self

		def all(self):
			return [3]

	class _Session:
		async def execute(self, *args, **kwargs):
			return _Result()

		async def rollback(self):
			rolled_back.append(True)

		async def refresh(self, instance):
			refreshed.append(instance)

	async def failing_notify(*args, **kwargs):
		raise RuntimeError("push fan-out failed")

	monkeypatch.setattr(
		users_services.PushSubscriptionService, "notify_users", failing_notify
	)

	order = SimpleNamespace(
		id=1,
		customer_id=2,
		status=OrderStatus.OPEN,
		deadline=utcnow() + timedelta(days=1),
		title="Спилить сухую сосну",
		address="Москва, тестовый адрес",
	)
	assert await OrderService.notify_nearby_users(_Session(), order) == 0
	assert rolled_back == [True]
	assert refreshed == [order]


@pytest.mark.asyncio
async def test_create_order_returns_serialized_order_after_nearby_push(
	client, db, customer, executor, cust_headers, monkeypatch
):
	"""После веерной рассылки сессия работоспособна, а заказ сериализуется."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await set_auto_search(db, executor.id)
	await add_push_subscription(db, executor.id)

	order = await create_order(client, cust_headers)
	assert order["id"] > 0
	assert order["title"] == ORDER_PAYLOAD["title"]
	assert len(calls) == 1

	# Запрос завершился без 500: сессия после rollback и refresh читает заказ.
	stored = await OrderService.get_order_by_id(db, order["id"])
	assert stored is not None
	assert stored.title == ORDER_PAYLOAD["title"]
	assert stored.customer_id == customer.id
