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

  function newId(list) {
    let i = list.length + 1;
    while (list.some((c) => c.id === 'cam-' + i)) i++;
    return 'cam-' + i;
  }

  /** "Which camera goes in which multiview box" - shown under Settings > Multiview. */
  Hub.renderBoxAssign = function (rerender) {
    const list = JSON.parse(JSON.stringify(Hub.cams.list()));
    const n = Math.max(1, Math.min(8, Number(Hub.settings.multiview.boxCount) || 4));
    const status = h('div', { class: 'hint', role: 'status' });
    const rows = [];
    for (let i = 1; i <= n; i++) {
      const sel = h('select', { id: 'box-' + i, 'aria-label': 'Camera for box ' + i }, h('option', { value: '' }, 'Empty (shows "No camera assigned")'));
      list.forEach((c) => {
        const o = h('option', { value: c.id }, c.name);
        if (c.atemInput === i) o.selected = true;
        sel.append(o);
      });
      sel.addEventListener('change', async () => {
        list.forEach((c) => {
          if (c.atemInput === i) c.atemInput = 0;
          if (c.id === sel.value) c.atemInput = i;
        });
        const r = await window.hub.saveCameras(list);
        status.textContent = r.ok ? 'Saved.' : 'Not saved: ' + r.error;
        if (r.ok) {
          Hub.cams.set(list);
          rerender();
        }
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
    const list = JSON.parse(JSON.stringify(Hub.cams.list()));
    const status = h('div', { class: 'hint', role: 'status' });

    async function save() {
      const r = await window.hub.saveCameras(list);
      status.textContent = r.ok ? 'Saved.' : 'Not saved: ' + r.error;
      status.classList.toggle('bad', !r.ok);
      if (r.ok) Hub.cams.set(list);
    }

    function card(cam, index) {
      const field = (label, control) => h('div', { class: 'field' }, h('label', null, label), control);
      const name = h('input', { type: 'text', maxlength: '40', value: cam.name, 'aria-label': 'Camera name' });
      name.addEventListener('change', () => ((cam.name = name.value.trim() || 'Camera ' + (index + 1)), save()));

      const source = h('select', { 'aria-label': 'Video source' }, h('option', { value: '' }, 'Choose a video source'));
      devices.forEach((d) => {
        const o = h('option', { value: d.deviceId }, d.label || 'Video input');
        if (d.deviceId === cam.deviceId) o.selected = true;
        source.append(o);
      });
      source.addEventListener('change', () => ((cam.deviceId = source.value), save()));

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
        cam.atemInput = Number(atem.value);
        tally.dataset.tallyInput = atem.value;
        Hub.refreshTallies(Hub.currentSnap());
        save();
      });

      const motor = h('select', { 'aria-label': 'Motor control' });
      MOTOR.forEach(([v, label]) => {
        const o = h('option', { value: v }, label);
        if (v === cam.ptz.type) o.selected = true;
        motor.append(o);
      });
      motor.addEventListener('change', async () => {
        cam.ptz.type = motor.value;
        if (cam.ptz.type === 'visca-sony' && !cam.ptz.port) cam.ptz.port = 52381;
        if (cam.ptz.type === 'visca-raw') cam.ptz.port = 1259;
        if (cam.ptz.type === 'visca-sony') cam.ptz.port = 52381;
        await save();
        rerender();
      });

      const net = cam.ptz.type.startsWith('visca');
      const ip = h('input', { type: 'text', inputmode: 'decimal', value: cam.ptz.ip || '', placeholder: 'For example 192.168.1.50', 'aria-label': 'Camera IP address' });
      ip.addEventListener('change', () => ((cam.ptz.ip = ip.value.trim()), save()));
      const port = h('input', { type: 'text', inputmode: 'numeric', value: String(cam.ptz.port || ''), 'aria-label': 'Camera port' });
      port.addEventListener('change', () => ((cam.ptz.port = Number(port.value) || 0), save()));

      return h(
        'div',
        { class: 'cam-card' },
        h(
          'div',
          { class: 'cam-card-head' },
          h('strong', null, cam.name),
          tally,
          Hub.confirmButton('Remove', 'Click again to remove', () => {
            list.splice(index, 1);
            save().then(rerender);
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

    const addBlank = h('button', { class: 'btn small accent', type: 'button', onclick: () => {
      if (list.length >= 12) return (status.textContent = 'You can add up to 12 cameras.');
      list.push({ id: newId(list), name: 'Camera ' + (list.length + 1), deviceId: '', atemInput: 0, ptz: { type: 'none', ip: '', port: 0 } });
      save().then(rerender);
    } }, 'Add a camera');

    const addDetected = h('button', { class: 'btn small', type: 'button', onclick: () => {
      const taken = new Set(list.map((c) => c.deviceId));
      const multiview = Hub.settings.multiview.captureDeviceId;
      let added = 0;
      for (const d of devices) {
        if (taken.has(d.deviceId) || d.deviceId === multiview || list.length >= 12) continue;
        list.push({ id: newId(list), name: d.label || 'Camera ' + (list.length + 1), deviceId: d.deviceId, atemInput: 0, ptz: { type: 'none', ip: '', port: 0 } });
        added++;
      }
      status.textContent = added ? 'Added ' + added + '.' : 'No new cameras found. The multiview capture card is left out on purpose.';
      if (added) save().then(rerender);
    } }, 'Add detected cameras');

    const refresh = h('button', { class: 'btn small', type: 'button', onclick: () => rerender(true) }, 'Refresh list / allow camera access');

    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Cameras')),
      h('div', { class: 'hint' }, 'Add any webcam, USB camera or capture device, plus network PTZ cameras. They appear on the Cameras panel and can be controlled from Camera control. Camera settings are kept when you reset all settings.'),
      h('div', { class: 'row' }, addDetected, addBlank, refresh),
      ...list.map(card),
      list.length ? h('div', { class: 'row' }, Hub.confirmButton('Remove all cameras', 'Click again to remove all', () => {
        list.length = 0;
        save().then(rerender);
      })) : null,
      status
    ];
  };
})();
