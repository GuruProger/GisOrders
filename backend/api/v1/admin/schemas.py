from datetime import date, datetime
from typing import Optional

from pydantic import BaseModel, ConfigDict


class UserStats(BaseModel):
	total: int
	active: int
	blocked: int
	admins: int


class OrderStats(BaseModel):
	total: int
	open: int
	assigned: int
	completed: int
	closed: int


class ProposalStats(BaseModel):
	total: int
	pending: int
	accepted: int
	rejected: int


class ChatStats(BaseModel):
	total: int
	active: int
	inactive: int


class MessageStats(BaseModel):
	total: int
	unread: int


class OrderDailyCount(BaseModel):
	date: date
	created: int


class AdminStatsResponse(BaseModel):
	users: UserStats
	orders: OrderStats
	orders_daily: list[OrderDailyCount]
	proposals: ProposalStats
	chats: ChatStats
	messages: MessageStats


class AdminAuditLogResponse(BaseModel):
	"""Одна запись неизменяемого журнала административных действий."""

	model_config = ConfigDict(from_attributes=True)

	id: int
	actor_id: Optional[int]
	actor_username: str
	action: str
	target_type: str
	target_id: Optional[int]
	target_label: Optional[str]
	changes: Optional[dict]
	request_id: Optional[str]
	created_at: datetime


class AdminAuditLogListResponse(BaseModel):
	entries: list[AdminAuditLogResponse]
	total: int
