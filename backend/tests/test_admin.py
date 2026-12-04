import pytest
from conftest import auth_headers, make_user

from api.v1.users.services import UserService

LIST_API = "/api/v1/users/"
UPDATE_API = "/api/v1/users/{user_id}"

PASSWORD = "test1234"


async def login(client, email: str):
	return await client.post(
		"/api/v1/users/login/json",
		json={"email": email, "password": PASSWORD},
	)


@pytest.mark.asyncio
async def test_set_admin_promotes_user(db, customer):
	"""Сервис, которым пользуется CLI, выдаёт и снимает права админа."""
	promoted = await UserService.set_admin(db, customer.id, True)
	assert promoted.is_admin is True

	demoted = await UserService.set_admin(db, customer.id, False)
	assert demoted.is_admin is False


@pytest.mark.asyncio
async def test_set_admin_unknown_user_returns_404(db):
	from core.errors import NotFoundError

	with pytest.raises(NotFoundError):
		await UserService.set_admin(db, 999_999, True)


@pytest.mark.asyncio
async def test_admin_can_list_users(client, db, customer, executor, current_user_override):
	"""Админ видит список пользователей с пагинацией."""
	executor.is_admin = True
	await db.flush()
	current_user_override.switch_to(executor)

	# Создаём ещё одного пользователя, чтобы было больше одной записи
	await make_user(db, email="extra@test.com", username="extra")

	resp = await client.get(LIST_API, headers=auth_headers(executor.id))
	assert resp.status_code == 200, resp.text
	data = resp.json()
	assert "users" in data and "total" in data
	assert data["total"] >= 3
	assert len(data["users"]) <= 20


@pytest.mark.asyncio
async def test_non_admin_cannot_list_users(client, db, customer, executor, current_user_override):
	"""Обычный пользователь не может просматривать список пользователей."""
	current_user_override.switch_to(executor)

	resp = await client.get(LIST_API, headers=auth_headers(executor.id))
	assert resp.status_code == 403, resp.text


@pytest.mark.asyncio
async def test_admin_can_update_user(client, db, customer, executor, current_user_override):
	"""Админ может обновлять поля пользователя, включая is_admin/is_active."""
	executor.is_admin = True
	await db.flush()
	current_user_override.switch_to(executor)

	# Назначаем админом
	resp = await client.patch(
		UPDATE_API.format(user_id=customer.id),
		headers=auth_headers(executor.id),
		json={"is_admin": True, "is_active": False},
	)
	assert resp.status_code == 200, resp.text
	body = resp.json()
	assert body["is_admin"] is True
	assert body["is_active"] is False

	# Проверяем, что пользователь больше не может войти
	assert (await login(client, customer.email)).status_code == 403


@pytest.mark.asyncio
async def test_admin_cannot_update_self(client, db, executor, current_user_override):
	"""Админ не может обновить самого себя через этот эндпоинт."""
	executor.is_admin = True
	await db.flush()
	current_user_override.switch_to(executor)

	resp = await client.patch(
		UPDATE_API.format(user_id=executor.id),
		headers=auth_headers(executor.id),
		json={"is_active": False},
	)
	assert resp.status_code == 400, resp.text


@pytest.mark.asyncio
async def test_non_admin_cannot_update_user(client, db, customer, executor, current_user_override):
	"""Обычный пользователь не может обновить другого пользователя."""
	current_user_override.switch_to(executor)

	resp = await client.patch(
		UPDATE_API.format(user_id=customer.id),
		headers=auth_headers(executor.id),
		json={"is_admin": True},
	)
	assert resp.status_code == 403, resp.text


@pytest.mark.asyncio
async def test_update_user_unknown_returns_404(client, db, executor, current_user_override):
	executor.is_admin = True
	await db.flush()
	current_user_override.switch_to(executor)

	resp = await client.patch(
		UPDATE_API.format(user_id=999_999),
		headers=auth_headers(executor.id),
		json={"is_admin": True},
	)
	assert resp.status_code == 404, resp.text
