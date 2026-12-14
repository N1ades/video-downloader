(() => {
  function videoEvent(video, name, start) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        video.removeEventListener(name, done);
        video.removeEventListener("error", fail);
      };
      const done = () => { cleanup(); resolve(); };
      const fail = () => { cleanup(); reject(new Error("Video decoding failed")); };
      const timer = setTimeout(fail, 15000);
      video.addEventListener(name, done);
      video.addEventListener("error", fail);
      try { start(); } catch (error) { cleanup(); reject(error); }
    });
  }

  globalThis.convertXGif = async function (url, progress, fromVideo = false) {
    let source = url;
    if (!fromVideo) {
      const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error("Media download failed: " + response.status);
      source = URL.createObjectURL(await response.blob());
    }
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    if (fromVideo) video.crossOrigin = "anonymous";
    try {
      await videoEvent(video, "loadeddata", () => { video.src = source; });
      if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth) {
        throw new Error("Invalid video dimensions or duration");
      }
      const canvas = document.createElement("canvas");
      const scale = fromVideo ? Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight)) : 1;
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext("2d", { willReadFrequently: true, alpha: false });
      const gif = new XGifEncoder(canvas.width, canvas.height);
      // Bound the encoded animation size for long videos while keeping their full duration.
      const frameLimit = Math.min(900, Math.floor(96000000 / (canvas.width * canvas.height)));
      const frames = Math.max(1, fromVideo ? Math.min(Math.round(video.duration * 12), frameLimit) : Math.round(video.duration * 30));
      const durationCs = Math.max(2, Math.round(video.duration * 100));
      for (let frame = 0; frame < frames; frame++) {
        // Sample the middle of the interval, away from decoder frame boundaries.
        const time = (frame + 0.5) * video.duration / frames;
        await videoEvent(video, "seeked", () => { video.currentTime = time; });
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const delay = Math.round((frame + 1) * durationCs / frames) - Math.round(frame * durationCs / frames);
        gif.addFrame(ctx.getImageData(0, 0, canvas.width, canvas.height).data, delay);
        progress(Math.round((frame + 1) * 100 / frames));
      }
      return gif.finish();
    } finally {
      video.removeAttribute("src");
      video.load();
      if (!fromVideo) URL.revokeObjectURL(source);
    }
  };
})();
