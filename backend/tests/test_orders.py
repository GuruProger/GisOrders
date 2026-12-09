import pytest

from core.config import settings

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


@pytest.mark.asyncio
async def test_create_order_accepts_photo_limit(
		client, customer, cust_headers, current_user_override
):
	current_user_override.switch_to(customer)
	photos = photo_urls(settings.max_photos_per_order)

	resp = await client.post(
		ORDERS_API,
		json=order_payload(photos),
		headers=cust_headers,
	)

	assert resp.status_code == 200, resp.text
	assert resp.json()["photos"] == photos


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
		client, order, customer, cust_headers, current_user_override
):
	current_user_override.switch_to(customer)
	photos = photo_urls(settings.max_photos_per_order)

	resp = await client.patch(
		ORDER_API.format(order_id=order.id),
		json={"photos": photos},
		headers=cust_headers,
	)

	assert resp.status_code == 200, resp.text
	assert resp.json()["photos"] == photos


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
