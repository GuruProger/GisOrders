from pydantic import BaseModel, field_serializer

from core.media import sign_media_url


class ImageUploadResponse(BaseModel):
	url: str
	width: int
	height: int
	size: int
	content_type: str = "image/webp"

	@field_serializer("url")
	def serialize_url(self, url: str) -> str:
		# В БД строка каноническая; браузер сразу получает подписанный preview URL.
		return sign_media_url(url)
