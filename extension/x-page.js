(() => {
  const MAX_CACHE = 1000;
  const cache = new Map();
  const skipKeys = new Set(["stateNode", "child", "sibling", "return", "alternate", "_owner", "_store", "ref"]);

  function parseMp4(value) {
    if (typeof value !== "string" || !value.includes("video.twimg.com")) return null;
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.origin !== "https://video.twimg.com" || url.username || url.password) return null;
    const path = /^\/(?:amplify_video|ext_tw_video)\/(\d+)\/(?:p[ur]\/)?vid\/(.+)\.mp4$/.exec(url.pathname);
    if (!path || /^(?:[^/]+\/)?\d+\/\d+\//.test(path[2])) return null;
    const dims = /(?:^|\/)(\d+)x(\d+)\//.exec(path[2]);
    return { id: path[1], url: url.href, pixels: dims ? Number(dims[1]) * Number(dims[2]) : 0 };
  }

  function better(candidate, current) {
    if (!current) return true;
    if (candidate.bitrate > 0 && current.bitrate > 0 && candidate.bitrate !== current.bitrate) {
      return candidate.bitrate > current.bitrate;
    }
    if (candidate.pixels !== current.pixels) return candidate.pixels > current.pixels;
    return candidate.bitrate > current.bitrate;
  }

  function record(value, bitrate = 0) {
    const parsed = parseMp4(value);
    if (!parsed) return null;
    const entry = { url: parsed.url, bitrate, pixels: parsed.pixels };
    const existing = cache.get(parsed.id);
    if (better(entry, existing)) {
      if (!existing && cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
      cache.set(parsed.id, entry);
    }
    return parsed;
  }

  function collectVariants(variants, mediaId = null) {
    if (!Array.isArray(variants)) return null;
    let best = null;
    for (const variant of variants) {
      if (variant?.content_type && !String(variant.content_type).startsWith("video/mp4")) continue;
      const bitrate = Number(variant?.bitrate) || 0;
      const parsed = record(variant?.url, bitrate);
      if (parsed && (!mediaId || parsed.id === mediaId)) {
        const entry = { url: parsed.url, bitrate, pixels: parsed.pixels };
        if (better(entry, best)) best = entry;
      }
    }
    return best;
  }

  function collectObject(root) {
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          if (node[i] && typeof node[i] === "object") stack.push(node[i]);
        }
        continue;
      }
      if (Array.isArray(node.variants)) collectVariants(node.variants);
      for (const value of Object.values(node)) {
        if (value && typeof value === "object") stack.push(value);
      }
    }
  }

  function collectJson(text) {
    if (typeof text !== "string" || !text.includes("video.twimg.com")) return;
    try { collectObject(JSON.parse(text)); } catch {}
  }

  function isApiUrl(raw) {
    if (!raw) return false;
    let url;
    try { url = new URL(raw, location.href); } catch { return false; }
    return url.protocol === "https:" && (
      url.hostname === "api.x.com" ||
      url.hostname === "api.twitter.com" ||
      ((url.hostname === "x.com" || url.hostname === "www.x.com") && url.pathname.startsWith("/i/api/"))
    );
  }

  // Capture progressive MP4 variants from X's own API responses as tweets load.
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        const req = args[0];
        const url = typeof req === "string" ? req : (req instanceof URL ? req.href : req?.url);
        if (isApiUrl(url)) {
          promise.then(response => {
            if (!response?.ok) return;
            const type = response.headers.get("content-type") || "";
            if (!type.includes("json")) return;
            response.clone().text().then(collectJson, () => {});
          }, () => {});
        }
      } catch {}
      return promise;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const xhrTracked = new WeakSet();
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      const raw = typeof url === "string" ? url : (url instanceof URL ? url.href : "");
      if (isApiUrl(raw)) xhrTracked.add(this);
      else xhrTracked.delete(this);
    } catch {}
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (xhrTracked.has(this)) {
      this.addEventListener("load", () => {
        try {
          if (this.status < 200 || this.status >= 300) return;
          const type = this.getResponseHeader("content-type") || "";
          if (!type.includes("json")) return;
          if (this.responseType === "" || this.responseType === "text") collectJson(this.responseText);
          else if (this.responseType === "json" && this.response) collectObject(this.response);
        } catch {}
      }, { once: true });
    }
    return origSend.apply(this, args);
  };

  // Fallback for already-hydrated players: inspect React fiber props around the media element.
  function inspectFiber(target, mediaId) {
    let fiber = null;
    for (let el = target, steps = 0; el && steps < 8; steps++, el = el.parentElement) {
      const key = Object.keys(el).find(name => name.startsWith("__reactFiber$"));
      if (key) { fiber = el[key]; break; }
      if (el.tagName === "ARTICLE") break;
    }
    if (!fiber) return null;

    let best = null;
    const consider = (value, bitrate = 0) => {
      const parsed = record(value, bitrate);
      if (parsed?.id !== mediaId) return;
      const entry = { url: parsed.url, bitrate, pixels: parsed.pixels };
      if (better(entry, best)) best = entry;
    };
    const considerVariants = variants => {
      const found = collectVariants(variants, mediaId);
      if (found && better(found, best)) best = found;
    };

    const seen = new WeakSet();
    let budget = 400;
    function scan(obj, depth) {
      if (!obj || typeof obj !== "object" || obj instanceof Node || depth > 6 || budget <= 0 || seen.has(obj)) return;
      seen.add(obj);
      budget--;
      if (Array.isArray(obj)) {
        for (let i = 0; i < Math.min(obj.length, 30) && budget > 0; i++) {
          const item = obj[i];
          if (typeof item === "string") consider(item);
          else if (item && typeof item === "object") scan(item, depth + 1);
        }
        return;
      }
      if (Array.isArray(obj.variants)) considerVariants(obj.variants);
      for (const key of Object.keys(obj)) {
        if (skipKeys.has(key)) continue;
        let value;
        try { value = obj[key]; } catch { continue; }
        if (typeof value === "string") consider(value);
        else if (value && typeof value === "object") scan(value, depth + 1);
      }
    }

    const frames = [];
    for (let cur = fiber, depth = 0; cur && depth < 45; depth++, cur = cur.return) {
      const props = cur.memoizedProps;
      if (!props || typeof props !== "object") continue;
      frames.push(props);
      consider(props.progressiveSrc);
      consider(props.downloadUrl);
      consider(props.src);
      consider(props.media?.video_download_url);
      considerVariants(props.variants);
      considerVariants(props.video_info?.variants);
      considerVariants(props.media?.video_info?.variants);
      considerVariants(props.source?.variants);
    }
    if (!best) {
      for (const props of frames) {
        if (budget <= 0) break;
        scan(props, 0);
      }
    }
    return best;
  }

  document.addEventListener("x-save-inspect", event => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const mediaId = target.dataset.xSaveMediaId;
    if (!/^\d+$/.test(mediaId || "")) return;
    let best = cache.get(mediaId) || null;
    const fromFiber = inspectFiber(target, mediaId);
    if (fromFiber && better(fromFiber, best)) best = fromFiber;
    if (best) target.dataset.xSaveUrl = best.url;
  }, true);
})();
