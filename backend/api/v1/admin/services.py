from datetime import datetime, time, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from api.v1.chat.models import Chat, Message
from api.v1.orders.models import Order, OrderProposal, OrderStatus, ProposalStatus
from api.v1.users.models import User
from core.time import utcnow

from .schemas import (
	AdminStatsResponse,
	ChatStats,
	MessageStats,
	OrderDailyCount,
	OrderStats,
	ProposalStats,
	UserStats,
)

DAILY_WINDOW_DAYS = 14


class AdminService:
	@staticmethod
	async def _count(session: AsyncSession, model, *conditions) -> int:
		"""Считает строки модели с опциональными условиями WHERE."""
		stmt = select(func.count()).select_from(model)
		if conditions:
			stmt = stmt.where(*conditions)
		return int((await session.execute(stmt)).scalar_one())

	@staticmethod
	async def _orders_daily(
		session: AsyncSession, days: int = DAILY_WINDOW_DAYS
	) -> list[OrderDailyCount]:
		"""Количество заказов по UTC-дням за последние `days` дней (нулевые дни заполняются)."""
		today = utcnow().date()
		start_date = today - timedelta(days=days - 1)
		start = datetime.combine(start_date, time.min, tzinfo=timezone.utc)

		day_expr = func.date(func.timezone("UTC", Order.created_at))
		stmt = (
			select(day_expr, func.count())
			.select_from(Order)
			.where(Order.created_at >= start)
			.group_by(day_expr)
			.order_by(day_expr)
		)
		rows = (await session.execute(stmt)).all()
		counts = {str(day): int(count) for day, count in rows}

		return [
			OrderDailyCount(
				date=start_date + timedelta(days=offset),
				created=counts.get(str(start_date + timedelta(days=offset)), 0),
			)
			for offset in range(days)
		]

	@staticmethod
	async def get_stats(session: AsyncSession) -> AdminStatsResponse:
		"""Агрегированная статистика по всем сущностям (только для админов)."""
		users = UserStats(
			total=await AdminService._count(session, User),
			active=await AdminService._count(session, User, User.is_active.is_(True)),
			blocked=await AdminService._count(session, User, User.is_active.is_(False)),
			admins=await AdminService._count(session, User, User.is_admin.is_(True)),
		)

		orders = OrderStats(
			total=await AdminService._count(session, Order),
			open=await AdminService._count(session, Order, Order.status == OrderStatus.OPEN),
			assigned=await AdminService._count(session, Order, Order.status == OrderStatus.ASSIGNED),
			completed=await AdminService._count(session, Order, Order.status == OrderStatus.COMPLETED),
			closed=await AdminService._count(session, Order, Order.status == OrderStatus.CLOSED),
		)

		proposals = ProposalStats(
			total=await AdminService._count(session, OrderProposal),
			pending=await AdminService._count(
				session, OrderProposal, OrderProposal.status == ProposalStatus.PENDING
			),
			accepted=await AdminService._count(
				session, OrderProposal, OrderProposal.status == ProposalStatus.ACCEPTED
			),
			rejected=await AdminService._count(
				session, OrderProposal, OrderProposal.status == ProposalStatus.REJECTED
			),
		)

		chats = ChatStats(
			total=await AdminService._count(session, Chat),
			active=await AdminService._count(session, Chat, Chat.is_active.is_(True)),
			inactive=await AdminService._count(session, Chat, Chat.is_active.is_(False)),
		)

		messages = MessageStats(
			total=await AdminService._count(session, Message),
			unread=await AdminService._count(session, Message, Message.is_read.is_(False)),
		)

		return AdminStatsResponse(
			users=users,
			orders=orders,
			orders_daily=await AdminService._orders_daily(session),
			proposals=proposals,
			chats=chats,
			messages=messages,
		)
