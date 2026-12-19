"""Exercise the unpacked extension or the packaged browser builds."""

import json
import os
import re
import socket
import subprocess
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from shutil import copyfile

from PIL import Image, ImageChops
from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright


EXTENSION = Path(__file__).resolve().parents[1] / "extension"
POST = "https://x.com/KisakisHusband/status/2127641264816533853"
VIDEO_POST = "https://x.com/ShitpostGate/status/2127798584867487984"
INSTAGRAM = "https://www.instagram.com"


class DownloadTest(unittest.TestCase):
    def setUp(self):
        profile = tempfile.TemporaryDirectory()
        self.addCleanup(profile.cleanup)
        default = Path(profile.name) / "Default"
        default.mkdir()
        self.downloads = Path(profile.name) / "downloads"
        self.downloads.mkdir()
        (default / "Preferences").write_text(json.dumps({
            "download": {"default_directory": str(self.downloads), "prompt_for_download": False},
        }), encoding="utf-8")
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        dist = EXTENSION.parent / "dist"
        self.firefox = os.environ.get("TEST_BROWSER") == "firefox"
        if self.firefox:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = str(sock.getsockname()[1])
            self.context = pw.firefox.launch_persistent_context(
                profile.name, headless=True, locale="ru-RU", args=["--remote-debugging-port", port],
                firefox_user_prefs={"browser.download.folderList": 2, "browser.download.dir": str(self.downloads)})
            self.addCleanup(self.context.close)
            self.page = self.context.pages[0]
            subprocess.run(["node", str(Path(__file__).with_name("install-firefox.mjs")), port,
                            str(dist / "video-downloader-firefox.zip")], check=True, timeout=20)
            return
        self.unpacked = EXTENSION
        if os.environ.get("TEST_PACKAGES") == "1":
            self.unpacked = Path(profile.name) / "unpacked"
            with zipfile.ZipFile(dist / "video-downloader-chromium.zip") as archive:
                archive.extractall(self.unpacked)
        capture_test = self._testMethodName == "test_soundcloud_recording"
        self.context = pw.chromium.launch_persistent_context(
            profile.name,
            channel=os.environ.get("TEST_BROWSER", "chrome"),
            headless=True,
            args=["--enable-unsafe-extension-debugging"],
            ignore_default_args=["--disable-extensions"] + (["--mute-audio"] if capture_test else []),
            locale="ru-RU",
        )
        self.addCleanup(self.context.close)
        self.page = self.context.pages[0]
        self.chrome = self.context.browser.new_browser_cdp_session()
        self.extension_id = self.chrome.send("Extensions.loadUnpacked", {"path": str(self.unpacked)})["id"]
        session = self.context.new_cdp_session(self.page)
        version = session.send("Browser.getVersion")["product"].split("/")[-1]
        session.send("Network.setUserAgentOverride", {
            "userAgent": f"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{version} Safari/537.36",
        })

    def open_x_post(self, url):
        page = self.page
        consent = page.get_by_role("button", name=re.compile("Отказаться от несущественных|Refuse non-essential", re.I)).first
        page.goto(url, wait_until="load")
        try:
            consent.wait_for(state="visible", timeout=3500)
        except PlaywrightTimeout:
            return
        consent.press("Enter")
        consent.wait_for(state="hidden")

    def test_post(self):
        page = self.page
        post = page.locator("article").filter(has_text="only 25 days away").first
        button = post.get_by_role("button", name="Скачать GIF", exact=True)
        for width in (390, 1280):
            page.set_viewport_size({"width": width, "height": 850})
            self.open_x_post(POST)
            button.wait_for(timeout=25000)
            expect(button).to_have_count(1)
            button.evaluate("b => b.scrollIntoView({block: 'center', behavior: 'instant'})")
            button.click(trial=True)
            expect(button).to_be_in_viewport(ratio=1)
        # Fail only the extension's fetch. The next click must recover.
        media = "**/tweet_video/*.mp4"
        page.route(media, lambda route: route.abort() if route.request.resource_type == "fetch" else route.continue_())
        button.click()
        post.get_by_title(re.compile("Не удалось")).wait_for()
        page.unroute(media)
        with page.expect_download(timeout=120000) as event:
            button.click()
        download = event.value
        self.assertEqual(download.suggested_filename, "KisakisHusband-2127641264816533853.gif")
        self.assertIsNone(download.failure())
        if output := os.environ.get("XGIF_TEST_OUTPUT"):
            download.save_as(Path(output) / download.suggested_filename)
        with Image.open(download.path()) as gif:
            self.assertEqual((gif.format, gif.size, gif.info.get("loop")), ("GIF", (600, 600), 0))
            self.assertGreater(gif.n_frames, 1)
            first = gif.convert("RGB")
            elapsed, changed = 0, False
            for frame in range(gif.n_frames):
                gif.seek(frame)
                elapsed += gif.info["duration"]
                changed |= bool(ImageChops.difference(first, gif.convert("RGB")).getbbox())
            self.assertTrue(changed)
            self.assertAlmostEqual(elapsed, 2430, delta=10)
            print(f"{download.suggested_filename} | {gif.size} | {gif.n_frames} frames | {elapsed} ms | loop forever")

    def wait_for_mp4(self, path, button):
        # Firefox reserves a zero-byte destination while writing its .part file.
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if path.is_file() and path.stat().st_size and not list(self.downloads.glob("*.part")):
                return
            self.page.wait_for_timeout(200)
        self.fail(f"MP4 download missing ({button.get_attribute('title')})")

    def test_video_post(self):
        page = self.page
        # CDP's "allow" download handler discards the extension's suggested filename.
        # Exercise the browser's regular download manager and profile preferences.
        if not self.firefox:
            self.context.browser.new_browser_cdp_session().send("Browser.setDownloadBehavior", {"behavior": "default"})
        self.open_x_post(VIDEO_POST)
        post = page.locator("article").filter(has=page.locator('a[href$="/2127798584867487984"]')).first
        button = post.get_by_role("button", name="Скачать видео", exact=True)
        expect(button).to_have_count(1, timeout=25000)
        expect(post.get_by_role("button", name="Скачать GIF", exact=True)).to_have_count(0)
        for width in (390, 1280):
            page.set_viewport_size({"width": width, "height": 850})
            button.evaluate("b => b.scrollIntoView({block: 'center', behavior: 'instant'})")
            button.click(trial=True)
        button.click()
        path = self.downloads / "ShitpostGate-2127798584867487984.mp4"
        self.wait_for_mp4(path, button)
        player = self.context.new_page()
        player.set_content('<input type="file"><video muted></video>')
        player.locator("input").set_input_files(path)
        width, height, duration = player.evaluate("""async () => {
          const v = document.querySelector("video");
          const loaded = new Promise((ok, fail) => { v.onloadeddata = ok; v.onerror = fail; });
          v.src = URL.createObjectURL(document.querySelector("input").files[0]);
          await loaded;
          return [v.videoWidth, v.videoHeight, v.duration];
        }""")
        self.assertEqual((width, height), (480, 528))
        self.assertAlmostEqual(duration, 25, delta=0.15)
        if output := os.environ.get("XGIF_TEST_OUTPUT"):
            copyfile(path, Path(output) / path.name)
        print(f"{path.name} | {width}x{height} | {duration:.3f} s | {path.stat().st_size} bytes")

    def test_x_video_as_gif(self):
        page = self.page
        page.set_viewport_size({"width": 390, "height": 850})
        self.open_x_post(VIDEO_POST)
        post = page.locator("article").filter(has=page.locator('a[href$="/2127798584867487984"]')).first
        button = post.get_by_role("button", name="Скачать видео как GIF", exact=True)
        expect(button).to_have_count(1, timeout=10000)
        button.evaluate("b => b.scrollIntoView({block:'center', behavior:'instant'})")
        button.click(trial=True)
        with page.expect_download(timeout=180000) as event:
            button.click()
        download = event.value
        self.assertEqual(download.suggested_filename, "ShitpostGate-2127798584867487984.gif")
        self.assertIsNone(download.failure())
        with Image.open(download.path()) as gif:
            self.assertEqual((gif.format, gif.size, gif.info.get("loop")), ("GIF", (480, 528), 0))
            self.assertGreater(gif.n_frames, 1)
            first = gif.convert("RGB")
            gif.seek(gif.n_frames // 2)
            self.assertTrue(ImageChops.difference(first, gif.convert("RGB")).getbbox())
            duration = 0
            for frame in range(gif.n_frames):
                gif.seek(frame)
                duration += gif.info["duration"]
            self.assertAlmostEqual(duration, 25030, delta=100)
            print(f"{download.suggested_filename} | {gif.n_frames} frames | {duration} ms")

    def test_instagram_post_and_reel(self):
        if not self.firefox:
            self.context.browser.new_browser_cdp_session().send("Browser.setDownloadBehavior", {"behavior": "default"})
        consent = self.page.get_by_role("button", name=re.compile("Отклонить необязательные|Decline optional", re.I)).first
        self.page.add_locator_handler(consent, lambda: consent.press("Enter"))
        close = self.page.locator('svg[aria-label="Закрыть"], svg[aria-label="Close"]').first
        self.page.add_locator_handler(close, lambda: close.click())
        for path, code, duration in (("p", "aye83DjauH", 8.74), ("reel", "DWmSvgPih5u", 52.68), ("reels", "DWmSvgPih5u", 52.68)):
            with self.subTest(path=path):
                page = self.page
                target = self.downloads / f"Instagram-{code}.mp4"
                target.unlink(missing_ok=True)
                page.goto(f"{INSTAGRAM}/{path}/{code}/", wait_until="domcontentloaded")
                button = page.get_by_role("button", name="Скачать видео из Instagram", exact=True).first
                expect(button).to_be_visible(timeout=12000)
                button.click()
                self.wait_for_mp4(target, button)
                player = self.context.new_page()
                try:
                    player.set_content('<input type="file"><video muted></video>')
                    player.locator("input").set_input_files(target)
                    result = player.evaluate("""async checkAudio => {
                      const file = document.querySelector("input").files[0];
                      const v = document.querySelector("video");
                      const loaded = new Promise((ok,fail) => {v.onloadeddata=ok; v.onerror=fail;});
                      v.src = URL.createObjectURL(file);
                      await loaded;
                      let channels = 0;
                      if (checkAudio) {
                        const audio = new AudioContext();
                        const track = await audio.decodeAudioData(await file.arrayBuffer());
                        channels = track.numberOfChannels;
                        await audio.close();
                      }
                      return [v.videoWidth, v.videoHeight, v.duration, channels];
                    }""", path in ("reel", "reels"))
                    width, height, seconds, channels = result
                    self.assertGreater(min(width, height), 0)
                    self.assertAlmostEqual(seconds, duration, delta=0.25)
                    if path in ("reel", "reels"):
                        self.assertEqual(channels, 2)
                    print(f"{target.name} ({path}) | {width}x{height} | {seconds:.2f} s")
                finally:
                    player.close()

    def test_instagram_carousel_in_feed(self):
        page = self.page
        url = INSTAGRAM + "/"
        poster = "https://scontent.cdninstagram.com/photo.jpg"
        page.route(url, lambda route: route.fulfill(content_type="text/html", body=f"""
            <main><article><a href="/p/Carousel1/">Post</a>
            <ul><li><img alt="photo"></li><li><video poster="{poster}"></video></li></ul></article>
            <article><a href="/p/Neighbor2/">Neighbor</a><video></video></article></main>
        """))
        page.route(poster, lambda route: route.abort())
        first_url = "https://scontent.cdninstagram.com/first.mp4"
        second_url = "https://scontent.cdninstagram.com/second.mp4"
        media = {"shortcode": "Carousel1", "edge_sidecar_to_children": {"edges": [
            {"node": {"is_video": True, "video_url": first_url}},
            {"node": {"is_video": True, "display_url": poster, "video_url": second_url}},
        ]}}
        data = {"contextJSON": json.dumps({"gql_data": {"shortcode_media": media}})}
        embed = url + "p/Carousel1/embed/"
        page.route(embed, lambda route: route.fulfill(content_type="text/html", body=json.dumps(data)))
        page.goto(url)
        button = page.locator("article").first.get_by_role("button", name="Скачать видео из Instagram")
        expect(button).to_have_count(1)
        # Observe which request would go to the native download manager without contacting a CDN.
        workers = [w for w in self.context.service_workers if w.url.startswith("chrome-extension://")]
        worker = workers[0] if workers else self.context.wait_for_event("serviceworker")
        worker.evaluate("""() => { chrome.downloads.download = async ({url, filename}) => {
          globalThis.requestedClip = [url, filename]; return 1;
        }; }""")
        with page.expect_response(embed):
            button.click()
        expect(button).to_have_text("↓ MP4")
        self.assertEqual(worker.evaluate("globalThis.requestedClip"), [second_url, "Instagram-Carousel1-2.mp4"])
        page.locator("article").first.locator("video").evaluate("v => v.remove()")
        expect(button).to_have_count(0)
        expect(page.get_by_role("button", name="Скачать видео из Instagram")).to_have_count(1)

    def test_instagram_reels_and_fallbacks(self):
        page = self.page
        # 1. /reels/ feed with multiple players, /reels/audio/ link, and React fiber progressive MP4.
        reels_url = INSTAGRAM + "/reels/"
        reel_mp4 = "https://scontent.cdninstagram.com/reel_hd.mp4"
        page.route(reels_url, lambda route: route.fulfill(content_type="text/html", body="""
            <main>
              <div><a href="/reels/audio/12345/">Audio</a><video id="v1"></video></div>
              <div><a href="/creator/reels/">Creator</a><video id="v2"></video></div>
            </main>
            <script>
              const v1 = document.getElementById("v1");
              v1.__reactFiber$test = {
                memoizedProps: {
                  coreVideoPlayerMetaData: { videoFBID: "3865859759417204334" },
                  implementations: [{ data: { hdSrc: "%s" } }],
                },
                return: null,
              };
            </script>
        """ % reel_mp4))
        page.goto(reels_url)
        buttons = page.get_by_role("button", name="Скачать видео из Instagram")
        expect(buttons).to_have_count(2)
        workers = [w for w in self.context.service_workers if w.url.startswith("chrome-extension://")]
        worker = workers[0] if workers else self.context.wait_for_event("serviceworker")
        worker.evaluate("""() => { chrome.downloads.download = async ({url, filename}) => {
          globalThis.requestedClip = [url, filename]; return 1;
        }; }""")
        buttons.first.click()
        expect(buttons.first).to_have_text("↓ MP4")
        self.assertEqual(worker.evaluate("globalThis.requestedClip"), [reel_mp4, "Instagram-DWmSvgPih5u.mp4"])

        # 2. Virtualized multi-video carousel without poster, with contextJSON=null in /embed/,
        #    resolved via SSR video_versions and <hr>-separated related videos below.
        post_url = INSTAGRAM + "/p/PostCode1/"
        slide3_mp4 = "https://scontent.cdninstagram.com/slide3.mp4"
        sjs = json.dumps({"data": {"shortcode": "PostCode1", "carousel_media": [
            {"pk": "100"},
            {"pk": "200", "video_versions": [{"type": 101, "url": "https://scontent.cdninstagram.com/slide2.mp4"}]},
            {"pk": "300", "video_versions": [{"type": 101, "url": slide3_mp4}]},
        ]}})
        page.route(post_url, lambda route: route.fulfill(content_type="text/html", body=f"""
            <main>
              <div>
                <ul style="list-style:none;padding:0;margin:0">
                  <li style="transform: translateX(1349px); width: 1px;"></li>
                  <li style="transform: translateX(900px); width: 450px;"><video style="width:450px;height:600px"></video></li>
                </ul>
              </div>
              <hr>
              <div><video style="width:200px;height:200px"></video></div>
            </main>
            <script type="application/json">{sjs}</script>
        """))
        page.route(post_url + "embed/", lambda route: route.fulfill(
            content_type="text/html", body='{"contextJSON":null}'))
        page.goto(post_url)
        post_buttons = page.get_by_role("button", name="Скачать видео из Instagram")
        expect(post_buttons).to_have_count(2)
        post_buttons.first.click()
        expect(post_buttons.first).to_have_text("↓ MP4")
        self.assertEqual(worker.evaluate("globalThis.requestedClip"), [slide3_mp4, "Instagram-PostCode1-3.mp4"])

    def test_youtube_player_error(self):
        page = self.page
        page.route("https://www.youtube.com/watch?*", lambda r: r.fulfill(
            content_type="text/html", body="""<div id='movie_player'></div>
            <script>
            window.ytplayer = {bootstrapWebPlayerContextConfig: {}};
            window.yt = {player: {Application: {create(host) {
                host.innerHTML = "<div class='interstitialViewModelErrorCodeContainer'>Error 152</div>";
            }}}};
            </script>"""))
        page.goto("https://www.youtube.com/watch?v=TestError01")
        button = page.locator(".yt-save-mp4")
        expect(button).to_have_text("↓ MP4")
        button.click()
        expect(button).to_contain_text("YouTube · Error 152")
        expect(page.locator("iframe, [data-yt-save-player]")).to_have_count(0)

    def test_youtube_buffer_events(self):
        # No timers run between these updates. Each new range should advance
        # the download immediately, but duplicate events must not seek twice.
        self.page.route("https://player.test/watch?*", lambda r: r.fulfill(
            content_type="text/html", body="""<div id="movie_player"></div>
            <script>
            window.ytplayer = {bootstrapWebPlayerContextConfig: {}};
            const seeks = [];
            window.yt = {player: {Application: {create(host) {
              const box = document.createElement('div');
              box.className = 'html5-video-player';
              const video = document.createElement('video');
              box.append(video);
              host.append(box);
              let end = 0, pos = 0;
              Object.defineProperties(video, {
                videoWidth: {value: 1920}, readyState: {value: 4}, duration: {value: 715},
                currentSrc: {value: 'blob:test'},
                currentTime: {get: () => pos, set: value => { pos = value; seeks.push(value); }},
                buffered: {get: () => ({length: 1, start: () => 0, end: () => end})}
              });
              window.advance = () => {
                for (end of [20, 20, 40, 60, 60]) host.dispatchEvent(new Event('yt-save-data'));
                return [...seeks];
              };
            }}}};
            </script>"""))
        # Keep the mock video properties and the event handler in the same JS world.
        self.page.goto("https://player.test/watch?v=TestVideo01")
        self.page.add_script_tag(path=EXTENSION / "youtube-page.js")
        script = (EXTENSION / "youtube.js").read_text(encoding="utf-8")
        self.page.add_script_tag(content="(chrome => {" + script + "})({runtime: {id: 'test'}})")
        self.page.locator(".yt-save-mp4").click()
        seeks = self.page.evaluate("advance()")
        self.assertEqual(len(seeks), 3)
        for seek, end in zip(seeks, [20, 40, 60]):
            self.assertTrue(end - 10 < seek < end)

    def click_toolbar(self):
        targets = self.chrome.send("Target.getTargets", {"filter": [{"type": "tab"}, {"exclude": True}]})
        tab, = [t for t in targets["targetInfos"] if t["url"] == self.page.url]
        self.chrome.send("Extensions.triggerAction", {"id": self.extension_id, "targetId": tab["targetId"]})

    def test_soundcloud(self):
        # The guest page has no download action. Its player is on a different song.
        site = "https://soundcloud.com"
        api = "https://api-v2.soundcloud.com"
        cdn = "https://playback.media-streaming.soundcloud.cloud"
        page = self.page
        seen, files, tabs = [], [], []
        self.context.on("page", lambda p: tabs.append(p.url))
        page.on("download", lambda d: files.append(d.suggested_filename))
        self.context.add_cookies([{"name": "example", "value": "test", "url": site}])

        def ffmpeg(*args, data=None):
            return subprocess.check_output(["ffmpeg", "-v", "error", *args], input=data)

        tone = ["-f", "lavfi", "-i", "sine=frequency=600:duration=2"]
        mp3 = ffmpeg(*tone, "-f", "mp3", "-")
        aac = ffmpeg(*tone, "-c:a", "aac", "-movflags", "empty_moov+default_base_moof",
                     "-frag_duration", "1000000", "-f", "mp4", "-")
        start = aac.index(b"moof") - 4
        headers = {"Access-Control-Allow-Origin": "*"}
        tracks = ("first", "second", "locked", "preview", "missing", "other", "toolbar")
        html = """<div class="fullHero"><h1 class="soundTitle__title">first</h1>
            <div class="fullHero__artwork"></div></div><div class="playControls">other</div>
            <script src="https://api-v2.soundcloud.com/app?client_id=fixture"></script>"""

        def handle(route):
            request = route.request
            url = request.url
            if request.resource_type == "document":
                return route.fulfill(content_type="text/html", body=html)
            if url == api + "/app?client_id=fixture":
                return route.fulfill(content_type="application/javascript", body="/* public app */")
            seen.append((url, request.all_headers().get("cookie")))
            if url.startswith(site + "/artist/"):
                title = url.split("/")[-1]
                index = tracks.index(title)
                track = {
                    "user": {"username": "Artist"}, "id": index, "title": title,
                    "permalink_url": url if title != "other" else site + "/artist/first",
                    "streamable": True, "sharing": "public", "full_duration": 2000, "downloadable": False,
                    "media": {"transcodings": [{
                        "duration": 2000, "snipped": title == "preview",
                        "url": f"{api}/media/soundcloud:tracks:{index}/play",
                        "format": {"protocol": "ctr-encrypted-hls" if title == "locked" else "hls",
                                   "mime_type": "audio/mp4" if title == "second" else "audio/mpeg"},
                    }]},
                }
                data = json.dumps([{"hydratable": "sound", "data": track}])
                return route.fulfill(content_type="text/html", body=f"<script>window.__sc_hydration = {data};</script>")
            if url.startswith(api + "/media/") and url.endswith("?client_id=fixture"):
                index = int(url.split("tracks:")[1].split("/")[0])
                return route.fulfill(json={"url": f"{cdn}/{tracks[index]}/list"}, headers=headers)
            if url.startswith(cdn) and url.endswith("/list"):
                init = '#EXT-X-MAP:URI="init.mp4"\n' if "/second/" in url else ""
                body = f"#EXTM3U\n{init}#EXTINF:1,\na\n#EXTINF:1,\nb\n#EXT-X-ENDLIST"
                if "/missing/" in url:
                    body = body.replace("#EXTINF:1,\nb\n", "")
                return route.fulfill(body=body, content_type="application/vnd.apple.mpegurl", headers=headers)
            if url.startswith(cdn + "/second/"):
                parts = {"init.mp4": aac[:start], "a": aac[start:len(aac)//2], "b": aac[len(aac)//2:]}
                return route.fulfill(body=parts[url.split("/")[-1]], content_type="audio/mp4", headers=headers)
            if url.startswith((cdn + "/first/", cdn + "/toolbar/")):
                chunk = mp3[:len(mp3)//2] if url.endswith("/a") else mp3[len(mp3)//2:]
                return route.fulfill(body=chunk, content_type="audio/mpeg", headers=headers)
            return route.abort()

        page.route("https://**/*", handle)
        page.goto(site + "/artist/first?utm_source=example")
        button = page.locator(".sc-save-audio")

        def switch(title):
            page.evaluate("""title => {
                history.pushState({}, "", "/artist/" + title);
                document.querySelector("h1").textContent = title;
                document.querySelector(".fullHero__artwork").replaceChildren();
            }""", title)
            expect(button).to_have_count(1)
            expect(button).to_have_text("↓ Аудио")

        for title, ext in [("first", "mp3"), ("second", "m4a")]:
            if title == "second":
                switch(title)
            with page.expect_download(timeout=10000) as event:
                button.click()
            download = event.value
            self.assertEqual(download.suggested_filename, f"Artist - {title}.{ext}")
            data = download.path().read_bytes()
            if ext == "mp3":
                self.assertEqual(mp3, data)
            else:
                def digest(content):
                    return ffmpeg("-i", "-", "-c", "copy", "-f", "hash", "-", data=content)
                self.assertEqual(digest(aac), digest(data))
        for title, message in [("locked", "Защищено"), ("preview", "Нет полной открытой записи"),
                               ("missing", "Повторить"), ("other", "Нет полной открытой записи")]:
            switch(title)
            button.click()
            expect(button).to_have_text(message)
        self.assertEqual(files, ["Artist - first.mp3", "Artist - second.m4a"])
        self.assertEqual(tabs, [])
        self.assertFalse(any(cookie for _, cookie in seen))
        self.assertFalse(any("utm_source" in url or "/download" in url for url, _ in seen))
        self.assertEqual(page.locator(".playControls").inner_text(), "other")
        if not self.firefox:
            switch("toolbar")
            with page.expect_download(timeout=10000) as event:
                self.click_toolbar()
            self.assertEqual(event.value.suggested_filename, "Artist - toolbar.mp3")
            self.assertEqual(event.value.path().read_bytes(), mp3)
            self.assertEqual(tabs, [])

        # The new desktop layout keeps the player outside the same-origin frame.
        # Its src can still point to the previous track after in-app navigation.
        header = """<section aria-label="Track header" id="{title}" {hidden}>
            <h1>{title}</h1><img alt="Avatar" width="24" height="24">
            <div style="position:relative;width:336px;height:336px">
              <div style="position:absolute;inset:0"><img alt="{title}" width="336" height="336"></div>
            </div></section>"""
        inner = header.format(title="second", hidden="hidden") + header.format(title="first", hidden="")
        inner += '<script src="https://api-v2.soundcloud.com/app?client_id=fixture"></script>'
        page.route(site + "/n/artist/second", lambda route: route.fulfill(content_type="text/html", body=inner))
        page.route(site + "/artist/first?layout=new", lambda route: route.fulfill(
            content_type="text/html", body="""<div class="fullHero" hidden><h1 class="soundTitle__title">Old</h1>
            <div class="fullHero__artwork"></div></div><iframe class="webiIframe" width="820" height="520"
            src="/n/artist/second"></iframe><div class="playControls">other</div>"""))
        page.goto(site + "/artist/first?layout=new")
        frame = page.frame_locator("iframe.webiIframe")
        for title, ext in [("first", "mp3"), ("second", "m4a")]:
            if title == "second":
                page.evaluate("""() => {
                    history.pushState({}, "", "/artist/second");
                    const doc = document.querySelector("iframe").contentDocument;
                    doc.querySelector("#first").hidden = true;
                    doc.querySelector("#second").hidden = false;
                }""")
            control = frame.locator("#" + title + " .sc-save-audio")
            expect(control).to_be_visible()
            expect(control).to_have_css("position", "absolute")
            expect(frame.locator(".sc-save-audio")).to_have_count(1)
            with page.expect_download(timeout=10000) as event:
                if not self.firefox and title == "second":
                    self.click_toolbar()
                else:
                    control.click()
            self.assertEqual(event.value.suggested_filename, f"Artist - {title}.{ext}")
        self.assertEqual(page.locator(".playControls").inner_text(), "other")
        self.assertEqual(tabs, [])

    def test_soundcloud_recording(self):
        # A completely local, synthetic stereo tone in a disposable Chrome tab.
        page = self.page
        url = "https://soundcloud.com/artist/locked"
        track = {
            "user": {"username": "Artist"}, "id": 25, "title": "Test Tone", "streamable": True,
            "permalink_url": url, "sharing": "public", "full_duration": 4000,
            "media": {"transcodings": [{"duration": 4000, "format": {"protocol": "ctr-encrypted-hls"}}]},
        }
        html = """<div class="fullHero"><h1 class="soundTitle__title">Test Tone</h1>
          <div class="fullHero__artwork"></div></div>
          <div class="playControls">
            <a class="playbackSoundBadge__titleLink" href="/artist/locked">Test Tone</a>
            <button class="playControls__play">Play</button>
            <div class="playbackTimeline__progressWrapper" aria-valuemax="4">
              <div class="playbackTimeline__progressBar" style="width: 25%"></div>
            </div>
          </div>
          <script>
          const bar = document.querySelector(".playbackTimeline__progressBar")
          bar.parentNode.onmousedown = () => bar.style.width = "0.004454%"
          const play = document.querySelector(".playControls__play")
          window.mode = "sound"
          let pausedAt
          play.onclick = () => {
            if (play.classList.contains("playing")) {
              play.classList.remove("playing")
              pausedAt = performance.now()
              return
            }
            if (pausedAt && performance.now() - pausedAt < 100) throw new Error("Old audio still queued")
            if (parseFloat(bar.style.width) > 0.01) throw new Error("Missing rewind")
            play.classList.add("playing")
            const ac = new AudioContext()
            const oscillator = ac.createOscillator()
            const gain = ac.createGain()
            gain.gain.value = mode === "silent" ? 0 : 0.006
            oscillator.connect(gain).connect(ac.destination)
            oscillator.start()
            const start = performance.now()
            const tick = setInterval(() => {
              const ms = performance.now() - start
              bar.style.width = Math.min(100, ms / 40) + "%"
              if (mode === "skip" && ms > 500) document.querySelector("a").href = "/artist/next"
              if (ms > 4000) {
                oscillator.stop()
                ac.close()
                play.classList.remove("playing")
                clearInterval(tick)
              }
            }, 25)
          }
          </script>"""
        data = json.dumps([{"hydratable": "sound", "data": track}])
        page.route("https://**/*", lambda route: route.fulfill(
            content_type="text/html", body=html + f"<script>window.__sc_hydration = {data};</script>"))
        files = []
        page.on("download", lambda d: files.append(d.suggested_filename))
        button = page.locator(".sc-save-audio")

        def start(mode):
            page.goto(url)
            page.evaluate("value => {window.mode = value}", mode)
            if mode == "skip":
                page.locator(".fullHero").evaluate("hero => hero.remove()")
                expect(button).to_have_count(0)
            if mode == "sound":
                page.locator(".playControls__play").evaluate("b => b.classList.add('playing')")
                button.click()
                expect(button).to_have_text("● Записать 0:04")
                button.click()
                expect(button).to_have_text("Нажмите значок расширения")
                self.assertEqual(files, [])
            if mode == "cancel":
                # Chrome retains the toolbar grant for this tab on the same origin.
                button.click()
                expect(button).to_have_text("● Записать 0:04")
                button.click()
            else:
                self.click_toolbar()
            expect(button).to_have_text(re.compile("■ Запись"), timeout=5000)

        with page.expect_download(timeout=12000) as event:
            start("sound")
            aac = page.evaluate("MediaRecorder.isTypeSupported('audio/mp4;codecs=mp4a.40.2')")
            extension = "m4a" if aac else "opus"
            expect(button).to_have_text("✓ " + extension.upper(), timeout=8000)
        info = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
            "stream=codec_name,channels,duration", "-of", "json", str(event.value.path())])
        audio, = json.loads(info)["streams"]
        self.assertEqual(audio["channels"], 2)
        self.assertEqual(audio["codec_name"], "aac" if aac else "opus")
        self.assertAlmostEqual(float(audio["duration"]), 4, delta=0.25)
        self.assertEqual(files, ["Artist - Test Tone." + extension])
        self.assertEqual(len(self.context.pages), 1)
        page.goto(url)
        page.locator(".playbackSoundBadge__titleLink").evaluate("link => link.href = '/artist/other'")
        self.click_toolbar()
        expect(button).to_have_text("Сначала включите трек")
        self.assertEqual(page.locator(".playControls__play.playing").count(), 0)
        start("skip")
        expect(button).to_have_text("Воспроизведение прервано")
        start("cancel")
        button.click()
        expect(button).to_have_text("Отменено")
        start("silent")
        expect(button).to_have_text("Нет звука вкладки", timeout=6000)
        self.assertEqual(len(files), 1)

    def test_youtube(self):
        self.check_youtube_download()

    def test_youtube_interrupted_av1(self):
        self.check_youtube_download(interrupt=True)

    def check_youtube_download(self, interrupt=False):
        # Use separate MSE tracks, as in the YouTube player. This also works offline.
        def ffmpeg(*args):
            return subprocess.check_output(["ffmpeg", "-v", "error", *args])

        base = "https://www.youtube.com"
        tracks = [
            ("video", 'video/mp4; codecs="avc1.42C01E"', "testsrc2=size=320x180:rate=24", ["-c:v", "libx264", "-profile:v", "baseline"]),
            ("audio", 'audio/webm; codecs="opus"', "sine=frequency=600", ["-c:a", "libopus"]),
        ]
        if interrupt:
            tracks[0] = ("video", 'video/mp4; codecs="av01.0.00M.08"', tracks[0][2],
                         ["-c:v", "libaom-av1", "-cpu-used", "8", "-threads", "4", "-g", "16"])
        html = """<div id="movie_player"><video muted></video></div>
        <script>
        function prepare(video) {
          const source = new MediaSource();
          video.src = URL.createObjectURL(source);
          source.onsourceopen = async () => {
            await Promise.all(TRACKS.map(async ([name, mime]) => {
              const buffer = source.addSourceBuffer(mime);
              const data = await (await fetch("/" + name)).arrayBuffer();
              const append = chunk => new Promise(resolve => {
                buffer.onupdateend = resolve;
                buffer.appendBuffer(chunk);
              });
              if (INTERRUPT && name === "video" && video.closest("[data-yt-save-player]")) {
                // A seek interrupts the second fragment. The player supplies it again.
                const view = new DataView(data);
                let offset = 0, count = 0;
                while (offset < data.byteLength) {
                  if (view.getUint32(offset + 4) === 0x6d6f6f66 && ++count === 2) break;
                  offset += view.getUint32(offset);
                }
                const mdat = offset + view.getUint32(offset);
                await append(data.slice(0, offset));
                await append(data.slice(offset, mdat + 32));
                buffer.abort();
                // A repeated, complete fragment must also appear only once.
                await append(data.slice(offset, mdat + view.getUint32(mdat)));
                await append(data.slice(offset));
              } else {
                await append(data.slice(0, 100));
                await append(data.slice(100));
              }
            }));
            source.endOfStream();
          };
        }
        prepare(document.querySelector("video"));
        const originalCreateURL = URL.createObjectURL;
        const originalAppend = SourceBuffer.prototype.appendBuffer;
        window.ytplayer = {bootstrapWebPlayerContextConfig: {rootElementId: 'movie_player'}};
        window.yt = {player: {Application: {create(host, {args, attrs}, config) {
          if (config.rootElementId === 'movie_player' || attrs.id !== config.rootElementId) throw Error();
          const box = document.createElement('div');
          box.id = attrs.id;
          box.className = 'html5-video-player';
          box.getVideoData = () => ({video_id: args.video_id});
          host.append(box);
          const video = document.createElement('video');
          box.append(video);
          prepare(video);
          window.lastId = args.video_id;
          window.hostState = [host.inert, getComputedStyle(host).opacity];
          window.disposed = false;
          return {dispose() { window.disposed = video.muted; }};
        }}}};
        </script>""".replace("TRACKS", json.dumps([t[:2] for t in tracks])).replace("INTERRUPT", json.dumps(interrupt))
        for name, mime, source, args in tracks:
            path = self.downloads / name
            fmt = ["-movflags", "frag_keyframe+delay_moov+default_base_moof", "-f", "mp4"] if name == "video" else ["-f", "webm"]
            ffmpeg("-f", "lavfi", "-i", source, "-t", "2", *args, *fmt, str(path))
            self.context.route(base + "/" + name, lambda route, request, path=path: route.fulfill(path=path))
        self.context.route(base + "/live/**", lambda r: r.fulfill(content_type="text/html", body=html))
        self.context.route(re.compile(r"^https://www\.youtube\.com/(embed/|watch\?)"), lambda r: r.abort())
        if self.firefox:
            self.page.on("download", lambda item: item.save_as(self.downloads / item.suggested_filename))
        else:
            self.context.browser.new_browser_cdp_session().send("Browser.setDownloadBehavior", {"behavior": "default"})
        self.page.goto(base + "/live/First-12345")
        button = self.page.get_by_role("button", name="Скачать видео с YouTube в MP4")
        # An extension update leaves a stale button until the page is refreshed.
        expect(button).to_have_text("↓ MP4")
        if not self.firefox:
            self.context.browser.new_browser_cdp_session().send("Extensions.loadUnpacked", {"path": str(self.unpacked)})
            self.page.locator(".yt-save-mp4").click(timeout=3000)
            expect(self.page.locator(".yt-save-mp4")).to_contain_text("F5")
            expect(self.page.locator("iframe, [data-yt-save-player]")).to_have_count(0)
        self.page.reload()
        self.page.wait_for_function("document.querySelector('video').readyState >= 2")
        self.page.locator("video").evaluate("v => { v.currentTime = 1; v.muted = false; }")
        new_tabs = []
        self.context.on("page", lambda page: new_tabs.append(page))
        # A player navigation updates the address but keeps the original document.
        for route, video_id in [
            ("/watch?v=Abcd-123_45&list=test", "Abcd-123_45"),
            ("/watch?v=Second_1234&t=5", "Second_1234"),
            ("/live/First-12345", "First-12345"),
        ]:
            self.page.evaluate("""url => {
                history.pushState({}, "", url);
                document.dispatchEvent(new Event('yt-navigate-finish'));
            }""", route)
            expect(button).to_have_count(1)
            playing = video_id == "Second_1234"
            if playing:
                self.page.locator("video").evaluate("v => { v.currentTime = 0; v.loop = true; return v.play(); }")
            button.click()
            host = self.page.locator("[data-yt-save-player]")
            self.assertEqual(self.page.evaluate("window.lastId"), video_id)
            self.assertEqual(self.page.evaluate("window.hostState"), [True, "0"])
            self.assertEqual(self.page.locator("iframe").count(), 0)
            if playing:
                self.page.evaluate("""() => {
                    history.pushState({}, "", "/watch?v=NextVideo01");
                    document.dispatchEvent(new Event('yt-navigate-finish'));
                }""")
                expect(button).to_be_enabled()
            out = self.downloads / f"YouTube-{video_id}.mp4"
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and not out.is_file():
                self.page.wait_for_timeout(150)
                if self.page.locator(".yt-save-mp4").inner_text().startswith("Повторить"):
                    break
            self.assertTrue(out.is_file(), self.page.locator(".yt-save-mp4").get_attribute("title"))
            self.assertEqual(new_tabs, [])
            self.assertEqual(self.page.url, base + ("/watch?v=NextVideo01" if playing else route))
            self.assertEqual(host.count(), 0)
            self.assertTrue(self.page.evaluate("window.disposed"))
            self.assertTrue(self.page.evaluate("""URL.createObjectURL === originalCreateURL &&
                SourceBuffer.prototype.appendBuffer === originalAppend"""))
            position, paused, muted = self.page.locator("video").evaluate("v => [v.currentTime,v.paused,v.muted]")
            self.assertFalse(muted)
            self.assertEqual(paused, not playing)
            if playing:
                self.assertGreater(position, 0)
                self.page.locator("video").evaluate("v => { v.pause(); v.currentTime = 1; }")
            else:
                self.assertEqual(position, 1)
        out = self.downloads / "YouTube-Abcd-123_45.mp4"
        for name, *_ in tracks:
            def digest(path):
                return ffmpeg("-i", str(path), "-map", "0:" + name[0], "-c", "copy", "-f", "hash", "-")
            self.assertEqual(digest(out), digest(self.downloads / name))

    def test_instagram_controls(self):
        page = self.page
        page.route(INSTAGRAM + "/**", lambda r: r.fulfill(
            content_type="text/html", body="<main><article><video></video></article></main>"))
        page.goto(INSTAGRAM + "/reel/Example123/")
        button = page.get_by_role("button", name="Скачать видео из Instagram")
        expect(button).to_be_visible()
        # A player with only a blob URL exposes its MP4 through the page script.
        meta = page.locator("video").evaluate("""video => {
            video.__reactFiber$test = {memoizedProps: {implementations: [
                {data: {hdSrc: 'https://scontent.cdninstagram.com/example.mp4'}}
            ]}};
            video.dispatchEvent(new Event('ig-save-inspect'));
            return JSON.parse(video.dataset.igSaveMeta);
        }""")
        self.assertEqual(meta["hdSrc"], "https://scontent.cdninstagram.com/example.mp4")
        page.locator("video").evaluate("v => v.remove()")
        expect(button).to_have_count(0)

    def test_feed_recycling(self):
        page = self.page
        page.route("https://x.com/home", lambda route: route.fulfill(content_type="text/html", body="<main></main>"))
        page.route("https://pbs.twimg.com/**", lambda route: route.abort())
        page.goto("https://x.com/home")
        page.locator("main").evaluate("""main => {
          main.style.paddingTop = '150vh';
          main.innerHTML = '<article><a href="/Test/status/123"><time>now</time></a><video></video><div role="group"><button data-testid="like">Like</button></div></article>';
        }""")
        video = page.locator("video")
        article = page.locator("article")
        button = article.get_by_role("button", name="Скачать GIF", exact=True)
        video.evaluate("v => v.poster = 'https://pbs.twimg.com/tweet_video_thumb/one.jpg'")
        button.scroll_into_view_if_needed()
        article.evaluate("""a => {
          a.append(a.querySelector('video').cloneNode());
          const second = document.createElement('video');
          second.poster = 'https://pbs.twimg.com/tweet_video_thumb/two?format=jpg';
          a.append(second);
        }""")
        article.get_by_role("button", name="Скачать GIF 2").wait_for()
        self.assertEqual(article.locator(".xgif-save").count(), 2)
        article.evaluate("""a => {
          for (const media of a.querySelectorAll('video')) media.poster = 'https://pbs.twimg.com/amplify_video_thumb/123/img/photo.jpg';
        }""")
        # A regular video replaces both GIFs in the recycled article.
        video_button = article.get_by_role("button", name="Скачать видео", exact=True)
        expect(video_button).to_have_count(1)
        expect(article.get_by_role("button", name=re.compile("Скачать GIF"))).to_have_count(0)
        video.first.evaluate("v => v.poster = 'https://pbs.twimg.com/tweet_video_thumb/mixed.jpg'")
        expect(article.locator(".xgif-save")).to_have_text(["GIF 1", "MP4 2", "GIF 2"])
        expect(article.get_by_role("button", name="Скачать видео 2")).to_have_attribute("data-filename", "Test-123-2.mp4")
        article.evaluate("a => a.querySelector('a').href = '/Another/status/456'")
        article.evaluate("a => a.querySelectorAll('video').forEach(v => v.removeAttribute('poster'))")
        video.first.evaluate("v => v.poster = 'https://pbs.twimg.com/tweet_video_thumb/three.jpg'")
        button.wait_for()
        self.assertEqual(button.count(), 1)
        self.assertEqual(button.get_attribute("data-filename"), "Another-456.gif")
        expect(video_button).to_have_count(0)

    def test_x_video_page_sources(self):
        page = self.page
        media_id = "2134035685128687616"
        post_id = "2134035840456343599"
        low_mp4 = f"https://video.twimg.com/amplify_video/{media_id}/vid/avc1/320x482/low.mp4?tag=29"
        hd_mp4 = f"https://video.twimg.com/amplify_video/{media_id}/vid/avc1/1080x1632/high.mp4?tag=29"
        init_mp4 = f"https://video.twimg.com/amplify_video/{media_id}/vid/avc1/0/0/1080x1632/init.mp4"
        fiber_id = "2127798569922904064"
        fiber_mp4 = f"https://video.twimg.com/amplify_video/{fiber_id}/vid/avc1/480x528/fiber.mp4?tag=29"
        xhr_id = "2127798569922904099"
        xhr_mp4 = f"https://video.twimg.com/ext_tw_video/{xhr_id}/pu/vid/avc1/720x1280/xhr.mp4?tag=12"
        page.route("https://pbs.twimg.com/**", lambda route: route.abort())
        page.route("https://api.x.com/graphql/test/TweetResultByRestId", lambda route: route.fulfill(
            content_type="application/json",
            headers={"Access-Control-Allow-Origin": "https://x.com"},
            body=json.dumps({
                "data": {"tweet_result_by_rest_id": {"result": {"media_entities2": [{"video_info": {"variants": [
                    {"content_type": "application/x-mpegURL", "url": f"https://video.twimg.com/amplify_video/{media_id}/pl/master.m3u8?tag=29"},
                    {"bitrate": 632000, "content_type": "video/mp4", "url": low_mp4},
                    {"bitrate": 99999999, "content_type": "video/mp4", "url": init_mp4},
                    {"bitrate": 10368000, "content_type": "video/mp4", "url": hd_mp4},
                ]}}]}}}
            }),
        ))
        page.route("https://x.com/i/api/graphql/test/HomeTimeline", lambda route: route.fulfill(
            content_type="application/json",
            body=json.dumps({"variants": [{"bitrate": 2176000, "content_type": "video/mp4", "url": xhr_mp4}]}),
        ))
        page.route("https://x.com/minima_ai/status/*", lambda route: route.fulfill(
            content_type="text/html",
            body=f"""<main><article>
              <a href="/minima_ai/status/{post_id}/history"><time>Edited</time></a>
              <div id="player1"><video poster="https://pbs.twimg.com/amplify_video_thumb/{media_id}/img/thumb?format=jpg" src="blob:https://x.com/1"></video></div>
              <div id="player2"><video poster="https://pbs.twimg.com/amplify_video_thumb/{fiber_id}/img/thumb?format=jpg" src="blob:https://x.com/2"></video></div>
              <div id="player3"><video poster="https://pbs.twimg.com/ext_tw_video_thumb/{xhr_id}/img/thumb?format=jpg" src="blob:https://x.com/3"></video></div>
              <div role="group" id="actions"><div data-engagement-action="reply"></div><div data-engagement-action="like"></div></div>
            </article>
            <script>
              document.getElementById("player2").__reactFiber$test = {{
                memoizedProps: {{ progressiveSrc: "{fiber_mp4}" }},
                return: null,
              }};
              window.__loaded = Promise.all([
                fetch("https://api.x.com/graphql/test/TweetResultByRestId").then(r => r.json()),
                new Promise((ok, fail) => {{
                  const xhr = new XMLHttpRequest();
                  xhr.open("GET", "/i/api/graphql/test/HomeTimeline");
                  xhr.onload = ok;
                  xhr.onerror = fail;
                  xhr.send();
                }}),
              ]);
            </script></main>""",
        ))
        page.goto(f"https://x.com/minima_ai/status/{post_id}")
        page.evaluate("window.__loaded")
        actions = page.locator("#actions")
        mp4_1 = actions.get_by_role("button", name="Скачать видео 1", exact=True)
        expect(mp4_1).to_have_count(1)
        self.assertEqual(mp4_1.get_attribute("data-filename"), f"minima_ai-{post_id}-1.mp4")

        def inspect(selector, target_id):
            return page.locator(selector).evaluate("""(node, id) => {
              node.dataset.xSaveMediaId = id;
              delete node.dataset.xSaveUrl;
              node.dispatchEvent(new Event("x-save-inspect"));
              return node.dataset.xSaveUrl || "";
            }""", target_id)

        self.assertEqual(inspect("#player1 video", media_id), hd_mp4)
        self.assertEqual(inspect("#player2 video", fiber_id), fiber_mp4)
        self.assertEqual(inspect("#player3 video", xhr_id), xhr_mp4)

        if not self.firefox:
            workers = [w for w in self.context.service_workers if w.url.startswith("chrome-extension://")]
            worker = workers[0] if workers else self.context.wait_for_event("serviceworker")
            worker.evaluate("""() => {
              globalThis.syndicationCalls = 0;
              const origFetch = globalThis.fetch;
              globalThis.fetch = (url, ...rest) => {
                if (String(url).includes("syndication.twimg.com")) {
                  globalThis.syndicationCalls++;
                  return Promise.resolve(new Response('{"error":"Forbidden."}', { status: 403 }));
                }
                return origFetch(url, ...rest);
              };
              chrome.downloads.download = async ({ url, filename }) => {
                globalThis.requestedXClip = [url, filename];
                return 1;
              };
            }""")
            mp4_1.click()
            expect(mp4_1).to_have_text("MP4 1")
            self.assertEqual(worker.evaluate("globalThis.requestedXClip"), [hd_mp4, f"minima_ai-{post_id}-1.mp4"])
            actions.get_by_role("button", name="Скачать видео 2", exact=True).click()
            expect(actions.get_by_role("button", name="Скачать видео 2", exact=True)).to_have_text("MP4 2")
            self.assertEqual(worker.evaluate("globalThis.requestedXClip"), [fiber_mp4, f"minima_ai-{post_id}-2.mp4"])
            self.assertEqual(worker.evaluate("globalThis.syndicationCalls"), 0)


if __name__ == "__main__":
    unittest.main()
