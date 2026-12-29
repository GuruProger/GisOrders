import base64
import binascii
import ipaddress
import re
from datetime import datetime
from typing import Optional
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from core.config import settings


class UserBase(BaseModel):
	email: EmailStr
	username: str = Field(..., max_length=64)
	phone_number: Optional[str] = Field(None, pattern=r'^\+7\d{10}$', max_length=20)
	
	@field_validator('phone_number')
	def validate_phone_format(cls, v: Optional[str]) -> Optional[str]:
		if not v:  # Обрабатываем None и пустые строки
			return None
		
		# Удаляем все нецифровые символы кроме +
		cleaned = re.sub(r'[^\d+]', '', v)
		
		# Приводим к формату +7XXXXXXXXXX
		if cleaned.startswith('8') and len(cleaned) == 11:
			cleaned = '+7' + cleaned[1:]
		elif cleaned.startswith('7') and len(cleaned) == 11:
			cleaned = '+' + cleaned
		elif cleaned.startswith('+7') and len(cleaned) == 12:
			pass  # Уже правильный формат
		else:
			raise ValueError('Номер телефона должен быть в российском формате: +7XXXXXXXXXX или 8XXXXXXXXXX')
		
		return cleaned


def validate_password_strength(value: str) -> str:
	if len(value) < 8:
		raise ValueError('Пароль должен содержать минимум 8 символов')
	if not any(c.isupper() for c in value):
		raise ValueError('Пароль должен содержать хотя бы одну заглавную букву')
	if not any(c.isdigit() for c in value):
		raise ValueError('Пароль должен содержать хотя бы одну цифру')
	return value


class UserCreate(UserBase):
	password: str = Field(..., min_length=8, max_length=128)
	
	@field_validator('password')
	def password_strength(cls, v: str) -> str:
		return validate_password_strength(v)


class UserUpdate(BaseModel):
	email: Optional[EmailStr] = None
	username: Optional[str] = Field(None, max_length=64)
	phone_number: Optional[str] = Field(None, pattern=r'^\+7\d{10}$', max_length=20)
	current_password: Optional[str] = Field(default=None, min_length=1, max_length=128)
	
	@field_validator('phone_number')
	def validate_phone_format(cls, v: Optional[str]) -> Optional[str]:
		# Используем тот же валидатор, что и в UserBase
		if not v:
			return None
		
		cleaned = re.sub(r'[^\d+]', '', v)
		
		if cleaned.startswith('8') and len(cleaned) == 11:
			cleaned = '+7' + cleaned[1:]
		elif cleaned.startswith('7') and len(cleaned) == 11:
			cleaned = '+' + cleaned
		elif cleaned.startswith('+7') and len(cleaned) == 12:
			pass
		else:
			raise ValueError('Номер телефона должен быть в российском формате: +7XXXXXXXXXX или 8XXXXXXXXXX')
		
		return cleaned


class UserResponse(UserBase):
	id: int
	is_admin: bool
	is_active: bool = True
	
	model_config = ConfigDict(from_attributes=True)  # Заменяет class Config в Pydantic v2


class UserPublicResponse(BaseModel):
	id: int
	username: str
	
	model_config = ConfigDict(from_attributes=True)  # Заменяет class Config в Pydantic v2


class LoginRequest(BaseModel):
	email: EmailStr
	password: str = Field(..., max_length=128)


class Token(BaseModel):
	access_token: str
	refresh_token: Optional[str] = None
	token_type: str
	user: UserResponse


class RefreshRequest(BaseModel):
	refresh_token: str = Field(..., min_length=16, max_length=512)


class PasswordChangeRequest(BaseModel):
	current_password: str = Field(..., min_length=1, max_length=128)
	new_password: str = Field(..., min_length=8, max_length=128)
	
	@field_validator('new_password')
	def password_strength(cls, v: str) -> str:
		return validate_password_strength(v)


class DeleteAccountRequest(BaseModel):
	current_password: str = Field(..., min_length=1, max_length=128)


class UserAdminUpdate(BaseModel):
	"""Админ может обновлять любые поля пользователя, включая флаги прав."""
	email: Optional[EmailStr] = None
	username: Optional[str] = Field(None, max_length=64)
	phone_number: Optional[str] = Field(None, pattern=r'^\+7\d{10}$', max_length=20)
	is_admin: Optional[bool] = None
	is_active: Optional[bool] = None

	@field_validator('phone_number')
	def validate_phone_format(cls, v: Optional[str]) -> Optional[str]:
		if not v:
			return None
		cleaned = re.sub(r'[^\d+]', '', v)
		if cleaned.startswith('8') and len(cleaned) == 11:
			cleaned = '+7' + cleaned[1:]
		elif cleaned.startswith('7') and len(cleaned) == 11:
			cleaned = '+' + cleaned
		elif cleaned.startswith('+7') and len(cleaned) == 12:
			pass
		else:
			raise ValueError('Номер телефона должен быть в российском формате: +7XXXXXXXXXX или 8XXXXXXXXXX')
		return cleaned


class UserListResponse(BaseModel):
	users: list[UserResponse]
	total: int


class ForgotPasswordRequest(BaseModel):
	email: EmailStr


class ResetPasswordRequest(BaseModel):
	token: str = Field(..., min_length=16, max_length=512)
	new_password: str = Field(..., min_length=8, max_length=128)
	
	@field_validator('new_password')
	def password_strength(cls, v: str) -> str:
		return validate_password_strength(v)


class VerifyEmailRequest(BaseModel):
	token: str = Field(..., max_length=512)


class ForgotPasswordResponse(BaseModel):
	detail: str


_PUSH_HOST_MAX_LENGTH = 253
_P256DH_KEY_BYTES = 65
_AUTH_KEY_BYTES = 16


def _matches_push_host(host: str, pattern: str) -> bool:
	"""Проверяет хост по записи allowlist.

	Запись ``*.example.com`` соответствует только поддоменам (``a.example.com``,
	``a.b.example.com``), но не самому ``example.com``. Обычная запись
	``example.com`` соответствует точному хосту и его поддоменам —
	так проще перечислять сервисы, которые используют поддомены для шардинга.
	"""
	pattern = pattern.strip().lower().rstrip(".")
	if not pattern:
		return False
	if pattern.startswith("*."):
		suffix = pattern[2:]
		return bool(suffix) and host.endswith("." + suffix)
	return host == pattern or host.endswith("." + pattern)


def _decode_push_key(value: str, expected_length: int, field_name: str) -> None:
	"""Декодирует base64url (без обязательного padding) и проверяет длину."""
	padded = value + "=" * (-len(value) % 4)
	try:
		decoded = base64.b64decode(
			padded.encode("ascii"),
			altchars=b"-_",
			validate=True,
		)
	except (binascii.Error, ValueError) as exc:
		raise ValueError(f"{field_name} должен быть корректным base64url") from exc
	if len(decoded) != expected_length:
		raise ValueError(
			f"{field_name} должен декодироваться в {expected_length} байт"
		)


class PushSubscriptionCreate(BaseModel):
	endpoint: str = Field(..., max_length=2048)
	p256dh_key: str = Field(..., max_length=256)
	auth_key: str = Field(..., max_length=128)
	user_agent: Optional[str] = Field(default=None, max_length=512)
	
	@field_validator("endpoint")
	@classmethod
	def validate_endpoint(cls, value: str) -> str:
		parts = urlsplit(value)
		if parts.scheme != "https":
			raise ValueError("endpoint должен использовать схему https")
		if parts.username is not None or parts.password is not None:
			raise ValueError("endpoint не должен содержать учётные данные")
		try:
			port = parts.port
		except ValueError as exc:
			raise ValueError("endpoint содержит некорректный порт") from exc
		if port not in (None, 443):
			raise ValueError("endpoint должен использовать стандартный порт 443")
		
		host = parts.hostname
		if not host:
			raise ValueError("endpoint должен содержать хост")
		if len(host) > _PUSH_HOST_MAX_LENGTH:
			raise ValueError("Хост endpoint слишком длинный")
		
		try:
			ipaddress.ip_address(host)
		except ValueError:
			pass
		else:
			raise ValueError("endpoint не должен указывать на IP-адрес")
		
		try:
			normalized_host = host.encode("idna").decode("ascii").lower().rstrip(".")
		except UnicodeError as exc:
			raise ValueError("Хост endpoint некорректен") from exc
		if not normalized_host:
			raise ValueError("Хост endpoint некорректен")
		
		if not any(
			_matches_push_host(normalized_host, pattern)
			for pattern in settings.push_allowed_hosts
		):
			raise ValueError("Хост endpoint не входит в список разрешённых")
		return value
	
	@field_validator("p256dh_key")
	@classmethod
	def validate_p256dh_key(cls, value: str) -> str:
		_decode_push_key(value, _P256DH_KEY_BYTES, "p256dh_key")
		return value
	
	@field_validator("auth_key")
	@classmethod
	def validate_auth_key(cls, value: str) -> str:
		_decode_push_key(value, _AUTH_KEY_BYTES, "auth_key")
		return value


class PushSubscriptionResponse(BaseModel):
	id: int
	endpoint: str
	user_agent: Optional[str] = None
	created_at: datetime

	model_config = ConfigDict(from_attributes=True)


class AutoSearchUpdate(BaseModel):
	"""Координаты и радиус автоматического поиска заказов рядом."""
	lat: float = Field(..., ge=-90, le=90)
	lon: float = Field(..., ge=-180, le=180)
	radius_km: int = Field(..., ge=1, le=50)


class AutoSearchResponse(BaseModel):
	enabled: bool
	lat: float
	lon: float
	radius_km: int

	model_config = ConfigDict(from_attributes=True)
