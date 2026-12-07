from typing import Optional

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from api.v1.users.models import User

from .models import AdminAuditLog


class AdminAuditAction:
	"""Строковые константы действий журнала администраторов."""

	USER_BLOCK = "user.block"
	USER_UNBLOCK = "user.unblock"
	USER_GRANT_ADMIN = "user.grant_admin"
	USER_REVOKE_ADMIN = "user.revoke_admin"
	USER_UPDATE = "user.update"
	USER_DELETE = "user.delete"

	ORDER_UPDATE = "order.update"
	ORDER_CLOSE = "order.close"
	ORDER_DELETE = "order.delete"

	PROPOSAL_ACCEPT = "proposal.accept"
	PROPOSAL_UPDATE = "proposal.update"
	PROPOSAL_DELETE = "proposal.delete"

	CLI_GRANT_ADMIN = "cli.grant_admin"


async def record_admin_action(
		session: AsyncSession,
		*,
		actor: Optional[User],
		action: str,
		target_type: str,
		target_id: Optional[int],
		target_label: Optional[str] = None,
		changes: Optional[dict] = None,
		request: Optional[Request] = None,
) -> AdminAuditLog:
	"""Добавляет запись в журнал и отправляет INSERT в текущей транзакции.

	CLI-действия передают ``actor=None`` — тогда автором считается ``cli``.
	``flush`` не фиксирует транзакцию: строка уходит в БД тем же атомарным
	коммитом, что и само административное изменение.
	"""
	request_id = None
	if request is not None:
		request_id = getattr(request.state, "request_id", None)

	entry = AdminAuditLog(
		actor_id=actor.id if actor is not None else None,
		actor_username=actor.username if actor is not None else "cli",
		action=action,
		target_type=target_type,
		target_id=target_id,
		target_label=target_label,
		changes=changes,
		request_id=request_id,
	)
	session.add(entry)
	await session.flush()
	return entry
