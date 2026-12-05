from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import db_helper
from core.errors import ForbiddenError
from core.security import get_current_active_user

from ..users.models import User
from .schemas import AdminStatsResponse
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
