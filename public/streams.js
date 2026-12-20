'use strict';
/**
 * Shared camera streams. Several panels (camera wall, camera control, USB pan/tilt/zoom) can use the
 * same camera in one window; each acquire() is counted, and the camera is only closed when the last
 * user releases it.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const entries = new Map();

  function keyOf(deviceId, o) {
    return [deviceId, o.width, o.height, o.fps, o.ptz ? 'ptz' : ''].join('|');
  }

  function open(deviceId, o) {
    const video = {
      deviceId: { exact: deviceId },
      width: { ideal: o.width },
      height: { ideal: o.height },
      frameRate: { ideal: o.fps }
    };
    if (o.ptz) {
      // Asking for these is what makes Chrome/Edge offer the camera's motor controls to the page.
      video.pan = true;
      video.tilt = true;
      video.zoom = true;
    }
    return navigator.mediaDevices.getUserMedia({ audio: false, video });
  }

  async function acquire(deviceId, o) {
    const key = keyOf(deviceId, o);
    let entry = entries.get(key);
    if (!entry) {
      entry = { refs: 0, promise: open(deviceId, o) };
      entries.set(key, entry);
      const created = entry;
      created.promise.then(stream => {
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (entries.get(key) === created) entries.delete(key);
        }, { once: true });
      }, () => {});
      created.promise.catch(() => {
        if (entries.get(key) === created) entries.delete(key);
      });
    }
    entry.refs += 1;
    let stream;
    try {
      stream = await entry.promise;
    } catch (err) {
      entry.refs -= 1;
      throw err;
    }
    let released = false;
    const owner = entry;
    return {
      stream,
      release() {
        if (released) return;
        released = true;
        owner.refs -= 1;
        if (owner.refs <= 0) {
          if (entries.get(key) === owner) entries.delete(key);
          stream.getTracks().forEach((t) => t.stop());
        }
      }
    };
  }

  /** Camera preview settings, lowered by the Performance preset the same way the multiview is. */
  Hub.cameraStreamOptions = function () {
    const s = Hub.settings;
    let [width, height] = s.video.previewResolution.split('x').map(Number);
    let fps = Number(s.video.previewFrameRate);
    if (s.performance.preset === 'balanced') {
      width = Math.min(width, 1920);
      height = Math.min(height, 1080);
      fps = Math.min(fps, 30);
    } else if (s.performance.preset === 'efficient') {
      width = Math.min(width, 1280);
      height = Math.min(height, 720);
      fps = Math.min(fps, 30);
    }
    return { width, height, fps, ptz: true };
  };

    /** Closes every open camera at once (used when the program stops). */
  function stopAll() {
    for (const entry of entries.values()) entry.promise.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
    entries.clear();
  }

  Hub.streams = { acquire, stopAll };
})();
