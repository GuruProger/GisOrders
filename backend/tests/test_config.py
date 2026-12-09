import pytest
from pydantic import ValidationError

from core.config import Settings

DB_URL = "postgresql+asyncpg://user:password@localhost:5432/test"


@pytest.mark.parametrize("secret", [
	"",
	"key",
	"secret",
	"changeme",
	"short-secret",
	"change-me-use-a-random-64-character-secret-value",
])
def test_insecure_jwt_secret_is_rejected(secret):
	"""Слабый или дефолтный ключ подписи не должен проходить валидацию настроек."""
	with pytest.raises(ValidationError):
		Settings(DB_URL=DB_URL, JWT_SECRET_KEY=secret)


def test_long_jwt_secret_is_accepted():
	secret = "x" * 32
	assert Settings(DB_URL=DB_URL, JWT_SECRET_KEY=secret).jwt_secret_key == secret


def test_redis_url_is_optional():
	settings = Settings(DB_URL=DB_URL, JWT_SECRET_KEY="x" * 32)
	assert settings.redis_url is None


def test_redis_url_is_read_from_environment_alias():
	settings = Settings(
		DB_URL=DB_URL,
		JWT_SECRET_KEY="x" * 32,
		REDIS_URL="redis://localhost:6379/0",
	)
	assert settings.redis_url == "redis://localhost:6379/0"


@pytest.mark.parametrize("algorithm", ["HS384", "RS256", "none", ""])
def test_jwt_algorithm_must_be_hs256(algorithm):
	"""Проверка JWT не должна принимать алгоритмы вне allowlist."""
	with pytest.raises(ValidationError):
		Settings(
			DB_URL=DB_URL,
			JWT_SECRET_KEY="x" * 32,
			JWT_ALGORITHM=algorithm,
		)


def test_jwt_algorithm_defaults_to_hs256():
	settings = Settings(DB_URL=DB_URL, JWT_SECRET_KEY="x" * 32)
	assert settings.jwt_algorithm == "HS256"


def test_push_settings_defaults():
	settings = Settings(DB_URL=DB_URL, JWT_SECRET_KEY="x" * 32)
	assert settings.push_timeout_seconds == 5.0
	assert settings.push_max_subscriptions_per_user == 10
	assert "fcm.googleapis.com" in settings.push_allowed_hosts


@pytest.mark.parametrize("timeout", [0, -1, 30.1])
def test_push_timeout_must_be_bounded(timeout):
	with pytest.raises(ValidationError):
		Settings(
			DB_URL=DB_URL,
			JWT_SECRET_KEY="x" * 32,
			PUSH_TIMEOUT_SECONDS=timeout,
		)


def test_push_max_subscriptions_must_be_positive():
	with pytest.raises(ValidationError):
		Settings(
			DB_URL=DB_URL,
			JWT_SECRET_KEY="x" * 32,
			PUSH_MAX_SUBSCRIPTIONS_PER_USER=0,
		)


def test_production_rejects_wildcard_cors_origins():
	"""В production wildcard-origin запрещён: он открывает API любому сайту."""
	with pytest.raises(ValidationError):
		Settings(
			DB_URL=DB_URL,
			JWT_SECRET_KEY="x" * 32,
			APP_ENV="production",
			cors_origins=["*"],
		)


def test_production_rejects_empty_cors_origins():
	with pytest.raises(ValidationError):
		Settings(
			DB_URL=DB_URL,
			JWT_SECRET_KEY="x" * 32,
			APP_ENV="production",
			cors_origins=[],
		)


def test_production_accepts_explicit_cors_origins():
	settings = Settings(
		DB_URL=DB_URL,
		JWT_SECRET_KEY="x" * 32,
		APP_ENV="production",
		cors_origins=["https://app.example.com"],
	)
	assert settings.cors_origins == ["https://app.example.com"]


def test_development_allows_wildcard_cors_origins():
	settings = Settings(
		DB_URL=DB_URL,
		JWT_SECRET_KEY="x" * 32,
		cors_origins=["*"],
	)
	assert settings.app_env == "development"
	assert settings.cors_origins == ["*"]


def test_upload_and_photo_limits_defaults():
	settings = Settings(DB_URL=DB_URL, JWT_SECRET_KEY="x" * 32)
	assert settings.upload_rate_limit == 20
	assert settings.upload_rate_window_seconds == 3600
	assert settings.max_upload_bytes_per_user == 500 * 1024 * 1024
	assert settings.max_photos_per_order == 5
