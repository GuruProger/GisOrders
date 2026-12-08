import logging

import pytest
from conftest import auth_headers
from test_refresh_tokens import PASSWORD, login, refresh

ME_API = "/api/v1/users/me"

NEW_EMAIL = "changed@test.com"


async def change_email(client, customer, *, email=NEW_EMAIL, password=None):
	payload = {"email": email}
	if password is not None:
		payload["current_password"] = password
	return await client.patch(
		ME_API,
		json=payload,
		headers=auth_headers(customer.id),
	)


@pytest.mark.asyncio
async def test_email_change_requires_current_password(client, customer):
	resp = await change_email(client, customer)

	assert resp.status_code == 401, resp.text
	assert resp.json()["error_code"] == "password_required"
	assert customer.email == "cust@test.com"


@pytest.mark.asyncio
async def test_email_change_rejects_wrong_password(client, customer):
	resp = await change_email(client, customer, password="WrongPassword1")

	assert resp.status_code == 401, resp.text
	assert resp.json()["error_code"] == "invalid_password"
	assert customer.email == "cust@test.com"


@pytest.mark.asyncio
async def test_email_change_with_password_verifies_again_and_revokes_sessions(
	client, db, customer,
):
	customer.is_verified = True
	await db.flush()
	tokens = await login(client, customer)

	resp = await change_email(client, customer, password=PASSWORD)

	assert resp.status_code == 200, resp.text
	body = resp.json()
	assert body["email"] == NEW_EMAIL

	await db.refresh(customer)
	assert customer.email == NEW_EMAIL
	assert customer.is_verified is False

	revoked = await refresh(client, tokens["refresh_token"])
	assert revoked.status_code == 401, revoked.text


@pytest.mark.asyncio
async def test_username_and_phone_update_do_not_require_password(client, customer):
	resp = await client.patch(
		ME_API,
		json={"username": "renamed", "phone_number": "+79990000001"},
		headers=auth_headers(customer.id),
	)

	assert resp.status_code == 200, resp.text
	body = resp.json()
	assert body["username"] == "renamed"
	assert body["phone_number"] == "+79990000001"


@pytest.mark.asyncio
async def test_delete_account_requires_body(client, customer):
	resp = await client.request("DELETE", ME_API, headers=auth_headers(customer.id))

	assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_delete_account_rejects_wrong_password(client, customer):
	resp = await client.request(
		"DELETE",
		ME_API,
		json={"current_password": "WrongPassword1"},
		headers=auth_headers(customer.id),
	)

	assert resp.status_code == 401, resp.text
	assert resp.json()["error_code"] == "invalid_password"

	me = await client.get(ME_API, headers=auth_headers(customer.id))
	assert me.status_code == 200, me.text
	assert me.json()["id"] == customer.id


@pytest.mark.asyncio
async def test_delete_account_with_password_removes_user(client, customer):
	resp = await client.request(
		"DELETE",
		ME_API,
		json={"current_password": PASSWORD},
		headers=auth_headers(customer.id),
	)

	assert resp.status_code == 204, resp.text

	me = await client.get(ME_API, headers=auth_headers(customer.id))
	assert me.status_code == 401, me.text


@pytest.mark.asyncio
async def test_password_never_appears_in_logs(client, customer, caplog):
	caplog.set_level(logging.DEBUG)
	wrong_password = "Wr0ngSecret99"

	await login(client, customer)
	await change_email(client, customer, password=wrong_password)
	await change_email(client, customer, password=PASSWORD)

	assert wrong_password not in caplog.text
	assert PASSWORD not in caplog.text
