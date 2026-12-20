'use strict';
/**
 * Operator safety and awareness: panel lock, on-air indicator, shortcut map,
 * connection-loss banner, and the Health page with a one-click support bundle.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;

  // ---------------------------------------------------------------- on-air pill
  let pillEl, pillText;
  Hub.proOnAirPill = () => {
    pillText = h('span', { class: 'onair-text' }, '');
    pillEl = h('div', { class: 'onair', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'onair-dot', 'aria-hidden': 'true' }), pillText);
    pillEl.hidden = true;
    return pillEl;
  };

  // ---------------------------------------------------------------- connection loss banner
  let bannerEl, lostSince = 0, wasConnected = false, bannerTimer = 0;
  function paintBanner() {
    if (!bannerEl || !lostSince) return;
    const s = Math.floor((Date.now() - lostSince) / 1000);
    bannerEl.textContent = 'Lost connection to the ATEM ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' ago. Reconnecting automatically. Check Program on an independent monitor.';
  }
  function setBanner(on) {
    if (on && !bannerEl) {
      bannerEl = h('div', { class: 'conn-banner', role: 'alert' });
      document.body.prepend(bannerEl);
      bannerTimer = setInterval(paintBanner, 1000);
    }
    if (!on && bannerEl) {
      clearInterval(bannerTimer);
      bannerEl.remove();
      bannerEl = null;
    }
    if (on) paintBanner();
  }

  Hub.proUpdate = (snap) => {
    if (!snap) return;
    // on-air pill
    if (pillEl) {
      const me = snap.me;
      const ok = !!(snap.connected && me);
      pillEl.hidden = !ok;
      if (ok) {
        const name = (id) => {
          const i = (snap.inputs || []).find((x) => x.id === id);
          return i ? i.longName || i.shortName : 'Input ' + id;
        };
        pillEl.classList.toggle('mixing', !!me.inTransition);
        pillText.textContent = me.inTransition ? 'MIXING to ' + name(me.preview) : 'ON AIR: ' + name(me.program) + (me.preview !== me.program ? '  |  NEXT: ' + name(me.preview) : '');
      }
    }
    // connection loss (real ATEM only, and only after it had been connected)
    const virtual = Hub.isVirtual && Hub.isVirtual();
    const real = !virtual && !snap.virtual;
    if (Hub.serverOffline || virtual || (!snap.connected && snap.reconnecting===false)) {
      if (virtual || snap.reconnecting===false) wasConnected=false;
      lostSince = 0;
      setBanner(false);
    } else if (real && snap.connected) {
      wasConnected = true;
      lostSince = 0;
      setBanner(false);
    } else if (real && wasConnected && !snap.connected) {
      if (!lostSince) lostSince = Date.now();
      setBanner(true);
    }
  };

  // ---------------------------------------------------------------- lock
  let lockBtn, shield;
  // A quick unlock must never revive work started before the lock.
  let panel = new AbortController();
  Hub.panelSignal = () => panel.signal;
  Hub.panelDelay = (signal, ms) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal.addEventListener('abort', cancel, {once:true});
  });
  Hub.setLocked = (on, persist = true) => {
    const changed = !!Hub.locked !== on;
    Hub.locked = on;
    if (changed && !on) panel = new AbortController();
    if (persist) try { localStorage.setItem('stageTrellis.panelLocked', on ? '1' : '0'); } catch (_) {}
    if (on && changed) {
      panel.abort(Error('Panel locked. Pending steps cancelled. Check the live output.'));
      Hub.closeSettings?.();
      document.querySelectorAll('.keys-overlay,.timer-overlay,.popout-overlay').forEach(dialog => dialog.dispatchEvent(new Event('cancel')));
      window.dispatchEvent(new Event('stagetrellis:locked'));
    }
    document.body.classList.toggle('is-locked', on);
    for (const area of document.querySelectorAll('.desk, .welcome, .popout, .topbar > button:not(.lock-btn), .topbar > select')) area.inert = on;
    if (lockBtn) {
      lockBtn.textContent = on ? 'Unlock' : 'Lock';
      lockBtn.classList.toggle('active', on);
      lockBtn.setAttribute('aria-pressed', String(on));
    }
    if (on && !shield) {
      const interrupted = document.body.classList.contains('cue-running');
      shield = h('div', { class: 'lock-shield', role: 'alert' }, h('div', { class: 'lock-note' },
        interrupted ? 'Panel locked. Remaining cue steps cancelled. Check live output and camera positions before unlocking.' :
        'Panel locked. Use Unlock in the main window to resume.'));
      document.body.append(shield);
      lockBtn?.focus();
    }
    if (!on && shield) {
      shield.remove();
      shield = null;
    }
  };
  Hub.proLockButton = () => {
    lockBtn = h('button', { class: 'btn small lock-btn', type: 'button', title: 'Lock the panel so nothing can be changed by accident', onclick: () => Hub.setLocked(!Hub.locked) }, Hub.locked ? 'Unlock' : 'Lock');
    return lockBtn;
  };
  try {
    if (localStorage.getItem('stageTrellis.panelLocked') === '1') Hub.setLocked(true, false);
  } catch (_) {}
  window.addEventListener('storage', event => {
    if (event.key === 'stageTrellis.panelLocked' && Hub.accessRole !== 'guest') Hub.setLocked(event.newValue === '1', false);
  });

  // ---------------------------------------------------------------- shortcut map
  const SHORTCUT_KEY = 'stageTrellis.shortcuts.v1';
  const shortcutActions = [
    ...Array.from({ length: 9 }, (_, i) => ({ id: 'preview' + (i + 1), label: 'Input ' + (i + 1) + ' to Preview', code: 'Digit' + (i + 1), shift: false })),
    ...Array.from({ length: 9 }, (_, i) => ({ id: 'program' + (i + 1), label: 'Input ' + (i + 1) + ' to Program', code: 'Digit' + (i + 1), shift: true })),
    { id: 'cut', label: 'Cut', code: 'Space', shift: false },
    { id: 'auto', label: 'Auto transition', code: 'Enter', shift: false }
  ];
  // Older profiles saved only overrides. Validate the complete map before
  // dispatch so a damaged binding cannot silently trigger a different action.
  function validateShortcuts(value) {
    if (!value || typeof value!=='object' || Array.isArray(value)) return null;
    if (Object.keys(value).some(id=>!shortcutActions.some(action=>action.id===id))) return null;
    const used=new Set();
    const result=[];
    for (const action of shortcutActions) {
      const binding=Object.hasOwn(value,action.id) ? value[action.id] : action;
      if (typeof binding?.code!=='string' || !/^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Space|Enter|Arrow(Up|Down|Left|Right))$/.test(binding.code)) return null;
      if (binding.shift!==undefined && typeof binding.shift!=='boolean') return null;
      const combination=binding.code+'|'+!!binding.shift;
      if (used.has(combination)) return null;
      used.add(combination);
      result.push({...action,code:binding.code,shift:!!binding.shift});
    }
    return result;
  }
  function readShortcuts() {
    try { return validateShortcuts(JSON.parse(localStorage.getItem(SHORTCUT_KEY) ?? '{}')); }
    catch { return null; }
  }
  function bindings(actions) {
    return actions && Object.fromEntries(actions.map(({id,code,shift})=>[id,{code,shift}]));
  }
  Hub.shortcutLabel = a => (a.shift ? 'Shift + ' : '') + a.code.replace(/^Key/, '').replace(/^Digit/, '');
  Hub.shortcutAction = event => readShortcuts()?.find(a=>a.code===event.code && a.shift===!!event.shiftKey)?.id || '';
  Hub.exportShortcuts = () => bindings(readShortcuts());
  Hub.importShortcuts = (value,storage) => {
    const map=bindings(validateShortcuts(value));
    if (!map) return false;
    try {
      (storage || localStorage).setItem(SHORTCUT_KEY,JSON.stringify(map));
      return true;
    } catch { return false; }
  };
  Hub.setShortcut = (id,code,shift) => {
    const map=Hub.exportShortcuts();
    if (!map || !Object.hasOwn(map,id)) return false;
    map[id]={code,shift:!!shift};
    return Hub.importShortcuts(map);
  };
  function openKeys() {
    if (Hub.accessRole!=='controller' || Hub.locked || document.querySelector('.overlay')) return;
    const previous = document.activeElement;
    let cancel = () => {};
    const refresh = () => { cancel(); paint(); };
    const changed = event => { if (event.key===SHORTCUT_KEY || event.key===null) refresh(); };
    const close = () => {
      window.removeEventListener('storage',changed);
      window.removeEventListener('beforeprint',refresh);
      cancel(); ov.remove(); previous?.focus();
    };
    const rows = h('tbody');
    const transitions = h('div',{class:'keys-transitions'});
    const notice = h('p',{class:'hint',role:'status'});
    const recovery = h('div',{class:'keys-recovery',hidden:true},
      h('strong',null,'Switching shortcuts are unavailable'),
      h('p',null,'The saved bindings could not be read. Import a trusted show to recover your keys, or restore the defaults below.'),
      h('p',null,'Space runs Auto. Enter cuts. Numbers 1–9 select Preview. Shift with a number changes Program.'),
      h('button',{type:'button',class:'btn',onclick:()=>{
        if (!window.confirm('Replace the saved shortcuts with these defaults?')) return;
        if (!Hub.importShortcuts({cut:{code:'Enter'},auto:{code:'Space'}})) {
          notice.textContent='Could not save defaults. Check browser storage. Switching shortcuts remain unavailable.';
          return;
        }
        paint();
        notice.textContent='Default shortcuts restored. Review them before switching.';
        ov.querySelector('button').focus();
      }},'Restore default shortcuts'));
    const bindKey = a => {
      const setLabel = () => {
        const text=Hub.shortcutLabel(a);
        bind.textContent=text;
        bind.setAttribute('aria-label',a.label+', '+text+'. Change binding');
      };
      const bind=h('button',{class:'btn key-binding',type:'button','data-action':a.id,onclick:()=>{
        cancel();
        bind.textContent='Press a key…';
        bind.setAttribute('aria-label',a.label+'. Press a key');
        notice.textContent='Press a key for '+a.label+'. Escape cancels.';
        const capture = e => {
          if (e.key==='Tab') { cancel(); return; }
          e.preventDefault();
          e.stopPropagation();
          if (e.key==='Escape') { cancel(); return; }
          if (e.repeat || e.isComposing || e.key==='Shift' || e.ctrlKey || e.metaKey || e.altKey) return;
          const ok=Hub.setShortcut(a.id,e.code,e.shiftKey);
          if (ok) { a.code=e.code; a.shift=!!e.shiftKey; }
          cancel();
          notice.textContent=ok ? a.label+' saved as '+bind.textContent : 'Key already assigned or unavailable.';
        };
        cancel=()=>{
          document.removeEventListener('keydown',capture,true);
          bind.removeEventListener('blur',cancel);
          setLabel();
          notice.textContent='';
          cancel=()=>{};
        };
        bind.addEventListener('blur',cancel);
        document.addEventListener('keydown',capture,true);
      }});
      setLabel();
      return bind;
    };
    function paint() {
      const actions=readShortcuts();
      recovery.hidden=!!actions;
      for (const el of ov.querySelectorAll('.keys-actions,.keys-transitions,.keys-scroll,.keys-note,.keys-instructions'))
        el.hidden=!actions;
      if (!actions) {
        transitions.replaceChildren();
        rows.replaceChildren();
        return;
      }
      const map=Object.fromEntries(actions.map(a=>[a.id,a]));
      transitions.replaceChildren(...[map.cut,map.auto].map(a=>h('div',null,h('strong',null,a.label),bindKey(a))));
      const inputs=Hub.currentSnap()?.inputs || [];
      rows.replaceChildren(...Array.from({length:9},(_,index)=>{
        const id=index+1;
        const source=inputs.find(input=>input.id===id);
        const name=source?.longName || source?.shortName || 'Unavailable';
        return h('tr',null,h('th',{scope:'row'},h('strong',null,String(id)),h('span',{title:name},name)),
          h('td',null,bindKey(map['preview'+id])),h('td',null,bindKey(map['program'+id])));
      }));
    }
    const ov = h(
      'div',
      { class: 'overlay keys-overlay', role: 'dialog', 'aria-modal':'true', 'aria-label': 'Keyboard shortcuts', oncancel:close, onclick: (e) => e.target === ov && close() },
      h('div',{class:'modal keys-modal'},
        h('div',{class:'pane-head'},h('h3',null,'Keyboard shortcuts'),h('button',{class:'btn small',type:'button',onclick:close},'Close')),
        h('div',{class:'keys-actions'},
          h('button',{class:'btn small',type:'button',onclick:()=>{refresh();if (recovery.hidden) window.print();}},'Print cheat sheet'),
          h('button',{class:'btn small',type:'button',onclick:()=>{
            cancel();
            const map=Hub.exportShortcuts();
            if (!map) { paint(); return; }
            [map.cut,map.auto]=[map.auto,map.cut];
            notice.textContent=Hub.importShortcuts(map)?'Swapped Cut and Auto':'Could not save bindings';
            paint();
          }},'Swap Cut and Auto')),
        recovery,transitions,notice,
        h('div',{class:'keys-scroll'},h('table',{class:'keys-table'},
          h('thead',null,h('tr',null,...['Input','Preview','Program'].map(label=>h('th',{scope:'col'},label)))),rows)),
        h('p',{class:'keys-note'},Hub.settings.switcher.keyboardShortcuts ?
          'Program changes the live output. Enter and Space activate a focused button. Missing inputs do nothing.' :
          'Shortcuts are disabled in Settings → Switcher.'),
        h('p',{class:'hint keys-instructions'},'Select a binding to change it. Use Shift for a separate action. Press Escape to cancel.')
      )
    );
    paint();
    window.addEventListener('storage',changed);
    window.addEventListener('beforeprint',refresh);
    document.body.append(ov);
    ov.querySelector('button').focus();
  }
  Hub.proKeysButton = () => h('button', { class: 'btn small', type: 'button', title: 'Keyboard shortcuts (?)', onclick: openKeys }, 'Keys');
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key === '?' && !(t && /INPUT|SELECT|TEXTAREA/.test(t.tagName))) {
      openKeys();
      e.preventDefault();
    } else if (e.key === 'Escape') {
      const k = document.querySelector('.keys-overlay');
      if (k) k.dispatchEvent(new Event('cancel'));
      const timer = document.querySelector('.timer-overlay');
      if (timer) timer.dispatchEvent(new Event('cancel'));
    }
  });

  // ---------------------------------------------------------------- service countdown
  const TIMER_KEY = 'stageTrellis.serviceTimer.v1';
  let timerState = { remaining: 0, deadline: 0 };
  let timerExpired = false;
  try {
    const saved = JSON.parse(localStorage.getItem(TIMER_KEY) || '{}');
    if (Number.isFinite(saved.deadline) && saved.deadline > Date.now()) timerState = { remaining: Number(saved.remaining) || 0, deadline: saved.deadline };
    else if (Number.isFinite(saved.deadline) && saved.deadline > 0) timerExpired = true;
    else if (Number.isFinite(saved.remaining)) timerState.remaining = Math.max(0, saved.remaining);
  } catch (_) {}
  let timerButton = null, timerReadout = null, timerStartButton = null, timerInterval = null;
  const timerRemaining = () => timerState.deadline ? Math.max(0, timerState.deadline - Date.now()) : timerState.remaining;
  const formatTimer = (ms) => { const s = Math.ceil(Math.max(0, ms) / 1000); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  function saveTimer() { try { localStorage.setItem(TIMER_KEY, JSON.stringify(timerState)); } catch (_) {} }
  function paintTimer() {
    const remaining = timerRemaining();
    if (timerState.deadline && remaining === 0) { timerState = { remaining: 0, deadline: 0 }; timerExpired = true; saveTimer(); }
    const label = formatTimer(remaining);
    if (timerButton) { timerButton.textContent = timerState.deadline || timerState.remaining || timerExpired ? 'Timer ' + label : 'Timer'; timerButton.classList.toggle('timer-expired', timerExpired); }
    if (timerReadout) timerReadout.textContent = label;
    if (timerStartButton) timerStartButton.textContent = timerState.deadline ? 'Pause' : 'Start';
  }
  function openTimer() {
    if (Hub.locked || document.querySelector('.overlay')) return;
    const previous = document.activeElement;
    timerReadout = h('div', { class: 'timer-readout', role: 'timer' }, formatTimer(timerRemaining()));
    const minutes = h('input', { type: 'number', min: 1, max: 240, value: String(Math.max(1, Math.ceil(timerRemaining() / 60000))), 'aria-label': 'Countdown duration in minutes' });
    const close = () => { ov.remove(); timerReadout = null; timerStartButton = null; previous?.focus(); };
    const setDuration = (value) => { const m = Math.max(1, Math.min(240, Math.round(Number(value) || 1))); timerState = { remaining: m * 60000, deadline: 0 }; timerExpired = false; minutes.value = String(m); saveTimer(); paintTimer(); };
    const ov = h('div', { class: 'overlay timer-overlay', role: 'dialog', 'aria-modal':'true', 'aria-label': 'Service countdown', oncancel:close, onclick: (e) => e.target === ov && close() },
      h('div', { class: 'modal timer-modal' },
        h('div', { class: 'pane-head' }, h('h3', null, 'Service countdown'), h('button', { class: 'btn small', type: 'button', onclick: close }, 'Close')),
        timerReadout,
        h('div', { class: 'row' }, h('label', null, 'Minutes', minutes), h('button', { class: 'btn small', type: 'button', onclick: () => setDuration(minutes.value) }, 'Set duration')),
        h('div', { class: 'row timer-presets' }, ...[5, 10, 15, 30, 60].map((m) => h('button', { class: 'btn small', type: 'button', onclick: () => setDuration(m) }, m + ' min'))),
        h('div', { class: 'row' }, timerStartButton = h('button', { class: 'btn accent', type: 'button', onclick: () => {
          if (timerState.deadline) timerState = { remaining: timerRemaining(), deadline: 0 };
          else { timerExpired = false; timerState.deadline = Date.now() + timerRemaining(); }
          saveTimer(); paintTimer();
        } }, 'Start'), h('button', { class: 'btn', type: 'button', onclick: () => { timerState = { remaining: 0, deadline: 0 }; timerExpired = false; saveTimer(); paintTimer(); } }, 'Reset')),
        h('p', { class: 'hint', role: 'status' }, 'The countdown stays visible in the top bar and resumes after a page reload.')));
    document.body.append(ov); paintTimer();
    minutes.focus();
  }
  Hub.proTimerButton = () => {
    timerButton = h('button', { class: 'btn small timer-button', type: 'button', 'aria-label': 'Service countdown timer', onclick: openTimer }, 'Timer');
    if (!timerInterval) timerInterval = setInterval(paintTimer, 250);
    paintTimer(); return timerButton;
  };
  window.addEventListener('stagetrellis:show-imported', () => {
    try {
      const saved = JSON.parse(localStorage.getItem(TIMER_KEY) || '{}');
      timerExpired = !!(saved.deadline && saved.deadline <= Date.now());
      timerState = timerExpired ? { remaining: 0, deadline: 0 } : { remaining: Math.max(0, Number(saved.remaining) || 0), deadline: Number(saved.deadline) || 0 };
      paintTimer();
    } catch (_) {}
  });

  // ---------------------------------------------------------------- health + support bundle
  let firmwareNote;
  function healthData(server) {
    const snap=Hub.currentSnap() || {};
    const virtual=Hub.isVirtual();
    const session=!virtual && snap.connected && snap.sessionId || null;
    if (firmwareNote?.session!==session) firmwareNote=null;
    const capture=Hub.captureStats();
    return {
      server,
      mode:virtual ? 'virtual switcher' : 'ATEM',
      atem:{
        connected:!virtual && !!snap.connected,
        model:virtual ? null : snap.model || null,
        error:virtual ? null : snap.error || null,
        protocolVersion:session && snap.protocolVersion || null,
        operatorReportedFirmware:firmwareNote?.value || null
      },
      capture:capture ? {format:capture.info,dropped:capture.dropped,total:capture.total,
        measuredAt:new Date(capture.t).toISOString()} : null,
      cameras:Hub.cams.list().map(c=>({name:c.name,ptz:c.ptz?.type,status:Hub.cameraStatus(c.id)}))
    };
  }
  function supportSettings() {
    // Copy only validated controls. Free text and device selectors include
    // network addresses, hardware IDs, and possibly future credentials.
    const settings={};
    for (const category of Hub.schema || []) {
      const selected={};
      for (const field of category.fields) {
        const value=Hub.settings?.[category.id]?.[field.key];
        if ((field.type==='bool' && typeof value==='boolean') ||
            (field.type==='range' && Number.isFinite(value) && value>=field.min && value<=field.max) ||
            (field.type==='select' && field.options.some(([option])=>option===value)))
          selected[field.key]=value;
      }
      settings[category.id]=selected;
    }
    return settings;
  }

  function bundle(feedback,server) {
    const devices=new Set([Hub.settings?.multiview?.captureDeviceId,...Hub.cams.list().map(c=>c.deviceId)]);
    const cleanText=text=>{
      text=text
        .replace(/\b(?:authorization|(?:set-)?cookie)\s*:\s*[^\r\n]*/gi,'[removed]')
        .replace(/\b(?:basic|bearer)\s+[a-z0-9._~+/=-]{8,}/gi,'[removed]')
        .replace(/\b[a-z][a-z0-9+.-]{0,24}:\/\/[^\s]+/gi,'[address]')
        .replace(/([?&](?:key|[\w-]*(?:token|password|secret|key))=)[^&#\s]+/gi,'$1[removed]')
        .replace(/\b(?:[\w-]*(?:password|secret|token)(?:_\w+)?|accesskey|guestkey|hub_?key|deviceid|api[_-]?key)\b["']?\s*[:=]\s*[^\r\n]*/gi,'[removed]')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g,'[address]')
        .replace(/\b[\w.-]{1,253}\.local\b(?::\d+)?/gi,'[address]');
      for (const id of devices) {
        if (typeof id==='string' && id && id!=='default') text=text.replaceAll(id,'[device]');
      }
      return text;
    };
    const metrics=server && {cpu:server.cpu,memoryMb:server.memoryMb,roundTripMs:server.roundTripMs,measuredAt:server.measuredAt};
    return JSON.stringify(
      {
        app: 'StageTrellis ' + (Hub.version || ''),
        feedback,
        created: new Date().toISOString(),
        browser: navigator.userAgent,
        screen: screen.width + 'x' + screen.height + ' @' + (window.devicePixelRatio || 1) + 'x',
        ...healthData(metrics),
        settings: supportSettings(),
        log: (Hub.logs || []).slice(-300).filter(entry=>typeof entry?.message==='string')
          .map(({time,level,message})=>({time,level,message}))
      },
      (key, value) => {
        if (/password|secret|token|authorization|cookie|deviceid|accesskey|guestkey/i.test(key)) return undefined;
        return typeof value === 'string' ? cleanText(value) : value;
      },
      2
    );
  }
  Hub.downloadSupport = async (feedback) => {
    const server=await Hub.sampleServer();
    const url = URL.createObjectURL(new Blob([bundle(feedback,server)], { type: 'application/json' }));
    const prefix = feedback ? 'stagetrellis-feedback-' : 'stagetrellis-support-';
    const a = h('a', { href: url, download: prefix + new Date().toISOString().slice(0, 10) + '.json' });
    document.body.append(a);
    try { a.click(); }
    finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); }
  };
  Hub.renderHealthPane = () => {
    const table=h('table',{class:'health-table','aria-label':'Live system health'});
    const firmware=h('input',{type:'text',maxlength:32,autocomplete:'off','aria-label':'Verified ATEM firmware',placeholder:'Version from device'});
    const firmwareField=h('label',{class:'field'},'ATEM firmware (operator entry)',firmware,
      h('span',{class:'hint'},'The driver reports only the protocol. Enter the version you verified for this connection. It clears on reconnect.'));
    let displayedSession;
    firmware.oninput=()=>{
      if (displayedSession && displayedSession===Hub.currentSnap()?.sessionId && !Hub.isVirtual())
        firmwareNote={session:displayedSession,value:firmware.value.trim()};
    };
    const refresh=server=>{
      const {mode,atem,capture,cameras}=healthData(server);
      const session=atem.connected ? Hub.currentSnap().sessionId : null;
      firmwareField.hidden=!session;
      if (displayedSession!==session) {
        displayedSession=session;
        firmware.value=atem.operatorReportedFirmware || '';
      }
      let index=0;
      const row=(key,value)=>{
        let item=table.rows[index++];
        if (!item) {
          item=table.insertRow();
          item.append(h('th',{scope:'row'}),h('td'));
        }
        if (item.cells[0].textContent!==key) item.cells[0].textContent=key;
        if (item.cells[1].textContent!==String(value)) item.cells[1].textContent=value;
      };
      row('Program version',Hub.version || 'unknown');
      row('Signed in as',Hub.operator || Hub.accessRole || 'Local desk');
      row('StageTrellis server',server===undefined ? 'Measuring…' : !server ? 'Server unreachable' :
        server.cpu+'% CPU · '+server.memoryMb+' MB · '+server.roundTripMs+' ms round trip');
      row('Mode',mode==='ATEM' ? mode : 'Virtual switcher (no ATEM needed)');
      if (mode==='ATEM') {
        row('ATEM',atem.connected ? (atem.model || 'ATEM')+' - connected' : atem.error || 'Not connected');
        row('ATEM protocol',atem.protocolVersion || 'Not reported');
        row('HDMI capture',capture?.format || 'No active capture');
        row('Dropped capture frames',capture ? capture.dropped+' of '+capture.total : 'No active capture');
      }
      row('Cameras set up',cameras.length);
      for (const camera of cameras) row(camera.name,camera.status);
      row('Browser memory in use',performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576)+' MB' : 'Not reported');
      row('Screen',screen.width+'x'+screen.height+' at '+(window.devicePixelRatio || 1)+'x');
      row('Log lines kept',(Hub.logs || []).length);
      while(table.rows.length>index) table.deleteRow(-1);
    };
    Hub.refreshHealth=refresh;
    refresh();
    Hub.sampleServer().then(sample=>{ if (Hub.refreshHealth===refresh) refresh(sample); });
    const status = h('div', { class: 'hint', role: 'status' });
    const auditRows = h('ol', { class: 'audit-list', 'aria-label': 'Recent control audit events' });
    const refreshAudit = async () => {
      let result;
      try { result=await window.hub.auditLog(); } catch { result=null; }
      if (!Array.isArray(result)) {
        auditRows.replaceChildren(h('li',null,'Audit unavailable. Check the connection and refresh.'));
        return;
      }
      auditRows.replaceChildren(...result.slice().reverse().map((entry) => h('li', null,
        h('time', { dateTime: new Date(entry.time).toISOString() }, new Date(entry.time).toLocaleString()),
        h('strong', null, entry.operator && entry.operator!==entry.role ? entry.operator+' · '+entry.role : entry.role), entry.action
      )));
      if (!auditRows.childElementCount) auditRows.append(h('li', null, 'No control changes have been recorded yet.'));
    };
    refreshAudit();
    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Health')),
      table, firmwareField,
      h('div', { class: 'pane-head' }, h('h3', null, 'Support bundle')),
      h('div', { class: 'hint' }, 'Includes settings, device names, firmware notes, live readings and recent activity. Review the file before sharing. No video is included.'),
      h(
        'div',
        { class: 'field' },
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: async () => {
              status.textContent = 'Collecting diagnostics…';
              await Hub.downloadSupport();
              status.textContent = 'Download requested. Review the file before sharing.';
            }
          },
          'Download support bundle'
        ),
        status
      ),
      h('div', { class: 'pane-head' }, h('h3', null, 'Control audit log'), h('button', { class: 'btn small', type: 'button', onclick: refreshAudit }, 'Refresh')),
      h('p', { class: 'hint' }, 'Successful actions are stored locally with the signed-in account and role. Local desk and Shared link entries identify the access method. Passwords and command values are omitted.'),
      auditRows
    ];
  };
})();
