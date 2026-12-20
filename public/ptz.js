'use strict';
/**
 * Camera motor control. One interface, two drivers:
 *   "uvc"   - USB cameras: the browser's own pan/tilt/zoom controls (Chrome or Edge, cameras that support it)
 *   "visca" - network cameras: commands go through the StageTrellis server as VISCA over IP
 *
 * Movement values are -1..1: pan right/left, tilt up/down, zoom in/out. They arrive already scaled by the
 * speed setting. USB cameras have no "keep moving" command, so a timer steps them smoothly while a value is held.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const uvc = new Map();
  const TICK_MS = 80;
  const FULL_RANGE_PER_SECOND = 0.3; // fraction of a USB camera's range crossed per second at full speed
  let lastErrorAt = 0;

  function reportError(message) {
    const now = Date.now();
    if (now - lastErrorAt > 5000) {
      lastErrorAt = now;
      Hub.log('error', message);
    }
  }

  function typeOf(cam) {
    return cam && cam.ptz ? cam.ptz.type : 'none';
  }

  function isNetwork(cam) {
    const t = typeOf(cam);
    return t === 'visca-sony' || t === 'visca-raw';
  }

  function canControl(cam) {
    if (!cam) return false;
    if (typeOf(cam) === 'uvc') return !!cam.deviceId;
    return isNetwork(cam);
  }

  function describe(cam) {
    const t = typeOf(cam);
    if (Hub.accessRole==='camera' && isNetwork(cam)) return 'Network camera';
    if (t === 'uvc') return cam.deviceId ? 'USB camera controls' : 'USB controls need a video source';
    if (isNetwork(cam)) return cam.ptz.ip ? 'Network camera ' + cam.ptz.ip : 'Network camera, no IP address yet';
    return 'No motor control';
  }

  // Renew only the movement the host acknowledged. A late response must never
  // restart movement after release, a preset recall or another operator's move.
  const held = new Map();
  function forget(key) {
    const active = held.get(key);
    if (!active) return;
    clearTimeout(active.timer);
    held.delete(key);
  }

  function renew(active, motionId) {
    active.timer = setTimeout(async () => {
      const {cam, axis, key} = active;
      if (held.get(key) !== active) return;
      if (Hub.locked || Hub.serverOffline) return forget(key);
      const result = await window.hub.ptz(cam.id, 'hold', {axis, motionId});
      if (held.get(key) !== active) return;
      if (result.ok) renew(active, motionId);
      else {
        forget(key);
        reportError(cam.name + ': movement interrupted. Check the camera and release the control.');
      }
    }, 300);
  }

  async function net(cam, action, args = {}) {
    const axis = action === 'move' || action === 'zoom';
    const moving = action === 'move' ? args.pan || args.tilt : action === 'zoom' && args.v;
    const stopping = action === 'stop' || (axis && !moving);
    if (!stopping && (Hub.locked || Hub.serverOffline)) {
      return {ok:false, error:Hub.locked ? 'Panel is locked' : 'Host disconnected'};
    }
    const key = cam.id + ':' + action;
    if (axis) forget(key);
    if (['stop','home','recall'].includes(action)) {
      forget(cam.id + ':move');
      forget(cam.id + ':zoom');
    }
    const active = moving && {cam, axis:action, key};
    if (active) held.set(key,active);
    const r = await window.hub.ptz(cam.id, action, args);
    if (active && held.get(key) === active) {
      if (r.ok && r.motionId) renew(active, r.motionId);
      else forget(key);
    }
    if (!r.ok) reportError(cam.name + ': ' + (r.error || 'camera command failed'));
    return r;
  }

  // ------------------------------------------------------------ USB (UVC) driver
  function dropUvc(id) {
    const e = uvc.get(id);
    if (!e) return;
    uvc.delete(id);
    e.recall = null;
    clearInterval(e.timer);
    if (e.lease) e.lease.release();
  }

  function uvcEntry(cam) {
    let e = uvc.get(cam.id);
    if (e && e.deviceId !== cam.deviceId) {
      dropUvc(cam.id);
      e = null;
    }
    if (!e) {
      e = { deviceId: cam.deviceId, v: { pan: 0, tilt: 0, zoom: 0 }, timer: null, acc: {}, cur: {}, caps: {}, track: null, lease: null };
      const created = e;
      created.ready = (async () => {
        created.lease = await Hub.streams.acquire(cam.deviceId, Hub.cameraStreamOptions());
        if (uvc.get(cam.id) !== created) {
          created.lease.release();
          throw new Error('cancelled');
        }
        created.track = created.lease.stream.getVideoTracks()[0];
        created.track?.addEventListener?.('ended', () => {
          if (uvc.get(cam.id) === created) dropUvc(cam.id);
        }, { once: true });
        created.caps = (created.track && created.track.getCapabilities && created.track.getCapabilities()) || {};
        const s = (created.track && created.track.getSettings && created.track.getSettings()) || {};
        for (const k of ['pan', 'tilt', 'zoom']) {
          const c = created.caps[k];
          const start = typeof s[k] === 'number' ? s[k] : c ? (c.min + c.max) / 2 : 0;
          created.acc[k] = start;
          created.cur[k] = start;
        }
        if (!created.caps.pan && !created.caps.tilt && !created.caps.zoom) {
          throw new Error('this camera does not offer pan, tilt or zoom to the browser');
        }
        return created;
      })();
      created.ready.catch(() => {
        if (uvc.get(cam.id) === created) dropUvc(cam.id);
      });
      uvc.set(cam.id, created);
    }
    return e.ready;
  }

  function quantize(cap, value) {
    const step = cap.step || 0;
    return step > 0 ? cap.min + Math.round((value - cap.min) / step) * step : value;
  }

  function applyAxes(e, patch) {
    if (!Object.keys(patch).length) return Promise.resolve();
    return e.track.applyConstraints({ advanced: [patch] });
  }

  function tick(e) {
    const patch = {};
    for (const key of ['pan', 'tilt', 'zoom']) {
      const v = e.v[key];
      const cap = e.caps[key];
      if (!v || !cap) continue;
      const range = cap.max - cap.min;
      if (!(range > 0)) continue;
      e.acc[key] = Math.min(cap.max, Math.max(cap.min, e.acc[key] + v * FULL_RANGE_PER_SECOND * range * (TICK_MS / 1000)));
      const applied = quantize(cap, e.acc[key]);
      if (applied !== e.cur[key]) {
        e.cur[key] = applied;
        patch[key] = applied;
      }
    }
    applyAxes(e, patch).catch((err) => reportError('Camera movement failed: ' + err.message));
  }

  function setVelocity(e, patch) {
    e.recall = null;
    Object.assign(e.v, patch);
    const moving = e.v.pan || e.v.tilt || e.v.zoom;
    if (moving && !e.timer) e.timer = setInterval(() => tick(e), TICK_MS);
    if (!moving && e.timer) {
      clearInterval(e.timer);
      e.timer = null;
    }
  }

  async function withUvc(cam, fn) {
    const signal = Hub.panelSignal();
    if (signal.aborted) return null;
    try {
      const ready = uvcEntry(cam);
      const stopToken = uvc.get(cam.id).stopToken;
      const e = await ready;
      if (signal.aborted || e.stopToken !== stopToken || uvc.get(cam.id) !== e) return null;
      return await fn(e);
    } catch (err) {
      if (err.message !== 'cancelled') reportError(cam.name + ': ' + err.message);
      return null;
    }
  }

  // ------------------------------------------------------------ public interface
  window.addEventListener('stagetrellis:locked', () => {
    for (const e of uvc.values()) setVelocity(e, {pan:0,tilt:0,zoom:0});
  });
  Hub.ptz = {
    canControl,
    describe,

    move(cam, pan, tilt) {
      if (isNetwork(cam)) return net(cam, 'move', { pan, tilt });
      return withUvc(cam, (e) => setVelocity(e, { pan, tilt }));
    },

    zoom(cam, v) {
      if (isNetwork(cam)) return net(cam, 'zoom', { v });
      return withUvc(cam, (e) => setVelocity(e, { zoom: v }));
    },

    async stop(cam) {
      if (isNetwork(cam)) return net(cam, 'stop');
      const e = uvc.get(cam.id);
      if (e) {
        e.stopToken = Symbol();
        setVelocity(e, { pan: 0, tilt: 0, zoom: 0 });
      }
    },

    home(cam) {
      if (isNetwork(cam)) return net(cam, 'home');
      return withUvc(cam, async (e) => {
        setVelocity(e, { pan: 0, tilt: 0, zoom: 0 });
        const patch = {};
        for (const key of ['pan', 'tilt']) {
          if (e.caps[key]) patch[key] = quantize(e.caps[key], (e.caps[key].min + e.caps[key].max) / 2);
        }
        if (e.caps.zoom) patch.zoom = e.caps.zoom.min;
        Object.assign(e.cur, patch);
        Object.assign(e.acc, patch);
        await applyAxes(e, patch);
      });
    },

    /** Returns what to keep: USB cameras give back a position, network cameras store it themselves. */
    async save(cam, slot) {
      if (isNetwork(cam)) {
        const r = await net(cam, 'save', { n: slot });
        return r.ok ? {} : null;
      }
      return withUvc(cam, (e) => ({ pan: e.cur.pan, tilt: e.cur.tilt, zoom: e.cur.zoom }));
    },

    async recall(cam, slot, data, speed = 5, cueSignal) {
      cueSignal?.throwIfAborted();
      if (isNetwork(cam)) return net(cam, 'recall', { n: slot });
      if (!data) {
        Hub.log('warn', 'That preset is empty. Turn on Edit presets and click it to save the current position.');
        return null;
      }
      return withUvc(cam, async (e) => {
        setVelocity(e, { pan: 0, tilt: 0, zoom: 0 });
        const token = e.recall = Symbol();
        const start = { ...e.cur };
        const target = {};
        let distance = 0;
        for (const key of ['pan', 'tilt', 'zoom']) {
          const cap = e.caps[key];
          if (!cap || cap.max <= cap.min || !Number.isFinite(data[key])) continue;
          target[key] = Math.min(cap.max, Math.max(cap.min, data[key]));
          distance = Math.max(distance, Math.abs(target[key] - start[key]) / (cap.max - cap.min));
        }
        const rate = FULL_RANGE_PER_SECOND * Math.min(10, Math.max(1, Number(speed) || 5)) / 10;
        const steps = Math.max(1, Math.ceil(1000 * distance / rate / TICK_MS));
        for (let i = 1; i <= steps; i++) {
          if (i > 1) await new Promise(resolve => setTimeout(resolve, TICK_MS));
          cueSignal?.throwIfAborted();
          if (e.recall !== token) return { ok:false, error:'Camera movement interrupted' };
          const t = i / steps;
          const progress = t * t * (3 - 2 * t);
          const patch = {};
          for (const key of Object.keys(target)) {
            const value = quantize(e.caps[key], start[key] + (target[key] - start[key]) * progress);
            if (value !== e.cur[key]) patch[key] = value;
          }
          await applyAxes(e, patch);
          if (e.recall !== token) return { ok:false, error:'Camera movement interrupted' };
          Object.assign(e.cur, patch);
          Object.assign(e.acc, patch);
        }
        return { ok:Object.keys(target).length > 0 };
      });
    },

    releaseAll() {
      for (const cam of new Set([...held.values()].map(active => active.cam))) net(cam, 'stop');
      for (const id of [...uvc.keys()]) dropUvc(id);
    }
  };
})();
