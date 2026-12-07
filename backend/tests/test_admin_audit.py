from datetime import datetime, timedelta, timezone

import pytest
from conftest import auth_headers, make_order, make_proposal, make_user
from sqlalchemy import func, select

from api.v1.admin.audit import AdminAuditAction, record_admin_action
from api.v1.admin.models import AdminAuditLog
from scripts import create_admin

USERS_API = "/api/v1/users"
BLOCK_API = "/api/v1/users/{user_id}/block"
UNBLOCK_API = "/api/v1/users/{user_id}/unblock"
USER_API = "/api/v1/users/{user_id}"

ORDER_API = "/api/v1/orders/{order_id}"
CLOSE_ORDER_API = "/api/v1/orders/{order_id}/close"
ACCEPT_PROPOSAL_API = "/api/v1/orders/{order_id}/proposals/{proposal_id}/accept"
PROPOSAL_API = "/api/v1/orders/proposals/{proposal_id}"
AUDIT_API = "/api/v1/admin/audit"


async def make_admin(db, email: str = "audit-admin@test.com", username: str = "audit_admin"):
	admin = await make_user(db, email=email, username=username)
	admin.is_admin = True
	await db.flush()
	await db.refresh(admin)
	return admin


async def audit_rows(db) -> list[AdminAuditLog]:
	result = await db.execute(select(AdminAuditLog).order_by(AdminAuditLog.id))
	return list(result.scalars().all())


async def audit_count(db) -> int:
	return int((await db.execute(select(func.count(AdminAuditLog.id)))).scalar_one())


# --- Пользователи ---

@pytest.mark.asyncio
async def test_block_and_unblock_write_one_row_each(
	client, db, customer, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	blocked = await client.post(
		BLOCK_API.format(user_id=customer.id), headers=auth_headers(admin.id)
	)
	assert blocked.status_code == 200, blocked.text

	rows = await audit_rows(db)
	assert len(rows) == 1
	row = rows[0]
	assert row.actor_id == admin.id
	assert row.actor_username == admin.username
	assert row.action == AdminAuditAction.USER_BLOCK
	assert row.target_type == "user"
	assert row.target_id == customer.id
	assert row.target_label == customer.username
	assert row.changes == {"is_active": {"from": True, "to": False}}
	assert row.request_id is not None

	unblocked = await client.post(
		UNBLOCK_API.format(user_id=customer.id), headers=auth_headers(admin.id)
	)
	assert unblocked.status_code == 200, unblocked.text

	rows = await audit_rows(db)
	assert len(rows) == 2
	assert rows[1].action == AdminAuditAction.USER_UNBLOCK
	assert rows[1].target_id == customer.id
	assert rows[1].changes == {"is_active": {"from": False, "to": True}}


@pytest.mark.asyncio
async def test_patch_is_admin_maps_to_grant_and_revoke(
	client, db, customer, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	granted = await client.patch(
		USER_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
		json={"is_admin": True},
	)
	assert granted.status_code == 200, granted.text

	rows = await audit_rows(db)
	assert len(rows) == 1
	assert rows[0].action == AdminAuditAction.USER_GRANT_ADMIN
	assert rows[0].changes == {"is_admin": {"from": False, "to": True}}

	revoked = await client.patch(
		USER_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
		json={"is_admin": False},
	)
	assert revoked.status_code == 200, revoked.text

	rows = await audit_rows(db)
	assert len(rows) == 2
	assert rows[1].action == AdminAuditAction.USER_REVOKE_ADMIN
	assert rows[1].changes == {"is_admin": {"from": True, "to": False}}


@pytest.mark.asyncio
async def test_patch_is_active_maps_to_block_and_unblock(
	client, db, customer, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	blocked = await client.patch(
		USER_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
		json={"is_active": False},
	)
	assert blocked.status_code == 200, blocked.text
	assert (await audit_rows(db))[-1].action == AdminAuditAction.USER_BLOCK

	unblocked = await client.patch(
		USER_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
		json={"is_active": True},
	)
	assert unblocked.status_code == 200, unblocked.text
	assert (await audit_rows(db))[-1].action == AdminAuditAction.USER_UNBLOCK


@pytest.mark.asyncio
async def test_admin_user_update_records_only_field_names(
	client, db, customer, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	resp = await client.patch(
		USER_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
		json={
			"username": "renamed_customer",
			"email": "renamed@test.com",
			"phone_number": "+79991234567",
		},
	)
	assert resp.status_code == 200, resp.text

	rows = await audit_rows(db)
	assert len(rows) == 1
	row = rows[0]
	assert row.action == AdminAuditAction.USER_UPDATE
	assert row.target_label == "renamed_customer"
	assert row.changes == {"fields": ["email", "phone_number", "username"]}

	serialized = str(row.changes)
	for secret in ("renamed@test.com", "+79991234567", "renamed_customer"):
		assert secret not in serialized


@pytest.mark.asyncio
async def test_delete_user_keeps_audit_row(client, db, customer, current_user_override):
	admin = await make_admin(db)
	target = await make_user(db, email="delete-me@test.com", username="delete_me")
	current_user_override.switch_to(admin)

	resp = await client.delete(
		USER_API.format(user_id=target.id), headers=auth_headers(admin.id)
	)
	assert resp.status_code == 204, resp.text

	rows = await audit_rows(db)
	assert len(rows) == 1
	row = rows[0]
	assert row.action == AdminAuditAction.USER_DELETE
	assert row.actor_id == admin.id
	assert row.target_id == target.id
	assert row.target_label == "delete_me"


# --- Отказы не пишут записей ---

@pytest.mark.asyncio
async def test_non_admin_mutations_write_no_rows(
	client, db, customer, executor, current_user_override
):
	order = await make_order(db, customer_id=customer.id)
	current_user_override.switch_to(customer)

	updated = await client.patch(
		ORDER_API.format(order_id=order.id),
		headers=auth_headers(customer.id),
		json={"title": "Обновлённое название"},
	)
	assert updated.status_code == 200, updated.text

	blocked = await client.post(
		BLOCK_API.format(user_id=executor.id), headers=auth_headers(customer.id)
	)
	assert blocked.status_code == 403, blocked.text

	assert await audit_count(db) == 0


@pytest.mark.asyncio
async def test_self_action_failure_writes_no_row(
	client, db, executor, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	blocked = await client.post(
		BLOCK_API.format(user_id=admin.id), headers=auth_headers(admin.id)
	)
	assert blocked.status_code == 400, blocked.text

	patched = await client.patch(
		USER_API.format(user_id=admin.id),
		headers=auth_headers(admin.id),
		json={"is_active": False},
	)
	assert patched.status_code == 400, patched.text

	deleted = await client.delete(
		USER_API.format(user_id=admin.id), headers=auth_headers(admin.id)
	)
	assert deleted.status_code == 400, deleted.text

	assert await audit_count(db) == 0


# --- Заказы ---

@pytest.mark.asyncio
async def test_order_mutations_write_audit_rows(client, db, customer, current_user_override):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	updatable = await make_order(db, customer_id=customer.id, title="Старое название")
	resp = await client.patch(
		ORDER_API.format(order_id=updatable.id),
		headers=auth_headers(admin.id),
		json={"title": "Новое название", "description": "Секретное описание"},
	)
	assert resp.status_code == 200, resp.text

	rows = await audit_rows(db)
	assert len(rows) == 1
	assert rows[0].action == AdminAuditAction.ORDER_UPDATE
	assert rows[0].target_id == updatable.id
	assert rows[0].target_label == "Новое название"
	assert rows[0].changes == {"fields": ["title"]}
	assert "Секретное описание" not in str(rows[0].changes)

	closeable = await make_order(db, customer_id=customer.id, title="Закрываемый заказ")
	resp = await client.post(
		CLOSE_ORDER_API.format(order_id=closeable.id),
		headers=auth_headers(admin.id),
		json={},
	)
	assert resp.status_code == 200, resp.text

	rows = await audit_rows(db)
	assert rows[-1].action == AdminAuditAction.ORDER_CLOSE
	assert rows[-1].target_id == closeable.id
	assert rows[-1].changes["status"] == {"from": "open", "to": "closed"}

	deletable = await make_order(db, customer_id=customer.id, title="Удаляемый заказ")
	resp = await client.delete(
		ORDER_API.format(order_id=deletable.id), headers=auth_headers(admin.id)
	)
	assert resp.status_code == 204, resp.text

	rows = await audit_rows(db)
	assert rows[-1].action == AdminAuditAction.ORDER_DELETE
	assert rows[-1].target_id == deletable.id
	assert rows[-1].target_label == "Удаляемый заказ"


# --- Отклики ---

@pytest.mark.asyncio
async def test_proposal_mutations_write_audit_rows(
	client, db, customer, executor, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	accept_order = await make_order(db, customer_id=customer.id, title="Заказ для выбора")
	accepted = await make_proposal(
		db, order_id=accept_order.id, executor_id=executor.id
	)
	resp = await client.post(
		ACCEPT_PROPOSAL_API.format(order_id=accept_order.id, proposal_id=accepted.id),
		headers=auth_headers(admin.id),
	)
	assert resp.status_code == 200, resp.text

	rows = await audit_rows(db)
	assert rows[-1].action == AdminAuditAction.PROPOSAL_ACCEPT
	assert rows[-1].target_type == "proposal"
	assert rows[-1].target_id == accepted.id
	assert rows[-1].target_label == "Заказ для выбора"
	assert rows[-1].changes["status"] == {"from": "pending", "to": "accepted"}

	update_order = await make_order(db, customer_id=customer.id, title="Заказ для правки")
	updatable = await make_proposal(
		db, order_id=update_order.id, executor_id=executor.id
	)
	resp = await client.patch(
		PROPOSAL_API.format(proposal_id=updatable.id),
		headers=auth_headers(admin.id),
		json={"proposed_price": 4321, "message": "Секретное сообщение"},
	)
	assert resp.status_code == 200, resp.text

	rows = await audit_rows(db)
	assert rows[-1].action == AdminAuditAction.PROPOSAL_UPDATE
	assert rows[-1].target_id == updatable.id
	assert rows[-1].changes == {"fields": ["proposed_price"]}
	assert "Секретное сообщение" not in str(rows[-1].changes)

	delete_order = await make_order(db, customer_id=customer.id, title="Заказ для удаления")
	deletable = await make_proposal(
		db, order_id=delete_order.id, executor_id=executor.id
	)
	resp = await client.delete(
		PROPOSAL_API.format(proposal_id=deletable.id),
		headers=auth_headers(admin.id),
	)
	assert resp.status_code == 204, resp.text

	rows = await audit_rows(db)
	assert rows[-1].action == AdminAuditAction.PROPOSAL_DELETE
	assert rows[-1].target_id == deletable.id
	assert rows[-1].target_label == "Заказ для удаления"


# --- CLI ---

@pytest.mark.asyncio
async def test_cli_promotion_writes_cli_actor_row(db, monkeypatch):
	target = await make_user(db, email="cli-target@test.com", username="cli_target")

	class _SessionContext:
		async def __aenter__(self):
			return db

		async def __aexit__(self, *args):
			return False

	class _FakeDatabaseHelper:
		@staticmethod
		def session_factory():
			return _SessionContext()

	async def _commit():
		await db.flush()

	monkeypatch.setattr(create_admin, "db_helper", _FakeDatabaseHelper())
	monkeypatch.setattr(db, "commit", _commit)

	message = await create_admin.create_or_promote(target.email, None, None)

	assert "назначен администратором" in message
	rows = await audit_rows(db)
	assert len(rows) == 1
	row = rows[0]
	assert row.actor_id is None
	assert row.actor_username == "cli"
	assert row.action == AdminAuditAction.CLI_GRANT_ADMIN
	assert row.target_type == "user"
	assert row.target_id == target.id
	assert row.target_label == "cli_target"
	assert row.request_id is None


# --- Чтение журнала ---

@pytest.mark.asyncio
async def test_audit_list_pagination_filters_and_order(
	client, db, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)
	base = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)

	db.add_all([
		AdminAuditLog(
			actor_id=admin.id,
			actor_username=admin.username,
			action=AdminAuditAction.USER_BLOCK,
			target_type="user",
			target_id=2,
			created_at=base - timedelta(days=2),
		),
		AdminAuditLog(
			actor_id=admin.id,
			actor_username=admin.username,
			action=AdminAuditAction.USER_UNBLOCK,
			target_type="user",
			target_id=3,
			created_at=base - timedelta(days=1),
		),
		AdminAuditLog(
			actor_id=admin.id,
			actor_username=admin.username,
			action=AdminAuditAction.ORDER_CLOSE,
			target_type="order",
			target_id=10,
			created_at=base,
		),
	])
	await db.flush()

	page = await client.get(
		AUDIT_API,
		params={"page": 1, "per_page": 2},
		headers=auth_headers(admin.id),
	)
	assert page.status_code == 200, page.text
	assert page.headers["X-Total-Count"] == "3"
	body = page.json()
	assert body["total"] == 3
	assert len(body["entries"]) == 2
	assert body["entries"][0]["action"] == AdminAuditAction.ORDER_CLOSE
	assert body["entries"][1]["action"] == AdminAuditAction.USER_UNBLOCK

	ascending = await client.get(
		AUDIT_API,
		params={"sort_order": "asc", "per_page": 10},
		headers=auth_headers(admin.id),
	)
	assert ascending.status_code == 200, ascending.text
	assert [entry["action"] for entry in ascending.json()["entries"]] == [
		AdminAuditAction.USER_BLOCK,
		AdminAuditAction.USER_UNBLOCK,
		AdminAuditAction.ORDER_CLOSE,
	]

	by_action = await client.get(
		AUDIT_API,
		params={"action": AdminAuditAction.USER_BLOCK},
		headers=auth_headers(admin.id),
	)
	assert by_action.status_code == 200, by_action.text
	assert by_action.json()["total"] == 1
	assert by_action.json()["entries"][0]["target_id"] == 2

	by_target = await client.get(
		AUDIT_API,
		params={"target_type": "order", "target_id": 10},
		headers=auth_headers(admin.id),
	)
	assert by_target.status_code == 200, by_target.text
	assert by_target.json()["total"] == 1

	by_actor = await client.get(
		AUDIT_API,
		params={"actor_id": admin.id},
		headers=auth_headers(admin.id),
	)
	assert by_actor.status_code == 200, by_actor.text
	assert by_actor.json()["total"] == 3

	by_date = await client.get(
		AUDIT_API,
		params={
			"date_from": (base - timedelta(days=1, hours=12)).isoformat(),
			"date_to": (base - timedelta(hours=12)).isoformat(),
		},
		headers=auth_headers(admin.id),
	)
	assert by_date.status_code == 200, by_date.text
	assert by_date.json()["total"] == 1
	assert by_date.json()["entries"][0]["action"] == AdminAuditAction.USER_UNBLOCK


@pytest.mark.asyncio
async def test_audit_list_is_admin_only(client, db, customer, current_user_override):
	current_user_override.switch_to(customer)

	resp = await client.get(AUDIT_API, headers=auth_headers(customer.id))
	assert resp.status_code == 403, resp.text
	assert resp.json()["error_code"] == "admin_access_denied"


@pytest.mark.asyncio
async def test_record_admin_action_persists_without_commit(db, customer):
	"""Хелпер пишет строку в текущую транзакцию, но не коммитит её."""
	entry = await record_admin_action(
		db,
		actor=None,
		action=AdminAuditAction.CLI_GRANT_ADMIN,
		target_type="user",
		target_id=customer.id,
		target_label=customer.username,
		changes={"is_admin": {"from": False, "to": True}},
	)
	assert entry.id is not None
	assert entry.actor_id is None
	assert entry.actor_username == "cli"
	assert await audit_count(db) == 1
