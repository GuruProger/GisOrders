import pytest

RESET_PASSWORD_API = "/api/v1/users/reset-password"


@pytest.mark.parametrize("password", ["1", "lowercase1"])
@pytest.mark.asyncio
async def test_reset_password_rejects_weak_password_before_token_lookup(
	client, password
):
	"""Слабый пароль отклоняется схемой (422) до проверки токена."""
	resp = await client.post(
		RESET_PASSWORD_API,
		json={"token": "x" * 32, "new_password": password},
	)

	assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_reset_password_accepts_strong_password_and_checks_token(client):
	"""Сильный пароль проходит схему и доходит до проверки токена."""
	resp = await client.post(
		RESET_PASSWORD_API,
		json={"token": "x" * 32, "new_password": "StrongPass1"},
	)

	assert resp.status_code == 401, resp.text
	assert resp.json()["error_code"] == "password_reset_token_invalid"


@pytest.mark.asyncio
async def test_reset_password_rejects_short_token(client):
	"""Слишком короткий токен отклоняется схемой."""
	resp = await client.post(
		RESET_PASSWORD_API,
		json={"token": "short", "new_password": "StrongPass1"},
	)

	assert resp.status_code == 422, resp.text
