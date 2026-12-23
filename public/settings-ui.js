'use strict';
/**
 * Settings screen, generated from the schema sent by the main process.
 * Each category has its own "Reset this category" button; the footer has "Reset all".
 * Layouts (saved pop-out window arrangements) live on their own tab and are not
 * affected by resets.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;


  let overlay = null;
  let currentTab = 'connection';
  let paneEl = null;
  let navEl = null;
  let devices = [];

  // Two-step button: first click asks for confirmation, second click runs the action.
  function confirmButton(label, confirmLabel, onConfirm, extraClass) {
    let timer = null;
    const btn = h('button', { class: 'btn small ' + (extraClass || ''), type: 'button' }, label);
    btn.addEventListener('click', () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        btn.textContent = label;
        btn.classList.remove('danger');
        onConfirm();
        return;
      }
      btn.textContent = confirmLabel;
      btn.classList.add('danger');
      timer = setTimeout(() => {
        timer = null;
        btn.textContent = label;
        btn.classList.remove('danger');
      }, 3500);
    });
    return btn;
  }

  Hub.confirmButton = confirmButton;

  let returnFocus, deviceRequest,setup;
  async function loadDevices(requestNames = false) {
    try {
      let list = await navigator.mediaDevices.enumerateDevices();
      if (requestNames && list.some((d) => d.kind === 'videoinput' && !d.label)) {
        // Device names stay hidden until the app has opened a camera once.
        const tmp = await navigator.mediaDevices.getUserMedia({ video: true });
        tmp.getTracks().forEach((t) => t.stop());
        list = await navigator.mediaDevices.enumerateDevices();
      }
      devices = list.filter((d) => d.kind === 'videoinput' && d.deviceId);
      Hub.devices = devices;
    } catch (e) {
      devices = [];
      Hub.log('warn', 'Could not list capture devices: ' + e.message);
    }
  }

  function renderField(cat, f) {
    const value = Hub.settings[cat.id][f.key];
    const wrap = h('div', { class: 'field' });
    const add = (...nodes) => wrap.append(...nodes.filter(Boolean)); // Element.append(null) would print the word "null"
    const id = 'f-' + cat.id + '-' + f.key;
    const help = f.help ? h('div', { class: 'hint' }, f.help) : null;

    async function commit(v) {
      const r = await window.hub.setSetting(cat.id, f.key, v);
      if (!r.ok) Hub.log('error', 'Could not save setting: ' + r.error);
    }

    if (f.type === 'bool') {
      const input = h('input', { type: 'checkbox', id });
      input.checked = !!value;
      input.addEventListener('change', () => commit(input.checked));
      add(h('label', { class: 'check', for: id }, input, f.label), help);
    } else if (f.type === 'select') {
      const select = h('select', { id });
      for (const [v, label] of f.options) {
        const opt = h('option', { value: v }, label);
        if (v === value) opt.selected = true;
        select.append(opt);
      }
      select.addEventListener('change', () => commit(select.value));
      add(h('label', { for: id }, f.label), select, help);
    } else if (f.type === 'text') {
      const input = h('input', { type: 'text', id, value });
      input.addEventListener('change', () => commit(input.value));
      add(h('label', { for: id }, f.label), input, help);
    } else if (f.type === 'device') {
      const select = h('select', { id }, h('option', { value: '' }, 'None selected'));
      for (const d of devices) {
        const opt = h('option', { value: d.deviceId }, d.label || 'Video input');
        if (d.deviceId === value) opt.selected = true;
        select.append(opt);
      }
      select.addEventListener('change', () => commit(select.value));
      const refresh = h(
        'button',
        {
          class: 'btn small',
          type: 'button',
          onclick: async () => {
            await loadDevices(true);
            renderPane();
          }
        },
        'Refresh list / allow camera access'
      );
      add(h('label', { for: id }, f.label), h('div', { class: 'row' }, select, refresh), help);
    } else if (f.type === 'range') {
      const input = h('input', { type: 'range', class: 'slider', id, min: f.min, max: f.max, step: f.step || 1 });
      input.value = value;
      const out = h('output', { class: 'range-val', for: id }, String(value));
      const paint = () => {
        out.textContent = input.value;
        input.style.setProperty('--pct', ((input.value - input.min) / (input.max - input.min)) * 100 + '%');
      };
      paint();
      input.addEventListener('input', paint);
      input.addEventListener('change', () => commit(Number(input.value)));
      add(h('label', { for: id }, f.label), h('div', { class: 'row' }, input, out), help);
    } else if (f.type === 'action') {
      add(h('button', { class: 'btn small', type: 'button', onclick: () => window.hub.connect() }, f.label), help);
    }

    return wrap;
  }

  function renderCategory(cat) {
    const head = h(
      'div',
      { class: 'pane-head' },
      h('h3', null, cat.label),
      confirmButton('Reset this category', 'Click again to reset', () => window.hub.resetCategory(cat.id))
    );
    return [head, ...cat.fields.map((f) => renderField(cat, f))];
  }

  function renderLayouts() {
    const nameInput = h('input', { type: 'text', id: 'layout-name', placeholder: 'For example: Sunday service' });
    const save = h(
      'button',
      {
        class: 'btn small',
        type: 'button',
        onclick: async () => {
          const r = Hub.windows.saveLayout(nameInput.value);
          if (!r.ok) Hub.log('error', r.error);
          else nameInput.value = '';
        }
      },
      'Save current windows'
    );
    const names = Object.keys(Hub.windows.layouts()).sort();
    const list = h('ul', { class: 'layout-list' });
    for (const name of names) {
      list.append(
        h(
          'li',
          null,
          h('span', null, name),
          h(
            'span',
            { class: 'row' },
            h(
              'button',
              {
                class: 'btn small',
                type: 'button',
                onclick: () => {
                  const r = Hub.windows.loadLayout(name);
                  if (!r.ok) Hub.log('error', r.error);
                }
              },
              'Load'
            ),
            confirmButton('Delete', 'Click again to delete', () => Hub.windows.deleteLayout(name))
          )
        )
      );
    }
    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Saved layouts')),
      h('div', { class: 'hint' }, 'A layout remembers which panels are popped out, and where their windows sit. Loading one opens those windows (your browser may ask you to allow pop-ups). Layouts are saved in this browser on this computer, and resetting settings never deletes them.'),
      h('div', { class: 'field', 'data-keep': 'layout-name' }, h('label', { for: 'layout-name' }, 'Layout name'), h('div', { class: 'row' }, nameInput, save)),
      names.length ? list : h('p', { class: 'hint' }, 'No saved layouts yet. Pop out a panel to another monitor, then save the arrangement here.')
    ];
  }

  function validSourceId(id) {
    if (Number.isInteger(id)) return id >= 0 && id <= 65535;
    if (typeof id !== 'string') return false;
    const parts = /^fl:(\d{1,5}):(-?\d{1,19})$/.exec(id);
    if (!parts || Number(parts[1]) > 65535) return false;
    const source = BigInt(parts[2]);
    return BigInt.asIntN(64,source) === source && id === 'fl:' + Number(parts[1]) + ':' + source;
  }

  function checkShowAudio(show) {
    if (show.audioMixes == null) return;
    if (typeof show.audioMixes !== 'object' || Array.isArray(show.audioMixes)) throw Error('Invalid audio mixes');
    for (const [name,mix] of Object.entries(show.audioMixes)) {
      const list = mix?.channels;
      if (!Array.isArray(list)) throw Error('Missing channels in mix ' + name);
      const fairlight = typeof list[0]?.id === 'string';
      const validGain = n => Number.isFinite(n) && n >= (fairlight ? -100 : -60) && n <= 6;
      if ((mix.masterGain != null && !validGain(mix.masterGain)) ||
          list.some(c=>!validSourceId(c?.id) || fairlight !== (typeof c.id==='string') ||
            !validGain(c.gain) || ![0,1,2].includes(c.mixOption)) ||
          new Set(list.map(c=>c.id)).size !== list.length) throw Error('Invalid audio mix ' + name);
    }
  }

  function renderShowFiles() {
    const status = h('p', { class: 'hint', role: 'status' });
    const includeMacros = h('input',{type:'checkbox',checked:!!Hub.snapshot?.connected});
    const restoreBtn = h('button',{class:'btn',type:'button',disabled:true,onclick:restore});
    restoreBtn.textContent='Restore ATEM macros';
    function busy(value) {
      exportBtn.disabled=input.disabled=includeMacros.disabled=value;
      importBtn.disabled=restoreBtn.disabled=value || !input.files.length;
    }
    async function readShow() {
      const show=JSON.parse(await input.files[0].text());
      if (show?.format!=='stagetrellis-show' || show.version!==1) throw Error('Unsupported show file');
      return show;
    }
    async function restore() {
      busy(true);
      let completed=0;
      try {
        const {macros}=await readShow();
        if (!Array.isArray(macros) || !macros.length) throw Error('This file contains no ATEM macro data.');
        const snap=Hub.snapshot;
        if (!snap?.connected || Hub.serverOffline || Hub.locked) throw Error('Connect the ATEM and unlock the panel first.');
        if (macros.length>100 || new Set(macros.map(m=>m.index)).size!==macros.length)
          throw Error('Invalid macro slot list.');
        const targets=[];
        for (const item of macros) {
          if (!Number.isInteger(item.index) || item.index<0 || item.index>=100 || item.model!==snap.model ||
              typeof item.data!=='string' || !item.data || item.data.length>1398104 || typeof item.name!=='string' || typeof item.description!=='string')
            throw Error('Invalid macro or incompatible switcher model.');
          const bytes=Uint8Array.from(atob(item.data),ch=>ch.charCodeAt(0));
          const digest=await crypto.subtle.digest('SHA-256',bytes);
          if (Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')!==item.sha256)
            throw Error('Damaged macro in slot '+(item.index+1));
          const slot=snap.macros.find(m=>m.index===item.index);
          targets.push({model:snap.model,ip:snap.ip,sessionId:snap.sessionId,occupied:!!slot,name:slot?.name});
        }
        if (!restoreBtn.isConnected || Hub.locked || Hub.serverOffline || Hub.snapshot.sessionId!==snap.sessionId)
          throw Error('Switcher or controls changed. Review the target again.');
        const occupied=macros.filter((_,i)=>targets[i].occupied).map(m=>m.index+1);
        if (!window.confirm('Write '+macros.length+' macros to '+snap.model+' at '+snap.ip+'?\nSlots: '+macros.map(m=>m.index+1).join(', ')+
          '\nOccupied slots to overwrite: '+(occupied.join(', ')||'none')+'.\nOnly restore trusted shows. This cannot be undone. No macro will run.')) return;
        for (const item of macros) {
          if (!restoreBtn.isConnected || Hub.locked || Hub.serverOffline || !Hub.snapshot.connected || Hub.snapshot.sessionId!==snap.sessionId)
            throw Error('Show files closed, connection lost or controls locked.');
          status.textContent='Writing and checking macro slot '+(item.index+1)+'…';
          const result=await window.hub.restoreMacro(item,targets[completed]);
          if (!result.ok) throw Error('Check slot '+(item.index+1)+'. '+result.error);
          completed++;
        }
        status.textContent='Verified '+completed+' ATEM macros. No macros were run.';
      } catch (err) { status.textContent='Restore stopped after '+completed+' verified slots. '+err.message; }
      finally { busy(false); }
    }
    const exportBtn = h('button', { class: 'btn', type: 'button', onclick: async () => {
      busy(true);
      status.textContent='Collecting show files…';
      try {
      const show = { format: 'stagetrellis-show', version: 1, exportedAt: new Date().toISOString(), settings: Hub.settings, cameras: Hub.cams.list(), layouts: Hub.windows.layouts(), presets: Hub.cams.exportPresets(), shortcuts: Hub.exportShortcuts ? Hub.exportShortcuts() : {}, audioMixes: (() => { try { return JSON.parse(localStorage.getItem('stageTrellis.audioMixes.v1') || '{}'); } catch (_) { return {}; } })(), audioChannels: (() => { try { return JSON.parse(localStorage.getItem('stageTrellis.audioChannels.v1') || '{}'); } catch (_) { return {}; } })(), audioFollow: (() => { try { return JSON.parse(localStorage.getItem('stageTrellis.audioFollow.v1') || '{}'); } catch (_) { return {}; } })(), macroHistory: (() => { try { return JSON.parse(localStorage.getItem('stageTrellis.macroHistory.v1') || '[]'); } catch (_) { return []; } })(), timer: (() => { try { return JSON.parse(localStorage.getItem('stageTrellis.serviceTimer.v1') || '{}'); } catch (_) { return {}; } })(), rundown: (() => { try { return JSON.parse(localStorage.getItem('stageTrellis.rundown.v1') || '[]'); } catch (_) { return []; } })(), rundownCursor: Number(localStorage.getItem('stageTrellis.rundown.v1.cursor')) || 0, scenes: (() => { try { return JSON.parse(localStorage.getItem('stageTrellis.scenes.v1') || '[]'); } catch (_) { return []; } })() };
      if (!show.shortcuts) delete show.shortcuts;
      show.cameraLooks = Hub.cameraLooks();
      show.stills=await window.hub.exportStills();
      if (includeMacros.checked) {
        const snap=Hub.snapshot;
        if (!snap?.connected || Hub.serverOffline) throw Error('Connect the ATEM or clear Include ATEM macros.');
        show.macros=[];
        for (const slot of snap.macros) {
          status.textContent='Reading ATEM macro '+(slot.index+1)+'…';
          const item=await window.hub.exportMacro(slot.index,snap.sessionId);
          if (!Hub.snapshot.connected || Hub.snapshot.sessionId!==snap.sessionId || Hub.snapshot.ip!==snap.ip || item.model!==snap.model) throw Error('Switcher changed during export.');
          show.macros.push(item);
        }
      }
      try { show.workspace = JSON.parse(localStorage.getItem('stageTrellis.workspace.v1') || 'null'); } catch (_) {}
      try { show.sceneHistory = JSON.parse(localStorage.getItem('stageTrellis.sceneHistory.v1') || '[]'); } catch (_) {}
      const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(show, null, 2)], { type: 'application/json' })), download: 'stagetrellis-show.json' });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      status.textContent = 'Download requested with '+show.stills.list.length+' stills and '+(show.macros?.length||0)+' ATEM macros.';
      if (!show.shortcuts) status.textContent+=' Unreadable shortcuts were omitted. Open Keys to restore them.';
      } catch (err) { status.textContent='Export failed. '+err.message; }
      finally {busy(false);}
    } }, 'Export show file');
    const input = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Choose a StageTrellis show file' });
    const importBtn = h('button', { class: 'btn', type: 'button', disabled: true, onclick: async () => {
      try {
        busy(true);
        const signal=Hub.panelSignal();
        const show = await readShow();
        signal.throwIfAborted();
        if (!importBtn.isConnected) return;
        if (!Array.isArray(show.cameras)) throw Error('Show file is missing cameras.');
        const entries=new Map();
        const storage={
          setItem:(key,value)=>entries.set(key,value),
          getItem:key=>entries.get(key) ?? localStorage.getItem(key)
        };
        checkShowAudio(show);
        if (Hub.locked) throw Error('Unlock the panel before importing.');
        const media=show.stills ? ' Replace the current still library with '+show.stills.list.length+' pictures.' : ' Keep the current still library.';
        const {format,version,settings,cameras,stills} = show;
        const layouts = show.layouts ? Hub.windows.replaceLayouts(show.layouts,storage) : { ok: true };
        const presets = show.presets ? Hub.cams.importPresets(show.presets,cameras,storage) : true;
        if (!layouts.ok || !presets) throw new Error('Invalid layouts or camera presets.');
        if (Array.isArray(show.rundown)) storage.setItem('stageTrellis.rundown.v1', JSON.stringify(show.rundown.filter((x) => x && typeof x.name === 'string' && Number.isInteger(x.input)).slice(0, 200)));
        if (Number.isInteger(show.rundownCursor)) storage.setItem('stageTrellis.rundown.v1.cursor', String(Math.max(0, show.rundownCursor)));
        if (show.timer && typeof show.timer === 'object' && Number.isFinite(show.timer.remaining) && Number.isFinite(show.timer.deadline)) {
          const timer = { remaining: Math.max(0, Math.min(4 * 60 * 60 * 1000, show.timer.remaining)), deadline: show.timer.deadline > Date.now() ? Math.min(Date.now() + 4 * 60 * 60 * 1000, show.timer.deadline) : 0 };
          storage.setItem('stageTrellis.serviceTimer.v1', JSON.stringify(timer));
        }
        if (Array.isArray(show.scenes)) storage.setItem('stageTrellis.scenes.v1', JSON.stringify(show.scenes.filter((x) => x && typeof x.name === 'string' && x.state && Number.isInteger(x.state.program)).slice(0, 100).map((x) => ({ ...x, name: x.name.slice(0, 48), audioMix: typeof x.audioMix === 'string' ? x.audioMix.slice(0, 40) : '' }))));
        if (show.audioMixes && typeof show.audioMixes === 'object' && !Array.isArray(show.audioMixes)) {
          const mixes = Object.fromEntries(Object.entries(show.audioMixes).map(([name,profile])=>[name.slice(0,40),{
            masterGain:profile.masterGain, channels:profile.channels.map(({id,gain,mixOption})=>({id,gain,mixOption}))
          }]));
          storage.setItem('stageTrellis.audioMixes.v1', JSON.stringify(mixes));
        }
        if (show.audioChannels && typeof show.audioChannels === 'object' && !Array.isArray(show.audioChannels)) {
          const channels = Object.fromEntries(Object.entries(show.audioChannels)
            .filter(([id,prefs])=> (validSourceId(id) || (/^\d{1,5}$/.test(id) && validSourceId(Number(id)))) && prefs && typeof prefs==='object')
            .map(([id,prefs])=>[id,{name:typeof prefs.name==='string' ? prefs.name.trim().slice(0,32) : '',
              color:typeof prefs.color==='string' && /^#[\da-f]{6}$/i.test(prefs.color) ? prefs.color : '#2ea8ff'}]));
          storage.setItem('stageTrellis.audioChannels.v1', JSON.stringify(channels));
        }
        if (show.audioFollow && typeof show.audioFollow === 'object' && !Array.isArray(show.audioFollow)) {
          const mixes = JSON.parse(storage.getItem('stageTrellis.audioMixes.v1') || '{}');
          const inputs = Object.fromEntries(Object.entries(show.audioFollow.inputs || {}).filter(([id, mix]) => /^\d{1,5}$/.test(id) && typeof mix === 'string' && Object.prototype.hasOwnProperty.call(mixes, mix)).map(([id, mix]) => [id, mix]).slice(0, 64));
          storage.setItem('stageTrellis.audioFollow.v1', JSON.stringify({ enabled: !!show.audioFollow.enabled, bus: show.audioFollow.bus === 'preview' ? 'preview' : 'program', inputs }));
        }
        if (Array.isArray(show.macroHistory)) {
          const history = show.macroHistory.filter((x) => x && typeof x.name === 'string' && Number.isInteger(x.index) && x.index >= 0 && x.index < 100 && Number.isFinite(x.time)).slice(0, 50).map((x) => ({ name: x.name.slice(0, 64), index: x.index, time: Math.max(0, Math.min(Date.now(), x.time)) }));
          storage.setItem('stageTrellis.macroHistory.v1', JSON.stringify(history));
        }
        if (Object.hasOwn(show,'shortcuts') && !Hub.importShortcuts(show.shortcuts,storage)) throw new Error('Shortcut bindings are invalid or conflict.');
        if (Array.isArray(show.cameraLooks)) Hub.importCameraLooks(show.cameraLooks,storage);
        if (show.workspace && ['operator','director','shader','simple','multiview'].includes(show.workspace.layout)) {
          storage.setItem('stageTrellis.workspace.v1',JSON.stringify({layout:show.workspace.layout,width:Number(show.workspace.width)}));
        }
        if (Array.isArray(show.sceneHistory)) {
          const rows = show.sceneHistory.filter(e => e && typeof e.name === 'string' && Number.isFinite(e.time) && typeof e.outcome === 'string')
            .slice(0,50).map(e=>({name:e.name.slice(0,60),time:e.time,outcome:e.outcome.slice(0,200)}));
          storage.setItem('stageTrellis.sceneHistory.v1',JSON.stringify(rows));
        }
        if (!window.confirm('Replace current settings, cameras and saved workspace?'+media+' Hardware macros stay unchanged.')) return;
        await Hub.commitShow({format,version,settings,cameras,stills},entries,signal);
        window.dispatchEvent(new Event('stagetrellis:show-imported'));
        status.textContent = 'Show configuration, layouts, camera presets, and rundown imported.'+(stills?' Restored '+stills.list.length+' stills.':'')+(show.macros?.length?' Restore ATEM macros separately.':'');
      } catch (err) { status.textContent = 'Could not import: ' + err.message; }
      finally {busy(false);}
    } }, 'Import show file');
    input.addEventListener('change', () => { busy(false); status.textContent=''; });
    return [h('div', { class: 'pane-head' }, h('h3', null, 'Show files')),
      h('p', { class: 'hint' }, 'Back up settings, cameras, presets, audio mixes, still images, macro history, rundown, scenes, shortcuts and layouts. Keep the file private.'),
      h('div',{class:'row'},exportBtn,h('label',{class:'row'},includeMacros,'Include ATEM macros')),
      h('h4',null,'Restore from a trusted show'),
      h('p',{class:'hint'},'Import the show during rehearsal. Restore macros separately on the same switcher model. This will overwrite matching slots.'),
      input,h('div', { class: 'row' }, importBtn, restoreBtn), status];
  }



  let paneVirtual;
  function renderPane() {
    if (!overlay) return;
    paneVirtual = Hub.isVirtual();
    Hub.refreshHealth=null;
    setup?.close();
    setup=null;
    paneEl.replaceChildren();
    const put = (nodes) => paneEl.append(...nodes.filter(Boolean)); // a null in the list would print the word "null"
    if (['setup','multiview','cameras'].includes(currentTab) && !deviceRequest) {
      const active = overlay;
      deviceRequest = loadDevices().then(() => {
        if (overlay !== active) return;
        if (setup) setup.devices(devices);
        else if (['multiview','cameras'].includes(currentTab)) renderPane();
      });
    }
    if (currentTab === 'help') {
      put(Hub.renderHelp());
    } else if (currentTab === 'layouts') {
      put(renderLayouts());
    } else if (currentTab === 'showfiles') {
      put(renderShowFiles());
    } else if (currentTab === 'setup') {
      setup=Hub.createSetup(async()=>{await loadDevices(true);return devices;});
      setup.devices(devices);
      put([setup.el]);
    } else if (currentTab === 'rundown') {
      put(Hub.renderRundown());
    } else if (currentTab === 'scenes') {
      put(Hub.renderScenes());
    } else if (currentTab === 'health') {
      put(Hub.renderHealthPane());
    } else if (currentTab === 'system') {
      put(Hub.renderSystemPane());
    } else if (currentTab === 'stills') {
      put(Hub.renderStillsPane());
    } else if (currentTab === 'cameras') {
      put(Hub.renderCamerasPane(devices, async (requestNames) => {
        await loadDevices(requestNames === true);
        renderPane();
      }));
    } else {
      const cat = Hub.schema.find((c) => c.id === currentTab) || Hub.schema[0];
      put(renderCategory(cat));
      if (cat.id === 'multiview' && Hub.settings.multiview.mode === 'cameras') put(Hub.renderBoxAssign(renderPane));
    }
    for (const b of navEl.querySelectorAll('button')) {
      if (b.dataset.tab === currentTab) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  Hub.refreshSettingsUI = function () {
    if (!overlay || ['help','showfiles','setup','health'].includes(currentTab)) return;
    // These repaint themselves; only a switcher mode change alters what they show.
    if (['scenes','rundown'].includes(currentTab) && paneVirtual === Hub.isVirtual()) return;
    const controls = () => [...paneEl.querySelectorAll('input,select,textarea,button,summary')];
    const focused = document.activeElement;
    const before = controls();
    const at = before.indexOf(focused);
    const caret = [focused?.selectionStart, focused?.selectionEnd];
    // Saving a half-typed field redraws the pane anyway.
    if (typeof caret[0] === 'number' && at >= 0 && focused.value !== focused.defaultValue && !focused.closest('[data-keep]')) return;
    // Blocks holding unsaved typing are moved into the new pane whole, listeners included.
    const kept = [...paneEl.querySelectorAll('[data-keep]')];
    renderPane();
    for (const node of kept) paneEl.querySelector('[data-keep="' + node.getAttribute('data-keep') + '"]')?.replaceWith(node);
    if (at < 0) return;
    const after = controls();
    // When a list grew or shrank, this position can belong to another item's button.
    const next = focused.isConnected ? focused : after.length === before.length ? after[at] : null;
    if (next && next.tagName === focused.tagName && next.id === focused.id &&
        next.getAttribute('aria-label') === focused.getAttribute('aria-label')) {
      next.focus();
      if (typeof caret[0] === 'number') next.setSelectionRange(...caret);
    }
  };

  Hub.closeSettings = function () {
    if (overlay) {
      setup?.close();
      setup=null;
      overlay.remove();
      Hub.refreshHealth=null;
      overlay = null;
      returnFocus?.focus();
    }
  };

  Hub.openSettings = async function (tab) {
    if (Hub.locked || Hub.accessRole!=='controller') return;
    if (overlay) Hub.closeSettings();
    currentTab = tab || 'connection';
    returnFocus = document.activeElement;
    deviceRequest = null;

    navEl = h('nav', { class: 'nav', 'aria-label': 'Settings sections' });
    const tabs = [['setup', 'Guided setup'],
      ...Hub.schema.flatMap((c) => c.id === 'multiview' ? [[c.id, c.label], ['cameras', 'Cameras'], ['stills', 'Stills']] : [[c.id, c.label]]),
      ['layouts', 'Layouts'], ['showfiles', 'Show files'], ['rundown', 'Rundown'], ['scenes', 'Scenes'],
      ['health', 'Health'], ['system', 'System'], ['help', 'Help & feedback']];
    for (const [id, label] of tabs) {
      navEl.append(h('button', { type: 'button', 'data-tab': id, onclick: () => ((currentTab = id), renderPane()) }, label));
    }

    paneEl = h('div', { class: 'pane', onchange: (e) => { e.target.defaultValue = e.target.value; } }); // marks typed text as saved
    const close = h('button', { class: 'btn small', type: 'button', onclick: Hub.closeSettings }, 'Close');
    const modal = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' },
      h('div', { class: 'modal-head' }, h('h2', null, 'Settings'),
        h('button', { class:'btn small danger-solid cue-lock', type:'button',
          title:'Lock the panel and cancel remaining cue steps. Commands already sent may finish.',
          onclick:() => Hub.setLocked(true) }, 'Lock & cancel cue'), close),
      h('div', { class: 'modal-body' }, navEl, paneEl),
      h(
        'div',
        { class: 'modal-foot' },
        h('span', { class: 'hint' }, 'Changes save automatically.'),
        confirmButton('Reset all settings', 'Click again to reset everything', () => window.hub.resetAll())
      )
    );
    overlay = h('div', { class: 'overlay' }, modal);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) Hub.closeSettings();
    });
    document.body.append(overlay);
    renderPane();
    close.focus();
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.defaultPrevented) {
      const dialog = [...document.querySelectorAll('.overlay')].at(-1);
      if (!dialog) return;
      const items = [...dialog.querySelectorAll('button,input,select,textarea,a[href],summary,[tabindex]')]
        .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
      const first = items[0], last = items.at(-1);
      if (!items.includes(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
    if (e.key === 'Escape' && overlay) Hub.closeSettings();
  });
})();
