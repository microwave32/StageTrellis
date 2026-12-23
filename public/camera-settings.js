'use strict';
/** The "Cameras" tab in Settings: add any webcam, USB camera or network PTZ camera. */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;

  const MOTOR = [
    ['none', 'None (just show the picture)'],
    ['uvc', 'USB camera with built-in pan / tilt / zoom'],
    ['visca-sony', 'Network PTZ - Sony / most brands (VISCA over IP)'],
    ['visca-raw', 'Network PTZ - PTZOptics style (VISCA over IP)']
  ];

  // Never reuse a removed camera's id: presets and scenes still point at it. randomUUID is missing on plain HTTP.
  const newId = () => 'cam-' + Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('');

  let pending = Promise.resolve();
  let notice = ''; // outlives the redraw that follows a refused or failed save
  /**
   * Applies one change to the latest list and saves it. change() may return a reason not to save.
   * Resolves to '' when saved, otherwise the message to show.
   */
  // shortcut: two devices saving within the same moment can still overwrite each other, add a server revision check if that happens.
  function saveChange(change) {
    const run = async () => {
      const list = JSON.parse(JSON.stringify(Hub.cams.list()));
      const refused = change(list);
      if (refused) return refused;
      const r = await window.hub.saveCameras(list);
      if (!r.ok) return 'Not saved: ' + r.error;
      Hub.cams.set(list);
      return '';
    };
    return (pending = pending.then(run, run));
  }
  const GONE = 'That camera was removed on another device.';
  function statusLine() {
    const el = h('div', { class: 'hint' + (notice.startsWith('Not saved') ? ' bad' : ''), role: 'status' }, notice);
    notice = '';
    return el;
  }

  /** "Which camera goes in which multiview box" - shown under Settings > Multiview. */
  Hub.renderBoxAssign = function (rerender) {
    const list = Hub.cams.list();
    const n = Math.max(1, Math.min(8, Number(Hub.settings.multiview.boxCount) || 4));
    const status = statusLine();
    const rows = [];
    for (let i = 1; i <= n; i++) {
      const sel = h('select', { id: 'box-' + i, 'aria-label': 'Camera for box ' + i }, h('option', { value: '' }, 'Empty (shows "No camera assigned")'));
      list.forEach((c) => {
        const o = h('option', { value: c.id }, c.name);
        if (c.atemInput === i) o.selected = true;
        sel.append(o);
      });
      sel.addEventListener('change', async () => {
        const id = sel.value;
        notice = await saveChange((next) => {
          if (id && !next.some((c) => c.id === id)) return GONE;
          next.forEach((c) => {
            if (c.atemInput === i) c.atemInput = 0;
            if (c.id === id) c.atemInput = i;
          });
        });
        rerender();
      });
      rows.push(h('div', { class: 'field' }, h('label', { for: 'box-' + i }, 'Box ' + i + ' (ATEM input ' + i + ')'), sel));
    }
    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Multiview boxes')),
      h('div', { class: 'hint' }, Hub.cams.list().length ? 'Choose which camera appears in each box. Used when the multiview source is "Build it from my cameras".' : 'No cameras yet. Add some in Settings > Cameras, then assign them here.'),
      ...rows,
      status
    ];
  };

  Hub.renderCamerasPane = function (devices, rerender) {
    const list = Hub.cams.list();
    const status = statusLine();

    // A refused or failed save redraws, so the pane only ever shows what is stored.
    async function save(change) {
      const problem = await saveChange(change);
      if (problem) {
        notice = problem;
        rerender();
        return false;
      }
      status.textContent = 'Saved.';
      status.classList.remove('bad');
      return true;
    }

    function card(cam) {
      const update = (apply) => save((next) => {
        const i = next.findIndex((c) => c.id === cam.id);
        if (i < 0) return GONE;
        apply(next[i], next, i);
      });
      const field = (label, control) => h('div', { class: 'field' }, h('label', null, label), control);
      const name = h('input', { type: 'text', maxlength: '40', value: cam.name, 'aria-label': 'Camera name' });
      name.addEventListener('change', () => update((c, next, i) => (c.name = name.value.trim() || 'Camera ' + (i + 1))));

      const source = h('select', { 'aria-label': 'Video source' }, h('option', { value: '' }, 'Choose a video source'));
      devices.forEach((d) => {
        const o = h('option', { value: d.deviceId }, d.label || 'Video input');
        if (d.deviceId === cam.deviceId) o.selected = true;
        source.append(o);
      });
      source.addEventListener('change', () => update((c) => (c.deviceId = source.value)));

      const atem = h('select', { 'aria-label': 'Linked ATEM input' }, h('option', { value: '0' }, 'Not linked'));
      const inputs = (Hub.snapshot && Hub.snapshot.inputs) || [];
      const ids = new Set(inputs.map((i) => i.id));
      if (cam.atemInput && !ids.has(cam.atemInput)) atem.append(h('option', { value: String(cam.atemInput), selected: true }, 'ATEM input ' + cam.atemInput));
      inputs.forEach((i) => {
        const o = h('option', { value: String(i.id) }, i.id + ' - ' + (i.longName || i.name || 'Input'));
        if (i.id === cam.atemInput) o.selected = true;
        atem.append(o);
      });
      const tally = Hub.tallyBadge(cam);
      atem.addEventListener('change', () => {
        tally.dataset.tallyInput = atem.value;
        Hub.refreshTallies(Hub.currentSnap());
        update((c) => (c.atemInput = Number(atem.value)));
      });

      const motor = h('select', { 'aria-label': 'Motor control' });
      MOTOR.forEach(([v, label]) => {
        const o = h('option', { value: v }, label);
        if (v === cam.ptz.type) o.selected = true;
        motor.append(o);
      });
      motor.addEventListener('change', async () => {
        const saved = await update((c) => {
          c.ptz.type = motor.value;
          if (c.ptz.type === 'visca-raw') c.ptz.port = 1259;
          if (c.ptz.type === 'visca-sony') c.ptz.port = 52381;
        });
        if (saved) rerender();
      });

      const net = cam.ptz.type.startsWith('visca');
      const ip = h('input', { type: 'text', inputmode: 'decimal', value: cam.ptz.ip || '', placeholder: 'For example 192.168.1.50', 'aria-label': 'Camera IP address' });
      ip.addEventListener('change', () => update((c) => (c.ptz.ip = ip.value.trim())));
      const port = h('input', { type: 'text', inputmode: 'numeric', value: String(cam.ptz.port || ''), 'aria-label': 'Camera port' });
      port.addEventListener('change', () => update((c) => (c.ptz.port = Number(port.value) || 0)));

      return h(
        'div',
        { class: 'cam-card' },
        h(
          'div',
          { class: 'cam-card-head' },
          h('strong', null, cam.name),
          tally,
          Hub.confirmButton('Remove', 'Click again to remove', async () => {
            if (await update((c, next, i) => { next.splice(i, 1); })) rerender();
          })
        ),
        field('Name', name),
        field('Video source', source),
        field('Linked ATEM input (shows on-air status)', atem),
        field('Motor control', motor),
        net ? h('div', { class: 'row-2' }, field('IP address', ip), field('Port', port)) : null,
        cam.ptz.type === 'uvc' ? h('div', { class: 'hint' }, 'Works in Chrome and Edge with cameras that support it (many PTZ webcams do). Choose the same video source above.') : null
      );
    }

    const addBlank = h('button', { class: 'btn small accent', type: 'button', onclick: async () => {
      const added = await save((next) => {
        if (next.length >= 12) return 'You can add up to 12 cameras.';
        next.push({ id: newId(), name: 'Camera ' + (next.length + 1), deviceId: '', atemInput: 0, ptz: { type: 'none', ip: '', port: 0 } });
      });
      if (added) rerender();
    } }, 'Add a camera');

    const addDetected = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      const added = await save((next) => {
        const taken = new Set(next.map((c) => c.deviceId));
        const multiview = Hub.settings.multiview.captureDeviceId;
        const before = next.length;
        for (const d of devices) {
          if (taken.has(d.deviceId) || d.deviceId === multiview || next.length >= 12) continue;
          next.push({ id: newId(), name: d.label || 'Camera ' + (next.length + 1), deviceId: d.deviceId, atemInput: 0, ptz: { type: 'none', ip: '', port: 0 } });
        }
        if (next.length === before) return 'No new cameras found. The multiview capture card is left out on purpose.';
      });
      if (added) rerender();
    } }, 'Add detected cameras');

    const refresh = h('button', { class: 'btn small', type: 'button', onclick: () => rerender(true) }, 'Refresh list / allow camera access');

    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Cameras')),
      h('div', { class: 'hint' }, 'Add any webcam, USB camera or capture device, plus network PTZ cameras. They appear on the Cameras panel and can be controlled from Camera control. Camera settings are kept when you reset all settings.'),
      h('div', { class: 'row' }, addDetected, addBlank, refresh),
      ...list.map(card),
      list.length ? h('div', { class: 'row' }, Hub.confirmButton('Remove all cameras', 'Click again to remove all', async () => {
        if (await save((next) => { next.length = 0; })) rerender();
      })) : null,
      status
    ];
  };
})();
