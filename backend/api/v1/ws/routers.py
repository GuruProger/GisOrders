import asyncio
import json
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import settings
from core.database import db_helper
from core.errors import (
	AppError,
	AuthenticationError,
	ForbiddenError,
	NotFoundError,
)
from core.rate_limit import SlidingWindowLimiter

from ..chat.models import Chat
from ..chat.services import MessageService
from ..users.models import User
from .event_bus import event_bus
from .manager import manager
from .services import authenticate_websocket, get_chat_for_participant

logger = logging.getLogger(__name__)

router = APIRouter(tags=["realtime"])

# Коды закрытия в приватном диапазоне 4000-4999
CLOSE_AUTH_REQUIRED = 4401
CLOSE_FORBIDDEN = 4403
CLOSE_NOT_FOUND = 4404
CLOSE_IDLE_TIMEOUT = 4408
CLOSE_MESSAGE_TOO_LARGE = 4409
CLOSE_RATE_LIMITED = 4429


def _close_code(exc: AppError) -> int:
	if isinstance(exc, AuthenticationError):
		return CLOSE_AUTH_REQUIRED
	if isinstance(exc, ForbiddenError):
		return CLOSE_FORBIDDEN
	if isinstance(exc, NotFoundError):
		return CLOSE_NOT_FOUND
	return CLOSE_AUTH_REQUIRED


async def _receive_frame(websocket: WebSocket, *, timeout: float) -> bytes:
	"""
	Ждёт входящий кадр и возвращает его байты для проверки размера до JSON.

	Бинарный кадр возвращается как есть, текстовый кодируется в UTF-8.
	Разрыв соединения поднимается как WebSocketDisconnect.
	"""
	message = await asyncio.wait_for(websocket.receive(), timeout=timeout)
	message_type = message.get("type")
	if message_type == "websocket.disconnect":
		raise WebSocketDisconnect(message.get("code", 1000))
	if message_type != "websocket.receive":
		raise WebSocketDisconnect()

	text = message.get("text")
	if text is not None:
		return text.encode("utf-8")
	data = message.get("bytes")
	if data is not None:
		return data
	raise WebSocketDisconnect()


async def _receive_auth_token(websocket: WebSocket) -> str | None:
	"""
	Ждёт первый кадр {"type": "auth", "token": "..."}.
	
	Браузерный WebSocket API не умеет ставить Authorization-заголовок,
	поэтому токен приходит первым сообщением, а не в handshake.
	"""
	try:
		raw = await _receive_frame(
			websocket,
			timeout=settings.ws_auth_timeout_seconds,
		)
	except asyncio.TimeoutError:
		await websocket.close(code=CLOSE_AUTH_REQUIRED, reason="auth_timeout")
		return None
	except WebSocketDisconnect:
		return None

	if len(raw) > settings.ws_max_message_bytes:
		await websocket.close(
			code=CLOSE_MESSAGE_TOO_LARGE,
			reason="message_too_large",
		)
		return None

	try:
		frame = json.loads(raw.decode("utf-8"))
	except ValueError:
		await websocket.close(code=CLOSE_AUTH_REQUIRED, reason="auth_required")
		return None
	
	if not isinstance(frame, dict) or frame.get("type") != "auth":
		await websocket.close(code=CLOSE_AUTH_REQUIRED, reason="auth_required")
		return None
	
	token = frame.get("token")
	if not isinstance(token, str) or not token:
		await websocket.close(code=CLOSE_AUTH_REQUIRED, reason="auth_required")
		return None
	
	return token


async def _handle_event(
		event: dict,
		*,
		websocket: WebSocket,
		chat: Chat,
		user: User,
		session: AsyncSession,
) -> None:
	event_type = event.get("type")
	
	if event_type == "ping":
		await websocket.send_json({"type": "pong"})
		return
	
	if event_type == "typing":
		await event_bus.publish(
			{
				"type": "typing",
				"chat_id": chat.id,
				"user_id": user.id,
				"is_typing": bool(event.get("is_typing", True)),
			},
			chat_id=chat.id,
			exclude=websocket,
		)
		return
	
	if event_type == "read":
		count = await MessageService.mark_messages_as_read(session, chat.id, user.id)
		await session.commit()
		await event_bus.publish(
			{
				"type": "message.read",
				"chat_id": chat.id,
				"user_id": user.id,
				"count": count,
			},
			chat_id=chat.id,
			exclude=websocket,
		)
		return
	
	await websocket.send_json({
		"type": "error",
		"error_code": "unknown_event",
		"event_type": event_type,
	})


@router.websocket("/ws/chats/{chat_id}")
async def chat_events(
		websocket: WebSocket,
		chat_id: int,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
):
	"""
	Realtime-события чата.
	
	Клиент подключается, отправляет {"type": "auth", "token": "<access>"} и
	получает события message.created, message.read и typing. Отправка сообщений
	остаётся через REST.
	"""
	await websocket.accept()
	
	token = await _receive_auth_token(websocket)
	if token is None:
		return
	
	try:
		user = await authenticate_websocket(session, token)
		chat = await get_chat_for_participant(session, chat_id, user.id)
	except AppError as exc:
		await websocket.close(code=_close_code(exc), reason=exc.code)
		return
	
	await manager.connect(chat_id, websocket, user_id=user.id, order_id=chat.order_id)
	
	rate_limiter = SlidingWindowLimiter(
		settings.ws_event_rate_limit,
		settings.ws_event_rate_window_seconds,
	)

	try:
		await websocket.send_json({
			"type": "auth.ok",
			"chat_id": chat_id,
			"user_id": user.id,
		})
		
		while True:
			try:
				raw = await _receive_frame(
					websocket,
					timeout=settings.ws_idle_timeout_seconds,
				)
			except asyncio.TimeoutError:
				await websocket.close(
					code=CLOSE_IDLE_TIMEOUT,
					reason="idle_timeout",
				)
				break
			except WebSocketDisconnect:
				break

			if len(raw) > settings.ws_max_message_bytes:
				await websocket.close(
					code=CLOSE_MESSAGE_TOO_LARGE,
					reason="message_too_large",
				)
				break

			allowed, retry_after = rate_limiter.allow("ws")
			if not allowed:
				try:
					await websocket.send_json({
						"type": "error",
						"error_code": "rate_limited",
						"retry_after": retry_after,
					})
				except (WebSocketDisconnect, RuntimeError):
					break
				await websocket.close(
					code=CLOSE_RATE_LIMITED,
					reason="rate_limited",
				)
				break

			try:
				event = json.loads(raw.decode("utf-8"))
			except ValueError:
				await websocket.send_json({
					"type": "error",
					"error_code": "invalid_json",
				})
				continue
			
			if not isinstance(event, dict):
				await websocket.send_json({
					"type": "error",
					"error_code": "invalid_event",
				})
				continue
			
			await _handle_event(
				event,
				websocket=websocket,
				chat=chat,
				user=user,
				session=session,
			)
	except WebSocketDisconnect:
		pass
	finally:
		await manager.disconnect(chat_id, websocket)
