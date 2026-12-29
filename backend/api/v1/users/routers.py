import datetime
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import create_access_token, get_password_hash, verify_password
from core.config import settings
from core.cookies import clear_refresh_cookie, read_refresh_cookie, set_refresh_cookie
from core.database import db_helper
from core.errors import (
	AuthenticationError,
	BusinessRuleError,
	ForbiddenError,
	NotFoundError,
)
from core.rate_limit import build_rate_limiter, enforce_rate_limit, rate_limit_key
from core.security import get_current_active_user

from ..admin.audit import AdminAuditAction, record_admin_action
from .models import User
from .schemas import (
	AutoSearchResponse,
	AutoSearchUpdate,
	DeleteAccountRequest,
	ForgotPasswordRequest,
	ForgotPasswordResponse,
	LoginRequest,
	PasswordChangeRequest,
	PushSubscriptionCreate,
	PushSubscriptionResponse,
	RefreshRequest,
	ResetPasswordRequest,
	Token,
	UserAdminUpdate,
	UserCreate,
	UserListResponse,
	UserPublicResponse,
	UserResponse,
	UserUpdate,
	VerifyEmailRequest,
)
from .services import (
	AutoSearchService,
	PushSubscriptionService,
	RefreshTokenService,
	UserService,
)

router = APIRouter(prefix="/users", tags=["users"])

login_limiter = build_rate_limiter(
	limit=settings.login_rate_limit,
	window_seconds=settings.login_rate_window_seconds,
)
register_limiter = build_rate_limiter(
	limit=settings.register_rate_limit,
	window_seconds=settings.register_rate_window_seconds,
)
forgot_password_limiter = build_rate_limiter(
	limit=settings.forgot_password_rate_limit,
	window_seconds=settings.forgot_password_rate_window_seconds,
)
refresh_limiter = build_rate_limiter(
	limit=settings.refresh_rate_limit,
	window_seconds=settings.refresh_rate_window_seconds,
)
reset_password_limiter = build_rate_limiter(
	limit=settings.reset_password_rate_limit,
	window_seconds=settings.reset_password_rate_window_seconds,
)
verify_email_limiter = build_rate_limiter(
	limit=settings.verify_email_rate_limit,
	window_seconds=settings.verify_email_rate_window_seconds,
)

# registerPush вызывается при каждом монтировании/перезагрузке UI и
# идемпотентен, поэтому лимит с запасом: 60/час, а не 10/час.
push_subscribe_limiter = build_rate_limiter(
	limit=60,
	window_seconds=3600,
)

auto_search_limiter = build_rate_limiter(
	limit=30,
	window_seconds=3600,
)


@router.post(
	"/register",
	response_model=UserResponse,
	summary="Регистрация нового пользователя",
	description="Создание нового аккаунта пользователя"
)
async def register(
		user_data: UserCreate,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
):
	await enforce_rate_limit(register_limiter, rate_limit_key(request, "register"))
	user = await UserService.create_user(session, user_data)
	# Коммитим до ответа: иначе немедленный вход/повторная регистрация
	# могут прийти раньше, чем dependency закроет сессию.
	await session.commit()
	return user


def _token_response(
	user: User,
	refresh_token: str,
	include_refresh_token: bool,
) -> dict:
	access_token = create_access_token(
		data={"user_id": user.id},
		expires_delta=datetime.timedelta(minutes=settings.access_token_expire_minutes),
	)
	
	data = {
		"access_token": access_token,
		"token_type": "bearer",
		"user": user,
	}
	if include_refresh_token:
		data["refresh_token"] = refresh_token
	return data


def _wants_refresh_in_body(request: Request) -> bool:
	"""API-клиенты запрашивают токен в теле явным заголовком.

	Браузерный клиент по умолчанию получает refresh-токен только в HttpOnly
	cookie, поэтому JS не может его прочитать.
	"""
	value = request.headers.get("X-Refresh-Token-Delivery")
	return value is not None and value.strip().lower() == "body"


def _origin_allowed(request: Request) -> bool:
	"""CSRF-проверка для запросов с cookie.

	Проверяем ``Origin`` только для cookie-источника и только когда задан
	явный allowlist CORS. Запросы без ``Origin`` (curl, API-клиенты) не
	блокируются. Wildcard ``"*"`` в любом месте списка (как в Starlette)
	означает разрешение любого источника.
	"""
	if "*" in settings.cors_origins:
		return True
	origin = request.headers.get("origin")
	if origin is None:
		return True
	normalized = origin.rstrip("/").lower()
	allowed = {value.rstrip("/").lower() for value in settings.cors_origins}
	return normalized in allowed


def _resolve_refresh_token(
	request: Request,
	data: RefreshRequest | None,
) -> tuple[str | None, bool]:
	"""Возвращает (токен, пришёл_ли_из_cookie).

	Тело запроса имеет приоритет ради обратной совместимости API-клиентов,
	затем используется HttpOnly cookie.
	"""
	body_token = data.refresh_token if data is not None else None
	if body_token:
		return body_token, False
	cookie_token = read_refresh_cookie(request)
	if cookie_token:
		return cookie_token, True
	return None, False


async def _create_login_response(
	session: AsyncSession,
	email: str,
	password: str,
) -> tuple[User, str]:
	user = await UserService.authenticate_user(session, email, password)
	
	if not user:
		raise AuthenticationError(
			"Неверный email или пароль",
			code="invalid_credentials",
		)
	
	if not user.is_active:
		raise ForbiddenError(
			"Аккаунт заблокирован",
			code="user_blocked",
			resource="user",
			resource_id=user.id,
		)
	
	refresh_token = await RefreshTokenService.issue(session, user.id)
	# Коммитим до ответа: следующий запрос клиента (refresh/logout) может
	# прийти раньше, чем dependency закроет сессию и закоммитит транзакцию.
	await session.commit()
	return user, refresh_token


@router.post(
	"/login",
	response_model=Token,
	response_model_exclude_unset=True,
	summary="Вход через форму (OAuth2)",
	description="Стандартный вход для Swagger и OAuth2 клиентов"
)
async def login_form(
		request: Request,
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		form_data: OAuth2PasswordRequestForm = Depends(),
):
	"""
	Принимает данные как form-data (username/password).
	"""
	await enforce_rate_limit(
		login_limiter,
		rate_limit_key(request, "login", form_data.username),
	)
	user, refresh_token = await _create_login_response(
		session, form_data.username, form_data.password
	)
	set_refresh_cookie(response, request, refresh_token)
	return _token_response(
		user,
		refresh_token,
		include_refresh_token=_wants_refresh_in_body(request),
	)


@router.post(
	"/login/json",
	response_model=Token,
	response_model_exclude_unset=True,
	summary="Вход через JSON",
	description="Вход для клиентов, отправляющих JSON"
)
async def login_json(
		login_data: LoginRequest,
		request: Request,
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
):
	"""
	Принимает данные как JSON объект.
	"""
	await enforce_rate_limit(
		login_limiter,
		rate_limit_key(request, "login", str(login_data.email)),
	)
	user, refresh_token = await _create_login_response(
		session, str(login_data.email), login_data.password
	)
	set_refresh_cookie(response, request, refresh_token)
	return _token_response(
		user,
		refresh_token,
		include_refresh_token=_wants_refresh_in_body(request),
	)


@router.post(
	"/refresh",
	response_model=Token,
	response_model_exclude_unset=True,
	summary="Обновление access-токена",
	description=(
		"Обменивает refresh-токен на новую пару токенов (ротация). "
		"Токен берётся из тела запроса или из HttpOnly cookie."
	)
)
async def refresh_token(
		request: Request,
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		data: RefreshRequest | None = None,
):
	await enforce_rate_limit(refresh_limiter, rate_limit_key(request, "refresh"))
	raw_token, from_cookie = _resolve_refresh_token(request, data)
	if raw_token is None:
		raise AuthenticationError(
			"Refresh-токен не передан",
			code="refresh_token_missing",
		)
	if from_cookie and not _origin_allowed(request):
		raise ForbiddenError(
			"Origin не разрешён",
			code="origin_not_allowed",
		)
	
	user, new_refresh_token = await RefreshTokenService.rotate(session, raw_token)
	await session.commit()
	set_refresh_cookie(response, request, new_refresh_token)
	return _token_response(
		user,
		new_refresh_token,
		include_refresh_token=_wants_refresh_in_body(request),
	)


@router.post(
	"/logout",
	status_code=status.HTTP_204_NO_CONTENT,
	summary="Выход",
	description=(
		"Отзывает refresh-токен текущей сессии (из тела или HttpOnly cookie) "
		"и всегда удаляет cookie."
	)
)
async def logout(
		request: Request,
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		data: RefreshRequest | None = None,
):
	raw_token, from_cookie = _resolve_refresh_token(request, data)
	if raw_token is not None:
		if from_cookie and not _origin_allowed(request):
			raise ForbiddenError(
				"Origin не разрешён",
				code="origin_not_allowed",
			)
		# Неизвестный или уже отозванный токен игнорируется: выход идемпотентен.
		await RefreshTokenService.revoke(session, raw_token)
		await session.commit()
	clear_refresh_cookie(response)


@router.post(
	"/forgot-password",
	response_model=ForgotPasswordResponse,
	summary="Сброс пароля: запросить токен",
	description=(
		"Если пользователь с таким email существует, генерирует токен сброса пароля "
		"и передаёт его в сервис доставки (email-доставка пока не реализована). "
		"Не раскрывает, зарегистрирован ли email."
	),
)
async def forgot_password(
		data: ForgotPasswordRequest,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
):
	await enforce_rate_limit(
		forgot_password_limiter,
		rate_limit_key(request, "forgot_password", str(data.email)),
	)
	user = await UserService.get_user_by_email(session, str(data.email))
	if user:
		token = await UserService.create_password_reset_token(session, user)
		RefreshTokenService.send_password_reset_email(str(data.email), token)
		await session.commit()
	return ForgotPasswordResponse(
		detail="Если email существует, инструкции по сбросу пароля отправлены на указанный адрес"
	)


@router.post(
	"/reset-password",
	status_code=status.HTTP_200_OK,
	summary="Сброс пароля: установить новый пароль",
	description=(
		"Проверяет токен сброса пароля, устанавливает новый пароль, "
		"инвалидирует токен и отзывает все refresh-токены пользователя."
	),
)
async def reset_password(
		request: Request,
		data: ResetPasswordRequest,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
):
	await enforce_rate_limit(
		reset_password_limiter,
		rate_limit_key(request, "reset_password"),
	)
	user = await UserService.verify_password_reset_token(session, data.token)
	if user is None:
		raise AuthenticationError(
			"Недействительный или истёкший токен сброса пароля",
			code="password_reset_token_invalid",
		)
	user.hashed_password = get_password_hash(data.new_password)
	await UserService.consume_password_reset_token(session, user)
	# Смена пароля отменяет все существующие сессии пользователя.
	await RefreshTokenService.revoke_all_for_user(session, user.id)
	await session.commit()
	return {"detail": "Пароль успешно изменён"}


@router.post(
	"/verify-email",
	status_code=status.HTTP_200_OK,
	summary="Подтверждение email",
	description="Проверяет токен верификации и подтверждает email пользователя",
)
async def verify_email(
		request: Request,
		data: VerifyEmailRequest,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
):
	await enforce_rate_limit(
		verify_email_limiter,
		rate_limit_key(request, "verify_email"),
	)
	user = await UserService.verify_email_verification_token(session, data.token)
	if user is None:
		raise AuthenticationError(
			"Недействительный или истёкший токен подтверждения email",
			code="email_verification_token_invalid",
		)
	await UserService.confirm_email(session, user)
	await session.commit()
	return {"detail": "Email успешно подтверждён"}


@router.get(
	"/me",
	response_model=UserResponse,
	summary="Информация о текущем пользователе",
	description="Получение информации о текущем аутентифицированном пользователе"
)
async def get_current_user_info(
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	return current_user


@router.patch(
	"/me",
	response_model=UserResponse,
	summary="Обновление данных пользователя",
	description=(
		"Частичное обновление данных текущего пользователя. "
		"Смена email требует текущий пароль и отзывает все refresh-токены."
	)
)
async def update_current_user(
		update_data: UserUpdate,
		current_user: Annotated[User, Depends(get_current_active_user)],
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
):
	# Преобразуем Pydantic модель в dict, исключая None значения
	update_dict = update_data.model_dump(exclude_unset=True)
	
	# Пароль подтверждения не является полем пользователя
	current_password = update_dict.pop("current_password", None)
	
	# Удаляем поля, которые нельзя обновлять через этот эндпоинт
	restricted_fields = ['id', 'is_admin', 'hashed_password']
	for field in restricted_fields:
		update_dict.pop(field, None)
	
	email_changed = "email" in update_dict and update_dict["email"] != current_user.email
	if email_changed:
		if not current_password:
			raise AuthenticationError(
				"Для смены email требуется текущий пароль",
				code="password_required",
			)
		if not verify_password(current_password, str(current_user.hashed_password)):
			raise AuthenticationError(
				"Неверный пароль",
				code="invalid_password",
			)
	
	user = await UserService.update_user(session, current_user.id, update_dict)
	
	if email_changed:
		# Смена email — чувствительное действие: завершаем все прочие сессии.
		await RefreshTokenService.revoke_all_for_user(session, user.id)
	
	await session.commit()
	return user


@router.post(
	"/me/password",
	status_code=status.HTTP_204_NO_CONTENT,
	summary="Смена пароля",
	description=(
		"Меняет пароль текущего пользователя и отзывает все refresh-токены. "
		"Ранее выданные access-токены действуют до истечения их короткого срока."
	),
)
async def change_password(
		data: PasswordChangeRequest,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await UserService.change_password(
		session,
		current_user.id,
		data.current_password,
		data.new_password,
	)
	await session.commit()


@router.delete(
	"/me",
	status_code=status.HTTP_204_NO_CONTENT,
	summary="Удаление текущего пользователя",
	description="Удаление собственного аккаунта. Требуется текущий пароль в теле запроса."
)
async def delete_current_user(
		data: DeleteAccountRequest,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	if not verify_password(data.current_password, str(current_user.hashed_password)):
		raise AuthenticationError(
			"Неверный пароль",
			code="invalid_password",
		)
	await UserService.delete_user(session, current_user.id)
	await session.commit()


@router.get(
	"/me/auto-search",
	response_model=Optional[AutoSearchResponse],
	summary="Настройки авто-поиска заказов",
	description=(
		"Возвращает настройки автоматического поиска заказов рядом с пользователем "
		"или null, если они ещё не заданы."
	)
)
async def get_auto_search(
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	return await AutoSearchService.get_for_user(session, current_user.id)


@router.put(
	"/me/auto-search",
	response_model=AutoSearchResponse,
	summary="Обновление настроек авто-поиска заказов",
	description=(
		"Создаёт или обновляет координаты и радиус поиска заказов рядом "
		"и включает авто-поиск."
	)
)
async def update_auto_search(
		data: AutoSearchUpdate,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		auto_search_limiter,
		rate_limit_key(request, "auto_search", str(current_user.id)),
	)
	subscription = await AutoSearchService.upsert(
		session,
		current_user.id,
		data.lat,
		data.lon,
		data.radius_km,
	)
	await session.commit()
	return subscription


@router.delete(
	"/me/auto-search",
	status_code=status.HTTP_204_NO_CONTENT,
	summary="Отключение авто-поиска заказов",
	description="Удаляет настройки автоматического поиска заказов (идемпотентно)."
)
async def delete_auto_search(
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await AutoSearchService.delete_for_user(session, current_user.id)
	await session.commit()


@router.delete(
	"/{user_id}",
	status_code=status.HTTP_204_NO_CONTENT,
	summary="Удаление пользователя",
	description="Удаление пользователя по идентификатору (только для админов)"
)
async def delete_user(
		user_id: int,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	# Проверяем, что текущий пользователь - администратор
	if not current_user.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для выполнения этой операции",
			code="admin_required",
			resource="user",
			resource_id=user_id,
		)
	
	# Не позволяем пользователю удалить самого себя
	if current_user.id == user_id:
		raise BusinessRuleError(
			"Нельзя удалить собственный аккаунт",
			code="self_deletion_forbidden",
			resource="user",
			resource_id=user_id,
		)
	
	target = await UserService.get_user_by_id(session, user_id)
	target_label = target.username if target is not None else None
	await UserService.delete_user(session, user_id)
	await record_admin_action(
		session,
		actor=current_user,
		action=AdminAuditAction.USER_DELETE,
		target_type="user",
		target_id=user_id,
		target_label=target_label,
		request=request,
	)
	# Коммитим до ответа: админка сразу перезапрашивает список пользователей
	# и должна увидеть и удаление, и запись аудита.
	await session.commit()


@router.post(
	"/{user_id}/block",
	response_model=UserResponse,
	summary="Блокировка пользователя",
	description="Запрещает вход и использование API (только для админов)"
)
async def block_user(
		user_id: int,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	target = await UserService.get_user_by_id(session, user_id)
	was_active = target.is_active if target is not None else True
	user = await _set_user_active(session, current_user, user_id, False)
	await record_admin_action(
		session,
		actor=current_user,
		action=AdminAuditAction.USER_BLOCK,
		target_type="user",
		target_id=user.id,
		target_label=user.username,
		changes={
			"is_active": {
				"from": was_active,
				"to": user.is_active,
			}
		},
		request=request,
	)
	# Коммитим до ответа: админка сразу перезапрашивает список пользователей
	# и должна увидеть новый статус и запись аудита.
	await session.commit()
	return user


@router.post(
	"/{user_id}/unblock",
	response_model=UserResponse,
	summary="Разблокировка пользователя",
	description="Возвращает пользователю доступ к API (только для админов)"
)
async def unblock_user(
		user_id: int,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	target = await UserService.get_user_by_id(session, user_id)
	was_active = target.is_active if target is not None else False
	user = await _set_user_active(session, current_user, user_id, True)
	await record_admin_action(
		session,
		actor=current_user,
		action=AdminAuditAction.USER_UNBLOCK,
		target_type="user",
		target_id=user.id,
		target_label=user.username,
		changes={
			"is_active": {
				"from": was_active,
				"to": user.is_active,
			}
		},
		request=request,
	)
	# Коммитим до ответа: админка сразу перезапрашивает список пользователей
	# и должна увидеть новый статус и запись аудита.
	await session.commit()
	return user


async def _set_user_active(
		session: AsyncSession,
		admin: User,
		user_id: int,
		is_active: bool,
) -> User:
	if not admin.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для выполнения этой операции",
			code="admin_required",
			resource="user",
			resource_id=user_id,
		)
	
	if admin.id == user_id:
		raise BusinessRuleError(
			"Нельзя изменить статус собственного аккаунта",
			code="self_block_forbidden",
			resource="user",
			resource_id=user_id,
		)
	
	return await UserService.set_active(session, user_id, is_active)


@router.get(
	"/",
	response_model=UserListResponse,
	summary="Список пользователей",
	description="Получение списка пользователей с пагинацией и фильтрами (только для админов)"
)
async def get_users(
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
		page: int = Query(1, ge=1, description="Номер страницы"),
		per_page: int = Query(20, ge=1, le=100, description="Количество элементов на странице"),
		search: Optional[str] = Query(None, max_length=200, description="Поиск по имени и email"),
		is_active: Optional[bool] = Query(None, description="Фильтр по активности"),
		is_admin: Optional[bool] = Query(None, description="Фильтр по флагу администратора"),
):
	if not current_user.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для просмотра списка пользователей",
			code="admin_required",
			resource="user",
		)

	total, users = await UserService.get_users(
		session,
		page=page,
		per_page=per_page,
		search=search,
		is_active=is_active,
		is_admin=is_admin,
	)
	response.headers["X-Total-Count"] = str(total)
	return UserListResponse(users=users, total=total)


@router.get(
	"/{user_id}",
	summary="Получение пользователя по ID",
	description="Получение информации о пользователе по его идентификатору"
)
async def get_user_by_id(
		user_id: int,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	user = await UserService.get_user_by_id(session, user_id)
	if not user:
		raise NotFoundError(
			"Пользователь не найден",
			resource="user",
			resource_id=user_id,
		)
	
	# Сам пользователь или админ могут посмотреть данные UserResponse
	if current_user.id == user.id or current_user.is_admin:
		return UserResponse.model_validate(user)
	
	# Посторонние получают ограниченную информацию о пользователе
	return UserPublicResponse.model_validate(user)


@router.patch(
	"/{user_id}",
	response_model=UserResponse,
	summary="Обновление пользователя",
	description="Обновление данных пользователя админом (включая is_admin/is_active)"
)
async def update_user_admin(
		user_id: int,
		update_data: UserAdminUpdate,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	if not current_user.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для обновления пользователя",
			code="admin_required",
			resource="user",
			resource_id=user_id,
		)

	if current_user.id == user_id:
		raise BusinessRuleError(
			"Нельзя изменить собственный аккаунт через этот эндпоинт",
			code="self_update_forbidden",
			resource="user",
			resource_id=user_id,
		)

	update_dict = update_data.model_dump(exclude_unset=True)
	before = await UserService.get_user_by_id(session, user_id)
	old_is_admin = before.is_admin if before is not None else None
	old_is_active = before.is_active if before is not None else None

	user = await UserService.update_user_admin(session, user_id, update_dict)

	effective = {key: value for key, value in update_dict.items() if value is not None}
	action = AdminAuditAction.USER_UPDATE
	if "is_admin" in effective and old_is_admin is not None and user.is_admin != old_is_admin:
		action = (
			AdminAuditAction.USER_GRANT_ADMIN
			if user.is_admin
			else AdminAuditAction.USER_REVOKE_ADMIN
		)
	elif "is_active" in effective and old_is_active is not None and user.is_active != old_is_active:
		action = (
			AdminAuditAction.USER_UNBLOCK if user.is_active else AdminAuditAction.USER_BLOCK
		)

	changes: dict = {}
	if "is_admin" in effective:
		changes["is_admin"] = {"from": old_is_admin, "to": user.is_admin}
	if "is_active" in effective:
		changes["is_active"] = {"from": old_is_active, "to": user.is_active}
	other_fields = sorted(set(effective) - {"is_admin", "is_active"})
	if other_fields:
		changes["fields"] = other_fields

	await record_admin_action(
		session,
		actor=current_user,
		action=action,
		target_type="user",
		target_id=user.id,
		target_label=user.username,
		changes=changes or None,
		request=request,
	)
	# Коммитим до ответа: админка сразу перезапрашивает список пользователей
	# и должна увидеть новые права/статус и запись аудита.
	await session.commit()
	return user


@router.post(
	"/push/subscribe",
	response_model=PushSubscriptionResponse,
	summary="Подписка на Web Push уведомления",
	description="Создаёт или обновляет подписку текущего пользователя на Web Push уведомления (VAPID)"
)
async def push_subscribe(
	data: PushSubscriptionCreate,
	request: Request,
	session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
	current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		push_subscribe_limiter,
		rate_limit_key(request, "push_subscribe", str(current_user.id)),
	)
	subscription = await PushSubscriptionService.create_or_update(
		session,
		current_user.id,
		data.endpoint,
		data.p256dh_key,
		data.auth_key,
		data.user_agent,
	)
	# Коммитим до ответа: следующий запрос клиента (список подписок или
	# повторная подписка) может прийти раньше, чем dependency закроет сессию.
	await session.commit()
	return subscription


@router.delete(
	"/push/subscribe",
	status_code=status.HTTP_204_NO_CONTENT,
	summary="Отписка от Web Push уведомлений",
	description="Удаляет подписку текущего пользователя по endpoint"
)
async def push_unsubscribe(
	endpoint: str,
	session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
	current_user: Annotated[User, Depends(get_current_active_user)],
):
	deleted = await PushSubscriptionService.delete_by_endpoint(
		session, current_user.id, endpoint
	)
	if not deleted:
		raise NotFoundError(
			"Подписка не найдена",
			resource="push_subscription",
		)
	# Как и остальные изменяющие маршруты: фиксируем удаление до ответа,
	# иначе сессия закроется позже, чем клиент успеет отправить следующий запрос.
	await session.commit()


@router.get(
	"/push/subscriptions",
	response_model=list[PushSubscriptionResponse],
	summary="Список подписок на Web Push уведомления",
	description="Возвращает подписки текущего пользователя"
)
async def push_subscriptions(
	session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
	current_user: Annotated[User, Depends(get_current_active_user)],
):
	return await PushSubscriptionService.get_by_user(session, current_user.id)
