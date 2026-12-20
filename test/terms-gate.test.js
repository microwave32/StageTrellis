'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ACCEPTANCE_KEY, TERMS_VERSION, readAcceptance, saveAcceptance } = require('../public/terms-gate');

function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); }
  };
}

test('terms acceptance is saved with its version and timestamp', () => {
  const store = memoryStorage();
  const record = saveAcceptance(store, '2026-12-10T12:00:00.000Z');
  assert.deepStrictEqual(record, { version: TERMS_VERSION, acceptedAt: '2026-12-10T12:00:00.000Z' });
  assert.deepStrictEqual(readAcceptance(store), record);
  assert.ok(store.getItem(ACCEPTANCE_KEY));
});

test('missing, malformed, stale-version and invalid-date acceptance records are rejected', () => {
  const store = memoryStorage();
  assert.strictEqual(readAcceptance(store), null);
  store.setItem(ACCEPTANCE_KEY, '{');
  assert.strictEqual(readAcceptance(store), null);
  store.setItem(ACCEPTANCE_KEY, JSON.stringify({ version: 'old', acceptedAt: '2026-12-10T12:00:00.000Z' }));
  assert.strictEqual(readAcceptance(store), null);
  store.setItem(ACCEPTANCE_KEY, JSON.stringify({ version: TERMS_VERSION, acceptedAt: 'yesterday maybe' }));
  assert.strictEqual(readAcceptance(store), null);
});

test('a storage failure is handled without claiming that acceptance was persisted', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.strictEqual(readAcceptance(broken), null);
  assert.throws(() => saveAcceptance(broken), /blocked/);
});

function startup(prior=false,keys={}) {
  const store = { ...keys,getItem(key) { return this[key] ?? null; }, setItem(key, value) { this[key]=String(value); } };
  if (prior) saveAcceptance(store);
  const listeners = new Map();
  const scripts = [];
  const classes = new Set();
  const gate = { hidden: false, classList: { add(name) { classes.add(name); } } };
  const app = { hidden: true };
  const checkbox = { checked: false, disabled: false, addEventListener(name, fn) { listeners.set('checkbox:' + name, fn); } };
  const acceptButton = { disabled: true, textContent: '', addEventListener(name, fn) { listeners.set('button:' + name, fn); } };
  const status = { hidden: true, textContent: '', classList: { toggle() {} } };
  const splash={hidden:true}, message={textContent:''};
  const retry={hidden:true,focus(){this.focused=true;},addEventListener(name,fn){listeners.set('retry:'+name,fn);}};
  const elements = { startup:splash,'startup-status':message,'startup-retry':retry,'terms-gate': gate, app, 'terms-checkbox': checkbox, 'terms-accept': acceptButton, 'terms-status': status };
  const doc = {
    getElementById(id) { return elements[id] || null; },
    createElement(tag) { assert.strictEqual(tag, 'script'); return { src: '', onload: null, onerror: null }; },
    body: { appendChild(script) { scripts.push(script); } }
  };
  const window = { document: doc, localStorage: store, sessionStorage: store, addEventListener(name, fn) { listeners.set('window:' + name, fn); },
    setTimeout(fn){listeners.set('timeout',fn);return 1;},clearTimeout(){listeners.delete('timeout');},
    location:{reload(){window.reloaded=true;}} };
  const source = fs.readFileSync(path.join(__dirname, '../public/terms-gate.js'), 'utf8');
  vm.runInNewContext(source, { window });
  return {app,store,window,listeners,scripts,checkbox,acceptButton,gate,splash,message,retry};
}

test('application scripts stay unloaded until the user checks and accepts', () => {
  const {store,listeners,scripts,checkbox,acceptButton,splash}=startup();
  assert.strictEqual(acceptButton.disabled, true);
  assert.equal(splash.hidden,true);
  assert.strictEqual(scripts.length, 0);
  checkbox.checked = true;
  listeners.get('checkbox:change')();
  assert.strictEqual(acceptButton.disabled, false);
  listeners.get('button:click')();
  assert.strictEqual(readAcceptance(store).version, TERMS_VERSION);
  assert.deepStrictEqual(JSON.parse(store.getItem('stageTrellis.shortcuts.v1')),{
    cut:{code:'Enter',shift:false},auto:{code:'Space',shift:false}
  });
  assert.strictEqual(scripts.length, 1);
  assert.strictEqual(scripts[0].src, 'hub-client.js');
  assert.equal(splash.hidden,false);
  listeners.get('window:commandhub:ready')();
  assert.equal(splash.hidden,true);
  assert.equal(listeners.has('timeout'),false);
});

test('new terms acceptance leaves existing operator bindings alone',()=>{
  const key='stageTrellis.shortcuts.v1';
  const custom=JSON.stringify({cut:{code:'KeyX'}});
  for (const prior of [{[key]:custom},{'stageTrellis.workspace.v1':'{}'}]) {
    const {store,checkbox,listeners}=startup(false,prior);
    checkbox.checked=true;
    listeners.get('button:click')();
    assert.equal(store.getItem(key),prior[key] ?? null);
  }
});

test('returning operator sees a retry after script or server startup failure',()=>{
  for(const scriptError of [true,false]) {
    const {app,scripts,splash,gate,message,listeners,retry,window}=startup(true);
    assert.equal(gate.hidden,true);
    if (scriptError) scripts[0].onerror();
    else listeners.get('window:commandhub:failed')({detail:'Service unavailable.'});
    assert.match(message.textContent,scriptError ? /hub-client\.js/ : /Service unavailable/);
    assert.equal(listeners.has('timeout'),false);
    assert.equal(splash.hidden,false);
    assert.equal(app.hidden,true);
    assert.ok(!retry.hidden && retry.focused);
    listeners.get('retry:click')();
    assert.equal(window.reloaded,true);
  }
});

test('a slow startup can finish without a forced reload',()=>{
  const {splash,listeners,retry,window}=startup(true);
  listeners.get('timeout')();
  assert.ok(!retry.hidden && !splash.hidden);
  listeners.get('window:commandhub:ready')();
  assert.equal(splash.hidden,true);
  assert.ok(!window.reloaded);
});
