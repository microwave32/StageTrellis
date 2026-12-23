'use strict';
/**
 * UI panels: Switcher, Keys & Macros, Multiview, Activity log.
 *
 * Every panel is created by a factory that receives a `ctx` object and returns
 * { el, update(snapshot), settingsChanged(settings), destroy() }.
 * ctx = { send(name, args), settings(), isPopout, openPopOut(panel), tileClick(id), log(level, msg) }
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});

  // ---------------------------------------------------------------- tiny DOM helper
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = String(v); // CSSOM, so it is allowed by the page's content security policy
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  Hub.h = h;

  /** Stored JSON, or the fallback when it is missing, damaged or the wrong kind (array or object). */
  Hub.readStored = (key, fallback) => {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      if (value && typeof value === 'object' && Array.isArray(value) === Array.isArray(fallback)) return value;
    } catch (_) {}
    return fallback;
  };

  const ICON_POPOUT =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';

  function panelHead(title, ctx, panelName, extra) {
    const actions = h('div', { class: 'panel-actions' }, extra);
    if (!ctx.isPopout) {
      const btn = h('button', {
        class: 'icon-btn',
        type: 'button',
        title: 'Pop out ' + title + ' to another monitor',
        'aria-label': 'Pop out ' + title + ' to another monitor',
        onclick: () => ctx.openPopOut(panelName)
      });
      btn.innerHTML = ICON_POPOUT + '<span>Pop out</span>';
      actions.append(btn);
    } else {
      actions.append(
        h(
          'button',
          {
            class: 'icon-btn',
            type: 'button',
            title: 'Toggle full screen on this monitor',
            onclick: () => {
              if (document.fullscreenElement) document.exitFullscreen();
              else document.documentElement.requestFullscreen().catch(() => {});
            }
          },
          'Full screen'
        )
      );
    }
    return h('div', { class: 'panel-head' }, h('h2', null, title), actions);
  }

  Hub.panelHead = panelHead;

  function fpsSetting(ctx) {
    return Number(ctx.settings().switcher.displayFps) || 30;
  }

  // ---------------------------------------------------------------- Switcher
  function createSwitcher(ctx) {
    let last = null;
    function outputControl(kind, labels, idle, stopping) {
      const button = h('button', { type: 'button', class: 'btn small' });
      const state = h('strong');
      const stats = h('span', { class: 'hint' });
      const message = h('span', { role: 'status' });
      const box = h('div', { class: 'output-status', hidden: true }, state, stats, button, message);
      let pending = false;
      function update() {
        const data = last?.connected && last[kind];
        box.hidden = !data;
        if (!data) return;
        const streaming = kind === 'streaming';
        const active = data.state !== idle && data.state !== stopping;
        state.textContent = labels[data.state] || 'Unknown';
        box.classList.toggle('live-output', active);
        const info = [];
        if (streaming) {
          if (Number.isFinite(data.bitrate)) info.push((data.bitrate / 1e6).toFixed(2) + ' Mb/s');
          if (Number.isFinite(data.cache)) info.push('Cache ' + data.cache + '%');
          if (data.error) info.push('Streaming error ' + data.error);
        } else {
          if (data.seconds >= 0 && data.seconds < 0xffffffff) info.push(Math.floor(data.seconds / 60) + ' min left');
          if (data.error !== 2) info.push(({ 0:'No disk', 4:'Disk full', 8:'Disk error', 16:'Unformatted', 32:'Dropping frames' })[data.error] || 'Check disk');
        }
        stats.textContent = info.join(' · ');
        button.hidden = Hub.accessRole !== 'controller';
        button.disabled = pending || !labels[data.state] || data.state === stopping || (!streaming && !active && data.error !== 2);
        button.textContent = (active ? 'Stop ' : 'Start ') + kind;
      }
      button.onclick = async () => {
        if (pending || !window.confirm(button.textContent + ' on the ATEM?')) return;
        const command = (last[kind].state === idle ? 'start' : 'stop') + (kind === 'streaming' ? 'Streaming' : 'Recording');
        pending = true;
        update();
        try {
          const result = await ctx.send(command);
          message.textContent = result?.ok === false ? result.error : '';
        } finally { pending = false; update(); }
      };
      return { box, update };
    }
    const stream = outputControl('streaming', { 1:'Stream off', 2:'Connecting', 4:'On air', 32:'Stopping stream' }, 1, 32);
    const disk = outputControl('recording', { 0:'Record idle', 1:'Recording', 128:'Stopping recording' }, 0, 128);
    let key = '';
    let buses = [];

    const programRow = h('div', { class: 'bus', role: 'group', 'aria-label': 'Program bus' });
    const previewRow = h('div', { class: 'bus', role: 'group', 'aria-label': 'Preview bus' });

    const cutBtn = h('button', { class: 'btn big', type: 'button', onclick: () => ctx.send('cut') }, 'Cut');
    const autoBtn = h('button', { class: 'btn big accent', type: 'button', onclick: () => ctx.send('auto') }, 'Auto');
    const undoBtn = h('button', { class: 'btn', type: 'button', disabled: !Hub.canUndoSwitch(), onclick: async () => {
      const r = await Hub.undoLastSwitch();
      if (r && r.ok === false) ctx.log('warn', 'Undo was not completed: ' + r.error);
    } }, 'Undo source change');
    const unwatchUndo = Hub.onUndoSwitch((available) => { undoBtn.disabled = !available || !!Hub.locked; });

    const styleBtns = [
      ['Mix', 0],
      ['Dip', 1],
      ['Wipe', 2],
      ['DVE', 3]
    ].map(([label, value]) => {
      const b = h('button', { class: 'btn', type: 'button', onclick: () => ctx.send('style', { style: value }) }, label);
      b.dataset.style = String(value);
      return b;
    });

    // Transition duration in milliseconds, like OBS: type any value or use a quick preset.
    const MAX_MS = 20000;
    const msInput = h('input', { class: 'ms-input', type: 'number', min: 0, max: MAX_MS, step: 50, inputmode: 'numeric', 'aria-label': 'Transition duration in milliseconds' });
    const msNote = h('span', { class: 'hint ms-note', role: 'status' }, '');
    const quick = [250, 500, 1000, 2000].map((ms) => {
      const b = h('button', { class: 'btn small chip', type: 'button', onclick: () => applyMs(ms) }, ms >= 1000 ? ms / 1000 + 's' : ms + 'ms');
      b.dataset.ms = String(ms);
      return b;
    });
    function currentMs() {
      if (last && last.connected && last.me && last.me.rate !== null) return last.me.ms !== undefined ? last.me.ms : Math.round((last.me.rate / fpsSetting(ctx)) * 1000);
      return Hub.virtual.prefs().ms;
    }
    function currentStyle() {
      return last && last.connected && last.me ? last.me.style : Hub.virtual.prefs().style;
    }
    function applyMs(raw) {
      const ms = Math.min(MAX_MS, Math.max(0, Math.round(Number(raw))));
      if (!Number.isFinite(ms)) return paintMs();
      const frames = Math.min(250, Math.max(1, Math.round((ms * fpsSetting(ctx)) / 1000)));
      ctx.send('rate', { ms, frames, style: currentStyle() });
      msInput.value = String(ms);
      const real = !!(last && last.connected && !last.virtual);
      msNote.textContent = real && Math.round((frames / fpsSetting(ctx)) * 1000) !== ms ? 'The ATEM works in whole frames: ' + Math.round((frames / fpsSetting(ctx)) * 1000) + ' ms' : '';
      paintMs();
    }
    function paintMs() {
      const ms = currentMs();
      if (document.activeElement !== msInput) msInput.value = String(ms);
      for (const c of quick) c.setAttribute('aria-pressed',String(c.classList.toggle('active', Number(c.dataset.ms) === ms)));
    }
    msInput.addEventListener('change', () => applyMs(msInput.value));
    msInput.addEventListener('keydown', (e) => e.key === 'Enter' && (applyMs(msInput.value), msInput.blur()));
    const ftbBtn = h('button', { class: 'btn', type: 'button', onclick: () => {
      const black = !!(last && last.me && (last.me.ftbFullyBlack || last.me.ftbInTransition));
      if (!black && !window.confirm('Fade the program output to black?')) return;
      ctx.send('ftb');
    } }, 'Fade to black');

    const rowEl = h('div', { class: 'row' }, cutBtn, autoBtn, undoBtn);
    const busesEl = h(
      'div',
      { class: 'buses' },
        h('div', { class: 'bus-group' }, h('div', { class: 'label' }, h('span', { class: 'swatch', style: 'background:var(--program)' }), 'Program'), programRow),
        h('div', { class: 'bus-group' }, h('div', { class: 'label' }, h('span', { class: 'swatch', style: 'background:var(--preview)' }), 'Preview'), previewRow)
    );
    const body = h(
      'div',
      { class: 'switcher-body' },
      busesEl,
      h(
        'div',
        { class: 'transition' },
        h('div', { class: 'label' }, 'Transition'),
        rowEl,
        h('div', { class: 'styles' }, styleBtns),
        h('div', { class: 'rate-row' }, h('label', { class: 'hint' }, 'Duration'), msInput, h('span', { class: 'hint' }, 'ms'), h('span', { class: 'spacer' }), ftbBtn),
        h('div', { class: 'rate-row quick' }, ...quick, msNote)
      )
    );
    const noteText = h('span', null, '');
    const note = h('div', { class: 'note waiting', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), noteText, h('button', { class: 'btn small', type: 'button', onclick: () => Hub.openSettings('connection') }, 'Connection settings'));
    const meter = h('progress', {max:100,value:0,'aria-label':'Transition progress'});
    const meterText = h('span',null);
    const readout = h('div',{class:'take-readout',hidden:true},meter,meterText);
    let frame;
    function paintTransition() {
      cancelAnimationFrame(frame);
      const me=last?.connected && last.me;
      readout.hidden=!me;
      if (!me) return;
      let percent=0;
      if (me.inTransition) {
        if (last.virtual) {
          const move=Hub.virtual.transition();
          percent=move ? Math.round(move.p*100) : 100;
          if (move && move.p<1) frame=requestAnimationFrame(paintTransition);
        } else percent=Number.isFinite(me.handlePosition) ? Math.round(me.handlePosition/100) : null;
      }
      if (percent===null) meter.removeAttribute('value');
      else meter.value=percent;
      readout.classList.toggle('taking',!!me.inTransition);
      const label=me.inTransition ? (percent===null?'Taking':percent+'%') :
        me.ftbInTransition?'Fading':me.ftbFullyBlack?'Black':'Ready';
      if (label!==meterText.textContent) meterText.textContent=label;
      readout.classList.toggle('black-output',!!(me.ftbFullyBlack || me.ftbInTransition));
    }
    const el = h('section', { class: 'panel', 'aria-label': 'Switcher' }, panelHead('Switcher', ctx, 'switcher',readout), note, body);
    el.append(h('div', { class: 'output-strip' }, disk.box, stream.box));

    function rebuild(inputs) {
      const sources = inputs.filter((i) => i.id !== Hub.STILL_VIRTUAL && i.id !== Hub.STILL_ATEM).slice(0, 8).map((i) => ({ id: i.id, name: i.shortName, sub: i.longName }));
      sources.push({ id: last && last.virtual ? Hub.STILL_VIRTUAL : Hub.STILL_ATEM, name: 'STILL', sub: Hub.stillLabel(), still: true });
      sources.push({ id: 0, name: 'BLK', sub: 'Black' });
      programRow.replaceChildren();
      previewRow.replaceChildren();
      buses = sources.map((src) => {
        const make = (cmd, verb) =>
          h(
            'button',
            { class: 'bus-btn' + (src.still ? ' still' : ''), type: 'button', 'aria-label': verb + ' ' + src.name, onclick: () => ctx.send(cmd, { id: src.id }) },
            h('span', { class: 'bus-name' }, src.name),
            h('span', { class: 'bus-sub' }, src.name===src.sub && src.id>0 && !src.still ? 'Input '+src.id : src.sub)
          );
        const prog = make('program', 'Program');
        const prev = make('preview', 'Preview');
        programRow.append(prog);
        previewRow.append(prev);
        return { id: src.id, prog, prev };
      });
    }

    function update(snap) {
      last = snap;
      paintTransition();
      stream.update();
      disk.update();
      const ok = !!(snap && snap.connected && snap.me);
      // Without an ATEM only the switching is off. The transition style and length can still be chosen
      // (they are remembered and sent to the ATEM when one connects).
      busesEl.toggleAttribute('inert', !ok);
      rowEl.toggleAttribute('inert', !ok);
      ftbBtn.disabled = !ok;
      note.hidden = ok;
      if (!ok) {
        noteText.textContent = Hub.atemWaitingMessage(snap);
        const pr = Hub.virtual.prefs();
        for (const b of styleBtns) b.setAttribute('aria-pressed',String(b.classList.toggle('active', Number(b.dataset.style) === pr.style)));
        paintMs();
        return;
      }

      const k = JSON.stringify([snap.inputs.map((i) => [i.id, i.shortName, i.longName]), Hub.stillLabel(), !!snap.virtual]);
      if (k !== key) {
        key = k;
        rebuild(snap.inputs);
      }
      for (const b of buses) {
        const isProgram = snap.me.program === b.id;
        const isPreview = snap.me.preview === b.id;
        b.prog.classList.toggle('is-program', isProgram);
        b.prog.setAttribute('aria-pressed', String(isProgram));
        b.prev.classList.toggle('is-preview', isPreview);
        b.prev.setAttribute('aria-pressed', String(isPreview));
      }
      for (const b of styleBtns) b.setAttribute('aria-pressed',String(b.classList.toggle('active', Number(b.dataset.style) === snap.me.style)));
      paintMs();
      ftbBtn.classList.toggle('on-air', snap.me.ftbFullyBlack || snap.me.ftbInTransition);
      autoBtn.classList.toggle('running', !!snap.me.inTransition);
      autoBtn.style.setProperty('--dur', (snap.me.ms !== undefined ? snap.me.ms : Math.round((snap.me.rate / fpsSetting(ctx)) * 1000)) + 'ms');
      ftbBtn.textContent = snap.me.ftbFullyBlack ? 'Black - click to restore' : 'Fade to black';
    }

    return {
      el,
      update,
      settingsChanged() {
        if (last) update(last);
      },
      destroy() { cancelAnimationFrame(frame); unwatchUndo(); }
    };
  }

  // ---------------------------------------------------------------- Keys & macros
  function createKeys(ctx) {
    let last = null;
    let key = '';
    let dskWidgets = [];
    const upstream = Hub.createKeyControls(ctx);

    const keysRow = h('div', { class: 'keys' });
    const macrosRow = h('div', { class: 'macros' });
    const macroName = h('input', { type: 'text', maxlength: '64', placeholder: 'New macro name', 'aria-label': 'New macro name' });
    const macroDescription = h('input', { type: 'text', maxlength: '128', placeholder: 'Description (optional)', 'aria-label': 'Macro description' });
    const macroStatus = h('span', { class: 'hint', role: 'status' }, '');
    const readHistory = () => Hub.readStored('stageTrellis.macroHistory.v1', []).slice(0, 50);
    const history = h('div', { class: 'macro-history' });
    function paintHistory() {
      const items = readHistory();
      history.replaceChildren(...items.slice(0, 5).map((item) => h('span', { class: 'hint' }, new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' · ' + item.name)));
      history.hidden = items.length === 0;
    }
    function recordRun(macro) {
      const items = readHistory();
      items.unshift({ name: macro.name, index: macro.index, time: Date.now() });
      try { localStorage.setItem('stageTrellis.macroHistory.v1', JSON.stringify(items.slice(0, 50))); paintHistory(); }
      catch (_) { macroStatus.textContent = 'Macro ran, but run history could not be saved in this browser.'; }
    }
    const recordStart = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      if (!last || !last.connected) { macroStatus.textContent = 'Connect an ATEM before recording a macro.'; return; }
      if (last.macroRecorder && last.macroRecorder.isRecording) { macroStatus.textContent = 'Stop the current recording first.'; return; }
      const name = macroName.value.trim();
      if (!name) { macroStatus.textContent = 'Enter a name before recording.'; macroName.focus(); return; }
      const used = new Set((last.macros || []).map((x) => x.index));
      let slot = 0; while (slot < 100 && used.has(slot)) slot += 1;
      if (slot >= 100) { macroStatus.textContent = 'All ATEM macro slots are in use. Delete one before recording.'; return; }
      if (!window.confirm('Start recording macro “' + name + '” into ATEM slot ' + (slot + 1) + '?')) return;
      const result = await ctx.send('macroRecordStart', { index: slot, name, description: macroDescription.value.trim() });
      macroStatus.textContent = result && result.ok === false ? result.error : 'Recording macro ' + name + '. Press Stop recording when finished.';
    } }, 'Record new macro');
    const recordStop = h('button', { class: 'btn small', type: 'button', disabled: true, onclick: async () => {
      const result = await ctx.send('macroRecordStop');
      macroStatus.textContent = result && result.ok === false ? result.error : 'Macro recording stopped.';
    } }, 'Stop recording');
    const stopMacro = h('button', { class: 'btn small', type: 'button', disabled: true, onclick: async () => {
      const result = await ctx.send('macroStop');
      macroStatus.textContent = result && result.ok === false ? result.error : 'Macro playback stopped.';
    } }, 'Stop playback');
    const noKeys = h('p', { class: 'hint' }, 'This ATEM reports no downstream keyers.');
    const noMacros = h('p', { class: 'hint' }, 'No macros are recorded on this ATEM yet.');
    const body = h(
      'div',
      { class: 'switcher-body' },
      upstream.el,
      h('div', { class: 'buses' }, h('div', { class: 'label' }, 'Downstream keys'), keysRow, noKeys),
      h('div', { class: 'transition' }, h('div', { class: 'label' }, 'Macros'), macrosRow, noMacros,
        h('div', { class: 'row macro-editor' }, macroName, macroDescription, recordStart, recordStop, stopMacro), macroStatus,
        h('div', { class: 'label' }, 'Recent macro runs'), history)
    );
    const el = h('section', { class: 'panel', 'aria-label': 'Keys and macros' }, panelHead('Keys & Macros', ctx, 'keys'), body);

    function rebuild(snap) {
      keysRow.replaceChildren();
      macrosRow.replaceChildren();
      dskWidgets = snap.dsk.map((k, i) => {
        const onAir = h('button', {
          class: 'btn',
          type: 'button',
          onclick: () => {
            const turningOff = !!(last && last.dsk[i] && last.dsk[i].onAir);
            const run = () => ctx.send('dskOnAir', { index: i, onAir: !turningOff });
            if (turningOff && window.confirm('Take downstream key ' + (i + 1) + ' off air?')) run();
            else if (!turningOff) run();
          }
        });
      const auto = h('button', { class: 'btn', type: 'button', 'aria-label': 'Auto transition DSK ' + (i + 1), onclick: () => window.confirm('Run auto transition for downstream key ' + (i + 1) + '?') && ctx.send('dskAuto', { index: i }) }, 'Auto');
        keysRow.append(h('div', { class: 'key' }, onAir, auto));
        return { onAir };
      });
      noKeys.hidden = snap.dsk.length > 0;
      for (const m of snap.macros) {
        macrosRow.append(h('button', { class: 'btn', type: 'button', onclick: async () => {
          if (!window.confirm('Run ATEM macro “' + m.name + '”?')) return;
          const result = await ctx.send('macro', { index: m.index });
          if (result && result.ok === false) macroStatus.textContent = result.error;
          else { recordRun(m); macroStatus.textContent = 'Running macro ' + m.name + '.'; }
        } }, m.name), h('button', { class: 'btn small', type: 'button', title: 'Delete macro ' + m.name, 'aria-label': 'Delete macro ' + m.name, onclick: async () => {
          if (!window.confirm('Delete macro “' + m.name + '” from the ATEM?')) return;
          const result = await ctx.send('macroDelete', { index: m.index });
          macroStatus.textContent = result && result.ok === false ? result.error : 'Deleted macro ' + m.name + '.';
        } }, 'Delete'));
      }
      noMacros.hidden = snap.macros.length > 0;
    }

    function update(snap) {
      last = snap;
      const ok = !!(snap && snap.connected);
      body.toggleAttribute('inert', !ok);
      upstream.update(snap);
      if (!ok) return;
      const k = JSON.stringify([snap.dsk.length, snap.macros]);
      if (k !== key) {
        key = k;
        rebuild(snap);
      }
      dskWidgets.forEach((w, i) => {
        const on = !!(snap.dsk[i] && snap.dsk[i].onAir);
        w.onAir.textContent = 'DSK ' + (i + 1) + ' - ' + (on ? 'On air' : 'Off');
        w.onAir.classList.toggle('on-air', on);
        w.onAir.setAttribute('aria-pressed', String(on));
      });
      const recording = !!(snap.macroRecorder && snap.macroRecorder.isRecording);
      recordStart.disabled = recording;
      recordStop.disabled = !recording;
      stopMacro.disabled = !(snap.macroPlayer && snap.macroPlayer.isRunning);
    }

    paintHistory();
    const onShowImported = paintHistory;
    window.addEventListener('stagetrellis:show-imported', onShowImported);
    return { el, update, settingsChanged() {}, destroy() { window.removeEventListener('stagetrellis:show-imported', onShowImported); } };
  }

  // ---------------------------------------------------------------- Multiview
  // Presets only ever lower what was chosen. "maximum" leaves it alone.
  Hub.limitVideo = (preset, width, height, fps) => {
    const max = preset === 'balanced' ? [1920, 1080] : preset === 'efficient' ? [1280, 720] : null;
    return max ? { width: Math.min(width, max[0]), height: Math.min(height, max[1]), fps: Math.min(fps, 30) }
      : { width, height, fps };
  };

  function captureConstraints(s) {
    const [chosenW, chosenH] = s.multiview.resolution.split('x').map(Number);
    const { width: w, height: hgt, fps } = Hub.limitVideo(s.performance.preset, chosenW, chosenH, Number(s.multiview.frameRate));
    return {
      audio: false,
      video: {
        deviceId: { exact: s.multiview.captureDeviceId },
        width: { ideal: w },
        height: { ideal: hgt },
        frameRate: { ideal: fps }
      }
    };
  }

  function captureKey(s) {
    return [s.multiview.captureDeviceId, s.multiview.resolution, s.multiview.frameRate, s.performance.preset].join('|');
  }
  Hub.captureConstraints = captureConstraints;

  function createMultiview(ctx) {
    let snap = null;
    let stream = null;
    let token = 0;
    let statsTimer = null;
    let capInfo = '';
    let capKey = '';
    let boxes = [];

    const video = h('video',{class:'hdmi-feed',autoplay:true,muted:true,playsinline:true,'aria-label':'ATEM HDMI multiview'});
    video.muted = true;
    const zones = h('div',{class:'hdmi-zones'});
    const grid = h('div',{class:'hdmi-frame'},video,zones);
    video.addEventListener('resize',build);
    video.addEventListener('loadedmetadata',build);
    const gateText = h('p', { class: 'gate-text' }, '');
    const gateTitle = h('strong', { class: 'gate-title' }, '');
    const gateBtn = h('button', { class: 'btn', type: 'button' }, '');
    const gate = h('div', { class: 'mv-gate', role: 'status' }, h('span', { class: 'gate-icon', 'aria-hidden': 'true' }), gateTitle, gateText, gateBtn);
    const info = h('span', { class: 'hint' }, '');
    const hint = h('p', { class: 'hint mv-routing',role:'status' });
    const el = h('section', { class: 'panel', 'aria-label': 'Multiview' }, panelHead('Multiview', ctx, 'multiview', info), gate, grid, hint);

    const isUp = () => !!(snap && snap.connected);

    function showGate(title, text, buttonLabel, onClick) {
      gateTitle.textContent = title;
      gateText.textContent = text;
      gateBtn.textContent = buttonLabel || '';
      gateBtn.hidden = !buttonLabel;
      gateBtn.onclick = onClick || null;
      gate.hidden = false;
      grid.hidden = true;
      hint.hidden = true;
    }

    // Keep the HDMI frame intact, including the switcher's own meters and labels.
    // Only mapped input cells get a button. Unknown layouts remain view-only.
    function build() {
      const s = ctx.settings();
      const right = s.multiview.programSide === 'right';
      const count = Number(s.multiview.captureInputs);
      const wide = stream?.active && video.srcObject===stream && video.readyState>=1 &&
        Math.abs(video.videoWidth / video.videoHeight - 16/9) < 0.015;
      const direct = s.switcher.tileClickAction === 'program';
      const verb = direct ? (s.switcher.transitionOnProgram === false ? 'Cut to' : 'Switch to') : 'Preview';
      zones.replaceChildren();
      boxes = [];
      if (!wide || ![4,8].includes(count)) {
        hint.textContent = !video.videoWidth ? 'Waiting for a video frame…' : !wide
          ? 'Monitor only. Choose a 16:9 capture format to enable input controls.'
          : 'Monitor only. Use the switcher rows below to select a source.';
        return;
      }
      hint.textContent = (direct ? 'Input tiles change Program.' : 'Input tiles select Preview.') +
        ' Check the '+count+' input positions against the HDMI image before switching.';
      for (const kind of (right ? ['pvw','pgm'] : ['pgm','pvw'])) {
        const label = kind==='pgm' ? 'Program' : 'Preview';
        const el = h('div',{class:'hdmi-zone big '+kind,role:'img','aria-label':label});
        zones.append(el);
        boxes.push({el,kind});
      }
      for (let index=0;index<count;index++) {
        const id=index+1;
        const source=snap?.inputs?.find(input=>input.id===id);
        if (!source) continue;
        const name=source.longName || source.shortName || 'Input '+id;
        const hit=h('button',{class:'cam-hit',type:'button',onclick:()=>ctx.tileClick(id),
          'aria-label':verb+' '+name,title:verb+' '+name});
        const el=h('div',{class:'hdmi-zone'},hit);
        el.style.gridArea=(3+Math.floor(index/4))+' / '+(1+index%4);
        zones.append(el);
        boxes.push({el,id,hit});
      }
      zones.classList.toggle('no-tally',!s.multiview.showTally);
      paintTally();
    }

    function attachStream() {
      if (video.srcObject!==stream) {
        video.srcObject=stream;
        if (stream) video.play().catch(()=>{});
      }
    }



    function paintTally() {
      const me = snap && snap.me;
      for (const b of boxes) {
        if (b.kind === 'pgm') b.el.classList.add('pgm');
        else if (b.kind === 'pvw') b.el.classList.add('pvw');
        else {
          const program=me?.program===b.id, preview=me?.preview===b.id;
          b.el.classList.toggle('pgm',program);
          b.el.classList.toggle('pvw',preview);
          const label=b.hit.title+(program?', on Program':'')+(preview?', in Preview':'');
          if (b.hit.getAttribute('aria-label')!==label) b.hit.setAttribute('aria-label',label);
        }
      }
    }

    let captureRetry, captureLost = 0;
    function stopCapture() {
      clearTimeout(captureRetry);
      token += 1;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
        window.hub.reportStats({active:false});
      }
      video.srcObject = null;
      zones.replaceChildren();
      boxes = [];
      capInfo = '';
      info.textContent = '';
    }

    // The capture device is only opened while an ATEM is connected, so nothing (not even a webcam) is
    // ever shown as a multiview without one.
    async function startCapture() {
      stopCapture();
      const s = ctx.settings();
      capKey = captureKey(s);
      if (!isUp()) return;
      if (!s.multiview.captureDeviceId) {
        showGate('Choose your capture device', 'The ATEM is connected. Pick the capture card that is plugged into its HDMI out.', 'Open multiview settings', () => Hub.openSettings('multiview'));
        return;
      }
      const mine = token;
      try {
        const st = await navigator.mediaDevices.getUserMedia(captureConstraints(s));
        if (mine !== token || !isUp()) {
          st.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = st;
        captureLost = 0;
        st.getVideoTracks()[0].addEventListener('ended', () => {
          if (mine !== token) return;
          stopCapture();
          captureLost = Date.now();
          showGate('Capture disconnected', 'Check the HDMI capture card. Retrying automatically.', 'Retry now', startCapture);
          captureRetry = setTimeout(startCapture, 3000);
        }, { once: true });
        attachStream();
        const ts = st.getVideoTracks()[0].getSettings();
        capInfo = ts.width + 'x' + ts.height + ' @ ' + Math.round(ts.frameRate || 0) + ' fps';
        info.textContent = 'Capture: ' + capInfo;
        report();
        gate.hidden = true;
        grid.hidden = false;
        hint.hidden = false;
      } catch (err) {
        if (mine !== token) return;
        const denied = ['NotAllowedError','SecurityError'].includes(err.name);
        if (!captureLost) ctx.log('error', 'Capture failed: ' + err.message);
        if (!captureLost) captureLost = Date.now();
        const seconds = Math.floor((Date.now() - captureLost) / 1000);
        showGate('Could not open the capture device', denied ? 'Allow camera access and try again.' :
          'Unavailable for ' + seconds + 's. Check the cable or close other video apps. Retrying automatically.', 'Open multiview settings', () => Hub.openSettings('multiview'));
        if (!denied) captureRetry = setTimeout(startCapture, 3000);
      }
    }

    // Shows the right thing for the current connection state.
    function reconcile() {
      if (!isUp()) {
        stopCapture();
        showGate('No ATEM connected', 'There is no multiview to show. It appears here by itself as soon as an ATEM is connected.', 'Connection settings', () => Hub.openSettings('connection'));
        return;
      }
      if (!stream) startCapture();
    }

    function report() {
      let dropped = 0;
      let total = 0;
      const v = video;
      if (stream && v && v.getVideoPlaybackQuality) {
        const q = v.getVideoPlaybackQuality();
        dropped = q.droppedVideoFrames;
        total = q.totalVideoFrames;
      }
      window.hub.reportStats({ dropped, total, info: capInfo, active: !!stream });
    }

    function startStats() {
      clearInterval(statsTimer);
      statsTimer = setInterval(report, Number(ctx.settings().performance.readoutInterval) || 2000);
    }

    function onVisibility() {
      if (document.hidden) {
        if (ctx.settings().performance.pauseWhenHidden) stopCapture();
      } else if (!stream && isUp()) {
        startCapture();
      }
    }
    document.addEventListener('visibilitychange', onVisibility);

    build();
    reconcile();
    startStats();

    return {
      el,
      update(s) {
        const wasUp = isUp();
        const before = JSON.stringify(snap?.inputs?.filter(input=>input.id>=1 && input.id<=8));
        snap = s;
        const after = JSON.stringify(snap?.inputs?.filter(input=>input.id>=1 && input.id<=8));
        if (before !== after) build();
        else paintTally();
        if (wasUp !== isUp()) reconcile();
      },
      settingsChanged(s) {
        build();
        if (captureKey(s) !== capKey) {
          stopCapture();
          reconcile();
        }
        startStats();
      },
      destroy() {
        stopCapture();
        clearInterval(statsTimer);
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }

  // Multiview built from the cameras themselves: Program + Preview on top, then one box per input.
  // The Program window plays the virtual switcher's transitions (mix, dip, wipe, push) for real.
  function createCameraMultiview(ctx) {
    const title = Hub.titleOverlay();
    let snap = null;
    let boxes = [];
    let pgmBox = null;
    let pvwBox = null;
    let layers = [];
    let base = 0; // which of the two Program layers is currently "on air"
    let raf = 0;
    const grid = h('div', { class: 'cmv-grid' });
    const hint = h('p', { class: 'hint mv-routing' });
    const el = h('section', { class: 'panel', 'aria-label': 'Multiview' }, panelHead('Multiview', ctx, 'multiview'), grid, hint);

    const camFor = (id) => (id ? Hub.cams.list().find((c) => c.atemInput === id) || null : null);
    // What input N shows: a camera, or (for the STILL button) the picture chosen in Settings > Stills.
    function srcFor(id) {
      if (id === Hub.STILL_VIRTUAL) {
        const s = Hub.activeStill();
        return s ? { key: 'still|' + s.id, still: s.url, name: s.name } : null;
      }
      const c = camFor(id);
      return c ? { key: c.id + '|' + c.deviceId, cam: c, name: c.name } : null;
    }

    function makeLayer() {
      const video = h('video', { class: 'cam-video', muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true' });
      video.muted = true;
      const msg = h('div', { class: 'cam-msg' });
      const img = h('img', { class: 'cmv-still', alt: '', hidden: true });
      return { el: h('div', { class: 'cmv-layer' }, video, img, msg), video, img, msg, camId: null, lease: null, set: false };
    }

    function setLayer(l, src, emptyText) {
      const id = src ? src.key : '';
      if (l.set && l.camId === id) {
        if (!src) l.msg.textContent = emptyText;
        return;
      }
      l.set = true;
      l.camId = id;
      if (l.lease) l.lease.release();
      l.lease = null;
      l.img.hidden = !(src && src.still);
      l.video.hidden = !!(src && src.still);
      if (src && src.still) {
        l.video.srcObject = null;
        l.img.src = src.still;
        l.msg.hidden = true;
        return;
      }
      if (!src) {
        l.msg.textContent = emptyText;
        l.msg.hidden = false;
        l.video.srcObject = null;
        return;
      }
      l.msg.hidden = true;
      l.lease = Hub.attachCamera(l.video, src.cam, (t) => {
        l.msg.textContent = t;
        l.msg.hidden = !t;
      });
    }

    function makeBox(title, o) {
      const layer = makeLayer();
      const tag = h('span', { class: 'cmv-tag' }, title);
      const name = h('span', { class: 'cam-label' });
      const hit = o.onClick ? h('button', { class: 'cam-hit', type: 'button', onclick: o.onClick, 'aria-label': o.aria }) : null;
      const box = h('div', { class: 'cmv-box ' + (o.cls || '') }, layer.el, hit, tag, name);
      if (o.span) box.style.gridColumn = 'span ' + o.span;
      return { el: box, layer, name, hit, action:o.aria };
    }

    // Rebuilding restarts every camera, which blanks Program, so only do it for settings the tiles are built from.
    const buildKey = (s) => JSON.stringify([s.multiview.boxCount, s.multiview.programSide, s.switcher.tileClickAction, Hub.cameraStreamOptions()]);
    let builtKey = '';

    function build() {
      builtKey = buildKey(ctx.settings());
      stopLoop();
      allLayers().forEach((l) => l.lease && l.lease.release());
      boxes = [];
      const n = Math.max(1, Math.min(8, Number(ctx.settings().multiview.boxCount) || 4));
      const cols = n <= 2 ? 2 : n === 3 ? 6 : 4;
      const span = n <= 4 ? cols / n : 1;
      grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
      grid.style.setProperty('--mv-ratio',String((16/9) / (0.5 + Math.ceil(n/4)*span/cols)));
      grid.replaceChildren();
      pgmBox = makeBox('PROGRAM', { span: cols / 2, cls: 'big' });
      pvwBox = makeBox('PREVIEW', { span: cols / 2, cls: 'big' });
      // Program is drawn from two stacked layers so one can be faded or slid over the other.
      const second = makeLayer();
      layers = [pgmBox.layer, second];
      pgmBox.el.insertBefore(second.el, pgmBox.layer.el.nextSibling);
      pgmBox.dip = h('div', { class: 'cmv-dip' });
      pgmBox.blk = h('div', { class: 'cmv-dip' });
      pgmBox.el.insertBefore(pgmBox.dip, second.el.nextSibling);
      pgmBox.el.insertBefore(pgmBox.blk, pgmBox.dip.nextSibling);
      pgmBox.el.insertBefore(title.canvas, pgmBox.blk);
      base = 0;
      const side = ctx.settings().multiview.programSide;
      const direct = ctx.settings().switcher.tileClickAction === 'program';
      hint.textContent = (direct ? 'Input tiles change Program.' : 'Input tiles select Preview.')+' Assign cameras in Settings > Multiview.';
      grid.append(...(side === 'right' ? [pvwBox.el, pgmBox.el] : [pgmBox.el, pvwBox.el]));
      for (let i = 1; i <= n; i++) {
        const b = makeBox(String(i), { span, onClick: () => ctx.tileClick(i), aria: (direct ? 'Program input ' : 'Preview input ') + i });
        b.id = i;
        boxes.push(b);
        grid.append(b.el);
      }
      paint();
    }

    function allLayers() {
      return boxes.map((b) => b.layer).concat(layers, [pvwBox && pvwBox.layer]).filter(Boolean);
    }

    function reset(l) {
      const s = l.el.style;
      s.opacity = '';
      s.transform = '';
      s.clipPath = '';
      s.zIndex = '';
      s.visibility = '';
    }

    // Draw one frame of the transition (or the idle state).
    function drawProgram() {
      const t = snap && snap.virtual ? Hub.virtual.transition() : null;
      const a = layers[base];
      const b = layers[1 - base];
      layers.forEach(reset);
      pgmBox.dip.style.opacity = '0';
      if (!t) {
        b.el.style.opacity = '0'; // loaded and ready, but not on air
        b.el.style.zIndex = '0';
        a.el.style.zIndex = '1';
      } else {
        const p = t.p;
        a.el.style.zIndex = '1';
        b.el.style.zIndex = '2';
        if (t.style === 0) b.el.style.opacity = String(p);
        else if (t.style === 1) {
          // dip to black: the old picture fades out, then the new one fades in
          b.el.style.opacity = p < 0.5 ? '0' : '1';
          a.el.style.opacity = p < 0.5 ? '1' : '0';
          pgmBox.dip.style.opacity = String(p < 0.5 ? p * 2 : (1 - p) * 2);
        } else if (t.style === 2) b.el.style.clipPath = 'inset(0 ' + (1 - p) * 100 + '% 0 0)';
        else {
          a.el.style.transform = 'translateX(' + -p * 100 + '%)';
          b.el.style.transform = 'translateX(' + (1 - p) * 100 + '%)';
        }
      }
      pgmBox.blk.style.opacity = String(snap && snap.virtual ? Hub.virtual.fadeToBlack() : 0);
    }

    function loop() {
      drawProgram();
      raf = Hub.virtual.animating() ? requestAnimationFrame(loop) : 0;
    }
    function stopLoop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    function paint() {
      if (!pgmBox) return;
      const ok = !!(snap && snap.connected && snap.me);
      const tally = !!ctx.settings().multiview.showTally;
      const pId = ok ? snap.me.program : 0;
      const vId = ok ? snap.me.preview : 0;
      const t = ok && snap.me.inTransition ? Hub.virtual.transition() : null;
      const empty = (id, what) => (id === Hub.STILL_VIRTUAL ? 'No still uploaded. Add one in Settings > Stills' : id ? 'No camera assigned to input ' + id : what + ' is black');

      // Keep the on-air layer showing "from"/program and the other layer ready with "to"/preview.
      const wantBase = t ? t.from : pId;
      const wantOther = t ? t.to : vId;
      const idOf = (l) => l.camId;
      const keyOf = (id) => {
        const s = srcFor(id);
        return s ? s.key : '';
      };
      if (layers[1 - base].set && idOf(layers[1 - base]) === keyOf(wantBase) && idOf(layers[base]) !== keyOf(wantBase)) base = 1 - base;
      setLayer(layers[base], srcFor(wantBase), empty(wantBase, 'Program'));
      setLayer(layers[1 - base], srcFor(wantOther), empty(wantOther, 'Preview'));
      setLayer(pvwBox.layer, srcFor(vId), empty(vId, 'Preview'));
      const pc = srcFor(pId);
      const vc = srcFor(vId);
      const labels = ctx.settings().video.showLabels;
      pgmBox.name.textContent = labels && pc ? pc.name : '';
      pvwBox.name.textContent = labels && vc ? vc.name : '';
      pgmBox.el.classList.toggle('pgm', tally && ok);
      pvwBox.el.classList.toggle('pvw', tally && ok);
      for (const b of boxes) {
        const c = srcFor(b.id);
        setLayer(b.layer, c, 'No camera assigned');
        const input=ok && snap.inputs?.find(input=>input.id===b.id);
        b.hit.disabled=!input;
        const sourceName=c?.name || input?.longName;
        const label=b.action+(sourceName?', '+sourceName:'')+(!input?', unavailable':'')+
          (pId===b.id?', on Program':'')+(vId===b.id?', in Preview':'');
        if (b.hit.getAttribute('aria-label')!==label) b.hit.setAttribute('aria-label',label);
        b.name.textContent = labels && c ? c.name : '';
        b.el.classList.toggle('pgm', tally && ok && pId === b.id);
        b.el.classList.toggle('pvw', tally && ok && vId === b.id && pId !== b.id);
      }
      drawProgram();
      if (!raf && ok && Hub.virtual.animating()) raf = requestAnimationFrame(loop);
    }

    const redo = () => {
      allLayers().forEach((l) => (l.set = false));
      paint();
    };
    const off = Hub.cams.onList(redo);
    const offStills = Hub.onStills(redo);
    build();

    return {
      el,
      update(s) {
        snap = s;
        paint();
      },
      settingsChanged(s) {
        if (buildKey(s) !== builtKey) build();
        else paint();
      },
      destroy() {
        off();
        offStills();
        title.destroy();
        stopLoop();
        allLayers().forEach((l) => l.lease && l.lease.release());
      }
    };
  }

  // One panel that can be either kind, so switching the mode in Settings takes effect straight away.
  function createMultiviewPanel(ctx) {
    const modeOf = () => ctx.settings().multiview.mode || 'capture';
    const make = () => (modeOf() === 'cameras' ? createCameraMultiview(ctx) : createMultiview(ctx));
    const host = h('div', { class: 'mv-host' });
    let mode = modeOf();
    let inner = make();
    let snap = null;
    host.append(inner.el);
    return {
      el: host,
      update(s) {
        snap = s;
        inner.update(s);
      },
      settingsChanged(s) {
        if (modeOf() !== mode) {
          inner.destroy();
          mode = modeOf();
          inner = make();
          host.replaceChildren(inner.el);
          if (snap) inner.update(snap);
        } else inner.settingsChanged(s);
      },
      destroy() {
        inner.destroy();
      }
    };
  }

  // ---------------------------------------------------------------- Audio
  const DB_MIN = -60;
  const DB_MAX = 6;
  const DB_MARKS = [-60, -40, -20, -10, 0, 6];
  const AUDIO_MIXES_KEY = 'stageTrellis.audioMixes.v1';

  const readAudioMixes = () => Hub.readStored(AUDIO_MIXES_KEY, {});
  const readAudioChannelPrefs = () => Hub.readStored('stageTrellis.audioChannels.v1', {});
  function readAudioFollow() {
    const value = Hub.readStored('stageTrellis.audioFollow.v1', {});
    return { enabled: !!value.enabled, bus: value.bus === 'preview' ? 'preview' : 'program', inputs: value.inputs && typeof value.inputs === 'object' && !Array.isArray(value.inputs) ? value.inputs : {} };
  }

  // Pressing a fader without moving it never fires change, so the release has to end the drag.
  function onRelease(slider, done) {
    slider.addEventListener('pointerup', done);
    slider.addEventListener('pointercancel', done);
  }

  function dbText(db) {
    return (db > 0 ? '+' : '') + db.toFixed(1) + ' dB';
  }

  Hub.validAudioMix = (profile,snap) => {
    const min = snap.audioMixer === 'Fairlight' ? -100 : DB_MIN;
    const gain = value => Number.isFinite(value) && value>=min && value<=DB_MAX;
    return Array.isArray(profile?.channels) && profile.channels.length>0 &&
      (profile.masterGain == null || (gain(profile.masterGain) && Number.isFinite(snap.audioMasterGain))) &&
      profile.channels.every(saved=>{
        const c=snap.audio?.find(channel=>channel.id===saved?.id);
        return c && gain(saved.gain) && (c.supportedMixOptions || [0,1,2]).includes(saved.mixOption);
      });
  };

  function createAudio(ctx) {
    let last = null;
    let levels = null;
    let key = '';
    let widgets = [];

    const list = h('div', { class: 'audio-list' });
    const empty = h('p', { class: 'hint' }, 'No audio channels reported yet.');
    const note = h('div', { class: 'note' }, 'Not connected to the ATEM.');
    const hint = h('p', { class: 'hint' });
    const masterSlider = h('input', { class: 'fader', type: 'range', min: DB_MIN, max: DB_MAX, step: 0.5, 'aria-label': 'Master audio level' });
    const masterValue = h('span', { class: 'ch-db' }, '0.0 dB');
    let masterDragging = false;
    let masterTimer = null;
    masterSlider.addEventListener('pointerdown', () => { masterDragging = true; });
    onRelease(masterSlider, () => { masterDragging = false; });
    masterSlider.addEventListener('input', () => { masterValue.textContent = dbText(Number(masterSlider.value)); });
    masterSlider.addEventListener('change', async () => {
      clearTimeout(masterTimer); masterTimer = null;
      masterDragging = true; // hold the new level until the ATEM answers
      const result = await ctx.send('audioMasterGain', { gain: Number(masterSlider.value) });
      if (!result || result.ok === false) mixStatus.textContent = result && result.error || 'Could not set the master level.';
      masterDragging = false;
    });
    const masterFill = [h('i', { class: 'meter-fill' }), h('i', { class: 'meter-fill' })];
    const masterPeak = [h('i', { class: 'meter-peak' }), h('i', { class: 'meter-peak' })];
    const masterMeter = h('div', { class: 'audio-meter master-meter', role: 'img', 'aria-label': 'Master audio level unavailable' }, ...masterFill.map((fill, i) => h('span', { class: 'meter-track' }, fill, masterPeak[i])));
    const masterClip = h('span',{class:'clip-indicator',role:'img','aria-label':'No master clipping'},'CLIP');
    masterMeter.append(masterClip);
    const masterSection = h('div', { class: 'master-audio' }, h('strong', null, 'Master'), masterSlider, masterValue, masterMeter);
    const mixSelect = h('select', { 'aria-label': 'Saved audio mix' }, h('option', { value: '' }, 'Choose saved mix'));
    const mixStatus = h('span', { class: 'hint', role: 'status' }, '');
    let follow = readAudioFollow();
    let lastFollowSource = null;
    let resyncFollow = true; // opening the panel is not a source change, so keep the levels already set
    let followToken = 0;
    const cancelFollow = () => { followToken += 1; };
    window.addEventListener('stagetrellis:scene-mix', cancelFollow);
    const followEnabled = h('input', { type: 'checkbox', 'aria-label': 'Enable audio follow' });
    followEnabled.checked = follow.enabled;
    const followBus = h('select', { 'aria-label': 'Audio follows Program or Preview' }, h('option', { value: 'program' }, 'Program changes'), h('option', { value: 'preview' }, 'Preview changes'));
    followBus.value = follow.bus;
    const followSource = h('select', { 'aria-label': 'Video input for audio follow' }, h('option', { value: '' }, 'Choose input'));
    const followMix = h('select', { 'aria-label': 'Audio profile for video input' }, h('option', { value: '' }, 'Choose audio mix'));
    const followStatus = h('span', { class: 'hint', role: 'status' }, follow.enabled ? 'Audio follow enabled for ' + follow.bus + '.' : 'Audio follow is off.');
    const saveFollow = h('button', { class: 'btn small', type: 'button', onclick: () => {
      if (!followSource.value || !followMix.value) { followStatus.textContent = 'Choose an input and a saved mix.'; return; }
      follow.inputs[String(Number(followSource.value))] = followMix.value;
      saveFollowConfig();
      lastFollowSource = null;
      paintFollowInputs(last);
      update(last);
      followStatus.textContent = 'Audio mix assigned to this input.';
    } }, 'Assign mix');
    const clearFollow = h('button', { class: 'btn small', type: 'button', onclick: () => {
      if (!followSource.value) return;
      delete follow.inputs[String(Number(followSource.value))];
      saveFollowConfig(); paintFollowInputs(last); followStatus.textContent = 'Audio assignment cleared.';
    } }, 'Clear');
    followEnabled.addEventListener('change', () => {
      follow.enabled = followEnabled.checked; saveFollowConfig(); lastFollowSource = null;
      followStatus.textContent = follow.enabled ? 'Audio follow enabled for ' + follow.bus + '.' : 'Audio follow is off.';
      update(last);
    });
    followBus.addEventListener('change', () => {
      follow.bus = followBus.value; saveFollowConfig(); lastFollowSource = null;
      followStatus.textContent = 'Audio follow listens to ' + follow.bus + ' changes.'; update(last);
    });
    function saveFollowConfig() {
      try { localStorage.setItem('stageTrellis.audioFollow.v1', JSON.stringify(follow)); }
      catch (_) { followStatus.textContent = 'Could not save audio follow settings in this browser.'; }
    }
    function paintFollowProfiles() {
      const selected = followMix.value;
      followMix.replaceChildren(h('option', { value: '' }, 'Choose audio mix'));
      Object.keys(readAudioMixes()).sort((a, b) => a.localeCompare(b)).forEach((name) => followMix.append(h('option', { value: name }, name)));
      if (Object.prototype.hasOwnProperty.call(readAudioMixes(), selected)) followMix.value = selected;
    }
    function paintFollowInputs(snap) {
      const selected = followSource.value;
      followSource.replaceChildren(h('option', { value: '' }, 'Choose input'));
      (snap && snap.inputs || []).forEach((input) => followSource.append(h('option', { value: String(input.id) }, input.id + ' — ' + (input.longName || input.shortName || 'Input'))));
      if (selected && (snap && snap.inputs || []).some((input) => String(input.id) === selected)) followSource.value = selected;
      else if (snap && snap.me) followSource.value = String(snap.me[follow.bus]);
    }
    const mixSave = h('button', { class: 'btn small', type: 'button', onclick: () => {
      if (!last || !last.connected) { mixStatus.textContent = 'Connect an ATEM before saving a mix.'; return; }
      const name = window.prompt('Name this audio mix (for example, Worship or Sermon):');
      if (!name || !name.trim()) return;
      const mixes = readAudioMixes();
      mixes[name.trim().slice(0, 40)] = { masterGain: last.audioMasterGain, channels: last.audio.map((c) => ({ id: c.id, gain: c.gain, mixOption: c.mixOption })) };
      try { localStorage.setItem(AUDIO_MIXES_KEY, JSON.stringify(mixes)); paintMixes(); mixSelect.value = name.trim().slice(0, 40); mixStatus.textContent = 'Mix saved.'; }
      catch (_) { mixStatus.textContent = 'Could not save this mix in the browser.'; }
    } }, 'Save current mix');
    async function applyAudioProfile(profile, token) {
      if (!profile || !Array.isArray(profile.channels)) throw new Error('The saved audio mix is invalid');
      if (!last || !last.connected) throw new Error('Connect an ATEM before applying an audio mix');
      if (!Hub.validAudioMix(profile,last)) throw Error('The mix contains unavailable channels, modes or levels. Check your mixer configuration.');
      const signal = Hub.switchSignal();
      const current = () => {
        signal.throwIfAborted();
        return token === undefined || token === followToken;
      };
      if (!current()) return false;
      if (Number.isFinite(profile.masterGain)) {
        const result = await ctx.send('audioMasterGain', { gain: profile.masterGain });
        if (!result || result.ok === false) throw new Error(result && result.error || 'Could not set the master level');
      }
      for (const saved of profile.channels) {
        if (!current()) return false;
        if (!last.audio.some((c) => c.id === saved.id)) throw Error('The mixer changed during recall');
        const gain = await ctx.send('audioGain', { id: saved.id, gain: saved.gain });
        if (!gain || gain.ok === false) throw new Error(gain && gain.error || 'Could not set a channel level');
        if (!current()) return false;
        const mix = await ctx.send('audioMix', { id: saved.id, mixOption: saved.mixOption });
        if (!mix || mix.ok === false) throw new Error(mix && mix.error || 'Could not set a channel mix');
      }
      return current();
    }
    const mixApply = h('button', { class: 'btn small accent', type: 'button', onclick: async () => {
      const profile = readAudioMixes()[mixSelect.value];
      if (!profile || !Array.isArray(profile.channels)) { mixStatus.textContent = 'Choose a saved mix first.'; return; }
      if (!last || !last.connected) { mixStatus.textContent = 'Connect an ATEM before applying a mix.'; return; }
      mixApply.disabled = true;
      try {
        await applyAudioProfile(profile);
        mixStatus.textContent = 'Mix applied.';
      } catch (err) { mixStatus.textContent = 'Could not apply mix: ' + err.message; }
      finally { mixApply.disabled = false; }
    } }, 'Apply mix');
    function paintMixes() {
      mixSelect.replaceChildren(h('option', { value: '' }, 'Choose saved mix'));
      Object.keys(readAudioMixes()).sort((a, b) => a.localeCompare(b)).forEach((name) => mixSelect.append(h('option', { value: name }, name)));
      paintFollowProfiles();
    }
    paintMixes();
    const followTools = h('div', { class: 'audio-follow' },
      h('div', { class: 'row' }, h('label', { class: 'check' }, followEnabled, 'Auto-follow mix on'), followBus, followStatus),
      h('div', { class: 'row' }, followSource, followMix, saveFollow, clearFollow));
    const el = h('section', { class: 'panel', 'aria-label': 'Audio' }, panelHead('Audio', ctx, 'audio'), note, masterSection, h('div', { class: 'row audio-mix-tools' }, mixSelect, mixSave, mixApply, mixStatus), followTools, list, empty, hint);

    function rebuild(channels) {
      widgets.forEach(w=>w.cancel());
      list.replaceChildren();
      widgets = channels.map((c) => {
        const prefs = readAudioChannelPrefs()[String(c.id)] || {};
        const displayName = typeof prefs.name === 'string' && prefs.name.trim() ? prefs.name.trim() : c.name;
        const color = typeof prefs.color === 'string' && /^#[\da-f]{6}$/i.test(prefs.color) ? prefs.color : '#2ea8ff';
        const label = h('span', { class: 'ch-db' }, '');
        const minimum = last.audioMixer === 'Fairlight' ? -100 : DB_MIN;
        const slider = h('input', {
          class: 'fader',
          type: 'range',
          min: minimum,
          max: DB_MAX,
          step: 0.5,
          'aria-label': c.name + ' level'
        });
        let dragging = false;
        let sendTimer = null;
        const push = () => ctx.send('audioGain', { id: c.id, gain: Number(slider.value) });
        slider.addEventListener('pointerdown', () => (dragging = true));
        onRelease(slider, () => (dragging = false));
        slider.addEventListener('input', () => {
          label.textContent = dbText(Number(slider.value));
          if (!sendTimer) {
            const signal = Hub.switchSignal();
            sendTimer = setTimeout(() => {
              sendTimer = null;
              if (!signal.aborted) push();
            }, 60);
          }
        });
        slider.addEventListener('change', () => {
          clearTimeout(sendTimer);
          sendTimer = null;
          push();
          dragging = false;
        });
        slider.addEventListener('dblclick', () => {
          slider.value = 0;
          label.textContent = dbText(0);
          push();
        });
        const mute = h('button', { class: 'btn small', type: 'button' }, 'Mute');
        const solo = h('button', { class:'btn small', type:'button', 'aria-label':'Solo ' + displayName + ' in monitor',
          onclick: async () => {
            const monitor = last?.monitor;
            if (!monitor) return;
            const result = await ctx.send('audioSolo', { id:c.id, solo:!(monitor.solo && monitor.source === c.id) });
            if (!result?.ok) mixStatus.textContent = result?.error || 'Monitor solo failed';
          } }, 'Solo');
        let restoreMix = 1;
        mute.addEventListener('click', () => {
          const entry = last && last.audio.find((x) => x.id === c.id);
          const isOn = entry ? entry.mixOption !== 0 : true;
          if (isOn) restoreMix = entry?.mixOption === 2 ? 2 : 1;
          ctx.send('audioMix', { id: c.id, mixOption: isOn ? 0 : restoreMix });
        });

        const scale = h('div', { class: 'ch-scale', 'aria-hidden': 'true' });
        for (const m of DB_MARKS) {
          const s = h('span', { style: 'left:' + ((m - minimum) / (DB_MAX - minimum)) * 100 + '%' }, m > 0 ? '+' + m : String(m));
          scale.append(s);
        }
        const meterFill = [h('i', { class: 'meter-fill' }), h('i', { class: 'meter-fill' })];
        const meterPeak = [h('i', { class: 'meter-peak' }), h('i', { class: 'meter-peak' })];
        const tracks = meterFill.map((fill, i) => h('span', { class: 'meter-track', 'aria-hidden': 'true' }, fill, meterPeak[i]));
        const clip = h('span', { class: 'clip-indicator', role: 'img', 'aria-label': 'No audio clipping' }, 'CLIP');
        const meter = h('div', { class: 'audio-meter', role: 'img', 'aria-label': displayName + ' audio level unavailable' }, ...tracks, clip);
        meterFill.forEach((fill) => fill.style.setProperty('--channel-color', color));
        const live = h('span', { class: 'audio-live', hidden: true }, h('i', { 'aria-hidden': 'true' }), 'LIVE');
        const colorInput = h('input', { class: 'channel-color', type: 'color', value: color, 'aria-label': displayName + ' meter color' });
        colorInput.addEventListener('change', () => {
          const saved = readAudioChannelPrefs();
          saved[String(c.id)] = { ...(saved[String(c.id)] || {}), color: colorInput.value };
          try { localStorage.setItem('stageTrellis.audioChannels.v1', JSON.stringify(saved)); key = ''; update(last); }
          catch (_) { mixStatus.textContent = 'Could not save the channel color in this browser.'; }
        });
        const rename = h('button', { class: 'btn small', type: 'button', 'aria-label': 'Rename ' + c.name, onclick: () => {
          const name = window.prompt('Channel label:', displayName);
          if (name === null) return;
          const saved = readAudioChannelPrefs();
          saved[String(c.id)] = { ...(saved[String(c.id)] || {}), name: name.trim().slice(0, 32) };
          try { localStorage.setItem('stageTrellis.audioChannels.v1', JSON.stringify(saved)); key = ''; update(last); }
          catch (_) { mixStatus.textContent = 'Could not save the channel label in this browser.'; }
        } }, 'Label');
        const actions = h('span', { class: 'ch-actions' }, rename, colorInput, solo, mute);
        list.append(h('div', { class: 'ch' }, h('span', { class: 'ch-title' }, h('span', { class: 'channel-color-dot', style: 'background:' + color, 'aria-hidden': 'true' }), h('span', { class: 'ch-name', title: displayName }, displayName), live), h('div', { class: 'ch-rail' }, slider, scale), label, actions, meter));
        return { id: c.id, slider, label, mute, solo, meter, meterFill, meterPeak, clip, live, isDragging: () => dragging,
          cancel:()=>{clearTimeout(sendTimer);sendTimer=null;dragging=false;} };
      });
    }

    function update(snap) {
      last = snap;
      const ok = !!(snap && snap.connected);
      note.hidden = ok;
      list.toggleAttribute('inert', !ok);
      const channels = ok ? snap.audio || [] : [];
      empty.hidden = !ok || channels.length > 0;
      masterSlider.disabled = !ok || !Number.isFinite(snap.audioMasterGain);
      if (!ok) {
        widgets.forEach(w=>w.cancel());
        resyncFollow = true; followToken += 1; levels=null; list.hidden=true; masterSection.hidden=true; masterDragging=false; return;
      }
      list.hidden=false;
      masterSection.hidden = masterSlider.disabled && !levels?.master;
      const description = (snap.audioMixer || 'Classic ATEM') + ' · Stereo RMS estimate and peak hold. Double-click a channel fader to reset to 0 dB.';
      if (hint.textContent!==description) hint.textContent=description;

      paintFollowInputs(snap);
      const followSourceId = snap.me && snap.me[follow.bus];
      if (resyncFollow || Hub.sceneMixActive?.() || !follow.enabled || Hub.accessRole !== 'controller') {
        resyncFollow = false;
        followToken += 1;
        lastFollowSource = followSourceId == null ? null : String(followSourceId);
      } else if (followSourceId !== undefined && followSourceId !== null) {
        const sourceKey = String(followSourceId);
        if (sourceKey !== lastFollowSource) {
          lastFollowSource = sourceKey;
          const mixName = follow.inputs[sourceKey];
          const profile = mixName && readAudioMixes()[mixName];
          const token = ++followToken;
          if (profile) {
            followStatus.textContent = 'Applying ' + mixName + ' for input ' + sourceKey + '…';
            applyAudioProfile(profile, token).then((applied) => {
              if (applied && token === followToken) followStatus.textContent = 'Following ' + follow.bus + ' · ' + mixName + ' on input ' + sourceKey + '.';
            }).catch((err) => { if (token === followToken) followStatus.textContent = 'Auto-follow failed: ' + err.message; });
          } else followStatus.textContent = 'No audio mix assigned to ' + follow.bus + ' input ' + sourceKey + '.';
        }
      }

      if (!masterDragging && Number.isFinite(snap.audioMasterGain)) {
        masterSlider.min = snap.audioMixer === 'Fairlight' ? -100 : DB_MIN;
        masterSlider.value = snap.audioMasterGain;
        masterValue.textContent = dbText(snap.audioMasterGain);
      }
      const k = JSON.stringify(channels.map((c) => [c.id, c.name]));
      if (k !== key) {
        key = k;
        rebuild(channels);
      }
      paintAudio(snap,false);
    }

    function paintAudio(snap,metersOnly) {
      if (!snap?.connected) return;
      const channels = snap.audio || [];
      masterSection.hidden = masterSlider.disabled && !levels?.master;
      const masterSample = levels && levels.master;
      const clipping = !!masterSample && (masterSample[2]>=32600 || masterSample[3]>=32600);
      masterClip.classList.toggle('clipping',clipping);
      masterClip.setAttribute('aria-label',clipping?'Master clipping detected':'No master clipping');
      const masterRms = levels && levels.rms && levels.rms.master || [0, 0];
      if (masterSample) {
        const values = masterSample.map((n) => Math.max(0, Math.min(32767, Number(n) || 0)));
        masterFill.forEach((fill, i) => { fill.style.height = (Math.max(0, Math.min(1, Number(masterRms[i]) || 0)) * 100).toFixed(1) + '%'; });
        masterPeak.forEach((mark, i) => { mark.style.bottom = ((values[i + 2] / 32767) * 100).toFixed(1) + '%'; });
        masterMeter.setAttribute('aria-label', 'Master live stereo RMS level with peak hold');
      } else {
        masterFill.forEach((fill) => { fill.style.height = '0%'; });
        masterPeak.forEach((mark) => { mark.style.bottom = '0%'; });
        masterMeter.setAttribute('aria-label', 'Master audio level unavailable');
      }

      for (const w of widgets) {
        const c = channels.find((x) => x.id === w.id);
        if (!c) continue;
        if (!metersOnly) paintControls(w,c,snap);
        paintChannelMeter(w,c);
      }
    }
    function paintControls(w,c,snap) {
        const muted = c.mixOption === 0;
        w.solo.hidden = !snap.monitor;
        const soloed = !!snap.monitor?.solo && snap.monitor.source === w.id;
        w.solo.setAttribute('aria-pressed', String(soloed));
        w.solo.classList.toggle('active', soloed);
        if (!w.isDragging()) {
          w.slider.value = c.gain;
          w.label.textContent = dbText(c.gain);
        }
        w.slider.classList.toggle('muted', muted);
        w.mute.classList.toggle('on-air', muted);
        w.mute.disabled = !!c.supportedMixOptions && !c.supportedMixOptions.includes(muted ? 1 : 0);
        w.mute.textContent = muted ? 'Muted' : c.mixOption === 2 ? 'AFV' : 'Mute';
        w.mute.setAttribute('aria-pressed', String(muted));
    }
    function paintChannelMeter(w,c) {
        const sample = levels && levels.inputs && levels.inputs[String(w.id)];
        if (sample) {
          const values = sample.map((n) => Math.max(0, Math.min(32767, Number(n) || 0)));
          const rms = levels.rms && levels.rms[String(w.id)] || [0, 0];
          const clipNow = values[2] >= 32600 || values[3] >= 32600;
          w.live.hidden = c.mixOption === 0 || Math.max(Number(rms[0]) || 0, Number(rms[1]) || 0) < 0.012;
          w.meterFill.forEach((fill, i) => { fill.style.height = (Math.max(0, Math.min(1, Number(rms[i]) || 0)) * 100).toFixed(1) + '%'; });
          w.meterPeak.forEach((mark, i) => { mark.style.bottom = ((values[i + 2] / 32767) * 100).toFixed(1) + '%'; });
          w.clip.classList.toggle('clipping', clipNow);
          w.clip.setAttribute('aria-label', clipNow ? 'Audio clipping detected' : 'No audio clipping');
          w.meter.setAttribute('aria-label', c.name + ' live stereo RMS level with peak hold');
        } else {
          w.live.hidden = true;
          w.meterFill.forEach((fill) => { fill.style.height = '0%'; });
          w.meterPeak.forEach((mark) => { mark.style.bottom = '0%'; });
          w.clip.classList.remove('clipping');
          w.clip.setAttribute('aria-label','Audio clipping unavailable');
          w.meter.setAttribute('aria-label', c.name + ' audio level unavailable');
        }
    }

    const onShowImported = () => {
      follow = readAudioFollow(); followEnabled.checked = follow.enabled; followBus.value = follow.bus;
      const active = last && last.me && last.me[follow.bus]; lastFollowSource = active == null ? null : String(active);
      paintMixes(); key = ''; update(last);
    };
    window.addEventListener('stagetrellis:show-imported', onShowImported);
    return { el, update, audioLevels(value) { levels = value; paintAudio(last,true); }, settingsChanged() {}, destroy() {
      widgets.forEach(w=>w.cancel());
      cancelFollow();
      window.removeEventListener('stagetrellis:scene-mix', cancelFollow);
      window.removeEventListener('stagetrellis:show-imported', onShowImported);
    } };
  }

  // ---------------------------------------------------------------- Activity log
  function createLog(ctx) {
    const list = h('ul', { class: 'log-list', 'aria-live': 'polite' });
    const status = h('span', { class: 'hint', role: 'status' }, '');
    const copyBtn = h('button', { class: 'btn small', type: 'button', onclick: copyAll }, 'Copy log');
    const el = h('section', { class: 'panel', 'aria-label': 'Activity log' }, panelHead('Activity log', ctx, 'log', [status, copyBtn]), list);

    async function copyAll() {
      const text = (Hub.logs || []).map((e) => new Date(e.time).toLocaleString() + '  [' + e.level + ']  ' + e.message).join('\n');
      let done = false;
      try {
        await navigator.clipboard.writeText(text);
        done = true;
      } catch (e) {
        const ta = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;left:-9999px;top:0' });
        ta.value = text;
        document.body.append(ta);
        ta.select();
        try {
          done = document.execCommand('copy');
        } catch (err) {
          done = false;
        }
        ta.remove();
      }
      status.textContent = done ? 'Copied ' + (Hub.logs || []).length + ' lines' : 'Copy was blocked. Select the text and press Ctrl+C instead.';
      setTimeout(() => (status.textContent = ''), 3000);
    }

    function add(entry) {
      const time = new Date(entry.time).toLocaleTimeString();
      list.append(h('li', { class: entry.level }, h('span', { class: 't' }, time), entry.message));
      while (list.children.length > 200) list.firstChild.remove();
      list.scrollTop = list.scrollHeight;
    }
    (Hub.logs || []).forEach(add);

    return { el, update() {}, settingsChanged() {}, add, destroy() {} };
  }

  Hub.panelFactories = {
    multiview: createMultiviewPanel,
    switcher: createSwitcher,
    keys: createKeys,
    audio: createAudio,
    log: createLog
  };
  Hub.panelTitles = { multiview: 'Multiview', switcher: 'Switcher', keys: 'Keys & Macros', audio: 'Audio', log: 'Activity log' };
})();
