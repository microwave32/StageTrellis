'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SettingsStore, SCHEMA, allDefaults } = require('../server/settings');
const { AtemManager } = require('../server/atem');
const { FakeAtem } = require('./helpers/fake-atem');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-')), 'settings.json');
}

test('settings: defaults, set, validation', () => {
  const s = new SettingsStore(tmpFile());
  assert.deepStrictEqual(s.getAll(), allDefaults());
  s.set('multiview', 'frameRate', '30');
  assert.strictEqual(s.get('multiview', 'frameRate'), '30');
  assert.throws(() => s.set('multiview', 'frameRate', '999'));
  assert.throws(() => s.set('nope', 'x', 1));
  assert.throws(() => s.set('connection', 'autoConnect', 'yes'));
});

test('settings: appearance themes validate and persist', () => {
  const file = tmpFile();
  const first = new SettingsStore(file);
  assert.strictEqual(first.get('appearance', 'theme'), 'dark');
  first.set('appearance', 'theme', 'contrast');
  first.flush();
  assert.strictEqual(new SettingsStore(file).get('appearance', 'theme'), 'contrast');
  assert.throws(() => first.set('appearance', 'theme', 'ultraviolet'));
});

test('settings: reset one category leaves the others alone', () => {
  const s = new SettingsStore(tmpFile());
  s.set('multiview', 'frameRate', '30');
  s.set('switcher', 'tileClickAction', 'program');
  s.resetCategory('multiview');
  assert.strictEqual(s.get('multiview', 'frameRate'), '60');
  assert.strictEqual(s.get('switcher', 'tileClickAction'), 'program');
  assert.throws(() => s.resetCategory('nope'));
});

test('settings: reset all restores every default', () => {
  const s = new SettingsStore(tmpFile());
  s.set('switcher', 'tileClickAction', 'program');
  s.set('layout', 'showAudio', false);
  s.resetAll();
  assert.deepStrictEqual(s.getAll(), allDefaults());
});

test('settings: persist to disk and ignore bad saved values', () => {
  const file = tmpFile();
  const a = new SettingsStore(file);
  a.set('connection', 'atemIp', '10.0.0.5');
  a.flush();
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.settings.multiview.frameRate = 'banana';
  fs.writeFileSync(file, JSON.stringify(raw));
  const b = new SettingsStore(file);
  assert.strictEqual(b.get('connection', 'atemIp'), '10.0.0.5');
  assert.strictEqual(b.get('multiview', 'frameRate'), '60');
});

test('settings: an abrupt process exit preserves acknowledged changes without a quit handler', () => {
  const file=tmpFile();
  const child=require('node:child_process').spawnSync(process.execPath,['-e',`
    const {SettingsStore}=require('./server/settings');
    const store=new SettingsStore(process.argv[1]);
    store.set('appearance','theme','night');
    store.setCameras([{id:'wide',name:'Wide'}]);
    store.addStill({id:'001122334455',ext:'png',name:'Welcome'});
    process.exit(0);
  `,file],{cwd:path.resolve(__dirname,'..'),windowsHide:true});
  assert.equal(child.status,0,String(child.stderr));
  const restored=new SettingsStore(file);
  assert.equal(restored.get('appearance','theme'),'night');
  assert.equal(restored.getCameras()[0].name,'Wide');
  assert.equal(restored.getStills().activeId,'001122334455');
  assert.equal(restored.recoveryMessage,'');
});

test('settings: prefer committed changes, recover a damaged file and clear recovery data on factory reset',()=>{
  const file=tmpFile();
  const store=new SettingsStore(file);
  store.set('connection','atemIp','192.0.2.16');
  store.set('appearance','theme','contrast');
  fs.writeFileSync(file+'.tmp',JSON.stringify({settings:{appearance:{theme:'light'}}}));
  assert.equal(new SettingsStore(file).get('appearance','theme'),'contrast');
  fs.writeFileSync(file,'{"settings":');
  const recovered=new SettingsStore(file);
  assert.match(recovered.recoveryMessage,/Recovered/);
  assert.equal(recovered.get('connection','atemIp'),'192.0.2.16');
  assert.equal(recovered.get('appearance','theme'),'contrast');
  assert.equal(fs.readFileSync(file+'.damaged','utf8'),'{"settings":');
  assert.ok(recovered.flush());
  assert.equal(new SettingsStore(file).recoveryMessage,'');
  assert.deepEqual(recovered.wipe(),[]);
  for(const suffix of ['','.recovery','.damaged','.tmp','.recovery.tmp']) assert.ok(!fs.existsSync(file+suffix));
  assert.deepEqual(new SettingsStore(file).getAll(),allDefaults());
});

test('settings: failed writes keep previous configuration and still metadata intact',()=>{
  const file=tmpFile();
  const store=new SettingsStore(file);
  store.set('appearance','theme','night');
  store.addStill({id:'001122334455',ext:'png',name:'Opening'});
  const before=fs.readFileSync(file,'utf8');
  store.flush=()=>false;
  for(const fail of [
    ()=>store.set('appearance','theme','light'),()=>store.resetAll(),
    ()=>store.resetCategory('appearance'),()=>store.setCameras([{id:'wide',name:'Wide'}]),
    ()=>store.addStill({id:'001122334456',ext:'png',name:'Banner'}),
    ()=>store.removeStill('001122334455')
  ]) assert.throws(fail,/Previous configuration retained/);
  assert.equal(store.get('appearance','theme'),'night');
  assert.deepEqual(store.getCameras(),[]);
  assert.equal(store.getStills().list.length,1);
  assert.equal(store.getStills().activeId,'001122334455');
  assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('settings: survives a corrupt settings file', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{not json');
  assert.deepStrictEqual(new SettingsStore(file).getAll(), allDefaults());
});

test('settings: every select default is one of its options', () => {
  for (const cat of SCHEMA) {
    for (const f of cat.fields) {
      if (f.type === 'select') assert.ok(f.options.some((o) => o[0] === f.default), cat.id + '.' + f.key);
    }
  }
});

function connected() {
  const m = new AtemManager({ AtemClass: FakeAtem });
  m.on('log', () => {});
  return new Promise((resolve) => {
    m.on('state', (s) => s.connected && resolve(m));
    m.connect('1.2.3.4');
  });
}

test('atem: retiring a driver isolates late telemetry and errors from the new switcher',async t=>{
  let rejectConnect;
  class Driver extends FakeAtem {
    connect(ip) {
      if (ip==='192.0.2.1') return new Promise((_,reject)=>{rejectConnect=reject;});
      return super.connect();
    }
    destroy() { this.closed=true; this.handlers.disconnected(); }
  }
  const manager=new AtemManager({AtemClass:Driver});
  t.after(()=>manager.disconnect());
  manager.connect('192.0.2.1');
  const old=manager.atem;
  manager.connect('192.0.2.2');
  await new Promise(resolve=>setImmediate(resolve));
  const active=manager.snapshot();
  assert.ok(active.connected && active.sessionId && old.closed);
  const levels=[];
  manager.on('audioLevels',sample=>levels.push(sample));
  rejectConnect(Error('Old connection failed'));
  old.handlers.error(Error('Late error'));
  old.handlers.connected();
  old.handlers.disconnected();
  old.handlers.stateChanged();
  old.handlers.receivedCommands([null]);
  old.state.fairlight={};
  old.handlers.levelChanged({type:'master',levels:{}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(manager.snapshot(),active);
  assert.deepEqual(levels,[]);
  assert.ok(!manager._stateTimer);
  manager.atem.handlers.disconnected();
  assert.equal(manager.snapshot().reconnecting,true);
  manager.disconnect();
  assert.equal(manager.snapshot().reconnecting,false);
});

test('atem: protocol revision is separate from firmware and clears on disconnect', async () => {
  const m=await connected();
  for (const api of [undefined,0,-1,Infinity,2.5,4294967296,'131103']) {
    m.atem.state.info.apiVersion=api;
    assert.equal(m.snapshot().protocolVersion,undefined);
  }
  m.atem.state.info.apiVersion=131103;
  assert.equal(m.snapshot().protocolVersion,'2.31');
  assert.equal(m.snapshot().firmware,undefined);
  m.atem.handlers.disconnected();
  assert.equal(m.snapshot().protocolVersion,undefined);
  m.disconnect();
});

test('atem: snapshot reads inputs, switcher, keys, macros, audio', async () => {
  const m = await connected();
  const s = m.snapshot();
  assert.strictEqual(s.connected, true);
  assert.deepStrictEqual(s.inputs.map((i) => i.id), [1, 2, 3, 4]);
  assert.strictEqual(s.me.program, 1);
  assert.strictEqual(s.me.preview, 2);
  assert.strictEqual(s.me.rate, 30);
  assert.deepStrictEqual(s.dsk, [{ onAir: true, inTransition: false }, { onAir: false, inTransition: false }]);
  assert.deepStrictEqual(s.macros, [{ index: 0, name: 'Start' }]);
  assert.deepStrictEqual(s.audio.map((a) => [a.id, a.name, a.gain, a.mixOption]), [[1, 'CAM1', -6, 1], [2, 'CAM2', 0, 1], [1001, 'MIC 1', 0, 0]]);
  assert.strictEqual(s.audioMasterGain, 0);
  assert.strictEqual(s.macroRecorder.isRecording, false);
  assert.strictEqual(s.macroPlayer.isRunning, false);
});

test('ATEM output telemetry omits stream credentials and guards start and stop', async () => {
  const m = await connected();
  const a = m.atem;
  await assert.rejects(m.command('startStreaming'), /does not report/);
  a.state.streaming = { service:{ key:'privateKey' }, status:{ state:1, error:0 }, stats:{ encodingBitrate:4500000, cacheUsed:9 } };
  a.state.recording = { status:{ state:0, error:0, recordingTimeAvailable:3600 } };
  assert.equal(m.snapshot().streaming.bitrate,4500000);
  assert.equal(m.snapshot().recording.seconds,3600);
  assert.doesNotMatch(JSON.stringify(m.snapshot()),/privateKey/);
  const calls = [];
  const commands = ['startStreaming','startRecording','stopStreaming','stopRecording'];
  for (const cmd of commands) a[cmd] = async () => calls.push(cmd);
  await assert.rejects(m.command('startRecording'), /disk/);
  await assert.rejects(m.command('stopStreaming'), /state changed/);
  a.state.recording.status.error = 2;
  await m.command('startStreaming');
  await m.command('startRecording');
  a.state.streaming.status.state = 4;
  a.state.recording.status.state = 1;
  await m.command('stopStreaming');
  await m.command('stopRecording');
  assert.deepEqual(calls,commands);
});

test('upstream keys use real ATEM command encoders, preserve slots and reject unsafe changes', async () => {
  const m = await connected();
  const sent = [];
  const key = { mixEffectKeyType: 1, onAir:false, fillSource:1, cutSource:2, chromaSettings:{ hue:1234 }, dveSettings:{} };
  const me = m.atem.state.video.mixEffects[0];
  me.upstreamKeyers = [undefined, key];
  const sender = Object.create(require('atem-connection').Atem.prototype);
  sender.sendCommand = async command => sent.push({ name:command.constructor.name, bytes:command.serialize() });
  for (const method of ['OnAir','Type','ChromaSettings','AdvancedChromaProperties','DVESettings','CutSource','FillSource']) {
    const name = 'setUpstreamKeyer' + method;
    m.atem[name] = sender[name].bind(sender);
  }
  const run = (action,value,field) => m.command('upstream',{index:1,action,value,field});
  assert.equal(m.snapshot().usk[0].index,1);
  assert.equal(m.snapshot().usk[0].controls[0].value,1234);
  await run('chroma',1111,'hue');
  assert.match(sent.at(-1).name,/KeyChromaCommand/);
  key.advancedChromaSettings = { properties:{ spillSuppression:500 } };
  await run('chroma',600,'spillSuppression');
  assert.match(sent.at(-1).name,/AdvancedChromaProperties/);
  await assert.rejects(run('chroma',1001,'spillSuppression'),/unsupported/);
  await assert.rejects(run('chroma',0,'hue'),/unsupported/);
  await run('type',3);
  key.mixEffectKeyType = 3;
  await run('fill',3);
  await run('cut',2);
  for (const corner of ['tl','tr','bl','br']) {
    await run('pip',corner);
    const packet = sent.at(-1).bytes;
    assert.equal(packet[5],1);
    assert.equal(packet.readUInt32BE(8),300);
    assert.equal(packet.readInt32BE(16),corner[1] === 'l' ? -10000 : 10000);
    assert.equal(packet.readInt32BE(20),corner[0] === 't' ? 5500 : -5500);
  }
  await run('air',true);
  key.onAir = true;
  await assert.rejects(run('pip','br'),/off air/);
  await assert.rejects(run('fill',1),/off air/);
  await run('air',false);
  me.transitionPosition.inTransition = true;
  await assert.rejects(run('air',true),/transition/);
  await assert.rejects(m.command('upstream',{index:0,action:'air',value:true}),/unavailable/);
  assert.equal(sent.length,11);
});

test('lower thirds prepare an off-air DSK and stop if the media player becomes live', async () => {
  const m = await connected();
  const a = m.atem, calls = [];
  a.videoMode = {width:2,height:1};
  a.state.info.mediaPool = {stillCount:20};
  a.state.inputs[3010] = {}; a.state.inputs[3011] = {};
  a.listVisibleInputs = () => [1];
  const methods = ['uploadStill','setMediaPlayerSource','setDownstreamKeyFillSource','setDownstreamKeyCutSource','setDownstreamKeyGeneralProperties','setDownstreamKeyMaskSettings'];
  for (const method of methods) a[method] = async (...args) => calls.push([method,...args]);
  const prepare = () => m.uploadStill(2,1,Buffer.alloc(8),true);
  await assert.rejects(prepare(),/off air/);
  a.state.video.downstreamKeyers[0].onAir = false;
  await prepare();
  assert.deepEqual(calls.map(c=>c[0]),methods);
  assert.equal(calls[0][1],1);
  assert.deepEqual(calls[2].slice(1),[3010,0]);
  assert.deepEqual(calls[3].slice(1),[3011,0]);
  a.uploadStill = async () => { a.listVisibleInputs = () => [3010]; };
  await assert.rejects(prepare(),/on air/);
  assert.equal(calls.length,6);
});

test('monitor solo never modifies the program mix and rejects unavailable or stale targets', async () => {
  const m = await connected();
  const audio = m.atem.state.audio;
  const before = JSON.stringify(audio.channels);
  await assert.rejects(m.command('audioSolo',{id:1,solo:true}),/unavailable/);
  audio.monitor = { solo:false, soloSource:1 };
  await m.command('audioSolo',{id:1001,solo:true});
  assert.deepEqual(m.snapshot().monitor,{solo:true,source:1001});
  await assert.rejects(m.command('audioSolo',{id:1,solo:false}),/Another/);
  await assert.rejects(m.command('audioSolo',{id:77,solo:true}),/Invalid/);
  await m.command('audioSolo',{id:1001,solo:false});
  assert.equal(m.snapshot().monitor.solo,false);
  assert.equal(JSON.stringify(audio.channels),before);
  assert.deepEqual(m.atem.calls.map(x=>x[0]),['setClassicAudioMixerMonitorProps','setClassicAudioMixerMonitorProps']);
});

test('atem: sparse macro arrays keep the hardware slot index', async () => {
  const m = await connected();
  m.atem.state.macro.macroProperties = { 2: { isUsed: false }, 7: { isUsed: true, name: 'Closing' } };
  assert.deepStrictEqual(m.snapshot().macros, [{ index: 7, name: 'Closing' }]);
});

test('atem: commands call the library with clamped values', async () => {
  const m = await connected();
  await m.command('program', { id: 2 });
  await m.command('cut');
  await m.command('rate', { frames: 9999, style: 0 });
  await m.command('audioGain', { id: 1, gain: 50 });
  await m.command('audioMix', { id: 1001, mixOption: 1 });
  await m.command('audioMasterGain', { gain: 20 });
  await m.command('macroRecordStart', { index: 101, name: ' Sunday Service ', description: 'Opening sequence' });
  await m.command('macroRecordStop');
  await m.command('macroStop');
  await m.command('macroDelete', { index: 101 });
  const calls = m.atem.calls;
  assert.deepStrictEqual(calls[0], ['changeProgramInput', 2, 0]);
  assert.deepStrictEqual(calls[1], ['cut', 0]);
  assert.deepStrictEqual(calls[2], ['setMixTransitionSettings', { rate: 250 }, 0]);
  assert.deepStrictEqual(calls[3], ['setClassicAudioMixerInputProps', 1, { gain: 6 }]);
  assert.deepStrictEqual(calls[4], ['setClassicAudioMixerInputProps', 1001, { mixOption: 1 }]);
  assert.deepStrictEqual(calls[5], ['setClassicAudioMixerMasterProps', { gain: 6 }]);
  assert.deepStrictEqual(calls[6], ['macroStartRecord', 99, 'Sunday Service', 'Opening sequence']);
  assert.deepStrictEqual(calls[7], ['macroStopRecord']);
  assert.deepStrictEqual(calls[8], ['macroStop']);
  assert.deepStrictEqual(calls[9], ['macroDelete', 99]);
  await assert.rejects(() => m.command('macroRecordStart', { index: 1, name: '  ' }), /macro name/);
  await assert.rejects(() => m.command('bogus'));
});

test('atem: a duration change under Stinger is refused and leaves the DVE rate alone', async () => {
  const m = await connected();
  m.atem.setDVETransitionSettings = async (...args) => m.atem.calls.push(['setDVETransitionSettings', ...args]);
  await assert.rejects(m.command('rate', { frames: 50, style: 4 }), /Stinger/);
  assert.deepEqual(m.atem.calls, []);
  await m.command('rate', { frames: 50, style: 3 });
  assert.deepEqual(m.atem.calls, [['setDVETransitionSettings', { rate: 50 }, 0]]);
});

test('atem: take waits for delayed Preview feedback and times out without Auto when unconfirmed', async t => {
  const m=await connected();
  t.after(()=>m.disconnect());
  const a=m.atem;
  const change=a.changePreviewInput;
  a.changePreviewInput=async (...args)=>{ setTimeout(()=>change(...args),45); };
  await m.command('take',{id:3});
  assert.deepStrictEqual(a.calls,[['changePreviewInput',3,0],['autoTransition',0]]);
  assert.equal(m.snapshot().me.program,3);
  a.changePreviewInput=async ()=>{};
  await assert.rejects(m.command('take',{id:4}),/did not confirm Preview/);
  assert.equal(m.snapshot().me.program,3);
  assert.equal(a.calls.filter(([name])=>name==='autoTransition').length,1);
  a.changePreviewInput=change;
  await m.command('take',{id:2});
  assert.equal(m.snapshot().me.program,2);
});

test('atem: a late Preview acknowledgement cannot resume a timed-out take',async t=>{
  const m=await connected();
  t.after(()=>m.disconnect());
  const a=m.atem;
  const change=a.changePreviewInput;
  let acknowledge;
  a.changePreviewInput=async (...args)=>{
    await change(...args);
    await new Promise(resolve=>{acknowledge=resolve;});
  };
  await assert.rejects(m.command('take',{id:3}),/did not confirm Preview/);
  acknowledge();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepStrictEqual(a.calls,[['changePreviewInput',3,0]]);
  assert.equal(m.snapshot().me.program,1);
});

test('atem: same-session bus changes and manual transitions interrupt a take before Auto',async t=>{
  const m=await connected();
  t.after(()=>m.disconnect());
  const a=m.atem;
  const me=a.state.video.mixEffects[0];
  const change=a.changePreviewInput;
  a.changePreviewInput=async (...args)=>{ await change(...args); await change(4,0); };
  await assert.rejects(m.command('take',{id:3}),/Preview changed/);
  assert.equal(me.programInput,1);
  a.changePreviewInput=async (...args)=>{ await change(...args); me.programInput=4; };
  await assert.rejects(m.command('take',{id:3}),/Program changed/);
  a.changePreviewInput=async (...args)=>{ await change(...args); me.transitionPosition.inTransition=true; };
  await assert.rejects(m.command('take',{id:2}),/transition is already in progress/);
  me.transitionPosition.inTransition=false;
  a.changePreviewInput=async (...args)=>{ await change(...args); me.fadeToBlack.isFullyBlack=true; };
  await assert.rejects(m.command('take',{id:3}),/Fade to Black changed/);
  me.fadeToBlack.isFullyBlack=false;
  a.changePreviewInput=change;
  me.transitionProperties.nextSelection=[2];
  a.setTransitionStyle=async ()=>{ await change(1,0); };
  await assert.rejects(m.command('take',{id:2}),/Preview changed/);
  assert.equal(me.programInput,4);
  assert.ok(!a.calls.some(([name])=>name==='autoTransition'));
});

test('atem: competing takes are rejected and a manual command supersedes an unconfirmed take',async t=>{
  const m=await connected();
  t.after(()=>m.disconnect());
  const a=m.atem;
  const change=a.changePreviewInput;
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  a.changePreviewInput=async (...args)=>{
    await change(...args);
    if (args[0]===3) await hold;
  };
  const taking=m.command('take',{id:3});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(m.snapshot().me.preview,3);
  await assert.rejects(m.command('take',{id:4}),/already pending/);
  // Manual Preview remains responsive even if the driver has not reported its result.
  a.changePreviewInput=async ()=>{};
  await m.command('preview',{id:2});
  release();
  await assert.rejects(taking,/cancelled by another command/);
  assert.deepStrictEqual(a.calls,[['changePreviewInput',3,0]]);
  assert.equal(m.snapshot().me.program,1);
});

test('atem: reconnect during a take never starts Auto on the new session', async t => {
  const m = await connected();
  t.after(()=>m.disconnect());
  const a = m.atem;
  const initial = m.snapshot().sessionId;
  const reconnect = () => { a.handlers.disconnected(); a.handlers.connected(); };
  const preview = a.changePreviewInput;
  a.changePreviewInput = async (...args) => { await preview(...args); reconnect(); };
  await assert.rejects(m.command('take',{id:3}),/connection changed/);
  assert.notEqual(m.snapshot().sessionId,initial);
  assert.equal(m.snapshot().me.preview,3);
  assert.equal(m.snapshot().me.program,1);
  assert.ok(!a.calls.some(([name])=>name==='autoTransition'));
  a.state.video.mixEffects[0].transitionProperties.nextSelection=[2];
  a.setTransitionStyle = async () => reconnect();
  await assert.rejects(m.command('auto'),/connection changed/);
  assert.ok(!a.calls.some(([name])=>name==='autoTransition'));
  a.state.video.mixEffects[0].fadeToBlack.isFullyBlack=true;
  a.fadeToBlack = async () => reconnect();
  await assert.rejects(m.command('cut'),/connection changed/);
  assert.equal(m.snapshot().me.program,1);
});

test('atem: reconnect interrupts rate and still workflows before the second command',async t=>{
  const m=await connected();
  t.after(()=>m.disconnect());
  const a=m.atem;
  const reconnect=async()=>{a.handlers.disconnected();a.handlers.connected();};
  a.setMixTransitionSettings=reconnect;
  a.setFadeToBlackRate=async()=>assert.fail('updated fade timing on a different connection');
  await assert.rejects(m.command('rate',{frames:25}),/connection changed/);
  a.videoMode={width:1,height:1};
  a.uploadStill=reconnect;
  a.setMediaPlayerSource=async()=>assert.fail('changed the player after reconnection');
  await assert.rejects(m.uploadStill(1,1,Buffer.alloc(4)),/connection changed/);
});

test('atem: commands fail clearly when not connected', async () => {
  const m = new AtemManager({ AtemClass: FakeAtem });
  await assert.rejects(() => m.command('cut'), /Not connected/);
});

test('atem: take puts the source on Preview then runs Auto, and skips the source already on air', async () => {
  const m = await connected();
  m.atem.calls.length = 0;
  const onAir = m.snapshot().me.program;
  await m.command('take', { id: onAir });
  assert.ok(!m.atem.calls.some((c) => c[0] === 'autoTransition'));
  const other = m.snapshot().me.preview === onAir ? onAir + 1 : m.snapshot().me.preview;
  await m.command('take', { id: other });
  const names = m.atem.calls.map((c) => c[0]);
  assert.ok(names.indexOf('changePreviewInput') < names.indexOf('autoTransition'));
});

test('atem: a classic fader at minus infinity reaches the panel as its lowest level', async () => {
  const m = await connected();
  m.atem.state.audio.channels[1].gain = -Infinity;
  m.atem.state.audio.master.gain = -Infinity;
  const s = JSON.parse(JSON.stringify(m.snapshot()));
  assert.equal(s.audio[0].gain, -60);
  assert.equal(s.audioMasterGain, -60);
});

test('atem: Fade to Black is cleared once and never re-sent while the picture is coming back', async () => {
  const m = await connected();
  const a = m.atem;
  const report = (isFullyBlack, inTransition) => {
    a.state.video.mixEffects[0].fadeToBlack = { isFullyBlack, inTransition };
    a.handlers.stateChanged();
  };
  const sent = async (name) => {
    a.calls.length = 0;
    await m.command(name);
    return a.calls.filter(([call]) => call === 'fadeToBlack').length;
  };
  report(true, false);
  assert.equal(await sent('cut'), 1);
  report(false, true); // our own fade back to the picture
  assert.equal(await sent('cut'), 0);
  assert.equal(await sent('auto'), 0);
  report(false, false);
  report(false, true); // someone fades to black on the switcher itself
  assert.equal(await sent('cut'), 1);
  assert.equal(await sent('cut'), 0);
  report(false, false);
  report(true, false);
  report(false, true); // and someone brings the picture back
  assert.equal(await sent('cut'), 0);
  assert.equal(await sent('ftb'), 1); // reversed from the panel, so it is heading to black again
  assert.equal(await sent('cut'), 1);
});

async function fullyBlack() {
  const m = await connected();
  const a = m.atem;
  const report = (isFullyBlack, inTransition) => {
    a.state.video.mixEffects[0].fadeToBlack = { isFullyBlack, inTransition };
    a.handlers.stateChanged();
  };
  report(true, false);
  a.calls.length = 0;
  return { m, a, report, names: () => a.calls.map(([name]) => name) };
}

test('atem: commands sent before the ATEM reports the fade clear Fade to Black only once', async () => {
  for (const second of ['cut', 'auto']) {
    const { m, names } = await fullyBlack();
    await m.command('cut'); // its own bus update still says fully black
    await m.command(second);
    assert.equal(names().filter((name) => name === 'fadeToBlack').length, 1, second);
  }
});

test('atem: a refused Fade to Black command is tried again and never cuts into black', async () => {
  const { m, a, names } = await fullyBlack();
  const send = a.fadeToBlack;
  let refuse;
  a.fadeToBlack = () => new Promise((_, reject) => { refuse = reject; });
  const both = Promise.allSettled([m.command('cut'), m.command('cut')]); // the second waits for the first one's fade
  refuse(Error('refused'));
  assert.deepEqual((await both).map((r) => r.status), ['rejected', 'rejected']);
  assert.deepEqual(names(), []);
  a.fadeToBlack = send;
  await m.command('cut');
  assert.deepEqual(names(), ['fadeToBlack', 'cut']);
});

test('atem: a slow acknowledgement holds the fade, and one the ATEM ignores is sent again', async (t) => {
  const { m, a, names } = await fullyBlack();
  const send = a.fadeToBlack;
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  let acknowledge;
  a.fadeToBlack = (...args) => { send(...args); return new Promise((resolve) => { acknowledge = resolve; }); };
  const first = m.command('cut');
  now = 5000;
  const second = m.command('cut');
  acknowledge();
  await Promise.all([first, second]);
  assert.deepEqual(names(), ['fadeToBlack', 'cut', 'cut']);
  a.fadeToBlack = send;
  now += 1001; // still fully black a second after the ATEM accepted it
  await m.command('cut');
  assert.equal(names().filter((name) => name === 'fadeToBlack').length, 2);
});

test('atem: a cut straight after pressing Fade to Black brings the picture back', async () => {
  const { m, report, names } = await fullyBlack();
  report(false, false);
  await m.command('ftb');
  await m.command('cut');
  assert.deepEqual(names(), ['fadeToBlack', 'fadeToBlack', 'cut']);
});

test('atem: a new connection forgets a fade sent on the old one', async () => {
  const { m, a, names } = await fullyBlack();
  await m.command('cut');
  a.handlers.disconnected();
  a.handlers.connected();
  a.calls.length = 0;
  await m.command('cut');
  assert.deepEqual(names(), ['fadeToBlack', 'cut']);
});

test('atem: Take waits for a pending manual fade and stops on refusal', async () => {
  const { m, a, report, names } = await fullyBlack();
  report(false, false);
  let refuse;
  a.fadeToBlack = async () => {
    a.calls.push(['fadeToBlack']);
    if (!refuse) await new Promise((_, reject) => { refuse = reject; });
  };
  const results = Promise.allSettled([m.command('ftb'), m.command('take', { id:3 })]);
  refuse(Error('refused'));
  assert.deepEqual((await results).map(r => r.status), ['rejected', 'rejected']);
  assert.deepEqual(names(), ['fadeToBlack']);
});

test('atem: a refused reversal during a fade does not suppress a retry', async () => {
  const { m, a, report, names } = await fullyBlack();
  report(false, false);
  report(false, true);
  const send = a.fadeToBlack;
  a.fadeToBlack = async () => { await Promise.resolve(); report(false, true); throw Error('refused'); };
  await assert.rejects(m.command('auto'), /refused/);
  a.fadeToBlack = send;
  await m.command('cut');
  assert.deepEqual(names(), ['fadeToBlack', 'cut']);
});

test('atem: Take after two manual toggles tolerates late reports of the return fade', async () => {
  const { m, a, report, names } = await fullyBlack();
  report(false, false);
  await m.command('ftb');
  await m.command('ftb');
  const preview = a.changePreviewInput;
  a.changePreviewInput = async (...args) => { await preview(...args); report(false, true); };
  await m.command('take', {id:3});
  assert.deepEqual(names(), ['fadeToBlack','fadeToBlack','changePreviewInput','autoTransition']);
});

test('atem: Take must stop if black is reached again after the picture returned', async () => {
  const { m, a, report, names } = await fullyBlack();
  const preview = a.changePreviewInput;
  a.changePreviewInput = async (...args) => { await preview(...args); report(false, false); report(true, false); };
  await assert.rejects(m.command('take', {id:3}), /Fade to Black changed/);
  assert.ok(!names().includes('autoTransition'));
});

test('atem: a failed rapid reversal preserves the accepted fade for the next Cut', async () => {
  const {m,a,report,names} = await fullyBlack();
  report(false,false);
  await m.command('ftb');
  const send=a.fadeToBlack;
  a.fadeToBlack=async()=>{ throw Error('refused'); };
  await assert.rejects(m.command('take',{id:3}), /refused/);
  a.fadeToBlack=send;
  await m.command('cut');
  assert.deepEqual(names(),['fadeToBlack','fadeToBlack','cut']);
});

test('atem: waiting for a manual fade cannot replay a cancelled Take or cross a session', async () => {
  for (const reconnect of [false,true]) {
    const {m,a,report,names}=await fullyBlack();
    report(false,false);
    let accept;
    a.fadeToBlack=()=>new Promise(resolve=>{ accept=resolve; });
    const fade=m.command('ftb');
    const take=m.command('take',{id:3});
    if (reconnect) { a.handlers.disconnected(); a.handlers.connected(); }
    else await assert.rejects(m.command('ftb'),/pending/);
    accept();
    await Promise.allSettled([fade]);
    await assert.rejects(take,reconnect ? /connection changed/ : /cancelled/);
    assert.ok(!names().includes('autoTransition'));
  }
});
