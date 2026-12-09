from typing import Annotated

from fastapi import APIRouter, Depends, File, Request, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import settings
from core.database import db_helper
from core.rate_limit import build_rate_limiter, enforce_rate_limit, rate_limit_key
from core.security import get_current_active_user

from ..users.models import User
from .schemas import ImageUploadResponse
from .services import ImageUploadService

router = APIRouter(prefix="/uploads", tags=["uploads"])

upload_limiter = build_rate_limiter(
	limit=settings.upload_rate_limit,
	window_seconds=settings.upload_rate_window_seconds,
)


@router.post(
	"/images",
	response_model=ImageUploadResponse,
	summary="Загрузка изображения",
	description=(
		"Принимает JPEG, PNG или WebP до MEDIA_MAX_UPLOAD_SIZE_MB, "
		"поворачивает по EXIF, уменьшает до 1920 px и сохраняет как WebP"
	),
)
async def upload_image(
		request: Request,
		file: Annotated[UploadFile, File(description="Файл изображения")],
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		upload_limiter,
		rate_limit_key(request, "upload", str(current_user.id)),
	)
	return await ImageUploadService.save(file, session, current_user.id)
