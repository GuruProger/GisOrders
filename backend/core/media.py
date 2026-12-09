"""Подписанные ссылки на файлы в /media.

Имена файлов — случайные UUID, но сам каталог не должен быть публичным:
ссылка содержит срок действия (`exp`) и HMAC-подпись (`sig`). Клиент получает
подписанный URL в ответе API; в БД хранится канонический путь без query.
"""

import hashlib
import hmac
import time
from urllib.parse import parse_qs, urlsplit

from starlette.responses import PlainTextResponse
from starlette.staticfiles import StaticFiles

from core.config import settings

MEDIA_SIGNATURE_CONTEXT = b"media:"
INVALID_MEDIA_LINK_MESSAGE = "Ссылка недействительна или истекла"
MEDIA_CACHE_CONTROL = "private, max-age=300"


def canonical_media_url(url: str) -> str:
	"""Убирает query/fragment у ссылки на наш /media; чужие URL не трогает."""
	prefix = f"{settings.media_url}/"
	if url.startswith(prefix):
		return urlsplit(url).path
	return url


def _signature(path: str, expires: str) -> str:
	key = MEDIA_SIGNATURE_CONTEXT + settings.media_signing_secret.encode()
	message = f"{path}:{expires}".encode()
	return hmac.new(key, message, hashlib.sha256).hexdigest()


def sign_media_url(
	url: str,
	*,
	ttl_seconds: int | None = None,
	now: int | None = None,
) -> str:
	"""Возвращает подписанную ссылку с единым `exp` для всего вызова."""
	canonical = canonical_media_url(url)
	if not canonical.startswith(f"{settings.media_url}/"):
		return url
	
	ttl = settings.media_url_ttl_seconds if ttl_seconds is None else ttl_seconds
	expires = str(int(time.time() if now is None else now) + ttl)
	signature = _signature(canonical, expires)
	return f"{canonical}?exp={expires}&sig={signature}"


def verify_media_signature(
	path: str,
	expires: str,
	signature: str,
	*,
	now: int | None = None,
) -> bool:
	"""Проверяет, что подпись валидна и срок действия ещё не истёк."""
	try:
		expires_at = int(expires)
	except (TypeError, ValueError):
		return False
	
	current = int(time.time() if now is None else now)
	if expires_at <= current:
		return False
	
	if not isinstance(signature, str) or len(signature) != 64:
		return False
	try:
		provided = bytes.fromhex(signature)
		expected = bytes.fromhex(_signature(path, expires))
	except ValueError:
		return False
	
	return hmac.compare_digest(provided, expected)


class SignedStaticFiles(StaticFiles):
	"""StaticFiles, который отдаёт файл только по валидной подписи."""
	
	async def get_response(self, path: str, scope):
		query_string = scope.get("query_string", b"")
		query = parse_qs(query_string.decode("latin-1"))
		expires = (query.get("exp") or [None])[0]
		signature = (query.get("sig") or [None])[0]
		media_path = f"{settings.media_url}/{path}"
		
		if (
			expires is None
			or signature is None
			or not verify_media_signature(media_path, expires, signature)
		):
			return PlainTextResponse(
				INVALID_MEDIA_LINK_MESSAGE,
				status_code=403,
			)
		
		response = await super().get_response(path, scope)
		response.headers["Cache-Control"] = MEDIA_CACHE_CONTROL
		return response
