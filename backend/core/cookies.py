"""Refresh-токен в HttpOnly cookie.

Браузер не должен хранить refresh-токен в JS-доступном хранилище, поэтому
сервер выдаёт его как HttpOnly cookie. API-клиенты могут по-прежнему получить
токен в теле ответа (см. ``X-Refresh-Token-Delivery: body``).
"""

from fastapi import Request, Response

from core.config import settings


def set_refresh_cookie(response: Response, request: Request, token: str) -> None:
	"""Выставляет refresh-токен в HttpOnly cookie."""
	response.set_cookie(
		key=settings.refresh_cookie_name,
		value=token,
		max_age=settings.refresh_token_expire_days * 86400,
		httponly=True,
		secure=request.url.scheme == "https",
		samesite=settings.refresh_cookie_samesite,
		path=settings.refresh_cookie_path,
		domain=settings.refresh_cookie_domain or None,
	)


def clear_refresh_cookie(response: Response) -> None:
	"""Удаляет refresh-cookie (выход, истёкшая или отозванная сессия)."""
	response.delete_cookie(
		key=settings.refresh_cookie_name,
		path=settings.refresh_cookie_path,
		domain=settings.refresh_cookie_domain or None,
	)


def read_refresh_cookie(request: Request) -> str | None:
	"""Возвращает значение refresh-cookie или ``None``."""
	return request.cookies.get(settings.refresh_cookie_name)
