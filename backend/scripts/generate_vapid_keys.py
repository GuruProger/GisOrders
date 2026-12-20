#!/usr/bin/env python
"""Генерирует пару VAPID-ключей для Web Push.

Печатает значения для backend/.env (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY) и
публичный ключ для фронтенда (VITE_VAPID_PUBLIC_KEY). Ключи не сохраняются
на диск — скопируйте вывод в переменные окружения.
"""

import base64

from cryptography.hazmat.primitives import serialization
from py_vapid import Vapid


def b64url(data: bytes) -> str:
	return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def main() -> None:
	vapid = Vapid()
	vapid.generate_keys()
	private = vapid.private_key.private_numbers().private_value.to_bytes(32, "big")
	public = vapid.public_key.public_bytes(
		serialization.Encoding.X962,
		serialization.PublicFormat.UncompressedPoint,
	)
	print(f"VAPID_PUBLIC_KEY={b64url(public)}")
	print(f"VAPID_PRIVATE_KEY={b64url(private)}")
	print(f"VITE_VAPID_PUBLIC_KEY={b64url(public)}")


if __name__ == "__main__":
	main()
