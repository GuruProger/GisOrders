from datetime import datetime, timedelta, timezone

import pytest
from conftest import auth_headers, make_order, make_proposal, make_user

from api.v1.admin import services as admin_services
from api.v1.chat.models import Chat, Message
from api.v1.orders.models import OrderStatus, ProposalStatus

STATS_API = "/api/v1/admin/stats"
ADMIN_ORDERS_API = "/api/v1/orders/admin"
ORDER_API = "/api/v1/orders/{order_id}"
CLOSE_ORDER_API = "/api/v1/orders/{order_id}/close"


async def make_admin(db, email: str = "admin@test.com", username: str = "admin"):
	admin = await make_user(db, email=email, username=username)
	admin.is_admin = True
	await db.flush()
	await db.refresh(admin)
	return admin


# --- Статистика ---

@pytest.mark.asyncio
async def test_admin_stats_returns_counts(client, db, customer, executor, current_user_override):
	"""Админ получает точные агрегированные счётчики по всем сущностям."""
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	blocked = await make_user(db, email="blocked@test.com", username="blocked")
	blocked.is_active = False
	await db.flush()

	open_order = await make_order(db, customer_id=customer.id, title="Открытый заказ")
	assigned_order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.ASSIGNED, title="Назначенный заказ"
	)
	completed_order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.COMPLETED, title="Завершённый заказ"
	)
	await make_order(db, customer_id=customer.id, status=OrderStatus.CLOSED, title="Закрытый заказ")

	await make_proposal(db, order_id=open_order.id, executor_id=executor.id)
	accepted = await make_proposal(db, order_id=assigned_order.id, executor_id=executor.id)
	accepted.status = ProposalStatus.ACCEPTED
	rejected = await make_proposal(db, order_id=completed_order.id, executor_id=executor.id)
	rejected.status = ProposalStatus.REJECTED
	await db.flush()

	active_chat = Chat(
		order_id=open_order.id, customer_id=customer.id, executor_id=executor.id, is_active=True
	)
	inactive_chat = Chat(
		order_id=assigned_order.id, customer_id=customer.id, executor_id=executor.id, is_active=False
	)
	db.add_all([active_chat, inactive_chat])
	await db.flush()

	db.add_all([
		Message(text="Непрочитанное", chat_id=active_chat.id, sender_id=customer.id, is_read=False),
		Message(text="Прочитанное", chat_id=active_chat.id, sender_id=executor.id, is_read=True),
	])
	await db.flush()

	resp = await client.get(STATS_API, headers=auth_headers(admin.id))
	assert resp.status_code == 200, resp.text
	body = resp.json()
	assert body["users"] == {"total": 4, "active": 3, "blocked": 1, "admins": 1}
	assert body["orders"] == {"total": 4, "open": 1, "assigned": 1, "completed": 1, "closed": 1}
	assert body["proposals"] == {"total": 3, "pending": 1, "accepted": 1, "rejected": 1}
	assert body["chats"] == {"total": 2, "active": 1, "inactive": 1}
	assert body["messages"] == {"total": 2, "unread": 1}


@pytest.mark.asyncio
async def test_admin_stats_orders_daily(
	client, db, customer, current_user_override, monkeypatch
):
	"""Дневная серия заказов: 14 UTC-дней, старые→новые, с нулевым заполнением."""
	fixed = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
	monkeypatch.setattr(admin_services, "utcnow", lambda: fixed)

	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	today = fixed.date()
	# Сегодня (1) и вчера (2, в т.ч. за час до полуночи) - внутри окна
	await make_order(db, customer_id=customer.id, created_at=fixed)
	await make_order(db, customer_id=customer.id, created_at=fixed - timedelta(days=1))
	await make_order(
		db, customer_id=customer.id, created_at=fixed - timedelta(days=1, hours=1)
	)
	# Самый старый день окна (1) и день за его границей (не должен попасть)
	await make_order(db, customer_id=customer.id, created_at=fixed - timedelta(days=13))
	await make_order(db, customer_id=customer.id, created_at=fixed - timedelta(days=14))

	resp = await client.get(STATS_API, headers=auth_headers(admin.id))
	assert resp.status_code == 200, resp.text
	series = resp.json()["orders_daily"]

	assert len(series) == 14
	assert series[0]["date"] == (today - timedelta(days=13)).isoformat()
	assert series[-1]["date"] == today.isoformat()

	by_date = {item["date"]: item["created"] for item in series}
	assert by_date[today.isoformat()] == 1
	assert by_date[(today - timedelta(days=1)).isoformat()] == 2
	assert by_date[(today - timedelta(days=13)).isoformat()] == 1
	assert by_date[(today - timedelta(days=7)).isoformat()] == 0
	assert sum(item["created"] for item in series) == 4


@pytest.mark.asyncio
async def test_non_admin_cannot_view_stats(client, db, customer, current_user_override):
	"""Обычный пользователь получает 403 на статистике."""
	current_user_override.switch_to(customer)

	resp = await client.get(STATS_API, headers=auth_headers(customer.id))
	assert resp.status_code == 403, resp.text
	assert resp.json()["error_code"] == "admin_access_denied"


# --- Список заказов для админа ---

@pytest.mark.asyncio
async def test_admin_orders_pagination_and_total(client, db, customer, current_user_override):
	"""Админский список пагинируется, а X-Total-Count содержит общее число."""
	admin = await make_admin(db)
	current_user_override.switch_to(admin)
	for i in range(5):
		await make_order(db, customer_id=customer.id, title=f"Заказ номер {i}")

	resp = await client.get(
		ADMIN_ORDERS_API,
		params={"page": 1, "per_page": 2},
		headers=auth_headers(admin.id),
	)
	assert resp.status_code == 200, resp.text
	assert resp.headers["X-Total-Count"] == "5"
	body = resp.json()
	assert body["total"] == 5
	assert len(body["orders"]) == 2

	page2 = await client.get(
		ADMIN_ORDERS_API,
		params={"page": 2, "per_page": 2},
		headers=auth_headers(admin.id),
	)
	assert page2.status_code == 200, page2.text
	ids_page1 = {item["id"] for item in body["orders"]}
	ids_page2 = {item["id"] for item in page2.json()["orders"]}
	assert len(ids_page2) == 2
	assert ids_page1.isdisjoint(ids_page2)


@pytest.mark.asyncio
async def test_admin_orders_filters(client, db, customer, current_user_override):
	"""Админский список поддерживает фильтры по статусу, поиску и заказчику."""
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	open_order = await make_order(
		db, customer_id=customer.id, title="Спилить дуб", status=OrderStatus.OPEN
	)
	closed_order = await make_order(
		db, customer_id=customer.id, title="Спилить сосну", status=OrderStatus.CLOSED
	)
	other = await make_user(db, email="other@test.com", username="other")
	other_order = await make_order(
		db, customer_id=other.id, title="Спилить клён", status=OrderStatus.OPEN
	)

	by_status = await client.get(
		ADMIN_ORDERS_API,
		params={"status": "closed"},
		headers=auth_headers(admin.id),
	)
	assert by_status.status_code == 200, by_status.text
	assert by_status.json()["total"] == 1
	assert by_status.json()["orders"][0]["id"] == closed_order.id

	by_search = await client.get(
		ADMIN_ORDERS_API,
		params={"search": "дуб"},
		headers=auth_headers(admin.id),
	)
	assert by_search.status_code == 200, by_search.text
	assert by_search.json()["total"] == 1
	assert by_search.json()["orders"][0]["id"] == open_order.id

	by_customer = await client.get(
		ADMIN_ORDERS_API,
		params={"customer_id": other.id},
		headers=auth_headers(admin.id),
	)
	assert by_customer.status_code == 200, by_customer.text
	assert by_customer.json()["total"] == 1
	assert by_customer.json()["orders"][0]["id"] == other_order.id


@pytest.mark.asyncio
async def test_non_admin_cannot_list_all_orders(client, db, customer, current_user_override):
	"""Обычный пользователь получает 403 на админском списке заказов."""
	current_user_override.switch_to(customer)

	resp = await client.get(ADMIN_ORDERS_API, headers=auth_headers(customer.id))
	assert resp.status_code == 403, resp.text


# --- Модерация: админ может обходить бизнес-гейты ---

@pytest.mark.asyncio
async def test_admin_can_update_closed_order(client, db, customer, current_user_override):
	"""Админ может редактировать закрытый заказ."""
	admin = await make_admin(db)
	order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.CLOSED, title="Старое название"
	)
	current_user_override.switch_to(admin)

	resp = await client.patch(
		ORDER_API.format(order_id=order.id),
		json={"title": "Новое название заказа"},
		headers=auth_headers(admin.id),
	)
	assert resp.status_code == 200, resp.text
	assert resp.json()["title"] == "Новое название заказа"


@pytest.mark.asyncio
async def test_admin_can_update_assigned_order(client, db, customer, current_user_override):
	"""Админ может редактировать заказ с выбранным исполнителем."""
	admin = await make_admin(db)
	order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.ASSIGNED, title="Старое название"
	)
	current_user_override.switch_to(admin)

	resp = await client.patch(
		ORDER_API.format(order_id=order.id),
		json={"description": "Обновлённое описание заказа"},
		headers=auth_headers(admin.id),
	)
	assert resp.status_code == 200, resp.text
	assert resp.json()["description"] == "Обновлённое описание заказа"


@pytest.mark.asyncio
async def test_admin_can_close_assigned_without_executor_confirmation(
	client, db, customer, current_user_override
):
	"""Админ закрывает ASSIGNED-заказ без подтверждения исполнителем."""
	admin = await make_admin(db)
	order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.ASSIGNED, title="Назначенный заказ"
	)
	assert order.executor_confirmed_at is None
	current_user_override.switch_to(admin)

	resp = await client.post(
		CLOSE_ORDER_API.format(order_id=order.id),
		json={},
		headers=auth_headers(admin.id),
	)
	assert resp.status_code == 200, resp.text
	assert resp.json()["status"] == "closed"


@pytest.mark.asyncio
async def test_admin_can_delete_assigned_order(client, db, customer, current_user_override):
	"""Админ удаляет ASSIGNED-заказ."""
	admin = await make_admin(db)
	order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.ASSIGNED, title="Назначенный заказ"
	)
	current_user_override.switch_to(admin)

	resp = await client.delete(
		ORDER_API.format(order_id=order.id),
		headers=auth_headers(admin.id),
	)
	assert resp.status_code == 204, resp.text

	check = await client.get(
		ORDER_API.format(order_id=order.id),
		headers=auth_headers(admin.id),
	)
	assert check.status_code == 404, check.text


# --- Модерация: обычный пользователь по-прежнему ограничен ---

@pytest.mark.asyncio
async def test_non_admin_cannot_update_closed_order(client, db, customer, current_user_override):
	"""Владелец не может редактировать закрытый заказ (409)."""
	order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.CLOSED, title="Старое название"
	)
	current_user_override.switch_to(customer)

	resp = await client.patch(
		ORDER_API.format(order_id=order.id),
		json={"title": "Новое название заказа"},
		headers=auth_headers(customer.id),
	)
	assert resp.status_code == 409, resp.text
	assert resp.json()["error_code"] == "order_not_open"


@pytest.mark.asyncio
async def test_non_admin_cannot_close_assigned_without_confirmation(
	client, db, customer, current_user_override
):
	"""Владелец не может закрыть ASSIGNED-заказ без подтверждения (409)."""
	order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.ASSIGNED, title="Назначенный заказ"
	)
	current_user_override.switch_to(customer)

	resp = await client.post(
		CLOSE_ORDER_API.format(order_id=order.id),
		json={},
		headers=auth_headers(customer.id),
	)
	assert resp.status_code == 409, resp.text
	assert resp.json()["error_code"] == "order_not_confirmed_by_executor"


@pytest.mark.asyncio
async def test_non_admin_cannot_delete_assigned_order(client, db, customer, current_user_override):
	"""Владелец не может удалить ASSIGNED-заказ (409)."""
	order = await make_order(
		db, customer_id=customer.id, status=OrderStatus.ASSIGNED, title="Назначенный заказ"
	)
	current_user_override.switch_to(customer)

	resp = await client.delete(
		ORDER_API.format(order_id=order.id),
		headers=auth_headers(customer.id),
	)
	assert resp.status_code == 409, resp.text
	assert resp.json()["error_code"] == "order_assigned"
