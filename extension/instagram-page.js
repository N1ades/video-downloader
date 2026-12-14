(() => {
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

  function fbidToCode(fbid) {
    if (!/^\d+$/.test(fbid || "")) return null;
    let value = BigInt(fbid);
    if (value <= 0n) return null;
    let code = "";
    while (value > 0n) {
      code = ALPHABET[Number(value % 64n)] + code;
      value /= 64n;
    }
    return code;
  }

  // Instagram's Comet player mounts MediaSource blobs on <video>, while keeping
  // the progressive MP4 URLs and media ID on the element's React fiber props.
  document.addEventListener("ig-save-inspect", event => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement)) return;
    const key = Object.keys(video).find(name => name.startsWith("__reactFiber$"));
    let hdSrc = null;
    let sdSrc = null;
    let fbid = null;
    for (let fiber = key && video[key], depth = 0; fiber && depth < 50; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props || typeof props !== "object") continue;
      if (!fbid && props.coreVideoPlayerMetaData?.videoFBID != null) {
        fbid = String(props.coreVideoPlayerMetaData.videoFBID);
      }
      if (!hdSrc && !sdSrc && Array.isArray(props.implementations)) {
        for (const item of props.implementations) {
          const data = item?.data;
          if (typeof data?.hdSrc === "string" && data.hdSrc) hdSrc = data.hdSrc;
          if (typeof data?.sdSrc === "string" && data.sdSrc) sdSrc = data.sdSrc;
          if (hdSrc || sdSrc) break;
        }
      }
      if ((hdSrc || sdSrc) && fbid) break;
    }
    if (hdSrc || sdSrc || fbid) {
      video.dataset.igSaveMeta = JSON.stringify({ hdSrc, sdSrc, fbid, code: fbidToCode(fbid) });
    }
  }, true);
})();
