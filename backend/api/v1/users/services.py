import asyncio
import hashlib
import json
import logging
import secrets
from datetime import timedelta
from typing import NamedTuple, Optional, Sequence

from pywebpush import WebPushException, webpush
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import get_password_hash, verify_password
from core.config import settings
from core.errors import (
	AuthenticationError,
	BusinessRuleError,
	ConflictError,
	ForbiddenError,
	NotFoundError,
)
from core.time import utcnow

from .models import AutoSearchSubscription, PushSubscription, RefreshToken, User
from .schemas import UserCreate

logger = logging.getLogger(__name__)

# Параллельная доставка Web Push: не больше N одновременных запросов.
PUSH_DELIVERY_CONCURRENCY = 10
# Статусы push-сервиса, при которых подписка уже недействительна и её нужно
# удалить: 400 — некорректная подписка, 404/410 — устройство отписано,
# 413 — payload не помещается в подписку. Ответы 401/403/429 и 5xx —
# временные сбои, подписку сохраняем.
INVALID_PUSH_STATUS_CODES = frozenset({400, 404, 410, 413})


class PushTarget(NamedTuple):
	"""Лёгкая проекция push-подписки для рассылки вне транзакции.

	Не привязана к identity map сессии, поэтому после ``rollback``
	(освобождение соединения на время рассылки) обращения к полям не
	вызывают lazy-load.
	"""

	id: int
	user_id: int
	endpoint: str
	p256dh_key: str
	auth_key: str


class UserService:
	@staticmethod
	async def create_user(session: AsyncSession, user_data: UserCreate) -> User:
		# Проверяем существующего пользователя по email
		stmt = select(User).where(User.email == user_data.email)
		result = await session.execute(stmt)
		if result.scalar_one_or_none():
			raise ConflictError(
				"Пользователь с таким email уже существует",
				code="email_duplicate",
				field="email",
				resource="user",
			)
		
		# Проверяем существующего пользователя по номеру телефона
		if user_data.phone_number:
			stmt = select(User).where(User.phone_number == user_data.phone_number)
			result = await session.execute(stmt)
			if result.scalar_one_or_none():
				raise ConflictError(
					"Пользователь с таким номером телефона уже существует",
					code="phone_duplicate",
					field="phone_number",
					resource="user",
				)
		
		user = User(
			email=str(user_data.email),
			hashed_password=get_password_hash(user_data.password),
			username=user_data.username,
			phone_number=user_data.phone_number
		)
		
		session.add(user)
		try:
			await session.flush()
			await session.refresh(user)
			return user
		except IntegrityError as e:
			error_msg = str(e.orig).lower()
			if "ix_user_username" in error_msg or "username" in error_msg:
				raise ConflictError(
					"Пользователь с таким именем уже существует",
					code="username_duplicate",
					field="username",
					resource="user",
				)
			elif "ix_user_email" in error_msg or "email" in error_msg:
				raise ConflictError(
					"Пользователь с таким email уже существует",
					code="email_duplicate",
					field="email",
					resource="user",
				)
			elif "ix_user_phone_number" in error_msg or "phone" in error_msg:
				raise ConflictError(
					"Пользователь с таким номером телефона уже существует",
					code="phone_duplicate",
					field="phone_number",
					resource="user",
				)
			else:
				logger.error("IntegrityError in create_user", exc_info=e)
				raise ConflictError(
					"Пользователь с такими данными уже существует",
					code="user_duplicate",
					resource="user",
				)
	
	@staticmethod
	async def authenticate_user(session: AsyncSession, email: str, password: str) -> User | None:
		stmt = select(User).where(User.email == email)
		result = await session.execute(stmt)
		user = result.scalar_one_or_none()
		
		if not user or not verify_password(password, str(user.hashed_password)):
			return None
		return user
	
	@staticmethod
	async def get_user_by_id(session: AsyncSession, user_id: int) -> User | None:
		stmt = select(User).where(User.id == user_id)
		result = await session.execute(stmt)
		return result.scalar_one_or_none()
	
	@staticmethod
	async def get_user_by_email(session: AsyncSession, email: str) -> User | None:
		stmt = select(User).where(User.email == email)
		result = await session.execute(stmt)
		return result.scalar_one_or_none()
	
	@staticmethod
	async def get_user_by_phone(session: AsyncSession, phone_number: str) -> User | None:
		stmt = select(User).where(User.phone_number == phone_number)
		result = await session.execute(stmt)
		return result.scalar_one_or_none()
	
	@staticmethod
	async def update_user(session: AsyncSession, user_id: int, update_data: dict) -> User:
		stmt = select(User).where(User.id == user_id)
		result = await session.execute(stmt)
		user = result.scalar_one_or_none()
		
		if not user:
			raise NotFoundError(
				"Пользователь не найден",
				resource="user",
				resource_id=user_id,
			)
		
		# Проверяем уникальность email, если он обновляется
		if 'email' in update_data and update_data['email'] != user.email:
			stmt = select(User).where(
				User.email == update_data['email'],
				User.id != user_id
			)
			result = await session.execute(stmt)
			if result.scalar_one_or_none():
				raise ConflictError(
					"Пользователь с таким email уже существует",
					code="email_duplicate",
					field="email",
					resource="user",
					resource_id=user_id,
				)
			# Новый email ещё не подтверждён: сбрасываем флаг и старый токен.
			if update_data['email'] is not None:
				user.is_verified = False
				user.email_verification_token = None
				user.email_verification_expires = None
		
		# Проверяем уникальность номера телефона, если он обновляется
		if 'phone_number' in update_data and update_data['phone_number'] != user.phone_number:
			if update_data['phone_number']:
				stmt = select(User).where(
					User.phone_number == update_data['phone_number'],
					User.id != user_id
				)
				result = await session.execute(stmt)
				if result.scalar_one_or_none():
					raise ConflictError(
						"Этот номер телефона уже используется другим пользователем",
						code="phone_duplicate",
						field="phone_number",
						resource="user",
						resource_id=user_id,
					)
		
		# Обновляем только переданные поля
		for field, value in update_data.items():
			if hasattr(user, field):
				setattr(user, field, value)
		
		try:
			await session.flush()
			await session.refresh(user)
			return user
		except IntegrityError as e:
			error_msg = str(e.orig).lower()
			if "ix_user_username" in error_msg or "username" in error_msg:
				raise ConflictError(
					"Пользователь с таким именем уже существует",
					code="username_duplicate",
					field="username",
					resource="user",
					resource_id=user_id,
				)
			elif "ix_user_email" in error_msg or "email" in error_msg:
				raise ConflictError(
					"Пользователь с таким email уже существует",
					code="email_duplicate",
					field="email",
					resource="user",
					resource_id=user_id,
				)
			elif "ix_user_phone_number" in error_msg or "phone" in error_msg:
				raise ConflictError(
					"Пользователь с таким номером телефона уже существует",
					code="phone_duplicate",
					field="phone_number",
					resource="user",
					resource_id=user_id,
				)
			else:
				logger.error("IntegrityError in update_user", exc_info=e)
				raise ConflictError(
					"Конфликт уникальности данных",
					code="data_conflict",
					resource="user",
					resource_id=user_id,
				)
	
	@staticmethod
	async def set_active(session: AsyncSession, user_id: int, is_active: bool) -> User:
		stmt = select(User).where(User.id == user_id)
		user = (await session.execute(stmt)).scalar_one_or_none()
		
		if not user:
			raise NotFoundError(
				"Пользователь не найден",
				resource="user",
				resource_id=user_id,
			)
		
		user.is_active = is_active
		if not is_active:
			await RefreshTokenService.revoke_all_for_user(session, user.id)
		
		await session.flush()
		await session.refresh(user)
		return user
	
	@staticmethod
	async def get_users(
		session: AsyncSession,
		page: int = 1,
		per_page: int = 20,
		search: Optional[str] = None,
		is_active: Optional[bool] = None,
		is_admin: Optional[bool] = None,
	) -> tuple[int, list[User]]:
		"""Возвращает (total, users) с фильтрами и пагинацией (только для админов)."""
		from sqlalchemy import func

		stmt = select(User)
		count_stmt = select(func.count(User.id))

		if search:
			like = f"%{search}%"
			cond = User.username.ilike(like) | User.email.ilike(like)
			stmt = stmt.where(cond)
			count_stmt = count_stmt.where(cond)

		if is_active is not None:
			stmt = stmt.where(User.is_active == is_active)
			count_stmt = count_stmt.where(User.is_active == is_active)

		if is_admin is not None:
			stmt = stmt.where(User.is_admin == is_admin)
			count_stmt = count_stmt.where(User.is_admin == is_admin)

		total = (await session.execute(count_stmt)).scalar_one()

		offset = (page - 1) * per_page
		stmt = stmt.offset(offset).limit(per_page).order_by(User.id.desc())
		result = await session.execute(stmt)
		users = list(result.scalars().all())

		return total, users

	@staticmethod
	async def update_user_admin(
		session: AsyncSession,
		user_id: int,
		update_data: dict,
	) -> User:
		"""Обновление пользователя админом: можно менять любые поля, включая is_admin/is_active."""
		stmt = select(User).where(User.id == user_id)
		result = await session.execute(stmt)
		user = result.scalar_one_or_none()

		if not user:
			raise NotFoundError(
				"Пользователь не найден",
				resource="user",
				resource_id=user_id,
			)

		# Проверяем уникальность email/телефона, если они обновляются
		if 'email' in update_data and update_data['email'] is not None and update_data['email'] != user.email:
			stmt = select(User).where(User.email == update_data['email'], User.id != user_id)
			if (await session.execute(stmt)).scalar_one_or_none():
				raise ConflictError(
					"Пользователь с таким email уже существует",
					code="email_duplicate",
					field="email",
					resource="user",
					resource_id=user_id,
				)

		if 'phone_number' in update_data and update_data['phone_number'] is not None and update_data['phone_number'] != user.phone_number:
			stmt = select(User).where(User.phone_number == update_data['phone_number'], User.id != user_id)
			if (await session.execute(stmt)).scalar_one_or_none():
				raise ConflictError(
					"Этот номер телефона уже используется другим пользователем",
					code="phone_duplicate",
					field="phone_number",
					resource="user",
					resource_id=user_id,
				)

		for field, value in update_data.items():
			if value is not None and hasattr(user, field):
				setattr(user, field, value)

		await session.flush()
		await session.refresh(user)
		return user

	@staticmethod
	async def set_admin(session: AsyncSession, user_id: int, is_admin: bool) -> User:
		stmt = select(User).where(User.id == user_id)
		user = (await session.execute(stmt)).scalar_one_or_none()
		
		if not user:
			raise NotFoundError(
				"Пользователь не найден",
				resource="user",
				resource_id=user_id,
			)
		
		user.is_admin = is_admin
		await session.flush()
		await session.refresh(user)
		return user
	
	@staticmethod
	async def change_password(
			session: AsyncSession,
			user_id: int,
			current_password: str,
			new_password: str,
	) -> None:
		user = await UserService.get_user_by_id(session, user_id)
		if not user:
			raise NotFoundError(
				"Пользователь не найден",
				resource="user",
				resource_id=user_id,
			)
		
		if not verify_password(current_password, str(user.hashed_password)):
			raise AuthenticationError(
				"Текущий пароль неверен",
				code="invalid_password",
			)
		
		user.hashed_password = get_password_hash(new_password)
		# Пароль сменился — все ранее выданные refresh-токены недействительны.
		# Access-токены доживут до конца своего короткого срока (15 минут).
		await RefreshTokenService.revoke_all_for_user(session, user.id)
		await session.flush()

	@staticmethod
	async def create_password_reset_token(session: AsyncSession, user: User) -> str:
		"""Генерирует opaque-токен сброса пароля и сохраняет его хеш в пользователе."""
		token = secrets.token_urlsafe(32)
		user.password_reset_token = hashlib.sha256(token.encode("utf-8")).hexdigest()
		user.password_reset_expires = utcnow() + timedelta(hours=1)
		await session.flush()
		return token

	@staticmethod
	async def verify_password_reset_token(session: AsyncSession, token: str) -> User | None:
		"""Возвращает пользователя, если токен сброса пароля существует и не истёк."""
		token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
		stmt = select(User).where(User.password_reset_token == token_hash)
		result = await session.execute(stmt)
		user = result.scalar_one_or_none()
		if user is None or user.password_reset_expires is None or user.password_reset_expires <= utcnow():
			return None
		return user

	@staticmethod
	async def consume_password_reset_token(session: AsyncSession, user: User) -> None:
		"""Инвалидирует токен сброса пароля после успешного использования."""
		user.password_reset_token = None
		user.password_reset_expires = None
		await session.flush()

	@staticmethod
	async def create_email_verification_token(session: AsyncSession, user: User) -> str:
		"""Генерирует opaque-токен подтверждения email и сохраняет его хеш в пользователе."""
		token = secrets.token_urlsafe(32)
		user.email_verification_token = hashlib.sha256(token.encode("utf-8")).hexdigest()
		user.email_verification_expires = utcnow() + timedelta(hours=24)
		await session.flush()
		return token

	@staticmethod
	async def verify_email_verification_token(session: AsyncSession, token: str) -> User | None:
		"""Возвращает пользователя, если токен подтверждения email существует и не истёк."""
		token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
		stmt = select(User).where(User.email_verification_token == token_hash)
		result = await session.execute(stmt)
		user = result.scalar_one_or_none()
		if user is None or user.email_verification_expires is None or user.email_verification_expires <= utcnow():
			return None
		return user

	@staticmethod
	async def confirm_email(session: AsyncSession, user: User) -> None:
		"""Помечает email как подтверждённый и инвалидирует токен верификации."""
		user.is_verified = True
		user.email_verification_token = None
		user.email_verification_expires = None
		await session.flush()

	@staticmethod
	async def delete_user(session: AsyncSession, user_id: int) -> None:
		stmt = select(User).where(User.id == user_id)
		result = await session.execute(stmt)
		user = result.scalar_one_or_none()
		
		if not user:
			raise NotFoundError(
				"Пользователь не найден",
				resource="user",
				resource_id=user_id,
			)
		await session.delete(user)
		await session.flush()


class RefreshTokenService:
	"""Opaque refresh-токены с ротацией и детектом повторного использования."""
	
	@staticmethod
	def hash_token(token: str) -> str:
		return hashlib.sha256(token.encode("utf-8")).hexdigest()
	
	@staticmethod
	async def _create(session: AsyncSession, user_id: int) -> tuple[RefreshToken, str]:
		raw_token = secrets.token_urlsafe(48)
		record = RefreshToken(
			token_hash=RefreshTokenService.hash_token(raw_token),
			user_id=user_id,
			expires_at=utcnow() + timedelta(days=settings.refresh_token_expire_days),
		)
		session.add(record)
		await session.flush()
		return record, raw_token
	
	@staticmethod
	async def issue(session: AsyncSession, user_id: int) -> str:
		"""Создаёт refresh-токен и возвращает его открытое значение (единственный раз)."""
		_, raw_token = await RefreshTokenService._create(session, user_id)
		return raw_token
	
	@staticmethod
	async def rotate(session: AsyncSession, raw_token: str) -> tuple[User, str]:
		"""
		Обменивает refresh-токен на новую пару.
		
		Повторное использование уже отозванного токена считается компрометацией:
		отзываются все активные сессии пользователя.
		"""
		stmt = (
			select(RefreshToken)
			.where(RefreshToken.token_hash == RefreshTokenService.hash_token(raw_token))
			.with_for_update()
		)
		record = (await session.execute(stmt)).scalar_one_or_none()
		
		if not record:
			raise AuthenticationError(
				"Недействительный refresh-токен",
				code="refresh_token_invalid",
			)
		
		if record.revoked_at is not None:
			await RefreshTokenService.revoke_all_for_user(session, record.user_id)
			# Фиксируем отзыв до исключения: dependency откатил бы транзакцию.
			await session.commit()
			raise AuthenticationError(
				"Refresh-токен уже использован. Все сессии отозваны",
				code="refresh_token_reuse",
			)
		
		if record.expires_at <= utcnow():
			record.revoked_at = utcnow()
			await session.flush()
			raise AuthenticationError(
				"Refresh-токен истёк",
				code="refresh_token_expired",
			)
		
		user = await UserService.get_user_by_id(session, record.user_id)
		if user is None:
			raise AuthenticationError(
				"Недействительный refresh-токен",
				code="refresh_token_invalid",
			)
		
		if not user.is_active:
			raise ForbiddenError(
				"Аккаунт заблокирован",
				code="user_blocked",
				resource="user",
				resource_id=user.id,
			)
		
		new_record, new_raw_token = await RefreshTokenService._create(session, user.id)
		record.revoked_at = utcnow()
		record.replaced_by_id = new_record.id
		await session.flush()
		
		return user, new_raw_token
	
	@staticmethod
	async def revoke(session: AsyncSession, raw_token: str) -> None:
		"""Отзывает конкретный токен. Неизвестный токен игнорируется."""
		stmt = select(RefreshToken).where(
			RefreshToken.token_hash == RefreshTokenService.hash_token(raw_token)
		)
		record = (await session.execute(stmt)).scalar_one_or_none()
		
		if record and record.revoked_at is None:
			record.revoked_at = utcnow()
			await session.flush()
	
	@staticmethod
	async def revoke_all_for_user(session: AsyncSession, user_id: int) -> None:
		await session.execute(
			update(RefreshToken)
			.where(
				RefreshToken.user_id == user_id,
				RefreshToken.revoked_at.is_(None),
			)
			.values(revoked_at=utcnow())
		)
	
	@staticmethod
	async def purge_expired(session: AsyncSession, now=None) -> int:
		"""Удаляет истёкшие refresh-токены и возвращает их количество."""
		result = await session.execute(
			delete(RefreshToken).where(
				RefreshToken.expires_at <= (now or utcnow())
			)
		)
		return int(result.rowcount or 0)

	@staticmethod
	def send_password_reset_email(email: str, token: str) -> None:
		"""Заглушка вместо SMTP: фиксирует запрос сброса пароля без самого токена."""
		logger.info("Password reset requested for %s", email)

	@staticmethod
	def send_email_verification(email: str, token: str) -> None:
		"""Заглушка вместо SMTP: фиксирует запрос подтверждения email без токена."""
		logger.info("Email verification requested for %s", email)


class PushSubscriptionService:
	"""Web Push (VAPID) подписки и отправка push-уведомлений."""

	@staticmethod
	async def create_or_update(
		session: AsyncSession,
		user_id: int,
		endpoint: str,
		p256dh_key: str,
		auth_key: str,
		user_agent: Optional[str] = None,
	) -> PushSubscription:
		"""Создаёт подписку или обновляет ключи существующей по endpoint.

		Изменения подписок пользователя сериализуются блокировкой строки
		``user``: проверка лимита и upsert видят согласованное состояние.
		Endpoint глобально уникален, а вставка/обновление выполняются одним
		``INSERT ... ON CONFLICT DO UPDATE ... RETURNING``: параллельные
		подписки на один endpoint не создают дублей. Повторная подписка на
		существующий endpoint не расходует лимит. Endpoint, уже привязанный к
		другому аккаунту, переносится на текущего пользователя.
		"""
		await session.execute(
			select(User.id).where(User.id == user_id).with_for_update()
		)

		# Один браузерный endpoint не может оставаться привязанным к нескольким
		# аккаунтам: при входе другим пользователем push для нового владельца
		# не должен уходить на устройство старого. Снимаем endpoint с чужих
		# подписок в той же транзакции.
		await session.execute(
			delete(PushSubscription).where(
				PushSubscription.endpoint == endpoint,
				PushSubscription.user_id != user_id,
			)
		)

		existing = (
			await session.execute(
				select(PushSubscription.id, PushSubscription.user_id)
				.where(PushSubscription.endpoint == endpoint)
				.limit(1)
			)
		).first()

		if existing is None:
			subscription_count = (
				await session.execute(
					select(func.count())
					.select_from(PushSubscription)
					.where(PushSubscription.user_id == user_id)
				)
			).scalar_one()
			if subscription_count >= settings.push_max_subscriptions_per_user:
				raise BusinessRuleError(
					"Достигнут лимит push-подписок для пользователя",
					code="push_subscription_limit",
					resource="push_subscription",
				)

		now = utcnow()
		stmt = (
			pg_insert(PushSubscription)
			.values(
				user_id=user_id,
				endpoint=endpoint,
				p256dh_key=p256dh_key,
				auth_key=auth_key,
				user_agent=user_agent,
				created_at=now,
				updated_at=now,
			)
			.on_conflict_do_update(
				constraint="uq_push_subscriptions_endpoint",
				set_={
					# Кто подписался последним, тот и владелец устройства.
					"user_id": user_id,
					"p256dh_key": p256dh_key,
					"auth_key": auth_key,
					"user_agent": user_agent,
					"updated_at": now,
				},
			)
			.returning(PushSubscription.id)
		)
		subscription_id = (await session.execute(stmt)).scalar_one()
		subscription = (
			await session.execute(
				select(PushSubscription)
				.where(PushSubscription.id == subscription_id)
				.execution_options(populate_existing=True)
			)
		).scalar_one()
		await session.flush()
		return subscription

	@staticmethod
	async def get_by_user(session: AsyncSession, user_id: int) -> list[PushSubscription]:
		stmt = select(PushSubscription).where(PushSubscription.user_id == user_id)
		result = await session.execute(stmt)
		return list(result.scalars().all())

	@staticmethod
	async def delete_by_endpoint(session: AsyncSession, user_id: int, endpoint: str) -> bool:
		result = await session.execute(
			delete(PushSubscription).where(
				PushSubscription.user_id == user_id,
				PushSubscription.endpoint == endpoint,
			)
		)
		await session.flush()
		return bool(result.rowcount)

	@staticmethod
	async def delete_all_for_user(session: AsyncSession, user_id: int) -> int:
		result = await session.execute(
			delete(PushSubscription).where(PushSubscription.user_id == user_id)
		)
		await session.flush()
		return int(result.rowcount or 0)

	@staticmethod
	async def send_push_notification(
		subscription: PushSubscription | PushTarget, payload: dict
	) -> bool:
		"""Отправляет Web Push уведомление, не блокируя event loop.

		Блокирующий вызов ``pywebpush`` выполняется в отдельном потоке.
		Если VAPID ключи не настроены, логирует предупреждение и возвращает
		``False``. Ошибки доставки (``WebPushException``) пробрасываются, чтобы
		вызывающий код мог удалить недействительную подписку (HTTP 400/404/410/413).
		"""
		if not settings.vapid_private_key or not settings.vapid_public_key:
			logger.warning(
				"VAPID ключи не настроены, push-уведомление не отправлено: %s",
				payload.get("type"),
			)
			return False
		await asyncio.to_thread(
			webpush,
			subscription_info={
				"endpoint": subscription.endpoint,
				"keys": {
					"p256dh": subscription.p256dh_key,
					"auth": subscription.auth_key,
				},
			},
			data=json.dumps(payload, ensure_ascii=False),
			vapid_private_key=settings.vapid_private_key,
			vapid_claims={"sub": settings.vapid_subject},
			timeout=settings.push_timeout_seconds,
		)
		return True

	@staticmethod
	async def _deliver(
		subscription: PushSubscription | PushTarget, payload: dict
	) -> bool:
		"""Отправляет push по одной подписке, изолируя ошибки доставки.

		Возвращает ``True``, если подписка недействительна и её нужно удалить
		(HTTP 400/404/410/413). Временные сбои (401/403/429/5xx) и прочие
		исключения логируются и не пробрасываются: сбой одного устройства не
		должен мешать остальным.
		"""
		try:
			await PushSubscriptionService.send_push_notification(subscription, payload)
		except WebPushException as e:
			if e.status_code in INVALID_PUSH_STATUS_CODES:
				logger.info(
					"Удаляю недействительную push-подписку %s (HTTP %s)",
					subscription.endpoint,
					e.status_code,
				)
				return True
			logger.warning(
				"Ошибка отправки push-уведомления на %s: %s",
				subscription.endpoint,
				e,
			)
		except Exception:
			logger.warning(
				"Не удалось отправить push-уведомление на %s",
				subscription.endpoint,
				exc_info=True,
			)
		return False

	@staticmethod
	async def notify_users(
		session: AsyncSession,
		user_ids: Sequence[int],
		payload: dict,
		release_session: bool = False,
	) -> int:
		"""Отправляет push всем подпискам перечисленных пользователей.

		Подписки загружаются одним запросом, а доставка идёт параллельно через
		``asyncio.gather`` с семафором ``PUSH_DELIVERY_CONCURRENCY``: медленный
		push-сервис одного пользователя не задерживает остальных, а сбой одной
		доставки изолирован в ``_deliver``.

		При ``release_session=True`` (путь нового заказа: он уже закоммичен)
		подписки читаются проекцией в ``PushTarget``, после чего транзакция
		откатывается и соединение возвращается в пул на время сетевой рассылки.
		Недействительные подписки в этом режиме удаляются одним ``DELETE`` по id
		после рассылки. При ``release_session=False`` (push в рамках текущей
		транзакции) подписки остаются ORM-объектами и удаляются через
		``session.delete``. Коммит остаётся за вызывающим кодом.

		Возвращает число пользователей, у которых есть подписки (только им
		реально отправлялся push).
		"""
		unique_user_ids = list(dict.fromkeys(user_ids))
		if not unique_user_ids:
			return 0
		user_filter = PushSubscription.user_id.in_(unique_user_ids)

		targets: list[PushSubscription | PushTarget]
		if release_session:
			rows = (
				await session.execute(
					select(
						PushSubscription.id,
						PushSubscription.user_id,
						PushSubscription.endpoint,
						PushSubscription.p256dh_key,
						PushSubscription.auth_key,
					).where(user_filter)
				)
			).all()
			targets = [PushTarget(*row) for row in rows]
			if not targets:
				return 0
			# Отдаём соединение пулу до сетевых вызовов: иначе оно висело бы
			# занятым всю волну рассылки (до таймаута на каждую подписку).
			await session.rollback()
		else:
			targets = list(
				(await session.execute(select(PushSubscription).where(user_filter)))
				.scalars()
				.all()
			)
			if not targets:
				return 0

		semaphore = asyncio.Semaphore(PUSH_DELIVERY_CONCURRENCY)

		async def _guarded(target: PushSubscription | PushTarget) -> bool:
			async with semaphore:
				return await PushSubscriptionService._deliver(target, payload)

		results = await asyncio.gather(*(_guarded(target) for target in targets))
		invalid = [
			target
			for target, should_delete in zip(targets, results)
			if should_delete
		]
		if invalid:
			if release_session:
				await session.execute(
					delete(PushSubscription).where(
						PushSubscription.id.in_(
							[target.id for target in invalid]
						)
					)
				)
			else:
				for subscription in invalid:
					await session.delete(subscription)
		return len({target.user_id for target in targets})

	@staticmethod
	async def notify_user(session: AsyncSession, user_id: int, payload: dict) -> None:
		"""Отправляет push-уведомление всем подпискам пользователя.

		Пустой список подписок — no-op. Недействительные подписки
		(HTTP 400/404/410/413 от push-сервиса) удаляются из текущей сессии;
		коммит остаётся за вызывающим кодом (request-scoped сессия коммитит
		сама). Прочие ошибки доставки логируются и не пробрасываются.
		"""
		await PushSubscriptionService.notify_users(session, [user_id], payload)


class AutoSearchService:
	"""Настройки автоматического поиска заказов рядом с пользователем."""

	@staticmethod
	async def get_for_user(
		session: AsyncSession, user_id: int
	) -> AutoSearchSubscription | None:
		stmt = select(AutoSearchSubscription).where(
			AutoSearchSubscription.user_id == user_id
		)
		result = await session.execute(stmt)
		return result.scalar_one_or_none()

	@staticmethod
	async def upsert(
		session: AsyncSession,
		user_id: int,
		lat: float,
		lon: float,
		radius_km: int,
	) -> AutoSearchSubscription:
		"""Создаёт или обновляет настройки авто-поиска и включает их.

		Один ``INSERT ... ON CONFLICT (user_id) DO UPDATE`` исключает гонку
		между параллельными запросами: проверка «есть ли строка» и вставка
		больше не разделены.
		"""
		now = utcnow()
		stmt = (
			pg_insert(AutoSearchSubscription)
			.values(
				user_id=user_id,
				enabled=True,
				lat=lat,
				lon=lon,
				radius_km=radius_km,
				created_at=now,
				updated_at=now,
			)
			.on_conflict_do_update(
				index_elements=[AutoSearchSubscription.user_id],
				set_={
					"enabled": True,
					"lat": lat,
					"lon": lon,
					"radius_km": radius_km,
					"updated_at": now,
				},
			)
			.returning(AutoSearchSubscription.user_id)
		)
		subscription_user_id = (await session.execute(stmt)).scalar_one()
		subscription = (
			await session.execute(
				select(AutoSearchSubscription)
				.where(AutoSearchSubscription.user_id == subscription_user_id)
				.execution_options(populate_existing=True)
			)
		).scalar_one()
		await session.flush()
		return subscription

	@staticmethod
	async def delete_for_user(session: AsyncSession, user_id: int) -> bool:
		"""Удаляет настройки авто-поиска пользователя. Идемпотентно."""
		result = await session.execute(
			delete(AutoSearchSubscription).where(
				AutoSearchSubscription.user_id == user_id
			)
		)
		await session.flush()
		return bool(result.rowcount)
