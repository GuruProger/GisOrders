"""Регрессии: админские мутации пользователей коммитятся до ответа.

``AdminUsersPage`` после каждого модерационного действия сразу делает
``refetch()`` (GET /users/). Если endpoint не коммитит транзакцию сам, коммит
делает только teardown зависимости ``session_getter`` — уже после отправки
ответа, поэтому повторное чтение видит старое состояние и e2e падает
(«Пользователь разблокирован», но в строке так и не появляется «Активен»).
"""

import pytest
from conftest import auth_headers, make_user
from sqlalchemy import func, select

from api.v1.admin.models import AdminAuditLog

BLOCK_API = "/api/v1/users/{user_id}/block"
UNBLOCK_API = "/api/v1/users/{user_id}/unblock"
USER_API = "/api/v1/users/{user_id}"


async def make_admin(db):
	admin = await make_user(db, email="commit-admin@test.com", username="commit_admin")
	admin.is_admin = True
	await db.flush()
	await db.refresh(admin)
	return admin


async def audit_count(db) -> int:
	return int((await db.execute(select(func.count(AdminAuditLog.id)))).scalar_one())


def assert_committed_before_response(probe) -> None:
	assert probe.committed_before_response, (
		"изменение обязано коммититься до отправки ответа, иначе немедленный "
		f"refetch списка пользователей увидит старые данные: {probe.events}"
	)


@pytest.mark.asyncio
async def test_block_user_commits_before_response(
	commit_order, db, customer, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	resp = await commit_order.client.post(
		BLOCK_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
	)

	assert resp.status_code == 200, resp.text
	assert resp.json()["is_active"] is False
	assert_committed_before_response(commit_order)
	assert await audit_count(db) == 1


@pytest.mark.asyncio
async def test_unblock_user_commits_before_response(
	commit_order, db, customer, current_user_override
):
	admin = await make_admin(db)
	customer.is_active = False
	await db.flush()
	current_user_override.switch_to(admin)

	resp = await commit_order.client.post(
		UNBLOCK_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
	)

	assert resp.status_code == 200, resp.text
	assert resp.json()["is_active"] is True
	assert_committed_before_response(commit_order)
	assert await audit_count(db) == 1


@pytest.mark.asyncio
async def test_update_user_admin_commits_before_response(
	commit_order, db, customer, current_user_override
):
	admin = await make_admin(db)
	current_user_override.switch_to(admin)

	resp = await commit_order.client.patch(
		USER_API.format(user_id=customer.id),
		headers=auth_headers(admin.id),
		json={"is_admin": True},
	)

	assert resp.status_code == 200, resp.text
	assert resp.json()["is_admin"] is True
	assert_committed_before_response(commit_order)
	assert await audit_count(db) == 1


@pytest.mark.asyncio
async def test_delete_user_commits_before_response(
	commit_order, db, current_user_override
):
	admin = await make_admin(db)
	target = await make_user(db, email="commit-target@test.com", username="commit_target")
	current_user_override.switch_to(admin)

	resp = await commit_order.client.delete(
		USER_API.format(user_id=target.id),
		headers=auth_headers(admin.id),
	)

	assert resp.status_code == 204, resp.text
	assert_committed_before_response(commit_order)
	assert await audit_count(db) == 1
