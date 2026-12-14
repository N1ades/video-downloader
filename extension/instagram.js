(() => {
  const ru = navigator.language.toLowerCase().startsWith("ru");
  const label = ru ? "Скачать видео из Instagram" : "Download Instagram video";
  const buttons = new Map();
  const linkSelector = 'a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"],a[href*="/tv/"]';
  const reservedUsers = new Set([
    "explore", "stories", "reels", "reel", "p", "tv", "direct", "accounts", "about", "legal", "developer",
  ]);
  const reservedCodes = new Set(["audio", "videos", "tags", "popular", "following", "saved"]);

  function permalink(href) {
    if (!href) return null;
    let url;
    try { url = new URL(href, location.href); } catch { return null; }
    if (url.origin !== location.origin) return null;
    const match = /^\/(?:([\w.]+)\/)?(p|reels?|tv)\/([\w-]+)(?:\/(?:embed\/?)?)?$/.exec(url.pathname);
    if (!match) return null;
    if ((match[1] && reservedUsers.has(match[1].toLowerCase())) || reservedCodes.has(match[3].toLowerCase())) {
      return null;
    }
    const slide = Number(url.searchParams.get("img_index")) || 0;
    return {
      type: match[2] === "p" ? "p" : "reel",
      code: match[3],
      slide,
      isReelsFeed: !match[1] && match[2] === "reels",
    };
  }

  function inspectPlayer(video) {
    delete video.dataset.igSaveMeta;
    try {
      video.dispatchEvent(new Event("ig-save-inspect"));
      const raw = video.dataset.igSaveMeta;
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    } finally {
      delete video.dataset.igSaveMeta;
    }
  }

  // Resolve the card containing this player, even when the feed has several posts.
  function playerPost(video) {
    const cell = video.closest("li");
    const pagePost = permalink(location.href);
    for (let box = video.parentElement; box && box !== document.body; box = box.parentElement) {
      if (box.querySelectorAll("video").length > 1 && !box.matches("article") && !(cell && box.contains(cell))) break;
      const links = Array.from(box.querySelectorAll(linkSelector), a => permalink(a.href)).filter(Boolean);
      if (links.length && links.every(link => link.code === links[0].code)) {
        const post = links.find(link => link.slide > 0) || links[0];
        return { ...post, slide: post.slide || (pagePost?.code === post.code ? pagePost.slide : 0) };
      }
      if (box.matches('article, [role="dialog"]')) {
        const timePost = permalink(box.querySelector("time")?.closest("a[href]")?.href);
        if (timePost) {
          return { ...timePost, slide: timePost.slide || (pagePost?.code === timePost.code ? pagePost.slide : 0) };
        }
      }
      if (box.matches('article, main, [role="dialog"]')) break;
    }
    if (!pagePost || video.closest("article")) return null;
    const root = video.closest('[role="dialog"], main') || document;
    if (pagePost.isReelsFeed) {
      const players = Array.from(root.querySelectorAll("video"));
      if (players.length === 1) return pagePost;
      const rect = video.getBoundingClientRect();
      const center = innerHeight / 2;
      return rect.top <= center && rect.bottom >= center ? pagePost : null;
    }
    const hr = root.querySelector("hr");
    const beforeHr = node => Boolean(hr && (node.compareDocumentPosition(hr) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (hr && !beforeHr(video)) return null;
    const players = Array.from(root.querySelectorAll("video")).filter(v => !hr || beforeHr(v));
    // A permalink in the address bar can still have other posts mounted below it.
    return players.length === 1 || (cell && players.every(v => cell.parentElement.contains(v))) ? pagePost : null;
  }

  function domSlideIndex(video, post) {
    const cell = video.closest("li");
    if (!cell) return 0;
    const position = Number(cell.getAttribute("aria-posinset"));
    if (position > 0) return position;
    const tx = /translateX\((-?\d+(?:\.\d+)?)px\)/.exec(cell.getAttribute("style") || "");
    const width = cell.getBoundingClientRect().width;
    if (tx && width > 10) return Math.round(Math.abs(Number(tx[1])) / width) + 1;
    if (post?.slide > 0) return post.slide;
    const cells = Array.from(cell.parentElement?.children || [])
      .filter(el => el.tagName === "LI" && (!width || el.getBoundingClientRect().width > 10));
    const index = cells.indexOf(cell);
    return index >= 0 ? index + 1 : 0;
  }

  function bestVersionUrl(versions) {
    if (!Array.isArray(versions)) return null;
    let best = null;
    let bestScore = -1;
    for (const item of versions) {
      const url = instagramMp4(item?.url);
      if (!url) continue;
      const score = ((item.width || 0) * (item.height || 0)) || (item.type === 101 ? 1 : 0);
      if (!best || score > bestScore) {
        best = url;
        bestScore = score;
      }
    }
    return best;
  }

  function pageJsonClip(post, meta, slideHint) {
    const needles = [meta?.fbid, post?.code, meta?.code].filter(Boolean);
    if (!needles.length) return null;
    let fallback = null;
    for (const script of document.querySelectorAll('script[type="application/json"]')) {
      const text = script.textContent || "";
      if (!needles.some(needle => text.includes(needle))) continue;
      let root;
      try { root = JSON.parse(text); } catch { continue; }
      const stack = [root];
      while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        if (Array.isArray(node)) {
          for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
          continue;
        }
        const code = typeof node.code === "string" ? node.code :
          (typeof node.shortcode === "string" ? node.shortcode : null);
        if (Array.isArray(node.carousel_media)) {
          const byPost = post?.code && code === post.code;
          const fbidIndex = meta?.fbid ? node.carousel_media.findIndex(item =>
            String(item?.pk || item?.id || "").split("_")[0] === meta.fbid) : -1;
          if (byPost || fbidIndex >= 0) {
            let index = fbidIndex;
            if (index < 0 && slideHint > 0 && slideHint <= node.carousel_media.length) index = slideHint - 1;
            if (index < 0) {
              const videos = node.carousel_media.filter(item =>
                bestVersionUrl(item?.video_versions) || instagramMp4(item?.video_url));
              if (videos.length === 1) index = node.carousel_media.indexOf(videos[0]);
            }
            const item = node.carousel_media[index];
            const url = bestVersionUrl(item?.video_versions) || instagramMp4(item?.video_url);
            return { url, code: code || post?.code, index: index >= 0 ? index + 1 : slideHint };
          }
        }
        const pk = String(node.pk || node.id || "").split("_")[0];
        if ((meta?.fbid && pk === meta.fbid) || (post?.code && code === post.code)) {
          const url = bestVersionUrl(node.video_versions) || instagramMp4(node.video_url);
          if (url) {
            const found = { url, code: code || post?.code || meta?.code, index: slideHint };
            if (meta?.fbid && pk === meta.fbid && !slideHint) return found;
            fallback = fallback || found;
          }
        }
        for (const value of Object.values(node)) {
          if (value && typeof value === "object") stack.push(value);
        }
      }
    }
    return fallback;
  }

  function chooseClip(media, video, post, meta) {
    if (!media || (post?.code && media.shortcode && media.shortcode !== post.code)) return null;
    const edges = media.edge_sidecar_to_children?.edges;
    if (!edges?.length) return { url: instagramMp4(media.video_url), index: 0 };
    let index = meta?.fbid ? edges.findIndex(({ node }) =>
      String(node?.id || "") === meta.fbid || (meta.code && node?.shortcode === meta.code)) : -1;
    if (index < 0 && video.poster) {
      try {
        const posterPath = new URL(video.poster).pathname.split("/").pop();
        if (posterPath) {
          index = edges.findIndex(({ node }) =>
            node?.display_url && new URL(node.display_url).pathname.endsWith("/" + posterPath));
        }
      } catch {}
    }
    const cell = video.closest("li");
    if (index < 0 && cell) {
      const position = Number(cell.getAttribute("aria-posinset"));
      if (position > 0 && position <= edges.length) index = position - 1;
      else {
        const tx = /translateX\((-?\d+(?:\.\d+)?)px\)/.exec(cell.getAttribute("style") || "");
        const width = cell.getBoundingClientRect().width;
        if (tx && width > 10) {
          const candidate = Math.round(Math.abs(Number(tx[1])) / width);
          if (candidate >= 0 && candidate < edges.length) index = candidate;
        }
        if (index < 0) {
          const cells = Array.from(cell.parentElement?.children || []).filter(el => el.tagName === "LI");
          if (cells.length === edges.length) index = cells.indexOf(cell);
        }
      }
    }
    if (index < 0 && post?.slide > 0 && post.slide <= edges.length) index = post.slide - 1;
    if (index < 0 && edges.filter(({ node }) => node?.is_video).length === 1) {
      index = edges.findIndex(({ node }) => node?.is_video);
    }
    return { url: instagramMp4(edges[index]?.node?.video_url), index: index + 1 };
  }

  async function fetchEmbedClip(video, targetPost, meta) {
    const types = targetPost.guessedType ? ["reel", "p"] : [targetPost.type];
    for (const type of types) {
      for (const credentials of ["same-origin", "omit"]) {
        let response;
        try {
          response = await fetch("/" + type + "/" + targetPost.code + "/embed/", {
            credentials, signal: AbortSignal.timeout(15000),
          });
        } catch {
          break;
        }
        if (!response?.ok) break;
        const html = await response.text();
        const context = /"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(html);
        if (context) {
          const gql = JSON.parse(JSON.parse(context[1])).gql_data;
          const media = gql?.shortcode_media || gql?.xdt_shortcode_media;
          const clip = chooseClip(media, video, targetPost, meta);
          if (clip?.url) return { ...clip, code: media?.shortcode || targetPost.code };
          if (media?.edge_sidecar_to_children) {
            throw new Error(ru ? "Для этого слайда нет MP4." : "No MP4 for this slide.");
          }
          break;
        }
        if (!video.closest("li")) {
          const srcMatch = /<video[^>]+src="([^"]+)"/i.exec(html);
          const embeddedUrl = srcMatch && instagramMp4(srcMatch[1].replace(/&amp;/g, "&"));
          if (embeddedUrl) return { url: embeddedUrl, code: targetPost.code, index: 0 };
        }
      }
    }
    return null;
  }

  async function clipFor(video, post) {
    const meta = inspectPlayer(video);
    const slideHint = domSlideIndex(video, post);
    const direct = [video.currentSrc, video.src, ...Array.from(video.querySelectorAll("source"), s => s.src)]
      .map(instagramMp4).find(Boolean);
    if (direct) return { url: direct, code: post?.code || meta?.code, index: slideHint || post?.slide || 0 };

    const fiberUrl = instagramMp4(meta?.hdSrc) || instagramMp4(meta?.sdSrc);
    if (fiberUrl) {
      let code = post?.code;
      let index = slideHint;
      if (video.closest("li") && (!code || !index)) {
        const info = pageJsonClip(post, meta, index);
        code = code || info?.code;
        index = index || info?.index || 0;
      }
      return { url: fiberUrl, code: code || meta?.code, index };
    }

    const jsonClip = pageJsonClip(post, meta, slideHint);
    if (jsonClip?.url) return jsonClip;

    const targetPost = post || (meta?.code ? { type: "reel", code: meta.code, slide: 0, guessedType: true } : null);
    if (!targetPost) {
      throw new Error(ru ? "Откройте публикацию с этим видео." : "Open the post containing this video.");
    }

    // The normal player can use a MediaSource blob. The same post's Instagram
    // embed describes its complete progressive MP4 and the clips in a carousel.
    const embedded = await fetchEmbedClip(video, targetPost, meta);
    if (embedded?.url) return embedded;

    const canonical = permalink(document.querySelector('link[rel="canonical"]')?.href);
    if (canonical?.code === targetPost.code && !targetPost.slide && !video.closest("li")) {
      const url = instagramMp4(document.querySelector('meta[property="og:video:secure_url"],meta[property="og:video"]')?.content);
      if (url) return { url, code: targetPost.code, index: 0 };
    }
    throw new Error(ru ? "Instagram не предоставил файл MP4 для этого видео." : "Instagram did not provide an MP4 for this video.");
  }

  function playerBox(video) {
    const rect = video.getBoundingClientRect();
    let box = video.parentElement;
    while (box?.parentElement && !box.matches('li, article, main, [role="dialog"], body')) {
      const parent = box.parentElement;
      const outer = parent.getBoundingClientRect();
      if (!rect.width || !rect.height || Math.abs(rect.width - outer.width) > 3 ||
          Math.abs(rect.height - outer.height) > 3 || parent.querySelectorAll("video").length !== 1) break;
      box = parent;
    }
    return box;
  }

  function makeButton(video) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ig-save-mp4";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.textContent = "↓ MP4";
    for (const type of ["pointerdown", "mousedown", "touchstart"]) {
      button.addEventListener(type, event => event.stopPropagation());
    }
    button.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.isTrusted || button.disabled) return;
      button.disabled = true;
      button.textContent = "…";
      try {
        const post = playerPost(video);
        const { url, code, index } = await clipFor(video, post);
        const safeCode = String(code || post?.code || "video").replace(/[^\w-]/g, "") || "video";
        const filename = "Instagram-" + safeCode + (index ? "-" + index : "") + ".mp4";
        const result = await (globalThis.browser ?? chrome).runtime.sendMessage({ type: "downloadInstagram", url, filename });
        if (!result?.ok) throw new Error(result?.error || "Download failed");
        button.textContent = "↓ MP4";
        button.title = label;
      } catch (error) {
        button.textContent = ru ? "Повторить" : "Retry";
        button.title = error.message;
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  let scheduled = false;
  function scheduleSync() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(sync);
  }

  const resizer = new ResizeObserver(scheduleSync);

  function sync() {
    scheduled = false;
    for (const [video, button] of buttons) {
      if (!video.isConnected) {
        resizer.unobserve(video);
        button.remove();
        buttons.delete(video);
        continue;
      }
      const box = playerBox(video);
      if (!button.isConnected || button.parentElement !== box) {
        if (getComputedStyle(box).position === "static") box.classList.add("ig-save-position");
        box.append(button);
      }
    }
    for (const video of document.querySelectorAll("video")) {
      if (buttons.has(video) || video.closest('[contenteditable="true"]')) continue;
      const box = playerBox(video);
      if (getComputedStyle(box).position === "static") box.classList.add("ig-save-position");
      const button = makeButton(video);
      buttons.set(video, button);
      resizer.observe(video);
      box.append(button);
    }
  }

  new MutationObserver(records => {
    if (scheduled) return;
    const relevant = node => node.nodeType === 1 &&
      (node.matches("video, .ig-save-mp4") || node.querySelector("video, .ig-save-mp4"));
    if (records.some(r => Array.from(r.addedNodes).some(relevant) || Array.from(r.removedNodes).some(relevant))) {
      scheduleSync();
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  sync();
})();
