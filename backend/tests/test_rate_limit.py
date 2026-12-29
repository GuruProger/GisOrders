import pytest

from api.v1.chat.models import Chat
from core.config import settings
from core.rate_limit import build_rate_limiter

LOGIN_API = "/api/v1/users/login/json"
REGISTER_API = "/api/v1/users/register"
REFRESH_API = "/api/v1/users/refresh"
RESET_PASSWORD_API = "/api/v1/users/reset-password"
VERIFY_EMAIL_API = "/api/v1/users/verify-email"
ORDERS_API = "/api/v1/orders/"
SEND_MESSAGE_API = "/api/v1/chats/{chat_id}/messages"

ORDER_BODY = {
	"title": "Спилить сухую сосну",
	"description": "Дерево во дворе, доступ свободный",
	"min_price": 1000,
	"max_price": 5000,
	"deadline": "2035-01-01T10:00:00Z",
	"address": "Москва, тестовый адрес",
	"tree_type": "Сосна",
	"tree_height": 12,
	"tree_diameter": 35,
	"lat": 55.7558,
	"lon": 37.6173,
}


def single_shot_limiter():
	return build_rate_limiter(limit=1, window_seconds=3600)


def assert_rate_limited(resp) -> None:
	assert resp.status_code == 429, resp.text
	assert resp.json()["error_code"] == "rate_limited"
	assert "Retry-After" in resp.headers


async def login(client, email: str, password: str):
	return await client.post(LOGIN_API, json={"email": email, "password": password})


@pytest.mark.asyncio
async def test_login_attempts_are_rate_limited(client, customer):
	"""Серия неудачных попыток входа блокирует дальнейшие попытки с этого IP."""
	for attempt in range(settings.login_rate_limit):
		resp = await login(client, customer.email, "WrongPassword1")
		assert resp.status_code == 401, (
			f"Попытка {attempt + 1} должна отклоняться как неверный пароль, "
			f"получено {resp.status_code}: {resp.text}"
		)
	
	blocked = await login(client, customer.email, "test1234")
	
	assert blocked.status_code == 429, (
		f"После {settings.login_rate_limit} попыток должен срабатывать лимит. "
		f"Получено {blocked.status_code}: {blocked.text}"
	)
	assert blocked.json()["error_code"] == "rate_limited"
	assert "Retry-After" in blocked.headers


@pytest.mark.asyncio
async def test_login_limit_is_scoped_per_email(client, customer, executor):
	"""Лимит одного аккаунта не блокирует вход другого с того же IP."""
	for _ in range(settings.login_rate_limit):
		await login(client, customer.email, "WrongPassword1")
	
	resp = await login(client, executor.email, "test1234")
	
	assert resp.status_code == 200, (
		f"Другой аккаунт не должен страдать от лимита. "
		f"Получено {resp.status_code}: {resp.text}"
	)


@pytest.mark.asyncio
async def test_registration_is_rate_limited(client):
	"""Массовая регистрация с одного IP ограничена."""
	for index in range(settings.register_rate_limit):
		resp = await client.post(
			REGISTER_API,
			json={
				"email": f"bulk{index}@test.com",
				"username": f"bulk{index}",
				"password": "Password123",
			},
		)
		assert resp.status_code == 200, resp.text
	
	resp = await client.post(
		REGISTER_API,
		json={
			"email": "overflow@test.com",
			"username": "overflow",
			"password": "Password123",
		},
	)
	
	assert resp.status_code == 429, (
		f"После {settings.register_rate_limit} регистраций должен срабатывать лимит. "
		f"Получено {resp.status_code}: {resp.text}"
	)


@pytest.mark.asyncio
async def test_refresh_is_rate_limited(client, monkeypatch):
	"""Повторные refresh-запросы с одного IP упираются в лимит."""
	import api.v1.users.routers as users_router

	monkeypatch.setattr(users_router, "refresh_limiter", single_shot_limiter())
	body = {"refresh_token": "x" * 32}

	first = await client.post(REFRESH_API, json=body)
	assert first.status_code == 401, first.text

	blocked = await client.post(REFRESH_API, json=body)
	assert_rate_limited(blocked)


@pytest.mark.asyncio
async def test_reset_password_is_rate_limited(client, monkeypatch):
	"""Перебор токенов сброса пароля ограничен по IP."""
	import api.v1.users.routers as users_router

	monkeypatch.setattr(
		users_router,
		"reset_password_limiter",
		single_shot_limiter(),
	)
	body = {"token": "x" * 32, "new_password": "StrongPass1"}

	first = await client.post(RESET_PASSWORD_API, json=body)
	assert first.status_code == 401, first.text

	blocked = await client.post(RESET_PASSWORD_API, json=body)
	assert_rate_limited(blocked)


@pytest.mark.asyncio
async def test_verify_email_is_rate_limited(client, monkeypatch):
	"""Перебор токенов подтверждения email ограничен по IP."""
	import api.v1.users.routers as users_router

	monkeypatch.setattr(
		users_router,
		"verify_email_limiter",
		single_shot_limiter(),
	)
	body = {"token": "x" * 32}

	first = await client.post(VERIFY_EMAIL_API, json=body)
	assert first.status_code == 401, first.text

	blocked = await client.post(VERIFY_EMAIL_API, json=body)
	assert_rate_limited(blocked)


@pytest.mark.asyncio
async def test_order_write_is_rate_limited(
		client, customer, cust_headers, current_user_override, monkeypatch
):
	"""Создание заказов ограничено по IP и пользователю."""
	import api.v1.orders.routers as orders_router

	monkeypatch.setattr(
		orders_router,
		"order_write_limiter",
		single_shot_limiter(),
	)
	current_user_override.switch_to(customer)

	first = await client.post(ORDERS_API, json=ORDER_BODY, headers=cust_headers)
	assert first.status_code == 200, first.text

	blocked = await client.post(ORDERS_API, json=ORDER_BODY, headers=cust_headers)
	assert_rate_limited(blocked)


@pytest.mark.asyncio
async def test_message_send_is_rate_limited(
		client, db, customer, executor, order, cust_headers,
		current_user_override, monkeypatch,
):
	"""Отправка сообщений в чат ограничена по IP и пользователю."""
	import api.v1.chat.routers as chat_router

	monkeypatch.setattr(
		chat_router,
		"message_limiter",
		single_shot_limiter(),
	)
	current_user_override.switch_to(customer)

	chat = Chat(
		order_id=order.id,
		customer_id=customer.id,
		executor_id=executor.id,
		is_active=True,
	)
	db.add(chat)
	await db.flush()
	await db.refresh(chat)

	url = SEND_MESSAGE_API.format(chat_id=chat.id)
	first = await client.post(url, json={"text": "Первое сообщение"}, headers=cust_headers)
	assert first.status_code == 200, first.text

	blocked = await client.post(
		url, json={"text": "Второе сообщение"}, headers=cust_headers
	)
	assert_rate_limited(blocked)
