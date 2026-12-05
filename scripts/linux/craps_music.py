#!/usr/bin/env python3
"""Keep a standalone yt-dlp executable for the Craps Night service."""
import argparse
import fcntl
import hashlib
import json
import logging
from pathlib import Path
import platform
import re
import signal
import subprocess
import sys
import tempfile
import urllib.request

RELEASE_API = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest"
DOWNLOAD_ROOT = "https://github.com/yt-dlp/yt-dlp/releases/download"
VERSION = re.compile(r"[0-9]{4}\.[0-9]{2}\.[0-9]{2}(?:\.[0-9]+)?")


def fetch(url, limit):
    request = urllib.request.Request(url, headers={"User-Agent": "CrapsTV"})
    with urllib.request.urlopen(request, timeout=5) as response:
        content = response.read(limit + 1)
    if len(content) > limit:
        raise ValueError("yt-dlp release response exceeded its size limit")
    return content


def installed_version(path):
    if not path.is_file():
        return None
    try:
        value = subprocess.check_output(
            [str(path), "--ignore-config", "--version"], text=True,
            stderr=subprocess.DEVNULL, timeout=3,
        ).strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return value if VERSION.fullmatch(value) else None


def update(target):
    target.parent.mkdir(parents=True, exist_ok=True)
    with (target.parent / ".yt-dlp.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return install_latest(target)


def release_asset():
    # Use the smaller Python launcher when the host can run it. The bundled
    # Linux executables also support distributions with an older system Python.
    if sys.platform == "linux" and sys.version_info < (3, 11):
        suffix = {"x86_64": "", "aarch64": "_aarch64"}.get(platform.machine())
        if suffix is not None:
            return f"yt-dlp_linux{suffix}", 64 * 1024 * 1024
    return "yt-dlp", 16 * 1024 * 1024


def install_latest(target):
    current = installed_version(target)
    release = json.loads(fetch(RELEASE_API, 256 * 1024))
    version = release.get("tag_name", "") if isinstance(release, dict) else ""
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError("Invalid yt-dlp release version")
    if current and tuple(map(int, current.split("."))) >= tuple(map(int, version.split("."))):
        return current

    asset, size_limit = release_asset()
    base = f"{DOWNLOAD_ROOT}/{version}"
    manifest = fetch(f"{base}/SHA2-256SUMS", 64 * 1024).decode()
    match = re.search(rf"^([0-9a-f]{{64}})[ \t]+\*?{re.escape(asset)}[ \t]*$", manifest, re.MULTILINE)
    if not match:
        raise ValueError("Missing checksum for the standalone yt-dlp executable")
    payload = fetch(f"{base}/{asset}", size_limit)
    if hashlib.sha256(payload).hexdigest() != match[1]:
        raise ValueError("yt-dlp executable checksum mismatch")

    # Validate off to the side. A partial download or canceled launch leaves
    # the previous executable in place.
    with tempfile.TemporaryDirectory(prefix=".yt-dlp-", dir=target.parent) as directory:
        candidate = Path(directory) / "yt-dlp"
        candidate.write_bytes(payload)
        candidate.chmod(0o755)
        if installed_version(candidate) != version:
            raise ValueError("Downloaded yt-dlp failed its version check")
        candidate.replace(target)
    return version


def stop(_signal, _frame):
    raise SystemExit(1)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    args = parser.parse_args()
    try:
        print(f"yt-dlp {update(args.target)}")
    except (OSError, ValueError) as error:
        logging.warning("Could not refresh yt-dlp: %s", error)
        previous = installed_version(args.target)
        if not previous:
            raise SystemExit(1)
        print(f"Keeping yt-dlp {previous}")
