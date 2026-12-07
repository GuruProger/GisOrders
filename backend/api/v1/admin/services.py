from datetime import datetime, time, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from api.v1.chat.models import Chat, Message
from api.v1.orders.models import Order, OrderProposal, OrderStatus, ProposalStatus
from api.v1.users.models import User
from core.time import as_utc, utcnow

from .models import AdminAuditLog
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

	@staticmethod
	async def list_audit_log(
		session: AsyncSession,
		*,
		page: int = 1,
		per_page: int = 20,
		action: str | None = None,
		actor_id: int | None = None,
		target_type: str | None = None,
		target_id: int | None = None,
		date_from: datetime | None = None,
		date_to: datetime | None = None,
		sort_order: str = "desc",
	) -> tuple[int, list[AdminAuditLog]]:
		"""Возвращает (total, entries) журнала с фильтрами и пагинацией."""
		conditions = []
		if action is not None:
			conditions.append(AdminAuditLog.action == action)
		if actor_id is not None:
			conditions.append(AdminAuditLog.actor_id == actor_id)
		if target_type is not None:
			conditions.append(AdminAuditLog.target_type == target_type)
		if target_id is not None:
			conditions.append(AdminAuditLog.target_id == target_id)
		if date_from is not None:
			conditions.append(AdminAuditLog.created_at >= as_utc(date_from))
		if date_to is not None:
			conditions.append(AdminAuditLog.created_at <= as_utc(date_to))

		count_stmt = select(func.count(AdminAuditLog.id)).where(*conditions)
		total = int((await session.execute(count_stmt)).scalar_one())

		if sort_order == "asc":
			order_by = (AdminAuditLog.created_at.asc(), AdminAuditLog.id.asc())
		else:
			order_by = (AdminAuditLog.created_at.desc(), AdminAuditLog.id.desc())

		stmt = (
			select(AdminAuditLog)
			.where(*conditions)
			.order_by(*order_by)
			.offset((page - 1) * per_page)
			.limit(per_page)
		)
		entries = list((await session.execute(stmt)).scalars().all())
		return total, entries
