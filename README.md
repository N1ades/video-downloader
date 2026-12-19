![Video Downloader for YouTube, SoundCloud, Instagram and X](docs/header.svg)

[![Build and test](https://github.com/N1ades/video-downloader/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/N1ades/video-downloader/actions/workflows/ci.yml)
[**Latest release**](https://github.com/N1ades/video-downloader/releases/latest) · [Install](#install) · [Find the button](#download-media) · [Troubleshooting](#troubleshooting)

Save videos from YouTube, Instagram and X as MP4, download public SoundCloud tracks as MP3 or M4A, and export looping GIFs from X. The extension processes media locally in the current tab.

## Install

| Desktop browser | Download | What to select |
| --- | --- | --- |
| Chrome or Edge | [**Chromium ZIP**](https://github.com/N1ades/video-downloader/releases/latest/download/video-downloader-chromium.zip) | The extracted folder containing `manifest.json` |
| Firefox 140 or newer | [**Firefox ZIP**](https://github.com/N1ades/video-downloader/releases/latest/download/video-downloader-firefox.zip) | The ZIP itself, as a temporary add-on |

Choose the browser package in **Assets** if you download from the [release page](https://github.com/N1ades/video-downloader/releases/latest). GitHub also lists source archives for developers.

### Chrome and Edge

1. Extract the Chromium ZIP to a folder you will keep.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
3. Turn on **Developer mode**. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Refresh any open YouTube, SoundCloud, Instagram or X tabs.

To update, replace the files in the same folder, click **Reload** on the extension card and refresh any open tabs on supported sites.

### Firefox

1. Save the Firefox ZIP and leave it compressed.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `video-downloader-firefox.zip`.
4. Refresh any open tabs on supported sites. Allow site access if Firefox prompts you.

**After restarting Firefox**, repeat steps 2 and 3. This release is unsigned. [Temporary installation](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) lasts until Firefox closes. Permanent installation in standard Firefox requires [Mozilla signing](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/).

## Download media

| Site | Where to click | Result |
| --- | --- | --- |
| **YouTube** | Move the pointer over the player and click **↓ MP4** in the upper left. | The selected video or finished livestream, with its audio, as `YouTube-VIDEO_ID.mp4`. |
| **SoundCloud** | Open a track page and click **↓ Audio** in the upper left of the cover art. | The full public stream as `Artist - Title.mp3` or `Artist - Title.m4a`. |
| **Instagram** | Click **↓ MP4** in the upper left of a post or Reel. For a carousel, first bring the video slide into view. | The available MP4, including audio when present. |
| **X** | Click **↓ MP4** or **↓ GIF** in the action row below the post. Numbers identify attachments. | An MP4 or a silent looping GIF. Animated GIF posts have a **↓ GIF** button. |

**SoundCloud** downloads full public streams without signing in or starting playback. The button saves the track on the page, even when the bottom player is playing something else. It fetches the stream without account cookies and keeps the existing audio quality. Keep the tab open until the browser starts saving the file.

YouTube progress appears on the button. Keep the tab open until the browser starts saving the file. You can continue watching or switch videos within YouTube. The extension buffers the selected video in a separate silent player on the same page and joins the original tracks without re-encoding. Quality follows YouTube’s automatic selection.

For video-to-GIF conversions on X, the extension preserves the aspect ratio, limits the long edge to 640 pixels and samples up to 12 frames per second. It samples long clips less often. GIF posts keep their original dimensions.

### Record SoundCloud tab audio in Chrome

Click the **Video Downloader** icon in Chrome’s toolbar to save the current SoundCloud track. If the icon is hidden, open **Extensions** and pin **Video Downloader**. Public streams download directly. When only protected streams are available, the same click starts a real-time recording of this tab’s audio.

1. Open a track page and start the track so its title appears in the bottom player. You can pause it.
2. Click the extension icon once. Chrome grants access to this tab without a sharing dialog. Playback restarts from the beginning and the tab goes quiet while recording.
3. Keep the tab open until the M4A file downloads. Chrome uses Opus when AAC encoding is unavailable. Click **■ Recording** on the cover art to cancel and discard the recording.

If you started with **↓ Audio** and see **● Record**, click the toolbar icon. You can use **● Record** directly while Chrome retains access to that tab. A new tab needs its own toolbar click.

The toolbar icon works even if the cover art is missing. In that case, progress appears near the top right of the page. If the icon shows **F5**, refresh the track page and click the icon again.

## Troubleshooting

- **No button after installing or updating?** Refresh the page with F5. Check site access and hover over the video. On Firefox, check that the temporary add-on is still loaded.
- **Retry** — Hover over the button for the full error. Reloading or closing a tab interrupts a download. If a track is incomplete, try again with the page open.
- **No MP4 available** — Some Instagram posts do not expose an MP4. Ongoing YouTube broadcasts and protected streams are unsupported.
- **Protected** or **No full public stream** — No complete supported stream is available. The optional recording mode requires Chrome with tab audio and AAC or Opus recording support.
- **No tab audio** — Check that the SoundCloud player is unmuted before recording. The extension discards silent recordings.
- **Reporting a bug** — [Open an issue](https://github.com/N1ades/video-downloader/issues/new) with your browser, extension version, the button message and a public example if available.

## Permissions and privacy

The Chromium build uses `activeTab` and `tabCapture` to record audio from the SoundCloud tab you select with the toolbar icon. It never requests the microphone, video capture or system audio. Firefox supports direct SoundCloud downloads only.

The extension adds controls on YouTube, SoundCloud, Instagram and X. It uses the downloads permission to save MP4 files, reads X video variants from the page when available, and falls back to X’s public embed service at `cdn.syndication.twimg.com` if needed. Instagram may load the selected post’s embed page. Media requests go to the sites and their media hosts. The extension has no analytics or external conversion service.

## Build and test

The browser packages include the JavaScript they need. The build script uses only the Python standard library.

```sh
python scripts/build.py
```

The `dist/` directory contains both browser ZIPs and `SHA256SUMS.txt`. The Firefox build uses background scripts and a Gecko add-on ID. The Chromium build uses a Manifest V3 service worker.

For the browser checks, install Python 3.12, Node.js 24, Google Chrome and FFmpeg with libaom AV1 support, then run these commands from the repository root.

```sh
python -m pip install playwright==1.64.0 Pillow==12.1.1
python -m playwright install firefox
python tests/test_packages.py
```

The tests load both ZIPs in disposable profiles and use local fixtures. They check video switching, uninterrupted playback, repeated AV1 fragments, original track hashes, signed-out SoundCloud downloads, X feed changes and Instagram controls. Run `python tests/test_browser.py -v` for additional Chrome checks against live X and Instagram pages.

### Releases

GitHub Actions checks pull requests and pushes to `master`. To publish a version, update `extension/manifest.json`, commit it, then push the matching tag, for example `v1.7.0`. The workflow rejects version mismatches, tests both packages and attaches the tested ZIPs and their checksums to a GitHub Release.

### Third-party software

The extension bundles the unmodified browser build of [Mediabunny 1.66.7](https://www.npmjs.com/package/mediabunny/v/1.66.7) under [MPL 2.0](extension/vendor/mediabunny-LICENSE.txt). Its [source archive](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.7.tgz) includes the TypeScript sources.
