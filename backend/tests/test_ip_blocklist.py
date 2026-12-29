"""Тесты хостового скрипта scripts/update-ip-blocklists.sh.

Скрипт генерирует nginx geo-карту для блокировки Tor exit-нод и сетей из
Spamhaus DROP. Здесь проверяются разбор источников, allowlist, кэш, откат и
перезагрузка nginx без реального Docker (через подменный docker в PATH).
"""

import os
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "update-ip-blocklists.sh"


def _write(path: Path, text: str) -> Path:
	path.write_text(text, encoding="utf-8")
	return path


def _entry_lines(output: Path) -> set[str]:
	return {
		line
		for line in output.read_text(encoding="utf-8").splitlines()
		if line and not line.startswith("#")
	}


def _run(
	tmp_path: Path,
	*,
	tor: Path,
	drop4: Path,
	drop6: Path,
	allow: str | None = None,
	reload: bool = False,
	extra_env: dict[str, str] | None = None,
	fake_bin: Path | None = None,
):
	env = os.environ.copy()
	env.update(
		{
			"IP_BLOCKLIST_DIR": str(tmp_path / "blocklists"),
			"IP_BLOCKLIST_SKIP_RELOAD": "0" if reload else "1",
			"TOR_EXIT_URL": tor.as_uri(),
			"SPAMHAUS_DROP_V4_URL": drop4.as_uri(),
			"SPAMHAUS_DROP_V6_URL": drop6.as_uri(),
			"TOR_REFRESH_SECONDS": "3600",
			"SPAMHAUS_REFRESH_SECONDS": "86400",
			"ENV_FILE": str(tmp_path / "absent.env"),
			"COMPOSE_FILE": str(REPO_ROOT / "docker-compose.prod.yml"),
		}
	)
	if allow is not None:
		env["IP_BLOCKLIST_ALLOW"] = allow
	if fake_bin is not None:
		env["PATH"] = f"{fake_bin}:{env['PATH']}"
	if extra_env:
		env.update(extra_env)
	return subprocess.run(
		["bash", str(SCRIPT)],
		cwd=REPO_ROOT,
		env=env,
		capture_output=True,
		text=True,
		timeout=60,
	)


def _fixtures(tmp_path: Path):
	tor = _write(
		tmp_path / "tor.txt",
		"# comment\n"
		"198.51.100.10\n"
		"203.0.113.5\n"
		"203.0.113.5\n"
		"999.1.2.3\n"
		"not-an-ip\n"
		"1.2.3.4; rm -rf /\n"
		"10.0.0.0/8\n",
	)
	drop4 = _write(
		tmp_path / "drop4.txt",
		"; Spamhaus DROP List 2026/12/27 - (c) 2026 The Spamhaus Project SLU\n"
		"; https://spamhaus.org/drop/drop.txt\n"
		"1.10.16.0/20 ; SBL256894\n"
		"192.0.2.0/24 ; SBL1\n"
		"300.1.1.0/24 ; SBLBAD\n"
		"not a cidr ; SBLBAD\n",
	)
	drop6 = _write(
		tmp_path / "drop6.txt",
		"; comment\n"
		"2001:db8::/32 ; SBL1\n"
		"zzzz::/32 ; SBLBAD\n",
	)
	return tor, drop4, drop6


def _fake_docker(tmp_path: Path, *, log: Path) -> Path:
	bin_dir = tmp_path / "fakebin"
	bin_dir.mkdir()
	docker = bin_dir / "docker"
	docker.write_text(
		"#!/usr/bin/env bash\n"
		f'printf "%s\\n" "$*" >> "{log}"\n'
		'if [[ "${FAKE_DOCKER_FAIL:-}" == "1" && "$*" == *"nginx -t"* ]]; then\n'
		"  exit 1\n"
		"fi\n"
		"exit 0\n",
		encoding="utf-8",
	)
	docker.chmod(0o755)
	return bin_dir


def test_updater_writes_valid_geo_entries_and_ignores_malformed(tmp_path):
	tor, drop4, drop6 = _fixtures(tmp_path)
	result = _run(tmp_path, tor=tor, drop4=drop4, drop6=drop6)
	assert result.returncode == 0, result.stderr

	output = tmp_path / "blocklists" / "blocked-ips.conf"
	assert output.is_file()
	text = output.read_text(encoding="utf-8")
	assert "Tor Project" in text
	assert "Spamhaus" in text

	entries = _entry_lines(output)
	assert entries == {
		"198.51.100.10 1;",
		"203.0.113.5 1;",
		"1.10.16.0/20 1;",
		"192.0.2.0/24 1;",
		"2001:db8::/32 1;",
	}
	for bad in ("999.1.2.3", "not-an-ip", "rm -rf", "10.0.0.0/8", "300.1.1.0", "zzzz"):
		assert bad not in text


def test_updater_allowlist_overrides_exact_entries(tmp_path):
	tor, drop4, drop6 = _fixtures(tmp_path)
	result = _run(
		tmp_path,
		tor=tor,
		drop4=drop4,
		drop6=drop6,
		allow="198.51.100.10 192.0.2.0/24",
	)
	assert result.returncode == 0, result.stderr

	entries = _entry_lines(tmp_path / "blocklists" / "blocked-ips.conf")
	assert "198.51.100.10 0;" in entries
	assert "192.0.2.0/24 0;" in entries
	assert "198.51.100.10 1;" not in entries
	assert "203.0.113.5 1;" in entries


def test_updater_rejects_invalid_allowlist_entry(tmp_path):
	tor, drop4, drop6 = _fixtures(tmp_path)
	result = _run(
		tmp_path,
		tor=tor,
		drop4=drop4,
		drop6=drop6,
		allow="198.51.100.10 bad-entry",
	)
	assert result.returncode != 0
	assert "IP_BLOCKLIST_ALLOW" in result.stderr
	assert not (tmp_path / "blocklists" / "blocked-ips.conf").exists()


def test_updater_uses_cache_within_refresh_window_and_force_refreshes(tmp_path):
	tor, drop4, drop6 = _fixtures(tmp_path)
	first = _run(tmp_path, tor=tor, drop4=drop4, drop6=drop6)
	assert first.returncode == 0, first.stderr
	output = tmp_path / "blocklists" / "blocked-ips.conf"
	assert "198.51.100.10 1;" in output.read_text(encoding="utf-8")

	_write(tor, "198.51.100.77\n")
	second = _run(tmp_path, tor=tor, drop4=drop4, drop6=drop6)
	assert second.returncode == 0, second.stderr
	assert "198.51.100.77" not in output.read_text(encoding="utf-8")

	forced = _run(
		tmp_path,
		tor=tor,
		drop4=drop4,
		drop6=drop6,
		extra_env={"IP_BLOCKLIST_FORCE_REFRESH": "1"},
	)
	assert forced.returncode == 0, forced.stderr
	assert "198.51.100.77 1;" in output.read_text(encoding="utf-8")


def test_updater_keeps_old_cache_on_download_failure_and_rejects_invalid_payload(tmp_path):
	tor, drop4, drop6 = _fixtures(tmp_path)
	first = _run(tmp_path, tor=tor, drop4=drop4, drop6=drop6)
	assert first.returncode == 0, first.stderr
	output = tmp_path / "blocklists" / "blocked-ips.conf"
	original = output.read_text(encoding="utf-8")

	# Пустой ответ на обновлении при наличии кэша: используем кэш, не падаем.
	_write(tor, "")
	kept = _run(
		tmp_path,
		tor=tor,
		drop4=drop4,
		drop6=drop6,
		extra_env={"IP_BLOCKLIST_FORCE_REFRESH": "1"},
	)
	assert kept.returncode == 0, kept.stderr
	assert output.read_text(encoding="utf-8") == original

	# Невалидное содержимое (HTML вместо списка) не должно затирать конфиг.
	_write(tor, "<html>not a list</html>\n")
	invalid = _run(
		tmp_path,
		tor=tor,
		drop4=drop4,
		drop6=drop6,
		extra_env={"IP_BLOCKLIST_FORCE_REFRESH": "1"},
	)
	assert invalid.returncode != 0
	assert output.read_text(encoding="utf-8") == original


def test_updater_reloads_nginx_only_when_list_changes(tmp_path):
	tor, drop4, drop6 = _fixtures(tmp_path)
	log = tmp_path / "docker.log"
	bin_dir = _fake_docker(tmp_path, log=log)

	first = _run(tmp_path, tor=tor, drop4=drop4, drop6=drop6, reload=True, fake_bin=bin_dir)
	assert first.returncode == 0, first.stderr
	calls = log.read_text(encoding="utf-8").splitlines()
	assert any("nginx -t -q" in call for call in calls)
	assert any("nginx -s reload" in call for call in calls)

	log.write_text("", encoding="utf-8")
	second = _run(tmp_path, tor=tor, drop4=drop4, drop6=drop6, reload=True, fake_bin=bin_dir)
	assert second.returncode == 0, second.stderr
	assert log.read_text(encoding="utf-8").strip() == ""


def test_updater_restores_previous_file_when_nginx_test_fails(tmp_path):
	tor, drop4, drop6 = _fixtures(tmp_path)
	log = tmp_path / "docker.log"
	bin_dir = _fake_docker(tmp_path, log=log)
	first = _run(tmp_path, tor=tor, drop4=drop4, drop6=drop6, reload=True, fake_bin=bin_dir)
	assert first.returncode == 0, first.stderr
	output = tmp_path / "blocklists" / "blocked-ips.conf"
	original = output.read_text(encoding="utf-8")

	_write(tor, "198.51.100.88\n")
	failed = _run(
		tmp_path,
		tor=tor,
		drop4=drop4,
		drop6=drop6,
		reload=True,
		fake_bin=bin_dir,
		extra_env={"FAKE_DOCKER_FAIL": "1", "IP_BLOCKLIST_FORCE_REFRESH": "1"},
	)
	assert failed.returncode != 0
	assert output.read_text(encoding="utf-8") == original
