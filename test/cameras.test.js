'use strict';
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ViscaClient, panTilt, zoom, home, preset } = require('../server/visca');
const { normalizeCameras, SettingsStore, isValidIPv4 } = require('../server/settings');
const { createApp } = require('../server/server');
const { FakeAtem } = require('./helpers/fake-atem');

test('preset storage, legacy export and staged import retain only valid controls and presentation fields',()=>{
  const values=new Map();
  const localStorage={ getItem:key=>values.get(key), setItem:(key,value)=>values.set(key,value) };
  const Hub={log:assert.fail};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../public/cameras.js'),'utf8'),{window:{Hub},localStorage});
  const cams=Hub.cams;
  cams.set([{id:'desk',ptz:{type:'uvc'}},{id:'speaker',ptz:{type:'visca-sony'}}]);
  const jpeg='data:image/jpeg;base64,/9j/2Q==';
  const patch={name:'Lectern',speed:7,thumbnail:jpeg,secret:'sensitive',data:{pan:0,tilt:-3.25,zoom:4,password:'sensitive'}};
  cams.setPreset('desk',0,patch);
  cams.setPreset('speaker',0,patch);
  cams.setPreset('desk',1,{thumbnail:'https://camera.local/sensitive',data:{zoom:Infinity,pan:'4',tilt:NaN}});
  cams.setPreset('desk',8,patch);
  const saved=JSON.parse(values.get('stageTrellis.presets.desk'));
  assert.equal(saved.length,8);
  assert.deepStrictEqual(saved[0],{name:'Lectern',speed:7,thumbnail:jpeg,data:{pan:0,tilt:-3.25,zoom:4}});
  assert.equal(saved[1].thumbnail,'');
  assert.equal(saved[1].data,null);
  assert.deepStrictEqual(JSON.parse(values.get('stageTrellis.presets.speaker'))[0].data,{});
  assert.doesNotMatch([...values.values()].join(''),/sensitive/);

  // Previously stored records may contain fields that the current UI never writes.
  values.set('stageTrellis.presets.desk',JSON.stringify([patch]));
  assert.doesNotMatch(JSON.stringify(cams.exportPresets()),/sensitive/);
  assert.match(values.get('stageTrellis.presets.desk'),/sensitive/,'export leaves original storage alone');
  const staged=new Map();
  const imported=[{id:'desk',ptz:{type:'visca-raw'}},{id:'new',ptz:{type:'uvc'}}];
  assert.equal(cams.importPresets({desk:[patch],new:[patch]},imported,{setItem:(key,value)=>staged.set(key,value)}),true);
  assert.deepStrictEqual(JSON.parse(staged.get('stageTrellis.presets.desk'))[0].data,{});
  assert.deepStrictEqual(JSON.parse(staged.get('stageTrellis.presets.new'))[0],saved[0]);
  assert.doesNotMatch([...staged.values()].join(''),/sensitive/);
});

test('camera configuration drops credential fields before writing settings and recovery copies',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-presets-'));
  try {
    const file=path.join(dir,'settings.json');
    const store=new SettingsStore(file);
    store.setCameras([{id:'desk',name:'Desk',password:'sensitive',ptz:{type:'visca-raw',ip:'192.0.2.5',username:'sensitive',password:'sensitive'}}]);
    for (const copy of [file,file+'.recovery']) {
      const text=fs.readFileSync(copy,'utf8');
      assert.doesNotMatch(text,/sensitive/);
      assert.equal(JSON.parse(text).cameras[0].ptz.ip,'192.0.2.5');
    }
  } finally {
    for(const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,file));
    fs.rmdirSync(dir);
  }
});

test('USB camera image controls set modes first, verify actual readings and reject unsupported adjustments',async()=>{
  const panel = new AbortController();
  const Hub={panelSignal:()=>panel.signal};
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../public/imaging.js'),'utf8'),{window:{Hub}});
  const {applyUsb,compare}=Hub.imageTools;
  const caps={whiteBalanceMode:['manual','continuous'],colorTemperature:{min:2500,max:8000,step:50},focusMode:['manual','continuous'],focusDistance:{min:0,max:10,step:0.1}};
  const values={whiteBalanceMode:'continuous',focusMode:'continuous'};
  const sent=[];
  const track={getCapabilities:()=>caps,getSettings:()=>values,applyConstraints:async ({advanced:[settings]})=>{
    sent.push(Object.keys(settings)); Object.assign(values,settings);
  }};
  await assert.rejects(applyUsb(track,{colorTemperature:4500}),/modes/);
  await assert.rejects(applyUsb(track,{whiteBalanceMode:'manual',colorTemperature:8900}),/ranges/);
  await assert.rejects(applyUsb(track,{iris:42}),/ranges/);
  assert.equal(sent.length,0);
  await applyUsb(track,{whiteBalanceMode:'manual',colorTemperature:4500,focusMode:'manual',focusDistance:2.5});
  assert.deepEqual(sent[0],['whiteBalanceMode','focusMode']);
  assert.equal(values.colorTemperature,4500);
  assert.equal(values.focusDistance,2.5);
  track.applyConstraints=async()=>{};
  await assert.rejects(applyUsb(track,{focusDistance:5}),/did not confirm/);
  let attempts=0;
  track.applyConstraints=async()=>{ attempts++; panel.abort(); };
  await assert.rejects(applyUsb(track,{focusMode:'manual',focusDistance:3}),/interrupted/);
  assert.equal(attempts,1);
  assert.match(compare([100,100,100],[101,102,100]),/match within/);
  assert.match(compare([120,120,120],[155,145,128]),/Reduce exposure.*Cool/);
  assert.match(compare([120,120,120],[80,80,90]),/Raise exposure.*Warm/);
  assert.match(compare([255,255,255],[100,100,100]),/clipped/);
});

test('shared previews recover once after unplug and stop retrying when closed', async () => {
  const Hub = { panelFactories:{}, panelTitles:{}, settings:{ video:{ previewResolution:'640x480', previewFrameRate:30 }, performance:{} } };
  const pending = new Set();
  const tracks = [];
  const context = { window:{ Hub }, setTimeout: fn => { pending.add(fn); return fn; }, clearTimeout: fn => pending.delete(fn),
    navigator:{ mediaDevices:{ getUserMedia: async () => {
      const track = Object.assign(new EventTarget(), { stop() {} });
      tracks.push(track);
      return { getVideoTracks: () => [track], getTracks: () => [track] };
    } } } };
  for (const file of ['panels','streams','cameras-panels']) require('vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../public/' + file + '.js'),'utf8'),context);
  const videos = [0,1].map(() => ({ play: async () => {} }));
  const handles = videos.map(video => Hub.attachCamera(video,{id:'cam',deviceId:'a',ptz:{type:'uvc'}},()=>{}));
  await new Promise(setImmediate);
  assert.equal(tracks.length,1);
  tracks[0].dispatchEvent(new Event('ended'));
  assert.ok(videos.every(v => v.srcObject === null));
  assert.match(Hub.cameraStatus('cam'),/retrying/);
  for (const fn of pending) fn();
  pending.clear();
  await new Promise(setImmediate);
  assert.equal(tracks.length,2);
  assert.equal(Hub.cameraStatus('cam'),'Live');
  tracks[1].dispatchEvent(new Event('ended'));
  handles.forEach(h => h.release());
  assert.equal(pending.size,0);
  assert.equal(Hub.cameraStatus('cam'),'No preview open');
});

test('USB preset speed controls intermediate steps, stop cancels recall and limits clamp', async () => {
  const moves = [];
  const track = {
    getCapabilities: () => ({ pan: { min: 0, max: 100, step: 1 } }),
    getSettings: () => ({ pan: 0 }),
    applyConstraints: async ({ advanced }) => moves.push(advanced[0].pan)
  };
  let panel = new AbortController();
  const Hub = { panelSignal:()=>panel.signal, cameraStreamOptions: () => ({}), log: assert.fail,
    streams: { acquire: async () => ({ stream: { getVideoTracks: () => [track] }, release() {} }) } };
  const window = Object.assign(new EventTarget(),{Hub});
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../public/ptz.js'),'utf8'),
    { window, setTimeout: setImmediate, clearInterval });
  const cam = { id:'cam', deviceId:'usb', ptz:{ type:'uvc' } };
  await Hub.ptz.recall(cam, 0, { pan: 150 }, 10);
  assert.equal(moves.at(-1),100);
  const fast = moves.length;
  assert.ok(fast > 1);
  moves.length = 0;
  await Hub.ptz.recall(cam, 1, { pan: 0 }, 5);
  assert.ok(moves.length > fast);
  const pending = Hub.ptz.recall(cam, 0, { pan: 100 }, 5);
  await Hub.ptz.stop(cam);
  await pending;
  assert.equal(moves.at(-1),0);
  const lockAndUnlock = () => {
    panel.abort();
    window.dispatchEvent(new Event('stagetrellis:locked'));
    panel = new AbortController();
  };
  const starting = Hub.ptz.recall(cam,0,{pan:100});
  lockAndUnlock();
  assert.equal(await starting,null);
  assert.equal(moves.at(-1),0);
  track.applyConstraints = async ({advanced}) => { moves.push(advanced[0].pan); lockAndUnlock(); };
  const count = moves.length;
  assert.equal((await Hub.ptz.recall(cam,0,{pan:100})).ok,false);
  assert.equal(moves.length,count+1);
  Hub.ptz.releaseAll();
});

const hex = (b) => Buffer.from(b).toString('hex');

test('visca: pan/tilt bytes', () => {
  assert.strictEqual(hex(panTilt(1, 0)), '81010601' + '18' + '01' + '02' + '03' + 'ff'); // full right, tilt stopped
  assert.strictEqual(hex(panTilt(-1, 1)), '81010601' + '18' + '14' + '01' + '01' + 'ff'); // full left and up
  assert.strictEqual(hex(panTilt(0, -1)), '81010601' + '01' + '14' + '03' + '02' + 'ff'); // down
  assert.strictEqual(hex(panTilt(0, 0)), '810106010101' + '0303' + 'ff'); // stop
  assert.strictEqual(hex(panTilt(5, -9)), hex(panTilt(1, -1))); // clamped
  assert.strictEqual(hex(panTilt('x', undefined)), hex(panTilt(0, 0))); // junk becomes stop
});

test('visca: zoom, home and preset bytes', () => {
  assert.strictEqual(hex(zoom(1)), '81010407' + '27' + 'ff');
  assert.strictEqual(hex(zoom(-1)), '81010407' + '37' + 'ff');
  assert.strictEqual(hex(zoom(0)), '81010407' + '00' + 'ff');
  assert.strictEqual(hex(home()), '81010604ff');
  assert.strictEqual(hex(preset('recall', 3)), '8101043f0203ff');
  assert.strictEqual(hex(preset('save', 15)), '8101043f010fff');
  assert.throws(() => preset('recall', 16));
  assert.throws(() => preset('recall', 'a'));
});

function listen() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const packets = [];
    socket.on('message', (m) => packets.push(Buffer.from(m)));
    socket.bind(0, '127.0.0.1', () => resolve({ socket, packets, port: socket.address().port }));
  });
}

async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}

test('VISCA image controls validate all fields before sending ordered mode and direct commands', async () => {
  const {socket,packets,port} = await listen();
  const client = new ViscaClient();
  const cam = {name:'Wide',ptz:{type:'visca-raw',ip:'127.0.0.1',port}};
  try {
    for (const bad of [{}, {iris:5}, {whiteBalanceMode:'auto',blueGain:42}, {focusMode:'manual',focusPosition:65536},
      {whiteBalanceMode:'toString'}, {exposureMode:'iris',iris:256}, {pan:1}]) {
      await assert.rejects(client.run(cam,'image',bad),/Invalid/);
    }
    const apply = client.run(cam,'image',{blueGain:120,redGain:65,whiteBalanceMode:'manual',iris:13,
      exposureMode:'iris',focusPosition:0x42af,focusMode:'manual'});
    await assert.rejects(client.run(cam,'image',{focusMode:'auto'}),/already/);
    await apply;
    await waitFor(()=>packets.length>=7);
    assert.deepEqual(packets.map(hex),['8101043505ff','8101044300000401ff','8101044400000708ff',
      '810104390bff','8101044b0000000dff','8101043803ff','8101044804020a0fff']);
  } finally { client.close(); socket.close(); }
});

test('visca: raw mode sends bare bytes over UDP', async () => {
  const { socket, packets, port } = await listen();
  const client = new ViscaClient();
  try {
    const cam = { name: 'A', ptz: { type: 'visca-raw', ip: '127.0.0.1', port } };
    await client.run(cam, 'move', { pan: 1, tilt: 0 });
    await client.run(cam, 'recall', { n: 2 });
    await waitFor(() => packets.length >= 3);
    assert.strictEqual(hex(packets[0]), '810106011801' + '0203' + 'ff');
    assert.strictEqual(hex(packets[1]), hex(panTilt(0, 0)));
    assert.strictEqual(hex(packets[2]), '8101043f0202ff');
  } finally {
    client.close();
    socket.close();
  }
});

test('visca: sony mode resets the sequence once, then numbers commands', async () => {
  const { socket, packets, port } = await listen();
  const client = new ViscaClient();
  try {
    const cam = { name: 'A', ptz: { type: 'visca-sony', ip: '127.0.0.1', port } };
    await client.run(cam, 'home');
    await client.run(cam, 'zoom', { v: 1 });
    await waitFor(() => packets.length >= 3);
    assert.strictEqual(hex(packets[0]), '0200' + '0001' + '00000000' + '01'); // reset
    assert.strictEqual(hex(packets[1]), '0100' + '0005' + '00000001' + '81010604ff');
    assert.strictEqual(hex(packets[2]), '0100' + '0006' + '00000002' + '81010407' + '27' + 'ff');
  } finally {
    client.close();
    socket.close();
  }
});

test('visca: stop sends pan/tilt stop and zoom stop; bad cameras are refused', async () => {
  const { socket, packets, port } = await listen();
  const client = new ViscaClient();
  try {
    const cam = { name: 'A', ptz: { type: 'visca-raw', ip: '127.0.0.1', port } };
    await client.run(cam, 'stop');
    await waitFor(() => packets.length >= 2);
    assert.strictEqual(hex(packets[0]), '810106010101' + '0303' + 'ff');
    assert.strictEqual(hex(packets[1]), '81010407' + '00' + 'ff');
    await assert.rejects(() => client.run({ name: 'B', ptz: { type: 'visca-raw', ip: '', port: 0 } }, 'home'), /No IP address/);
    await assert.rejects(() => client.run({ name: 'C', ptz: { type: 'none' } }, 'home'), /not set up/);
    await assert.rejects(() => client.run(cam, 'dance'), /Unknown camera action/);
  } finally {
    client.close();
    socket.close();
  }
});

// Isolate the monotonic clock and UDP sender so deadlines can be tested exactly,
// even on Node 18, without adding sleeps or touching a network camera.
function simulatedMotion() {
  const timers = new Map();
  const packets = [];
  let now = 0;
  const context = {
    module: {}, require, Buffer, performance: { now: () => now },
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  };
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../server/visca.js'), 'utf8'), context);
  const client = new context.module.exports.ViscaClient();
  client._send = async (packet, ip, port) => { packets.push({ packet, ip, port }); };
  async function advance(ms) {
    const end = now + ms;
    while (timers.size) {
      const [fn, when] = [...timers].sort((a, b) => a[1] - b[1])[0];
      if (when > end) break;
      now = when;
      timers.delete(fn);
      fn();
      await new Promise(setImmediate);
    }
    now = end;
  }
  const cam = { id: 'a', ptz: { type: 'visca-raw', ip: '192.0.2.5' } };
  return { client, cam, packets, advance, timers, bytes: () => packets.map(p => hex(p.packet)) };
}

test('visca: live holds renew only the matching endpoint and axis, expiry stops and retries once', async () => {
  const { client, cam, packets, advance, bytes, timers } = simulatedMotion();
  const motionId = await client.run(cam, 'move', { pan: 1 });
  const zoomId = await client.run(cam, 'zoom', { v: -1 });
  assert.match(motionId, /^[a-zA-Z0-9_-]{8,64}$/);
  assert.notEqual(motionId, zoomId);
  const alias = { id: 'other', ptz: { ...cam.ptz, port: 1259 } };
  const hold = (target, axis, token) => client.run(target, 'hold', { axis, motionId: token });
  for (let i = 0; i < 3; i++) {
    await advance(300);
    await hold(alias, 'move', motionId);
  }
  await assert.rejects(hold(cam, 'pan', motionId), /axis/);
  await assert.rejects(hold(cam, 'zoom', motionId), /expired/);
  await assert.rejects(hold(cam, 'zoom', undefined), /expired/);
  await assert.rejects(hold({ ptz: { ...cam.ptz, port: 1260 } }, 'zoom', zoomId), /expired/);
  await assert.rejects(hold({ ptz: { ...cam.ptz, ip: '192.0.2.6' } }, 'zoom', zoomId), /expired/);
  await advance(99);
  assert.deepStrictEqual(bytes(), [panTilt(1, 0), zoom(-1)].map(hex));
  await advance(1);
  assert.equal(bytes().at(-1), hex(zoom(0)));
  await assert.rejects(hold(cam, 'zoom', zoomId), /expired/);
  await advance(149);
  assert.equal(packets.length, 3);
  await advance(1);
  assert.deepStrictEqual(bytes().slice(2), [zoom(0), zoom(0)].map(hex));
  cam.ptz.ip = '192.0.2.9';
  await advance(749);
  assert.equal(packets.length, 4);
  await advance(1);
  await assert.rejects(hold(alias, 'move', motionId), /expired/);
  await advance(2000);
  assert.deepStrictEqual(bytes().slice(4), [panTilt(0, 0), panTilt(0, 0)].map(hex));
  assert.ok(packets.every(p => p.ip === '192.0.2.5' && p.port === 1259));
  assert.equal(timers.size, 0);
  await client.close();
});

test('visca: newer movement cancels only its own pending stop retry and rejects old holds', async () => {
  const { client, cam, advance, bytes } = simulatedMotion();
  const oldId = await client.run(cam, 'move', { pan: 1 });
  assert.strictEqual(await client.run(cam, 'stop'), undefined);
  await advance(100);
  const current = await client.run(cam, 'move', { pan: -1 });
  assert.notEqual(current, oldId);
  await assert.rejects(client.run(cam, 'hold', { axis: 'move', motionId: oldId }), /expired/);
  await advance(50);
  assert.deepStrictEqual(bytes(), [panTilt(1, 0), panTilt(0, 0), zoom(0), panTilt(-1, 0), zoom(0)].map(hex));
  await advance(950);
  assert.equal(bytes().at(-1), hex(panTilt(0, 0)));
  await client.run(cam, 'move', { tilt: 1 });
  await advance(150);
  assert.equal(bytes().at(-1), hex(panTilt(0, 1)));
  assert.strictEqual(await client.run(cam, 'move', { pan: 0, tilt: 0 }), undefined);
  assert.strictEqual(await client.run(cam, 'zoom', { v: 0 }), undefined);
  await advance(150);
  assert.deepStrictEqual(bytes().slice(-4), [panTilt(0, 0), zoom(0), panTilt(0, 0), zoom(0)].map(hex));
  await client.close();
});

test('visca: home and recall supersede both live motion and pending stops', async () => {
  for (const action of ['home', 'recall']) {
    const { client, cam, advance, bytes } = simulatedMotion();
    const motionId = await client.run(cam, 'zoom', { v: 1 });
    await client.run(cam, 'move', { pan: 0 });
    await assert.rejects(client.run(cam, 'recall', { n: 16 }), /Preset/);
    await client.run(cam, 'hold', { axis: 'zoom', motionId });
    await client.run(cam, action, { n: 2 });
    await assert.rejects(client.run(cam, 'hold', { axis: 'zoom', motionId }), /expired/);
    await advance(3000);
    await client.close();
    assert.deepStrictEqual(bytes(), [zoom(1), panTilt(0, 0), zoom(0), action === 'home' ? home() : preset('recall', 2)].map(hex));
  }
});

test('visca: a failed stop datagram cannot block the other axis or the retry', async () => {
  const { client, cam, advance, bytes } = simulatedMotion();
  const send = client._send;
  let dropped = false;
  client._send = async (packet, ...address) => {
    if (!dropped && packet.equals(panTilt(0, 0))) {
      dropped = true;
      throw Error('Test send failure');
    }
    await send(packet, ...address);
  };
  await client.run(cam, 'move', { pan: -1 });
  await client.run(cam, 'zoom', { v: -1 });
  await assert.rejects(client.run(cam, 'stop'), /send failure/);
  await advance(150);
  assert.deepStrictEqual(bytes(), [panTilt(-1, 0), zoom(-1), zoom(0), panTilt(0, 0), zoom(0)].map(hex));
  await client.close();
});

test('visca: shutdown drains pending Sony movements and both stops before closing the socket', async () => {
  const { socket, packets, port } = await listen();
  const client = new ViscaClient();
  const cam = { ptz: { type: 'visca-sony', ip: '127.0.0.1', port } };
  try {
    await Promise.all([client.run(cam, 'move', { tilt: -1 }), client.run(cam, 'zoom', { v: 1 }), client.close()]);
    await client.close();
    await assert.rejects(client.run(cam, 'move', { tilt: 1 }), /closed/);
    await waitFor(() => packets.length >= 5);
    assert.deepStrictEqual(packets.map(p => p.readUInt32BE(4)), [0, 1, 2, 3, 4]);
    assert.deepStrictEqual(packets.slice(1).map(p => hex(p.subarray(8))), [panTilt(0, -1), zoom(1), panTilt(0, 0), zoom(0)].map(hex));
    assert.equal(client.socket, null);
  } finally { await client.close(); socket.close(); }
});

test('cameras: validation and cleaning', () => {
  const ok = normalizeCameras([
    { id: 'cam-1', name: '  Wide  ', deviceId: 'abc', atemInput: 1, ptz: { type: 'visca-sony', ip: '192.168.1.50', port: '' } },
    { id: 'cam-2', name: '', ptz: { type: 'uvc' } },
    { id: 'cam-3', name: 'No motor', atemInput: 99, ptz: { type: 'bogus', ip: '1.1.1.1' } }
  ]);
  assert.deepStrictEqual(ok[0], { id: 'cam-1', name: 'Wide', deviceId: 'abc', atemInput: 1, ptz: { type: 'visca-sony', ip: '192.168.1.50', port: 0 } });
  assert.strictEqual(ok[1].name, 'Camera 2');
  assert.deepStrictEqual(ok[2].ptz, { type: 'none', ip: '', port: 0 });
  assert.strictEqual(ok[2].atemInput, 0);

  assert.throws(() => normalizeCameras('nope'));
  assert.throws(() => normalizeCameras([{ id: 'Bad Id' }]));
  assert.throws(() => normalizeCameras([{ id: 'a' }, { id: 'a' }]), /Duplicate/);
  assert.throws(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: 'camera.local' } }]), /IP address/);
  assert.throws(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: '239.1.1.1' } }]), /IP address/);
  assert.throws(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: '10.0.0.1', port: 70000 } }]), /port/);
  assert.doesNotThrow(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: '' } }])); // IP can be filled in later
  assert.throws(() => normalizeCameras(Array.from({ length: 13 }, (_, i) => ({ id: 'c' + i }))), /At most 12/);
  assert.ok(isValidIPv4('192.168.10.240'));
  assert.ok(!isValidIPv4('256.1.1.1'));
  assert.ok(!isValidIPv4('0.0.0.0'));
});

test('cameras: saved to disk, not touched by reset all, damaged list ignored', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cam-')), 's.json');
  const a = new SettingsStore(file);
  a.setCameras([{ id: 'cam-1', name: 'Wide', ptz: { type: 'none' } }]);
  a.resetAll();
  assert.strictEqual(a.getCameras().length, 1);
  a.flush();
  assert.strictEqual(new SettingsStore(file).getCameras()[0].name, 'Wide');

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.cameras = [{ id: 'BAD ID' }];
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.deepStrictEqual(new SettingsStore(file).getCameras(), []);
});

test('settings: range fields clamp to bounds and snap to steps', () => {
  const s = new SettingsStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-r-')), 's.json'));
  assert.strictEqual(s.get('ptz', 'speed'), 5);
  s.set('ptz', 'speed', 7);
  assert.strictEqual(s.get('ptz', 'speed'), 7);
  assert.throws(() => s.set('ptz', 'speed', 11));
  assert.throws(() => s.set('ptz', 'speed', 'fast'));
});

async function boot(extra) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-srv-')), 'settings.json');
  const app = createApp({ dataFile, port: 0, AtemClass: FakeAtem, autoConnect: false, ...extra });
  const { port } = await app.start();
  return { app, base: 'http://127.0.0.1:' + port };
}

async function rpc(base, method, args = []) {
  const res = await fetch(base + '/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }) });
  return (await res.json()).result;
}

test('server: saveCameras and ptz only reach saved network cameras', async () => {
  const sent = [];
  const { app, base } = await boot({ visca: { run: async (cam, action, args) => sent.push([cam.id, action, args]), close() {} } });
  try {
    assert.deepStrictEqual((await rpc(base, 'bootstrap')).cameras, []);
    const bad = await rpc(base, 'saveCameras', [[{ id: 'a', ptz: { type: 'visca-raw', ip: 'nope' } }]]);
    assert.strictEqual(bad.ok, false);

    const saved = await rpc(base, 'saveCameras', [
      [
        { id: 'net', name: 'Net', ptz: { type: 'visca-raw', ip: '192.168.1.60' } },
        { id: 'usb', name: 'USB', ptz: { type: 'uvc' } }
      ]
    ]);
    assert.deepStrictEqual(saved, { ok: true });
    assert.strictEqual((await rpc(base, 'bootstrap')).cameras.length, 2);

    assert.deepStrictEqual(await rpc(base, 'ptz', ['net', 'move', { pan: 0.5, tilt: 0 }]), { ok: true });
    assert.deepStrictEqual(sent[0], ['net', 'move', { pan: 0.5, tilt: 0 }]);
    assert.strictEqual((await rpc(base, 'ptz', ['usb', 'move', {}])).ok, false); // USB cameras are driven in the browser
    assert.strictEqual((await rpc(base, 'ptz', ['ghost', 'move', {}])).ok, false);
    assert.strictEqual(sent.length, 1);
  } finally {
    await app.close();
  }
});

test('server: a hold renews a loopback movement without extra datagrams and shutdown sends stop', async () => {
  const { socket, packets, port } = await listen();
  const { app, base } = await boot();
  try {
    try {
      const saved = await rpc(base, 'saveCameras', [[{ id: 'net', ptz: { type: 'visca-raw', ip: '127.0.0.1', port } }]]);
      assert.deepStrictEqual(saved, { ok: true });
      const { ok, motionId } = await rpc(base, 'ptz', ['net', 'move', { pan: 1 }]);
      assert.ok(ok && motionId);
      assert.deepStrictEqual(await rpc(base, 'ptz', ['net', 'hold', { axis: 'move', motionId }]), { ok: true });
    } finally { await app.close(); }
    await waitFor(() => packets.length >= 2);
    assert.deepStrictEqual(packets.map(hex), [panTilt(1, 0), panTilt(0, 0)].map(hex));
  } finally { socket.close(); }
});

test('server: ptz reports camera errors to the caller', async () => {
  const { app, base } = await boot({ visca: { run: async () => { throw new Error('No IP address is set for Net'); }, close() {} } });
  try {
    await rpc(base, 'saveCameras', [[{ id: 'net', name: 'Net', ptz: { type: 'visca-raw' } }]]);
    const r = await rpc(base, 'ptz', ['net', 'home']);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /No IP address/);
  } finally {
    await app.close();
  }
});
