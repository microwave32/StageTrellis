'use strict';
const crypto = require('crypto');
/**
 * StageTrellis local server.
 *
 * Serves the browser app from /public and bridges it to the ATEM:
 *   GET  /events  - Server-Sent Events stream (ATEM state, settings changes, log lines)
 *   POST /rpc     - { method, args } -> { ok, result } (commands and settings)
 *
 * Security: by default it only listens on this computer (127.0.0.1) and only answers requests whose
 * Host is localhost, so websites you visit cannot drive your ATEM. Start with --lan to let other
 * devices on your network open it with an access link or configured HTTPS login.
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { SettingsStore, SCHEMA, MAX_STILLS, allDefaults } = require('./settings');
const { AtemManager } = require('./atem');
const showAssets = require('./show-assets');
const discovery = require('./discovery');
const { ViscaClient } = require('./visca');

const MIME = {
  '.mp4': 'video/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const DATA_DIR_NAME = '.stagetrellis';
const LEGACY_DATA_DIR_NAME = '.command-hub'; // used by the earlier "Command Hub" builds

function defaultDataFile() {
  const custom = process.env.STAGETRELLIS_DATA || process.env.COMMAND_HUB_DATA;
  if (custom) return custom;
  const file = path.join(os.homedir(), DATA_DIR_NAME, 'settings.json');
  const old = path.join(os.homedir(), LEGACY_DATA_DIR_NAME, 'settings.json');
  try {
    // First start after upgrading: carry the old settings over once.
    if (!fs.existsSync(file) && fs.existsSync(old)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(old, file);
    }
  } catch (e) {
    /* start fresh */
  }
  return file;
}

/** Folders of earlier builds that a factory reset should also clear (only when the default location is in use). */
function legacyDataFile() {
  return path.join(os.homedir(), LEGACY_DATA_DIR_NAME, 'settings.json');
}

const {lanAccounts,readAudit}=require('./lan-accounts');

function createApp(opts = {}) {
  const publicDir = path.resolve(opts.publicDir || path.join(__dirname, '..', 'public'));
  const lan = !!opts.lan;
  const host = opts.host || (lan ? '0.0.0.0' : '127.0.0.1');
  // In LAN mode other devices must present this key (the link printed at start-up carries it).
  const accessKey = lan ? opts.accessKey || crypto.randomBytes(18).toString('hex') : null;
  const guestKey = lan ? opts.guestKey || crypto.randomBytes(18).toString('hex') : null;
  const env = lan ? (opts.lanEnv || process.env) : {};
  const users=lanAccounts(opts,env);
  const accounts=[...users.keys()];
  const tlsKeyPath = opts.tlsKey || env.STAGETRELLIS_TLS_KEY || '';
  const tlsCertPath = opts.tlsCert || env.STAGETRELLIS_TLS_CERT || '';
  if (!!tlsKeyPath !== !!tlsCertPath) throw new Error('Set both STAGETRELLIS_TLS_KEY and STAGETRELLIS_TLS_CERT to enable HTTPS');
  if (accounts.length && (!lan || !tlsKeyPath)) throw new Error('LAN password access requires LAN mode and HTTPS certificate and key files');
  const tlsOptions = tlsKeyPath ? { key: fs.readFileSync(tlsKeyPath), cert: fs.readFileSync(tlsCertPath) } : null;
  const protocol = tlsOptions ? 'https' : 'http';
  const MAX_EVENT_CLIENTS = 40;
  const MAX_GUEST_CLIENTS = 30; // the rest stay free for operators
  const store = new SettingsStore(opts.dataFile || defaultDataFile());
  if (store.recoveryMessage) store.settings.connection.autoConnect = false;
  const stillsDir = path.join(path.dirname(store.file), 'stills');
  const auditFile = path.join(path.dirname(store.file), 'audit.jsonl');
  const atem = new AtemManager(opts.AtemClass ? { AtemClass: opts.AtemClass } : {});
  const visca = opts.visca || new ViscaClient();
  const clients = new Set();
  const logs = [];
  let audit = [], auditNeedsNewline=false;
  try {
    const text=fs.readFileSync(auditFile,'utf8');
    audit = readAudit(text);
    auditNeedsNewline = !!text && !text.endsWith('\n');
  } catch (_) { audit = []; }
  let reconnectTimer = null;
  let lastRefusal = 0;
  let finding, testing;
  let heartbeat = null;
  let lastCpu = process.cpuUsage();
  let lastTime = process.hrtime.bigint();

  // ------------------------------------------------------------ events out
  function broadcast(event, payload) {
    for (const client of clients) {
      if (event === 'audio:levels' && payload && (client.role === 'camera' || client.res.writableNeedDrain)) continue;
      if (client.role !== 'controller' && ['settings:changed','log:entry','stills:changed'].includes(event)) continue;
      let safePayload = payload;
      if (client.role !== 'controller' && event === 'cameras:changed') safePayload = cameraList(payload, client.role);
      if (client.role !== 'controller' && event === 'atem:state' && payload) safePayload = monitorSnapshot(payload,client.role);
      client.res.write('event: ' + event + '\ndata: ' + JSON.stringify(safePayload) + '\n\n');
    }
  }

  function logLine(level, message) {
    const entry = { time: Date.now(), level, message };
    logs.push(entry);
    if (logs.length > 200) logs.shift();
    broadcast('log:entry', entry);
  }

  function auditAction(role, operator, method, args) {
    if (store._wiped) return; // a factory reset must not leave a new file behind
    if (method === 'ptz' && args[1] === 'hold') return; // Renewing an existing movement sends no new command.
    const actionNames = new Set(['saveCameras', 'importShow', 'uploadStill', 'removeStill', 'setActiveStill', 'atemUploadStill', 'ptz', 'setSetting', 'resetCategory', 'resetAll', 'atem']);
    if (!actionNames.has(method) && !['exportStills','exportMacro','restoreMacro'].includes(method)) return;
    let detail = method;
    if (method==='restoreMacro') detail += ':' + (args[0].index+1);
    if (method === 'atem' && typeof args[0] === 'string') detail += ':' + args[0].slice(0, 40);
    else if (method === 'ptz' && typeof args[1] === 'string') detail += ':' + args[1].slice(0, 20);
    else if (method === 'setSetting' && typeof args[0] === 'string' && typeof args[1] === 'string') detail += ':' + args[0].slice(0, 32) + '.' + args[1].slice(0, 32);
    else if (method === 'resetCategory' && typeof args[0] === 'string') detail += ':' + args[0].slice(0, 32);
    const entry = { time: Date.now(), role, operator, action: detail };
    // A held joystick or fader repeats many times a second and would push everything else out.
    if (['ptz:move', 'ptz:zoom', 'atem:audioGain', 'atem:audioMasterGain'].includes(detail) &&
        audit.some((row) => row.action === detail && row.operator === operator && row.role === role && entry.time - row.time < 10000)) return;
    audit.push(entry);
    if (audit.length > 500) audit = audit.slice(-500);
    try {
      fs.mkdirSync(path.dirname(auditFile), { recursive: true });
      fs.appendFileSync(auditFile, (auditNeedsNewline?'\n':'') + JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
      auditNeedsNewline=false;
      if (fs.statSync(auditFile).size > 256 * 1024) fs.writeFileSync(auditFile, audit.map((item) => JSON.stringify(item)).join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch (err) { logLine('warn', 'Could not save the local audit log: ' + err.message); }
  }

  // Bootstrap replies and live events arrive over separate HTTP connections.
  // Order them at the point the state was read, independently of delivery time.
  let snapshotRevision = 0;
  const orderedSnapshot = snap => ({ ...snap, revision: ++snapshotRevision });
  atem.on('state', (snap) => broadcast('atem:state', orderedSnapshot(snap)));
  atem.on('audioLevels', (levels) => broadcast('audio:levels', levels));
  atem.on('log', (e) => logLine(e.level, e.message));
  if (store.recoveryMessage) logLine('warn',store.recoveryMessage);

  function reconnect() {
    atem.disconnect();
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => atem.connect(store.get('connection', 'atemIp')), 300);
  }

  function onSettingChanged(category, key) {
    if (category !== 'connection' || !['atemIp','autoConnect'].includes(key)) return;
    if (store.get('connection','autoConnect')) return reconnect();
    clearTimeout(reconnectTimer);
    // A new address or imported show cannot keep controlling the old switcher.
    // Toggling the launch preference alone leaves a live connection intact.
    if (key==='atemIp') atem.disconnect();
  }

  function metrics() {
    const now = process.hrtime.bigint();
    const cpu = process.cpuUsage();
    const wallUs = Number(now - lastTime) / 1000;
    const usedUs = cpu.user - lastCpu.user + (cpu.system - lastCpu.system);
    lastCpu = cpu;
    lastTime = now;
    return {
      cpu: wallUs > 0 ? Math.round((usedUs / wallUs) * 1000) / 10 : 0,
      memoryMb: Math.round(process.memoryUsage().rss / 1048576)
    };
  }

  // ------------------------------------------------------------ rpc methods
  function guarded(fn) {
    try {
      fn();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  const rpcMethods = {
    findSwitchers: () => {
      if (!finding) finding=discovery.discover(opts.Bonjour).finally(()=>{finding=null;});
      return finding;
    },
    testSwitcher: async ip => {
      const current=atem.snapshot();
      if (current.connected && current.ip===ip && current.me) return {model:current.model,ip};
      if (testing) throw Error('A connection test is already in progress.');
      testing=true;
      try { return await discovery.probe(ip,opts.AtemClass); }
      finally { testing=false; }
    },
    ...showAssets.macroTransfers(atem),
    exportStills: () => showAssets.exportStills(store,stillsDir),
    bootstrap: () => ({ version: require('../package.json').version, recoveryMessage:store.recoveryMessage, settings: store.getAll(), schema: SCHEMA, snapshot: orderedSnapshot(atem.snapshot()), logs, cameras: store.getCameras(), stills: store.getStills() }),
    auditLog: () => audit.slice(-200),

    saveCameras: (list) =>
      guarded(() => {
        broadcast('cameras:changed', store.setCameras(list));
      }),

    importShow: (show) => guarded(() => {
      if (!show || show.format !== 'stagetrellis-show' || show.version !== 1) throw new Error('Unsupported show file');
      if (!show.settings || typeof show.settings !== 'object' || !Array.isArray(show.cameras)) throw new Error('Show file is missing settings or cameras');
      const config = showAssets.importConfiguration(store,stillsDir,show,logLine);
      if (show.stills) broadcast('stills:changed',store.getStills());
      broadcast('cameras:changed', config.cameras);
      onSettingChanged('connection', 'atemIp');
      broadcast('settings:changed', config.settings);
      logLine('info', 'Imported show configuration');
    }),

    // Stills: pictures for the STILL button. Only real JPEG/PNG data is accepted, under a name the server picks.
    uploadStill: (name, base64) =>
      guarded(() => {
        if (typeof base64 !== 'string' || base64.length > 8 * 1024 * 1024) throw new Error('That picture is too large');
        const data = Buffer.from(base64, 'base64');
        const ext = showAssets.picture(data);
        const id = crypto.randomBytes(6).toString('hex');
        const entry = { id, ext, name: String(name || 'Still').replace(/\.[a-z0-9]+$/i, '').slice(0, 40) || 'Still' };
        const list = store.getStills().list;
        if (list.length >= MAX_STILLS) throw new Error('You can keep up to ' + MAX_STILLS + ' stills. Remove one first.');
        fs.mkdirSync(stillsDir, { recursive: true });
        const file = path.join(stillsDir, id + '.' + ext);
        const fd = fs.openSync(file,'wx',0o600);
        let stills;
        try {
          try { fs.writeFileSync(fd,data); fs.fsyncSync(fd); }
          finally { fs.closeSync(fd); }
          stills = store.addStill(entry);
        } catch (error) {
          fs.rmSync(file,{force:true});
          throw error;
        }
        broadcast('stills:changed', stills);
      }),

    removeStill: (id) =>
      guarded(() => {
        const { gone, stills } = store.removeStill(String(id));
        try {
          fs.unlinkSync(path.join(stillsDir, gone.id + '.' + gone.ext));
        } catch (e) {
          /* already gone */
        }
        broadcast('stills:changed', stills);
      }),

    setActiveStill: (id) =>
      guarded(() => {
        broadcast('stills:changed', store.setActiveStill(String(id)));
      }),

    // Sends a still to the ATEM's media pool (slot 1) and puts it on Media Player 1. Needs the ATEM.
    atemUploadStill: async (width, height, rgbaBase64, title = false, session) => {
      try {
        await atem.uploadStill(width, height, Buffer.from(String(rgbaBase64), 'base64'), title === true, session);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    // Network PTZ. Only cameras saved in the camera list can be addressed, so this can never be pointed at an arbitrary host.
    ptz: async (cameraId, action, args) => {
      const cam = store.getCameras().find((c) => c.id === cameraId);
      if (!cam) return { ok: false, error: 'Unknown camera' };
      if (!cam.ptz.type.startsWith('visca')) return { ok: false, error: cam.name + ' is not set up for network control' };
      try {
        const motionId = await visca.run(cam, String(action), args && typeof args === 'object' ? args : {});
        return typeof motionId === 'string' ? { ok: true, motionId } : { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    setSetting: (category, key, value) =>
      guarded(() => {
        store.set(category, key, value);
        onSettingChanged(category, key);
        broadcast('settings:changed', store.getAll());
      }),

    resetCategory: (id) =>
      guarded(() => {
        store.resetCategory(id);
        onSettingChanged(id, 'atemIp');
        broadcast('settings:changed', store.getAll());
        logLine('info', 'Reset settings category: ' + id);
      }),

    resetAll: () =>
      guarded(() => {
        store.resetAll();
        onSettingChanged('connection', 'atemIp');
        broadcast('settings:changed', store.getAll());
        logLine('info', 'All settings reset to defaults');
      }),

    atem: async (name, args, session) => {
      try {
        await atem.command(String(name), args && typeof args === 'object' ? args : {}, session);
        return { ok: true };
      } catch (err) {
        logLine('error', 'Command "' + name + '" failed: ' + err.message);
        return { ok: false, error: err.message };
      }
    },

    connect: () => {
      reconnect();
      return { ok: true };
    },

    // Saves everything, then stops the program shortly after replying (so the browser gets its answer).
    quit: () => {
      if (!store.flush()) return { ok: false, error: 'Your settings could not be saved, so the program was not closed.' };
      logLine('info', 'Quit requested');
      scheduleExit();
      return { ok: true };
    },

    // Wipes every saved file, tells every open window to wipe its own browser data, then stops the program.
    factoryReset: (confirmation) => {
      if (confirmation !== 'RESET') return { ok: false, error: 'Type RESET to confirm' };
      const failed = store.wipe();
      if (!opts.dataFile && !process.env.STAGETRELLIS_DATA && !process.env.COMMAND_HUB_DATA) {
        const old = new SettingsStore(legacyDataFile());
        failed.push(...old.wipe());
      }
      logLine('warn', 'Factory reset: all saved data deleted');
      broadcast('factory-reset', {});
      scheduleExit();
      return failed.length ? { ok: false, error: 'Some files could not be deleted: ' + failed.join(', ') } : { ok: true };
    },

    metrics
  };

  // ------------------------------------------------------------ http plumbing
  function hostOk(req) {
    if (lan) return true;
    const name = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    return name === 'localhost' || name === '127.0.0.1' || name === '[::1]';
  }

  const LOCAL_NAMES = ['localhost', '127.0.0.1', '[::1]'];
  const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

  function sameKey(given, expected = accessKey) {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(String(expected));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** In LAN mode: this computer's own browser (really on localhost) needs no key; everyone else does. */
  function authorised(req, res, url) {
    if (!lan) return {role:'controller',operator:'Local desk'};
    const name = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (LOCAL_NAMES.includes(name) && isLoopback(req.socket.remoteAddress)) return {role:'controller',operator:'Local desk'};
    if (accounts.length) {
      const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(String(req.headers.authorization || ''));
      const credentials = match ? Buffer.from(match[1], 'base64').toString('utf8') : '';
      const split = credentials.indexOf(':');
      const user = split < 0 ? '' : credentials.slice(0, split);
      const password = split < 0 ? '' : credentials.slice(split + 1);
      const account=users.get(user);
      if (account && sameKey(password,account.password)) return {role:account.role,operator:user};
      // Browsers first ask without credentials. One line per 10 seconds, so guessing cannot flood the log.
      if (match && Date.now() - lastRefusal > 10000) {
        lastRefusal = Date.now();
        logLine('warn', 'Refused a LAN sign-in from ' + req.socket.remoteAddress);
      }
      res.writeHead(401, { ...SECURITY_HEADERS, 'WWW-Authenticate': 'Basic realm="StageTrellis LAN", charset="UTF-8"', 'Cache-Control': 'no-store' });
      res.end('Enter your StageTrellis LAN account and password.');
      return false;
    }
    // An explicit link selects the role even on a previously used tablet.
    // Never fall back to an old controller cookie for a malformed guest link.
    const keys = url.searchParams.getAll('key');
    if (!keys.length) {
      const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map((part) => part.trim().split('=')));
      const cookieRole = cookies.hubrole;
      const expected = cookieRole === 'guest' ? guestKey : accessKey;
      if (['guest', 'controller'].includes(cookieRole) && sameKey(cookies.hubkey, expected)) return {role:cookieRole,operator:'Shared link'};
    }
    const given = keys.length === 1 ? keys[0] : '';
    const role = given && sameKey(given, accessKey) ? 'controller' : given && sameKey(given, guestKey) ? 'guest' : '';
    if (role && req.method === 'GET') {
      url.searchParams.delete('key');
      // A redirect beginning with two slashes can navigate away from this host.
      const localPath = /^\/(?![\\/])/.test(url.pathname) ? url.pathname : '/';
      res.writeHead(302, {
        ...SECURITY_HEADERS,
        'Set-Cookie': ['hubkey=' + given + '; HttpOnly; SameSite=Strict; Path=/' + (tlsOptions ? '; Secure' : ''), 'hubrole=' + role + '; HttpOnly; SameSite=Strict; Path=/' + (tlsOptions ? '; Secure' : '')],
        Location: localPath + url.search,
        'Cache-Control': 'no-store'
      });
      res.end();
      return false;
    }
    send(res, 401, 'StageTrellis needs its access link. Open the link printed in the StageTrellis window on the computer running it.');
    return false;
  }

  function originOk(req) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return false; // another site, or another port on this machine
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return origin === protocol + '://' + req.headers.host;
    } catch (e) {
      return false;
    }
  }

  // Sent with every response. Stops the page being framed by another site, stops other sites reading
  // its files, and limits what the page may load or ask the browser for.
  const SECURITY_HEADERS = {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), window-management=(self)'
  };

  function send(res, status, body, type) {
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': type || 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(body);
  }

  function readBody(req, maxBody = 65536) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > maxBody) {
          reject(new Error('Request too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function serveGuide(req, res, name) {
    if (!/^(?:index\.html|guide\.(?:css|js)|mark\.svg|desk\.png|(?:switching|rundown)\.(?:mp4|png|txt))$/.test(name)) {
      return send(res, 404, 'Not found');
    }
    fs.readFile(path.join(__dirname, '..', 'guide', name), (err, data) => {
      if (err) return send(res, 404, 'Not found');
      const ext = path.extname(name);
      const headers = { ...SECURITY_HEADERS, 'Content-Type': MIME[ext], 'Cache-Control': 'no-cache' };
      let status = 200;
      if (ext === '.mp4') {
        headers['Accept-Ranges'] = 'bytes';
        const size = data.length;
        const range = req.method === 'GET' && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        if (range && (range[1] || range[2])) {
          const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
          const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
          if (start > end) {
            res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size });
            return res.end();
          }
          status = 206;
          headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
          data = data.subarray(start, end + 1);
        }
      }
      res.writeHead(status, { ...headers, 'Content-Length': data.length });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }

  function serveStatic(req, res, role) {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (pathname.includes('\0')) throw Error('Invalid path'); // fs.readFile throws on a null byte instead of reporting it
    } catch (e) {
      return send(res, 400, 'Bad request');
    }
    const still = /^\/stills\/([0-9a-f]{12})\.(jpg|png)$/.exec(pathname);
    if (still) {
      if (role!=='controller') return send(res,403,'The still library requires controller access.');
      if (!store.getStills().list.some((s) => s.id === still[1] && s.ext === still[2])) return send(res, 404, 'Not found');
      return fs.readFile(path.join(stillsDir, still[1] + '.' + still[2]), (err, data) => {
        if (err) return send(res, 404, 'Not found');
        send(res, 200, req.method === 'HEAD' ? '' : data, still[2] === 'png' ? 'image/png' : 'image/jpeg');
      });
    }
    if (pathname.startsWith('/guide/')) return serveGuide(req, res, pathname.slice(7) || 'index.html');
    if (pathname === '/') pathname = '/index.html';
    const full = path.normalize(path.join(publicDir, pathname));
    if (full !== publicDir && !full.startsWith(publicDir + path.sep)) return send(res, 404, 'Not found');
    fs.readFile(full, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, req.method === 'HEAD' ? '' : data, MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
    });
  }

  function monitorSnapshot(s,role) {
    const {connected,revision,model,me,inputs,reconnecting}=s;
    const view={connected,revision,model,me,inputs,reconnecting,ip:'',error:connected?'':'Switcher unavailable'};
    if (role==='guest') {
      const {dsk,usk,audio,audioMasterGain,streaming,recording}=s;
      Object.assign(view,{dsk,usk,audio,audioMasterGain,streaming,recording});
    }
    return view;
  }

  function cameraList(list, role) {
    return (list || []).map(({ id, name, atemInput, ptz }) => ({
      id, name, atemInput, ptz: { type: role === 'camera' && ptz.ip && ptz.type.startsWith('visca') ? ptz.type : 'none' }
    }));
  }

  async function handleRpc(req, res, {role,operator}) {
    if (!String(req.headers['content-type'] || '').includes('application/json')) return send(res, 415, 'Expected JSON');
    let payload;
    try {
      const importing = role==='controller' && req.headers['x-stagetrellis-show']==='1';
      // An Ultra HD still is 44 MB of base64 pixels.
      payload = JSON.parse(await readBody(req, (importing ? MAX_STILLS*8+2 : role==='controller' ? 48 : 16) * 1024 * 1024));
      if (importing && payload?.method!=='importShow') throw Error('Invalid import method');
    } catch (e) {
      return send(res, 400, JSON.stringify({ ok: false, error: 'Bad request' }), 'application/json');
    }
    const method = payload && payload.method;
    const args = payload && Array.isArray(payload.args) ? payload.args : [];
    if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(rpcMethods, method)) {
      return send(res, 400, JSON.stringify({ ok: false, error: 'Unknown method' }), 'application/json');
    }
    if (role === 'guest' && !['bootstrap', 'metrics'].includes(method)) return send(res, 403, JSON.stringify({ ok: false, error: 'Guest access is read-only' }), 'application/json');
    if (role === 'camera' && !['bootstrap', 'metrics'].includes(method) &&
        !(method === 'ptz' && ['move', 'zoom', 'hold', 'stop', 'home', 'recall'].includes(args[1]))) {
      return send(res, 403, JSON.stringify({ ok: false, error: 'Camera operators can only move cameras' }), 'application/json');
    }
    try {
      let result = await rpcMethods[method](...args);
      if (result && result.ok !== false) auditAction(role, operator, method, args);
      if (method==='bootstrap') result.operator=operator;
      if (role !== 'controller' && method === 'bootstrap') {
        const settings=allDefaults();
        settings.connection.atemIp='';
        settings.appearance=result.settings.appearance;
        if (role==='camera') settings.ptz=result.settings.ptz;
        result = {
          version:result.version,operator,settings,schema:[],
          accessRole: role,
          cameras: cameraList(result.cameras, role),
          logs: [],
          snapshot: monitorSnapshot(result.snapshot,role)
        };
      } else if (method === 'bootstrap' && result && typeof result === 'object') {
        result.accessRole = role;
        result.showImportId = store.showImportId;
      }
      send(res, 200, JSON.stringify({ ok: true, result }), 'application/json');
    } catch (err) {
      send(res, 500, JSON.stringify({ ok: false, error: err.message }), 'application/json');
    }
  }

  const requestHandler = (req, res) => {
    if (!hostOk(req)) return send(res, 403, 'Forbidden');
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch (e) {
      return send(res, 400, 'Bad request');
    }
    const identity = authorised(req, res, url);
    if (!identity) return;
    const pathname = url.pathname;

    if (pathname === '/events' && req.method === 'GET') {
      if (!originOk(req)) return send(res, 403, 'Forbidden');
      const guestsFull = identity.role === 'guest' && [...clients].filter((c) => c.role === 'guest').length >= MAX_GUEST_CLIENTS;
      if (guestsFull || clients.size >= MAX_EVENT_CLIENTS) return send(res, 503, 'Too many open windows');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      res.write('retry: 2000\n\n: connected\n\n');
      const client = { res, role:identity.role };
      clients.add(client);
      req.on('close', () => clients.delete(client));
      return;
    }

    if (pathname === '/rpc') {
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed');
      if (!originOk(req)) return send(res, 403, 'Forbidden');
      handleRpc(req, res, identity);
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res,identity.role);
    send(res, 405, 'Method not allowed');
  };
  const server = tlsOptions ? https.createServer(tlsOptions, requestHandler) : http.createServer(requestHandler);

  // ------------------------------------------------------------ lifecycle
  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.port === undefined ? 3000 : opts.port, host, () => {
        server.removeListener('error', reject);
        heartbeat = setInterval(() => {
          for (const client of clients) client.res.write(': ping\n\n');
        }, 15000);
        heartbeat.unref();
        logLine('info', 'StageTrellis started');
        if (opts.autoConnect !== false && store.get('connection', 'autoConnect')) atem.connect(store.get('connection', 'atemIp'));
        resolve({ port: server.address().port, host, protocol, accounts });
      });
    });
  }

  // The command-line launcher passes onQuit; tests leave it out so nothing exits.
  function scheduleExit() {
    setTimeout(() => {
      const leave = () => {
        if (typeof opts.onQuit === 'function') opts.onQuit();
      };
      setTimeout(leave, 2000).unref(); // never hang on a slow shutdown: the window must close
      close().then(leave, leave);
    }, 400).unref();
  }

  function close() {
    clearInterval(heartbeat);
    clearTimeout(reconnectTimer);
    for (const client of clients) client.res.end();
    clients.clear();
    atem.disconnect();
    const stopped = visca.close();
    store.flush();
    const closed = new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(() => resolve());
    });
    return Promise.all([closed, stopped]).then(() => undefined);
  }

  return { server, start, close, store, atem, broadcast, accessKey, guestKey };
}

// ---------------------------------------------------------------- command line
function openBrowser(url) {
  try {
    let child;
    if (process.platform === 'win32') child = spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
    else if (process.platform === 'darwin') child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    else child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch (e) {
    /* the address is printed anyway */
  }
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

function main() {
  const lan = process.argv.includes('--lan');
  const port = Number(process.env.PORT) || 3000;
  const app = createApp({ lan, port, onQuit: () => process.exit(0), accessKey: process.env.HUB_KEY && /^[0-9a-f]{16,64}$/.test(process.env.HUB_KEY) ? process.env.HUB_KEY : undefined });
  app
    .start()
    .then((info) => {
      const { protocol, accounts } = info;
      const url = protocol + '://localhost:' + info.port;
      console.log('');
      console.log('  StageTrellis is running.');
      console.log('  Open ' + url + ' in Chrome or Edge (it should open by itself).');
      if (lan) {
        for (const ip of lanAddresses()) {
          const address = protocol + '://' + ip + ':' + info.port;
          if (accounts.length) console.log('  ' + address + ' (sign in with your operator account)');
          else {
            console.log('  Controller link: ' + address + '/?key=' + app.accessKey);
            console.log('  Read-only guest link: ' + address + '/?key=' + app.guestKey);
          }
        }
      }
      console.log('');
      console.log('  Leave this window open while you use it. To stop, press Quit in StageTrellis (this window closes by itself).');
      console.log('');
      if (!process.env.NO_OPEN) openBrowser(url);
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error('Port ' + port + ' is already in use. StageTrellis may already be running in another window.');
        console.error('Close that window, or choose another port. For example (Windows): set PORT=3100 && npm start');
      } else {
        console.error('Could not start: ' + err.message);
      }
      process.exit(1);
    });
  process.on('SIGINT', () => app.close().then(() => process.exit(0)));
}

if (require.main === module) main();

module.exports = { createApp };
