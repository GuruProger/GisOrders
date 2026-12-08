import hashlib
import logging

import pytest

from api.v1.users.services import RefreshTokenService, UserService


@pytest.mark.asyncio
async def test_password_reset_token_is_not_logged(db, customer, caplog):
	"""Токен сброса пароля не должен попадать в логи вместе с email."""
	token = await UserService.create_password_reset_token(db, customer)

	with caplog.at_level(logging.INFO, logger="api.v1.users.services"):
		RefreshTokenService.send_password_reset_email(customer.email, token)

	assert token not in caplog.text
	for record in caplog.records:
		assert token not in record.getMessage()


@pytest.mark.asyncio
async def test_email_verification_token_is_not_logged(db, customer, caplog):
	"""Токен подтверждения email не должен попадать в логи вместе с email."""
	token = await UserService.create_email_verification_token(db, customer)

	with caplog.at_level(logging.INFO, logger="api.v1.users.services"):
		RefreshTokenService.send_email_verification(customer.email, token)

	assert token not in caplog.text
	for record in caplog.records:
		assert token not in record.getMessage()


@pytest.mark.asyncio
async def test_password_reset_token_is_stored_hashed(db, customer):
	"""В БД хранится только SHA-256 токена, проверка работает по сырому токену."""
	raw_token = await UserService.create_password_reset_token(db, customer)
	await db.refresh(customer)

	expected_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
	assert customer.password_reset_token == expected_hash
	assert customer.password_reset_token != raw_token

	found = await UserService.verify_password_reset_token(db, raw_token)
	assert found is not None
	assert found.id == customer.id
	assert await UserService.verify_password_reset_token(db, raw_token + "x") is None


@pytest.mark.asyncio
async def test_email_verification_token_is_stored_hashed(db, customer):
	"""Токен подтверждения email также хранится в виде SHA-256."""
	raw_token = await UserService.create_email_verification_token(db, customer)
	await db.refresh(customer)

	expected_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
	assert customer.email_verification_token == expected_hash
	assert customer.email_verification_token != raw_token

	found = await UserService.verify_email_verification_token(db, raw_token)
	assert found is not None
	assert found.id == customer.id
	assert await UserService.verify_email_verification_token(db, raw_token + "x") is None


@pytest.mark.asyncio
async def test_changing_email_resets_verification_state(db, customer):
	"""Смена email сбрасывает подтверждение и старый токен верификации."""
	customer.is_verified = True
	await UserService.create_email_verification_token(db, customer)
	await db.refresh(customer)
	assert customer.email_verification_token is not None

	updated = await UserService.update_user(
		db,
		customer.id,
		{"email": "new-address@test.com"},
	)

	assert updated.email == "new-address@test.com"
	assert updated.is_verified is False
	assert updated.email_verification_token is None
	assert updated.email_verification_expires is None
