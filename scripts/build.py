"""Build reproducible extension archives from the shared source tree."""
import hashlib
import json
import os
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "extension"
DIST = ROOT / "dist"


def build():
    manifest = json.loads((SOURCE / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    tag = os.environ.get("GITHUB_REF", "")
    if tag.startswith("refs/tags/") and tag != "refs/tags/v" + version:
        raise SystemExit(f"The release tag must be v{version}")
    files = {path: (SOURCE / path).read_bytes() for path in [
        "background.js", "button.css", "content.js", "convert.js", "gif.js",
        "instagram-page.js", "instagram.js", "soundcloud-record.js", "soundcloud.js",
        "video.js", "x-page.js", "youtube-page.js", "youtube.js",
        *manifest["icons"].values(),
        "vendor/mediabunny-1.66.7.mjs", "vendor/mediabunny-LICENSE.txt",
    ]}
    DIST.mkdir(exist_ok=True)
    checksums = []
    for browser in ("chromium", "firefox"):
        config = manifest.copy()
        if browser == "firefox":
            config["name"] = "Video Downloader: YouTube, SoundCloud, IG, X"
            config.pop("action")
            config["permissions"] = [p for p in config["permissions"] if p not in ("activeTab", "tabCapture")]
            config["background"] = {"scripts": ["video.js", "background.js"]}
            config["browser_specific_settings"] = {"gecko": {
                "id": "video-downloader@n1ades.github.io",
                "strict_min_version": "142.0",
                "data_collection_permissions": {"required": ["none"]},
            }}
        files["manifest.json"] = (json.dumps(config, indent=2, ensure_ascii=False) + "\n").encode()
        archive = DIST / f"video-downloader-{browser}.zip"
        with zipfile.ZipFile(archive, "w") as out:
            for name, data in sorted(files.items()):
                entry = zipfile.ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                out.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        checksums.append(f"{digest}  {archive.name}\n")
        print(f"{archive.name}  v{version}  {digest}")
    (DIST / "SHA256SUMS.txt").write_bytes("".join(checksums).encode())

    # Store-compliant Chromium package: omits YouTube and tab-audio recording.
    store_dir = DIST / "store"
    store_dir.mkdir(exist_ok=True)
    store_config = manifest.copy()
    store_config["name"] = "Video Downloader for SoundCloud, Instagram and X"
    store_config["description"] = "Save MP4 videos from Instagram and X, public SoundCloud audio as MP3 or M4A, and looping GIFs from X."
    store_config.pop("action", None)
    store_config["permissions"] = ["downloads"]
    store_config["web_accessible_resources"] = [{
        "resources": ["vendor/mediabunny-1.66.7.mjs"],
        "matches": ["https://soundcloud.com/*"],
    }]
    store_config["content_scripts"] = [
        {**script, "js": [f for f in script["js"] if f != "soundcloud-record.js"]}
        if "js" in script else script
        for script in manifest["content_scripts"]
        if not any("youtube.com" in m for m in script["matches"])
    ]
    store_files = {
        name: data for name, data in files.items()
        if name not in ("manifest.json", "youtube.js", "youtube-page.js", "soundcloud-record.js")
    }
    store_files["manifest.json"] = (json.dumps(store_config, indent=2, ensure_ascii=False) + "\n").encode()
    store_archive = store_dir / "video-downloader-chrome-store.zip"
    with zipfile.ZipFile(store_archive, "w") as out:
        for name, data in sorted(store_files.items()):
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            out.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    store_digest = hashlib.sha256(store_archive.read_bytes()).hexdigest()
    print(f"store/{store_archive.name}  v{version}  {store_digest}")


if __name__ == "__main__":
    build()
