from datetime import datetime
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import db_helper
from core.errors import ForbiddenError
from core.security import get_current_active_user

from ..users.models import User
from .schemas import AdminAuditLogListResponse, AdminStatsResponse
from .services import AdminService

router = APIRouter()


@router.get(
	"/stats",
	response_model=AdminStatsResponse,
	summary="Статистика (админ)",
	description=(
		"Агрегированная статистика по пользователям, заказам, откликам, чатам "
		"и сообщениям. Доступно только администраторам."
	),
)
async def get_stats(
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	if not current_user.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для просмотра статистики",
			code="admin_access_denied",
			resource="admin",
		)
	return await AdminService.get_stats(session)


@router.get(
	"/audit",
	response_model=AdminAuditLogListResponse,
	summary="Журнал административных действий",
	description=(
		"Неизменяемый журнал успешных административных изменений. "
		"Доступно только администраторам."
	),
)
async def list_audit_log(
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
		page: int = Query(1, ge=1, description="Номер страницы"),
		per_page: int = Query(20, ge=1, le=100, description="Количество элементов на странице"),
		action: Optional[str] = Query(None, max_length=64, description="Фильтр по действию"),
		actor_id: Optional[int] = Query(None, description="Фильтр по администратору"),
		target_type: Optional[str] = Query(None, max_length=32, description="Тип объекта"),
		target_id: Optional[int] = Query(None, description="Идентификатор объекта"),
		date_from: Optional[datetime] = Query(None, description="Начало периода (включительно)"),
		date_to: Optional[datetime] = Query(None, description="Конец периода (включительно)"),
		sort_order: str = Query("desc", description="Порядок сортировки", pattern="^(asc|desc)$"),
):
	if not current_user.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для просмотра журнала действий",
			code="admin_access_denied",
			resource="admin",
		)
	total, entries = await AdminService.list_audit_log(
		session,
		page=page,
		per_page=per_page,
		action=action,
		actor_id=actor_id,
		target_type=target_type,
		target_id=target_id,
		date_from=date_from,
		date_to=date_to,
		sort_order=sort_order,
	)
	response.headers["X-Total-Count"] = str(total)
	return AdminAuditLogListResponse(entries=entries, total=total)
