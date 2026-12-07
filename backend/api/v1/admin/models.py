from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from core.database import Base
from core.time import utcnow


class AdminAuditLog(Base):
	"""Неизменяемый журнал успешных административных действий.

	Записи только добавляются. Персональные данные, секреты и геоданные
	в ``changes`` не попадают: хранятся лишь имена полей и переходы флагов.
	"""

	__tablename__ = "admin_audit_log"

	id: Mapped[int] = mapped_column(primary_key=True)
	actor_id: Mapped[Optional[int]] = mapped_column(
		Integer,
		ForeignKey("user.id", ondelete="SET NULL"),
		index=True,
		nullable=True,
	)
	actor_username: Mapped[str] = mapped_column(String(150), nullable=False)
	action: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
	target_type: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
	target_id: Mapped[Optional[int]] = mapped_column(Integer, index=True, nullable=True)
	target_label: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
	changes: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
	request_id: Mapped[Optional[str]] = mapped_column(String(128), index=True, nullable=True)
	created_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True),
		default=utcnow,
		nullable=False,
		index=True,
	)

	__table_args__ = (
		Index("ix_admin_audit_log_actor_id_created_at", "actor_id", "created_at"),
		Index("ix_admin_audit_log_target_type_target_id", "target_type", "target_id"),
		Index("ix_admin_audit_log_action_created_at", "action", "created_at"),
	)
