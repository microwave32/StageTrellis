'use strict';
/** Two panels: the camera wall (every camera at a glance) and Camera control (joystick, zoom, presets). */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;
  const previews = new Map();
  Hub.cameraStatus = id => {
    const states = [...previews.values()].filter(p => p.id === id);
    return states.find(p => p.status === 'Live')?.status || states[0]?.status || 'No preview open';
  };

  /** Shows a camera in a <video>. Returns { release } and reports problems through onError. */
  function attach(video, cam, onError) {
    let lease = null;
    let gone = false;
    if (!cam.deviceId) {
      onError('No video source chosen. Open Settings, then Cameras.');
      return { release() {} };
    }
    const opts = { ...Hub.cameraStreamOptions(), ptz: cam.ptz && cam.ptz.type === 'uvc' };
    const state = { id: cam.id, status: 'Opening' };
    previews.set(video, state);
    let retry, lostAt = 0;
    function reconnect(message) {
      if (gone) return;
      if (!lostAt) lostAt = Date.now();
      state.status = message + ' · retrying (' + Math.floor((Date.now() - lostAt) / 1000) + 's)';
      onError(state.status);
      retry = setTimeout(open, 3000);
    }
    function ended() {
      if (gone) return;
      video.srcObject = null;
      lease.release();
      lease = null;
      reconnect('Camera disconnected');
    }
    function open() {
      Hub.streams
      .acquire(cam.deviceId, opts)
      .then((l) => {
        if (gone) return l.release();
        lease = l;
        l.stream.getVideoTracks()[0].addEventListener('ended', ended, { once: true });
        state.status = 'Live';
        lostAt = 0;
        video.srcObject = l.stream;
        video.play().catch(() => {});
        onError('');
      })
      .catch((err) => {
        if (gone) return;
        const busy = err.name === 'NotReadableError';
        if (['NotAllowedError','SecurityError'].includes(err.name)) {
          state.status = 'Camera permission denied. Allow access and reopen the preview.';
          onError(state.status);
        } else reconnect(busy ? 'Camera in use' : 'Camera unavailable. Check the cable.');
      });
    }
    open();
    return {
      release() {
        gone = true;
        clearTimeout(retry);
        previews.delete(video);
        lease?.stream.getVideoTracks()[0]?.removeEventListener('ended', ended);
        video.srcObject = null;
        if (lease) lease.release();
      }
    };
  }

  Hub.attachCamera = attach;

  function videoEl() {
    const v = h('video', { class: 'cam-video', muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true' });
    v.muted = true;
    return v;
  }

  function tallyOf(cam, snap) {
    if (!cam.atemInput || !snap || !snap.connected || !snap.me) return '';
    if (snap.me.program === cam.atemInput) return 'pgm';
    if (snap.me.preview === cam.atemInput) return 'pvw';
    return '';
  }

  function paintBadge(el, snap) {
    const state = tallyOf({atemInput:Number(el.dataset.tallyInput)},snap);
    if (el.dataset.state === state) return;
    el.dataset.state = state;
    el.hidden = !state;
    el.textContent = state === 'pgm' ? '● Program' : state === 'pvw' ? '▲ Preview' : '';
  }
  Hub.tallyBadge = (cam) => {
    const el = h('span', {class:'camera-tally','data-tally-input':cam?.atemInput || 0});
    paintBadge(el,Hub.currentSnap());
    return el;
  };
  Hub.refreshTallies = snap => document.querySelectorAll('.camera-tally').forEach(el=>paintBadge(el,snap));

  // ------------------------------------------------------------------ camera wall
  function createCameras(ctx) {
    const grid = h('div', { class: 'cam-grid' });
    const el = h('section', { class: 'panel', 'aria-label': 'Cameras' }, Hub.panelHead('Cameras', ctx, 'cameras'), grid);
    let tiles = [];
    let lastSnap = null;
    // Rebuilding restarts every camera, so only do it for settings the tiles are built from.
    const buildKey = () => JSON.stringify([Hub.settings.video.showLabels, Hub.cameraStreamOptions()]);
    let builtKey = '';

    function build() {
      builtKey = buildKey();
      tiles.forEach((t) => t.lease.release());
      tiles = [];
      const list = Hub.cams.list();
      if (!list.length) {
        grid.replaceChildren(
          h(
            'div',
            { class: 'empty' },
            h('strong', null, 'No cameras yet'),
            h('span', { class: 'hint' }, 'Add webcams, USB cameras or network PTZ cameras to see them here and control them.'),
            h('button', { class: 'btn small accent', type: 'button', onclick: () => Hub.openSettings('cameras') }, 'Add cameras')
          )
        );
        return;
      }
      grid.replaceChildren();
      for (const cam of list) {
        const video = videoEl();
        const msg = h('div', { class: 'cam-msg' });
        const hit = h('button', { class: 'cam-hit', type: 'button', 'aria-label': 'Control ' + cam.name, onclick: () => Hub.cams.select(cam.id) });
        const badge = Hub.ptz.canControl(cam) ? h('span', { class: 'cam-badge' }, 'PTZ') : null;
        const label = h('span', { class: 'cam-label' }, cam.name);
        const links = cam.atemInput
          ? h(
              'div',
              { class: 'cam-links' },
              h('button', { class: 'btn small', type: 'button', onclick: () => ctx.send('preview', { id: cam.atemInput }) }, 'Preview'),
              h('button', { class: 'btn small', type: 'button', onclick: () => ctx.send('program', { id: cam.atemInput }) }, 'Program')
            )
          : null;
        const frame = h('div', { class: 'cam-frame' }, video, msg, hit, Hub.settings.video.showLabels ? label : null, badge);
        frame.append(Hub.tallyBadge(cam));
        const tile = h('div', { class: 'cam-tile' }, frame, links);
        grid.append(tile);
        const lease = attach(video, cam, (text) => {
          msg.textContent = text;
          msg.hidden = !text;
        });
        tiles.push({ cam, tile, frame, lease });
      }
      paintSelection();
      paintTally();
    }

    function paintSelection() {
      const id = Hub.cams.selectedId();
      tiles.forEach((t) => t.frame.classList.toggle('selected', t.cam.id === id));
    }

    function paintTally() {
      tiles.forEach((t) => {
        const state = tallyOf(t.cam, lastSnap);
        t.frame.classList.toggle('pgm', state === 'pgm');
        t.frame.classList.toggle('pvw', state === 'pvw');
      });
    }

    const offs = [Hub.cams.onList(build), Hub.cams.onSelect(paintSelection)];
    build();

    return {
      el,
      update(snap) {
        lastSnap = snap;
        paintTally();
      },
      settingsChanged() {
        if (buildKey() !== builtKey) build();
      },
      destroy() {
        offs.forEach((f) => f());
        tiles.forEach((t) => t.lease.release());
        tiles = [];
      }
    };
  }

  // ------------------------------------------------------------------ camera control
  function createPtz(ctx) {
    const cameraOnly = Hub.accessRole === 'camera';
    const tabs = h('div', { class: 'cam-tabs', role: 'tablist', 'aria-label': 'Choose a camera' });
    const video = videoEl();
    const msg = h('div', { class: 'cam-msg' });
    const frame = h('div', { class: 'cam-frame ptz-view' }, video, msg);
    const imaging = Hub.createImageControls(video);
    const note = h('div', { class: 'note', hidden: true });
    const speedOut = h('output', { class: 'range-val' });
    const speed = h('input', { type: 'range', class: 'slider', min: 1, max: 10, step: 1, 'aria-label': 'Movement speed' });
    const presetBox = h('div', { class: 'presets' });
    const editBtn = h('button', { class: 'btn small', type: 'button', 'aria-pressed': 'false' }, 'Edit presets');
    let editing = false;
    let lease = null;
    let current = null;
    let sendTimer = null;
    let lastSend = 0;
    let pending = null;

    const cfg = () => Hub.settings.ptz;
    const scale = () => (Number(speed.value) || 5) / 10;

    function sendMove(x, y) {
      const cam = current;
      if (!cam || !Hub.ptz.canControl(cam)) return;
      const tilt = cfg().invertTilt ? -y : y;
      Hub.ptz.move(cam, x * scale(), tilt * scale());
    }

    const joystick = Hub.createJoystick({
      config: cfg,
      onChange(x, y) {
        pending = { x, y };
        if (x === 0 && y === 0) {
          clearTimeout(sendTimer);
          sendTimer = null;
          pending = null;
          if (current && Hub.ptz.canControl(current)) Hub.ptz.stop(current);
          return;
        }
        const wait = 100 - (Date.now() - lastSend);
        if (wait <= 0) flush();
        else if (!sendTimer) sendTimer = setTimeout(flush, wait);
      }
    });

    function flush() {
      sendTimer = null;
      if (!pending) return;
      lastSend = Date.now();
      sendMove(pending.x, pending.y);
      pending = null;
    }

    function holdButton(label, dir, aria) {
      const b = h('button', { class: 'btn zoom-btn', type: 'button', 'aria-label': aria }, label);
      const stop = () => {
        if (b.dataset.on && current) Hub.ptz.zoom(current, 0);
        delete b.dataset.on;
      };
      b.addEventListener('pointerdown', (e) => {
        if (!current || !Hub.ptz.canControl(current)) return;
        b.dataset.on = '1';
        b.setPointerCapture(e.pointerId);
        Hub.ptz.zoom(current, dir * Math.max(0.2, scale()));
      });
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
      b.addEventListener('lostpointercapture', stop);
      b.addEventListener('keydown', (e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && current && Hub.ptz.canControl(current)) {
          b.dataset.on = '1';
          Hub.ptz.zoom(current, dir * Math.max(0.2, scale()));
          e.preventDefault();
        }
      });
      b.addEventListener('keyup', stop);
      b.addEventListener('blur', stop);
      return b;
    }

    const zoomIn = holdButton('Zoom in +', 1, 'Zoom in (hold)');
    const zoomOut = holdButton('Zoom out -', -1, 'Zoom out (hold)');
    const homeBtn = h('button', { class: 'btn', type: 'button', onclick: () => current && Hub.ptz.home(current) }, 'Home');

    function paintSpeed() {
      const v = Number(cfg().speed) || 5;
      speed.value = v;
      speed.style.setProperty('--pct', ((v - 1) / 9) * 100 + '%');
      speedOut.textContent = String(v);
    }
    speed.addEventListener('input', () => {
      speed.style.setProperty('--pct', ((speed.value - 1) / 9) * 100 + '%');
      speedOut.textContent = speed.value;
    });
    speed.addEventListener('change', () => Hub.accessRole === 'controller' && window.hub.setSetting('ptz', 'speed', Number(speed.value)));

    editBtn.addEventListener('click', () => {
      editing = !editing;
      editBtn.setAttribute('aria-pressed', String(editing));
      editBtn.classList.toggle('active', editing);
      editBtn.textContent = editing ? 'Done' : 'Edit presets';
      paintPresets();
    });

    function paintPresets() {
      presetBox.replaceChildren();
      const cam = current;
      if (!cam) return;
      const can = Hub.ptz.canControl(cam);
      const list = Hub.cams.presets(cam.id);
      list.forEach((p, i) => {
        // Network presets are stored on the camera. The remote browser has no thumbnails or names.
        if (cameraOnly) {
          presetBox.append(h('button', {
            class: 'btn preset', type: 'button', disabled: !can,
            'aria-label': 'Recall preset ' + (i + 1),
            onclick: () => Hub.ptz.recall(cam, i)
          }, String(i + 1)));
          return;
        }
        if (!editing) {
          presetBox.append(
            h(
              'button',
              {
                class: 'btn preset' + (p.name || p.data || p.thumbnail ? ' filled' : ''),
                type: 'button',
                disabled: !can,
                title: p.name ? 'Go to ' + p.name : 'Go to preset ' + (i + 1),
                onclick: () => Hub.ptz.recall(cam, i, p.data, p.speed)
              },
              p.thumbnail ? h('img', { class: 'preset-thumb', src: p.thumbnail, alt: '' }) : h('span', { class: 'preset-thumb preset-thumb-empty', 'aria-hidden': 'true' }, 'Preview'),
              h('span', { class: 'preset-n' }, String(i + 1)),
              h('span', { class: 'preset-name' }, p.name || (p.data || p.thumbnail ? 'Preset ' + (i + 1) : 'Empty')),
              h('span', { class: 'preset-speed' }, cam.ptz.type === 'uvc' ? 'Speed ' + p.speed : 'Camera speed')
            )
          );
          return;
        }
        const name = h('input', { type: 'text', maxlength: '24', value: p.name, placeholder: 'Preset ' + (i + 1), 'aria-label': 'Name for preset ' + (i + 1) });
        name.addEventListener('change', () => Hub.cams.setPreset(cam.id, i, { name: name.value.trim() }));
        const presetSpeed = h('select', { 'aria-label': 'Movement speed for preset ' + (i + 1), onchange: () => Hub.cams.setPreset(cam.id, i, { speed: Number(presetSpeed.value) }) },
          ...Array.from({ length: 10 }, (_, n) => h('option', { value: String(n + 1), selected: p.speed === n + 1 }, 'Speed ' + (n + 1)))
        );
        const capture = h('button', { class: 'btn small', type: 'button', onclick: () => {
          if (!video.videoWidth || !video.videoHeight) {
            Hub.log('warn', 'Wait for the camera preview before capturing a preset thumbnail.');
            return;
          }
          const canvas = document.createElement('canvas');
          const width = 320;
          const height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth));
          canvas.width = width;
          canvas.height = height;
          try {
            canvas.getContext('2d').drawImage(video, 0, 0, width, height);
            const thumbnail = canvas.toDataURL('image/jpeg', 0.62);
            if (thumbnail.length > 100000) throw new Error('preview image is too large');
            Hub.cams.setPreset(cam.id, i, { thumbnail });
            paintPresets();
          } catch (_) {
            Hub.log('warn', 'This camera preview cannot be captured as a preset thumbnail.');
          }
        } }, 'Capture preview');
        presetBox.append(
          h(
            'div',
            { class: 'preset-edit' },
            h('span', { class: 'preset-n' }, String(i + 1)),
            name,
            cam.ptz.type === 'uvc' ? presetSpeed : null,
            capture,
            h(
              'button',
              {
                class: 'btn small accent',
                type: 'button',
                disabled: !can,
                onclick: async () => {
                  const data = await Hub.ptz.save(cam, i);
                  if (!data) return;
                  Hub.cams.setPreset(cam.id, i, { data, name: name.value.trim() || 'Preset ' + (i + 1), speed: Number(presetSpeed.value) });
                  Hub.log('info', cam.name + ': saved preset ' + (i + 1));
                  paintPresets();
                }
              },
              'Save position'
            )
          )
        );
      });
    }

    function paintTabs() {
      const list = Hub.cams.list();
      const sel = Hub.cams.selectedId();
      const keepFocus = tabs.contains(document.activeElement);
      tabs.replaceChildren(
        ...list.map((c) =>
          h('button', { class: 'tab' + (c.id === sel ? ' active' : ''), type: 'button', role: 'tab', 'aria-selected': String(c.id === sel), tabindex:c.id===sel?0:-1, onclick: () => Hub.cams.select(c.id) }, c.name, Hub.tallyBadge(c))
        )
      );
      if (keepFocus) tabs.querySelector('[aria-selected="true"]')?.focus();
    }
    tabs.addEventListener('keydown', e => {
      const items=[...tabs.children], i=items.indexOf(e.target);
      if(i<0) return;
      const next={ArrowLeft:(i+items.length-1)%items.length,ArrowRight:(i+1)%items.length,Home:0,End:items.length-1}[e.key];
      if (Number.isInteger(next)) {e.preventDefault();items[next].click();}
    });

    function show() {
      releaseControls();
      if (lease) lease.release();
      lease = null;
      const cam = Hub.cams.selected();
      // A tab switch on an idle desk must not interrupt another operator's network camera.
      if (current && current !== cam && current.ptz?.type === 'uvc') Hub.ptz.stop(current);
      current = cam;
      frame.querySelector('.camera-tally')?.remove();
      frame.append(Hub.tallyBadge(cam));
      paintTabs();
      paintSpeed();
      const can = !!cam && Hub.ptz.canControl(cam);
      joystick.setDisabled(!can);
      [zoomIn, zoomOut, homeBtn, speed].forEach((b) => (b.disabled = !can));
      editBtn.disabled = !cam;
      frame.hidden = !cam || cameraOnly;
      editBtn.hidden = cameraOnly;
      note.hidden = false;
      if (cameraOnly) {
        note.textContent = !cam ? 'Ask the director to add a network camera on the host.' :
          !can ? cam.name + ' has no remote control. USB cameras can only be moved from the host.' :
          'Drag the joystick or hold an arrow key to move. Release to stop.';
      } else if (!cam) {
        note.textContent = 'Add a camera in Settings, then Cameras, to control it here.';
      } else if (!can) {
        note.textContent = cam.name + ' has no motor control set up, so the joystick is off. You can choose USB or network control in Settings, then Cameras.';
      } else {
        note.textContent = cam.name + ': ' + Hub.ptz.describe(cam) + '. Drag the knob to move; push gently for slow, precise movement.';
      }
      imaging.show(cam);
      if (cam && !cameraOnly) lease = attach(video, cam, t => {
        msg.textContent = t;
        msg.hidden = !t;
        if (!cam.ptz.type.startsWith('visca')) imaging.show(cam);
      });
      paintPresets();
    }

    function releaseControls() {
      clearTimeout(sendTimer);
      sendTimer = pending = null;
      joystick.release();
      if (zoomIn.dataset.on || zoomOut.dataset.on) {
        delete zoomIn.dataset.on;
        delete zoomOut.dataset.on;
        if (current) Hub.ptz.zoom(current, 0);
      }
    }
    function halt() {
      releaseControls();
      if (current && Hub.ptz.canControl(current)) Hub.ptz.stop(current);
    }
    const hide = () => { if (document.hidden) releaseControls(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('blur', releaseControls);
    window.addEventListener('pagehide', releaseControls);
    window.addEventListener('stagetrellis:offline', releaseControls);
    window.addEventListener('stagetrellis:locked', halt);
    window.addEventListener('stagetrellis:show-imported',paintPresets);
    const offs = [Hub.cams.onList(show), Hub.cams.onSelect(show), () => window.removeEventListener('stagetrellis:locked', halt),
      () => document.removeEventListener('visibilitychange', hide),
      () => window.removeEventListener('blur', releaseControls),
      () => window.removeEventListener('pagehide', releaseControls),
      () => window.removeEventListener('stagetrellis:offline', releaseControls),
      () => window.removeEventListener('stagetrellis:show-imported',paintPresets)];
    const body = h(
      'div',
      { class: 'ptz-body' },
      h('div', { class: 'ptz-left' }, frame),
      h(
        'div',
        { class: 'ptz-right' },
        joystick.el,
        h('div', { class: 'zoom-row' }, zoomOut, zoomIn),
        h('div', { class: 'speed-row' }, h('span', { class: 'label' }, 'Speed'), speed, speedOut),
        homeBtn
      )
    );
    const el = h(
      'section',
      { class: 'panel', 'aria-label': 'Camera control' },
      Hub.panelHead('Camera control', ctx, 'ptz'),
      tabs,
      body,
      note,
      imaging.el,
      h('div', { class: 'panel-head' }, h('h2', null, cameraOnly ? 'Camera presets' : 'Presets'), editBtn),
      presetBox
    );
    show();

    return {
      el,
      update() {},
      settingsChanged() {
        paintSpeed();
      },
      destroy() {
        offs.forEach((f) => f());
        releaseControls();
        joystick.destroy();
        imaging.destroy();
        if (current?.ptz?.type === 'uvc') Hub.ptz.stop(current);
        if (lease) lease.release();
      }
    };
  }

  Hub.panelFactories.cameras = createCameras;
  Hub.panelFactories.ptz = createPtz;
  Hub.panelTitles.cameras = 'Cameras';
  Hub.panelTitles.ptz = 'Camera control';
})();
