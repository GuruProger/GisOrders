import base64
import binascii
from functools import lru_cache
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import Field, PostgresDsn, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
BACKEND_ROOT = Path(__file__).resolve().parent.parent

# Значения, которые слишком часто оставляют в примерах и локальных конфигах
INSECURE_JWT_SECRETS = {
	"key",
	"secret",
	"changeme",
	"password",
	"test",
	"jwt_secret_key",
	"change-me-use-a-random-64-character-secret-value",
}
MIN_JWT_SECRET_LENGTH = 32

# VAPID (Web Push): subject и ключи P-256 в base64url без padding.
VAPID_SUBJECT_PREFIXES = ("mailto:", "https://")
VAPID_PRIVATE_KEY_BYTES = 32
VAPID_PUBLIC_KEY_BYTES = 65
VAPID_PUBLIC_KEY_PREFIX = b"\x04"


def _decode_base64url(value: str, field_name: str) -> bytes:
	"""Декодирует base64url (padding необязателен) или объясняет ошибку."""
	padded = value + "=" * (-len(value) % 4)
	try:
		return base64.b64decode(
			padded.encode("ascii"),
			altchars=b"-_",
			validate=True,
		)
	except (binascii.Error, ValueError, UnicodeEncodeError) as exc:
		raise ValueError(f"{field_name} должен быть корректным base64url") from exc


def _derive_vapid_public_key(private_bytes: bytes) -> bytes:
	"""Выводит несжатый P-256 public key (0x04 || X || Y) из приватного ключа."""
	private_value = int.from_bytes(private_bytes, "big")
	try:
		private_key = ec.derive_private_key(private_value, ec.SECP256R1())
	except ValueError as exc:
		raise ValueError("VAPID_PRIVATE_KEY не является корректным ключом P-256") from exc
	numbers = private_key.public_key().public_numbers()
	return (
		VAPID_PUBLIC_KEY_PREFIX
		+ numbers.x.to_bytes(32, "big")
		+ numbers.y.to_bytes(32, "big")
	)



class Settings(BaseSettings):
	# Сервер
	app_host: str = Field(default="0.0.0.0", alias="BACKEND_HOST")
	app_port: int = Field(default=8000, alias="BACKEND_PORT")
	
	# База данных
	db_url: PostgresDsn = Field(alias="DB_URL")
	db_echo: bool = False
	db_echo_pool: bool = False
	db_max_overflow: int = 20
	db_pool_size: int = 10
	
	# JWT
	jwt_secret_key: str = Field(alias="JWT_SECRET_KEY")
	jwt_algorithm: str = Field(default="HS256", alias="JWT_ALGORITHM")
	access_token_expire_minutes: int = 15
	refresh_token_expire_days: int = 30
	
	# Refresh-токен для браузеров хранится в HttpOnly cookie, а не в JS.
	# Для API-клиентов остаётся возможность получить токен в теле ответа
	# (заголовок X-Refresh-Token-Delivery: body).
	refresh_cookie_name: str = Field(
		default="gisorders_refresh", alias="REFRESH_COOKIE_NAME"
	)
	refresh_cookie_path: str = Field(
		default="/api/v1/users", alias="REFRESH_COOKIE_PATH"
	)
	refresh_cookie_domain: str | None = Field(
		default=None, alias="REFRESH_COOKIE_DOMAIN"
	)
	refresh_cookie_samesite: str = Field(
		default="lax", alias="REFRESH_COOKIE_SAMESITE"
	)
	
	@field_validator("refresh_cookie_samesite")
	@classmethod
	def validate_refresh_cookie_samesite(cls, value: str) -> str:
		normalized = value.strip().lower()
		if normalized not in {"lax", "strict"}:
			raise ValueError("REFRESH_COOKIE_SAMESITE может быть только lax или strict")
		return normalized
	
	@field_validator("jwt_secret_key")
	@classmethod
	def validate_jwt_secret_key(cls, value: str) -> str:
		if len(value) < MIN_JWT_SECRET_LENGTH:
			raise ValueError(
				f"JWT_SECRET_KEY должен быть не короче {MIN_JWT_SECRET_LENGTH} символов"
			)
		if value.strip().lower() in INSECURE_JWT_SECRETS:
			raise ValueError("JWT_SECRET_KEY содержит небезопасное значение")
		return value
	
	@field_validator("jwt_algorithm")
	@classmethod
	def validate_jwt_algorithm(cls, value: str) -> str:
		if value != "HS256":
			raise ValueError("JWT_ALGORITHM может быть только HS256")
		return value
	
	# Загрузки
	media_root: Path = Field(default=BACKEND_ROOT / "media", alias="MEDIA_ROOT")
	media_url: str = "/media"
	max_upload_size_mb: int = Field(default=5, alias="MEDIA_MAX_UPLOAD_SIZE_MB")
	max_image_dimension: int = 1920
	# Лимит запросов на загрузку с одного пользователя и общий объём его хранилища.
	upload_rate_limit: int = 20
	upload_rate_window_seconds: int = 3600
	max_upload_bytes_per_user: int = 500 * 1024 * 1024
	# Ссылки на /media подписываются HMAC и истекают: каталог не публичен.
	media_url_ttl_seconds: int = Field(default=86400, alias="MEDIA_URL_TTL_SECONDS")
	# Если ключ не задан, используется JWT_SECRET_KEY. Ротация ключа
	# инвалидирует уже выданные ссылки до следующей подписи через API.
	media_signing_key: str = Field(default="", alias="MEDIA_SIGNING_KEY")

	@field_validator("media_url")
	@classmethod
	def validate_media_url(cls, value: str) -> str:
		normalized = "/" + value.strip("/")
		if normalized == "/":
			raise ValueError("MEDIA_URL не может быть корнем сайта")
		return normalized
	
	@field_validator("media_url_ttl_seconds")
	@classmethod
	def validate_media_url_ttl(cls, value: int) -> int:
		if value < 60:
			raise ValueError("MEDIA_URL_TTL_SECONDS должен быть не меньше 60")
		return value

	@property
	def media_signing_secret(self) -> str:
		return self.media_signing_key or self.jwt_secret_key

	# Бизнес-логика
	max_proposals_per_day: int = 3
	max_photos_per_order: int = 5
	
	# Redis: общий rate limiting и WebSocket pub/sub для нескольких воркеров.
	# Если не задан, используется in-memory fallback (один процесс).
	redis_url: str | None = Field(default=None, alias="REDIS_URL")
	
	# Логирование
	log_level: str = Field(default="INFO", alias="LOG_LEVEL")
	log_json: bool = Field(default=False, alias="LOG_JSON")
	
	# Rate limiting
	login_rate_limit: int = 10
	login_rate_window_seconds: int = 60
	register_rate_limit: int = 5
	register_rate_window_seconds: int = 3600
	forgot_password_rate_limit: int = 5
	forgot_password_rate_window_seconds: int = 3600
	refresh_rate_limit: int = 30
	refresh_rate_window_seconds: int = 60
	reset_password_rate_limit: int = 10
	reset_password_rate_window_seconds: int = 900
	verify_email_rate_limit: int = 10
	verify_email_rate_window_seconds: int = 900
	order_write_rate_limit: int = 30
	order_write_rate_window_seconds: int = 60
	message_rate_limit: int = 60
	message_rate_window_seconds: int = 60

	@field_validator(
		"login_rate_limit",
		"login_rate_window_seconds",
		"register_rate_limit",
		"register_rate_window_seconds",
		"forgot_password_rate_limit",
		"forgot_password_rate_window_seconds",
		"refresh_rate_limit",
		"refresh_rate_window_seconds",
		"reset_password_rate_limit",
		"reset_password_rate_window_seconds",
		"verify_email_rate_limit",
		"verify_email_rate_window_seconds",
		"order_write_rate_limit",
		"order_write_rate_window_seconds",
		"message_rate_limit",
		"message_rate_window_seconds",
	)
	@classmethod
	def validate_rate_limit_values(cls, value: int, info) -> int:
		if value <= 0:
			raise ValueError(f"{info.field_name.upper()} должен быть больше 0")
		return value

	# Глобальный предел размера тела HTTP-запроса в байтах. Должен вмещать
	# multipart-загрузку с запасом сверх MEDIA_MAX_UPLOAD_SIZE_MB.
	max_request_body_bytes: int = Field(
		default=10 * 1024 * 1024, alias="MAX_REQUEST_BODY_BYTES"
	)

	@field_validator("max_request_body_bytes")
	@classmethod
	def validate_max_request_body_bytes(cls, value: int) -> int:
		if value <= 0:
			raise ValueError("MAX_REQUEST_BODY_BYTES должен быть больше 0")
		return value
	
	# VAPID для Web Push уведомлений
	vapid_public_key: str | None = Field(default=None, alias="VAPID_PUBLIC_KEY")
	vapid_private_key: str | None = Field(default=None, alias="VAPID_PRIVATE_KEY")
	vapid_subject: str = Field(default="mailto:admin@gisorders.local", alias="VAPID_SUBJECT")
	
	@field_validator("vapid_public_key", "vapid_private_key", mode="before")
	@classmethod
	def normalize_vapid_key(cls, value: object) -> object:
		"""Пустая строка в окружении означает «ключ не задан», а не ключ из пробелов."""
		if isinstance(value, str):
			stripped = value.strip()
			return stripped or None
		return value

	@field_validator("vapid_subject")
	@classmethod
	def validate_vapid_subject(cls, value: str) -> str:
		normalized = value.strip()
		if not normalized.startswith(VAPID_SUBJECT_PREFIXES):
			raise ValueError(
				"VAPID_SUBJECT должен начинаться с mailto: или https://"
			)
		return normalized

	# Web Push: таймаут доставки и лимит подписок на пользователя.
	push_timeout_seconds: float = Field(default=5.0, alias="PUSH_TIMEOUT_SECONDS")
	push_max_subscriptions_per_user: int = Field(
		default=10, alias="PUSH_MAX_SUBSCRIPTIONS_PER_USER"
	)
	# Максимум получателей рассылки о новом заказе рядом на один заказ.
	push_nearby_max_recipients: int = Field(
		default=500, alias="PUSH_NEARBY_MAX_RECIPIENTS"
	)
	# Разрешённые хосты push-сервисов. Запись "*." соответствует только
	# поддоменам, обычная запись — точному хосту и его поддоменам.
	push_allowed_hosts: list[str] = Field(
		default_factory=lambda: [
			"fcm.googleapis.com",
			"*.google.com",
			"updates.push.services.mozilla.com",
			"*.push.apple.com",
			"web.push.apple.com",
			"*.notify.windows.com",
		],
		alias="PUSH_ALLOWED_HOSTS",
	)
	
	@field_validator("push_timeout_seconds")
	@classmethod
	def validate_push_timeout(cls, value: float) -> float:
		if value <= 0 or value > 30:
			raise ValueError("PUSH_TIMEOUT_SECONDS должен быть больше 0 и не больше 30")
		return value
	
	@field_validator("push_max_subscriptions_per_user")
	@classmethod
	def validate_push_max_subscriptions(cls, value: int) -> int:
		if value <= 0:
			raise ValueError("PUSH_MAX_SUBSCRIPTIONS_PER_USER должен быть больше 0")
		return value

	@field_validator("push_nearby_max_recipients")
	@classmethod
	def validate_push_nearby_max_recipients(cls, value: int) -> int:
		if value <= 0:
			raise ValueError("PUSH_NEARBY_MAX_RECIPIENTS должен быть больше 0")
		return value
	
	@model_validator(mode="after")
	def validate_vapid_keys(self) -> "Settings":
		public_key = self.vapid_public_key
		private_key = self.vapid_private_key
		if (public_key is None) != (private_key is None):
			raise ValueError(
				"VAPID_PUBLIC_KEY и VAPID_PRIVATE_KEY должны быть заданы вместе"
			)
		if public_key is None or private_key is None:
			return self

		private_bytes = _decode_base64url(private_key, "VAPID_PRIVATE_KEY")
		if len(private_bytes) != VAPID_PRIVATE_KEY_BYTES:
			raise ValueError(
				f"VAPID_PRIVATE_KEY должен декодироваться в {VAPID_PRIVATE_KEY_BYTES} байт"
			)
		public_bytes = _decode_base64url(public_key, "VAPID_PUBLIC_KEY")
		if (
			len(public_bytes) != VAPID_PUBLIC_KEY_BYTES
			or not public_bytes.startswith(VAPID_PUBLIC_KEY_PREFIX)
		):
			raise ValueError(
				"VAPID_PUBLIC_KEY должен быть несжатым ключом P-256 "
				f"({VAPID_PUBLIC_KEY_BYTES} байт, начиная с 0x04)"
			)
		if _derive_vapid_public_key(private_bytes) != public_bytes:
			raise ValueError("VAPID_PUBLIC_KEY не соответствует VAPID_PRIVATE_KEY")
		return self
	
	# WebSocket: сколько ждать кадр авторизации после подключения
	ws_auth_timeout_seconds: float = Field(
		default=10.0, alias="WS_AUTH_TIMEOUT_SECONDS"
	)
	# Максимальный размер входящего кадра и частота событий одного соединения.
	ws_max_message_bytes: int = Field(default=4096, alias="WS_MAX_MESSAGE_BYTES")
	ws_event_rate_limit: int = Field(default=60, alias="WS_EVENT_RATE_LIMIT")
	ws_event_rate_window_seconds: int = Field(
		default=10, alias="WS_EVENT_RATE_WINDOW_SECONDS"
	)
	# Сколько можно не присылать ни одного кадра до закрытия соединения.
	# Клиент шлёт ping каждые 25 секунд, поэтому 90 секунд дают запас на сбои.
	ws_idle_timeout_seconds: float = Field(
		default=90.0, alias="WS_IDLE_TIMEOUT_SECONDS"
	)

	@field_validator(
		"ws_auth_timeout_seconds",
		"ws_idle_timeout_seconds",
	)
	@classmethod
	def validate_ws_timeout(cls, value: float, info) -> float:
		if value <= 0:
			raise ValueError(f"{info.field_name.upper()} должен быть больше 0")
		return value

	@field_validator(
		"ws_max_message_bytes",
		"ws_event_rate_limit",
		"ws_event_rate_window_seconds",
	)
	@classmethod
	def validate_ws_limit(cls, value: int, info) -> int:
		if value <= 0:
			raise ValueError(f"{info.field_name.upper()} должен быть больше 0")
		return value
	
	# CORS
	# API аутентифицируется Bearer-токеном, поэтому credentialed-запросы не нужны:
	# wildcard-origin вместе с allow_credentials=True небезопасен.
	cors_origins: list[str] = ["*"]
	cors_allow_credentials: bool = False
	
	# Окружение приложения. В production wildcard-origin запрещён.
	app_env: str = Field(default="development", alias="APP_ENV")

	@property
	def is_production(self) -> bool:
		return self.app_env.strip().lower() in {"production", "prod"}

	@model_validator(mode="after")
	def validate_production_cors(self) -> "Settings":
		if self.is_production:
			if "*" in self.cors_origins:
				raise ValueError(
					"CORS_ORIGINS не может содержать \"*\" в production: "
					"укажите явный список источников"
				)
			if not self.cors_origins:
				raise ValueError(
					"CORS_ORIGINS должен быть непустым списком в production"
				)
		return self

	# Настройки чтения переменных окружения
	model_config = SettingsConfigDict(
		env_file=PROJECT_ROOT / ".env",
		env_file_encoding="utf-8",
		case_sensitive=False,
		extra="ignore",
	)
	
	@property
	def db_naming_convention(self) -> dict[str, str]:
		return {
			"ix": "ix_%(column_0_label)s",
			"uq": "uq_%(table_name)s_%(column_0_N_name)s",
			"ck": "ck_%(table_name)s_%(constraint_name)s",
			"fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
			"pk": "pk_%(table_name)s",
		}


@lru_cache
def get_settings() -> Settings:
	return Settings()


def api_doc_urls(is_production: bool) -> dict[str, str | None]:
	"""URL-ы интерактивной документации API.

	В production документация полностью отключена: маршрутов /docs, /redoc
	и /openapi.json не существует, а не просто скрыто их содержимое.
	"""
	if is_production:
		return {"docs_url": None, "redoc_url": None, "openapi_url": None}
	return {
		"docs_url": "/docs",
		"redoc_url": "/redoc",
		"openapi_url": "/openapi.json",
	}


settings = get_settings()
