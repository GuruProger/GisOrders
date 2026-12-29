import json
import logging
import time
import uuid
from typing import Any

from starlette.datastructures import Headers
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from core.errors import PayloadTooLargeError

logger = logging.getLogger("app.request")


TOO_LARGE_DETAIL = "Размер тела запроса превышает допустимый предел"


class _BodyTooLarge(PayloadTooLargeError):
	"""Внутренний сигнал: потоковое чтение тела превысило лимит."""

	def __init__(self) -> None:
		super().__init__(TOO_LARGE_DETAIL, code="payload_too_large")


class BodySizeLimitMiddleware:
	"""
	Ограничивает размер тела HTTP-запроса на чистом ASGI без буферизации.

	Если Content-Length уже превышает лимит, отвечаем 413 сразу, не вызывая
	приложение и не читая тело. Иначе оборачиваем receive и считаем байты по
	каждому http.request: middleware сам тело не читает и не накапливает, а при
	превышении лимита во время чтения приложением прерывает поток и отдаёт 413
	(если ответ ещё не начат).
	"""

	def __init__(self, app: Any, max_body_bytes: int) -> None:
		if max_body_bytes <= 0:
			raise ValueError("max_body_bytes должен быть больше 0")
		self.app = app
		self.max_body_bytes = max_body_bytes

	async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
		if scope["type"] != "http":
			await self.app(scope, receive, send)
			return

		content_length = Headers(scope=scope).get("content-length")
		if content_length is not None:
			try:
				declared_length = int(content_length)
			except ValueError:
				declared_length = None
			if declared_length is not None and declared_length > self.max_body_bytes:
				await self._send_too_large(send)
				return

		body_size = 0
		too_large = False
		response_started = False
		response_complete = False
		response_replaced = False
		discard_response = False

		async def wrapped_receive() -> dict:
			nonlocal body_size, too_large
			message = await receive()
			if message["type"] == "http.request":
				body_size += len(message.get("body", b""))
				if body_size > self.max_body_bytes:
					too_large = True
					raise _BodyTooLarge()
			return message

		async def wrapped_send(message: dict) -> None:
			nonlocal response_started, response_complete
			nonlocal response_replaced, discard_response
			if response_replaced or discard_response:
				return
			if message["type"] == "http.response.start":
				if response_started:
					# Приложение пытается начать второй ответ — не дублируем
					# и корректно завершаем уже начатый.
					discard_response = True
					if not response_complete:
						response_complete = True
						await send(
							{
								"type": "http.response.body",
								"body": b"",
								"more_body": False,
							}
						)
					return
				response_started = True
				if too_large:
					response_replaced = True
					await self._send_too_large(send)
					return
				await send(message)
				return
			if message["type"] == "http.response.body" and not message.get(
				"more_body", False
			):
				response_complete = True
			await send(message)

		try:
			await self.app(scope, wrapped_receive, wrapped_send)
		except _BodyTooLarge:
			if not response_started:
				response_started = True
				response_replaced = True
				await self._send_too_large(send)
			elif not response_complete:
				await send(
					{"type": "http.response.body", "body": b"", "more_body": False}
				)

	@staticmethod
	async def _send_too_large(send: Any) -> None:
		error = _BodyTooLarge()
		body = json.dumps(
			{"detail": error.detail, "error_code": error.code},
			ensure_ascii=False,
			separators=(",", ":"),
		).encode("utf-8")
		await send(
			{
				"type": "http.response.start",
				"status": error.status_code,
				"headers": [
					(b"content-type", b"application/json"),
					(b"content-length", str(len(body)).encode("ascii")),
				],
			}
		)
		await send({"type": "http.response.body", "body": body})


class RequestIDMiddleware(BaseHTTPMiddleware):
	"""
	Добавляет X-Request-ID к каждому запросу и пишет структурированную строку
	о завершении запроса. ID из заголовка клиента сохраняется — так один
	и тот же идентификатор виден и в клиенте, и в логах сервера.
	"""
	
	async def dispatch(self, request: Request, call_next) -> Response:
		# Ограничиваем длину, чтобы клиент не мог раздуть заголовок и логи
		client_request_id = request.headers.get("X-Request-ID")
		request_id = (client_request_id or uuid.uuid4().hex)[:128]
		request.state.request_id = request_id
		started_at = time.perf_counter()
		
		response = await call_next(request)
		
		duration_ms = round((time.perf_counter() - started_at) * 1000, 2)
		response.headers["X-Request-ID"] = request_id
		
		logger.info(
			"request.completed",
			extra={
				"request_id": request_id,
				"method": request.method,
				"path": request.url.path,
				"status": response.status_code,
				"duration_ms": duration_ms,
			},
		)
		
		return response
