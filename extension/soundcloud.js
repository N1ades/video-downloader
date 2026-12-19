(() => {
  const tr = (en, ru) => navigator.language.startsWith("ru") ? ru : en;
  const label = tr("Download SoundCloud audio", "Скачать аудио с SoundCloud");
  const unavailable = tr("No full public stream", "Нет полной открытой записи");
  const protectedAudio = tr("Protected", "Защищено");
  const incomplete = tr("Incomplete audio", "Неполная запись");
  const jobs = new Map();
  const button = document.createElement("button");
  button.type = "button";
  button.className = "sc-save-audio";
  const path = () => location.pathname.replace(/\/$/, "");
  const isTrackPath = key => /^\/[^/]+\/[^/]+$/.test(key);

  // Keep only the public web application ID, even if the resource buffer fills up.
  let clientId;
  const resources = new PerformanceObserver(list => findClientId(list.getEntries()));
  resources.observe({ type: "resource", buffered: true });

  function findClientId(entries) {
    for (const entry of entries) {
      if (!entry.name.startsWith("https://api-v2.soundcloud.com/")) continue;
      const id = new URL(entry.name).searchParams.get("client_id");
      if (id && /^[a-zA-Z0-9_-]+$/.test(id)) {
        clientId = id;
        resources.disconnect();
        break;
      }
    }
  }

  function refresh() {
    const job = jobs.get(path());
    const text = job?.text || tr("↓ Audio", "↓ Аудио");
    if (button.textContent !== text) button.textContent = text;
    button.title = job?.title || label;
    button.setAttribute("aria-label", button.title);
    button.disabled = !!job?.running && !job.cancel;
    button.toggleAttribute("data-recording", !!job?.cancel);
  }

  // The new layout renders artwork in a same-origin frame and keeps playback
  // in the top document. Hidden headers from previous tracks stay mounted.
  let attachedPath, frameDoc;
  const frameObserver = new MutationObserver(schedule);
  function frameArtwork() {
    if (!frameDoc) return;
    for (const heading of frameDoc.querySelectorAll("section h1")) {
      const section = heading.closest("section");
      if (!section.getClientRects().length) continue;
      for (const image of section.querySelectorAll("img[alt]")) {
        if (image.alt === heading.textContent.trim() && image.getBoundingClientRect().width >= 96) {
          return image.parentElement;
        }
      }
    }
  }

  function attach() {
    const key = path();
    const frame = document.querySelector("iframe.webiIframe");
    const doc = frame?.contentDocument;
    if (doc !== frameDoc) {
      frameObserver.disconnect();
      frameDoc = doc;
      if (doc) frameObserver.observe(doc, { childList: true, subtree: true,
        attributeFilter: ["hidden", "aria-hidden", "class", "style"] });
    }
    if (!isTrackPath(key)) return button.remove();
    if (button.isConnected && attachedPath === key && !button.hasAttribute("data-floating") &&
        button.ownerDocument === (doc || document) && button.getClientRects().length) return;
    const hero = document.querySelector(".fullHero");
    const artwork = (frame?.getClientRects().length && frameArtwork()) ||
      (hero?.getClientRects().length && hero.querySelector("h1.soundTitle__title") && hero.querySelector(".fullHero__artwork"));
    const target = artwork || (jobs.has(key) && document.body);
    if (!target) return button.remove();
    attachedPath = key;
    button.toggleAttribute("data-floating", !artwork);
    if (button.parentNode !== target) target.append(button);
    refresh();
  }
  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; attach(); });
  }
  new MutationObserver(schedule).observe(document, { childList: true, subtree: true });
  document.addEventListener("load", event => {
    if (event.target.matches?.("iframe.webiIframe")) schedule();
  }, true);
  window.addEventListener("resize", schedule);
  window.addEventListener("popstate", attach);
  document.addEventListener("DOMContentLoaded", attach);

  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    if (event.isTrusted) save(false);
  });

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === "saveSoundCloud" && sender.id === chrome.runtime.id && !sender.tab &&
        message.path === location.pathname) save(true);
  });

  async function save(fromToolbar) {
    const key = path();
    const previous = jobs.get(key);
    if (!isTrackPath(key) || (!fromToolbar && (!button.isConnected || attachedPath !== key))) return;
    if (previous?.running) return previous.cancel?.abort();
    const job = { running: true };
    jobs.set(key, job);
    if (fromToolbar) attach();
    function update(text, title = text) {
      Object.assign(job, { text, title });
      if (key === path()) refresh();
    }
    let track = previous?.recordTrack;
    try {
      update(tr("↓ Audio · 0%", "↓ Аудио · 0%"));
      let blob, ext;
      if (!track) {
        track = await publicTrack(key);
        try {
          ({ blob, ext } = await download(track, update));
        } catch (error) {
          if (error.message !== protectedAudio || typeof soundCloudRecorder === "undefined" ||
              !soundCloudRecorder.supported() || !document.querySelector(".playControls__play")) throw error;
          if (!fromToolbar) {
            job.recordTrack = track;
            const seconds = Math.floor(track.full_duration / 1000);
            const length = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
            update("● " + tr("Record", "Записать") + " " + length, tr(
              "Click the extension icon to record this tab from the start. Use this button for repeat recordings.",
              "Нажмите значок расширения для записи с начала. Для повторной записи нажмите эту кнопку."));
            return;
          }
        }
      }
      if (!blob) {
        if (key !== path()) return;
        job.recordTrack = track;
        const controller = new AbortController();
        update(tr("Starting recording…", "Начинаю запись…"));
        const recording = await soundCloudRecorder.record(key, track.full_duration / 1000, controller.signal, percent => {
          job.cancel = controller;
          update("■ " + tr("Recording", "Запись") + " · " + percent + "%", tr("Cancel recording", "Отменить запись"));
        });
        job.cancel = null;
        ext = recording.type === "audio/webm" ? "opus" : "m4a";
        update(tr("Saving ", "Сохранение ") + ext.toUpperCase() + "…");
        blob = await remux(recording, track.full_duration / 1000, track);
        job.recordTrack = null;
      }
      const name = [track.user.username, track.title].join(" - ").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 160);
      const link = document.createElement("a");
      link.download = name + "." + ext;
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      update("✓ " + ext.toUpperCase(), link.download);
    } catch (error) {
      const msg = error.message;
      if (job.recordTrack) {
        update(msg.slice(0, 38), tr("Retry recording", "Повторить запись"));
      } else if (msg === protectedAudio) update(msg, tr("SoundCloud only offers protected audio", "SoundCloud отдаёт только защищённое аудио"));
      else if (msg === unavailable) update(msg);
      else update(tr("Retry", "Повторить"), msg);
    } finally {
      job.cancel = null;
      job.running = false;
      refresh();
      setTimeout(() => {
        if (jobs.get(key) === job) jobs.delete(key);
        if (button.hasAttribute("data-floating")) attach();
        refresh();
      }, job.recordTrack ? 120000 : 8000);
    }
  }

  async function get(url, signal = AbortSignal.timeout(30000)) {
    const response = await fetch(url, { credentials: "omit", redirect: "error", signal });
    if (response.status !== 200) throw new Error("HTTP " + response.status);
    return response;
  }

  // The bottom player can be on a different track, including an automatic skip.
  async function publicTrack(key) {
    const html = await (await get(location.origin + key)).text();
    const json = html.match(/window\.__sc_hydration\s*=\s*(\[.*?\]);?\s*<\/script/s)?.[1];
    const track = json && JSON.parse(json).find(item => item.hydratable === "sound")?.data;
    if (!track?.streamable || track.sharing !== "public" || track.permalink_url !== location.origin + key ||
        !track.full_duration || ["BLOCK", "SNIP"].includes(track.policy)) throw new Error(unavailable);
    return track;
  }

  function mediaUrl(value, base) {
    const url = new URL(value, base);
    if (url.protocol !== "https:" || !/(\.sndcdn\.com|\.media-streaming\.soundcloud\.cloud)$/.test(url.hostname)) {
      throw new Error(unavailable);
    }
    return url;
  }

  async function download(track, update) {
    const formats = (track.media?.transcodings || []).filter(f => !f.snipped && f.duration >= track.full_duration - 500);
    const audio = formats.filter(f => f.format.protocol === "hls" && /^audio\/(mpeg|mp4)(;|$)/.test(f.format.mime_type));
    const stream = audio.find(f => f.preset === "aac_160k") || audio[0];
    if (!stream) throw new Error(formats.some(f => f.format.protocol.includes("encrypted")) ? protectedAudio : unavailable);
    const api = new URL(stream.url);
    if (api.origin !== "https://api-v2.soundcloud.com" || !api.pathname.startsWith("/media/soundcloud:tracks:" + track.id + "/")) {
      throw new Error(unavailable);
    }
    if (!clientId && frameDoc?.defaultView) findClientId(frameDoc.defaultView.performance.getEntriesByType("resource"));
    if (!clientId) throw new Error(tr("Reload the track page", "Обновите страницу трека"));
    api.searchParams.set("client_id", clientId);
    const playlist = mediaUrl((await (await get(api)).json()).url);
    const text = await (await get(playlist)).text();
    if (/^#EXT-X-(SESSION-)?KEY:/m.test(text)) throw new Error(protectedAudio);
    const init = text.match(/^#EXT-X-MAP:URI="([^"]+)"/m)?.[1];
    const m4a = stream.format.mime_type.startsWith("audio/mp4");
    const ext = m4a ? "m4a" : "mp3";
    const type = m4a ? "audio/mp4" : "audio/mpeg";
    const parts = text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#"));
    const times = Array.from(text.matchAll(/^#EXTINF:([\d.]+)/gm), m => Number(m[1]));
    const duration = track.full_duration / 1000;
    if (!text.startsWith("#EXTM3U") || !text.trimEnd().endsWith("#EXT-X-ENDLIST") ||
        /^#EXT-X-BYTERANGE:/m.test(text) || !!init !== m4a || !parts.length || parts.length !== times.length ||
        !times.every(t => t > 0) || Math.abs(times.reduce((a, b) => a + b) - duration) > 0.5) throw new Error(incomplete);
    if (init) parts.unshift(init);

    // Independent requests can finish out of order. Always write in playlist order.
    const chunks = [];
    let next = 0, done = 0;
    const controller = new AbortController();
    async function worker() {
      while (next < parts.length) {
        const i = next++;
        const response = await get(mediaUrl(parts[i], playlist), AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
        const data = await response.blob();
        if (!data.size || data.type.split(";")[0] !== type) throw new Error(incomplete);
        chunks[i] = data;
        update("↓ " + ext.toUpperCase() + " · " + Math.floor(99 * ++done / parts.length) + "%");
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(4, parts.length) }, worker));
    } finally {
      controller.abort();
    }
    const blob = new Blob(chunks, { type });
    return { blob: m4a ? await remux(blob, duration, track) : blob, ext };
  }

  // Preserve the audio packets when finalizing fragmented MP4 or a tab recording.
  async function remux(blob, duration, track) {
    const media = await import(chrome.runtime.getURL("vendor/mediabunny-1.66.7.mjs"));
    const opus = blob.type === "audio/webm";
    const codec = opus ? "opus" : "aac";
    const input = new media.Input({
      formats: opus ? [media.WEBM, media.MATROSKA] : [media.MP4],
      // Firefox needs a typed array owned by the extension, just as on YouTube.
      source: globalThis.browser ? new media.CustomSource({
        getSize: () => blob.size,
        read: async (start, end) => new Uint8Array(new Uint8Array(await blob.slice(start, end).arrayBuffer())),
        prefetchProfile: "fileSystem",
      }) : new media.BlobSource(blob),
    });
    try {
      const audio = await input.getPrimaryAudioTrack();
      if (!audio || await audio.getCodec() !== codec) throw new Error(incomplete);
      const target = new media.BufferTarget();
      const output = new media.Output({ format: opus ? new media.OggOutputFormat() : new media.Mp4OutputFormat(), target });
      const dest = new media.EncodedAudioPacketSource(codec);
      output.addAudioTrack(dest);
      output.setMetadataTags({ title: track.title, artist: track.user.username });
      await output.start();
      const sink = new media.EncodedPacketSink(audio);
      let end = 0;
      for await (const packet of sink.packets()) {
        if (Math.abs(packet.timestamp - end) > 0.1) throw new Error(incomplete);
        await dest.add(packet, end ? undefined : { decoderConfig: await audio.getDecoderConfig() });
        end = packet.timestamp + packet.duration;
      }
      if (!end || Math.abs(duration - end) > 0.5) throw new Error(incomplete);
      dest.close();
      await output.finalize();
      return new Blob([target.buffer], { type: opus ? "audio/ogg" : "audio/mp4" });
    } finally { input.dispose(); }
  }
})();
