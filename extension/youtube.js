(() => {
  const ru = navigator.language.startsWith("ru");
  const tr = (en, localized) => ru ? localized : en;
  const label = tr("Download YouTube video as MP4", "Скачать видео с YouTube в MP4");
  const pageId = () => location.pathname === "/watch" ? new URL(location.href).searchParams.get("v") :
    /^\/(?:live|shorts)\/([\w-]{11})\/?$/.exec(location.pathname)?.[1];
  const player = () => location.pathname.startsWith("/shorts/") ?
    document.querySelector("ytd-reel-video-renderer[is-active] .html5-video-player, #shorts-player") :
    document.querySelector("#movie_player");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "yt-save-mp4";
  function display(text = "↓ MP4", title = label) {
    button.textContent = text;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.toggleAttribute("data-status", text !== "↓ MP4");
  }
  const jobs = new Map();
  // An extension update leaves the original DOM in an already open tab.
  // Never start a download using a content script that can no longer load its muxer.
  function needsRefresh() {
    try { return !chrome.runtime?.id; } catch { return true; }
  }
  function showRefresh() {
    display(tr("Reload page · F5", "Обновите страницу · F5"),
      tr("Extension updated. Reload this YouTube page.", "Расширение обновилось. Перезагрузите страницу YouTube."));
  }
  function refresh() {
    const job = jobs.get(pageId());
    button.disabled = !!job?.running;
    if (needsRefresh()) return showRefresh();
    display(job?.text, job?.title);
  }
  function attach() {
    const target = pageId() && player();
    if (!target) button.remove();
    else if (button.parentNode !== target) target.append(button);
    refresh();
  }
  const live = box => box.classList.contains("ytp-live") && !box.classList.contains("ytp-live-ended");
  button.addEventListener("mousedown", event => event.stopPropagation());
  button.addEventListener("click", async event => {
    event.stopPropagation();
    event.preventDefault();
    const id = pageId();
    if (!event.isTrusted || !id || !/^[\w-]{11}$/.test(id) || jobs.get(id)?.running) return;
    if (needsRefresh()) return showRefresh();
    if (live(player())) {
      display(tr("Live now", "Идёт эфир"), tr("Wait for the replay", "Дождитесь записи трансляции"));
      return;
    }
    const job = { running: true };
    jobs.set(id, job);
    const update = (text, title) => {
      Object.assign(job, { text, title });
      if (pageId() === id) refresh();
    };
    try {
      await download(id, update);
      update("✓ MP4", "YouTube-" + id + ".mp4");
    } catch (error) {
      const message = error.message || tr("Download failed", "Ошибка скачивания");
      update(tr("Retry", "Повторить") + " · " + message.slice(0, 44), message);
    } finally {
      job.running = false;
      refresh();
      setTimeout(() => {
        if (jobs.get(id) === job) jobs.delete(id);
        refresh();
      }, 8000);
    }
  });
  document.addEventListener("yt-navigate-finish", attach);
  document.addEventListener("loadedmetadata", attach, true);
  document.addEventListener("playing", attach, true);
  document.addEventListener("DOMContentLoaded", attach);
  attach();

  function collect(host, update) {
    // MSE updateend and media events drive the download. The only timer
    // reports a stalled player and never delays a request.
    const listeners = new AbortController();
    const observer = new MutationObserver(() => check());
    let source, timer, check, started = false, covered = 0, lastSeek = 0, percent = -1;
    return new Promise((resolve, reject) => {
      function watchProgress() {
        clearTimeout(timer);
        timer = setTimeout(() => reject(new Error(tr("No loading progress", "Загрузка остановилась"))), 60000);
      }
      check = () => {
        try {
          const box = host.querySelector(".html5-video-player");
          const video = box?.querySelector("video.html5-main-video, video");
          if (!video?.videoWidth) {
            const error = host.querySelector(".interstitialViewModelErrorCodeContainer, .ytp-error-content-wrap, .ytp-error, .ytp-error-content, .interstitialViewModelTextTitle");
            if (error?.getClientRects().length && error.innerText.trim()) {
              throw new Error("YouTube · " + error.innerText.trim().split("\n")[0]);
            }
          }
          if (!video || box.classList.contains("ad-showing")) return;
          if (!video.videoWidth || video.readyState < 2) {
            if (!started && video.paused && !video.seeking) {
              started = true;
              host.dispatchEvent(new Event("yt-save-play"));
            }
            return;
          }
          if (live(box) || video.mediaKeys) throw new Error("Unsupported stream");
          if (!Number.isFinite(video.duration) || !video.duration) return;
          if (!source) {
            source = video.currentSrc;
            observer.disconnect();
            if (video.currentTime > 0.5) video.currentTime = 0;
          }
          if (source !== video.currentSrc) throw new Error("Player source changed");
          if (!video.paused) video.pause();
          const ranges = video.buffered;
          for (let i = 0; i < ranges.length; ++i) {
            if (ranges.start(i) <= covered + 0.12 && ranges.end(i) > covered) {
              covered = ranges.end(i);
              watchProgress();
            }
          }
          const progress = Math.min(99, Math.floor(100 * covered / video.duration));
          if (progress !== percent) {
            percent = progress;
            update("↓ MP4 · " + percent + "%", tr("Keep this tab open", "Оставьте вкладку открытой"));
          }
          if (video.seeking || !covered) return;
          if (covered >= video.duration - 0.12) return resolve(video);
          // Stay inside the contiguous media range. Never repeat a seek
          // when both tracks report progress at the same playback position.
          const target = covered - 0.5;
          if (target > lastSeek && target > video.currentTime) {
            lastSeek = target;
            video.currentTime = target;
          }
        } catch (error) { reject(error); }
      };
      for (const type of ["yt-save-data", "progress", "durationchange", "loadeddata", "canplay", "playing", "seeked"]) {
        host.addEventListener(type, check, { capture: true, signal: listeners.signal });
      }
      observer.observe(host, { childList: true, subtree: true, characterData: true });
      watchProgress();
      check();
    }).finally(() => {
      clearTimeout(timer);
      listeners.abort();
      observer.disconnect();
    });
  }

  function takeTracks(host) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        window.removeEventListener("message", receive);
        reject(new Error("No response from player"));
      }, 5000);
      function receive(event) {
        if (event.source !== window || event.origin !== location.origin ||
            event.data?.type !== "yt-save-tracks" || event.data.job !== host.id) return;
        clearTimeout(timeout);
        window.removeEventListener("message", receive);
        const tracks = event.data.tracks;
        if (Array.isArray(tracks) && tracks.length && tracks.every(t => t.blob instanceof Blob && t.blob.size)) {
          resolve(Promise.all(tracks.map(completeFragments)));
        } else reject(new Error("No buffered tracks"));
      }
      window.addEventListener("message", receive);
      host.dispatchEvent(new Event("yt-save-finish"));
    });
  }

  // Keep the original initialization and complete moof/mdat pairs. A player
  // seek can leave an interrupted fragment followed by a full replacement.
  // Read only box headers and keep the media payload as zero-copy Blob slices.
  async function completeFragments({ blob, starts }) {
    if (!starts.length || starts[0] !== 0) return blob;
    let offset = 0, next = 0, pending = -1, init;
    const fragments = new Map();
    while (offset + 8 <= blob.size) {
      while (starts[next] <= offset) ++next;
      const boundary = starts[next] ?? blob.size;
      const header = new DataView(await blob.slice(offset, offset + 8).arrayBuffer());
      const size = header.getUint32(0);
      const type = String.fromCharCode(...new Uint8Array(header.buffer, 4));
      if (!offset && type !== "ftyp") return blob;
      const end = offset + size;
      if (size < 8 || end > boundary) {
        pending = -1;
        offset = boundary;
        continue;
      }
      if (type === "moov" && !init) init = blob.slice(0, end);
      if (type === "moof") pending = offset;
      if (type === "mdat" && pending >= 0) {
        // The player can also send a complete fragment twice. A tfdt box
        // identifies it by decode time, independent of the append boundaries.
        const info = new DataView(await blob.slice(pending, Math.min(offset, pending + 256)).arrayBuffer());
        let key = pending;
        for (let i = 12; i + 16 <= info.byteLength; ++i) {
          if (info.getUint32(i) !== 0x74666474) continue; // tfdt
          key = info.getUint8(i + 4) ? info.getBigUint64(i + 8) : BigInt(info.getUint32(i + 8));
          break;
        }
        fragments.set(key, blob.slice(pending, end));
        pending = -1;
      }
      offset = end;
    }
    return init && fragments.size ? new Blob([init, ...fragments.values()]) : blob;
  }

  async function mux(blobs, duration) {
    const media = await import(chrome.runtime.getURL("vendor/mediabunny-1.66.7.mjs"));
    const inputs = blobs.map(blob => new media.Input({
      formats: [media.MP4, media.WEBM, media.MATROSKA],
      // Firefox stream chunks come from the page realm. Read slices in the
      // extension realm so the muxer receives its own Uint8Array instances.
      source: globalThis.browser ? new media.CustomSource({
        getSize: () => blob.size,
        read: async (start, end) => new Uint8Array(new Uint8Array(await blob.slice(start, end).arrayBuffer())),
        prefetchProfile: "fileSystem",
      }) : new media.BlobSource(blob),
    }));
    try {
      const tracks = (await Promise.all(inputs.map(input => input.getTracks()))).flat();
      const video = tracks.find(t => t.isVideoTrack());
      const audio = tracks.find(t => t.isAudioTrack());
      if (!video || (blobs.length > 1 && !audio)) throw new Error("Missing audio or video");
      const target = new media.BufferTarget();
      const output = new media.Output({ format: new media.Mp4OutputFormat(), target });
      const jobs = [];
      for (const track of [video, audio].filter(Boolean)) {
        const codec = await track.getCodec();
        const config = await track.getDecoderConfig();
        const sink = new media.EncodedPacketSink(track);
        const dest = track === video ? new media.EncodedVideoPacketSource(codec) : new media.EncodedAudioPacketSource(codec);
        if (track === video) output.addVideoTrack(dest);
        else output.addAudioTrack(dest);
        jobs.push(async () => {
          let end = 0, first = true;
          for await (const packet of sink.packets()) {
            if (packet.timestamp > end + 0.5) throw new Error("Gap in " + codec + " at " + end.toFixed(2));
            await dest.add(packet, first ? { decoderConfig: config } : undefined);
            first = false;
            end = Math.max(end, packet.timestamp + packet.duration);
          }
          if (first || Math.abs(duration - end) > 0.5) throw new Error("Incomplete " + codec + " (" + end.toFixed(2) + " s)");
          dest.close();
        });
      }
      await output.start();
      await Promise.all(jobs.map(run => run()));
      await output.finalize();
      return new Blob([target.buffer], { type: "video/mp4" });
    } finally { inputs.forEach(input => input.dispose()); }
  }

  async function download(id, update) {
    update("↓ MP4 · 0%", tr("Preparing download", "Подготовка загрузки"));
    const host = document.createElement("div");
    host.id = "yt-save-" + crypto.randomUUID();
    host.dataset.ytSavePlayer = id;
    host.setAttribute("aria-hidden", "true");
    host.inert = true;
    host.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;opacity:0;pointer-events:none;z-index:-1";
    document.documentElement.append(host);
    let tracks, duration;
    try {
      host.dispatchEvent(new Event("yt-save-start"));
      if (!host.dataset.ready) throw new Error(tr("Player unavailable · F5", "Плеер недоступен · F5"));
      const video = await collect(host, update);
      duration = video.duration;
      tracks = await takeTracks(host);
    } finally {
      host.dispatchEvent(new Event("yt-save-stop"));
      host.remove();
    }
    update(tr("Joining tracks…", "Сборка MP4…"));
    const file = await mux(tracks, duration);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = "YouTube-" + id + ".mp4";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
})();
