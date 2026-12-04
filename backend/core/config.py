from functools import lru_cache
from pathlib import Path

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
	jwt_algorithm: str = "HS256"
	access_token_expire_minutes: int = 15
	refresh_token_expire_days: int = 30
	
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
	
	# Загрузки
	media_root: Path = Field(default=BACKEND_ROOT / "media", alias="MEDIA_ROOT")
	media_url: str = "/media"
	max_upload_size_mb: int = Field(default=5, alias="MEDIA_MAX_UPLOAD_SIZE_MB")
	max_image_dimension: int = 1920
	
	@field_validator("media_url")
	@classmethod
	def validate_media_url(cls, value: str) -> str:
		normalized = "/" + value.strip("/")
		if normalized == "/":
			raise ValueError("MEDIA_URL не может быть корнем сайта")
		return normalized
	
	# Бизнес-логика
	max_proposals_per_day: int = 3
	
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
	
	# VAPID для Web Push уведомлений
	vapid_public_key: str | None = Field(default=None, alias="VAPID_PUBLIC_KEY")
	vapid_private_key: str | None = Field(default=None, alias="VAPID_PRIVATE_KEY")
	vapid_subject: str = Field(default="mailto:admin@gisorders.local", alias="VAPID_SUBJECT")
	
	@model_validator(mode="after")
	def validate_vapid_keys(self) -> "Settings":
		if (self.vapid_public_key is None) != (self.vapid_private_key is None):
			raise ValueError(
				"VAPID_PUBLIC_KEY и VAPID_PRIVATE_KEY должны быть заданы вместе"
			)
		return self
	
	# WebSocket: сколько ждать кадр авторизации после подключения
	ws_auth_timeout_seconds: float = 10.0
	
	# CORS
	# API аутентифицируется Bearer-токеном, поэтому credentialed-запросы не нужны:
	# wildcard-origin вместе с allow_credentials=True небезопасен.
	cors_origins: list[str] = ["*"]
	cors_allow_credentials: bool = False
	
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


settings = get_settings()