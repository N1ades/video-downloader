(() => {
  const ru = navigator.language.toLowerCase().startsWith("ru");
  const labels = {
    GIF: ru ? "Скачать GIF" : "Download GIF",
    MP4: ru ? "Скачать видео" : "Download video",
  };
  const articleButtons = new WeakMap();
  const mediaSelector = 'video, video source, img[src*="_video_thumb/"]';
  const postPath = /^\/([\w]+)\/status\/(\d+)(?:\/history)?\/?$/;

  function gifKey(value) {
    if (!value) return null;
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.origin === "https://video.twimg.com") {
      return /^\/tweet_video\/([\w-]+)\.mp4$/.exec(url.pathname)?.[1];
    }
    if (url.origin === "https://pbs.twimg.com") {
      return /^\/tweet_video_thumb\/([\w-]+)(?:\.\w+)?$/.exec(url.pathname)?.[1];
    }
    return null;
  }

  function postInfo(article) {
    const timestamp = article.querySelector("time")?.closest("a[href]");
    const links = [timestamp, ...article.querySelectorAll('a[href*="/status/"]')];
    for (const link of links) {
      if (!link || link.closest("article") !== article) continue;
      const match = postPath.exec(link.pathname);
      if (match) return { id: match[2], stem: match[1] + "-" + match[2] };
    }
    return null;
  }

  function inspectXVideo(article, mediaId) {
    let target = article;
    if (article) {
      for (const node of article.querySelectorAll(mediaSelector)) {
        if (node.closest("article") !== article) continue;
        const info = xVideoSource(node.poster) || xVideoSource(node.src) || xVideoSource(node.currentSrc);
        if (info?.id === mediaId) {
          target = node;
          break;
        }
      }
    }
    if (!target?.isConnected) return "";
    target.dataset.xSaveMediaId = mediaId;
    delete target.dataset.xSaveUrl;
    try {
      target.dispatchEvent(new Event("x-save-inspect"));
      const parsed = xVideoSource(target.dataset.xSaveUrl);
      return parsed?.id === mediaId && parsed.url ? parsed.url : "";
    } catch {
      return "";
    } finally {
      delete target.dataset.xSaveMediaId;
      delete target.dataset.xSaveUrl;
    }
  }

  function createButton(format, mediaId, isVideo) {
    const button = document.createElement("button");
    button.className = "xgif-save";
    button.type = "button";
    button.dataset.format = format;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    for (const [name, value] of Object.entries({
      d: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
      fill: "none", stroke: "currentColor", "stroke-width": "1.8",
      "stroke-linecap": "round", "stroke-linejoin": "round",
    })) path.setAttribute(name, value);
    svg.append(path);
    const caption = document.createElement("span");
    button.append(svg, caption);

    button.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      if (button.disabled || !event.isTrusted) return;
      button.disabled = true;
      caption.textContent = "…";
      const filename = button.dataset.filename;
      try {
        let url = "https://video.twimg.com/tweet_video/" + mediaId + ".mp4";
        if (isVideo) {
          const directUrl = inspectXVideo(button.closest("article"), mediaId) || button.dataset.directUrl;
          const result = await (globalThis.browser ?? chrome).runtime.sendMessage({
            type: format === "GIF" ? "resolveXVideo" : "downloadVideo", mediaId, filename,
            postId: button.dataset.postId, directUrl,
          });
          if (!result?.ok) throw new Error(result?.error || "Video download failed");
          url = result.url;
        }
        if (format === "GIF") {
          const gif = await convertXGif(url, percent => {
            caption.textContent = percent + "%";
          }, isVideo);
          const blobUrl = URL.createObjectURL(gif);
          const link = document.createElement("a");
          link.download = filename;
          link.href = blobUrl;
          link.click();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        }
        caption.textContent = button.dataset.caption;
        button.title = button.getAttribute("aria-label");
      } catch (error) {
        console.warn("X GIF & Video Downloader:", error);
        caption.textContent = ru ? "Повторить" : "Retry";
        button.title = ru ? "Не удалось скачать " + format + ". Нажмите, чтобы повторить." : format + " download failed. Click to retry.";
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function syncArticle(article) {
    const attachments = new Map();
    for (const node of article.querySelectorAll(mediaSelector)) {
      if (node.closest("article") !== article) continue;
      const gif = gifKey(node.poster) || gifKey(node.src) || gifKey(node.currentSrc);
      if (gif) {
        attachments.set("GIF:" + gif, { format: "GIF", id: gif });
        continue;
      }
      const source = xVideoSource(node.src) || xVideoSource(node.currentSrc);
      const video = xVideoSource(node.poster) || source;
      if (!video) continue;
      const key = "MP4:" + video.id;
      const directUrl = source?.id === video.id ? source.url : null;
      const url = directUrl || attachments.get(key)?.url;
      attachments.set(key, { format: "MP4", id: video.id, url });
    }
    let buttons = articleButtons.get(article);
    if (!attachments.size && !buttons) return;
    if (!buttons) articleButtons.set(article, buttons = new Map());
    for (const [key, controls] of buttons) {
      if (!attachments.has(key)) {
        for (const button of controls) button.remove();
        buttons.delete(key);
      }
    }
    if (!attachments.size) return;
    const group = Array.from(article.querySelectorAll('[role="group"]')).find(el =>
      el.closest("article") === article &&
      el.querySelector('[data-testid="reply"], [data-testid="like"], [data-engagement-action="reply"], [data-engagement-action="like"], [href*="in_reply_to="]'));
    const destination = group || article;
    const post = postInfo(article);
    let previous = null;
    Array.from(attachments).forEach(([key, { format, id, url }], index) => {
      const isVideo = format === "MP4";
      let controls = buttons.get(key);
      if (!controls) {
        controls = [createButton(format, id, isVideo)];
        if (isVideo) controls.push(createButton("GIF", id, true));
        buttons.set(key, controls);
      }
      const suffix = attachments.size > 1 ? " " + (index + 1) : "";
      for (const button of controls) {
        const output = button.dataset.format;
        const asGif = isVideo && output === "GIF";
        const title = (asGif ? (ru ? "Скачать видео как GIF" : "Download video as GIF") : labels[output]) + suffix;
        if (button.getAttribute("aria-label") !== title) {
          button.setAttribute("aria-label", title);
          button.title = title;
          button.dataset.caption = output + suffix;
          if (!button.disabled) button.lastChild.textContent = button.dataset.caption;
        }
        button.dataset.filename = (post?.stem || "x-" + id) + suffix.replace(" ", "-") + "." + output.toLowerCase();
        if (isVideo) {
          button.dataset.postId = post?.id || "";
          button.dataset.directUrl = url || "";
        }
        const outOfOrder = previous && (previous.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_PRECEDING);
        if (button.parentElement !== destination || outOfOrder) {
          destination.append(button);
        }
        previous = button;
      }
    });
  }

  const pending = new Set();
  let scheduled = false;
  function flush() {
    for (const article of pending) if (article.isConnected) syncArticle(article);
    pending.clear();
    scheduled = false;
  }
  new MutationObserver(records => {
    for (const record of records) {
      if (record.target.closest(".xgif-save")) continue;
      const article = record.target.closest("article");
      if (article) pending.add(article);
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches("article")) pending.add(node);
        for (const child of node.querySelectorAll("article")) pending.add(child);
      }
    }
    if (pending.size && !scheduled) { scheduled = true; requestAnimationFrame(flush); }
  }).observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["src", "poster", "href", "role"],
  });
  document.querySelectorAll("article").forEach(syncArticle);
})();
