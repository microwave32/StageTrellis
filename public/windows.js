'use strict';
/**
 * Pop-out windows and saved layouts (main window only).
 *
 * Panels open in their own browser windows. Chrome and Edge can place a window on a chosen monitor
 * once the user allows "window management"; otherwise the window opens normally and can be dragged.
 * Layouts are stored in this browser (localStorage) because window positions belong to one computer.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const KEY = 'stageTrellis.layouts';
  const popups = {};
  const windowCallbacks = new Set();
  const layoutCallbacks = new Set();
  let timer = null;

  function readLayouts() {
    try {
      const value = JSON.parse(localStorage.getItem(KEY) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (e) {
      return {};
    }
  }

  function writeLayouts(value, storage=localStorage) {
    try {
      storage.setItem(KEY, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function replaceLayouts(value, storage=localStorage) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'Layouts must be an object' };
    const clean = {};
    for (const [name, entries] of Object.entries(value)) {
      if (!name.trim() || name.length > 60 || !Array.isArray(entries)) continue;
      clean[name] = entries.filter((x) => x && typeof x.panel === 'string' && Number.isFinite(x.left) && Number.isFinite(x.top) && Number.isFinite(x.width) && Number.isFinite(x.height)).map((x) => ({ panel: x.panel, left: x.left, top: x.top, width: Math.max(320, Math.min(7680, x.width)), height: Math.max(240, Math.min(4320, x.height)) })).slice(0, 12);
    }
    if (!writeLayouts(clean,storage)) return { ok: false, error: 'This browser would not save the imported layouts' };
    if (storage===localStorage) { fireLayouts(); fireWindows(); }
    return { ok: true };
  }
  window.addEventListener('stagetrellis:show-imported',()=>{fireLayouts();fireWindows();});

  function list() {
    return Object.keys(popups).filter((k) => popups[k] && !popups[k].closed);
  }

  function fireWindows() {
    windowCallbacks.forEach((cb) => cb(list()));
  }

  function fireLayouts() {
    layoutCallbacks.forEach((cb) => cb(readLayouts()));
  }

  function prune() {
    let changed = false;
    for (const k of Object.keys(popups)) {
      if (!popups[k] || popups[k].closed) {
        delete popups[k];
        changed = true;
      }
    }
    if (changed) fireWindows();
  }

  function startWatching() {
    if (timer) return;
    timer = setInterval(prune, 1000);
  }

  async function displays() {
    if (typeof window.getScreenDetails !== 'function') return [];
    try {
      const details = await window.getScreenDetails();
      return details.screens.map((s, i) => ({
        label: 'Display ' + (i + 1) + ' - ' + s.width + 'x' + s.height + (s.isPrimary ? ' (main)' : ''),
        left: s.availLeft,
        top: s.availTop,
        width: s.availWidth,
        height: s.availHeight,
        primary: !!s.isPrimary
      }));
    } catch (e) {
      return []; // permission declined
    }
  }

  function popOut(panel, bounds) {
    const existing = popups[panel];
    if (existing && !existing.closed) {
      if (bounds) {
        existing.moveTo(Math.round(bounds.left), Math.round(bounds.top));
        existing.resizeTo(Math.round(bounds.width), Math.round(bounds.height));
      }
      existing.focus();
      return { ok: true };
    }
    let features = 'popup=yes';
    if (bounds) {
      features += ',left=' + Math.round(bounds.left) + ',top=' + Math.round(bounds.top) + ',width=' + Math.round(bounds.width) + ',height=' + Math.round(bounds.height);
    } else {
      features += ',width=1280,height=720';
    }
    const win = window.open('/?panel=' + encodeURIComponent(panel), 'hub-' + panel, features);
    if (!win) {
      return { ok: false, error: 'The browser blocked the pop-up. Click the pop-up icon at the right end of the address bar and choose Always allow.' };
    }
    // window.open sizes the viewport in browsers. Layouts store the outer frame.
    if (bounds) win.resizeTo(Math.round(bounds.width), Math.round(bounds.height));
    popups[panel] = win;
    startWatching();
    fireWindows();
    return { ok: true };
  }

  function close(panel) {
    const win = popups[panel];
    if (win && !win.closed) win.close();
    delete popups[panel];
    fireWindows();
  }

  function saveLayout(name) {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) return { ok: false, error: 'Please enter a layout name' };
    const entries = list().map((k) => {
      const w = popups[k];
      return { panel: k, left: w.screenX, top: w.screenY, width: w.outerWidth, height: w.outerHeight };
    });
    const all = readLayouts();
    all[clean] = entries;
    if (!writeLayouts(all)) return { ok: false, error: 'This browser would not let StageTrellis save the layout' };
    fireLayouts();
    return { ok: true };
  }

  function loadLayout(name) {
    const entries = readLayouts()[name];
    if (!entries) return { ok: false, error: 'No such layout' };
    for (const k of list()) if (!entries.some((e) => e.panel === k)) close(k);
    for (const e of entries) {
      const r = popOut(e.panel, e);
      if (!r.ok) return r;
    }
    return { ok: true };
  }

  function deleteLayout(name) {
    const all = readLayouts();
    delete all[name];
    writeLayouts(all);
    fireLayouts();
    return { ok: true };
  }

  window.addEventListener('pagehide', () => list().forEach((k) => popups[k].close()));

  Hub.windows = {
    list,
    displays,
    popOut,
    close,
    saveLayout,
    loadLayout,
    deleteLayout,
    layouts: readLayouts,
    replaceLayouts,
    onChange: (cb) => (windowCallbacks.add(cb), () => windowCallbacks.delete(cb)),
    onLayouts: (cb) => (layoutCallbacks.add(cb), () => layoutCallbacks.delete(cb))
  };
})();
