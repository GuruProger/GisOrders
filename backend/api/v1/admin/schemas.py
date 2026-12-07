from datetime import date

from pydantic import BaseModel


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
