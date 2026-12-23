'use strict';
/**
 * App shell. Runs in every browser window:
 *   /                   -> the full hub (all panels the Layout settings allow)
 *   /?panel=<name>      -> a single panel popped out to another monitor
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;
  const hub = window.hub;

  const params = new URLSearchParams(location.search);
  const windowKey = params.get('panel') || 'main';
  const isMain = windowKey === 'main';

  const VISIBILITY_KEY = { multiview: 'showMultiview', cameras: 'showCameras', ptz: 'showPtz', switcher: 'showSwitcher', keys: 'showKeys', audio: 'showAudio', log: 'showLog' };

  const slots = {}; // panel name -> { el, panel }
  let workspace;
  let chipDot = null;
  let chipText = null;
  let readoutEl = null;
  let readoutTimer = null;
  let layoutSelect = null;
  let banner = null;
  let welcomeEl = null;
  const readout = { cpu: null, memoryMb: null, stats: new Map(), shown: '' };
  const STATS_FRESH_MS = 7000;

  // ---------------------------------------------------------------- shared helpers
  Hub.log = function (level, message) {
    const entry = { time: Date.now(), level, message };
    Hub.logs.push(entry);
    if (Hub.logs.length > 200) Hub.logs.shift();
    for (const s of Object.values(slots)) if (s.panel && s.panel.add) s.panel.add(entry);
  };

  // The multiview source decides what "the switcher" is: the real ATEM, or the built-in virtual one.
  // Only the controller runs the local virtual switcher. Remote monitoring
  // and camera tally must reflect the connected hardware, never a local copy.
  Hub.isVirtual = () => Hub.accessRole==='controller' && Hub.settings?.multiview.mode==='cameras';
  Hub.currentSnap = () => (Hub.isVirtual() && Hub.virtual ? Hub.virtual.snapshot() : Hub.snapshot);
  // Stills: pictures uploaded in Settings > Stills, shown by the STILL button.
  Hub.STILL_VIRTUAL = 100; // the virtual switcher's STILL input
  Hub.STILL_ATEM = 3010; // an ATEM's Media Player 1
  let stills = { list: [], activeId: '' };
  const stillCallbacks = new Set();
  Hub.stills = () => stills;
  Hub.activeStill = () => {
    const s = stills.list.find((x) => x.id === stills.activeId);
    return s ? { id: s.id, name: s.name, url: '/stills/' + s.id + '.' + s.ext } : null;
  };
  Hub.stillLabel = () => (Hub.activeStill() ? Hub.activeStill().name : 'No still');
  Hub.onStills = (cb) => (stillCallbacks.add(cb), () => stillCallbacks.delete(cb));
  Hub.setStills = (value) => {
    stills = value || { list: [], activeId: '' };
    stillCallbacks.forEach((cb) => cb(stills));
    if (Hub.settings) forEachPanel((p) => p.update(Hub.currentSnap()));
    Hub.refreshSettingsUI();
  };

  let pendingPrefs = false; // transition choices made while no ATEM was connected
  let lastSwitchUndo = null;
  let undoCallbacks = new Set();
  let routing = new AbortController();
  let switcher = new AbortController();
  Hub.switchSignal = () => AbortSignal.any([Hub.panelSignal(), switcher.signal]);
  function clearSourceUndo() {
    if (!lastSwitchUndo) return;
    lastSwitchUndo = null;
    undoCallbacks.forEach(cb => cb(false));
  }
  function interruptSwitching() {
    switcher.abort(Error('Switcher connection changed. Pending steps cancelled. Check the live output.'));
    switcher = new AbortController();
    clearSourceUndo();
    window.dispatchEvent(new Event('stagetrellis:switcher-reset'));
  }
  window.addEventListener('stagetrellis:locked', () => { pendingPrefs = false; });
  Hub.canUndoSwitch = () => !!lastSwitchUndo;
  Hub.onUndoSwitch = (cb) => (undoCallbacks.add(cb), () => undoCallbacks.delete(cb));

  Hub.send = (name, args, options = {}) => {
    if (Hub.accessRole !== 'controller') return Promise.resolve({ ok: false, error: 'Switching requires controller access' });
    if (Hub.locked) return Promise.resolve({ ok: false, error: 'Panel is locked' });
    if (Hub.serverOffline && !Hub.isVirtual()) return Promise.resolve({ok:false,error:'Waiting for current switcher state'});
    const originalName = name;
    // Only the latest routing command can install an Undo or restore Preview.
    // An audio fader change, for example, must not cancel an unrelated restore.
    if (!options.undo && ['preview','program','take','cut','auto','ftb','macro'].includes(name)) {
      routing.abort(Error('A newer switcher command cancelled Undo.'));
      routing = new AbortController();
      clearSourceUndo();
    }
    const signal = AbortSignal.any([Hub.switchSignal(), routing.signal]);
    const snapBefore = Hub.currentSnap();
    const before = snapBefore && snapBefore.me ? { program: snapBefore.me.program, preview: snapBefore.me.preview } : null;
    // Picking a Program source uses the chosen transition (Mix, Dip, Wipe, DVE...) unless the user turned that off.
    if (name === 'program' && args && args.id !== undefined && Hub.settings.switcher.transitionOnProgram !== false) name = 'take';
    let result;
    if (Hub.isVirtual()) {
      Hub.virtual.command(name, args);
      result = Promise.resolve({ ok: true });
    } else if (!(Hub.snapshot && Hub.snapshot.connected) && (name === 'style' || name === 'rate')) {
      pendingPrefs = true;
      Hub.virtual.command(name, args);
      result = Promise.resolve({ ok: true });
    } else {
      if (!Hub.snapshot?.connected) return Promise.resolve({ok:false,error:'Not connected to the ATEM'});
      result = hub.atem(name, args, Hub.snapshot.sessionId);
    }
    if (!options.cue && !options.undo && before && ['preview', 'program', 'take'].includes(originalName)) {
      return result.then((reply) => {
        if (!signal.aborted && (!reply || reply.ok !== false)) {
          lastSwitchUndo = { action: originalName, before, duration: snapBefore.me.ms || Math.round(((snapBefore.me.rate || 30) / (Number(Hub.settings.switcher.displayFps) || 30)) * 1000) };
          undoCallbacks.forEach((cb) => cb(true));
        }
        return reply;
      });
    }
    return result;
  };

  Hub.undoLastSwitch = async () => {
    if (Hub.locked) return { ok: false, error: 'Panel is locked' };
    const undo = lastSwitchUndo;
    if (!undo) return { ok: false, error: 'There is no source change to undo' };
    clearSourceUndo();
    const signal = AbortSignal.any([Hub.switchSignal(), routing.signal]);
    const send = (name, id) => Hub.send(name, { id }, { undo: true });
    try {
      if (undo.action === 'preview') return await send('preview', undo.before.preview);
      const start = Hub.currentSnap()?.me;
      const expectedPreview = start?.program === undo.before.program ? start.preview : start?.program;
      const take = await send('take', undo.before.program);
      signal.throwIfAborted();
      if (take && take.ok === false) return take;
      await Hub.panelDelay(signal, Math.min(20000, Math.max(0, undo.duration)) + 100);
      // The length is worked out from the display frame rate, so the switcher can still be busy.
      const end = Date.now() + 23000;
      while (Hub.currentSnap()?.me?.inTransition && Date.now() < end) await Hub.panelDelay(signal, 40);
      signal.throwIfAborted();
      // A physical control or another operator can also change the buses.
      const now = Hub.currentSnap()?.me;
      if (!now || now.inTransition || now.program !== undo.before.program ||
          (now.preview !== expectedPreview && now.preview !== undo.before.preview))
        return {ok:false,error:'Program or Preview changed. Check the switcher before restoring Preview.'};
      return await send('preview', undo.before.preview);
    } catch (error) {
      return {ok:false,error:error.message};
    }
  };

  Hub.atemWaitingMessage = (snap) => {
    const c = Hub.settings.connection;
    const ip = String(c.atemIp || '').trim();
    if (!ip) return 'No ATEM IP address is set yet. Enter it in Connection settings and StageTrellis will connect. The factory address is 192.168.10.240.';
    if (!c.autoConnect && !(snap && snap.error)) return 'Automatic connection is off. Open Connection settings and press Connect now.';
    if (snap && snap.error) return 'No ATEM found at ' + ip + ' yet. StageTrellis keeps looking every few seconds and connects by itself as soon as one answers. Check that the ATEM is powered on, on the same network as this computer, and that this IP address is right. You can still choose a transition style and length below.';
    return 'Looking for the ATEM at ' + ip + '...';
  };

  function virtualInputs() {
    const n = Math.max(1, Math.min(8, Number(Hub.settings.multiview.boxCount) || 4));
    const cams = Hub.cams.list();
    const list = Array.from({ length: n }, (_, k) => {
      const cam = cams.find((c) => c.atemInput === k + 1);
      return { id: k + 1, shortName: cam ? cam.name.slice(0, 8) : 'IN ' + (k + 1), longName: cam ? cam.name : 'No camera' };
    });
    list.push({ id: Hub.STILL_VIRTUAL, shortName: 'STILL', longName: Hub.stillLabel() });
    return list;
  }

  function refreshVirtual() {
    if (Hub.virtual && Hub.accessRole==='controller') Hub.virtual.setInputs(virtualInputs());
  }

  function onVirtualChange() {
    const snap = Hub.currentSnap();
    updateChip(snap);
    Hub.proUpdate(snap);
    forEachPanel((p) => p.update(snap));
    paintWelcome();
  }

  const ctx = {
    isPopout: !isMain,
    send: (name, args) => Hub.send(name, args),
    settings: () => Hub.settings,
    log: (level, message) => Hub.log(level, message),
    openPopOut: (panel) => openPopOutDialog(panel),
    tileClick: (id) => Hub.send(Hub.settings.switcher.tileClickAction === 'program' ? 'program' : 'preview', { id })
  };

  function forEachPanel(fn) {
    for (const s of Object.values(slots)) if (s.panel) fn(s.panel);
  }

  // ---------------------------------------------------------------- pop-out dialog
  async function openPopOutDialog(panel) {
    const signal = Hub.panelSignal();
    const previous = document.activeElement;
    // Asking for the monitor list is what makes the browser offer the "window management" permission.
    const displays = await Hub.windows.displays();
    if (signal.aborted || document.querySelector('.overlay')) return;
    const select = h('select', { id: 'po-display' });
    if (!displays.length) select.append(h('option', { value: '' }, 'Open a window (then drag it to the screen you want)'));
    displays.forEach((d, i) => select.append(h('option', { value: String(i) }, d.label)));
    const other = displays.findIndex((d) => !d.primary);
    if (other >= 0) select.value = String(other);

    const overlay = h('div', { class: 'overlay popout-overlay' });
    const close = () => { overlay.remove(); previous?.focus(); };
    overlay.addEventListener('cancel', close);
    overlay.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    const note = displays.length
      ? 'Use the Full screen button in the new window to fill that monitor.'
      : 'To place windows on a chosen monitor, allow "window management" when your browser asks (Chrome and Edge). Until then, drag the window yourself and use its Full screen button.';
    overlay.append(
      h(
        'div',
        { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Pop out ' + Hub.panelTitles[panel], style: 'width:min(480px,100%)' },
        h('div', { class: 'modal-head' }, h('h2', null, 'Pop out ' + Hub.panelTitles[panel])),
        h('div', { class: 'pane' }, h('div', { class: 'field' }, h('label', { for: 'po-display' }, 'Show on'), select), h('div', { class: 'hint' }, note)),
        h(
          'div',
          { class: 'modal-foot' },
          h('span', { class: 'hint' }, 'Allow pop-ups for this page if asked.'),
          h(
            'div',
            { class: 'dialog-actions' },
            h('button', { class: 'btn small', type: 'button', onclick: close }, 'Cancel'),
            h(
              'button',
              {
                class: 'btn small accent',
                type: 'button',
                onclick: () => {
                  const bounds = displays[Number(select.value)];
                  const r = Hub.windows.popOut(panel, select.value === '' ? undefined : bounds);
                  if (!r.ok) Hub.log('error', r.error);
                  close();
                }
              },
              'Pop out'
            )
          )
        )
      )
    );
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close();
    });
    document.body.append(overlay);
    select.focus();
  }

  // ---------------------------------------------------------------- panel slots (main window)
  function placeholderFor(name) {
    return h(
      'section',
      { class: 'panel placeholder' },
      h('div', { class: 'panel-head' }, h('h2', null, Hub.panelTitles[name])),
      h('p', null, 'Shown in its own window on another monitor.'),
      h('button', { class: 'btn small', type: 'button', onclick: () => Hub.windows.close(name) }, 'Bring it back here')
    );
  }

  function syncPanels() {
    if (Hub.accessRole==='guest') return;
    const popped = Hub.windows.list();
    for (const name of Object.keys(slots)) {
      const slot = slots[name];
      const needsAtem = name === 'keys' || name === 'audio';
      const visible = Hub.accessRole === 'camera' ? name === 'ptz' :
        Hub.settings.layout[VISIBILITY_KEY[name]] !== false && !(needsAtem && Hub.isVirtual());
      const isPopped = popped.includes(name);
      slot.el.hidden = !visible;

      if (visible && !isPopped) {
        if (!slot.panel) {
          slot.panel = Hub.panelFactories[name](ctx);
          slot.el.replaceChildren(slot.panel.el);
          slot.panel.update(Hub.currentSnap());
        }
      } else {
        if (slot.panel) {
          slot.panel.destroy();
          slot.panel = null;
        }
        slot.el.replaceChildren(visible && isPopped ? placeholderFor(name) : '');
      }
    }
    workspace?.paint();
  }

  // ---------------------------------------------------------------- header + footer (main window)
  function updateChip(snap) {
    Hub.refreshTallies(snap);
    if (!chipDot) return;
    Hub.proUpdate(snap);
    if (Hub.isVirtual()) {
      chipDot.className = 'dot ok';
      chipText.textContent = 'Virtual switcher - no ATEM needed';
      return;
    }
    chipDot.className = 'dot ' + (snap.connected ? 'ok' : 'wait');
    chipText.textContent = snap.connected ? (snap.model || 'ATEM') + ' - Connected' : snap.error || !Hub.settings.connection.atemIp ? 'No ATEM found - waiting...' : 'Looking for ATEM...';
  }

  function refreshLayoutSelect() {
    if (!layoutSelect) return;
    layoutSelect.replaceChildren(h('option', { value: '' }, 'Saved layouts...'));
    for (const name of Object.keys(Hub.windows.layouts()).sort()) layoutSelect.append(h('option', { value: name }, name));
    layoutSelect.value = '';
  }

  Hub.captureStats = () => {
    if (Hub.isVirtual()) return null;
    const fresh = [...readout.stats.values()].filter(s => Date.now() - s.t < STATS_FRESH_MS && s.active);
    return fresh.find(s => s.src === hub.pageId) || fresh.sort((x,y)=>String(x.src).localeCompare(String(y.src)))[0] || null;
  };
  function paintReadout() {
    if (!readoutEl) return;
    const show = Hub.settings.performance.showReadout;
    readoutEl.hidden = !show;
    if (!show) return;
    // Several windows can report. Prefer this window's own numbers, otherwise a stable pick, so the
    // readout never flips between two reporters.
    const st = Hub.captureStats();
    const parts = [
      ['Hub CPU', readout.cpu === null ? '-' : readout.cpu + '%'],
      ['Hub memory', readout.memoryMb === null ? '-' : readout.memoryMb + ' MB'],
      ['Capture', Hub.isVirtual() ? 'cameras mode' : st && st.info ? st.info : 'off'],
      ['Dropped frames', !Hub.isVirtual() && st ? st.dropped + ' of ' + st.total : '-']
    ];
    const text = JSON.stringify(parts);
    if (text === readout.shown) return; // nothing changed, so don't touch the page (no flicker)
    readout.shown = text;
    readoutEl.replaceChildren(...parts.map(([label, value]) => h('span', null, label + ' ', h('strong', null, value))));
  }

  let measurement;
  Hub.sampleServer = () => {
    if (measurement) return measurement;
    const started = performance.now();
    measurement = hub.metrics().then(({cpu,memoryMb}) => ({
      cpu,memoryMb,roundTripMs:Math.round(performance.now()-started),measuredAt:new Date().toISOString()
    })).catch(()=>null).then(sample=>{
      readout.cpu=sample?.cpu ?? null;
      readout.memoryMb=sample?.memoryMb ?? null;
      paintReadout();
      return sample;
    }).finally(()=>{ measurement=null; });
    return measurement;
  };
  function restartReadoutTimer() {
    clearInterval(readoutTimer);
    readoutTimer = setInterval(async () => {
      if (!Hub.refreshHealth && (!isMain || (document.hidden && Hub.settings.performance.pauseWhenHidden))) return;
      const sample=await Hub.sampleServer();
      Hub.refreshHealth?.(sample);
    }, Number(Hub.settings.performance.readoutInterval) || 2000);
  }

  // A short checklist that disappears once the ATEM is connected and a capture device is chosen.
  function paintWelcome() {
    if (!welcomeEl) return;
    const virtual = Hub.isVirtual();
    const connected = !!(Hub.snapshot && Hub.snapshot.connected);
    const hasCapture = !!Hub.settings.multiview.captureDeviceId;
    const assigned = Hub.cams.list().some((c) => c.atemInput > 0);
    let dismissed = false;
    try {
      dismissed = localStorage.getItem('stageTrellis.welcomeHidden') === '1';
    } catch (e) {
      /* private mode: just keep showing it */
    }
    const hasCams = Hub.cams.list().length > 0;
    welcomeEl.hidden = Hub.accessRole !== 'controller' || dismissed || (virtual ? hasCams && assigned : connected && hasCapture && hasCams);
    if (welcomeEl.hidden) return;

    const step = (number, done, title, text, buttonLabel, tab) =>
      h(
        'div',
        { class: 'step' + (done ? ' done' : '') },
        h('span', { class: 'step-mark', 'aria-hidden': 'true' }, done ? '✓' : String(number)),
        h('div', { class: 'step-text' }, h('strong', null, title + (done ? ' - done' : '')), h('span', { class: 'hint' }, text)),
        done ? null : h('button', { class: 'btn small accent', type: 'button', onclick: () => Hub.openSettings(tab) }, buttonLabel)
      );

    welcomeEl.replaceChildren(
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Getting started'),
        h('button', { class: 'btn small accent', type: 'button', onclick: () => Hub.openSettings('setup') }, 'Guided setup'),
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            onclick: () => {
              try {
                localStorage.setItem('stageTrellis.welcomeHidden', '1');
              } catch (e) {
                /* ignore */
              }
              paintWelcome();
            }
          },
          'Hide this'
        )
      ),
      ...(virtual ? [step(1, hasCams, 'Add your cameras', 'Any webcam, USB camera or network PTZ camera.', 'Add cameras', 'cameras'), step(2, assigned, 'Put cameras in multiview boxes', 'Choose which camera goes in each box. Boxes switch like inputs on a switcher.', 'Assign cameras', 'multiview')] : [
      step(1, connected, 'Connect to your ATEM', 'Enter the ATEM\'s IP address (the factory one is 192.168.10.240). Both must be on the same network.', 'Enter IP address', 'connection'),
      step(2, hasCapture, 'Show the multiview', 'Plug your capture card into the ATEM\'s HDMI out and this computer, then choose it in the list.', 'Choose capture device', 'multiview'),
      step(3, hasCams, 'Add your cameras (optional)', 'Any webcam, USB camera or network PTZ camera. Skip this if you only use the multiview.', 'Add cameras', 'cameras')])
    );
  }

  function buildMain(root) {
    chipDot = h('span', { class: 'dot' });
    chipText = h('span', null, 'ATEM - Connecting...');
    const chip = h('button', { class: 'chip', type: 'button', title: 'Open connection settings', onclick: () => Hub.openSettings(Hub.isVirtual() ? 'multiview' : 'connection') }, chipDot, chipText);

    layoutSelect = h('select', {
      class: 'chip',
      'aria-label': 'Load a saved layout',
      onchange: (e) => {
        if (!e.target.value) return;
        const r = Hub.windows.loadLayout(e.target.value);
        if (!r.ok) Hub.log('error', r.error);
        e.target.value = '';
      }
    });
    refreshLayoutSelect();

    const settingsBtn = h('button', { class: 'btn small', type: 'button', onclick: () => Hub.openSettings() }, 'Settings');
    if (window.stageUpdates) {
      const showUpdate=({phase,message})=>{
        const available=phase==='available' || phase==='ready';
        settingsBtn.classList.toggle('has-update',available);
        settingsBtn.title=available ? message+' Open Settings → System.' : 'Open settings';
        settingsBtn.setAttribute('aria-label',available ? 'Settings, update available in System' : 'Settings');
        window.dispatchEvent(new CustomEvent('stage:update-status',{detail:{phase,message}}));
      };
      window.stageUpdates.subscribe(showUpdate);
      window.stageUpdates.status().then(showUpdate).catch(()=>{});
    }
    const quitBtn = Hub.confirmButton('Quit', 'Click again to quit', () => Hub.quit(), 'quit-btn');
    const owner=Hub.accessRole==='controller';
    const guestBadge = h('span', { class: 'guest-badge', hidden: owner }, 'CAMERA OPERATOR');
    const topbar = h('header', { class: 'topbar' }, h('h1', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'StageTrellis', h('span', { class: 'beta-pill' }, 'BETA')), guestBadge, layoutSelect, Hub.proOnAirPill(), h('div', { class: 'spacer' }), chip, owner && Hub.proTimerButton(), Hub.proLockButton(), owner && Hub.proKeysButton(), settingsBtn, quitBtn);

    for (const name of ['multiview', 'cameras', 'ptz', 'switcher', 'keys', 'audio', 'log']) slots[name] = { el: h('div', null), panel: null };

    if (Hub.accessRole !== 'controller') {
      settingsBtn.hidden = quitBtn.hidden = layoutSelect.hidden = true;
      chip.disabled = true;
    }
    readoutEl = h('div', { class: 'statusbar', style: 'padding:0;border:0;background:none' });
    const statusbar = h('footer', { class: 'statusbar' }, readoutEl, h('div', { class: 'spacer' }), h('span', null, 'StageTrellis'));

    welcomeEl = h('section', { class: 'panel welcome', 'aria-label': 'Getting started' });
    workspace = Hub.createWorkspace(slots, topbar, welcomeEl, statusbar);
    root.append(workspace.shell);
    if (Hub.locked) Hub.setLocked(true);
    syncPanels();
    paintReadout();
    paintWelcome();
    restartReadoutTimer();
  }

  function buildPopout(root) {
    const slot = { el: h('div', { class: 'popout' }), panel: null };
    slots[windowKey] = slot;
    if (!Hub.panelFactories[windowKey] || (Hub.accessRole === 'camera' && windowKey !== 'ptz')) {
      slot.el.append(h('p', null, 'Unknown panel: ' + windowKey));
      root.append(slot.el);
      return;
    }
    document.title = Hub.panelTitles[windowKey] + ' - StageTrellis';
    slot.panel = Hub.panelFactories[windowKey](ctx);
    slot.el.append(slot.panel.el);
    slot.panel.update(Hub.currentSnap());
    root.append(slot.el);
    restartReadoutTimer();
    if (Hub.locked) Hub.setLocked(true,false);
  }

  // ---------------------------------------------------------------- keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.repeat || e.isComposing || e.defaultPrevented || Hub.accessRole!=='controller' || !Hub.settings?.switcher.keyboardShortcuts) return;
    const t = e.target;
    if (t?.isContentEditable || t?.closest?.('input,select,textarea,summary,a[href],[role="separator"],[role="tab"],[role="slider"],[role="textbox"]')) return;
    if (['Space','Enter'].includes(e.code) && t?.closest?.('button,[role="button"]')) return;
    if (document.querySelector('.overlay,#startup:not([hidden])') || Hub.locked) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const snap = Hub.currentSnap();
    if (!snap || !snap.connected) return;
    const action = Hub.shortcutAction ? Hub.shortcutAction(e) : '';
    const inputAction = /^(preview|program)([1-9])$/.exec(action);
    if (inputAction) {
      const input = snap.inputs.find(source=>source.id===Number(inputAction[2]));
      if (input) {
        Hub.send(inputAction[1], { id: input.id });
        e.preventDefault();
      }
    } else if (action === 'cut' || action === 'auto') {
      Hub.send(action);
      e.preventDefault();
    }
  });

  // ---------------------------------------------------------------- boot
  function applyBootstrap(b) {
    Hub.accessRole = b.accessRole || 'controller';
    Hub.operator = b.operator || '';
    document.documentElement.dataset.role = Hub.accessRole;
    Hub.settings = b.settings;
    Hub.version = b.version;
    Hub.schema = b.schema;
    Hub.snapshot = b.snapshot;
    Hub.logs = b.logs;
    document.documentElement.dataset.theme = (b.settings && b.settings.appearance && b.settings.appearance.theme) || 'dark';
    Hub.cams.set(b.cameras);
    stills = b.stills || stills;
    refreshVirtual();
  }

  function safeLocalStorage() {
    try {
      return window.localStorage;
    } catch (e) {
      return null;
    }
  }

  (async function boot() {
    let channel = null;
    try {
      channel = new BroadcastChannel('stagetrellis-virtual');
    } catch (e) {
      channel = null;
    }
    Hub.virtual = Hub.createVirtualSwitcher({
      fps: () => Number(Hub.settings && Hub.settings.switcher.displayFps) || 30,
      now: () => performance.now(),
      storage: safeLocalStorage(),
      channel,
      log: (level, text) => Hub.log(level, text),
      onChange: () => Hub.settings && onVirtualChange()
    });
    const initial = await hub.bootstrap();
    const resumed = isMain && initial.accessRole==='controller' && await Hub.resumeShow(initial.showImportId);
    applyBootstrap(initial);
    if (resumed) window.dispatchEvent(new Event('stagetrellis:show-imported'));

    banner = h(
      'div',
      { class: 'note', style: 'margin:12px 16px 0;border-color:#ff6b70', role: 'alert', hidden: true },
      'Lost connection to the StageTrellis program. Check that its terminal window is still open. This page reconnects by itself.'
    );
    const root = document.getElementById('app');
    root.append(banner);
    if (isMain && initial.recoveryMessage && Hub.accessRole==='controller') {
      const recovery = h('div',{class:'note recovery-notice',role:'alert'},
        h('span',null,initial.recoveryMessage+' Automatic connection was switched off.'),
        h('button',{type:'button',class:'btn small',onclick:()=>Hub.openSettings('connection')},'Review connection'),
        h('button',{type:'button',class:'btn small',onclick:()=>recovery.remove()},'Dismiss'));
      root.append(recovery);
    }
    if (Hub.accessRole==='guest') {
      // A read-only page has no Unlock button. Preserve the stored desk lock for the next controller.
      if (Hub.locked) Hub.setLocked(false,false);
      const monitor=Hub.createGuestMonitor();
      slots.monitor={el:monitor.el,panel:monitor};
      root.append(monitor.el);
      monitor.update(Hub.currentSnap());
    } else if (isMain) buildMain(root);
    else buildPopout(root);
    if (isMain && !initial.recoveryMessage && Hub.accessRole==='controller' && !Hub.locked && !Hub.cams.list().length &&
        !Hub.settings.multiview.captureDeviceId && !Hub.snapshot?.connected) {
      try {
        const storage=safeLocalStorage();
        if (storage && !storage.getItem('stageTrellis.setupShown') && !storage.getItem('stageTrellis.welcomeHidden')) {
          Hub.openSettings('setup');
          storage.setItem('stageTrellis.setupShown','1');
        }
      } catch { /* The sidebar still offers guided setup when storage is unavailable. */ }
    }
    updateChip(Hub.currentSnap());

    let recoveryGeneration = 0, retry, outageTimer, lostAt;
    function unavailable() {
      if (Hub.serverOffline) return;
      Hub.serverOffline = true;
      window.dispatchEvent(new Event('stagetrellis:offline'));
      pendingPrefs = false;
      if (!Hub.isVirtual()) interruptSwitching();
      lostAt = Date.now();
      const showLoss = () => {
        banner.hidden = false;
        banner.textContent = 'StageTrellis connection lost for ' + Math.floor((Date.now()-lostAt)/1000) + 's. Reconnecting automatically. Check the host computer and network.';
      };
      showLoss();
      outageTimer = setInterval(showLoss,1000);
      Hub.snapshot = {...Hub.snapshot, connected:false, me:null, audio:[], error:'Waiting for StageTrellis'};
      if (!Hub.isVirtual()) {
        updateChip(Hub.snapshot);
        forEachPanel(p=>{ p.audioLevels?.(null); p.update(Hub.snapshot); });
      }
    }
    function stopped(message) {
      clearInterval(outageTimer);
      banner.hidden = false;
      banner.textContent = message || 'Live updates stopped. Check the host and reload StageTrellis.';
    }
    function serverStatus(up, closed) {
      const generation = ++recoveryGeneration;
      clearTimeout(retry);
      if (!up) {
        unavailable();
        if (closed) {
          stopped();
          hub.streamFailure().then(message => {
            if (generation === recoveryGeneration) stopped(message);
          });
        }
        return;
      }
      async function restore() {
        let b;
        try { b = await hub.bootstrap(); }
        catch (error) {
          if (generation !== recoveryGeneration) return;
          unavailable();
          if (error.accessDenied) return stopped(error.message);
          retry = setTimeout(restore,2000);
          return;
        }
        if (generation !== recoveryGeneration) return;
        clearInterval(outageTimer);
        if ((b.accessRole || 'controller')!==Hub.accessRole || (b.operator || '')!==Hub.operator) {
          // Rebuild all role-specific controls before accepting more commands.
          interruptSwitching();
          Hub.setLocked(true,false);
          window.location.reload();
          return;
        }
        Hub.serverOffline = false;
        banner.hidden = true;
        if (Hub.settings.multiview.mode !== b.settings.multiview.mode ||
            (!Hub.isVirtual() && Hub.snapshot?.sessionId !== b.snapshot?.sessionId)) interruptSwitching();
        applyBootstrap(b);
        wasConnected = !!Hub.snapshot?.connected;
        updateChip(Hub.currentSnap());
        forEachPanel(p => p.update(Hub.currentSnap()));
        forEachPanel(p => p.settingsChanged(Hub.settings));
      }
      restore();
    }
    hub.onServerStatus(serverStatus);

    let wasConnected = !!(Hub.snapshot && Hub.snapshot.connected);
    hub.onAudioLevels((levels) => {
      if (Hub.serverOffline) return;
      forEachPanel((p) => { if (typeof p.audioLevels === 'function') p.audioLevels(levels); });
    });
    hub.onAtemState((snap) => {
      if (Hub.serverOffline) return;
      if (!Hub.isVirtual() && Hub.snapshot?.connected && Hub.snapshot.sessionId !== snap.sessionId) interruptSwitching();
      Hub.snapshot = snap;
      if (snap.connected && !wasConnected && pendingPrefs && !Hub.isVirtual()) {
        // A transition style/length was chosen while no ATEM was there. Give it to the ATEM now.
        pendingPrefs = false;
        if (!Hub.locked && Hub.accessRole === 'controller') {
          const pr = Hub.virtual.prefs();
          hub.atem('style', { style: pr.style }, snap.sessionId);
          const frames = Math.min(250, Math.max(1, Math.round((pr.ms * (Number(Hub.settings.switcher.displayFps) || 30)) / 1000)));
          hub.atem('rate', { frames, style: pr.style }, snap.sessionId);
        }
      }
      wasConnected = !!snap.connected;
      if (Hub.isVirtual()) return; // the virtual switcher drives the panels in this mode
      updateChip(snap);
      paintWelcome();
      forEachPanel((p) => p.update(snap));
    });

    hub.onSettings((s) => {
      if (Hub.settings.multiview.mode !== s.multiview.mode) {
        pendingPrefs = false;
        interruptSwitching();
      }
      Hub.settings = s;
      document.documentElement.dataset.theme = (s.appearance && s.appearance.theme) || 'dark';
      refreshVirtual();
      updateChip(Hub.currentSnap());
      if (isMain) {
        syncPanels();
        paintReadout();
        paintWelcome();
      }
      restartReadoutTimer();
      forEachPanel((p) => p.settingsChanged(s));
      forEachPanel((p) => p.update(Hub.currentSnap()));
      Hub.refreshSettingsUI();
    });

    hub.onStills((value) => {
      Hub.setStills(value);
      refreshVirtual();
    });

    hub.onCameras((list) => {
      Hub.cams.set(list);
      refreshVirtual();
      paintWelcome();
    });

    hub.onLog((entry) => {
      Hub.logs.push(entry);
      if (Hub.logs.length > 200) Hub.logs.shift();
      forEachPanel((p) => p.add && p.add(entry));
    });

    hub.onStats((stats) => {
      if (stats?.src) {
        if (stats.active) readout.stats.set(stats.src, { ...stats, t: Date.now() });
        else readout.stats.delete(stats.src);
      }
      paintReadout();
    });

    if (isMain && Hub.accessRole!=='guest') {
      Hub.windows.onChange(() => syncPanels());
      Hub.windows.onLayouts(() => {
        refreshLayoutSelect();
        Hub.refreshSettingsUI();
      });
    }
  })().then(()=>window.dispatchEvent(new Event('commandhub:ready'))).catch(err=>{
    window.dispatchEvent(new CustomEvent('commandhub:failed',{detail:'StageTrellis could not start. '+err.message}));
  });
})();
