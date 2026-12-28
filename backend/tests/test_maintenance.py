import os
import subprocess
import sys
import time
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import select

from api.v1.uploads.cleanup import MediaCleanupService
from api.v1.uploads.models import UploadedImage
from api.v1.users.models import RefreshToken
from api.v1.users.services import RefreshTokenService
from core.config import settings
from core.time import utcnow

LOGIN_API = "/api/v1/users/login/json"


async def test_purge_expired_refresh_tokens_removes_only_expired(client, db, customer):
	login = await client.post(
		LOGIN_API,
		json={"email": customer.email, "password": "test1234"},
	)
	assert login.status_code == 200, login.text

	expired = RefreshToken(
		token_hash="a" * 64,
		user_id=customer.id,
		expires_at=utcnow() - timedelta(days=1),
	)
	revoked_but_valid = RefreshToken(
		token_hash="b" * 64,
		user_id=customer.id,
		expires_at=utcnow() + timedelta(days=1),
		revoked_at=utcnow(),
	)
	db.add_all([expired, revoked_but_valid])
	await db.flush()

	removed = await RefreshTokenService.purge_expired(db)

	assert removed == 1
	hashes = set(
		(await db.execute(select(RefreshToken.token_hash))).scalars().all()
	)
	assert "a" * 64 not in hashes
	assert "b" * 64 in hashes


@pytest.mark.asyncio
async def test_media_cleanup_deletes_only_old_orphans(db, tmp_path, customer, order):
	images = tmp_path / "images"
	images.mkdir()

	referenced = images / "referenced.webp"
	orphan = images / "orphan.webp"
	fresh_orphan = images / "fresh.webp"
	for path in (referenced, orphan, fresh_orphan):
		path.write_bytes(b"RIFF-test")

	order.photos = [f"{settings.media_url}/images/{referenced.name}"]
	await db.flush()

	now = time.time()
	old = now - 3 * 3600
	os.utime(referenced, (old, old))
	os.utime(orphan, (old, old))
	os.utime(fresh_orphan, (now, now))

	removed = await MediaCleanupService.cleanup_orphans(
		db,
		media_root=tmp_path,
		min_age_seconds=3600,
		now=now,
	)

	assert removed == [orphan]
	assert referenced.is_file()
	assert fresh_orphan.is_file()
	assert not orphan.exists()


@pytest.mark.asyncio
async def test_media_cleanup_dry_run_keeps_files(db, tmp_path, order):
	images = tmp_path / "images"
	images.mkdir()
	orphan = images / "orphan.webp"
	orphan.write_bytes(b"RIFF-test")

	old = time.time() - 3 * 3600
	os.utime(orphan, (old, old))

	removed = await MediaCleanupService.cleanup_orphans(
		db,
		media_root=tmp_path,
		min_age_seconds=3600,
		dry_run=True,
	)

	assert removed == [orphan]
	assert orphan.is_file()


@pytest.mark.asyncio
async def test_media_cleanup_removes_bookkeeping_of_deleted_orphans(
		db, tmp_path, customer, order
):
	"""Строка учёта удаляется вместе с файлом, а у referenced-файла остаётся."""
	images = tmp_path / "images"
	images.mkdir()

	referenced = images / "referenced.webp"
	orphan = images / "orphan.webp"
	for path in (referenced, orphan):
		path.write_bytes(b"RIFF-test")

	order.photos = [f"{settings.media_url}/images/{referenced.name}"]
	referenced_url = f"{settings.media_url}/images/{referenced.name}"
	orphan_url = f"{settings.media_url}/images/{orphan.name}"
	db.add_all([
		UploadedImage(user_id=customer.id, url=referenced_url, size_bytes=10),
		UploadedImage(user_id=customer.id, url=orphan_url, size_bytes=20),
	])
	await db.flush()

	old = time.time() - 3 * 3600
	os.utime(referenced, (old, old))
	os.utime(orphan, (old, old))

	removed = await MediaCleanupService.cleanup_orphans(
		db,
		media_root=tmp_path,
		min_age_seconds=3600,
	)

	assert removed == [orphan]
	urls = (await db.execute(select(UploadedImage.url))).scalars().all()
	assert referenced_url in urls
	assert orphan_url not in urls


@pytest.mark.asyncio
async def test_media_cleanup_dry_run_keeps_bookkeeping(db, tmp_path, customer):
	"""Dry run не удаляет ни файлы, ни строки учёта."""
	images = tmp_path / "images"
	images.mkdir()
	orphan = images / "orphan.webp"
	orphan.write_bytes(b"RIFF-test")
	orphan_url = f"{settings.media_url}/images/{orphan.name}"
	db.add(UploadedImage(user_id=customer.id, url=orphan_url, size_bytes=20))
	await db.flush()

	old = time.time() - 3 * 3600
	os.utime(orphan, (old, old))

	removed = await MediaCleanupService.cleanup_orphans(
		db,
		media_root=tmp_path,
		min_age_seconds=3600,
		dry_run=True,
	)

	assert removed == [orphan]
	assert orphan.is_file()
	urls = (await db.execute(select(UploadedImage.url))).scalars().all()
	assert orphan_url in urls


BACKEND_ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.parametrize(
	"script_name",
	["purge_refresh_tokens.py", "cleanup_media.py"],
)
def test_maintenance_script_imports_from_arbitrary_cwd(tmp_path, script_name):
	"""CLI-скрипты импортируются при запуске из произвольного cwd (systemd/docker)."""
	script_path = BACKEND_ROOT / "scripts" / script_name
	code = (
		"import importlib.util, sys\n"
		"path = sys.argv[1]\n"
		"spec = importlib.util.spec_from_file_location('script_under_test', path)\n"
		"module = importlib.util.module_from_spec(spec)\n"
		"spec.loader.exec_module(module)\n"
	)
	env = os.environ.copy()
	env.pop("PYTHONPATH", None)

	result = subprocess.run(
		[sys.executable, "-c", code, str(script_path)],
		cwd=tmp_path,
		env=env,
		capture_output=True,
		text=True,
		timeout=60,
	)

	assert result.returncode == 0, result.stderr
