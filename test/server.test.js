'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/server');
const { FakeAtem } = require('./helpers/fake-atem');

async function boot(extra) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-srv-')), 'settings.json');
  const app = createApp({ dataFile, port: 0, AtemClass: FakeAtem, ...extra });
  const { port } = await app.start();
  return { app, port, base: 'http://127.0.0.1:' + port };
}

async function rpc(base, method, args = [], headers = {}) {
  const res = await fetch(base + '/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ method, args })
  });
  let body = null;
  try {
    body = await res.json();
  } catch (e) {
    /* not json */
  }
  return { status: res.status, body };
}

function waitForConnected(app) {
  return new Promise((resolve) => {
    if (app.atem.connected) return resolve();
    app.atem.on('state', (s) => s.connected && resolve());
  });
}

test('named operators require explicit roles, passwords and HTTPS',()=>{
  const lanEnv={STAGETRELLIS_OPERATORS:'river=controller',STAGETRELLIS_PASSWORD_RIVER:'fixture-password'};
  assert.throws(()=>createApp({lan:true,lanEnv}),/HTTPS/);
  for(const value of ['', 'river=director', 'controller=camera', 'river=controller,river=guest', 'river=controller,bay=guest']) {
    assert.throws(()=>createApp({lan:true,lanEnv:{...lanEnv,STAGETRELLIS_OPERATORS:value}}),/operator|OPERATORS|PASSWORD_BAY/);
  }
});

test('password mode requires HTTPS and restricts camera, guest and controller sessions', async () => {
  assert.throws(() => createApp({ lan: true, cameraPassword: 'twelve-chars' }), /HTTPS/);
  assert.throws(() => createApp({ lan: true, cameraPassword: 'eleven-char' }), /at least 12 characters/);
  assert.throws(() => createApp({ lan: true, lanEnv: { STAGETRELLIS_OPERATORS: 'river=controller', STAGETRELLIS_PASSWORD_RIVER: 'eleven-char' } }), /STAGETRELLIS_PASSWORD_RIVER.*at least 12 characters/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-tls-'));
  const tlsKey = path.join(dir, 'key.pem'), tlsCert = path.join(dir, 'cert.pem');
  const gitSSL = 'C:/Program Files/Git/usr/bin/openssl.exe';
  require('child_process').execFileSync(fs.existsSync(gitSSL) ? gitSSL : 'openssl',
    ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1','-keyout',tlsKey,'-out',tlsCert], { stdio: 'pipe' });
  const sent = [];
  const { app, port } = await boot({ lan: true, host: '127.0.0.1', tlsKey, tlsCert,
    lanEnv:{STAGETRELLIS_OPERATORS:'river=controller, ash=controller, cam1=camera, bay=guest',
      STAGETRELLIS_PASSWORD_RIVER:'river-test-secret',STAGETRELLIS_PASSWORD_ASH:'ash-test-secret',
      STAGETRELLIS_PASSWORD_CAM1:'cam-test-secret',STAGETRELLIS_PASSWORD_BAY:'bay-test-secret'},
    cameraPassword: 'move-the-cameras', guestPassword: 'read-the-status', controllerPassword: 'direct-the-show',
    visca: { run: async (_, action) => { sent.push(action); if (action==='move') return 'test-motion'; }, close() {} } });
  const request = (auth, method, args = []) => new Promise((resolve, reject) => {
    const req = require('https').request({ hostname:'127.0.0.1', port, method:'POST', path:'/rpc',
      servername:'localhost', ca:fs.readFileSync(tlsCert), headers: { Host:'studio.local:' + port,
        Authorization:'Basic ' + Buffer.from(auth).toString('base64'), 'Content-Type':'application/json' } }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status:res.statusCode, data }));
    });
    req.on('error', reject);
    req.end(JSON.stringify({ method, args }));
  });
  try {
    app.store.setCameras([{ id:'cam', name:'Wide', ptz:{ type:'visca-raw', ip:'192.168.1.77' } }]);
    assert.equal((await request('camera:bad','bootstrap')).status,401);
    assert.equal((await request('private-typo:bad','bootstrap')).status,401);
    const refused=JSON.parse((await request('controller:direct-the-show','bootstrap')).data).result.logs.filter(e=>/Refused a LAN sign-in/.test(e.message));
    assert.equal(refused.length,1,'a run of wrong passwords makes one log line');
    assert.doesNotMatch(refused[0].message,/bad|private-typo/);
    const camera = await request('camera:move-the-cameras','bootstrap');
    assert.equal(JSON.parse(camera.data).result.accessRole,'camera');
    assert.doesNotMatch(camera.data,/192\.168\.1\.77/);
    const moving = await request('camera:move-the-cameras','ptz',['cam','move',{pan:1}]);
    assert.equal(moving.status,200);
    const {motionId}=JSON.parse(moving.data).result;
    assert.equal(motionId,'test-motion');
    const hold=['cam','hold',{axis:'move',motionId}];
    assert.equal((await request('camera:move-the-cameras','ptz',hold)).status,200);
    assert.equal((await request('guest:read-the-status','ptz',hold)).status,403);
    assert.equal((await request('camera:move-the-cameras','ptz',['cam','image',{focusMode:'auto'}])).status,403);
    assert.equal((await request('guest:read-the-status','ptz',['cam','image',{focusMode:'auto'}])).status,403);
    for (const method of ['atem','auditLog','quit','setSetting','saveCameras','importShow','factoryReset','ptz','exportMacro','restoreMacro','exportStills','findSwitchers','testSwitcher']) {
      assert.equal((await request('camera:move-the-cameras',method,['cam','save'])).status,403);
      assert.equal((await request('guest:read-the-status',method,['cam','save'])).status,403);
    }
    assert.equal((await request('guest:read-the-status','ptz',['cam','move'])).status,403);
    assert.deepEqual(sent,['move','hold']);
    const audit = await request('controller:direct-the-show','auditLog');
    assert.deepEqual(JSON.parse(audit.data).result.map(row=>row.action),['ptz:move']);
    assert.doesNotMatch(audit.data,/test-motion/);
    assert.equal(JSON.parse(audit.data).result.at(-1).role,'camera');
    const bay=JSON.parse((await request('bay:bay-test-secret','bootstrap')).data).result;
    assert.equal(bay.operator,'bay');
    assert.equal(bay.accessRole,'guest');
    assert.equal(bay.snapshot.sessionId,undefined);
    assert.equal(bay.stills,undefined);
    assert.equal(bay.snapshot.macros,undefined);
    assert.equal((await request('bay:bay-test-secret','auditLog')).status,403);
    assert.equal((await request('cam1:cam-test-secret','atem',['cut'])).status,403);
    assert.equal((await request('cam1:cam-test-secret','ptz',['cam','home'])).status,200);
    assert.equal((await request('river:river-test-secret','setSetting',['ptz','speed',3])).status,200);
    assert.equal((await request('ash:ash-test-secret','setSetting',['ptz','speed',4])).status,200);
    const records=JSON.parse((await request('controller:direct-the-show','auditLog')).data).result;
    assert.deepEqual(records.slice(-3).map(row=>[row.operator,row.role,row.action]),[
      ['cam1','camera','ptz:home'],['river','controller','setSetting:ptz.speed'],['ash','controller','setSetting:ptz.speed']
    ]);
    const stored=fs.readFileSync(app.store.file,'utf8')+fs.readFileSync(path.join(path.dirname(app.store.file),'audit.jsonl'),'utf8');
    assert.doesNotMatch(stored+JSON.stringify(bay),/test-secret|STAGETRELLIS_PASSWORD/);
  } finally {
    await app.close();
    fs.unlinkSync(tlsKey);
    fs.unlinkSync(tlsCert);
    fs.rmdirSync(dir);
  }
});

test('bundled operator guide limits paths and supports video seeking', async t => {
  const {app,base} = await boot();
  t.after(() => app.close());
  const guide = base + '/guide/';
  assert.match(await (await fetch(guide)).text(), /switching\.mp4/);
  for (const invalid of ['package.json', '..%2fpackage.json', '..%5cdesktop.js', 'guide.js/extra']) {
    assert.equal((await fetch(guide + invalid)).status, 404);
  }
  for (const lesson of ['switching','rundown']) {
    const url = guide + lesson + '.mp4';
    const file = fs.readFileSync(path.join(__dirname,'../guide', lesson + '.mp4'));
    const head = await fetch(url,{method:'HEAD'});
    assert.equal(head.headers.get('content-type'), 'video/mp4');
    assert.equal(Number(head.headers.get('content-length')),file.length);
    for (const [range,start,end] of [['0-15',0,16],['-8',file.length-8,file.length],[(file.length-10)+'-',file.length-10,file.length]]) {
      const r = await fetch(url,{headers:{Range:'bytes='+range}});
      assert.equal(r.status,206);
      assert.equal(r.headers.get('content-range'), 'bytes '+start+'-'+(end-1)+'/'+file.length);
      assert.deepEqual(Buffer.from(await r.arrayBuffer()),file.subarray(start,end));
    }
    assert.equal((await fetch(url,{headers:{Range:'bytes='+file.length+'-'}})).status,416);
  }
});

test('serves the app files with correct types', async () => {
  const { app, base } = await boot();
  try {
    const html = await fetch(base + '/');
    assert.strictEqual(html.status, 200);
    assert.match(html.headers.get('content-type'), /text\/html/);
    assert.match(await html.text(), /StageTrellis/);
    const css = await fetch(base + '/styles.css');
    assert.match(css.headers.get('content-type'), /text\/css/);
    const js = await fetch(base + '/app.js');
    assert.match(js.headers.get('content-type'), /javascript/);
  } finally {
    await app.close();
  }
});

test('refuses to serve files outside the public folder', async () => {
  const { app, base } = await boot();
  try {
    for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json', '/..%5c..%5cpackage.json', '/../server/server.js']) {
      const res = await fetch(base + p);
      assert.strictEqual(res.status, 404, p);
    }
    assert.strictEqual((await fetch(base + '/nope.html')).status, 404);
    assert.strictEqual((await fetch(base + '/%00')).status, 400);
  } finally {
    await app.close();
  }
});

test('rejects requests from other websites and other host names', async () => {
  const { app, base, port } = await boot();
  try {
    const foreign = await rpc(base, 'bootstrap', [], { Origin: 'http://evil.example' });
    assert.strictEqual(foreign.status, 403);
    const same = await rpc(base, 'bootstrap', [], { Origin: base });
    assert.strictEqual(same.status, 200);

    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/', headers: { Host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(status, 403);

    const wrongType = await fetch(base + '/rpc', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.strictEqual(wrongType.status, 415);
    assert.strictEqual((await fetch(base + '/rpc')).status, 405);
  } finally {
    await app.close();
  }
});

test('bootstrap, settings, reset', async () => {
  const { app, base } = await boot();
  try {
    const boot1 = await rpc(base, 'bootstrap');
    assert.ok(boot1.body.result.schema.length > 0);
    assert.ok(boot1.body.result.settings.multiview);

    assert.deepStrictEqual((await rpc(base, 'setSetting', ['multiview', 'frameRate', '30'])).body.result, { ok: true });
    assert.strictEqual(app.store.get('multiview', 'frameRate'), '30');
    const bad = (await rpc(base, 'setSetting', ['multiview', 'frameRate', '999'])).body.result;
    assert.strictEqual(bad.ok, false);

    await rpc(base, 'setSetting', ['switcher', 'tileClickAction', 'program']);
    await rpc(base, 'resetCategory', ['multiview']);
    assert.strictEqual(app.store.get('multiview', 'frameRate'), '60');
    assert.strictEqual(app.store.get('switcher', 'tileClickAction'), 'program');
    await rpc(base, 'resetAll');
    assert.strictEqual(app.store.get('switcher', 'tileClickAction'), 'preview');

    assert.strictEqual((await rpc(base, 'notAMethod')).status, 400);
    assert.strictEqual((await rpc(base, 'constructor')).status, 400);
  } finally {
    await app.close();
  }
});

test('audit log records successful controller actions without storing values', async () => {
  const { app, base } = await boot();
  try {
    await rpc(base, 'setSetting', ['ptz', 'speed', 8]);
    const result = await rpc(base, 'auditLog');
    assert.strictEqual(result.status, 200);
    assert.deepStrictEqual(result.body.result.at(-1).action, 'setSetting:ptz.speed');
    assert.strictEqual(result.body.result.at(-1).role, 'controller');
    assert.equal(result.body.result.at(-1).operator,'Local desk');
    assert.ok(fs.existsSync(path.join(path.dirname(app.store.file), 'audit.jsonl')));
  } finally {
    await app.close();
  }
});

test('held joysticks and faders cannot push other actions out of the audit log', async t => {
  const { app, base } = await boot({ visca: { run: async () => 'motion', close() {} } });
  t.after(() => app.close());
  app.store.setCameras([{ id: 'cam', name: 'Wide', ptz: { type: 'visca-raw', ip: '192.0.2.7' } }]);
  await rpc(base, 'atem', ['cut', {}]);
  await rpc(base, 'atem', ['cut', {}]);
  for (let i = 0; i < 30; i++) {
    await rpc(base, 'ptz', ['cam', 'move', { pan: 0.5, tilt: 0 }]);
    await rpc(base, 'atem', ['audioGain', { id: 1, gain: -i }]);
  }
  await rpc(base, 'ptz', ['cam', 'home']);
  const actions = (await rpc(base, 'auditLog')).body.result.map(row => row.action);
  assert.deepEqual(actions, ['atem:cut', 'atem:cut', 'ptz:move', 'atem:audioGain', 'ptz:home']);
});

test('a command after a factory reset leaves no audit file behind', async t => {
  const { app, base } = await boot();
  t.after(() => app.close());
  await rpc(base, 'setSetting', ['ptz', 'speed', 4]);
  assert.equal((await rpc(base, 'factoryReset', ['RESET'])).body.result.ok, true);
  await rpc(base, 'atem', ['cut', {}]);
  assert.equal(fs.existsSync(path.join(path.dirname(app.store.file), 'audit.jsonl')), false);
});

test('guests can never take the last event streams from the desk', async t => {
  const { app, port } = await boot({ lan: true, host: '127.0.0.1', lanEnv: {} });
  t.after(() => app.close());
  const open = headers => new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/events', headers }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    t.after(() => { req.on('error', () => {}); req.destroy(); });
  });
  const remote = (key, role) => ({ Host: '192.168.1.20:' + port, Cookie: 'hubkey=' + key + '; hubrole=' + role });
  const guests = [];
  for (let i = 0; i < 40; i++) guests.push(await open(remote(app.guestKey, 'guest')));
  assert.equal(guests.filter(code => code === 200).length, 30);
  assert.equal(await open(remote(app.accessKey, 'controller')), 200);
  assert.equal(await open({ Host: 'localhost:' + port }), 200);
});

test('audit recovers older entries and the first new entry after a partial write',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-audit-'));
  const dataFile=path.join(dir,'settings.json');
  const auditFile=path.join(dir,'audit.jsonl');
  fs.writeFileSync(auditFile,'{"time":1,"role":"camera","action":"ptz:move"}\n{"time":2,');
  const first=await boot({dataFile,autoConnect:false});
  try { await rpc(first.base,'setSetting',['ptz','speed',4]); }
  finally { await first.app.close(); }
  const next=await boot({dataFile,autoConnect:false});
  t.after(()=>next.app.close());
  const history=(await rpc(next.base,'auditLog')).body.result;
  assert.deepEqual(history.map(row=>row.action),['ptz:move','setSetting:ptz.speed']);
  assert.equal(history[1].operator,'Local desk');
});

test('Bonjour discovery returns only unique ATEM IPv4 advertisements and releases the browser',async()=>{
  const {discover}=require('../server/discovery');
  let stopped=false,destroyed=false;
  class Announcements {
    server={mdns:new (require('node:events').EventEmitter)()};
    find(options,found){
      assert.deepEqual(options,{type:'blackmagic',protocol:'tcp'});
      found({name:'Recorder',txt:{class:'HyperDeck'},addresses:['192.0.2.3']});
      found({name:'Desk',txt:{class:'AtemSwitcher'},addresses:['::1','127.0.0.1','224.0.0.1','192.0.2.4','192.0.2.4']});
      return {stop(){stopped=true;}};
    }
    destroy(){destroyed=true;}
  }
  assert.deepEqual(await discover(Announcements,5),[{name:'Desk',ip:'192.0.2.4'}]);
  assert.ok(stopped && destroyed);
  await assert.rejects(discover(class extends Announcements {find(){throw Error('Unavailable');}},5),/Bonjour/);
});

test('switcher checks verify real input state and preserve the current switcher and saved address',async t=>{
  const {probe}=require('../server/discovery');
  const {app,base}=await boot();
  t.after(()=>app.close());
  await waitForConnected(app);
  const before=app.atem.snapshot();
  const reply=await rpc(base,'testSwitcher',['192.0.2.45']);
  assert.deepEqual(reply.body.result,{ip:'192.0.2.45',model:'ATEM Mini Pro'});
  assert.equal(app.atem.snapshot().ip,before.ip);
  assert.equal(app.store.get('connection','atemIp'),before.ip);
  assert.ok(app.atem.connected);
  let clean=0;
  class NoResponse extends FakeAtem {connect(){} destroy(){clean++;}}
  await assert.rejects(probe('bad address',NoResponse,5),/IPv4/);
  await assert.rejects(probe('192.0.2.5',NoResponse,5),/No ATEM/);
  await assert.rejects(probe('192.0.2.5',class extends NoResponse {connect(){this.state.video={};this.handlers.connected();}},5),/No ATEM/);
  assert.equal(clean,2);
});

test('show file import validates the format and restores settings and cameras', async () => {
  const { app, base } = await boot();
  try {
    const bad = (await rpc(base, 'importShow', [{ format: 'wrong', version: 1 }])).body.result;
    assert.strictEqual(bad.ok, false);
    const invalidValue = (await rpc(base, 'importShow', [{ format: 'stagetrellis-show', version: 1, settings: { connection: { atemIp: '10.2.3.4' }, ptz: { speed: 999 } }, cameras: [] }])).body.result;
    assert.strictEqual(invalidValue.ok, false);
    assert.strictEqual((await rpc(base, 'bootstrap')).body.result.settings.connection.atemIp, '192.168.10.240');
    const imported = (await rpc(base, 'importShow', [{
      format: 'stagetrellis-show', version: 1,
      settings: { connection: { atemIp: '192.168.1.80' } },
      cameras: [{ id: 'wide', name: 'Wide', ptz: { type: 'none' } }]
    }])).body.result;
    assert.strictEqual(imported.ok, true);
    const saved = (await rpc(base, 'bootstrap')).body.result;
    assert.strictEqual(saved.settings.connection.atemIp, '192.168.1.80');
    assert.strictEqual(saved.cameras[0].name, 'Wide');
  } finally { await app.close(); }
});

test('manual connection mode isolates show changes and cancels pending reconnects',async t=>{
  const {app,base}=await boot();
  t.after(()=>app.close());
  await waitForConnected(app);
  const previous=app.atem.atem;
  const session=app.atem.snapshot().sessionId;
  await rpc(base,'setSetting',['connection','autoConnect',false]);
  assert.equal(app.atem.snapshot().sessionId,session);
  const show={format:'stagetrellis-show',version:1,cameras:[],
    settings:{connection:{atemIp:'192.0.2.17',autoConnect:false}}};
  assert.equal((await rpc(base,'importShow',[show])).body.result.ok,true);
  assert.equal(app.atem.snapshot().connected,false);
  assert.equal(app.atem.snapshot().reconnecting,false);
  previous.handlers.connected();
  assert.equal((await rpc(base,'atem',['cut',{},session])).body.result.ok,false);
  assert.equal(previous.calls.length,0);
  await rpc(base,'connect');
  await rpc(base,'setSetting',['connection','atemIp','192.0.2.18']);
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(app.atem.atem,null);
  await rpc(base,'connect');
  await waitForConnected(app);
  assert.equal(app.atem.snapshot().ip,'192.0.2.18');
  assert.notEqual(app.atem.snapshot().sessionId,session);
});

test('ATEM commands go through and fail clearly when unknown', async () => {
  const { app, base } = await boot();
  try {
    await waitForConnected(app);
    assert.deepStrictEqual((await rpc(base, 'atem', ['program', { id: 3 }])).body.result, { ok: true });
    assert.deepStrictEqual(app.atem.atem.calls[0], ['changeProgramInput', 3, 0]);
    const bad = (await rpc(base, 'atem', ['bogus', {}])).body.result;
    assert.strictEqual(bad.ok, false);
    assert.match(bad.error, /Unknown ATEM command/);
    const m = (await rpc(base, 'metrics')).body.result;
    assert.ok(m.memoryMb > 0);
  } finally {
    await app.close();
  }
});

test('an Ultra HD still fits in one request',async t=>{
  const {app,base}=await boot();
  t.after(()=>app.close());
  await waitForConnected(app);
  const driver=app.atem.atem;
  driver.videoMode={width:3840,height:2160};
  let size;
  driver.uploadStill=async(slot,rgba)=>{size=rgba.length;};
  driver.setMediaPlayerSource=async()=>{};
  const pixels=Buffer.alloc(3840*2160*4).toString('base64');
  assert.deepEqual((await rpc(base,'atemUploadStill',[3840,2160,pixels])).body.result,{ok:true});
  assert.equal(size,3840*2160*4);
});

test('RPC rejects commands and stills sent from a stale ATEM session',async t=>{
  const {app,base}=await boot();
  t.after(()=>app.close());
  await waitForConnected(app);
  const old=(await rpc(base,'bootstrap')).body.result.snapshot.sessionId;
  assert.ok(old);
  const driver=app.atem.atem;
  driver.handlers.disconnected();
  driver.handlers.connected();
  const current=(await rpc(base,'bootstrap')).body.result.snapshot.sessionId;
  assert.notEqual(old,current);
  for (const [method,args] of [['atem',['cut',{},old]],['atemUploadStill',[1,1,'AAAAAA==',false,old]]]) {
    const result=(await rpc(base,method,args)).body.result;
    assert.equal(result.ok,false);
    assert.match(result.error,/connection changed/);
  }
  assert.equal(driver.calls.length,0);
  assert.equal((await rpc(base,'atem',['cut',{},current])).body.result.ok,true);
  assert.equal(driver.state.video.mixEffects[0].programInput,2);
});

test('only a successful show commit changes the import ID and it survives restart',async t=>{
  const first=await boot({autoConnect:false});
  const dataFile=first.app.store.file;
  const show={format:'stagetrellis-show',version:1,settings:{},cameras:[],importId:'a'.repeat(32)};
  const current=async base=>(await rpc(base,'bootstrap')).body.result.showImportId;
  try {
    assert.equal(await current(first.base),'');
    assert.equal((await rpc(first.base,'importShow',[show])).body.result.ok,true);
    assert.equal(await current(first.base),show.importId);
    const bad={...show,importId:'b'.repeat(32),settings:{ptz:{speed:999}}};
    assert.equal((await rpc(first.base,'importShow',[bad])).body.result.ok,false);
    assert.equal(await current(first.base),show.importId);
    assert.equal((await rpc(first.base,'importShow',[{...show,importId:'invalid'}])).body.result.ok,false);
    assert.equal(await current(first.base),show.importId);
  } finally { await first.app.close(); }
  const next=await boot({dataFile,autoConnect:false});
  t.after(()=>next.app.close());
  assert.equal(await current(next.base),show.importId);
  delete show.importId;
  assert.equal((await rpc(next.base,'importShow',[show])).body.result.ok,true);
  assert.equal(await current(next.base),'');
});

test('event stream delivers state and settings changes', async () => {
  const { app, base } = await boot();
  const controller = new AbortController();
  try {
    await waitForConnected(app);
    const res = await fetch(base + '/events', { signal: controller.signal });
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const read = async (until) => {
      const deadline = Date.now() + 3000;
      while (!until(text) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    };
    await rpc(base, 'setSetting', ['layout', 'showLog', false]);
    await rpc(base, 'atem', ['preview', { id: 4 }]);
    await read((t) => t.includes('event: settings:changed') && t.includes('event: atem:state'));
    assert.match(text, /event: settings:changed/);
    assert.match(text, /event: atem:state/);
    assert.match(text, /"preview":4/);
  } finally {
    controller.abort();
    await app.close();
  }
});

function rawGet(port, pathAndQuery, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathAndQuery, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function rawPost(port, pathAndQuery, headers, payload) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathAndQuery, method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on('error', reject); req.end(JSON.stringify(payload));
  });
}

test('every response carries the security headers', async () => {
  const { app, port } = await boot();
  try {
    const r = await rawGet(port, '/', {});
    assert.strictEqual(r.status, 200);
    assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.strictEqual(r.headers['x-frame-options'], 'DENY');
    assert.strictEqual(r.headers['referrer-policy'], 'no-referrer');
    assert.strictEqual(r.headers['cross-origin-resource-policy'], 'same-origin');
    const missing = await rawGet(port, '/nope.js', {});
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.headers['x-content-type-options'], 'nosniff');
  } finally {
    await app.close();
  }
});

test('requests marked as coming from another site or port are refused', async () => {
  const { app, port } = await boot();
  try {
    for (const site of ['cross-site', 'same-site']) {
      const r = await rawGet(port, '/events', { 'Sec-Fetch-Site': site });
      assert.strictEqual(r.status, 403, site);
    }
    const res = await fetch('http://127.0.0.1:' + port + '/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ method: 'bootstrap', args: [] })
    });
    assert.strictEqual(res.status, 403);
  } finally {
    await app.close();
  }
});

test('LAN mode: other devices need the access key, this computer does not', async () => {
  const { app, port } = await boot({ lan: true, host: '127.0.0.1', accessKey: 'abcdef0123456789abcdef' });
  try {
    // Pretend to be another device: a Host header that is not localhost.
    const denied = await rawGet(port, '/', { Host: '192.168.1.20:' + port });
    assert.strictEqual(denied.status, 401);
    const wrong = await rawGet(port, '/?key=nope', { Host: '192.168.1.20:' + port });
    assert.strictEqual(wrong.status, 401);
    const good = await rawGet(port, '/?key=abcdef0123456789abcdef', { Host: '192.168.1.20:' + port });
    assert.strictEqual(good.status, 302);
    const cookie = String(good.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    const withCookie = await rawGet(port, '/', { Host: '192.168.1.20:' + port, Cookie: cookie.split(',').map((x) => x.split(';')[0]).join('; ') });
    assert.strictEqual(withCookie.status, 200);
    const local = await rawGet(port, '/', { Host: 'localhost:' + port });
    assert.strictEqual(local.status, 200);
  } finally {
    await app.close();
  }
});

test('LAN shared links switch roles on a remembered device and strip the key from local redirects', async () => {
  const accessKey = 'abcdef0123456789abcdef', guestKey = 'fedcba9876543210fedcba';
  const { app, port } = await boot({ lan:true, host:'127.0.0.1', accessKey, guestKey, lanEnv:{} });
  const headers = { Host:'192.168.1.20:' + port };
  async function openLink(path, expectedLocation, role) {
    const link = await rawGet(port, path, headers);
    assert.equal(link.status, 302);
    assert.equal(link.headers.location, expectedLocation);
    assert.equal(link.headers['referrer-policy'], 'no-referrer');
    assert.equal(link.headers['cache-control'], 'no-store');
    headers.Cookie = link.headers['set-cookie'].map(s => s.split(';')[0]).join('; ');
    const session = await rawPost(port, '/rpc', headers, { method:'bootstrap' });
    assert.equal(session.body.result.accessRole, role);
  }
  try {
    await openLink('/?key=' + accessKey, '/', 'controller');
    for (const query of ['key=', 'key=invalid', 'key=' + accessKey + '&key=' + guestKey, 'key=' + guestKey + '&key=' + guestKey]) {
      const denied = await rawGet(port, '/?' + query, headers);
      assert.equal(denied.status, 401);
      assert.equal(denied.headers['set-cookie'], undefined);
      assert.equal(denied.headers.location, undefined);
    }
    await openLink('/index.html?panel=audio&key=' + guestKey + '&mode=wide', '/index.html?panel=audio&mode=wide', 'guest');
    assert.equal((await rawPost(port, '/rpc', headers, { method:'auditLog' })).status, 403);
    await openLink('/?key=' + accessKey, '/', 'controller');
    assert.equal((await rawPost(port, '/rpc', headers, { method:'auditLog' })).status, 200);
    await openLink('/a/..//other.invalid/?key=' + guestKey, '/', 'guest');
  } finally {
    await app.close();
  }
});

test('LAN guest link exposes sanitized read-only state and rejects every control RPC', async () => {
  const { app, port, base } = await boot({ lan: true, host: '127.0.0.1', accessKey: 'abcdef0123456789abcdef', guestKey: 'fedcba9876543210fedcba' });
  try {
    await rpc(base, 'saveCameras', [[{ id: 'net', name: 'Wide', atemInput: 1, ptz: { type: 'visca-raw', ip: '192.168.1.77', port: 1259 } }]]);
    const guestLink = await rawGet(port, '/?key=fedcba9876543210fedcba', { Host: '192.168.1.20:' + port });
    assert.strictEqual(guestLink.status, 302);
    const cookie = String(guestLink.headers['set-cookie']).split(',').map((x) => x.split(';')[0]).join('; ');
    assert.match(cookie, /hubrole=guest/);
    const request = (method, args = []) => rawPost(port, '/rpc', { Host: '192.168.1.20:' + port, Cookie: cookie }, { method, args });
    const boot = (await request('bootstrap')).body;
    assert.strictEqual(boot.result.accessRole, 'guest');
    assert.equal(boot.result.operator,'Shared link');
    assert.equal(boot.result.stills,undefined);
    await rpc(base,'uploadStill',['Backstage',PNG_1PX]);
    const still=app.store.getStills().list[0];
    assert.equal((await rawGet(port,'/stills/'+still.id+'.'+still.ext,{Host:'192.168.1.20:'+port,Cookie:cookie})).status,403);
    // Use the same remote device identity for its live stream and bootstrap.
    const live=await new Promise((resolve,reject)=>{
      const req=http.get({host:'127.0.0.1',port,path:'/events',headers:{Host:'192.168.1.20:'+port,Cookie:cookie}},res=>{
        let text='';
        res.setEncoding('utf8');
        res.on('data',chunk=>{
          text+=chunk;
          if (text.includes('event: atem:state') && text.endsWith('\n\n')) {
            res.destroy();
            resolve(text);
          }
        });
        app.broadcast('stills:changed',app.store.getStills());
        app.broadcast('cameras:changed',app.store.getCameras());
        app.broadcast('atem:state',{...app.atem.snapshot(),revision:98,macros:[{name:'Private cue'}]});
      });
      req.setTimeout(4000,()=>req.destroy(new Error('Missing role stream')));
      req.on('error',reject);
    });
    assert.match(live,/Wide/);
    assert.match(live,/"revision":98/);
    assert.doesNotMatch(live,/Backstage|Private cue|192\.168\.|sessionId|stills:changed/);
    assert.strictEqual(boot.result.settings.connection.atemIp, '');
    assert.deepStrictEqual(boot.result.cameras[0].ptz, { type: 'none' });
    assert.strictEqual(JSON.stringify(boot.result).includes('192.168.1.77'), false);
    assert.deepStrictEqual(boot.result.logs, []);
    const blocked = await request('setSetting', ['connection', 'atemIp', '1.2.3.4']);
    assert.strictEqual(blocked.status, 403);
    const atem = await request('atem', ['cut', {}]);
    assert.strictEqual(atem.status, 403);
  } finally { await app.close(); }
});

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('portable shows restore image bytes and selection across installations and roll back failed imports',async t=>{
  const src=await boot(), dest=await boot();
  t.after(()=>src.app.close());
  t.after(()=>dest.app.close());
  for (const name of ['Opening','Closing']) await rpc(src.base,'uploadStill',[name,PNG_1PX]);
  const active=src.app.store.getStills().list[1];
  await rpc(src.base,'setActiveStill',[active.id]);
  const stills=(await rpc(src.base,'exportStills')).body.result;
  const show={format:'stagetrellis-show',version:1,settings:{connection:{autoConnect:false}},cameras:[],stills};
  await rpc(dest.base,'uploadStill',['Original',PNG_1PX]);
  const store=dest.app.store;
  const original=store.getStills();
  const dir=path.join(path.dirname(store.file),'stills');
  const files=fs.readdirSync(dir);
  const broken=structuredClone(show);
  broken.stills.list[1].data='YWJj';
  assert.match((await rpc(dest.base,'importShow',[broken])).body.result.error,/Damaged/);
  assert.deepEqual(fs.readdirSync(dir),files);
  const flush=store.flush;
  store.flush=()=>false;
  try { assert.match((await rpc(dest.base,'importShow',[show])).body.result.error,/Previous configuration retained/); }
  finally {store.flush=flush;}
  assert.deepEqual(store.getStills(),original);
  assert.deepEqual(fs.readdirSync(dir),files);
  assert.equal((await rpc(dest.base,'importShow',[show],{'X-StageTrellis-Show':'1'})).body.result.ok,true);
  const restored=store.getStills();
  assert.equal(restored.list[1].name,'Closing');
  assert.equal(restored.activeId,restored.list[1].id);
  assert.notEqual(restored.activeId,active.id);
  assert.deepEqual(new (require('../server/settings').SettingsStore)(store.file).getStills(),restored);
  const response=await fetch(dest.base+'/stills/'+restored.activeId+'.png');
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'),PNG_1PX);
  assert.equal(fs.readdirSync(dir).length,2);
  assert.ok(!fs.existsSync(path.join(dir,files[0])));
  delete show.stills;
  await rpc(dest.base,'importShow',[show]);
  assert.deepEqual(store.getStills(),restored);
});

test('ATEM macro backups require a confirmed switcher and slot and verify uploaded bytes',async t=>{
  const src=await boot(), dest=await boot();
  t.after(()=>src.app.close());
  t.after(()=>dest.app.close());
  await Promise.all([waitForConnected(src.app),waitForConnected(dest.app)]);
  const source=src.app.atem.atem, driver=dest.app.atem.atem;
  source.macroBytes.set(0,Buffer.from([0,255,3,0,22]));
  source.state.macro.macroProperties[0].description='Opening cue';
  const item=(await rpc(src.base,'exportMacro',[0])).body.result;
  const {model,ip}=dest.app.atem.snapshot();
  const target={ip,model,name:'Start',occupied:true};
  const restore=(entry=item,confirm=target)=>rpc(dest.base,'restoreMacro',[entry,confirm]);
  const oldSession=dest.app.atem.snapshot().sessionId;
  driver.handlers.disconnected();
  driver.handlers.connected();
  assert.match((await restore(item,{...target,sessionId:oldSession})).body.error,/confirmed target/);
  assert.match((await rpc(dest.base,'exportMacro',[0,oldSession])).body.error,/connection changed/);
  target.sessionId=dest.app.atem.snapshot().sessionId;
  assert.match((await restore(item,{...target,occupied:false})).body.error,/confirmed target/);
  assert.match((await restore(item,{...target,ip:'wrong'})).body.error,/confirmed target/);
  assert.match((await restore({...item,sha256:'invalid'})).body.error,/Damaged/);
  driver.state.macro.macroPlayer.isRunning=true;
  assert.match((await restore()).body.error,/Stop macro/);
  driver.state.macro.macroPlayer.isRunning=false;
  assert.equal(driver.calls.length,0);
  assert.equal((await restore()).body.result.ok,true);
  assert.deepEqual(driver.macroBytes.get(0),source.macroBytes.get(0));
  assert.equal(driver.state.macro.macroProperties[0].description,'Opening cue');
  assert.equal(driver.calls.some(c=>c[0]==='macroRun'),false);
  driver.downloadMacro=async ()=>Buffer.from('wrong');
  assert.match((await restore()).body.error,/readback differs.*slot 1/);
  driver.uploadMacro=async ()=>{
    await assert.rejects(dest.app.atem.command('macro',{index:0}),/transfer to finish/);
    dest.app.atem.emit('state',{connected:false});
  };
  driver.macroUpdateProperties=async ()=>assert.fail('metadata sent after disconnect');
  assert.match((await restore()).body.error,/state changed.*slot 1/);
  assert.equal(dest.app.atem.macroTransferActive,false);
});

test('stills: a failed settings commit preserves the active image and removes uncommitted uploads', async t=>{
  const {app,base}=await boot();
  t.after(()=>app.close());
  assert.equal((await rpc(base,'uploadStill',['Opening',PNG_1PX])).body.result.ok,true);
  const original=app.store.getStills();
  const dir=path.join(path.dirname(app.store.file),'stills');
  const files=fs.readdirSync(dir);
  const flush=app.store.flush;
  app.store.flush=()=>false;
  try {
    assert.equal((await rpc(base,'uploadStill',['Closing',PNG_1PX])).body.result.ok,false);
    assert.equal((await rpc(base,'removeStill',[original.activeId])).body.result.ok,false);
    assert.deepEqual(app.store.getStills(),original);
    assert.deepEqual(fs.readdirSync(dir),files);
    assert.equal(fs.readFileSync(path.join(dir,files[0])).toString('base64'),PNG_1PX);
    for(const file of [app.store.file,app.store.recoveryFile]){
      const saved=JSON.parse(fs.readFileSync(file,'utf8'));
      assert.deepEqual(saved.stills,original.list);
      assert.equal(saved.activeStill,original.activeId);
    }
  } finally {app.store.flush=flush;}
});

test('stills: only real pictures are accepted, served, selectable and removable', async () => {
  const { app, base } = await boot();
  try {
    const bad = await rpc(base, 'uploadStill', ['evil.png', Buffer.from('<script>alert(1)</script>').toString('base64')]);
    assert.strictEqual(bad.body.result.ok, false);
    const up = await rpc(base, 'uploadStill', ['Welcome.png', PNG_1PX]);
    assert.strictEqual(up.body.result.ok, true);
    const boot1 = (await rpc(base, 'bootstrap')).body.result;
    assert.strictEqual(boot1.stills.list.length, 1);
    assert.strictEqual(boot1.stills.activeId, boot1.stills.list[0].id);
    assert.strictEqual(boot1.stills.list[0].name, 'Welcome');
    const { id, ext } = boot1.stills.list[0];
    const img = await fetch(base + '/stills/' + id + '.' + ext);
    assert.strictEqual(img.status, 200);
    assert.strictEqual(img.headers.get('content-type'), 'image/png');
    assert.strictEqual((await fetch(base + '/stills/000000000000.png')).status, 404);
    assert.strictEqual((await fetch(base + '/stills/..%2Fsettings.json')).status, 404);
    const gone = await rpc(base, 'removeStill', [id]);
    assert.strictEqual(gone.body.result.ok, true);
    assert.strictEqual((await fetch(base + '/stills/' + id + '.' + ext)).status, 404);
  } finally {
    await app.close();
  }
});

test('stills: at most 8 are kept', async () => {
  const { app, base } = await boot();
  try {
    for (let i = 0; i < 8; i++) assert.strictEqual((await rpc(base, 'uploadStill', ['s' + i, PNG_1PX])).body.result.ok, true);
    assert.strictEqual((await rpc(base, 'uploadStill', ['one-too-many', PNG_1PX])).body.result.ok, false);
  } finally {
    await app.close();
  }
});

test('quit saves, replies, then asks the program to exit', async () => {
  let quit = 0;
  const { app, base } = await boot({ onQuit: () => quit++ });
  const r = await rpc(base, 'quit');
  assert.strictEqual(r.body.result.ok, true);
  assert.ok(fs.existsSync(app.store.file), 'settings written before exit');
  await new Promise((r2) => setTimeout(r2, 700));
  assert.strictEqual(quit, 1);
});

test('factory reset needs the typed word, deletes only our files, and exits', async () => {
  let quit = 0;
  const { app, base } = await boot({ onQuit: () => quit++ });
  const dir = path.dirname(app.store.file);
  await rpc(base, 'saveCameras', [[{ id: 'a', name: 'Cam A' }]]);
  app.store.flush();
  fs.mkdirSync(path.join(dir, 'stills'));
  fs.writeFileSync(path.join(dir, 'stills', 'aabbccddeeff.png'), 'x');
  fs.writeFileSync(path.join(dir, 'someone-elses.txt'), 'keep me');

  const bad = await rpc(base, 'factoryReset', ['reset']);
  assert.strictEqual(bad.body.result.ok, false);
  assert.ok(fs.existsSync(app.store.file), 'nothing deleted without the word');

  const events = [];
  const sse = await fetch(base + '/events');
  const reader = sse.body.getReader();
  (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      events.push(Buffer.from(value).toString());
    }
  })().catch(() => {});
  await new Promise((r) => setTimeout(r, 100));

  const ok = await rpc(base, 'factoryReset', ['RESET']);
  assert.strictEqual(ok.body.result.ok, true);
  assert.ok(!fs.existsSync(app.store.file), 'settings file gone');
  assert.ok(!fs.existsSync(path.join(dir, 'stills')), 'stills gone');
  assert.ok(fs.existsSync(path.join(dir, 'someone-elses.txt')), 'foreign file untouched');
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(events.join('').includes('factory-reset'), 'windows were told');
  assert.strictEqual(quit, 1);
  assert.ok(!fs.existsSync(app.store.file), 'nothing re-saved on the way out');
});
