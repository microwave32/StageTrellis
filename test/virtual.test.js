'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createVirtualSwitcher } = require('../public/virtual');

function make() {
  let t = 0;
  const store = {};
  const sw = createVirtualSwitcher({ now: () => t, fps: () => 30, storage: { getItem: (k) => store[k] || null, setItem: (k, v) => (store[k] = v) } });
  sw.setInputs([1, 2, 3, 4].map((id) => ({ id, shortName: 'C' + id, longName: '' })));
  return { sw, store, tick: (ms) => (t += ms) };
}

test('starts on input 1 with input 2 in preview', () => {
  const { sw } = make();
  const me = sw.snapshot().me;
  assert.strictEqual(me.program, 1);
  assert.strictEqual(me.preview, 2);
  assert.strictEqual(sw.snapshot().connected, true);
});

test('program, preview and cut work and ignore unknown inputs', () => {
  const { sw } = make();
  sw.command('preview', { id: 3 });
  sw.command('preview', { id: 99 });
  assert.strictEqual(sw.snapshot().me.preview, 3);
  sw.command('cut');
  const me = sw.snapshot().me;
  assert.strictEqual(me.program, 3);
  assert.strictEqual(me.preview, 1);
  sw.command('program', { id: 4 });
  assert.strictEqual(sw.snapshot().me.program, 4);
});

test('auto runs for the chosen length and then swaps program and preview', async () => {
  const { sw, tick } = make();
  sw.command('rate', { ms: 100, style: 2 });
  sw.command('auto');
  assert.strictEqual(sw.snapshot().me.inTransition, true);
  tick(50);
  const t = sw.transition();
  assert.strictEqual(t.style, 2);
  assert.ok(t.p > 0.4 && t.p < 0.6, t.p);
  await new Promise((r) => setTimeout(r, 160));
  const me = sw.snapshot().me;
  assert.strictEqual(me.inTransition, false);
  assert.strictEqual(me.program, 2);
  assert.strictEqual(me.preview, 1);
});

test('style and length are validated and remembered', () => {
  const { sw, store } = make();
  sw.command('style', { style: 3 });
  sw.command('style', { style: 9 });
  sw.command('rate', { frames: 9999 }); // ignored: not a valid frame count
  sw.command('rate', { ms: 750 });
  assert.deepStrictEqual(sw.prefs(), { style: 3, ms: 750 });
  sw.command('rate', { ms: 999999 });
  assert.strictEqual(sw.prefs().ms, 20000);
  sw.command('rate', { ms: -5 });
  assert.strictEqual(sw.prefs().ms, 0);
  sw.command('rate', { ms: 333 });
  assert.strictEqual(sw.snapshot().me.rate, 10); // 333ms is 10 frames at 30fps
  assert.deepStrictEqual(JSON.parse(store['stageTrellis.transitionPrefs']), { style: 3, ms: 333 });
});

test('fade to black toggles, and keys/macros are not handled', () => {
  const { sw, tick } = make();
  sw.command('ftb');
  tick(5000);
  assert.strictEqual(sw.fadeToBlack(), 1);
  assert.strictEqual(sw.command('macro', { index: 0 }), false);
  assert.strictEqual(sw.command('dskOnAir', {}), false);
});

test('removing the program input falls back to a valid one', () => {
  const { sw } = make();
  sw.command('program', { id: 4 });
  sw.setInputs([{ id: 1, shortName: 'C1', longName: '' }, { id: 2, shortName: 'C2', longName: '' }]);
  const me = sw.snapshot().me;
  assert.ok([1, 2].includes(me.program) && [1, 2].includes(me.preview) && me.program !== me.preview);
});

test('a zero-length transition is a cut, and old saved lengths (frames) are converted', () => {
  const { sw } = make();
  sw.command('rate', { ms: 0 });
  sw.command('auto');
  assert.strictEqual(sw.snapshot().me.inTransition, false);
  assert.strictEqual(sw.snapshot().me.program, 2);
  const { loadPrefs } = require('../public/virtual');
  assert.deepStrictEqual(loadPrefs({ getItem: () => JSON.stringify({ style: 1, rate: 60 }) }), { style: 1, ms: 2000 });
});

test('cut and auto bring the picture back after fade to black', () => {
  const { sw, tick } = make();
  sw.command('ftb');
  tick(5000);
  assert.strictEqual(sw.fadeToBlack(), 1);
  sw.command('auto');
  assert.strictEqual(sw.fadeToBlack(), 0);
  assert.strictEqual(sw.snapshot().me.inTransition, true);
});

test('program row keeps Preview as is; Auto with the same source explains itself', () => {
  const logs = [];
  let t = 0;
  const sw = createVirtualSwitcher({ now: () => t, fps: () => 30, log: (l, m) => logs.push([l, m]) });
  sw.setInputs([1, 2, 3].map((id) => ({ id, shortName: 'C' + id, longName: 'Cam ' + id })));
  sw.command('program', { id: 3 });
  const me = sw.snapshot().me;
  assert.strictEqual(me.program, 3);
  assert.strictEqual(me.preview, 2);
  sw.command('rate', { ms: 400 });
  sw.command('auto');
  assert.ok(logs.some(([l, m]) => l === 'info' && /Auto transition: Mix, 400 ms, Cam 3 to Cam 2/.test(m)), logs);
  const sw2 = createVirtualSwitcher({ now: () => t, fps: () => 30, log: (l, m) => logs.push([l, m]) });
  sw2.setInputs([{ id: 1, shortName: 'C1', longName: '' }]);
  sw2.command('preview', { id: 1 });
  sw2.command('auto');
  assert.ok(logs.some(([l, m]) => l === 'warn' && /same source|Preview/.test(m)), logs);
});

test('take switches to a source using the chosen transition', async () => {
  const { sw, tick } = make();
  sw.command('rate', { ms: 100, style: 0 });
  sw.command('take', { id: 3 });
  assert.strictEqual(sw.snapshot().me.inTransition, true);
  await new Promise((r) => setTimeout(r, 160));
  const me = sw.snapshot().me;
  assert.strictEqual(me.program, 3);
  assert.strictEqual(me.inTransition, false);
  sw.command('take', { id: 3 }); // already on air: nothing happens
  assert.strictEqual(sw.snapshot().me.inTransition, false);
});

test('program and preview may be the same source, like a real ATEM', () => {
  const { sw } = make();
  sw.command('preview', { id: 2 });
  sw.command('program', { id: 2 });
  const me = sw.snapshot().me;
  assert.strictEqual(me.program, 2);
  assert.strictEqual(me.preview, 2);
});
