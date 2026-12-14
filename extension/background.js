// Firefox loads video.js first in the background page.
if (typeof importScripts === "function") importScripts("video.js");
const api = globalThis.browser ?? chrome;

async function bestVideoUrl(postId, mediaId) {
  const endpoint = new URL("https://cdn.syndication.twimg.com/tweet-result");
  endpoint.searchParams.set("id", postId);
  // The public X embed derives its lookup token from the numeric post ID.
  endpoint.searchParams.set("token", (Number(postId) / 1e15 * Math.PI).toString(36).replace(/[0.]/g, ""));
  endpoint.searchParams.set("lang", "en");
  const response = await fetch(endpoint, { credentials: "omit", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Video lookup failed: " + response.status);
  const post = await response.json();
  const items = [...(post.mediaDetails || []), ...(post.quoted_tweet?.mediaDetails || [])];
  let best = null;
  for (const item of items) {
    if (item.type !== "video") continue;
    for (const variant of item.video_info?.variants || []) {
      if (variant.content_type !== "video/mp4") continue;
      const source = xVideoSource(variant.url);
      if (source?.id !== mediaId || !source.url) continue;
      if (!best || (variant.bitrate || 0) > (best.bitrate || 0)) best = variant;
    }
  }
  if (!best) throw new Error("No MP4 for this attachment");
  return best.url;
}

async function resolveXVideo({ postId, mediaId, directUrl }) {
  if (!/^\d+$/.test(mediaId)) throw new Error("Invalid video");
  const direct = xVideoSource(directUrl);
  let url = direct?.id === mediaId ? direct.url : null;
  if (/^\d+$/.test(postId)) {
    try { url = await bestVideoUrl(postId, mediaId); }
    catch (error) { if (!url) throw error; }
  }
  if (!url) throw new Error("No downloadable video source");
  return url;
}

async function handleVideo(message, sender) {
  let url;
  if (message.type === "downloadInstagram") {
    if (!/^https:\/\/(?:www\.)?instagram\.com\//.test(sender.url)) throw new Error("Invalid site");
    url = instagramMp4(message.url);
    if (!url) throw new Error("Invalid Instagram MP4");
  } else {
    if (!/^https:\/\/(?:www\.)?x\.com\//.test(sender.url)) throw new Error("Invalid site");
    url = await resolveXVideo(message);
    if (message.type === "resolveXVideo") return { ok: true, url };
  }
  if (!/^[\w-]+\.mp4$/.test(message.filename)) throw new Error("Invalid filename");
  await api.downloads.download({ url, filename: message.filename, conflictAction: "uniquify" });
  return { ok: true };
}

// Chrome grants access to the clicked tab. Only its top frame can consume the audio.
const soundCloudTrack = /^https:\/\/soundcloud\.com\/[^/?#]+\/[^/?#]+\/?(?:[?#]|$)/;
if (api.tabCapture) {
  api.action.onClicked.addListener(async tab => {
    if (!soundCloudTrack.test(tab.url)) return;
    const tabId = tab.id;
    try {
      await api.tabs.sendMessage(tabId, { type: "saveSoundCloud", path: new URL(tab.url).pathname }, { frameId: 0 });
      await api.action.setBadgeText({ tabId, text: "" });
    } catch {
      // Tabs opened before the extension was loaded need a refresh.
      api.action.setBadgeText({ tabId, text: "F5" }).catch(() => {});
    }
  });
}

api.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === "soundCloudAudio" && api.tabCapture) {
    if (sender.frameId !== 0 || !sender.tab?.active || !soundCloudTrack.test(sender.url)) return;
    const id = sender.tab.id;
    api.tabCapture.getMediaStreamId({ targetTabId: id, consumerTabId: id })
      .then(streamId => respond({ streamId }), () => respond({}));
    return true;
  }
  if (!["downloadVideo", "resolveXVideo", "downloadInstagram"].includes(message?.type)) return;
  handleVideo(message, sender).then(respond, error => respond({ error: error.message }));
  return true;
});
