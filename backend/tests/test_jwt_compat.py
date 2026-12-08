"""Совместимость JWT после перехода с python-jose на PyJWT.

Токены, выпущенные до деплоя, — обычные HS256-JWT, поэтому их нужно проверять
даже без установленного python-jose. Здесь токены собираются вручную через
hmac/hashlib/base64url, то есть ровно так, как их подписывала старая библиотека.
"""

import base64
import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone

import jwt as pyjwt
import pytest

from core.auth import create_access_token
from core.config import settings
from core.errors import AuthenticationError
from core.security import get_user_from_token


def _b64url(raw: bytes) -> str:
	return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _encode_segment(data: dict) -> str:
	return _b64url(json.dumps(data, separators=(",", ":")).encode("utf-8"))


def _craft_token(payload: dict, *, alg: str = "HS256", secret: str | None = None) -> str:
	"""Собирает JWT вручную, воспроизводя семантику python-jose."""
	header = {"alg": alg, "typ": "JWT"}
	signing_input = f"{_encode_segment(header)}.{_encode_segment(payload)}"
	signature = hmac.new(
		(secret or settings.jwt_secret_key).encode("utf-8"),
		signing_input.encode("ascii"),
		hashlib.sha256,
	).digest()
	return f"{signing_input}.{_b64url(signature)}"


def _craft_unsigned_token(payload: dict) -> str:
	"""Токен с alg=none и пустой подписью — классическая атака обхода проверки."""
	header = {"alg": "none", "typ": "JWT"}
	return f"{_encode_segment(header)}.{_encode_segment(payload)}."


def _access_payload(user_id: int, *, expires_delta: timedelta = timedelta(minutes=5)) -> dict:
	now = datetime.now(timezone.utc)
	return {
		"user_id": user_id,
		"token_type": "access",
		"iat": int(now.timestamp()),
		"exp": int((now + expires_delta).timestamp()),
	}


@pytest.mark.asyncio
async def test_raw_hs256_token_from_old_library_is_accepted(db, customer):
	"""Токен, подписанный вручную как python-jose, остаётся валидным."""
	token = _craft_token(_access_payload(customer.id))

	user = await get_user_from_token(db, token)

	assert user.id == customer.id


@pytest.mark.asyncio
async def test_created_access_token_decodes_with_pyjwt_allowlist(db, customer):
	"""Токен из create_access_token декодируется PyJWT с allowlist HS256."""
	token = create_access_token(data={"user_id": customer.id})

	payload = pyjwt.decode(token, settings.jwt_secret_key, algorithms=["HS256"])

	assert payload["user_id"] == customer.id
	assert payload["token_type"] == "access"


@pytest.mark.asyncio
async def test_raw_hs256_token_with_wrong_secret_is_rejected(db, customer):
	token = _craft_token(_access_payload(customer.id), secret="y" * 64)

	with pytest.raises(AuthenticationError) as exc_info:
		await get_user_from_token(db, token)

	assert exc_info.value.code == "token_invalid"


@pytest.mark.asyncio
async def test_expired_raw_hs256_token_is_rejected_as_expired(db, customer):
	token = _craft_token(_access_payload(customer.id, expires_delta=timedelta(minutes=-5)))

	with pytest.raises(AuthenticationError) as exc_info:
		await get_user_from_token(db, token)

	assert exc_info.value.code == "token_expired"


@pytest.mark.asyncio
async def test_alg_none_token_is_rejected(db, customer):
	token = _craft_unsigned_token(_access_payload(customer.id))

	with pytest.raises(AuthenticationError) as exc_info:
		await get_user_from_token(db, token)

	assert exc_info.value.code == "token_invalid"


@pytest.mark.asyncio
async def test_rs256_header_is_rejected(db, customer):
	"""HS256-подпись под заголовком RS256 не должна приниматься."""
	token = _craft_token(_access_payload(customer.id), alg="RS256")

	with pytest.raises(AuthenticationError) as exc_info:
		await get_user_from_token(db, token)

	assert exc_info.value.code == "token_invalid"
