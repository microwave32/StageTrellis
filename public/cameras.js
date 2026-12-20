'use strict';
/**
 * Camera list, the selected camera (shared by every window), and saved presets.
 * The list itself lives on the server. The selection and presets live in this browser.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const SELECTED_KEY = 'stageTrellis.selectedCamera';
  const PRESET_COUNT = 8;
  let list = [];
  let selected = '';
  let channel = null;
  const listCallbacks = new Set();
  const selectCallbacks = new Set();

  try {
    selected = localStorage.getItem(SELECTED_KEY) || '';
  } catch (e) {
    selected = '';
  }
  try {
    channel = new BroadcastChannel('stagetrellis-camera');
    channel.onmessage = (e) => {
      if (e.data && e.data.type === 'select' && typeof e.data.id === 'string') {
        selected = e.data.id;
        selectCallbacks.forEach((cb) => cb(selected));
      }
    };
  } catch (e) {
    channel = null;
  }

  function ensureSelected() {
    if (!list.some((c) => c.id === selected)) selected = list[0] ? list[0].id : '';
  }

  function presetKey(id) {
    return 'stageTrellis.presets.' + id;
  }

  function readPresets(id) {
    try {
      const v = JSON.parse(localStorage.getItem(presetKey(id)) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) {
      return [];
    }
  }

  // USB stores a position. VISCA keeps its positions on the camera, so the
  // only local data needed for recall is a marker that the slot was saved.
  function cleanPreset(p, type) {
    let data = null;
    if (p?.data && typeof p.data === 'object' && !Array.isArray(p.data)) {
      if (type === 'uvc') {
        const axes = {};
        for (const axis of ['pan', 'tilt', 'zoom']) {
          if (Number.isFinite(p.data[axis])) axes[axis] = p.data[axis];
        }
        if (Object.keys(axes).length) data = axes;
      } else if (type === 'visca-raw' || type === 'visca-sony') data = {};
    }
    const speed = typeof p?.speed === 'number' || typeof p?.speed === 'string' ? Number(p.speed) : NaN;
    const thumbnail = typeof p?.thumbnail === 'string' && p.thumbnail.length <= 100000 &&
      /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]*={0,2}$/.test(p.thumbnail) ? p.thumbnail : '';
    return {
      name: typeof p?.name === 'string' ? p.name.slice(0, 40) : '',
      data, thumbnail,
      speed: Number.isFinite(speed) ? Math.max(1, Math.min(10, speed)) : 5
    };
  }
  const cleanSlots = (entries,cam) => Array.from({length:PRESET_COUNT},
    (_,index) => cleanPreset(entries?.[index],cam?.ptz?.type));

  Hub.cams = {
    PRESET_COUNT,
    list: () => list,
    selectedId() {
      ensureSelected();
      return selected;
    },
    selected() {
      ensureSelected();
      return list.find((c) => c.id === selected) || null;
    },
    select(id) {
      if (!list.some((c) => c.id === id)) return;
      selected = id;
      try {
        localStorage.setItem(SELECTED_KEY, id);
      } catch (e) {
        /* private mode: selection simply isn't remembered */
      }
      if (channel) channel.postMessage({ type: 'select', id });
      selectCallbacks.forEach((cb) => cb(selected));
    },
    set(newList) {
      const next = Array.isArray(newList) ? newList : [];
      if (JSON.stringify(next) === JSON.stringify(list)) return;
      list = JSON.parse(JSON.stringify(next));
      ensureSelected();
      listCallbacks.forEach((cb) => cb(list));
    },
    onList: (cb) => (listCallbacks.add(cb), () => listCallbacks.delete(cb)),
    onSelect: (cb) => (selectCallbacks.add(cb), () => selectCallbacks.delete(cb)),

    /** Always PRESET_COUNT entries. data is only used by USB cameras; thumbnails are small JPEG previews. */
    presets(id) {
      return cleanSlots(readPresets(id),list.find(c=>c.id===id));
    },
    setPreset(id, index, patch) {
      const cam = list.find(c=>c.id===id);
      if (!cam || !Number.isInteger(index) || index<0 || index>=PRESET_COUNT) return;
      const all = Hub.cams.presets(id);
      all[index] = cleanPreset({ ...all[index], ...patch },cam.ptz?.type);
      try {
        localStorage.setItem(presetKey(id), JSON.stringify(all));
      } catch (e) {
        Hub.log('warn', 'This browser would not let StageTrellis save the preset');
      }
    },
    exportPresets() {
      const out = {};
      for (const cam of list) out[cam.id] = Hub.cams.presets(cam.id);
      return out;
    },
    importPresets(value, cameras = list, storage = localStorage) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      try {
        for (const cam of cameras) {
          if (!/^[a-z0-9-]{1,40}$/.test(cam?.id)) return false;
          const entries = Object.hasOwn(value,cam.id) ? value[cam.id] : undefined;
          if (entries !== undefined && !Array.isArray(entries)) return false;
          storage.setItem(presetKey(cam.id), JSON.stringify(cleanSlots(entries,cam)));
        }
        return true;
      } catch (_) { return false; }
    }
  };
})();
