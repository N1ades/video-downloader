# Privacy Policy — Video Downloader

Last updated: December 20, 2026

Video Downloader does not collect, store, sell, or share any personal data, browsing history, analytics, or telemetry.

## How the extension works

- **Local processing only:** All media detection, GIF conversion, and audio/video packaging happen locally in your browser. The extension does not run any analytics, ads, tracking scripts, or remote backend servers.
- **Supported sites:** The extension only injects controls on the explicitly declared sites in `manifest.json` (`x.com`, `instagram.com`, `soundcloud.com`, and `youtube.com` in builds that support YouTube).
- **Network requests:**
  - When you click a download button, the extension fetches the selected media directly from the site's own media CDN hosts so your browser can save it locally via the browser Downloads API.
  - On X, if the page has not already exposed a direct MP4 URL, the extension may query X's public embed endpoint (`cdn.syndication.twimg.com`) with the selected post ID and no cookies (`credentials: "omit"`).
  - On Instagram, if the page has not already exposed a direct MP4 URL, the extension may fetch the selected post's embed page on `instagram.com`.
  - On SoundCloud, public tracks are fetched without cookies (`credentials: "omit"`).
- **No data retention:** No URLs, media files, or user identifiers are logged or transmitted to the developer or any third party.

## Contact

For privacy questions or issues, open an issue at https://github.com/N1ades/video-downloader/issues.
