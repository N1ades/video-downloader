(() => {
  // A YouTube embed inside YouTube itself fails with error 152-4. Use a
  // separate instance of the watch page's own player for the requested ID.
  const players = new Map();
  const sources = new Map();
  const parts = new WeakMap();
  let create, append;
  function createURL(object) {
    const url = create.apply(this, arguments);
    if (object instanceof MediaSource) sources.set(url, new WeakRef(object));
    return url;
  }
  function sourceFor(video) {
    return sources.get(video?.currentSrc || video?.src)?.deref();
  }
  function appendData(bytes) {
    const result = append.apply(this, arguments);
    // Only keep bytes for the dedicated players, never the main video or previews.
    for (const host of players.keys()) {
      const video = host.querySelector("video.html5-main-video, video");
      const source = sourceFor(video);
      if (!source || video.mediaKeys || !Array.from(source.sourceBuffers).includes(this)) continue;
      let track = parts.get(this);
      if (!track) {
        parts.set(this, track = { chunks: [], starts: [], size: 0 });
        this.addEventListener("updateend", () => {
          if (players.has(host)) host.dispatchEvent(new Event("yt-save-data"));
        });
      }
      // Remember fresh MP4 segment boundaries. A seek may abort a partially
      // appended mdat and start the same fragment again in the next append.
      if (bytes.byteLength >= 8) {
        const head = ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, 8) :
          new Uint8Array(bytes, 0, 8);
        const type = String.fromCharCode(...head.subarray(4));
        if (["ftyp", "moof", "styp", "sidx", "emsg"].includes(type)) track.starts.push(track.size);
      }
      track.chunks.push(new Blob([bytes]));
      track.size += bytes.byteLength;
      break;
    }
    return result;
  }
  function release(host) {
    const instance = players.get(host);
    players.delete(host);
    if (!players.size) {
      if (URL.createObjectURL === createURL) URL.createObjectURL = create;
      if (SourceBuffer.prototype.appendBuffer === appendData) SourceBuffer.prototype.appendBuffer = append;
      sources.clear();
    }
    instance?.dispose?.();
  }
  document.addEventListener("yt-save-start", event => {
    const host = event.target;
    const id = host.dataset?.ytSavePlayer;
    if (!/^[\w-]{11}$/.test(id || "") || players.has(host) || !host.inert || !host.id.startsWith("yt-save-")) return;
    const factory = window.yt?.player?.Application;
    const config = window.ytcfg?.get?.("WEB_PLAYER_CONTEXT_CONFIGS")?.WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_WATCH ||
      window.ytplayer?.bootstrapWebPlayerContextConfig;
    if (!factory?.create || !config) return;
    if (!players.size) {
      create = URL.createObjectURL;
      append = SourceBuffer.prototype.appendBuffer;
      URL.createObjectURL = createURL;
      SourceBuffer.prototype.appendBuffer = appendData;
    }
    players.set(host, null);
    host.addEventListener("volumechange", e => e.stopImmediatePropagation(), true);
    for (const type of ["loadstart", "play"]) {
      host.addEventListener(type, e => {
        if (e.target instanceof HTMLMediaElement) e.target.muted = true;
      }, true);
    }
    const rootElementId = host.id + "-player";
    try {
      const instance = factory.create(host, {
        args: { video_id: id, autoplay: "0", mute: "1", start: "0" },
        attrs: { id: rootElementId, width: "100%", height: "100%" },
      }, { ...config, rootElementId });
      players.set(host, instance);
      host.addEventListener("yt-save-play", () => {
        const box = host.querySelector(".html5-video-player");
        const video = box?.querySelector("video");
        if (video) video.muted = true;
        if (box?.playVideo) box.playVideo();
        else video?.play().catch(() => {});
      }, { once: true });
      host.dataset.ready = "1";
    } catch {
      release(host);
    }
  }, true);
  document.addEventListener("yt-save-finish", event => {
    const host = event.target;
    if (!players.has(host)) return;
    const video = host.querySelector("video.html5-main-video, video");
    const id = host.querySelector(".html5-video-player")?.getVideoData?.()?.video_id;
    const source = video && !video.mediaKeys && id === host.dataset.ytSavePlayer && sourceFor(video);
    const tracks = Array.from(source?.activeSourceBuffers || [], b => {
      const track = parts.get(b);
      return { blob: new Blob(track?.chunks || []), starts: track?.starts || [] };
    });
    window.postMessage({ type: "yt-save-tracks", job: host.id, tracks }, location.origin);
  }, true);
  document.addEventListener("yt-save-stop", event => {
    if (players.has(event.target)) release(event.target);
  }, true);
})();
