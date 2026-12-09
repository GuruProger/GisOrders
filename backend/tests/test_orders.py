from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from api.v1.orders.models import Order
from core.config import settings
from core.media import sign_media_url, verify_media_signature

ORDERS_API = "/api/v1/orders/"
ORDER_API = "/api/v1/orders/{order_id}"


def order_payload(photos: list[str] | None) -> dict:
	return {
		"title": "Спилить сухую сосну",
		"description": "Дерево во дворе, доступ свободный",
		"min_price": 1000,
		"max_price": 5000,
		"deadline": "2030-01-01T10:00:00Z",
		"address": "Москва, тестовый адрес",
		"tree_type": "Сосна",
		"tree_height": 12,
		"tree_diameter": 35,
		"lat": 55.7558,
		"lon": 37.6173,
		"photos": photos,
	}


def photo_urls(count: int) -> list[str]:
	return [f"{settings.media_url}/images/photo-{index}.webp" for index in range(count)]


def assert_signed_photos(photos: list[str]) -> list[str]:
	"""Проверяет подпись каждого фото и возвращает канонические пути."""
	canonical: list[str] = []
	for signed in photos:
		parts = urlsplit(signed)
		query = parse_qs(parts.query)
		assert set(query) == {"exp", "sig"}, signed
		assert len(query["exp"]) == 1 and len(query["sig"]) == 1, signed
		assert verify_media_signature(
			parts.path,
			query["exp"][0],
			query["sig"][0],
		), signed
		canonical.append(parts.path)
	return canonical


@pytest.mark.asyncio
async def test_create_order_accepts_photo_limit(
		client, db, customer, cust_headers, current_user_override
):
	current_user_override.switch_to(customer)
	photos = photo_urls(settings.max_photos_per_order)

	resp = await client.post(
		ORDERS_API,
		json=order_payload(photos),
		headers=cust_headers,
	)

	assert resp.status_code == 200, resp.text
	body = resp.json()
	assert body["photos"] != photos
	assert assert_signed_photos(body["photos"]) == photos

	stored = (
		await db.execute(select(Order).where(Order.id == body["id"]))
	).scalar_one()
	assert stored.photos == photos


@pytest.mark.asyncio
async def test_create_order_rejects_too_many_photos(
		client, customer, cust_headers, current_user_override
):
	current_user_override.switch_to(customer)
	photos = photo_urls(settings.max_photos_per_order + 1)

	resp = await client.post(
		ORDERS_API,
		json=order_payload(photos),
		headers=cust_headers,
	)

	assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_update_order_accepts_photo_limit(
		client, db, order, customer, cust_headers, current_user_override
):
	current_user_override.switch_to(customer)
	photos = photo_urls(settings.max_photos_per_order)
	# Клиент присылает уже подписанные ссылки; в БД должен лечь путь без query.
	signed_photos = [sign_media_url(url) for url in photos]

	resp = await client.patch(
		ORDER_API.format(order_id=order.id),
		json={"photos": signed_photos},
		headers=cust_headers,
	)

	assert resp.status_code == 200, resp.text
	body = resp.json()
	assert body["photos"] != photos
	assert assert_signed_photos(body["photos"]) == photos

	await db.refresh(order)
	assert order.photos == photos


@pytest.mark.asyncio
async def test_update_order_rejects_too_many_photos(
		client, order, customer, cust_headers, current_user_override
):
	current_user_override.switch_to(customer)
	photos = photo_urls(settings.max_photos_per_order + 1)

	resp = await client.patch(
		ORDER_API.format(order_id=order.id),
		json={"photos": photos},
		headers=cust_headers,
	)

	assert resp.status_code == 422, resp.text
