import json

import pytest
from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from api.v1.orders.schemas import OrderCreate, OrderFilters, OrderUpdate
from api.v1.users.schemas import (
	DeleteAccountRequest,
	LoginRequest,
	PasswordChangeRequest,
	RefreshRequest,
	ResetPasswordRequest,
	UserAdminUpdate,
	UserCreate,
	UserUpdate,
	VerifyEmailRequest,
)
from core.config import settings

TOO_LARGE_DETAIL = "Размер тела запроса превышает допустимый предел"


def _build_limited_app(max_body_bytes: int):
	from core.middleware import BodySizeLimitMiddleware

	test_app = FastAPI()
	state: dict = {"calls": 0, "completed": 0, "body": None}

	@test_app.post("/echo")
	async def echo(request: Request):
		state["calls"] += 1
		state["body"] = await request.body()
		state["completed"] += 1
		return {"size": len(state["body"])}

	@test_app.post("/form")
	async def form(request: Request):
		state["calls"] += 1
		await request.form()
		state["completed"] += 1
		return {"ok": True}

	@test_app.get("/ping")
	async def ping():
		state["calls"] += 1
		return {"ok": True}

	test_app.add_middleware(BodySizeLimitMiddleware, max_body_bytes=max_body_bytes)
	return test_app, state


def _base_scope(
	method: str,
	path: str,
	headers: list[tuple[bytes, bytes]] | None = None,
) -> dict:
	return {
		"type": "http",
		"asgi": {"version": "3.0"},
		"http_version": "1.1",
		"method": method,
		"scheme": "http",
		"path": path,
		"raw_path": path.encode(),
		"query_string": b"",
		"root_path": "",
		"headers": headers if headers is not None else [(b"host", b"test")],
		"client": ("127.0.0.1", 12345),
		"server": ("test", 80),
	}


async def _run_asgi(app, scope: dict, messages: list[dict]) -> list[dict]:
	sent: list[dict] = []
	pending = list(messages)

	async def receive():
		if pending:
			return pending.pop(0)
		return {"type": "http.disconnect"}

	async def send(message: dict):
		sent.append(message)

	await app(scope, receive, send)
	return sent


def _response_json(sent: list[dict]) -> dict:
	body = b"".join(
		message.get("body", b"")
		for message in sent
		if message["type"] == "http.response.body"
	)
	return json.loads(body)


@pytest.mark.asyncio
async def test_body_size_limit_rejects_oversized_body_by_content_length():
	app, state = _build_limited_app(100)

	async with AsyncClient(
		transport=ASGITransport(app=app), base_url="http://test"
	) as client:
		resp = await client.post("/echo", content=b"x" * 101)

	assert resp.status_code == 413
	assert resp.headers["content-type"] == "application/json"
	assert resp.json() == {
		"detail": TOO_LARGE_DETAIL,
		"error_code": "payload_too_large",
	}
	assert state["calls"] == 0


@pytest.mark.asyncio
async def test_body_size_limit_rejects_streamed_body_without_content_length():
	app, state = _build_limited_app(100)

	async def body_stream():
		yield b"x" * 60
		yield b"x" * 60

	async with AsyncClient(
		transport=ASGITransport(app=app), base_url="http://test"
	) as client:
		resp = await client.post("/echo", content=body_stream())

	assert resp.status_code == 413
	assert resp.json() == {
		"detail": TOO_LARGE_DETAIL,
		"error_code": "payload_too_large",
	}
	assert state["completed"] == 0


@pytest.mark.asyncio
async def test_body_size_limit_rejects_streamed_multipart_body():
	app, state = _build_limited_app(100)
	boundary = "----bodylimitboundary"
	multipart_body = (
		f"--{boundary}\r\n"
		'Content-Disposition: form-data; name="field"\r\n\r\n'
		+ "x" * 120
		+ f"\r\n--{boundary}--\r\n"
	).encode()

	async def body_stream():
		yield multipart_body[:40]
		yield multipart_body[40:]

	async with AsyncClient(
		transport=ASGITransport(app=app), base_url="http://test"
	) as client:
		resp = await client.post(
			"/form",
			content=body_stream(),
			headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
		)

	assert resp.status_code == 413, resp.text
	assert resp.json() == {
		"detail": TOO_LARGE_DETAIL,
		"error_code": "payload_too_large",
	}
	assert state["completed"] == 0


@pytest.mark.asyncio
async def test_body_size_limit_rejects_body_exceeding_understated_content_length():
	app, state = _build_limited_app(100)
	scope = _base_scope(
		"POST",
		"/echo",
		headers=[
			(b"host", b"test"),
			(b"content-length", b"10"),
			(b"content-type", b"application/octet-stream"),
		],
	)

	sent = await _run_asgi(
		app,
		scope,
		[
			{"type": "http.request", "body": b"x" * 60, "more_body": True},
			{"type": "http.request", "body": b"x" * 60, "more_body": False},
		],
	)

	status = next(
		message["status"]
		for message in sent
		if message["type"] == "http.response.start"
	)
	assert status == 413
	assert _response_json(sent) == {
		"detail": TOO_LARGE_DETAIL,
		"error_code": "payload_too_large",
	}
	assert state["completed"] == 0


@pytest.mark.asyncio
async def test_body_size_limit_passes_disconnect_message_through():
	from core.middleware import BodySizeLimitMiddleware

	seen_messages: list[dict] = []

	async def inner_app(scope, receive, send):
		seen_messages.append(await receive())

	async def receive():
		return {"type": "http.disconnect"}

	sent: list[dict] = []

	async def send(message: dict):
		sent.append(message)

	middleware = BodySizeLimitMiddleware(inner_app, max_body_bytes=100)
	await middleware(_base_scope("POST", "/echo"), receive, send)

	assert seen_messages == [{"type": "http.disconnect"}]
	assert sent == []


@pytest.mark.asyncio
async def test_body_size_limit_allows_body_at_and_below_limit():
	app, state = _build_limited_app(100)

	async with AsyncClient(
		transport=ASGITransport(app=app), base_url="http://test"
	) as client:
		exact = await client.post("/echo", content=b"x" * 100)
		below = await client.post("/echo", content=b"y" * 99)

	assert exact.status_code == 200
	assert exact.json() == {"size": 100}
	assert below.status_code == 200
	assert below.json() == {"size": 99}
	assert state["calls"] == 2
	assert state["completed"] == 2
	assert state["body"] == b"y" * 99


@pytest.mark.asyncio
async def test_body_size_limit_get_without_body_passes_through():
	app, state = _build_limited_app(100)

	async with AsyncClient(
		transport=ASGITransport(app=app), base_url="http://test"
	) as client:
		resp = await client.get("/ping")

	assert resp.status_code == 200
	assert resp.json() == {"ok": True}
	assert state["calls"] == 1


@pytest.mark.asyncio
async def test_body_size_limit_does_not_read_body_when_app_does_not_read_it():
	from core.middleware import BodySizeLimitMiddleware

	receive_calls = 0

	async def inner_app(scope, receive, send):
		await send(
			{
				"type": "http.response.start",
				"status": 200,
				"headers": [(b"content-type", b"text/plain")],
			}
		)
		await send({"type": "http.response.body", "body": b"ok"})

	async def receive():
		nonlocal receive_calls
		receive_calls += 1
		raise AssertionError(
			"middleware не должен читать тело, если приложение его не запрашивает"
		)

	sent: list[dict] = []

	async def send(message: dict):
		sent.append(message)

	scope = _base_scope(
		"POST",
		"/no-read",
		headers=[
			(b"host", b"test"),
			(b"content-length", b"10"),
			(b"content-type", b"application/json"),
		],
	)
	middleware = BodySizeLimitMiddleware(inner_app, max_body_bytes=100)
	await middleware(scope, receive, send)

	assert receive_calls == 0
	assert sent[0]["type"] == "http.response.start"
	assert sent[0]["status"] == 200


@pytest.mark.asyncio
async def test_body_size_limit_streams_chunks_without_waiting_for_end():
	from core.middleware import BodySizeLimitMiddleware

	received: list[dict] = []
	receive_calls = 0
	first_chunk = {"type": "http.request", "body": b"x" * 40, "more_body": True}

	async def inner_app(scope, receive, send):
		received.append(await receive())
		await send({"type": "http.response.start", "status": 200, "headers": []})
		await send({"type": "http.response.body", "body": b"first-chunk"})

	async def receive():
		nonlocal receive_calls
		receive_calls += 1
		if receive_calls == 1:
			return first_chunk
		raise AssertionError("приложение не должно ждать конца тела")

	sent: list[dict] = []

	async def send(message: dict):
		sent.append(message)

	middleware = BodySizeLimitMiddleware(inner_app, max_body_bytes=100)
	await middleware(_base_scope("POST", "/stream"), receive, send)

	assert receive_calls == 1
	assert received == [first_chunk]
	assert sent[0]["type"] == "http.response.start"
	assert sent[0]["status"] == 200
	assert sent[1]["type"] == "http.response.body"
	assert sent[1]["body"] == b"first-chunk"


@pytest.mark.asyncio
async def test_body_size_limit_streamed_body_is_413_with_error_handlers():
	from core.errors import register_error_handlers
	from core.middleware import BodySizeLimitMiddleware

	test_app = FastAPI()
	register_error_handlers(test_app)

	@test_app.post("/echo")
	async def echo(request: Request):
		return {"size": len(await request.body())}

	test_app.add_middleware(BodySizeLimitMiddleware, max_body_bytes=100)

	async def body_stream():
		yield b"x" * 60
		yield b"x" * 60

	async with AsyncClient(
		transport=ASGITransport(app=test_app), base_url="http://test"
	) as client:
		resp = await client.post("/echo", content=body_stream())

	assert resp.status_code == 413, resp.text
	assert resp.json() == {
		"detail": TOO_LARGE_DETAIL,
		"error_code": "payload_too_large",
	}


@pytest.mark.asyncio
async def test_real_app_rejects_oversized_body_before_routing():
	from main import app

	payload = b"x" * (settings.max_request_body_bytes + 1)

	async with AsyncClient(
		transport=ASGITransport(app=app), base_url="http://test"
	) as client:
		resp = await client.post(
			"/api/v1/users/login/json",
			content=payload,
			headers={
				"Content-Type": "application/json",
				"Origin": "http://example.com",
			},
		)

	assert resp.status_code == 413, resp.text
	assert resp.json() == {
		"detail": TOO_LARGE_DETAIL,
		"error_code": "payload_too_large",
	}
	assert "X-Request-ID" in resp.headers
	if "*" in settings.cors_origins:
		assert resp.headers["access-control-allow-origin"] == "*"


def _user_create_payload(**overrides) -> dict:
	payload = {
		"email": "user@example.com",
		"username": "valid_user",
		"password": "StrongPass1",
	}
	payload.update(overrides)
	return payload


def _order_payload(**overrides) -> dict:
	payload = {
		"title": "Спилить сосну",
		"description": "Дерево во дворе, доступ свободный",
		"deadline": "2099-01-01T10:00:00Z",
		"address": "Москва, тестовый адрес",
		"tree_type": "Сосна",
		"tree_height": 12,
		"tree_diameter": 35,
		"lat": 55.7558,
		"lon": 37.6173,
	}
	payload.update(overrides)
	return payload


def test_username_max_length_boundary():
	username_64 = "u" * 64
	username_65 = "u" * 65

	assert UserCreate(**_user_create_payload(username=username_64)).username == username_64
	with pytest.raises(ValidationError):
		UserCreate(**_user_create_payload(username=username_65))

	assert UserUpdate(username=username_64).username == username_64
	with pytest.raises(ValidationError):
		UserUpdate(username=username_65)

	assert UserAdminUpdate(username=username_64).username == username_64
	with pytest.raises(ValidationError):
		UserAdminUpdate(username=username_65)


def test_password_max_length_boundary():
	password_128 = "A1" + "a" * 126
	password_129 = "A1" + "a" * 127
	assert len(password_128) == 128
	assert len(password_129) == 129

	assert UserCreate(**_user_create_payload(password=password_128)).password == password_128
	with pytest.raises(ValidationError):
		UserCreate(**_user_create_payload(password=password_129))

	assert LoginRequest(email="user@example.com", password="p" * 128).password == "p" * 128
	with pytest.raises(ValidationError):
		LoginRequest(email="user@example.com", password="p" * 129)

	assert UserUpdate(current_password="p" * 128).current_password == "p" * 128
	with pytest.raises(ValidationError):
		UserUpdate(current_password="p" * 129)

	assert (
		PasswordChangeRequest(
			current_password="p" * 128,
			new_password=password_128,
		).new_password
		== password_128
	)
	with pytest.raises(ValidationError):
		PasswordChangeRequest(
			current_password="p" * 129,
			new_password="StrongPass1",
		)
	with pytest.raises(ValidationError):
		PasswordChangeRequest(current_password="p", new_password=password_129)

	assert DeleteAccountRequest(current_password="p" * 128).current_password == "p" * 128
	with pytest.raises(ValidationError):
		DeleteAccountRequest(current_password="p" * 129)


def test_token_max_length_boundary():
	token_512 = "t" * 512
	token_513 = "t" * 513

	assert RefreshRequest(refresh_token=token_512).refresh_token == token_512
	with pytest.raises(ValidationError):
		RefreshRequest(refresh_token=token_513)

	assert (
		ResetPasswordRequest(token=token_512, new_password="StrongPass1").token
		== token_512
	)
	with pytest.raises(ValidationError):
		ResetPasswordRequest(token=token_513, new_password="StrongPass1")

	assert VerifyEmailRequest(token=token_512).token == token_512
	with pytest.raises(ValidationError):
		VerifyEmailRequest(token=token_513)


def test_order_description_max_length_boundary():
	description_5000 = "d" * 5000
	description_5001 = "d" * 5001

	assert (
		OrderCreate(**_order_payload(description=description_5000)).description
		== description_5000
	)
	with pytest.raises(ValidationError):
		OrderCreate(**_order_payload(description=description_5001))

	assert OrderUpdate(description=description_5000).description == description_5000
	with pytest.raises(ValidationError):
		OrderUpdate(description=description_5001)


def test_order_photos_url_length_boundary():
	url_2048 = "u" * 2048
	url_2049 = "u" * 2049

	assert OrderCreate(**_order_payload(photos=[url_2048])).photos == [url_2048]
	with pytest.raises(ValidationError):
		OrderCreate(**_order_payload(photos=[url_2049]))

	assert OrderUpdate(photos=[url_2048]).photos == [url_2048]
	with pytest.raises(ValidationError):
		OrderUpdate(photos=[url_2049])


def test_order_filters_tree_type_max_length_boundary():
	tree_type_50 = "t" * 50
	tree_type_51 = "t" * 51

	assert (
		OrderFilters(user_lat=55.0, user_lon=37.0, tree_type=tree_type_50).tree_type
		== tree_type_50
	)
	with pytest.raises(ValidationError):
		OrderFilters(user_lat=55.0, user_lon=37.0, tree_type=tree_type_51)


@pytest.mark.asyncio
async def test_orders_query_rejects_oversized_tree_type_before_db():
	from types import SimpleNamespace

	from core.database import db_helper
	from core.security import get_current_active_user
	from main import app

	async def _noop_session():
		yield None

	async def _current_user():
		return SimpleNamespace(id=1, is_admin=True)

	overrides = {
		db_helper.session_getter: _noop_session,
		get_current_active_user: _current_user,
	}
	previous = {key: app.dependency_overrides.get(key) for key in overrides}
	app.dependency_overrides.update(overrides)
	try:
		async with AsyncClient(
			transport=ASGITransport(app=app), base_url="http://test"
		) as client:
			available = await client.get(
				"/api/v1/orders/available",
				params={
					"user_lat": 55.7558,
					"user_lon": 37.6173,
					"tree_type": "t" * 51,
				},
			)
			admin = await client.get(
				"/api/v1/orders/admin",
				params={"tree_type": "t" * 51},
			)
	finally:
		for key, old in previous.items():
			if old is None:
				app.dependency_overrides.pop(key, None)
			else:
				app.dependency_overrides[key] = old

	assert available.status_code == 422, available.text
	assert admin.status_code == 422, admin.text


@pytest.mark.asyncio
async def test_register_rejects_oversized_username_before_db():
	from core.database import db_helper
	from main import app

	async def _noop_session():
		yield None

	previous = app.dependency_overrides.get(db_helper.session_getter)
	app.dependency_overrides[db_helper.session_getter] = _noop_session
	try:
		async with AsyncClient(
			transport=ASGITransport(app=app), base_url="http://test"
		) as client:
			resp = await client.post(
				"/api/v1/users/register",
				json=_user_create_payload(username="u" * 65),
			)
	finally:
		if previous is None:
			app.dependency_overrides.pop(db_helper.session_getter, None)
		else:
			app.dependency_overrides[db_helper.session_getter] = previous

	assert resp.status_code == 422, resp.text
