import logging
from datetime import timedelta
from typing import Optional, Sequence

from geoalchemy2 import Geography
from geoalchemy2.elements import WKTElement
from geoalchemy2.functions import ST_DWithin, ST_Point, ST_SetSRID
from sqlalchemy import and_, exists, func, or_, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from api.v1.users.models import AutoSearchSubscription, PushSubscription, User
from api.v1.users.services import PushSubscriptionService
from api.v1.ws.event_bus import event_bus
from core.config import settings
from core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError, ProposalLimitError
from core.time import utcnow

from .models import Order, OrderProposal, OrderStatus, ProposalStatus
from .normalization import normalize_tree_type
from .schemas import (
	OrderCreate,
	OrderFilters,
	OrderProposalCreate,
)

logger = logging.getLogger(__name__)


def _escape_like(value: str) -> str:
	"""Экранирует спецсимволы LIKE, чтобы % и _ искались буквально."""
	return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _push_payload(
	*,
	push_type: str,
	title: str,
	body: str,
	tag: str,
	url: str,
	**extra,
) -> dict:
	"""Собирает payload в формате, который ожидает ``public/push-sw.js``.

	Сервис-воркер читает ``title``/``body``/``tag`` и ``data.url``; поля
	``type`` и идентификаторы сохраняются для клиентов, которые их разбирают.
	"""
	return {
		"type": push_type,
		"title": title,
		"body": body,
		"tag": tag,
		"data": {"url": url},
		**extra,
	}


class OrderService:
	@staticmethod
	async def create_order(session: AsyncSession, order_data: OrderCreate, customer_id: int) -> Order:
		# Создаем гео-объект из координат
		location = WKTElement(f'POINT({order_data.lon} {order_data.lat})', srid=4326)
		
		order = Order(
			title=order_data.title,
			description=order_data.description,
			min_price=order_data.min_price,
			max_price=order_data.max_price,
			deadline=order_data.deadline,
			location=location,
			address=order_data.address,
			tree_type=order_data.tree_type,
			tree_height=order_data.tree_height,
			tree_diameter=order_data.tree_diameter,
			photos=order_data.photos,
			customer_id=customer_id,
			status=OrderStatus.OPEN
		)
		session.add(order)
		
		try:
			await session.flush()
			await session.refresh(order)
			return order
		except IntegrityError as e:
			logger.error("IntegrityError in create_order", exc_info=e)
			raise ConflictError(
				"Не удалось создать заказ",
				code="order_creation_failed",
				resource="order",
			)

	@staticmethod
	async def notify_nearby_users(session: AsyncSession, order: Order) -> int:
		"""Push-уведомления исполнителям с включённым авто-поиском рядом с заказом.

		Вызывается после успешного коммита нового заказа: если создание
		откатилось, уведомлений не будет. Ошибки поиска и доставки логируются
		и не пробрасываются, чтобы не ломать создание заказа.

		Возвращает число пользователей, которым отправляли push (только
		подписчики авто-поиска, у которых есть хотя бы одна push-подписка).
		"""
		order_id = order.id
		try:
			if order.status != OrderStatus.OPEN:
				return 0
			if order.deadline < utcnow():
				return 0

			payload = _push_payload(
				push_type="order.nearby",
				title="Новый заказ рядом",
				body=f"{order.title} · {order.address}",
				tag=f"order-{order_id}",
				url=f"/orders/{order_id}",
				order_id=order_id,
			)
			stmt = (
				select(AutoSearchSubscription.user_id)
				.join(User, User.id == AutoSearchSubscription.user_id)
				.join(Order, Order.id == order.id)
				.where(
					AutoSearchSubscription.enabled.is_(True),
					User.is_active.is_(True),
					AutoSearchSubscription.user_id != order.customer_id,
					Order.status == OrderStatus.OPEN,
					Order.deadline >= utcnow(),
					exists(
						select(PushSubscription.id).where(
							PushSubscription.user_id == AutoSearchSubscription.user_id
						)
					),
					ST_DWithin(
						Order.location.cast(Geography),
						ST_SetSRID(
							ST_Point(
								AutoSearchSubscription.lon,
								AutoSearchSubscription.lat,
							),
							4326,
						).cast(Geography),
						AutoSearchSubscription.radius_km * 1000,
					),
				)
				# Ограничивает амплификацию push на один заказ: детерминированный
				# порядок по user_id и жёсткий предел числа получателей.
				.order_by(AutoSearchSubscription.user_id)
				.limit(settings.push_nearby_max_recipients)
			)
			user_ids = list((await session.execute(stmt)).scalars().all())
		except Exception:
			logger.warning(
				"Не удалось найти подписчиков авто-поиска для заказа",
				exc_info=True,
			)
			# Заказ уже закоммичен, поэтому откат не затронет его. Без rollback
			# сессия осталась бы в состоянии aborted до конца запроса.
			await session.rollback()
			await OrderService._refresh_order_after_rollback(session, order)
			return 0

		try:
			# notify_users рассылает параллельно (asyncio.gather + семафор),
			# изолирует сбои отдельных устройств/пользователей и на время
			# рассылки отдаёт соединение пулу (заказ уже закоммичен).
			notified = await PushSubscriptionService.notify_users(
				session, user_ids, payload, release_session=True
			)
		except Exception:
			logger.warning(
				"Push о новом заказе %s не доставлен подписчикам авто-поиска",
				order_id,
				exc_info=True,
			)
			# Сессия могла остаться в состоянии aborted: финальный commit в
			# session_getter вернул бы 500 на уже созданный заказ.
			await session.rollback()
			await OrderService._refresh_order_after_rollback(session, order)
			return 0

		# rollback внутри notify_users истекает атрибуты order — перечитываем,
		# чтобы ответ сериализовался без MissingGreenlet. Без rollback refresh
		# безвреден и просто перечитывает строку.
		await OrderService._refresh_order_after_rollback(session, order)
		return notified

	@staticmethod
	async def _refresh_order_after_rollback(session: AsyncSession, order: Order) -> None:
		"""Перечитывает заказ после rollback: rollback истекает его атрибуты.

		Роутер возвращает этот же объект в ответе, а сериализация истёкших
		атрибутов в синхронном контексте упала бы с MissingGreenlet.
		"""
		try:
			await session.refresh(order)
		except Exception:
			logger.warning(
				"Не удалось перечитать заказ после rollback",
				exc_info=True,
			)

	@staticmethod
	async def get_orders_by_customer(
			session: AsyncSession,
			customer_id: int,
			status: Optional[OrderStatus] = None
	) -> Sequence[Order]:
		stmt = select(Order).where(Order.customer_id == customer_id)
		if status:
			stmt = stmt.where(Order.status == status)
		stmt = stmt.order_by(Order.created_at.desc())
		result = await session.execute(stmt)
		orders = list(result.scalars().all())
		await OrderService._attach_proposals_count(session, orders)
		return orders

	@staticmethod
	async def get_all_orders(
			session: AsyncSession,
			page: int = 1,
			per_page: int = 20,
			status: Optional[OrderStatus] = None,
			customer_id: Optional[int] = None,
			tree_type: Optional[str] = None,
			search: Optional[str] = None,
			sort_by: str = "created_at",
			sort_order: str = "desc",
	) -> tuple[int, list[Order]]:
		"""Возвращает (total, orders) для админского списка с фильтрами и пагинацией."""
		conditions = []

		if status is not None:
			conditions.append(Order.status == status)

		if customer_id is not None:
			conditions.append(Order.customer_id == customer_id)

		# Фильтрация по типу дерева (регистронезависимая, с нормализацией «ё»)
		if tree_type:
			conditions.append(
				func.replace(func.lower(func.trim(Order.tree_type)), "ё", "е")
				== normalize_tree_type(tree_type)
			)

		# Поиск по названию и описанию (спецсимволы LIKE ищутся буквально)
		if search and search.strip():
			pattern = f"%{_escape_like(search.strip())}%"
			conditions.append(
				or_(
					Order.title.ilike(pattern, escape="\\"),
					Order.description.ilike(pattern, escape="\\"),
				)
			)

		count_stmt = select(func.count(Order.id)).where(*conditions)
		total = int((await session.execute(count_stmt)).scalar_one())

		sort_columns = {
			"created_at": Order.created_at,
			"deadline": Order.deadline,
			"min_price": Order.min_price,
		}
		order_by = sort_columns.get(sort_by, Order.created_at)

		stmt = select(Order).where(*conditions)
		if sort_order == "asc":
			stmt = stmt.order_by(order_by.asc(), Order.id.asc())
		else:
			stmt = stmt.order_by(order_by.desc(), Order.id.desc())

		stmt = stmt.offset((page - 1) * per_page).limit(per_page)
		result = await session.execute(stmt)
		orders = list(result.scalars().all())
		await OrderService._attach_proposals_count(session, orders)
		return total, orders
	
	@staticmethod
	def _available_conditions(executor_id: int, filters: OrderFilters) -> list:
		"""Возвращает список условий WHERE для доступных заказов (без order_by и пагинации)."""
		conditions = []

		# Базовый запрос - только OPEN заказы
		conditions.append(Order.status == OrderStatus.OPEN)

		# Исключаем заказы, у которых дедлайн уже прошел
		conditions.append(Order.deadline >= utcnow())

		# Исключить собственные заказы
		conditions.append(Order.customer_id != executor_id)

		# Исключить заказы, к которым уже есть предложение от этого исполнителя
		subquery = select(OrderProposal.order_id).where(
			OrderProposal.executor_id == executor_id
		)
		conditions.append(Order.id.not_in(subquery))

		# Гео-фильтрация: координаты обязательны, поэтому фильтр применяется всегда
		user_point = ST_SetSRID(ST_Point(filters.user_lon, filters.user_lat), 4326)
		# Конвертируем geometry в geography для работы в метрах
		# И используем радиус в метрах (km * 1000)
		conditions.append(
			ST_DWithin(
				Order.location.cast(Geography),
				user_point.cast(Geography),
				filters.radius_km * 1000,
			)
		)

		# Фильтрация по цене: сравниваем нижнюю границу бюджета заказа с min_price,
		# а верхнюю - с max_price. NULL означает отсутствие ограничения.
		if filters.min_price is not None:
			conditions.append(
				or_(
					Order.min_price >= filters.min_price,
					Order.min_price.is_(None)
				)
			)
		if filters.max_price is not None:
			conditions.append(
				or_(
					Order.max_price <= filters.max_price,
					Order.max_price.is_(None)
				)
			)

		# Фильтрация по типу дерева
		if filters.tree_type:
			conditions.append(
				func.replace(func.lower(func.trim(Order.tree_type)), "ё", "е")
				== normalize_tree_type(filters.tree_type)
			)

		# Поиск по названию и описанию (регистронезависимый, спецсимволы LIKE буквальны)
		if filters.search and filters.search.strip():
			pattern = f"%{_escape_like(filters.search.strip())}%"
			conditions.append(
				or_(
					Order.title.ilike(pattern, escape="\\"),
					Order.description.ilike(pattern, escape="\\"),
				)
			)

		# Фильтрация по высоте дерева
		if filters.max_height:
			conditions.append(Order.tree_height <= filters.max_height)

		return conditions

	@staticmethod
	async def get_available_orders(
			session: AsyncSession,
			executor_id: int,
			filters: OrderFilters
	) -> Sequence[Order]:
		stmt = select(Order).where(*OrderService._available_conditions(executor_id, filters))

		# Сортировка
		if filters.sort_by == "deadline":
			order_by = Order.deadline
		elif filters.sort_by == "min_price":
			order_by = Order.min_price
		else:
			order_by = Order.created_at

		if filters.sort_order == "asc":
			stmt = stmt.order_by(order_by.asc())
		else:
			stmt = stmt.order_by(order_by.desc())

		# Пагинация
		stmt = stmt.offset((filters.page - 1) * filters.per_page)
		stmt = stmt.limit(filters.per_page)

		result = await session.execute(stmt)
		orders = list(result.scalars().all())
		await OrderService._attach_proposals_count(session, orders)
		return orders

	@staticmethod
	async def count_available_orders(session: AsyncSession, executor_id: int, filters: OrderFilters) -> int:
		"""Считает общее число доступных заказов по тем же условиям, что и список."""
		stmt = select(func.count(Order.id)).where(*OrderService._available_conditions(executor_id, filters))
		return int((await session.execute(stmt)).scalar_one())

	@staticmethod
	async def _attach_proposals_count(session: AsyncSession, orders: Sequence[Order]) -> None:
		"""Проставляет orders[i].proposals_count — число откликов в статусе pending."""
		order_ids = [order.id for order in orders]
		if not order_ids:
			return
		stmt = (
			select(OrderProposal.order_id, func.count(OrderProposal.id))
			.where(
				OrderProposal.order_id.in_(order_ids),
				OrderProposal.status == ProposalStatus.PENDING,
			)
			.group_by(OrderProposal.order_id)
		)
		counts = dict((await session.execute(stmt)).all())
		for order in orders:
			order.proposals_count = counts.get(order.id, 0)
	
	@staticmethod
	async def get_order_by_id(session: AsyncSession, order_id: int) -> Optional[Order]:
		stmt = select(Order).where(Order.id == order_id)
		result = await session.execute(stmt)
		order = result.scalar_one_or_none()
		if order is not None:
			await OrderService._attach_proposals_count(session, [order])
		return order
	
	@staticmethod
	async def update_order(
			session: AsyncSession,
			order_id: int,
			update_data: dict,
			customer_id: int,
			is_admin: bool = False
	) -> Order:
		stmt = select(Order).where(Order.id == order_id)
		result = await session.execute(stmt)
		order = result.scalar_one_or_none()
		
		if not order:
			raise NotFoundError(
				"Заказ не найден",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем, что пользователь является владельцем заказа или админом
		if order.customer_id != customer_id and not is_admin:
			raise ForbiddenError(
				"Недостаточно прав для редактирования заказа",
				code="order_access_denied",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем, что заказ еще открыт (админ может редактировать в любом статусе)
		if order.status != OrderStatus.OPEN and not is_admin:
			raise ConflictError(
				"Нельзя редактировать заказ после выбора исполнителя или закрытия",
				code="order_not_open",
				resource="order",
				resource_id=order_id,
			)
		
		# Обновляем только переданные поля
		lat = update_data.pop("lat", None)
		lon = update_data.pop("lon", None)
		if lat is not None and lon is not None:
			order.location = WKTElement(f'POINT({lon} {lat})', srid=4326)
		
		for field, value in update_data.items():
			if hasattr(order, field):
				setattr(order, field, value)
		
		try:
			await session.flush()
			await session.refresh(order)
			await OrderService._attach_proposals_count(session, [order])
			return order
		except IntegrityError as e:
			logger.error("IntegrityError in update_order", exc_info=e)
			raise ConflictError(
				"Не удалось обновить заказ",
				code="order_update_failed",
				resource="order",
				resource_id=order_id,
			)
	
	@staticmethod
	async def close_order(
		session: AsyncSession,
		order_id: int,
		customer_id: int,
		is_admin: bool = False,
		cancellation_reason: Optional[str] = None,
	) -> Order:
		stmt = select(Order).where(Order.id == order_id).with_for_update()
		result = await session.execute(stmt)
		order = result.scalar_one_or_none()
		
		if not order:
			raise NotFoundError(
				"Заказ не найден",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем, что пользователь является владельцем заказа или админом
		if order.customer_id != customer_id and not is_admin:
			raise ForbiddenError(
				"Недостаточно прав для закрытия заказа",
				code="order_access_denied",
				resource="order",
				resource_id=order_id,
			)
		
		if order.status == OrderStatus.CLOSED:
			raise ConflictError(
				"Заказ уже закрыт",
				code="order_already_closed",
				resource="order",
				resource_id=order_id,
			)
		
		# Если заказ в статусе ASSIGNED (есть выбранный исполнитель),
		# закрытие требует предварительного подтверждения исполнителем.
		# Админ может закрыть заказ без подтверждения.
		if order.status == OrderStatus.ASSIGNED and not is_admin:
			if order.executor_confirmed_at is None:
				raise ConflictError(
					"Исполнитель ещё не подтвердил завершение работы. "
					"Дождитесь подтверждения или отмените заказ без исполнителя.",
					code="order_not_confirmed_by_executor",
					resource="order",
					resource_id=order_id,
				)
		
		order.status = OrderStatus.CLOSED
		order.closed_at = utcnow()
		order.cancellation_reason = cancellation_reason
		
		# Закрываем все чаты заказа и отклоняем отклики, по которым не было решения
		await OrderService._close_order_chats(session, order_id)
		await OrderService._reject_pending_proposals(session, order_id)
		
		try:
			await session.flush()
			await event_bus.publish(
				{
					"type": "order.closed",
					"order_id": order.id,
					"customer_id": order.customer_id,
				},
			user_id=order.customer_id,
			order_id=order.id,
			)
			try:
				await OrderService._push_to_user_subscriptions(
					session, order.customer_id,
					_push_payload(
						push_type="order.closed",
						title="Заказ закрыт",
						body=f"Заказ «{order.title}» закрыт",
						tag=f"order-{order.id}",
						url=f"/orders/{order.id}",
						order_id=order.id,
					),
				)
			except Exception:
				logger.warning(
					"Push уведомление order.closed не доставлено",
					exc_info=True,
				)
			await session.refresh(order)
			await OrderService._attach_proposals_count(session, [order])
			return order
		except IntegrityError as e:
			logger.error("IntegrityError in close_order", exc_info=e)
			raise ConflictError(
				"Не удалось закрыть заказ",
				code="order_close_failed",
				resource="order",
				resource_id=order_id,
			)

	@staticmethod
	async def confirm_completion(
		session: AsyncSession,
		order_id: int,
		executor_id: int,
	) -> Order:
		"""
		Исполнитель подтверждает завершение работы по заказу.
		
		Заказ должен быть в статусе ASSIGNED, а пользователь — автором
		принятого отклика (accepted_proposal). После подтверждения статус
		меняется на COMPLETED, заказчик может закрыть заказ.
		"""
		stmt = select(Order).where(Order.id == order_id).with_for_update()
		result = await session.execute(stmt)
		order = result.scalar_one_or_none()
		
		if not order:
			raise NotFoundError(
				"Заказ не найден",
				resource="order",
				resource_id=order_id,
			)
		
		if order.accepted_proposal_id is None:
			raise ConflictError(
				"К заказу не выбран исполнитель",
				code="order_not_assigned",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем, что пользователь — исполнитель по принятому отклику
		from .models import OrderProposal
		proposal_stmt = select(OrderProposal).where(
			and_(
				OrderProposal.id == order.accepted_proposal_id,
				OrderProposal.order_id == order_id,
			)
		)
		proposal = (await session.execute(proposal_stmt)).scalar_one_or_none()
		
		if not proposal:
			raise NotFoundError(
				"Принятое предложение не найдено",
				resource="proposal",
				resource_id=order.accepted_proposal_id,
			)
		
		if proposal.executor_id != executor_id:
			raise ForbiddenError(
				"Только исполнитель может подтвердить завершение работы",
				code="order_confirm_forbidden",
				resource="order",
				resource_id=order_id,
			)
		
		if order.status != OrderStatus.ASSIGNED:
			raise ConflictError(
				"Заказ не находится в статусе «Исполнитель выбран»",
				code="order_not_assigned",
				resource="order",
				resource_id=order_id,
			)
		
		if order.executor_confirmed_at is not None:
			raise ConflictError(
				"Завершение уже подтверждено исполнителем",
				code="order_already_confirmed",
				resource="order",
				resource_id=order_id,
			)
		
		order.status = OrderStatus.COMPLETED
		order.executor_confirmed_at = utcnow()
		
		try:
			await session.flush()
			await session.refresh(order)
			await OrderService._attach_proposals_count(session, [order])
			
			await event_bus.publish(
				{
					"type": "order.completed_by_executor",
					"order_id": order.id,
					"executor_id": executor_id,
					"customer_id": order.customer_id,
				},
			user_id=order.customer_id,
			order_id=order.id,
			)
			try:
				await OrderService._push_to_user_subscriptions(
					session, order.customer_id,
					_push_payload(
						push_type="order.completed_by_executor",
						title="Работа подтверждена",
						body=f"Исполнитель подтвердил завершение заказа «{order.title}»",
						tag=f"order-{order.id}",
						url=f"/orders/{order.id}",
						order_id=order.id,
					),
				)
			except Exception:
				logger.warning(
					"Push уведомление order.completed_by_executor не доставлено",
					exc_info=True,
				)
			return order
		except IntegrityError as e:
			logger.error("IntegrityError in confirm_completion", exc_info=e)
			raise ConflictError(
				"Не удалось подтвердить завершение работы",
				code="order_confirm_failed",
				resource="order",
			)

	@staticmethod
	async def _close_order_chats(session: AsyncSession, order_id: int) -> None:
		from ..chat.models import Chat
		
		await session.execute(
			update(Chat)
			.where(and_(Chat.order_id == order_id, Chat.is_active.is_(True)))
			.values(is_active=False)
		)
	
	@staticmethod
	async def _reject_pending_proposals(session: AsyncSession, order_id: int) -> None:
		await session.execute(
			update(OrderProposal)
			.where(
				and_(
					OrderProposal.order_id == order_id,
					OrderProposal.status == ProposalStatus.PENDING,
				)
			)
			.values(status=ProposalStatus.REJECTED)
		)

	@staticmethod
	async def _push_to_user_subscriptions(
		session: AsyncSession,
		user_id: int,
		payload: dict,
	) -> None:
		"""Отправляет push-уведомление всем подпискам пользователя.

		Делегирует в ``PushSubscriptionService.notify_user``: пустой список
		подписок — no-op, недействительные подписки удаляются, прочие ошибки
		доставки логируются и не пробрасываются.
		"""
		await PushSubscriptionService.notify_user(session, user_id, payload)

	@staticmethod
	async def accept_proposal(
			session: AsyncSession,
			order_id: int,
			proposal_id: int,
			customer_id: int,
			is_admin: bool = False,
	) -> OrderProposal:
		"""
		Заказчик выбирает исполнителя.
		
		Заказ блокируется на время транзакции, чтобы два одновременных accept
		не выбрали двух исполнителей. Принятый отклик фиксируется в заказе,
		остальные отклики отклоняются, их чаты закрываются.
		"""
		from ..chat.models import Chat
		
		stmt = select(Order).where(Order.id == order_id).with_for_update()
		order = (await session.execute(stmt)).scalar_one_or_none()
		
		if not order:
			raise NotFoundError(
				"Заказ не найден",
				resource="order",
				resource_id=order_id,
			)
		
		if order.customer_id != customer_id and not is_admin:
			raise ForbiddenError(
				"Недостаточно прав для выбора исполнителя",
				code="order_access_denied",
				resource="order",
				resource_id=order_id,
			)
		
		if order.status != OrderStatus.OPEN:
			raise ConflictError(
				"Исполнитель уже выбран или заказ закрыт",
				code="order_not_open",
				resource="order",
				resource_id=order_id,
			)
		
		proposal_stmt = select(OrderProposal).where(
			and_(
				OrderProposal.id == proposal_id,
				OrderProposal.order_id == order_id,
			)
		)
		proposal = (await session.execute(proposal_stmt)).scalar_one_or_none()
		
		if not proposal:
			raise NotFoundError(
				"Предложение не найдено",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		if proposal.status != ProposalStatus.PENDING:
			raise ConflictError(
				"По этому предложению уже принято решение",
				code="proposal_not_pending",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		order.accepted_proposal_id = proposal.id
		order.status = OrderStatus.ASSIGNED
		proposal.status = ProposalStatus.ACCEPTED

		await event_bus.publish(
			{
				"type": "order.assigned",
				"order_id": order.id,
				"accepted_proposal_id": order.accepted_proposal_id,
				"executor_id": proposal.executor_id,
			},
		user_id=proposal.executor_id,
		order_id=order.id,
		)
		try:
			await OrderService._push_to_user_subscriptions(
				session,
				proposal.executor_id,
				_push_payload(
					push_type="order.assigned",
					title="Вас выбрали исполнителем",
					body=f"Заказ «{order.title}» назначен на вас",
					tag=f"order-{order.id}",
					url=f"/orders/{order.id}",
					order_id=order.id,
					accepted_proposal_id=order.accepted_proposal_id,
				),
			)
		except Exception:
			logger.warning(
				"Push уведомление order.assigned не доставлено",
				exc_info=True,
			)
		# Событие proposal.accepted публикуется для WebSocket-клиентов, но
		# отдельный push не отправляем: исполнитель уже получил order.assigned,
		# иначе одно действие порождает два одинаковых уведомления.
		await event_bus.publish(
			{
				"type": "proposal.accepted",
				"proposal_id": proposal.id,
				"order_id": order.id,
				"executor_id": proposal.executor_id,
			},
		user_id=proposal.executor_id,
		order_id=order.id,
		)

		await session.execute(
			update(OrderProposal)
			.where(
				and_(
					OrderProposal.order_id == order_id,
					OrderProposal.id != proposal.id,
					OrderProposal.status == ProposalStatus.PENDING,
				)
			)
			.values(status=ProposalStatus.REJECTED)
		)
		
		# Чат выбранного исполнителя остаётся открытым, остальные закрываются
		await session.execute(
			update(Chat)
			.where(
				and_(
					Chat.order_id == order_id,
					(Chat.proposal_id.is_(None)) | (Chat.proposal_id != proposal.id),
					Chat.is_active.is_(True),
				)
			)
			.values(is_active=False)
		)
		
		try:
			await session.flush()
			await session.refresh(proposal)
			return proposal
		except IntegrityError as e:
			logger.error("IntegrityError in accept_proposal", exc_info=e)
			raise ConflictError(
				"Не удалось выбрать исполнителя",
				code="proposal_accept_failed",
				resource="proposal",
				resource_id=proposal_id,
			)
	
	@staticmethod
	async def delete_order(
			session: AsyncSession,
			order_id: int,
			user_id: int,
			is_admin: bool = False
	) -> None:
		stmt = select(Order).where(Order.id == order_id)
		result = await session.execute(stmt)
		order = result.scalar_one_or_none()
		
		if not order:
			raise NotFoundError(
				"Заказ не найден",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем права
		if order.customer_id != user_id and not is_admin:
			raise ForbiddenError(
				"Недостаточно прав для удаления заказа",
				code="order_access_denied",
				resource="order",
				resource_id=order_id,
			)
		
		# Заказ с выбранным исполнителем нельзя удалить: сначала его нужно закрыть.
		# Админ может удалить заказ в любом статусе.
		if order.status == OrderStatus.ASSIGNED and not is_admin:
			raise ConflictError(
				"Нельзя удалить заказ, пока исполнитель выбран. Сначала закройте заказ",
				code="order_assigned",
				resource="order",
				resource_id=order_id,
			)
		
		await session.delete(order)
		await session.flush()


class OrderProposalService:
	@staticmethod
	async def create_proposal(
			session: AsyncSession,
			proposal_data: OrderProposalCreate,
			order_id: int,
			executor_id: int
	) -> OrderProposal:
		# Проверяем существование заказа
		stmt = select(Order).where(Order.id == order_id)
		result = await session.execute(stmt)
		order = result.scalar_one_or_none()
		
		if not order:
			raise NotFoundError(
				"Заказ не найден",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем, что заказ открыт
		if order.status != OrderStatus.OPEN:
			raise ConflictError(
				"Нельзя отправить предложение к закрытому заказу",
				code="order_closed",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем, что исполнитель не является владельцем заказа
		if order.customer_id == executor_id:
			raise BusinessRuleError(
				"Нельзя отправить предложение к собственному заказу",
				code="own_order_proposal",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем, что исполнитель еще не отправлял предложение к этому заказу
		existing_proposal_stmt = select(OrderProposal).where(
			and_(
				OrderProposal.order_id == order_id,
				OrderProposal.executor_id == executor_id
			)
		)
		existing_result = await session.execute(existing_proposal_stmt)
		if existing_result.scalar_one_or_none():
			raise ConflictError(
				"Вы уже отправили предложение к этому заказу",
				code="proposal_already_exists",
				resource="order",
				resource_id=order_id,
			)
		
		# Проверяем лимит откликов за день.
		# Advisory lock сериализует создание откликов одним исполнителем:
		# без него параллельные запросы проходят проверку COUNT одновременно.
		await session.execute(
			text("SELECT pg_advisory_xact_lock(:executor_id)"),
			{"executor_id": executor_id},
		)
		
		day_ago = utcnow() - timedelta(days=1)
		daily_count_stmt = select(func.count(OrderProposal.id)).where(
			and_(
				OrderProposal.executor_id == executor_id,
				OrderProposal.created_at >= day_ago
			)
		)
		daily_count_result = await session.execute(daily_count_stmt)
		daily_count = daily_count_result.scalar()
		
		if daily_count >= settings.max_proposals_per_day:
			raise ProposalLimitError(
				f"Превышен лимит откликов за день. Максимум {settings.max_proposals_per_day} откликов в сутки",
				code="daily_proposal_limit",
				resource="proposal",
			)
		
		# Создаем отклик
		proposal = OrderProposal(
			proposed_price=proposal_data.proposed_price,
			message=proposal_data.message,
			order_id=order_id,
			executor_id=executor_id
		)
		session.add(proposal)
		await session.flush()
		
		# Создаем чат между заказчиком и исполнителем
		from ..chat.models import Chat, Message
		chat = Chat(
			order_id=order_id,
			customer_id=order.customer_id,
			executor_id=executor_id,
			proposal_id=proposal.id,
			is_active=True
		)
		session.add(chat)
		await session.flush()

		await event_bus.publish(
			{
				"type": "proposal.created",
				"proposal_id": proposal.id,
				"order_id": order_id,
				"executor_id": executor_id,
			},
		user_id=executor_id,
		order_id=order_id,
		)
		try:
			await OrderService._push_to_user_subscriptions(
				session,
				order.customer_id,
				_push_payload(
					push_type="proposal.created",
					title="Новый отклик",
					body=f"Новый отклик по заказу «{order.title}»",
					tag=f"proposal-{proposal.id}",
					url=f"/orders/{order_id}",
					proposal_id=proposal.id,
					order_id=order_id,
				),
			)
		except Exception:
			logger.warning(
				"Push уведомление proposal.created не доставлено",
				exc_info=True,
			)

		# Если есть сообщение в предложении, добавляем его как первое сообщение в чат
		if proposal_data.message:
			first_message = Message(
				text=proposal_data.message,
				chat_id=chat.id,
				sender_id=executor_id,
				is_read=False
			)
			session.add(first_message)
		
		try:
			await session.flush()
			await session.refresh(proposal)
			return proposal
		except IntegrityError as e:
			logger.error("IntegrityError in create_proposal", exc_info=e)
			raise ConflictError(
				"Не удалось создать предложение",
				code="proposal_creation_failed",
				resource="proposal",
			)
	
	@staticmethod
	async def get_proposals_by_order(
			session: AsyncSession,
			order_id: int,
			customer_id: int,
			is_admin: bool = False
	) -> Sequence[OrderProposal]:
		# Сначала проверяем, что заказ существует и пользователь - его владелец или админ
		stmt = select(Order).where(Order.id == order_id)
		result = await session.execute(stmt)
		order = result.scalar_one_or_none()
		
		if not order:
			raise NotFoundError(
				"Заказ не найден",
				resource="order",
				resource_id=order_id,
			)
		
		if order.customer_id != customer_id and not is_admin:
			raise ForbiddenError(
				"Недостаточно прав для просмотра предложений",
				code="order_access_denied",
				resource="order",
				resource_id=order_id,
			)
		
		# Получаем предложения к заказу
		stmt = select(OrderProposal).where(OrderProposal.order_id == order_id)
		stmt = stmt.order_by(OrderProposal.created_at.desc())
		result = await session.execute(stmt)
		return result.scalars().all()
	
	@staticmethod
	async def get_proposals_by_executor(
			session: AsyncSession,
			executor_id: int
	) -> Sequence[OrderProposal]:
		stmt = (
			select(OrderProposal)
			.where(OrderProposal.executor_id == executor_id)
			.options(selectinload(OrderProposal.order))
			.order_by(OrderProposal.created_at.desc())
		)
		result = await session.execute(stmt)
		return result.scalars().all()
	
	@staticmethod
	async def get_proposal_by_id(session: AsyncSession, proposal_id: int) -> Optional[OrderProposal]:
		stmt = (
			select(OrderProposal)
			.where(OrderProposal.id == proposal_id)
			.options(selectinload(OrderProposal.order))
		)
		result = await session.execute(stmt)
		return result.scalar_one_or_none()
	
	@staticmethod
	async def update_proposal(
			session: AsyncSession,
			proposal_id: int,
			update_data: dict,
			executor_id: int,
			is_admin: bool = False
	) -> OrderProposal:
		stmt = select(OrderProposal).where(OrderProposal.id == proposal_id).options(selectinload(OrderProposal.order))
		result = await session.execute(stmt)
		proposal = result.scalar_one_or_none()
		
		if not proposal:
			raise NotFoundError(
				"Предложение не найдено",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		# Проверяем, что пользователь является автором предложения или админом
		if proposal.executor_id != executor_id and not is_admin:
			raise ForbiddenError(
				"Недостаточно прав для редактирования предложения",
				code="proposal_access_denied",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		# Проверяем, что заказ еще открыт
		if proposal.order.status != OrderStatus.OPEN:
			raise ConflictError(
				"Нельзя редактировать предложение к закрытому заказу",
				code="order_closed",
				resource="order",
				resource_id=proposal.order_id,
			)
		
		if proposal.status != ProposalStatus.PENDING:
			raise ConflictError(
				"Нельзя редактировать предложение после решения по нему",
				code="proposal_not_pending",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		# Обновляем только переданные поля
		for field, value in update_data.items():
			if hasattr(proposal, field):
				setattr(proposal, field, value)
		
		try:
			await session.flush()
			await session.refresh(proposal)
			return proposal
		except IntegrityError as e:
			logger.error("IntegrityError in update_proposal", exc_info=e)
			raise ConflictError(
				"Не удалось обновить предложение",
				code="proposal_update_failed",
				resource="proposal",
				resource_id=proposal_id,
			)
	
	@staticmethod
	async def delete_proposal(
			session: AsyncSession,
			proposal_id: int,
			user_id: int,
			is_admin: bool = False
	) -> None:
		# Добавляем selectinload для связи chat, чтобы не делать лишний запрос
		stmt = select(OrderProposal).where(OrderProposal.id == proposal_id).options(
			selectinload(OrderProposal.chat)
		)
		result = await session.execute(stmt)
		proposal = result.scalar_one_or_none()
		
		if not proposal:
			raise NotFoundError(
				"Предложение не найдено",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		# Проверяем права: либо автор предложения, либо администратор
		if proposal.executor_id != user_id and not is_admin:
			raise ForbiddenError(
				"Недостаточно прав для удаления предложения",
				code="proposal_access_denied",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		if proposal.status != ProposalStatus.PENDING:
			raise ConflictError(
				"Нельзя отозвать предложение после решения по нему",
				code="proposal_not_pending",
				resource="proposal",
				resource_id=proposal_id,
			)
		
		# Закрываем связанный чат, если он существует и активен
		if proposal.chat and proposal.chat.is_active:
			proposal.chat.is_active = False
		
		await session.delete(proposal)
		await session.flush()
