from datetime import datetime
from typing import List, Optional

from pydantic import (
	BaseModel,
	ConfigDict,
	Field,
	field_serializer,
	field_validator,
	model_validator,
)

from core.config import settings
from core.media import canonical_media_url, sign_media_url
from core.time import as_utc, utcnow

from .models import OrderStatus, ProposalStatus
from .normalization import normalize_tree_type

MAX_PHOTO_URL_LENGTH = 2048


# Базовые схемы для Order
class OrderBase(BaseModel):
	title: str = Field(..., min_length=5, max_length=200)
	description: str = Field(..., min_length=10, max_length=5000)
	min_price: Optional[float] = Field(None, ge=0)
	max_price: Optional[float] = Field(None, ge=0)
	deadline: datetime
	address: str = Field(..., min_length=5, max_length=500)
	tree_type: str = Field(..., max_length=50)
	tree_height: float = Field(..., gt=0)
	tree_diameter: float = Field(..., gt=0)
	photos: Optional[List[str]] = None
	
	@field_validator('photos')
	def validate_photos_count(cls, v):
		if v is not None and len(v) > settings.max_photos_per_order:
			raise ValueError(f'Не более {settings.max_photos_per_order} фотографий')
		if v is not None and any(len(url) > MAX_PHOTO_URL_LENGTH for url in v):
			raise ValueError(f'URL фотографии не должен превышать {MAX_PHOTO_URL_LENGTH} символов')
		# Клиент может прислать подписанный URL — в БД храним только путь.
		return [canonical_media_url(url) for url in v] if v is not None else v

	@field_validator('tree_type')
	def normalize_tree_type_value(cls, v: str) -> str:
		return normalize_tree_type(v)
	
	@field_validator('max_price')
	def validate_prices(cls, v, values):
		if 'min_price' in values.data and v is not None and values.data['min_price'] is not None:
			if v < values.data['min_price']:
				raise ValueError('max_price должен быть больше или равен min_price')
		return v
	
	@field_validator('deadline')
	def validate_deadline(cls, v):
		# Datetime без таймзоны трактуется как UTC
		v = as_utc(v)
		
		if v <= utcnow():
			raise ValueError('Дедлайн должен быть в будущем')
		return v


class OrderCreate(OrderBase):
	lat: float = Field(..., ge=-90, le=90)
	lon: float = Field(..., ge=-180, le=180)


class OrderUpdate(BaseModel):
	title: Optional[str] = Field(None, min_length=5, max_length=200)
	description: Optional[str] = Field(None, min_length=10, max_length=5000)
	min_price: Optional[float] = Field(None, ge=0)
	max_price: Optional[float] = Field(None, ge=0)
	deadline: Optional[datetime] = None
	address: Optional[str] = Field(None, min_length=5, max_length=500)
	tree_type: Optional[str] = Field(None, max_length=50)
	tree_height: Optional[float] = Field(None, gt=0)
	tree_diameter: Optional[float] = Field(None, gt=0)
	photos: Optional[List[str]] = None
	lat: Optional[float] = Field(None, ge=-90, le=90)
	lon: Optional[float] = Field(None, ge=-180, le=180)
	
	@field_validator('photos')
	def validate_photos_count(cls, v):
		if v is not None and len(v) > settings.max_photos_per_order:
			raise ValueError(f'Не более {settings.max_photos_per_order} фотографий')
		if v is not None and any(len(url) > MAX_PHOTO_URL_LENGTH for url in v):
			raise ValueError(f'URL фотографии не должен превышать {MAX_PHOTO_URL_LENGTH} символов')
		# Подписанные клиентом URL приводим обратно к каноническому пути.
		return [canonical_media_url(url) for url in v] if v is not None else v

	@model_validator(mode="after")
	def validate_coordinates_pair(self):
		if (self.lat is None) != (self.lon is None):
			raise ValueError('lat и lon должны передаваться вместе')
		return self
	
	@field_validator('deadline')
	def validate_deadline(cls, v):
		if v:
			# Datetime без таймзоны трактуется как UTC
			v = as_utc(v)
			
			if v <= utcnow():
				raise ValueError('Дедлайн должен быть в будущем')
		return v
	
	@field_validator('max_price')
	def validate_prices(cls, v, values):
		if 'min_price' in values.data and v is not None and values.data['min_price'] is not None:
			if v < values.data['min_price']:
				raise ValueError('max_price должен быть больше или равен min_price')
		return v
	
	@field_validator('tree_type')
	def normalize_tree_type_value(cls, v: Optional[str]) -> Optional[str]:
		if v is None:
			return None
		return normalize_tree_type(v)


class OrderResponse(BaseModel):
	id: int
	title: str
	description: str
	min_price: Optional[float]
	max_price: Optional[float]
	deadline: datetime
	address: str
	tree_type: str
	tree_height: float
	tree_diameter: float
	photos: Optional[List[str]]
	status: OrderStatus
	created_at: datetime
	closed_at: Optional[datetime] = None
	executor_confirmed_at: Optional[datetime] = None
	cancellation_reason: Optional[str] = None
	customer_id: int
	accepted_proposal_id: Optional[int] = None
	lat: float
	lon: float
	proposals_count: int = 0
	
	model_config = ConfigDict(from_attributes=True)

	@field_serializer("photos")
	def serialize_photos(self, photos: Optional[List[str]]) -> Optional[List[str]]:
		# Канонический URL из БД превращается в подписанную ссылку для клиента.
		if photos is None:
			return None
		return [sign_media_url(url) for url in photos]


class OrderListResponse(BaseModel):
	orders: List[OrderResponse]
	total: int


# Схемы для OrderProposal
class OrderProposalBase(BaseModel):
	proposed_price: float = Field(..., gt=0)
	message: Optional[str] = Field(None, max_length=1000)


class OrderProposalCreate(OrderProposalBase):
	pass


class OrderProposalUpdate(BaseModel):
	proposed_price: Optional[float] = Field(None, gt=0)
	message: Optional[str] = Field(None, max_length=1000)


class OrderProposalResponse(OrderProposalBase):
	id: int
	created_at: datetime
	order_id: int
	executor_id: int
	status: ProposalStatus
	
	model_config = ConfigDict(from_attributes=True)


# Специальные схемы
class OrderWithProposalsResponse(OrderResponse):
	proposals: List[OrderProposalResponse] = []


class OrderProposalWithOrderResponse(OrderProposalResponse):
	order: OrderResponse


# Схемы для фильтров
class OrderFilters(BaseModel):
	radius_km: int = Field(10, gt=0, le=50)
	user_lat: float = Field(..., ge=-90, le=90)
	user_lon: float = Field(..., ge=-180, le=180)
	min_price: Optional[float] = Field(None, ge=0)
	max_price: Optional[float] = Field(None, ge=0)
	tree_type: Optional[str] = Field(None, max_length=50)
	search: Optional[str] = Field(None, max_length=200)
	max_height: Optional[float] = Field(None, gt=0)
	page: int = Field(1, ge=1)
	per_page: int = Field(20, ge=1, le=100)
	sort_by: str = Field("created_at", pattern="^(created_at|deadline|min_price)$")
	sort_order: str = Field("desc", pattern="^(asc|desc)$")
	
	@field_validator('max_price')
	def validate_prices(cls, v, values):
		if 'min_price' in values.data and v is not None and values.data['min_price'] is not None:
			if v < values.data['min_price']:
				raise ValueError('max_price должен быть больше или равен min_price')
		return v


# Схема для подтверждения завершения работы исполнителем
class OrderConfirmRequest(BaseModel):
	pass


class OrderConfirmResponse(BaseModel):
	id: int
	status: OrderStatus
	executor_confirmed_at: Optional[datetime] = None
	
	model_config = ConfigDict(from_attributes=True)


# Схема для закрытия заказа с указанием причины
class OrderCloseRequest(BaseModel):
	cancellation_reason: Optional[str] = Field(None, max_length=1000)
