// Used by both the content script and the download worker. X identifies the same
// attachment in its poster, playback playlist and downloadable MP4 URLs.
function xVideoSource(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.origin === "https://pbs.twimg.com") {
    const thumb = /^\/(?:amplify_video|ext_tw_video)_thumb\/(\d+)\//.exec(url.pathname);
    if (thumb) return { id: thumb[1] };
  }
  if (url.origin === "https://video.twimg.com" && !url.username && !url.password) {
    const path = /^\/(?:amplify_video|ext_tw_video)\/(\d+)\/(?:p[ur]\/)?(vid|pl)\/(.+)\.(mp4|m3u8)$/.exec(url.pathname);
    if (path) {
      const progressive = path[2] === "vid" && path[4] === "mp4" && !/^(?:[^/]+\/)?\d+\/\d+\//.test(path[3]);
      return { id: path[1], url: progressive ? url.href : null };
    }
  }
  return null;
}

function instagramMp4(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !/(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/.test(url.hostname) ||
      !/\.mp4$/i.test(url.pathname) || url.searchParams.has("bytestart") || url.searchParams.has("byteend")) return null;
  return url.href;
}
