"""Web Push: доставка уведомлений о сообщениях чата и заказах.

Проверяем три вещи, которые раньше не были покрыты:
* push о новом сообщении уходит только собеседнику и с корректным payload;
* отсутствие подписок не ломает отправку сообщения;
* ``notify_user`` реально доходит до ``pywebpush`` (регрессия на await-баг),
  а недействительные подписки удаляются.
"""

import asyncio
import base64
import json
import os
from types import SimpleNamespace

import pytest
from pywebpush import WebPushException
from sqlalchemy import select

from api.v1.chat.models import Chat
from api.v1.users import services as user_services
from api.v1.users.models import PushSubscription
from api.v1.users.services import PushSubscriptionService

SUBSCRIBE_API = "/api/v1/users/push/subscribe"
SEND_MESSAGE_API = "/api/v1/chats/{chat_id}/messages"
CLOSE_ORDER_API = "/api/v1/orders/{order_id}/close"

CUSTOMER_ENDPOINT = "https://fcm.googleapis.com/fcm/send/chat-customer"
EXECUTOR_ENDPOINT = "https://fcm.googleapis.com/fcm/send/chat-executor"


def _b64(raw: bytes) -> str:
	return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def subscription_payload(endpoint: str) -> dict:
	return {
		"endpoint": endpoint,
		"p256dh_key": _b64(b"\x04" + os.urandom(64)),
		"auth_key": _b64(os.urandom(16)),
		"user_agent": "pytest",
	}


def enable_push(monkeypatch, calls: list[dict]) -> None:
	"""Подменяет pywebpush и включает VAPID, чтобы вызов дошёл до доставки."""

	def fake_webpush(**kwargs):
		calls.append(kwargs)

	monkeypatch.setattr(user_services, "webpush", fake_webpush)
	monkeypatch.setattr(user_services.settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(user_services.settings, "vapid_public_key", "test-public")
	monkeypatch.setattr(user_services.settings, "vapid_subject", "mailto:test@example.com")


async def make_chat(db, order, customer, executor) -> Chat:
	chat = Chat(
		order_id=order.id,
		customer_id=customer.id,
		executor_id=executor.id,
		is_active=True,
	)
	db.add(chat)
	await db.flush()
	await db.refresh(chat)
	return chat


async def subscribe(client, endpoint: str, headers) -> None:
	resp = await client.post(
		SUBSCRIBE_API,
		json=subscription_payload(endpoint),
		headers=headers,
	)
	assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_chat_message_pushes_only_to_recipient(
	client, db, customer, executor, order, cust_headers, exec_headers, monkeypatch
):
	"""Сообщение заказчика шлёт ровно один push исполнителю, не отправителю."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await subscribe(client, CUSTOMER_ENDPOINT, cust_headers)
	await subscribe(client, EXECUTOR_ENDPOINT, exec_headers)

	chat = await make_chat(db, order, customer, executor)
	resp = await client.post(
		SEND_MESSAGE_API.format(chat_id=chat.id),
		json={"text": "Здравствуйте, когда сможете приехать?"},
		headers=cust_headers,
	)
	assert resp.status_code == 200, resp.text
	message_id = resp.json()["id"]

	assert len(calls) == 1
	call = calls[0]
	assert call["subscription_info"]["endpoint"] == EXECUTOR_ENDPOINT

	payload = json.loads(call["data"])
	assert payload["type"] == "message.created"
	assert payload["title"] == f"Новое сообщение от {customer.username}"
	assert payload["body"] == "Здравствуйте, когда сможете приехать?"
	assert payload["tag"] == f"chat-{chat.id}"
	assert payload["data"] == {"url": f"/chats/{chat.id}"}
	assert payload["chat_id"] == chat.id
	assert payload["message_id"] == message_id


@pytest.mark.asyncio
async def test_chat_message_without_subscriptions_does_not_error(
	client, db, customer, executor, order, cust_headers, monkeypatch
):
	"""Если подписок нет — сообщение сохраняется, ошибок и push нет."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)

	chat = await make_chat(db, order, customer, executor)
	resp = await client.post(
		SEND_MESSAGE_API.format(chat_id=chat.id),
		json={"text": "Без подписки"},
		headers=cust_headers,
	)
	assert resp.status_code == 200, resp.text
	assert calls == []


@pytest.mark.asyncio
async def test_notify_user_uses_to_thread_and_webpush(db, customer, monkeypatch):
	"""notify_user не «await-ит bool»: вызов pywebpush идёт через to_thread."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)

	to_thread_calls: list = []

	async def fake_to_thread(func, /, *args, **kwargs):
		to_thread_calls.append(func)
		return func(*args, **kwargs)

	# Изолируем модуль сервиса, чтобы не трогать глобальный asyncio.
	monkeypatch.setattr(
		user_services,
		"asyncio",
		SimpleNamespace(
			to_thread=fake_to_thread,
			gather=asyncio.gather,
			Semaphore=asyncio.Semaphore,
		),
	)

	subscription = PushSubscription(
		user_id=customer.id,
		endpoint=CUSTOMER_ENDPOINT,
		p256dh_key=_b64(b"\x04" + os.urandom(64)),
		auth_key=_b64(os.urandom(16)),
	)
	db.add(subscription)
	await db.flush()

	await PushSubscriptionService.notify_user(
		db,
		customer.id,
		{"type": "order.closed", "order_id": 1},
	)

	assert to_thread_calls == [user_services.webpush]
	assert len(calls) == 1
	assert calls[0]["subscription_info"]["endpoint"] == CUSTOMER_ENDPOINT
	assert json.loads(calls[0]["data"])["type"] == "order.closed"


@pytest.mark.asyncio
async def test_close_order_delivers_push(client, db, customer, order, cust_headers, monkeypatch):
	"""Закрытие заказа действительно доставляет push, а не молча теряет его."""
	calls: list[dict] = []
	enable_push(monkeypatch, calls)
	await subscribe(client, CUSTOMER_ENDPOINT, cust_headers)

	resp = await client.post(
		CLOSE_ORDER_API.format(order_id=order.id),
		json={},
		headers=cust_headers,
	)
	assert resp.status_code == 200, resp.text

	assert len(calls) == 1
	call = calls[0]
	assert call["subscription_info"]["endpoint"] == CUSTOMER_ENDPOINT
	payload = json.loads(call["data"])
	assert payload["type"] == "order.closed"
	assert payload["data"] == {"url": f"/orders/{order.id}"}
	assert payload["tag"] == f"order-{order.id}"
	assert payload["title"]
	assert payload["body"]


@pytest.mark.asyncio
async def test_notify_user_removes_gone_subscription(db, customer, monkeypatch):
	"""HTTP 410 от push-сервиса удаляет протухшую подписку."""
	def fake_webpush(**kwargs):
		raise WebPushException("Gone", response=SimpleNamespace(status_code=410))

	monkeypatch.setattr(user_services, "webpush", fake_webpush)
	monkeypatch.setattr(user_services.settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(user_services.settings, "vapid_public_key", "test-public")

	subscription = PushSubscription(
		user_id=customer.id,
		endpoint=CUSTOMER_ENDPOINT,
		p256dh_key=_b64(b"\x04" + os.urandom(64)),
		auth_key=_b64(os.urandom(16)),
	)
	db.add(subscription)
	await db.flush()

	await PushSubscriptionService.notify_user(db, customer.id, {"type": "test"})
	await db.flush()

	remaining = (
		await db.execute(select(PushSubscription).where(PushSubscription.user_id == customer.id))
	).scalars().all()
	assert remaining == []


@pytest.mark.parametrize("status_code", [400, 404, 410, 413])
@pytest.mark.asyncio
async def test_notify_user_removes_invalid_subscription(
	db, customer, monkeypatch, status_code
):
	"""HTTP 400/404/410/413 — постоянная ошибка: подписка удаляется."""
	def fake_webpush(**kwargs):
		raise WebPushException(
			f"HTTP {status_code}",
			response=SimpleNamespace(status_code=status_code),
		)

	monkeypatch.setattr(user_services, "webpush", fake_webpush)
	monkeypatch.setattr(user_services.settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(user_services.settings, "vapid_public_key", "test-public")

	subscription = PushSubscription(
		user_id=customer.id,
		endpoint=CUSTOMER_ENDPOINT,
		p256dh_key=_b64(b"\x04" + os.urandom(64)),
		auth_key=_b64(os.urandom(16)),
	)
	db.add(subscription)
	await db.flush()

	await PushSubscriptionService.notify_user(db, customer.id, {"type": "test"})
	await db.flush()

	remaining = (
		await db.execute(select(PushSubscription).where(PushSubscription.user_id == customer.id))
	).scalars().all()
	assert remaining == []


@pytest.mark.parametrize("status_code", [401, 403, 429, 500, 503])
@pytest.mark.asyncio
async def test_notify_user_keeps_temporarily_failed_subscription(
	db, customer, monkeypatch, status_code
):
	"""Временные ошибки (401/403/429/5xx) не удаляют подписку."""
	def fake_webpush(**kwargs):
		raise WebPushException(
			f"HTTP {status_code}",
			response=SimpleNamespace(status_code=status_code),
		)

	monkeypatch.setattr(user_services, "webpush", fake_webpush)
	monkeypatch.setattr(user_services.settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(user_services.settings, "vapid_public_key", "test-public")

	subscription = PushSubscription(
		user_id=customer.id,
		endpoint=CUSTOMER_ENDPOINT,
		p256dh_key=_b64(b"\x04" + os.urandom(64)),
		auth_key=_b64(os.urandom(16)),
	)
	db.add(subscription)
	await db.flush()

	await PushSubscriptionService.notify_user(db, customer.id, {"type": "test"})
	await db.flush()

	remaining = (
		await db.execute(select(PushSubscription).where(PushSubscription.user_id == customer.id))
	).scalars().all()
	assert [row.endpoint for row in remaining] == [CUSTOMER_ENDPOINT]


@pytest.mark.asyncio
async def test_failing_device_does_not_block_other_devices(db, customer, monkeypatch):
	"""Сбой одной подписки не мешает доставке на остальные устройства пользователя."""
	good_endpoint = "https://fcm.googleapis.com/fcm/send/good-device"
	bad_endpoint = "https://fcm.googleapis.com/fcm/send/bad-device"
	delivered: list[str] = []

	def fake_webpush(**kwargs):
		endpoint = kwargs["subscription_info"]["endpoint"]
		if endpoint == bad_endpoint:
			raise WebPushException("boom", response=SimpleNamespace(status_code=500))
		delivered.append(endpoint)

	monkeypatch.setattr(user_services, "webpush", fake_webpush)
	monkeypatch.setattr(user_services.settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(user_services.settings, "vapid_public_key", "test-public")

	for endpoint in (bad_endpoint, good_endpoint):
		db.add(
			PushSubscription(
				user_id=customer.id,
				endpoint=endpoint,
				p256dh_key=_b64(b"\x04" + os.urandom(64)),
				auth_key=_b64(os.urandom(16)),
			)
		)
	await db.flush()

	await PushSubscriptionService.notify_user(db, customer.id, {"type": "test"})
	await db.flush()

	assert delivered == [good_endpoint]
	remaining = (
		await db.execute(select(PushSubscription).where(PushSubscription.user_id == customer.id))
	).scalars().all()
	# Временно упавшее устройство сохраняется, доставленное — тоже.
	assert {row.endpoint for row in remaining} == {bad_endpoint, good_endpoint}


@pytest.mark.asyncio
async def test_notify_users_delivers_concurrently_across_users(db, customer, executor, monkeypatch):
	"""Push разным пользователям уходит параллельно, а не по очереди."""
	import threading

	barrier = threading.Barrier(2, timeout=5)
	errors: list[BaseException] = []

	def fake_webpush(**kwargs):
		try:
			barrier.wait()
		except BaseException as exc:  # noqa: BLE001
			errors.append(exc)

	monkeypatch.setattr(user_services, "webpush", fake_webpush)
	monkeypatch.setattr(user_services.settings, "vapid_private_key", "test-private")
	monkeypatch.setattr(user_services.settings, "vapid_public_key", "test-public")

	for user_id, endpoint in (
		(customer.id, CUSTOMER_ENDPOINT),
		(executor.id, EXECUTOR_ENDPOINT),
	):
		db.add(
			PushSubscription(
				user_id=user_id,
				endpoint=endpoint,
				p256dh_key=_b64(b"\x04" + os.urandom(64)),
				auth_key=_b64(os.urandom(16)),
			)
		)
	await db.flush()

	notified = await PushSubscriptionService.notify_users(
		db, [customer.id, executor.id], {"type": "test"}
	)

	assert notified == 2
	assert errors == []
