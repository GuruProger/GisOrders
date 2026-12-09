from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from core.database import Base
from core.time import utcnow


class UploadedImage(Base):
	"""Учёт загруженных файлов: владелец, URL и размер для квоты."""

	__tablename__ = "uploaded_images"

	id: Mapped[int] = mapped_column(primary_key=True)
	user_id: Mapped[int] = mapped_column(
		Integer,
		ForeignKey("user.id", ondelete="CASCADE"),
		index=True,
		nullable=False,
	)
	url: Mapped[str] = mapped_column(String(512), unique=True, nullable=False)
	size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
	created_at: Mapped[datetime] = mapped_column(
		DateTime(timezone=True), default=utcnow, nullable=False
	)
