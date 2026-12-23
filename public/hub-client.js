'use strict';
/**
 * Browser-side connection to the StageTrellis server.
 * Exposes window.hub with the calls the panels use. Events arrive over one Server-Sent Events stream
 * (the browser reconnects it automatically); commands go out as small POST requests.
 */
(function () {
  const EVENTS = ['atem:state', 'audio:levels', 'settings:changed', 'log:entry', 'cameras:changed', 'stills:changed', 'factory-reset'];
  const handlers = {};
  const statusCallbacks = new Set();
  const statsCallbacks = new Set();
  const pageId = Math.random().toString(36).slice(2, 10);
  let channel = null;

  for (const name of EVENTS) handlers[name] = new Set();

  // Browsers allow six connections per server, and each event stream holds one open for good.
  // Pop-outs live only as long as the window that opened them, so they listen on its stream.
  // shortcut: tabs opened by hand still hold one each, move the stream to a SharedWorker if people need six or more.
  const closing = new AbortController();
  const shared = openerStream();
  const stream = shared || new EventSource('/events');
  if (shared) window.addEventListener('pagehide', () => closing.abort());
  function openerStream() {
    try {
      const open = window.opener?.hub?.stream;
      return open && open.readyState !== EventSource.CLOSED ? open : null;
    } catch (e) {
      return null; // opened from another website
    }
  }
  const denied = status => status === 401 || status === 403;
  const accessMessage = 'Access refused. Sign in again or open the current StageTrellis access link from the host.';
  // EventSource hides HTTP status. Probe once per closed stream, including its pop-outs.
  let stopped;
  function streamFailure() {
    if (shared) return window.opener.hub.streamFailure();
    if (!stopped) stopped = fetch('/', { method:'HEAD', cache:'no-store', signal:AbortSignal.timeout(5000) })
      .then(res => denied(res.status) ? accessMessage : '', () => '');
    return stopped;
  }
  let latestSnapshot = null;
  let streamGeneration = 0;
  async function bootstrap() {
    const generation = streamGeneration;
    const data = await rpc('bootstrap');
    if (generation === streamGeneration) {
      if (latestSnapshot && latestSnapshot.revision > data.snapshot.revision) data.snapshot = latestSnapshot;
      else latestSnapshot = data.snapshot;
    }
    return data;
  }
  for (const name of EVENTS) {
    stream.addEventListener(name, (e) => {
      let payload;
      try {
        payload = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      if (name === 'atem:state') {
        if (latestSnapshot && latestSnapshot.revision >= payload.revision) return;
        latestSnapshot = payload;
      }
      handlers[name].forEach((cb) => cb(payload));
    }, { signal: closing.signal });
  }
  stream.addEventListener('open', () => statusCallbacks.forEach((cb) => cb(true)), { signal: closing.signal });
  stream.addEventListener('error', () => {
    // A restarted service begins its revision counter at zero.
    streamGeneration++;
    latestSnapshot = null;
    statusCallbacks.forEach((cb) => cb(false, stream.readyState === EventSource.CLOSED));
  }, { signal: closing.signal });

  async function rpc(method, ...args) {
    let res;
    try {
      res = await fetch('/rpc', {
        method: 'POST',
        ...(method==='metrics' ? {signal:AbortSignal.timeout(5000)} : {}),
        headers: { 'Content-Type': 'application/json', ...(method==='importShow'?{'X-StageTrellis-Show':'1'}:{}) },
        body: JSON.stringify({ method, args })
      });
    } catch (e) {
      throw new Error('Lost connection to the StageTrellis program');
    }
    if (denied(res.status) && method === 'bootstrap') throw Object.assign(new Error(accessMessage), { accessDenied:true });
    let body;
    try {
      body = await res.json();
    } catch (e) {
      throw new Error('Unexpected reply from the StageTrellis program');
    }
    if (!body.ok) throw new Error(body.error || 'Request failed');
    return body.result;
  }

  // Calls whose result the UI inspects return { ok, error } instead of throwing.
  async function safe(method, ...args) {
    try {
      return await rpc(method, ...args);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function subscribe(name, cb) {
    handlers[name].add(cb);
    return () => handlers[name].delete(cb);
  }

  // Pop-out windows share capture statistics through a BroadcastChannel.
  try {
    channel = new BroadcastChannel('stagetrellis-stats');
    channel.onmessage = (e) => statsCallbacks.forEach((cb) => cb(e.data));
  } catch (e) {
    channel = null;
  }

  window.hub = {
    bootstrap,
    setSetting: (category, key, value) => safe('setSetting', category, key, value),
    resetCategory: (id) => safe('resetCategory', id),
    resetAll: () => safe('resetAll'),
    quit: () => safe('quit'),
    factoryReset: (word) => safe('factoryReset', word),
    onFactoryReset: (cb) => subscribe('factory-reset', cb),
    // Stops listening to the server (used on the goodbye screen so no "lost connection" message appears).
    disconnect: () => {
      closing.abort();
      if (!shared) stream.close();
    },
    atem: (name, args, session) => safe('atem', name, args, session),
    connect: () => safe('connect'),
    findSwitchers: () => rpc('findSwitchers'),
    testSwitcher: ip => rpc('testSwitcher',ip),
    metrics: () => rpc('metrics'),
    auditLog: () => safe('auditLog'),
    saveCameras: (list) => safe('saveCameras', list),
    importShow: (show) => rpc('importShow', show),
    exportStills: () => rpc('exportStills'),
    exportMacro: (index,session) => rpc('exportMacro',index,session),
    restoreMacro: (item,target) => safe('restoreMacro',item,target),
    ptz: (cameraId, action, args) => safe('ptz', cameraId, action, args),

    stream,
    streamFailure,
    pageId,
    reportStats(rawStats) {
      const stats = { ...rawStats, src: pageId };
      statsCallbacks.forEach((cb) => cb(stats));
      if (channel) channel.postMessage(stats);
    },
    onStats: (cb) => (statsCallbacks.add(cb), () => statsCallbacks.delete(cb)),
    onAtemState: (cb) => subscribe('atem:state', cb),
    onAudioLevels: (cb) => subscribe('audio:levels', cb),
    onSettings: (cb) => subscribe('settings:changed', cb),
    onLog: (cb) => subscribe('log:entry', cb),
    uploadStill: (name, base64) => safe('uploadStill', name, base64),
    removeStill: (id) => safe('removeStill', id),
    setActiveStill: (id) => safe('setActiveStill', id),
    atemUploadStill: (w, h, rgba, title, session) => safe('atemUploadStill', w, h, rgba, title, session),
    onStills: (cb) => subscribe('stills:changed', cb),
    onCameras: (cb) => subscribe('cameras:changed', cb),
    onServerStatus(cb) {
      statusCallbacks.add(cb);
      // A permanent refusal may have arrived before bootstrap finished.
      if (stream.readyState === EventSource.CLOSED) cb(false, true);
      return () => statusCallbacks.delete(cb);
    }
  };
})();
