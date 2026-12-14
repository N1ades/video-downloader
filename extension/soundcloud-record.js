// Optional, user-confirmed tab audio recording. Never request a microphone.
const soundCloudRecorder = (() => {
  const format = ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus"]
    .find(type => globalThis.MediaRecorder?.isTypeSupported(type));
  const tr = (en, ru) => navigator.language.startsWith("ru") ? ru : en;
  const controls = selector => document.querySelector(".playControls " + selector);
  const player = () => controls(".playControls__play");
  const current = () => controls(".playbackSoundBadge__titleLink")?.pathname.replace(/\/$/, "");
  const playing = () => player()?.classList.contains("playing");
  const selectTrack = tr("Play this track first", "Сначала включите трек");
  const cancelled = tr("Cancelled", "Отменено");
  const silent = tr("No tab audio", "Нет звука вкладки");
  const interrupted = tr("Playback interrupted", "Воспроизведение прервано");
  const supported = () => !!(navigator.mediaDevices?.setCaptureHandleConfig &&
    MediaStreamTrack.prototype.getCaptureHandle && format);

  function position(duration) {
    const bar = controls(".playbackTimeline__progressBar");
    const width = bar?.style.width;
    if (width === "0px") return 0;
    return width?.endsWith("%") ? parseFloat(width) * duration / 100 : NaN;
  }

  async function rewind(key, duration) {
    if (current() !== key) throw new Error(selectTrack);
    const wasPlaying = playing();
    if (wasPlaying) player().click();
    const slider = controls(".playbackTimeline__progressWrapper");
    if (!slider || Math.abs(Number(slider.getAttribute("aria-valuemax")) - duration) > 1) {
      throw new Error(selectTrack);
    }
    const rect = slider.getBoundingClientRect();
    if (!rect.width) throw new Error(selectTrack);
    for (const type of ["mousedown", "mousemove", "mouseup", "click"]) {
      slider.dispatchEvent(new MouseEvent(type, {
        bubbles: true, view: window, buttons: type.startsWith("mouse") && type !== "mouseup" ? 1 : 0,
        clientX: rect.left, clientY: rect.top + rect.height / 2,
      }));
    }
    for (let i = 0; i < 30; i++) {
      if (current() !== key) throw new Error(interrupted);
      // The first audible frame may start a few milliseconds past zero.
      if (!playing() && position(duration) < 0.05) {
        // Let samples queued before the pause drain from the tab's audio output.
        if (wasPlaying) await new Promise(resolve => setTimeout(resolve, 180));
        if (current() !== key || playing() || !(position(duration) < 0.05)) throw new Error(interrupted);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(tr("Rewind to the start", "Перемотайте на начало"));
  }

  async function record(key, duration, signal, progress) {
    if (!player() || current() !== key) throw new Error(selectTrack);
    const devices = navigator.mediaDevices;
    const token = crypto.randomUUID();
    let stream, context, recorder, timer;
    const listeners = new AbortController();
    devices.setCaptureHandleConfig({ handle: token, permittedOrigins: [location.origin] });
    try {
      stream = await devices.getDisplayMedia({
        preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude",
        monitorTypeSurfaces: "exclude", systemAudio: "exclude",
        video: { displaySurface: "browser", frameRate: 1 },
        audio: { channelCount: 2, suppressLocalAudioPlayback: false, echoCancellation: false,
          noiseSuppression: false, autoGainControl: false },
      });
      const [video] = stream.getVideoTracks();
      const [audio] = stream.getAudioTracks();
      if (video?.getSettings().displaySurface !== "browser" || video.getCaptureHandle()?.handle !== token) {
        throw new Error(tr("Choose this SoundCloud tab", "Выберите эту вкладку SoundCloud"));
      }
      video.stop();
      if (!audio || audio.readyState !== "live") throw new Error(tr("Share tab audio", "Разрешите звук вкладки"));
      if (signal.aborted || location.pathname.replace(/\/$/, "") !== key) throw new Error(cancelled);
      const sound = new MediaStream([audio]);
      context = new AudioContext();
      const meter = context.createAnalyser();
      const samples = new Float32Array(meter.fftSize);
      context.createMediaStreamSource(sound).connect(meter);
      recorder = new MediaRecorder(sound, { mimeType: format, audioBitsPerSecond: 192000 });
      await rewind(key, duration);
      if (signal.aborted || audio.readyState !== "live") throw new Error(cancelled);
      const chunks = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      return await new Promise((resolve, reject) => {
        let last = 0, heard = false, complete = false;
        const start = performance.now();
        const fail = message => reject(new Error(message));
        const stop = () => fail(cancelled);
        function check() {
          const elapsed = (performance.now() - start) / 1000;
          const time = position(duration);
          const same = current() === key && location.pathname.replace(/\/$/, "") === key;
          if (!heard) {
            meter.getFloatTimeDomainData(samples);
            heard = samples.some(value => Math.abs(value) > 0.0001);
            if (!heard && elapsed > Math.min(8, duration - 0.15)) return fail(silent);
          }
          // Both clocks must reach the end. A new play queue item can reset the timeline.
          const ended = !same || !playing() || time < last - 0.1;
          if (heard && elapsed >= duration - 0.15 && (ended || elapsed >= duration + 0.05) &&
              Math.max(last, same ? time : 0) >= duration - 0.4) {
            complete = true;
            recorder.stop();
            return;
          }
          if (!same || !Number.isFinite(time) || time < last - 0.1 || time > elapsed + 0.8 ||
              (!playing() && elapsed > 0.5) || elapsed - time > 1) return fail(interrupted);
          last = time;
          progress(Math.min(99, Math.floor(100 * time / duration)));
          timer = setTimeout(check, 80);
        }
        recorder.onstop = () => {
          if (!complete) return fail(interrupted);
          resolve(new Blob(chunks, { type: format.split(";")[0] }));
        };
        recorder.onerror = () => fail(interrupted);
        for (const [target, event] of [[audio, "ended"], [window, "pagehide"], [signal, "abort"]]) {
          target.addEventListener(event, stop, { signal: listeners.signal });
        }
        recorder.start();
        player().click();
        check();
      });
    } catch (error) {
      if (error.name === "NotAllowedError" || error.name === "AbortError") throw new Error(cancelled);
      throw error;
    } finally {
      listeners.abort();
      clearTimeout(timer);
      if (recorder?.state === "recording") recorder.stop();
      stream?.getTracks().forEach(track => track.stop());
      context?.close();
      devices.setCaptureHandleConfig({});
    }
  }

  return { supported, record };
})();
