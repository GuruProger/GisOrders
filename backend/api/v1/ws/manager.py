import asyncio
import logging
from collections import defaultdict

from fastapi import WebSocket

logger = logging.getLogger(__name__)


class ConnectionManager:
	"""
	Активные WebSocket-подключения по чатам, пользователям и заказам.
	
	Живёт в памяти процесса: при нескольких воркерах uvicorn события дойдут
	только до клиентов, подключённых к тому же процессу. Для горизонтального
	масштабирования нужен общий брокер (Redis pub/sub).
	"""

	def __init__(self) -> None:
		self._connections: dict[int, set[WebSocket]] = defaultdict(set)  # по chat_id
		self._user_connections: dict[int, set[WebSocket]] = defaultdict(set)  # по user_id
		self._order_connections: dict[int, set[WebSocket]] = defaultdict(set)  # по order_id
		self._ws_indexes: dict[WebSocket, set[tuple[str, int]]] = {}  # websocket -> {(type, key)}
		self._lock = asyncio.Lock()

	async def connect(
			self,
			chat_id: int,
			websocket: WebSocket,
			*,
			user_id: int | None = None,
			order_id: int | None = None,
	) -> None:
		async with self._lock:
			self._connections[chat_id].add(websocket)
			self._ws_indexes.setdefault(websocket, set()).add(("chat", chat_id))
			if user_id is not None:
				self._user_connections[user_id].add(websocket)
				self._ws_indexes.setdefault(websocket, set()).add(("user", user_id))
			if order_id is not None:
				self._order_connections[order_id].add(websocket)
				self._ws_indexes.setdefault(websocket, set()).add(("order", order_id))

	async def disconnect(self, chat_id: int, websocket: WebSocket) -> None:
		async with self._lock:
			indexes = self._ws_indexes.pop(websocket, set())
			for index_type, key in indexes:
				if index_type == "chat":
					connections = self._connections.get(key)
					if connections:
						connections.discard(websocket)
						if not connections:
							self._connections.pop(key, None)
				elif index_type == "user":
					connections = self._user_connections.get(key)
					if connections:
						connections.discard(websocket)
						if not connections:
							self._user_connections.pop(key, None)
				elif index_type == "order":
					connections = self._order_connections.get(key)
					if connections:
						connections.discard(websocket)
						if not connections:
							self._order_connections.pop(key, None)
	
	async def broadcast(
			self,
			chat_id: int,
			event: dict,
			exclude: WebSocket | None = None,
			exclude_origin: int | None = None,
	) -> None:
		async with self._lock:
			targets = [
				ws
				for ws in self._connections.get(chat_id, ())
				if ws is not exclude
				and (exclude_origin is None or id(ws) != exclude_origin)
			]
		
		dead: list[WebSocket] = []
		for websocket in targets:
			try:
				await websocket.send_json(event)
			except Exception:
				# Клиент мог отвалиться между проверкой и отправкой
				dead.append(websocket)
		
		for websocket in dead:
			await self.disconnect(chat_id, websocket)

	async def broadcast_by_user(
			self,
			user_id: int,
			event: dict,
			exclude: WebSocket | None = None,
			exclude_origin: int | None = None,
	) -> None:
		"""Рассылка всем подключениям пользователя с дедупликацией."""
		async with self._lock:
			targets = {
				ws
				for ws in self._user_connections.get(user_id, ())
				if ws is not exclude
				and (exclude_origin is None or id(ws) != exclude_origin)
			}

		dead: list[WebSocket] = []
		for websocket in targets:
			try:
				await websocket.send_json(event)
			except Exception:
				dead.append(websocket)

		for websocket in dead:
			await self.disconnect(chat_id=0, websocket=websocket)

	async def broadcast_by_order(
			self,
			order_id: int,
			event: dict,
			exclude: WebSocket | None = None,
			exclude_origin: int | None = None,
	) -> None:
		"""Рассылка всем подключениям заказа с дедупликацией."""
		async with self._lock:
			targets = {
				ws
				for ws in self._order_connections.get(order_id, ())
				if ws is not exclude
				and (exclude_origin is None or id(ws) != exclude_origin)
			}

		dead: list[WebSocket] = []
		for websocket in targets:
			try:
				await websocket.send_json(event)
			except Exception:
				dead.append(websocket)

		for websocket in dead:
			await self.disconnect(chat_id=0, websocket=websocket)

	def reset(self) -> None:
		"""Сбрасывает состояние (используется в тестах)."""
		self._connections.clear()
		self._user_connections.clear()
		self._order_connections.clear()
		self._ws_indexes.clear()


manager = ConnectionManager()
