"""Run deterministic checks on both release packages without live social sites."""
import os
from pathlib import Path
import subprocess
import sys

COMMON = [
    "youtube_buffer_events", "youtube_interrupted_av1", "youtube_player_error",
    "youtube", "feed_recycling", "x_video_page_sources", "instagram_controls", "soundcloud",
]

if __name__ == "__main__":
    for browser in ("chrome", "firefox"):
        tests = COMMON.copy()
        if browser == "chrome":
            # These fixtures use Chromium tab audio capture or inspect its service worker.
            tests.extend(["soundcloud_recording", "instagram_carousel_in_feed", "instagram_reels_and_fallbacks"])
        print(f"Testing {browser}", flush=True)
        subprocess.run(
            [sys.executable, "-B", str(Path(__file__).with_name("test_browser.py")), "-v",
             *(f"DownloadTest.test_{name}" for name in tests)],
            env={**os.environ, "TEST_BROWSER": browser, "TEST_PACKAGES": "1", "PYTHONIOENCODING": "utf-8"},
            check=True,
        )
