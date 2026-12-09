"""Refresh-токен в HttpOnly cookie и обратная совместимость body-доставки."""

import pytest
from httpx import ASGITransport, AsyncClient

from main import app

LOGIN_API = "/api/v1/users/login/json"
REFRESH_API = "/api/v1/users/refresh"
LOGOUT_API = "/api/v1/users/logout"

COOKIE_NAME = "gisorders_refresh"
PASSWORD = "test1234"


async def login(client: AsyncClient, customer, *, delivery: bool = False):
	headers = {"X-Refresh-Token-Delivery": "body"} if delivery else None
	return await client.post(
		LOGIN_API,
		json={"email": customer.email, "password": PASSWORD},
		headers=headers,
	)


def set_cookie_header(response) -> str:
	header = response.headers.get("set-cookie")
	assert header, "ответ должен выставлять Set-Cookie"
	return header


def cookie_value(response) -> str:
	first = set_cookie_header(response).split(";", 1)[0]
	name, _, value = first.partition("=")
	assert name == COOKIE_NAME
	return value


def make_client(*, base_url: str = "http://test") -> AsyncClient:
	return AsyncClient(transport=ASGITransport(app=app), base_url=base_url)


@pytest.mark.asyncio
async def test_login_sets_httponly_cookie_and_omits_body_token(client, db, customer):
	resp = await login(client, customer)

	assert resp.status_code == 200, resp.text
	header = set_cookie_header(resp).lower()
	assert "httponly" in header
	assert "samesite=lax" in header
	assert "path=/api/v1/users" in header
	assert "secure" not in header
	assert "refresh_token" not in resp.json()


@pytest.mark.asyncio
async def test_delivery_header_returns_refresh_token_in_body(client, db, customer):
	resp = await login(client, customer, delivery=True)

	assert resp.status_code == 200, resp.text
	assert resp.json()["refresh_token"]
	# Cookie выставляется в любом случае.
	assert "httponly" in set_cookie_header(resp).lower()


@pytest.mark.asyncio
async def test_cookie_only_refresh_rotates_and_hides_body_token(client, db, customer):
	first = await login(client, customer)
	old_value = cookie_value(first)

	resp = await client.post(REFRESH_API)

	assert resp.status_code == 200, resp.text
	body = resp.json()
	assert body["access_token"]
	assert "refresh_token" not in body
	new_value = cookie_value(resp)
	assert new_value != old_value


@pytest.mark.asyncio
async def test_reusing_rotated_cookie_revokes_all_sessions(client, db, customer):
	first = await login(client, customer)
	old_value = cookie_value(first)

	rotated = await client.post(REFRESH_API)
	assert rotated.status_code == 200, rotated.text
	new_value = cookie_value(rotated)
	assert new_value != old_value

	async with make_client() as raw:
		reuse = await raw.post(
			REFRESH_API,
			headers={"Cookie": f"{COOKIE_NAME}={old_value}"},
		)
	assert reuse.status_code == 401, reuse.text
	assert reuse.json()["error_code"] == "refresh_token_reuse"

	# Повторное использование старого токена отзывает и новую сессию.
	async with make_client() as raw:
		after = await raw.post(
			REFRESH_API,
			headers={"Cookie": f"{COOKIE_NAME}={new_value}"},
		)
	assert after.status_code == 401, after.text


@pytest.mark.asyncio
async def test_logout_without_body_clears_cookie_and_revokes_token(client, db, customer):
	first = await login(client, customer)
	old_value = cookie_value(first)

	resp = await client.post(LOGOUT_API)

	assert resp.status_code == 204, resp.text
	cleared = set_cookie_header(resp).lower()
	assert f"{COOKIE_NAME}=" in cleared
	assert "max-age=0" in cleared

	async with make_client() as raw:
		after = await raw.post(
			REFRESH_API,
			headers={"Cookie": f"{COOKIE_NAME}={old_value}"},
		)
	assert after.status_code == 401, after.text


@pytest.mark.asyncio
async def test_logout_without_any_token_is_idempotent(client):
	resp = await client.post(LOGOUT_API)

	assert resp.status_code == 204, resp.text
	assert f"{COOKIE_NAME}=" in set_cookie_header(resp).lower()


@pytest.mark.asyncio
async def test_body_only_refresh_still_works(client, db, customer):
	body = (await login(client, customer, delivery=True)).json()

	resp = await client.post(
		REFRESH_API,
		json={"refresh_token": body["refresh_token"]},
	)

	assert resp.status_code == 200, resp.text
	assert resp.json()["access_token"]
	# Без заголовка доставки ответ снова не содержит токен в теле.
	assert "refresh_token" not in resp.json()


@pytest.mark.asyncio
async def test_refresh_without_token_is_rejected(client):
	resp = await client.post(REFRESH_API)

	assert resp.status_code == 401, resp.text
	assert resp.json()["error_code"] == "refresh_token_missing"


@pytest.mark.asyncio
async def test_https_request_marks_cookie_secure(db, customer):
	async with make_client(base_url="https://test") as secure_client:
		resp = await login(secure_client, customer)

	assert resp.status_code == 200, resp.text
	assert "secure" in set_cookie_header(resp).lower()


@pytest.mark.asyncio
async def test_cookie_refresh_with_foreign_origin_is_rejected(
	client, db, customer, monkeypatch
):
	from core.config import settings

	await login(client, customer)
	monkeypatch.setattr(settings, "cors_origins", ["https://app.example.com"])

	resp = await client.post(
		REFRESH_API,
		headers={"Origin": "https://evil.example.com"},
	)

	assert resp.status_code == 403, resp.text
	assert resp.json()["error_code"] == "origin_not_allowed"


@pytest.mark.asyncio
async def test_cookie_refresh_with_allowed_origin_succeeds(
	client, db, customer, monkeypatch
):
	from core.config import settings

	await login(client, customer)
	monkeypatch.setattr(settings, "cors_origins", ["https://app.example.com"])

	resp = await client.post(
		REFRESH_API,
		headers={"Origin": "https://app.example.com"},
	)

	assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_cookie_refresh_with_wildcard_anywhere_allows_any_origin(
	client, db, customer, monkeypatch
):
	"""Wildcard в любом месте списка означает allow-all, как в Starlette."""
	from core.config import settings

	await login(client, customer)
	monkeypatch.setattr(
		settings, "cors_origins", ["*", "https://app.example.com"]
	)

	resp = await client.post(
		REFRESH_API,
		headers={"Origin": "https://evil.example.com"},
	)

	assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_body_refresh_ignores_foreign_origin(
	client, db, customer, monkeypatch
):
	from core.config import settings

	body = (await login(client, customer, delivery=True)).json()
	monkeypatch.setattr(settings, "cors_origins", ["https://app.example.com"])

	resp = await client.post(
		REFRESH_API,
		json={"refresh_token": body["refresh_token"]},
		headers={"Origin": "https://evil.example.com"},
	)

	assert resp.status_code == 200, resp.text
