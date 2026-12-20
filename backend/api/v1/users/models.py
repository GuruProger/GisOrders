from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
	Boolean,
	CheckConstraint,
	DateTime,
	Float,
	ForeignKey,
	Integer,
	String,
	UniqueConstraint,
	false,
	true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from core.database import Base
from core.time import utcnow

if TYPE_CHECKING:
	from ..chat.models import Chat, Message
	from ..orders.models import Order, OrderProposal


class User(Base):
	id: Mapped[int] = mapped_column(primary_key=True)
	email: Mapped[str] = mapped_column(String, unique=True, index=True)
	hashed_password: Mapped[str] = mapped_column(String)
	username: Mapped[str] = mapped_column(String, unique=True, index=True)
	phone_number: Mapped[str] = mapped_column(String, nullable=True, unique=True, index=True)
	is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
	is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true(), nullable=False)
	is_verified: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false(), nullable=False)
	email_verification_token: Mapped[Optional[str]] = mapped_column(String, nullable=True, unique=True, index=True)
	email_verification_expires: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
	password_reset_token: Mapped[Optional[str]] = mapped_column(String, nullable=True, unique=True, index=True)
	password_reset_expires: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
	
	# Связи с Order
	orders_as_customer: Mapped[List["Order"]] = relationship(
		"Order",
		foreign_keys="Order.customer_id",
		back_populates="customer",
		cascade="all, delete-orphan"
	)
	
	# Связи с OrderProposal
	order_proposals: Mapped[List["OrderProposal"]] = relationship(
		"OrderProposal",
		back_populates="executor",
		cascade="all, delete-orphan"
	)

	# Связи с Chat
	chats_as_customer: Mapped[List["Chat"]] = relationship(
		"Chat",
		foreign_keys="Chat.customer_id",
		back_populates="customer",
		cascade="all, delete-orphan"
	)
	chats_as_executor: Mapped[List["Chat"]] = relationship(
		"Chat",
		foreign_keys="Chat.executor_id",
		back_populates="executor",
		cascade="all, delete-orphan"
	)

	# Связи с Message
	sent_messages: Mapped[List["Message"]] = relationship(
		"Message",
		back_populates="sender",
		cascade="all, delete-orphan"
	)

	# Связи с Web Push подписками
	push_subscriptions: Mapped[List["PushSubscription"]] = relationship(
		"PushSubscription",
		back_populates="user",
		cascade="all, delete-orphan",
	)

	# Настройки авто-поиска заказов рядом с пользователем
	auto_search_subscription: Mapped[Optional["AutoSearchSubscription"]] = relationship(
		"AutoSearchSubscription",
		back_populates="user",
		cascade="all, delete-orphan",
		uselist=False,
	)


class RefreshToken(Base):
	"""Opaque refresh-токен; в базе хранится только его SHA-256."""
	
	id: Mapped[int] = mapped_column(primary_key=True)
	token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
	user_id: Mapped[int] = mapped_column(
		Integer,
		ForeignKey("user.id", ondelete="CASCADE"),
		index=True,
		nullable=False,
	)
	
	created_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True), default=utcnow, nullable=False
	)
	expires_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True), index=True, nullable=False
	)
	revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
	
	# Для расследования reuse: какой токен заменил этот
	replaced_by_id: Mapped[Optional[int]] = mapped_column(
		Integer,
		ForeignKey("refresh_token.id", ondelete="SET NULL"),
		nullable=True,
	)


class PushSubscription(Base):
	"""Подписка браузера на Web Push уведомления (VAPID)."""

	__tablename__ = "push_subscriptions"

	id: Mapped[int] = mapped_column(primary_key=True)
	user_id: Mapped[int] = mapped_column(
		Integer,
		ForeignKey("user.id", ondelete="CASCADE"),
		index=True,
		nullable=False,
	)
	endpoint: Mapped[str] = mapped_column(String, nullable=False)
	p256dh_key: Mapped[str] = mapped_column(String, nullable=False)
	auth_key: Mapped[str] = mapped_column(String, nullable=False)
	user_agent: Mapped[Optional[str]] = mapped_column(String, nullable=True)
	created_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True), default=utcnow, nullable=False
	)
	updated_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
	)

	user: Mapped["User"] = relationship("User", back_populates="push_subscriptions")

	__table_args__ = (
		UniqueConstraint(
			"endpoint",
			name="uq_push_subscriptions_endpoint",
		),
	)


class AutoSearchSubscription(Base):
	"""Настройки автоматического поиска заказов рядом с пользователем."""

	__tablename__ = "auto_search_subscriptions"

	user_id: Mapped[int] = mapped_column(
		Integer,
		ForeignKey("user.id", ondelete="CASCADE"),
		primary_key=True,
	)
	enabled: Mapped[bool] = mapped_column(
		Boolean, default=True, server_default=true(), nullable=False
	)
	lat: Mapped[float] = mapped_column(Float, nullable=False)
	lon: Mapped[float] = mapped_column(Float, nullable=False)
	radius_km: Mapped[int] = mapped_column(Integer, nullable=False)
	created_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True), default=utcnow, nullable=False
	)
	updated_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
	)

	user: Mapped["User"] = relationship("User", back_populates="auto_search_subscription")

	__table_args__ = (
		CheckConstraint(
			"lat >= -90 AND lat <= 90",
			name="lat_range",
		),
		CheckConstraint(
			"lon >= -180 AND lon <= 180",
			name="lon_range",
		),
		CheckConstraint(
			"radius_km >= 1 AND radius_km <= 50",
			name="radius_km_range",
		),
	)
