from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from api.v1.chat.models import Chat, Message
from api.v1.orders.models import Order, OrderProposal, OrderStatus, ProposalStatus
from api.v1.users.models import User

from .schemas import (
	AdminStatsResponse,
	ChatStats,
	MessageStats,
	OrderStats,
	ProposalStats,
	UserStats,
)


class AdminService:
	@staticmethod
	async def _count(session: AsyncSession, model, *conditions) -> int:
		"""Считает строки модели с опциональными условиями WHERE."""
		stmt = select(func.count()).select_from(model)
		if conditions:
			stmt = stmt.where(*conditions)
		return int((await session.execute(stmt)).scalar_one())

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
			proposals=proposals,
			chats=chats,
			messages=messages,
		)
