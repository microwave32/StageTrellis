'use strict';
/** Settings > Stills: upload pictures, choose which one the STILL button shows. */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;
  const MAX_W = 1920;
  const MAX_H = 1080;

  function toBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(out);
  }

  // Re-draws the picture on a canvas: it is shrunk to fit 1920x1080, and anything odd inside the file is dropped.
  async function prepare(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_W / bmp.width, MAX_H / bmp.height);
    const w = Math.max(1, Math.round(bmp.width * scale));
    const hgt = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = hgt;
    const c = canvas.getContext('2d');
    c.drawImage(bmp, 0, 0, w, hgt);
    bmp.close();
    const png = file.type === 'image/png';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, png ? 'image/png' : 'image/jpeg', 0.92));
    if (!blob) throw new Error('This picture could not be read');
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function sendToAtem(still, status) {
    const session = Hub.snapshot?.sessionId;
    const signal = Hub.switchSignal();
    // Asked every time: the browser cannot see every on-air use of Media Player 1, such as a key fill.
    if (!window.confirm('Send this picture to the ATEM? It replaces the picture on Media Player 1. If Media Player 1 is live (on Program, or used by a key), the picture changes on air at once.')) return;
    const res = (Hub.snapshot && Hub.snapshot.stillResolution) || { width: 1920, height: 1080 };
    const W = res.width;
    const H = res.height;
    const img = new Image();
    img.src = still.url;
    await img.decode();
    signal.throwIfAborted();
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const c = canvas.getContext('2d');
    c.fillStyle = '#000';
    c.fillRect(0, 0, W, H);
    const k = Math.min(W / img.naturalWidth, H / img.naturalHeight);
    const dw = img.naturalWidth * k;
    const dh = img.naturalHeight * k;
    c.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    const px = c.getImageData(0, 0, W, H).data;
    status.textContent = 'Sending to the ATEM...';
    const r = await window.hub.atemUploadStill(W, H, toBase64(new Uint8Array(px.buffer, px.byteOffset, px.byteLength)), false, session);
    status.textContent = r.ok ? 'Sent. The STILL button now shows this picture from Media Player 1.' : 'Could not send it: ' + r.error;
    status.classList.toggle('bad', !r.ok);
  }

  const titleKey = 'stageTrellis.title.v1';
  function draw(canvas, title) {
    const c = canvas.getContext('2d');
    c.clearRect(0, 0, canvas.width, canvas.height);
    if (!title?.name) return;
    c.save();
    c.scale(canvas.width / 1920, canvas.height / 1080);
    c.fillStyle = '#111821';
    c.fillRect(108, 788, 1024, 174);
    c.fillStyle = title.color;
    c.fillRect(108, 788, 16, 174);
    c.fillStyle = '#ffffff';
    c.font = 'bold 64px system-ui';
    c.fillText(title.name, 164, title.line ? 867 : 897, 924);
    c.font = '36px system-ui';
    c.fillStyle = '#d8e1ed';
    c.fillText(title.line, 166, 925, 924);
    c.restore();
  }
  function currentTitle() {
    try { return JSON.parse(localStorage.getItem(titleKey) || 'null'); } catch (_) { return null; }
  }
  Hub.currentTitle = currentTitle;
  Hub.publishTitle = value => {
    if (Hub.locked || Hub.accessRole !== 'controller' || !Hub.isVirtual()) throw Error('Title control unavailable');
    localStorage.setItem(titleKey, JSON.stringify(value));
    window.dispatchEvent(new Event('stagetrellis:title'));
  };
  Hub.titleOverlay = () => {
    const canvas = h('canvas', { width:1920, height:1080, class:'title-overlay', 'aria-hidden':'true' });
    const paint = () => draw(canvas, currentTitle());
    const sync = e => { if (!e.key || e.key === titleKey) paint(); };
    window.addEventListener('storage', sync);
    window.addEventListener('stagetrellis:title', paint);
    paint();
    return { canvas, destroy() {
      window.removeEventListener('storage', sync);
      window.removeEventListener('stagetrellis:title', paint);
    } };
  };

  function titleEditor() {
    const virtual = Hub.isVirtual();
    const previous = virtual && currentTitle();
    const name = h('input', { placeholder:'Name or headline', maxlength:60, value:previous?.name || '', 'aria-label':'Title name' });
    const line = h('input', { placeholder:'Role or subtitle', maxlength:80, value:previous?.line || '', 'aria-label':'Title subtitle' });
    const color = h('input', { type:'color', value:previous?.color || '#139af5', 'aria-label':'Title accent' });
    const canvas = h('canvas', { class:'title-preview', width:1920, height:1080, 'aria-label':'Lower third preview' });
    const message = h('p', { class:'hint', role:'status' });
    const title = () => ({ name:name.value.trim(), line:line.value.trim(), color:color.value });
    function preview() {
      draw(canvas, title());
      save.disabled = prepare.disabled = !name.value.trim();
    }
    const save = h('button', { class:'btn small', type:'button', onclick:async () => {
      const label = title().name;
      const data = canvas.toDataURL('image/png').split(',')[1];
      const result = await window.hub.uploadStill(label + '.png', data);
      message.textContent = result.ok ? 'Saved to Stills.' : result.error;
    } }, 'Save PNG to Stills');
    function publish(value) {
      if (Hub.locked || Hub.accessRole !== 'controller' || !Hub.isVirtual()) return;
      Hub.publishTitle(value);
      message.textContent = value ? 'Title on virtual Program.' : 'Title removed.';
    }
    const remove = h('button', { type:'button', class:'btn small', hidden:!virtual, onclick:() => {
      if (window.confirm('Remove the title from virtual Program?')) publish(null);
    } }, 'Clear title');
    const prepare = h('button', { type:'button', class:'btn small accent', onclick:async () => {
      if (Hub.locked || Hub.accessRole !== 'controller') return;
      if (virtual) {
        if (window.confirm('Show this title on virtual Program?')) publish(title());
        return;
      }
      const mode = Hub.snapshot?.stillResolution;
      if (!Hub.snapshot?.connected || !mode) { message.textContent = 'Connect an ATEM to prepare DSK 1.'; return; }
      if (mode.width > 1920 || mode.height > 1080) { message.textContent = 'For Ultra HD, load the saved PNG through ATEM Software Control.'; return; }
      if (!window.confirm('Replace ATEM still slot 2 and configure Media Player 1 and DSK 1? The key stays off air.')) return;
      const target = h('canvas', { width:mode.width, height:mode.height });
      draw(target, title());
      const pixels = target.getContext('2d').getImageData(0,0,target.width,target.height).data;
      prepare.disabled = true;
      message.textContent = 'Preparing title…';
      try {
        const r = await window.hub.atemUploadStill(target.width, target.height, toBase64(pixels), true, Hub.snapshot.sessionId);
        message.textContent = r.ok ? 'Prepared. Use DSK 1 in Keys & Macros to put it on air.' : r.error;
      } finally { preview(); }
    } }, virtual ? 'Show title' : 'Prepare DSK 1');
    for (const input of [name,line,color]) input.addEventListener('input',preview);
    preview();
    return h('details', { class:'title-editor', 'data-keep':virtual ? 'title-virtual' : 'title-atem' }, h('summary', null, 'Lower-third editor'),
      h('div', { class:'row' }, name, line, color), canvas, h('div', { class:'row' }, save, prepare, remove), message);
  }

  Hub.renderStillsPane = function () {
    const { list, activeId } = Hub.stills();
    const status = h('div', { class: 'hint', role: 'status' }, '');
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', class: 'file-input', 'aria-label': 'Choose a picture' });
    const uploadBtn = h('button', { class: 'btn small accent', type: 'button' }, 'Upload a still');
    uploadBtn.addEventListener('click', async () => {
      const f = file.files && file.files[0];
      if (!f) return (status.textContent = 'Choose a picture first.');
      if (f.size > 30 * 1024 * 1024) return (status.textContent = 'That picture is over 30 MB. Choose a smaller one.');
      status.classList.remove('bad');
      status.textContent = 'Uploading...';
      try {
        const bytes = await prepare(f);
        const r = await window.hub.uploadStill(f.name, toBase64(bytes));
        status.textContent = r.ok ? 'Added.' : 'Not added: ' + r.error;
        status.classList.toggle('bad', !r.ok);
        file.value = '';
      } catch (err) {
        status.textContent = 'Not added: ' + err.message;
        status.classList.add('bad');
      }
    });

    const atemUp = !Hub.isVirtual() && Hub.snapshot && Hub.snapshot.connected;
    const rows = list.map((s) => {
      const url = '/stills/' + s.id + '.' + s.ext;
      const radio = h('input', { type: 'radio', name: 'active-still', id: 'still-' + s.id, checked: s.id === activeId });
      radio.addEventListener('change', () => window.hub.setActiveStill(s.id));
      return h(
        'div',
        { class: 'still-row' },
        h('img', { class: 'still-thumb', src: url, alt: '' }),
        h('div', { class: 'still-info' }, h('label', { for: 'still-' + s.id }, s.name), h('span', { class: 'hint' }, s.id === activeId ? 'Shown by the STILL button' : '')),
        h('div', { class: 'still-actions' }, radio,
          atemUp ? h('button', { class: 'btn small', type: 'button', onclick: () => sendToAtem({ url }, status).catch((e) => ((status.textContent = 'Could not send it: ' + e.message), status.classList.add('bad'))) }, 'Send to ATEM') : null,
          Hub.confirmButton('Remove', 'Click again to remove', () => window.hub.removeStill(s.id)))
      );
    });

    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Stills')),
      titleEditor(),
      h('div', { class: 'hint' }, 'Upload pictures such as a welcome slide or "We will be right back". The STILL button in the switcher shows the one you pick here. JPEG and PNG work best. Up to 8 stills; large pictures are shrunk to fit 1920x1080.'),
      h('div', { class: 'row' }, file, uploadBtn),
      status,
      ...(rows.length ? rows : [h('p', { class: 'hint' }, 'No stills yet.')]),
      Hub.isVirtual()
        ? h('div', { class: 'hint' }, 'The virtual switcher shows the still straight from this computer.')
        : h('div', { class: 'hint' }, 'With an ATEM, the STILL button selects Media Player 1. Use "Send to ATEM" to put the picture there (needs an ATEM that is connected; this part is untested on real hardware). You can also load stills with ATEM Software Control.')
    ];
  };
})();
