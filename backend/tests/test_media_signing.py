import uuid
from urllib.parse import parse_qs, urlsplit

from core.config import settings
from core.media import (
	canonical_media_url,
	sign_media_url,
	verify_media_signature,
)

MEDIA_PATH = f"{settings.media_url}/images/photo.webp"
FOREIGN_URL = "https://cdn.example.com/photo.jpg?size=large"


def split_signed_url(signed: str) -> tuple[str, str, str]:
	parts = urlsplit(signed)
	query = parse_qs(parts.query)
	return parts.path, query["exp"][0], query["sig"][0]


def test_sign_and_verify_round_trip():
	signed = sign_media_url(MEDIA_PATH, now=1_000_000)
	path, expires, signature = split_signed_url(signed)

	assert path == MEDIA_PATH
	assert int(expires) == 1_000_000 + settings.media_url_ttl_seconds
	assert verify_media_signature(path, expires, signature, now=1_000_000)


def test_expired_signature_is_rejected():
	path, expires, signature = split_signed_url(
		sign_media_url(MEDIA_PATH, now=1_000_000)
	)

	assert not verify_media_signature(path, expires, signature, now=int(expires))
	assert not verify_media_signature(path, expires, signature, now=int(expires) + 1)


def test_tampered_path_is_rejected():
	path, expires, signature = split_signed_url(
		sign_media_url(MEDIA_PATH, now=1_000_000)
	)

	assert not verify_media_signature(
		f"{settings.media_url}/images/other.webp",
		expires,
		signature,
		now=1_000_000,
	)


def test_tampered_signature_is_rejected():
	path, expires, signature = split_signed_url(
		sign_media_url(MEDIA_PATH, now=1_000_000)
	)
	tampered = signature[:-1] + ("0" if signature[-1] != "0" else "1")

	assert not verify_media_signature(path, expires, tampered, now=1_000_000)


def test_non_hex_signature_is_rejected():
	path, expires, _ = split_signed_url(sign_media_url(MEDIA_PATH, now=1_000_000))

	assert not verify_media_signature(path, expires, "z" * 64, now=1_000_000)


def test_non_numeric_expiration_is_rejected():
	path, _, signature = split_signed_url(
		sign_media_url(MEDIA_PATH, now=1_000_000)
	)

	assert not verify_media_signature(path, "soon", signature, now=1_000_000)


def test_foreign_url_is_not_signed():
	assert sign_media_url(FOREIGN_URL) == FOREIGN_URL


def test_resigning_signed_url_keeps_single_valid_pair():
	signed = sign_media_url(MEDIA_PATH, now=1_000_000)
	resigned = sign_media_url(signed, now=2_000_000)
	parts = urlsplit(resigned)
	query = parse_qs(parts.query)

	assert parts.path == MEDIA_PATH
	assert set(query) == {"exp", "sig"}
	assert len(query["exp"]) == 1
	assert len(query["sig"]) == 1
	assert int(query["exp"][0]) == 2_000_000 + settings.media_url_ttl_seconds
	assert verify_media_signature(
		parts.path,
		query["exp"][0],
		query["sig"][0],
		now=2_000_000,
	)


def test_custom_ttl_is_used():
	_, expires, _ = split_signed_url(
		sign_media_url(MEDIA_PATH, ttl_seconds=60, now=1_000_000)
	)

	assert int(expires) == 1_000_060


def test_canonical_media_url_strips_query_and_fragment():
	assert (
		canonical_media_url(f"{MEDIA_PATH}?exp=1&sig=abc#fragment")
		== MEDIA_PATH
	)
	assert canonical_media_url(FOREIGN_URL) == FOREIGN_URL


async def test_media_is_served_only_with_valid_signature(client):
	images = settings.media_root / "images"
	images.mkdir(parents=True, exist_ok=True)
	name = f"signing-{uuid.uuid4().hex}.webp"
	file_path = images / name
	payload = b"RIFF-signed-media-test"
	file_path.write_bytes(payload)
	url = f"{settings.media_url}/images/{name}"

	try:
		unsigned = await client.get(url)
		assert unsigned.status_code == 403, unsigned.text

		signed = sign_media_url(url)
		served = await client.get(signed)
		assert served.status_code == 200, served.text
		assert served.content == payload
		assert served.headers["cache-control"] == "private, max-age=300"

		expired = sign_media_url(url, ttl_seconds=1, now=1)
		expired_response = await client.get(expired)
		assert expired_response.status_code == 403, expired_response.text

		other_signature = sign_media_url(
			f"{settings.media_url}/images/other.webp"
		)
		other_query = urlsplit(other_signature).query
		tampered = await client.get(f"{url}?{other_query}")
		assert tampered.status_code == 403, tampered.text
	finally:
		file_path.unlink(missing_ok=True)
