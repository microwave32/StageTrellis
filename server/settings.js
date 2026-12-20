'use strict';
/**
 * Settings schema + persistent store.
 *
 * The schema drives both validation here and the generated Settings screen in
 * the renderer, so adding a setting means adding one entry below.
 * Every category can be reset on its own, and all of them can be reset at once.
 * Saved window layouts live in each browser (see public/windows.js), so a reset never touches them.
 */
const fs = require('fs');
const path = require('path');

const FRAME_RATES = ['24', '25', '30', '50', '60'].map((v) => [v, v + ' fps']);

const SCHEMA = [
  {
    id: 'appearance',
    label: 'Appearance',
    fields: [
      { key: 'theme', label: 'Colour theme', type: 'select', default: 'dark', options: [['dark', 'Dark'], ['light', 'Light'], ['contrast', 'High contrast'], ['night', 'Night']] }
    ]
  },
  {
    id: 'connection',
    label: 'Connection',
    fields: [
      {
        key: 'atemIp',
        label: 'ATEM IP address',
        type: 'text',
        default: '192.168.10.240',
        help: 'The ATEM Mini Pro must be on the same network as this computer. Its factory address is 192.168.10.240.'
      },
      { key: 'autoConnect', label: 'Connect automatically on launch', type: 'bool', default: true },
      { key: 'connectNow', label: 'Connect now', type: 'action', action: 'connect', help: 'Reconnects using the address above.' }
    ]
  },
  {
    id: 'multiview',
    label: 'Multiview',
    fields: [
      {
        key: 'mode',
        label: 'Multiview source',
        type: 'select',
        default: 'capture',
        options: [
          ['capture', 'ATEM HDMI out through a capture card'],
          ['cameras', 'Build it from my cameras (one box per camera)']
        ],
        help: 'Cameras mode draws its own Program, Preview and input boxes from the cameras you add in Settings > Cameras.'
      },
      {
        key: 'boxCount',
        label: 'Number of input boxes (cameras mode)',
        type: 'range',
        min: 1,
        max: 8,
        step: 1,
        default: 4,
        help: 'Box 1 shows ATEM input 1, and so on. A box with no camera stays black. Boxes only switch inputs your ATEM really has (Mini Pro: 4, Mini Extreme: 8).'
      },
      {
        key: 'captureDeviceId',
        label: 'Capture device',
        type: 'device',
        default: '',
        help: 'The USB capture card connected to the ATEM HDMI out.'
      },
      {
        key: 'resolution',
        label: 'Capture resolution',
        type: 'select',
        default: '1920x1080',
        options: [
          ['1280x720', '1280 x 720'],
          ['1920x1080', '1920 x 1080'],
          ['3840x2160', '3840 x 2160']
        ],
        help: 'Match the multiview output of your ATEM and the capture card.'
      },
      { key: 'frameRate', label: 'Capture frame rate', type: 'select', default: '60', options: FRAME_RATES },
      {
        key: 'captureInputs',
        label: 'HDMI multiview input positions',
        type: 'select',
        default: '4',
        options: [
          ['4', 'Inputs 1–4 above a status row'],
          ['8', 'Inputs 1–8 across two rows'],
          ['monitor', 'Monitor only (no tile switching)']
        ],
        help: 'Use only with a matching 16:9 HDMI layout and numbered inputs in order. For custom layouts, select Monitor only.'
      },
      {
        key: 'programSide',
        label: 'Program window position',
        type: 'select',
        default: 'left',
        options: [
          ['left', 'Program on the left, Preview on the right'],
          ['right', 'Program on the right, Preview on the left']
        ],
        help: 'Must match what your ATEM multiview shows, or clicks will land on the wrong windows. Check it once on your real unit.'
      },
      { key: 'showTally', label: 'Show tally outlines (red = program, green = preview)', type: 'bool', default: true }
    ]
  },
  {
    id: 'video',
    label: 'Camera video',
    fields: [
      {
        key: 'previewResolution',
        label: 'Camera preview resolution',
        type: 'select',
        default: '1280x720',
        options: [
          ['640x360', '640 x 360'],
          ['1280x720', '1280 x 720'],
          ['1920x1080', '1920 x 1080']
        ],
        help: 'Used for the camera wall and the Camera control preview. Raise it for sharper previews if your computer keeps up.'
      },
      {
        key: 'previewFrameRate',
        label: 'Camera preview frame rate',
        type: 'select',
        default: '30',
        options: [
          ['15', '15 fps'],
          ['24', '24 fps'],
          ['30', '30 fps'],
          ['60', '60 fps']
        ]
      },
      { key: 'showLabels', label: 'Show camera names on previews', type: 'bool', default: true }
    ]
  },
  {
    id: 'ptz',
    label: 'Camera control',
    fields: [
      {
        key: 'speed',
        label: 'Movement speed',
        type: 'range',
        min: 1,
        max: 10,
        step: 1,
        default: 5,
        help: 'Top speed when the joystick is pushed all the way. The slider on the Camera control panel changes this too.'
      },
      {
        key: 'response',
        label: 'Joystick feel',
        type: 'select',
        default: 'gentle',
        options: [
          ['linear', 'Linear - speed matches how far you push'],
          ['gentle', 'Gentle - finer control near the centre'],
          ['precise', 'Precise - very fine control near the centre']
        ]
      },
      {
        key: 'deadzone',
        label: 'Joystick dead zone',
        type: 'select',
        default: '0.1',
        options: [
          ['0.05', 'Small'],
          ['0.1', 'Medium'],
          ['0.18', 'Large']
        ],
        help: 'How far you push before the camera starts to move.'
      },
      { key: 'invertTilt', label: 'Invert up/down', type: 'bool', default: false }
    ]
  },
  {
    id: 'switcher',
    label: 'Switcher',
    fields: [
      {
        key: 'tileClickAction',
        label: 'Clicking an input in the multiview',
        type: 'select',
        default: 'preview',
        options: [
          ['preview', 'Sends it to Preview'],
          ['program', 'Switches it to Program (using your transition)']
        ]
      },
      {
        key: 'transitionOnProgram',
        label: 'Use the selected transition when choosing a Program source',
        type: 'bool',
        default: true,
        help: 'On: clicking a source on the Program row, a multiview box set to "Program", or Shift+1-9 runs your chosen transition and length. Off: it cuts instantly. Cut and Auto always work as labeled.'
      },
      { key: 'keyboardShortcuts', label: 'Keyboard shortcuts', type: 'bool', default: true, help: 'Open Keys to see and print the current bindings for this browser. A focused button uses Enter and Space to activate itself.' },
      {
        key: 'displayFps',
        label: 'Frame rate used to show transition length in seconds',
        type: 'select',
        default: '30',
        options: FRAME_RATES,
        help: 'The ATEM stores transition length in frames. Set this to your ATEM video mode so seconds read correctly.'
      }
    ]
  },
  {
    id: 'performance',
    label: 'Performance',
    fields: [
      {
        key: 'preset',
        label: 'Quality preset',
        type: 'select',
        default: 'maximum',
        options: [
          ['maximum', 'Maximum - use exactly the capture settings chosen in Multiview'],
          ['balanced', 'Balanced - cap capture at 1080p, 30 fps'],
          ['efficient', 'Efficient - cap capture at 720p, 30 fps']
        ],
        help: 'Maximum is the default. The other presets only ever lower what you chose.'
      },
      {
        key: 'pauseWhenHidden',
        label: 'Stop decoding video in minimized or hidden windows',
        type: 'bool',
        default: true,
        help: 'Costs nothing visible: a window nobody can see does not need to decode video.'
      },
      { key: 'showReadout', label: 'Show performance readout', type: 'bool', default: true },
      {
        key: 'readoutInterval',
        label: 'Readout update interval',
        type: 'select',
        default: '2000',
        options: [
          ['1000', 'Every 1 second'],
          ['2000', 'Every 2 seconds'],
          ['5000', 'Every 5 seconds']
        ]
      }
    ]
  },
  {
    id: 'layout',
    label: 'Layout',
    fields: [
      { key: 'showMultiview', label: 'Show Multiview panel', type: 'bool', default: true },
      { key: 'showSwitcher', label: 'Show Switcher panel', type: 'bool', default: true },
      { key: 'showCameras', label: 'Show Camera wall panel', type: 'bool', default: true },
      { key: 'showPtz', label: 'Show Camera control panel', type: 'bool', default: true },
      { key: 'showKeys', label: 'Show Keys & Macros panel', type: 'bool', default: true },
      { key: 'showAudio', label: 'Show Audio panel', type: 'bool', default: true },
      { key: 'showLog', label: 'Show Activity log', type: 'bool', default: true, help: 'Useful while testing a new setup. Hide it once everything works.' }
    ]
  }
];

function categoryById(id) {
  return SCHEMA.find((c) => c.id === id);
}

function fieldOf(categoryId, key) {
  const cat = categoryById(categoryId);
  return cat ? cat.fields.find((f) => f.key === key) : undefined;
}

function defaultsFor(categoryId) {
  const out = {};
  for (const f of categoryById(categoryId).fields) {
    if (f.type !== 'action') out[f.key] = f.default;
  }
  return out;
}

function allDefaults() {
  const out = {};
  for (const c of SCHEMA) out[c.id] = defaultsFor(c.id);
  return out;
}

/** Returns { ok, value }. Never throws. */
function coerce(field, value) {
  switch (field.type) {
    case 'bool':
      return typeof value === 'boolean' ? { ok: true, value } : { ok: false };
    case 'select': {
      const v = String(value);
      return field.options.some((o) => o[0] === v) ? { ok: true, value: v } : { ok: false };
    }
    case 'range': {
      const n = Number(value);
      if (!Number.isFinite(n) || n < field.min || n > field.max) return { ok: false };
      const step = field.step || 1;
      return { ok: true, value: Math.round(n / step) * step };
    }
    case 'text':
    case 'device':
      return typeof value === 'string' ? { ok: true, value: value.trim().slice(0, 200) } : { ok: false };
    default:
      return { ok: false };
  }
}

const PTZ_TYPES = ['none', 'uvc', 'visca-sony', 'visca-raw'];
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function isValidIPv4(ip) {
  if (!IPV4.test(ip)) return false;
  const first = Number(ip.split('.')[0]);
  return first !== 0 && first < 224; // no "this network", multicast or broadcast addresses
}

/** Validates and cleans a camera list. Throws an Error with a readable message. */
function normalizeCameras(list) {
  if (!Array.isArray(list)) throw new Error('Cameras must be a list');
  if (list.length > 12) throw new Error('At most 12 cameras are supported');
  const seen = new Set();
  return list.map((c, i) => {
    if (!c || typeof c !== 'object') throw new Error('Invalid camera entry');
    const id = String(c.id || '').trim();
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error('Invalid camera id');
    if (seen.has(id)) throw new Error('Duplicate camera id');
    seen.add(id);
    const name = String(c.name || '').trim().slice(0, 40) || 'Camera ' + (i + 1);
    const deviceId = typeof c.deviceId === 'string' ? c.deviceId.slice(0, 300) : '';
    const atemInput = Number.isInteger(c.atemInput) && c.atemInput >= 0 && c.atemInput <= 40 ? c.atemInput : 0;
    const raw = c.ptz && typeof c.ptz === 'object' ? c.ptz : {};
    const type = PTZ_TYPES.includes(raw.type) ? raw.type : 'none';
    let ip = '';
    let port = 0;
    if (type.startsWith('visca')) {
      ip = String(raw.ip || '').trim();
      if (ip && !isValidIPv4(ip)) throw new Error('"' + name + '": enter the camera\'s IP address like 192.168.1.50');
      port = raw.port ? Number(raw.port) : 0;
      if (port && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('"' + name + '": the port must be a number from 1 to 65535');
    }
    return { id, name, deviceId, atemInput, ptz: { type, ip, port } };
  });
}

const MAX_STILLS = 8;

/** Stills are uploaded pictures for the STILL button. Only the list is kept here; the files sit next to the settings file. */
function normalizeStills(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && /^[0-9a-f]{12}$/.test(String(s.id)) && (s.ext === 'jpg' || s.ext === 'png'))
    .slice(0, MAX_STILLS)
    .map((s) => ({ id: String(s.id), ext: s.ext, name: String(s.name || 'Still').slice(0, 40) }));
}

function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

function readSettings(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const raw = JSON.parse(text);
    if (raw?.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)) return raw;
  } catch { /* An interrupted or damaged file is handled by the caller. */ }
  return null;
}

class SettingsStore {
  constructor(file) {
    this.file = file;
    this.settings = allDefaults();
    this.cameras = [];
    this.stills = [];
    this.activeStill = '';
    this.recoveryFile = file + '.recovery';
    this.recoveryMessage = '';
    this.showImportId = '';
    this._load();
  }

  _load() {
    let raw = readSettings(this.file);
    if (!raw) {
      const recovery = readSettings(this.recoveryFile);
      if (raw === undefined && recovery === undefined) return;
      this.recoveryMessage = recovery
        ? 'Recovered settings from the local copy. Verify camera assignments and the switcher address before connecting.'
        : 'Saved settings could not be read. Check your settings or import a show before connecting.';
      if (raw === null) {
        const damaged = this.file + '.damaged';
        if (!fs.existsSync(damaged)) fs.copyFileSync(this.file, damaged, fs.constants.COPYFILE_EXCL);
      }
      if (!recovery) return;
      raw = recovery;
    }
    if (raw && raw.settings && typeof raw.settings === 'object') {
      for (const cat of SCHEMA) {
        for (const f of cat.fields) {
          if (f.type === 'action') continue;
          const saved = raw.settings[cat.id] && raw.settings[cat.id][f.key];
          if (saved === undefined) continue;
          const r = coerce(f, saved);
          if (r.ok) this.settings[cat.id][f.key] = r.value;
        }
      }
    }
    if (/^[a-f0-9]{32}$/.test(raw.showImportId)) this.showImportId = raw.showImportId;
    this.stills = normalizeStills(raw && raw.stills);
    this.activeStill = raw && this.stills.some((s) => s.id === raw.activeStill) ? raw.activeStill : this.stills[0] ? this.stills[0].id : '';
    try {
      if (raw && Array.isArray(raw.cameras)) this.cameras = normalizeCameras(raw.cameras);
    } catch (e) {
      this.cameras = []; // a damaged camera list is dropped rather than blocking startup
    }
  }

  getAll() {
    return JSON.parse(JSON.stringify(this.settings));
  }

  get(categoryId, key) {
    return this.settings[categoryId] && this.settings[categoryId][key];
  }

  set(categoryId, key, value) {
    const f = fieldOf(categoryId, key);
    if (!f || f.type === 'action') throw new Error('Unknown setting: ' + categoryId + '.' + key);
    const r = coerce(f, value);
    if (!r.ok) throw new Error('Invalid value for ' + categoryId + '.' + key);
    this._commit({settings:{...this.settings,[categoryId]:{...this.settings[categoryId],[key]:r.value}}});
    return r.value;
  }

  resetCategory(categoryId) {
    if (!categoryById(categoryId)) throw new Error('Unknown category: ' + categoryId);
    this._commit({settings:{...this.settings,[categoryId]:defaultsFor(categoryId)}});
  }

  resetAll() {
    this._commit({settings:allDefaults()});
  }

  getCameras() {
    return JSON.parse(JSON.stringify(this.cameras));
  }

  /** Cameras are configuration, not settings: "Reset all" leaves them alone. */
  setCameras(list) {
    this._commit({cameras:normalizeCameras(list)});
    return this.getCameras();
  }

  /** Validate a full imported configuration before replacing any live settings. */
  replaceConfiguration(settings, cameras, media, showImportId='') {
    if (typeof showImportId!=='string' || (showImportId && !/^[a-f0-9]{32}$/.test(showImportId))) throw Error('Invalid show import ID');
    if (this._wiped) throw Error('Settings were reset. Restart before importing.');
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Settings must be an object');
    const nextSettings = allDefaults();
    for (const cat of SCHEMA) for (const field of cat.fields) {
      if (field.type === 'action') continue;
      const value = settings[cat.id] && settings[cat.id][field.key];
      if (value === undefined) continue;
      const result = coerce(field, value);
      if (!result.ok) throw new Error('Invalid value for ' + cat.id + '.' + field.key);
      nextSettings[cat.id][field.key] = result.value;
    }
    const nextCameras = normalizeCameras(cameras);
    const next = {settings:nextSettings,cameras:nextCameras,showImportId};
    if (media) Object.assign(next,{stills:normalizeStills(media.list),activeStill:media.activeId});
    this._commit(next);
    return { settings: this.getAll(), cameras: this.getCameras() };
  }

  getStills() {
    return { list: JSON.parse(JSON.stringify(this.stills)), activeId: this.activeStill };
  }

  addStill(entry) {
    if (this.stills.length >= MAX_STILLS) throw new Error('You can keep up to ' + MAX_STILLS + ' stills. Remove one first.');
    this._commit({stills:this.stills.concat(normalizeStills([entry])),activeStill:this.activeStill || entry.id});
    return this.getStills();
  }

  removeStill(id) {
    const gone = this.stills.find((s) => s.id === id);
    if (!gone) throw new Error('Unknown still');
    const stills = this.stills.filter((s) => s.id !== id);
    this._commit({stills,activeStill:this.activeStill === id ? (stills[0]?.id || '') : this.activeStill});
    return { gone, stills: this.getStills() };
  }

  setActiveStill(id) {
    if (!this.stills.some((s) => s.id === id)) throw new Error('Unknown still');
    this._commit({activeStill:id});
    return this.getStills();
  }

  _commit(next) {
    if (this._wiped) throw Error('Settings were reset. Restart before saving.');
    const previous = {settings:this.settings,cameras:this.cameras,stills:this.stills,activeStill:this.activeStill,showImportId:this.showImportId};
    Object.assign(this,next);
    if (!this.flush()) {
      Object.assign(this,previous);
      throw Error('Could not save the show. Previous configuration retained.');
    }
  }

  /** Writes immediately (atomic: temp file then rename). Returns true when the data reached the disk. */
  flush() {
    if (this._wiped) return true; // after a factory reset nothing may be written again
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const text = JSON.stringify({ settings: this.settings, cameras: this.cameras, stills: this.stills, activeStill: this.activeStill, showImportId:this.showImportId }, null, 2);
      writeAtomic(this.file, text);
      // Once committed, a backup failure cannot roll back the main file.
      try { writeAtomic(this.recoveryFile, text); }
      catch (error) { console.error('Could not update settings recovery copy:', error.message); }
      return true;
    } catch (e) {
      console.error('Could not save settings:', e.message);
      return false;
    }
  }

  /**
   * Factory reset: forgets everything in memory and deletes the saved data from disk
   * (settings file, its temp file, every saved still and the folder they were in).
   * Only files this program creates are removed. Returns the list of things that could not be deleted.
   */
  wipe() {
    this._wiped = true;
    this.showImportId = '';
    this.settings = allDefaults();
    this.cameras = [];
    this.stills = [];
    this.activeStill = '';
    const failed = [];
    const remove = (file) => {
      try {
        fs.rmSync(file, { force: true });
      } catch (e) {
        failed.push(file);
      }
    };
    const stillsDir = path.join(path.dirname(this.file), 'stills');
    try {
      for (const name of fs.readdirSync(stillsDir)) if (/^[0-9a-f]{12}\.(jpg|png)$/.test(name)) remove(path.join(stillsDir, name));
      fs.rmdirSync(stillsDir);
    } catch (e) {
      /* no stills folder, or it still holds something that is not ours: leave it */
    }
    remove(this.file);
    remove(this.file + '.tmp');
    remove(this.recoveryFile);
    remove(this.recoveryFile + '.tmp');
    remove(this.file + '.damaged');
    remove(path.join(path.dirname(this.file), 'audit.jsonl'));
    try {
      fs.rmdirSync(path.dirname(this.file)); // only succeeds when the folder is now empty
    } catch (e) {
      /* not empty or already gone */
    }
    return failed;
  }
}

module.exports = { MAX_STILLS, SCHEMA, SettingsStore, allDefaults, defaultsFor, normalizeCameras, isValidIPv4 };
