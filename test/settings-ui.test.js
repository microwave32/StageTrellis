'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = (file) => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Just enough DOM for the settings screens.
function fakeDom() {
  const document = { activeElement: null, addEventListener() {} };
  class El {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.attrs = {}; this.children = []; this.listeners = {}; this.dataset = {}; this.value = ''; this.classList = { add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return this === document.body || !!this.parent?.children.includes(this) && this.parent.isConnected; }
    get id() { return this.attrs.id || ''; }
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
    set textContent(text) { this.children = [String(text)]; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    append(...nodes) { for (const node of nodes) { if (node instanceof El) node.parent = this; this.children.push(node); } }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    replaceWith(node) { const at = this.parent.children.indexOf(this); this.parent.children[at] = node; node.parent = this.parent; }
    all() { return this.children.filter((c) => c instanceof El).flatMap((c) => [c, ...c.all()]); }
    matches(part) {
      const attr = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(part);
      if (attr) return attr[1] in this.attrs && (attr[2] === undefined || this.attrs[attr[1]] === attr[2]);
      return part.startsWith('.') ? (this.className || '').split(' ').includes(part.slice(1)) : this.tagName === part.toUpperCase();
    }
    querySelectorAll(selector) { return this.all().filter((el) => selector.split(',').some((part) => el.matches(part))); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) || null; }
    setSelectionRange() {}
    focus() { document.activeElement = this; }
    remove() {}
  }
  function h(tag, attrs, ...kids) {
    const el = new El(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat().filter((kid) => kid !== null && kid !== undefined && kid !== false));
    return el;
  }
  document.body = new El('body');
  document.createElement = (tag) => new El(tag);
  document.querySelectorAll = () => [];
  return { document, h };
}

test('a redraw keeps focus and unsaved typing, and leaves the scenes pane alone', async () => {
  const { document, h } = fakeDom();
  let scenes = 0;
  const Hub = { h, accessRole: 'controller', schema: [{ id: 'switcher', label: 'Switcher', fields: [{ key: 'speed', label: 'Speed', type: 'text' }] }],
    settings: { switcher: { speed: '5' } }, isVirtual: () => false, windows: { layouts: () => ({}) },
    renderRundown: () => [h('input', { 'aria-label': 'Rundown item name' })],
    renderScenes: () => (scenes++, [h('input', { 'aria-label': 'Scene name' })]) };
  vm.runInNewContext(source('settings-ui.js'), { window: { Hub }, document, navigator: {} });
  const find = (selector) => document.body.querySelector(selector);

  await Hub.openSettings('switcher');
  find('input').focus();
  const before = document.activeElement;
  Hub.settings.switcher.speed = '7';
  Hub.refreshSettingsUI();
  assert.notStrictEqual(document.activeElement, before);
  assert.strictEqual(document.activeElement.id, 'f-switcher-speed');
  assert.strictEqual(document.activeElement.value, '7', 'shows the stored value');

  const typing = document.activeElement;
  Object.assign(typing, { value: '192.0.2', defaultValue: '7', selectionStart: 7, selectionEnd: 7 });
  Hub.refreshSettingsUI();
  assert.strictEqual(find('input'), typing, 'a half-typed field is left alone');
  typing.defaultValue = typing.value;
  Hub.refreshSettingsUI();
  assert.notStrictEqual(find('input'), typing, 'and redrawn once it is committed');

  await Hub.openSettings('layouts');
  find('input').value = 'Sunday';
  Hub.refreshSettingsUI();
  assert.strictEqual(find('input').value, 'Sunday');

  const names = { a: 1, b: 1 };
  Hub.windows.layouts = () => names;
  await Hub.openSettings('layouts');
  const loads = () => document.body.querySelectorAll('button').filter((b) => b.textContent === 'Load');
  loads()[1].focus();
  Hub.refreshSettingsUI();
  assert.strictEqual(document.activeElement, loads()[1]);
  delete names.a;
  names.c = names.d = 1;
  Hub.refreshSettingsUI();
  assert.ok(!loads().includes(document.activeElement), 'focus never moves to another layout');
  names.e = 1;
  find('input').focus();
  Hub.refreshSettingsUI();
  assert.strictEqual(document.activeElement, find('input'), 'a kept field keeps focus when the list changes');

  await Hub.openSettings('rundown');
  find('input').value = 'Choir';
  Hub.refreshSettingsUI();
  assert.strictEqual(find('input').value, 'Choir');

  await Hub.openSettings('scenes');
  find('input').value = 'Sermon';
  Hub.refreshSettingsUI();
  assert.strictEqual(find('input').value, 'Sermon');
  assert.strictEqual(scenes, 1);
  Hub.isVirtual = () => true;
  Hub.refreshSettingsUI();
  assert.strictEqual(scenes, 2, 'a mode change still redraws scenes');
});

function cameraPane() {
  const { document, h } = fakeDom();
  let list = [];
  let next = 0;
  const saved = [];
  const Hub = { h, settings: { multiview: { captureDeviceId: '', boxCount: 1 } }, snapshot: null,
    cams: { list: () => list, set: (value) => (list = value) }, confirmButton: (label, _, onConfirm) => h('button', { onclick: onConfirm }, label),
    tallyBadge: () => h('span'), refreshTallies() {}, currentSnap: () => null };
  const reply = { ok: true };
  const window = { Hub, hub: { saveCameras: async (value) => (saved.push(value), reply) } };
  vm.runInNewContext(source('camera-settings.js'), { window, document,
    crypto: { getRandomValues: (array) => array.map(() => ++next) } });
  const camera = (id, name) => ({ id, name, deviceId: '', atemInput: 0, ptz: { type: 'none', ip: '', port: 0 } });
  let pane;
  const render = () => (pane = h('div', null, Hub.renderCamerasPane([], render)));
  const press = async (label, nth = 0) => { pane.querySelectorAll('button').filter((b) => b.textContent === label)[nth].listeners.click(); await settle(); };
  const type = async (label, value) => { const input = pane.querySelector('[aria-label="' + label + '"]'); input.value = value; input.listeners.change(); await settle(); };
  return { Hub, saved, reply, camera, render, press, type, cameras: () => list, status: () => pane.querySelector('[role="status"]').textContent };
}

test('a removed camera id is never used again', async () => {
  const p = cameraPane();
  p.render();
  await p.press('Add a camera');
  await p.press('Add a camera');
  const removed = p.cameras()[1].id;
  await p.press('Remove', 1);
  await p.press('Add a camera');
  const ids = p.cameras().map((c) => c.id);
  assert.strictEqual(ids.length, 2);
  assert.ok(!ids.includes(removed), ids.join());
  for (const id of ids) assert.match(id, /^[a-z0-9-]{1,40}$/);
});

test('camera edits apply to the latest list, not the one the pane opened with', async () => {
  const p = cameraPane();
  p.Hub.cams.set([p.camera('a', 'Wide')]);
  p.render();
  const elsewhere = p.camera('a', 'Wide');
  elsewhere.ptz.ip = '192.0.2.7';
  p.Hub.cams.set([elsewhere, p.camera('b', 'Added on tablet')]);
  await p.type('Camera name', 'Wide 2');
  assert.deepStrictEqual(Array.from(p.cameras(), (c) => [c.id, c.name, c.ptz.ip]), [['a', 'Wide 2', '192.0.2.7'], ['b', 'Added on tablet', '']]);

  p.render();
  p.Hub.cams.set([p.camera('b', 'Added on tablet')]);
  const saves = p.saved.length;
  await p.type('Camera name', 'Ghost');
  assert.strictEqual(p.saved.length, saves);
  assert.match(p.status(), /removed on another device/);

  p.reply.ok = false;
  p.reply.error = 'disk full';
  await p.type('Camera name', 'Not kept');
  assert.strictEqual(p.cameras()[0].name, 'Added on tablet');
  assert.strictEqual(p.status(), 'Not saved: disk full');
});

test('a scene saved with Stinger selected recalls without sending the transition', async () => {
  const { document, h } = fakeDom();
  const sent = [];
  const me = { program: 1, preview: 2, style: 4, rate: null, inTransition: false };
  const scene = (style) => [{ id: 's', name: 'Choir', state: { program: 3, preview: null, style, rate: 30, virtual: false } }];
  let stored = scene(4);
  const Hub = { h, accessRole: 'controller', isVirtual: () => false, cams: { list: () => [] }, switchSignal: () => new AbortController().signal,
    panelDelay: async () => {}, log() {}, currentSnap: () => ({ connected: true, me, inputs: [{ id: 1 }, { id: 3 }] }),
    send: async (name, args) => { sent.push(name); if (name === 'take') me.program = args.id; return { ok: true }; } };
  const window = { Hub, addEventListener() {}, dispatchEvent() {}, confirm: () => true };
  document.body.classList = { add() {}, remove() {} };
  const localStorage = { getItem: (key) => (key === 'stageTrellis.scenes.v1' ? JSON.stringify(stored) : null), setItem() {} };
  Hub.readStored = (key, fallback) => JSON.parse(localStorage.getItem(key)) || fallback;
  vm.runInNewContext(source('cues.js'), { window, document, localStorage, Event: class {} });
  const recall = async () => {
    const pane = h('div', null, Hub.renderScenes());
    pane.querySelectorAll('button').find((b) => b.textContent === 'Recall').listeners.click();
    await settle();
    return pane.querySelector('[role="status"]').textContent;
  };
  assert.strictEqual(await recall(), 'Completed Choir');
  assert.deepStrictEqual(sent, ['take']);
  me.style = 0;
  assert.match(await recall(), /^Completed Choir\. Stinger was not selected/);
  stored = scene(5);
  assert.strictEqual(await recall(), 'Unsupported transition.');
});

test('Send to ATEM asks first and sends nothing when refused', async () => {
  const { document, h } = fakeDom();
  const asked = [], sent = [];
  let prepared = 0;
  document.createElement = () => ({ getContext: () => ({ fillRect() {}, drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }) });
  const Hub = { h, stills: () => ({ list: [{ id: 'a', ext: 'png', name: 'Welcome' }], activeId: 'a' }), isVirtual: () => false,
    snapshot: { connected: true, sessionId: 1, stillResolution: { width: 1, height: 1 } }, switchSignal: () => new AbortController().signal, confirmButton: (label) => h('button', null, label) };
  let answer = false;
  const window = { Hub, confirm: (text) => (asked.push(text), answer), hub: { atemUploadStill: async (...args) => (sent.push(args), { ok: true }) } };
  const source2 = source('stills-settings.js').replace('titleEditor(),', '');
  vm.runInNewContext(source2, { window, document, btoa, Image: class { async decode() { prepared++; } } });
  const send = async () => { h('div', null, Hub.renderStillsPane()).querySelectorAll('button').find((b) => b.textContent === 'Send to ATEM').listeners.click(); await settle(); };
  await send();
  assert.strictEqual(asked.length, 1);
  assert.match(asked[0], /Media Player 1/);
  assert.strictEqual(prepared + sent.length, 0);
  answer = true;
  await send();
  assert.strictEqual(sent.length, 1);
});

test('the multiview and camera previews share one set of Performance limits', () => {
  const Hub = {};
  const context = { window: { Hub } };
  vm.runInNewContext(source('panels.js'), context);
  vm.runInNewContext(source('streams.js'), context);
  const settings = (preset) => ({ performance: { preset }, multiview: { captureDeviceId: 'x', resolution: '3840x2160', frameRate: '60' },
    video: { previewResolution: '3840x2160', previewFrameRate: '60' } });
  const both = (preset) => {
    Hub.settings = settings(preset);
    const v = Hub.captureConstraints(Hub.settings).video;
    const s = Hub.cameraStreamOptions();
    return [[v.width.ideal, v.height.ideal, v.frameRate.ideal], [s.width, s.height, s.fps]];
  };
  for (const [preset, expected] of [['maximum', [3840, 2160, 60]], ['balanced', [1920, 1080, 30]], ['efficient', [1280, 720, 30]]]) {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(both(preset))), [expected, expected], preset);
  }
  Hub.limitVideo = () => ({ width: 1, height: 2, fps: 3 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(both('maximum'))), [[1, 2, 3], [1, 2, 3]]);
});

test('stored JSON falls back when missing, damaged or the wrong kind', () => {
  const data = { list: '[1]', map: '{"a":1}', bad: '{', text: '"x"', none: 'null' };
  const Hub = {};
  vm.runInNewContext(source('panels.js'), { window: { Hub }, localStorage: { getItem: (key) => data[key] ?? null } });
  const read = (key, fallback) => JSON.stringify(Hub.readStored(key, fallback));
  assert.strictEqual(read('list', []), '[1]');
  assert.strictEqual(read('map', {}), '{"a":1}');
  for (const key of ['bad', 'text', 'none', 'missing', 'map']) assert.strictEqual(read(key, []), '[]', key);
  assert.strictEqual(read('list', {}), '{}');
});
