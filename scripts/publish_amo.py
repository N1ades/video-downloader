#!/usr/bin/env python3
"""Submit Video Downloader to Mozilla Add-ons (AMO) via official API v5.

Reads AMO_JWT_ISSUER and AMO_JWT_SECRET from environment variables.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ZIP_PATH = ROOT / "dist" / "video-downloader-firefox.zip"
ICON_PATH = ROOT / "extension" / "icons" / "128.png"
SCREENSHOT_PATH = ROOT / "dist" / "store" / "amo-screenshot-1280x800.png"
BASE = "https://addons.mozilla.org/api/v5"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def make_jwt(issuer: str, secret: str) -> str:
    now = int(time.time())
    header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = b64url(
        json.dumps(
            {
                "iss": issuer,
                "jti": secrets.token_hex(12),
                "iat": now,
                "exp": now + 180,
            },
            separators=(",", ":"),
        ).encode()
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = b64url(hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def encode_multipart(fields: dict[str, str], files: list[tuple[str, str, str, bytes]]) -> tuple[bytes, str]:
    boundary = f"----VideoDownloaderBoundary{secrets.token_hex(12)}"
    parts: list[bytes] = []
    for key, val in fields.items():
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{val}\r\n'.encode("utf-8")
        )
    for field_name, filename, content_type, data in files:
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n".encode("utf-8")
            + data
            + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def api_req(
    method: str,
    path: str,
    issuer: str,
    secret: str,
    *,
    json_body: dict | None = None,
    multipart: tuple[dict[str, str], list[tuple[str, str, str, bytes]]] | None = None,
) -> dict:
    url = f"{BASE}{path}"
    headers = {
        "Authorization": f"JWT {make_jwt(issuer, secret)}",
        "Accept": "application/json",
    }
    data: bytes | None = None
    if json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    elif multipart is not None:
        data, content_type = encode_multipart(multipart[0], multipart[1])
        headers["Content-Type"] = content_type

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")
        print(f"HTTP {err.code} {method} {path}: {body}", file=sys.stderr)
        raise


def main() -> None:
    issuer = os.environ["AMO_JWT_ISSUER"].strip()
    secret = os.environ["AMO_JWT_SECRET"].strip()
    mediabunny_sha = hashlib.sha256(
        (ROOT / "extension" / "vendor" / "mediabunny-1.66.7.mjs").read_bytes()
    ).hexdigest()

    print("1. Uploading Firefox ZIP to AMO...")
    up = api_req(
        "POST",
        "/addons/upload/",
        issuer,
        secret,
        multipart=(
            {"channel": "listed"},
            [("upload", ZIP_PATH.name, "application/zip", ZIP_PATH.read_bytes())],
        ),
    )
    uuid = up["uuid"]
    print(f"   upload uuid={uuid} processed={up.get('processed')} valid={up.get('valid')}")

    for _ in range(45):
        if up.get("processed"):
            break
        time.sleep(2)
        up = api_req("GET", f"/addons/upload/{uuid}/", issuer, secret)
        print(f"   poll processed={up.get('processed')} valid={up.get('valid')}")

    if not up.get("valid"):
        print("Validation failed:", json.dumps(up, indent=2, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)

    print("2. Creating listed add-on on AMO...")
    payload = {
        "slug": "video-downloader-mp4-gif",
        "default_locale": "en-US",
        "categories": {"firefox": ["download-management", "photos-music-videos"]},
        "name": {
            "en-US": "Video Downloader: YouTube, SoundCloud, IG, X",
            "ru": "Video Downloader: YouTube, SoundCloud, IG, X",
        },
        "summary": {
            "en-US": "Save MP4 videos from YouTube, Instagram and X, public SoundCloud audio as MP3 or M4A, and looping GIFs from X. Processes media locally with zero tracking.",
            "ru": "Скачивайте видео MP4 с YouTube, Instagram и X, открытые треки SoundCloud в MP3/M4A и зацикленные GIF с X. Полностью локальная обработка без трекинга.",
        },
        "description": {
            "en-US": (
                "Save videos from YouTube, Instagram, and X as MP4, download public SoundCloud tracks as MP3 or M4A, "
                "and export looping GIFs from X. All media packaging and GIF encoding runs locally in the current tab "
                "with no external servers, no accounts, and no analytics.\n\n"
                "How to use:\n"
                "• YouTube: Hover over the player and click ↓ MP4 in the upper left to save the video or finished livestream "
                "replay with audio (joins original tracks locally without re-encoding; skips DRM-protected streams).\n"
                "• X (Twitter): Click ↓ MP4 or ↓ GIF in the action row below any post to save full-resolution MP4 video "
                "or convert clips and GIF posts locally into looping GIFs.\n"
                "• Instagram: Click ↓ MP4 in the upper left of a post, Reel, or carousel slide to save the available MP4 with audio.\n"
                "• SoundCloud: Open a public track page and click ↓ Audio on the cover art to save the full public stream as MP3 or M4A "
                "without signing in, keeping track metadata.\n\n"
                "Privacy:\n"
                "Processes media locally in your browser. Collects no personal data, runs no analytics or telemetry, "
                "and contacts only the active site's own media hosts when you click Download."
            ),
            "ru": (
                "Сохраняйте видео с YouTube, Instagram и X в формате MP4, скачивайте открытые треки SoundCloud в MP3 или M4A "
                "и экспортируйте зацикленные GIF из X. Вся сборка медиафайлов и кодирование GIF выполняются локально в текущей "
                "вкладке — без сторонних серверов, аккаунтов и аналитики.\n\n"
                "Как пользоваться:\n"
                "• YouTube: наведите курсор на плеер и нажмите «↓ MP4» в левом верхнем углу — расширение буферизует "
                "оригинальные дорожки видео и звука и соберёт MP4 без перекодирования (защищённые DRM потоки пропускаются).\n"
                "• X (Twitter): нажмите «↓ MP4» или «↓ GIF» в строке действий под постом, чтобы сохранить видео в максимальном "
                "качестве или локально сконвертировать ролик/GIF-пост в зацикленный GIF.\n"
                "• Instagram: нажмите «↓ MP4» в левом верхнем углу поста, Reels или слайда карусели.\n"
                "• SoundCloud: откройте страницу публичного трека и нажмите «↓ Аудио» на обложке, чтобы скачать полную "
                "открытую запись в MP3 или M4A без входа в аккаунт.\n\n"
                "Приватность:\n"
                "Расширение не собирает персональные данные и не использует аналитику или трекинг."
            ),
        },
        "privacy_policy": {
            "en-US": (
                "Video Downloader does not collect, store, sell, or share any personal data, browsing history, or analytics. "
                "All media packaging and GIF encoding occur locally in the browser. When you click Download, requests go only "
                "to the supported site and its media CDN hosts (plus X's public embed endpoint cdn.syndication.twimg.com "
                "without cookies only as a fallback). Full policy: https://github.com/N1ades/video-downloader/blob/master/PRIVACY.md"
            ),
            "ru": (
                "Расширение не собирает, не хранит и не передаёт персональные данные, историю просмотров или аналитику. "
                "Обработка медиа происходит локально в браузере; сетевые запросы выполняются только к медиа-серверам "
                "поддерживаемых сайтов при нажатии кнопки скачивания. Подробнее: "
                "https://github.com/N1ades/video-downloader/blob/master/PRIVACY.md"
            ),
        },
        "homepage": {"en-US": "https://github.com/N1ades/video-downloader"},
        "support_url": {"en-US": "https://github.com/N1ades/video-downloader/issues"},
        "tags": ["download", "music", "social media"],
        "version": {
            "upload": uuid,
            "license": "MPL-2.0",
            "compatibility": ["firefox"],
            "approval_notes": (
                "All first-party JavaScript and CSS files are unminified, human-readable source code directly in the ZIP "
                "(built cleanly from https://github.com/N1ades/video-downloader via `python scripts/build.py` using only the "
                "Python standard library).\n\n"
                "The only third-party file is `vendor/mediabunny-1.66.7.mjs`, which is the unmodified official browser build "
                "of Mediabunny 1.66.7 (MPL 2.0):\n"
                "- npm package: https://www.npmjs.com/package/mediabunny/v/1.66.7\n"
                "- TypeScript source archive: https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.7.tgz\n"
                f"- SHA-256: {mediabunny_sha}\n\n"
                "Notes on review policies:\n"
                "- Local-only processing; no analytics, telemetry, remote code execution, or external backend servers "
                "(`data_collection_permissions.required: ['none']`).\n"
                "- Never bypasses DRM: YouTube checks `video.mediaKeys` and refuses encrypted/live streams; Firefox build "
                "downloads only public unencrypted SoundCloud streams and skips `ctr-encrypted-hls`."
            ),
        },
    }
    created = api_req("POST", "/addons/addon/", issuer, secret, json_body=payload)
    slug = created.get("slug") or created.get("guid")
    print(f"   CREATED add-on! id={created.get('id')} slug={slug} status={created.get('status')}")

    print("3. Uploading 128x128 store icon...")
    api_req(
        "PATCH",
        f"/addons/addon/{slug}/",
        issuer,
        secret,
        multipart=({}, [("icon", ICON_PATH.name, "image/png", ICON_PATH.read_bytes())]),
    )
    print("   Icon uploaded!")

    if SCREENSHOT_PATH.is_file():
        print("4. Uploading 1280x800 screenshot...")
        res = api_req(
            "POST",
            f"/addons/addon/{slug}/previews/",
            issuer,
            secret,
            multipart=(
                {"position": "0"},
                [("image", SCREENSHOT_PATH.name, "image/png", SCREENSHOT_PATH.read_bytes())],
            ),
        )
        preview_id = res["id"]
        api_req(
            "PATCH",
            f"/addons/addon/{slug}/previews/{preview_id}/",
            issuer,
            secret,
            json_body={
                "position": 0,
                "caption": {
                    "en-US": "Save MP4 videos from YouTube, Instagram and X, looping GIFs from X, and public SoundCloud audio tracks locally.",
                    "ru": "Сохраняйте видео MP4 с YouTube, Instagram и X, зацикленные GIF с X и открытые треки SoundCloud локально.",
                },
            },
        )
        print(f"   Uploaded preview id={preview_id}")

    print(f"\nDONE! Developer Hub: https://addons.mozilla.org/en-US/developers/addon/{slug}/edit")
    print(f"Public listing URL (once approved): https://addons.mozilla.org/en-US/firefox/addon/{slug}/")


if __name__ == "__main__":
    main()
