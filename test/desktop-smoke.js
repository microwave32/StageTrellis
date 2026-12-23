'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { FakeAtem } = require('./helpers/fake-atem');
const sourceRoot = path.resolve(__dirname,'..');
const packagePaths = {
  win32:'win-unpacked/resources/app.asar',
  linux:'linux-unpacked/resources/app.asar',
  darwin:(process.arch==='arm64'?'mac-arm64':'mac')+'/StageTrellis.app/Contents/Resources/app.asar'
};
const payload = process.argv.find(arg=>arg.startsWith('--payload='))?.slice('--payload='.length);
const portable = process.argv.includes('--studio-check');
const root = portable ? path.join(sourceRoot,'..','app.asar') : process.argv.includes('--packaged')
  ? (payload ? path.join(payload,'resources','app.asar') : path.join(sourceRoot,'release',packagePaths[process.platform]))
  : sourceRoot;
const { startDesktop } = require(path.join(root, 'server/desktop-origin.js'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'stage-desktop-test-'));
app.setPath('userData',dir);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

// Installed before application startup in an isolated window. No hardware calls or live event feed.
function installRoleFixture(bootstrap) {
  if (bootstrap.accessRole === 'guest') localStorage.setItem('stageTrellis.panelLocked','1');
  sessionStorage.setItem('stageTrellis.termsAcceptance', JSON.stringify({version:'1', acceptedAt:new Date().toISOString()}));
  window.testCalls = [];
  window.mediaCalls = 0;
  navigator.mediaDevices.getUserMedia = async () => { window.mediaCalls++; throw Error('Capture unavailable'); };
  window.EventSource = class extends EventTarget {
    static CLOSED = 2;
    constructor() { super(); window.testFeed = this; this.readyState = 1; }
    close() {}
  };
  window.emit = (name, payload) => testFeed.dispatchEvent(new MessageEvent(name,{data:JSON.stringify(payload)}));
  window.updateState = patch => emit('atem:state',{...Hub.snapshot,...patch,revision:Hub.snapshot.revision+1});
  window.fetch = async (url, options) => {
    if (url !== '/rpc') throw Error('Unexpected remote request');
    const {method,args} = JSON.parse(options.body);
    if (!['bootstrap','metrics'].includes(method)) testCalls.push([method,...args]);
    const result = method === 'bootstrap' ? bootstrap : {ok:true,cpu:1,memoryMb:40};
    return Response.json({ok:true,result});
  };
  window.testReady = new Promise(resolve => {
    addEventListener('commandhub:ready', () => resolve('ready'), {once:true});
    addEventListener('commandhub:failed', e => resolve(e.detail), {once:true});
    setTimeout(() => resolve('Role startup timed out'), 8000);
  });
}

async function testRemoteRoles(port, initial, errors) {
  for (const [role,query] of [['guest',''],['guest','?panel=switcher'],['camera','']]) {
    const win = new BrowserWindow({show:false, width:390, height:844,
      webPreferences:{partition:'role-test-'+role+query, sandbox:true, backgroundThrottling:false}});
    const wc = win.webContents;
    const js = script => wc.executeJavaScript(script);
    wc.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
    try {
      const bootstrap = {...initial,accessRole:role,operator:'Test operator',logs:[],stills:[],
        cameras:[{id:'wide',name:'Wide',atemInput:1,ptz:{type:role==='camera'?'visca-raw':'none'}}]};
      await win.loadURL('http://127.0.0.1:'+port+'/'+query);
      assert.equal(await js('typeof window.hub'),'undefined');
      await js('('+installRoleFixture.toString()+')('+JSON.stringify(bootstrap)+')');
      await js("document.body.append(Object.assign(document.createElement('script'),{src:'terms-gate.js'}))");
      assert.equal(await js('window.testReady'),'ready',role+query+' startup errors '+errors.join(' '));
      assert.equal(await js('Hub.accessRole'),role);
      for (const [width,height] of [[390,844],[1024,768]]) {
        win.setContentSize(width,height);
        await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
        assert.deepEqual(await js('[innerWidth,innerHeight]'),[width,height]);
        assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'),true,role+' overflow at '+width);
        if (role === 'guest') {
          assert.equal(await js("!!document.querySelector('.lock-shield')"),false);
          assert.equal(await js("localStorage.getItem('stageTrellis.panelLocked')"),'1');
          assert.equal(await js("document.querySelector('.monitor-program strong')?.innerText"),'Wide');
          assert.equal(await js("document.querySelector('.monitor-preview strong')?.innerText"),'Pulpit');
          assert.equal(await js("document.querySelector('.monitor-inputs .pgm strong')?.innerText"),'Wide');
          assert.equal(await js("document.querySelector('.monitor-inputs .pvw strong')?.innerText"),'Pulpit');
          assert.match(await js("document.querySelector('.monitor-stream').innerText"),/4\.50 Mb\/s/);
          assert.match(await js("document.querySelector('.monitor-record').innerText"),/120 min left/);
          await js("emit('audio:levels',{master:[4000,8000,32767,16000],rms:{master:[0.25,0.5]}})");
          assert.deepEqual(await js("Array.from(document.querySelectorAll('.monitor-master i'),i=>i.style.width)"),['25%','50%']);
          assert.match(await js("document.querySelector('.monitor-master').innerText"),/Clipping/);
          await js("emit('audio:levels',{master:[4000,8000,16384,24576],rms:{master:[0.25,0.5]}})");
          assert.equal(await js("document.querySelectorAll('#app :is(button,select,input,video,[role=button])').length"),0);
        } else {
          assert.equal(await js(`(()=>{
            const stick=document.querySelector('.joystick[aria-disabled="false"]');
            if (!stick) return false;
            const rect=stick.getBoundingClientRect();
            return rect.width>=200 && stick.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
          })()`),true,'Joystick reachable at '+width);
          assert.equal(await js("document.querySelector('.cam-tabs .camera-tally')?.dataset.state"),'pgm');
          assert.equal(await js("document.querySelectorAll('.preset:enabled').length"),8);
          assert.equal(await js("!!document.querySelector('.desk-nav,.switcher-body,.preset-edit,.setup-guide')"),false);
        }
        if (!query && process.argv.includes('--preview')) {
          await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
          const file = path.join(dir,role+'-'+width+'.png');
          fs.writeFileSync(file,(await wc.capturePage()).toPNG());
          console.log('Role preview',file);
        }
      }
      await js("updateState({me:{...Hub.snapshot.me,program:2,preview:1}})");
      if (role === 'guest') {
        assert.equal(await js("document.querySelector('.monitor-inputs .pgm strong').innerText"),'Pulpit');
        await js("updateState({me:{...Hub.snapshot.me,ftbFullyBlack:true}})");
        assert.equal(await js("document.querySelector('.monitor-program strong').innerText"),'Black');
        assert.equal(await js("document.querySelector('.monitor-inputs .pgm')"),null);
        await js("updateState({connected:false,me:null})");
        assert.match(await js("document.querySelector('.guest-monitor').innerText"),/Virtual video stays on the host/);
        assert.equal(await js("document.querySelectorAll('.monitor-cell.active,.monitor-inputs > *').length"),0);
        assert.equal(await js("document.querySelector('.monitor-master i').style.width"),'0%');
        await js("for(const key of ['1',' ','Enter']) document.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))");
        assert.deepEqual(await js('testCalls'),[]);
      } else {
        assert.equal(await js("document.querySelector('.cam-tabs .camera-tally').dataset.state"),'pvw');
        await js(`for (const [selector,key] of [['.joystick','ArrowRight'],['.zoom-btn',' ']]) {
          const control=document.querySelector(selector);
          control.focus();
          for(const type of ['keydown','keyup']) control.dispatchEvent(new KeyboardEvent(type,{key,bubbles:true}));
        }
        document.querySelector('.preset').click()`);
        assert.deepEqual(await js('testCalls.slice(0,5).map(call=>call.slice(0,3))'),
          ['move','stop','zoom','zoom','recall'].map(action=>['ptz','wide',action]));
        for (const event of ['blur','pagehide','stagetrellis:offline']) {
          await js("document.querySelector('.zoom-btn').dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true}));window.dispatchEvent(new Event("+JSON.stringify(event)+"))");
          const speeds = await js('testCalls.slice(-2).map(call=>call[3]?.v)');
          assert.ok(speeds[0]<0 && speeds[1]===0,'Zoom did not stop on '+event);
        }
        const beforeRemoval = await js('testCalls.length');
        await js("emit('cameras:changed',[])");
        assert.equal(await js('testCalls.length'),beforeRemoval,'An idle panel should not send a stop when a camera is removed');
        assert.equal(await js("document.querySelector('.joystick').getAttribute('aria-disabled')"),'true');
      }
      assert.equal(await js('mediaCalls'),0);
      await js("testFeed.readyState=0;emit('error',null)");
      const banner="document.querySelector('#app > [role=alert]').textContent";
      assert.match(await js(banner),/Reconnecting automatically/);
      const code = role==='camera' ? 403 : query ? 503 : 401;
      await js(`window.fetch=async (url,options)=>{
        if(url==='/' && options.method==='HEAD') return new Response(null,{status:${code}});
        throw Error('Unexpected request');
      }; testFeed.readyState=2;emit('error',null);hub.streamFailure().then(()=>true)`);
      assert.match(await js(banner),code===503 ? /Live updates stopped/ : /Access refused.*Sign in/);
      assert.equal(await js('Hub.serverOffline'),true);
    } finally { win.destroy(); }
  }
  console.log('Guest monitor and camera operator smoke passed at phone and tablet sizes');
}

async function testFaders(wc,js,wait,driver) {
  const input = (method, params) => wc.debugger.sendCommand('Input.'+method,params);
  wc.debugger.attach();
  try {
    await wc.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true});
    // A slow drag sends twice (timer and change), so keep every request to await before resetting the level.
    await js("(()=>{const send=window.fetch;window.faderRequests=[];window.fetch=(...a)=>{const r=send(...a);faderRequests.push(r);return r;};})()");
    for (const [selector,level] of [['.ch .fader',driver.state.audio.channels[1]],['.master-audio .fader',driver.state.audio.master]]) {
      const original=level.gain;
      const slider="document.querySelector('"+selector+"')";
      const {x,y,target} = await js(`(async()=>{
        const s=${slider};
        s.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const b=s.getBoundingClientRect();
        const x=Math.round(b.left+9+(b.width-18)*(s.valueAsNumber-s.min)/(s.max-s.min));
        const y=Math.round(b.top+b.height/2);
        if (document.elementFromPoint(x,y)!==s) throw Error('Fader not reachable: '+s.ariaLabel);
        window.faderEvents=[];
        for (const e of ['pointerup','pointercancel']) s.addEventListener(e,event=>{
          if(event.isTrusted) faderEvents.push(event.pointerType+':'+e);
        });
        s.addEventListener('change',()=>faderEvents.push('change'));
        return {x,y,target:Math.round(b.left+b.width*.35)};
      })()`);
      const mouse = (type,px=x) => input('dispatchMouseEvent',{type,x:px,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
      const touch = (type,px=x) => input('dispatchTouchEvent',{type,touchPoints:['touchStart','touchMove'].includes(type)?[{x:px,y}]:[]});
      const report = async gain => {
        level.gain=gain;
        driver.handlers.stateChanged();
        await wait(slider+'.valueAsNumber==='+gain);
      };
      await mouse('mousePressed');
      await mouse('mouseReleased');
      await wait("faderEvents.includes('mouse:pointerup')");
      await report(-22);
      await report(original);
      await touch('touchStart');
      await touch('touchCancel');
      await wait("faderEvents.includes('touch:pointercancel')");
      await report(-18);
      await report(original);
      await js('faderEvents.length=0');
      await touch('touchStart');
      await touch('touchMove',target);
      await touch('touchEnd');
      await wait("faderEvents.includes('touch:pointerup') && faderEvents.includes('change')");
      await js('Promise.allSettled(faderRequests).then(()=>true)');
      await wait((selector.startsWith('.ch')?'Hub.snapshot.audio[0].gain':'Hub.snapshot.audioMasterGain')+' < -25');
      assert.ok(level.gain < -25,selector+' drag');
      await report(original);
    }
    console.log('Chromium mouse release, touch cancel and touch drag passed on channel and master');
  } finally {
    await wc.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:false});
    wc.debugger.detach();
  }
}

async function testPopoutReload(wc,js,wait,feeds,driver) {
  const children = [];
  const created = child => children.push(child);
  wc.setWindowOpenHandler(() => ({action:'allow',overrideBrowserWindowOptions:{show:false,webPreferences:{backgroundThrottling:false}}}));
  wc.on('did-create-window',created);
  async function until(check,label) {
    for (let i=0;i<120;i++) {
      if (await check()) return;
      await new Promise(resolve=>setTimeout(resolve,60));
    }
    throw Error('Timed out waiting for '+label+' ('+children.length+' windows, '+feeds.size+' streams)');
  }
  async function open(panels) {
    for (const panel of panels) assert.equal(await js("Hub.windows.popOut('"+panel+"').ok"),true);
    await until(()=>children.length===panels.length && children.every(c=>!c.webContents.isLoading()),'child load');
    const all = async expression => (await Promise.all(children.map(c=>c.webContents.executeJavaScript(expression)))).every(Boolean);
    await until(()=>all("!!document.querySelector('.popout .panel') && hub.stream===opener.hub.stream && hub.stream.readyState===1"),'shared stream');
    await until(()=>feeds.size===1,'one event connection');
    const original=driver.state.video.mixEffects[0].previewInput;
    const preview=original===4 ? 3 : 4;
    await driver.changePreviewInput(preview);
    await until(()=>all('Hub.snapshot.me?.preview==='+preview),'live child Preview');
    await driver.changePreviewInput(original);
    await wait('Hub.snapshot.me?.preview==='+original);
  }
  try {
    await open(['switcher','audio','keys','multiview','ptz','log','cameras']);
    const first=[...feeds][0];
    const loaded=new Promise(resolve=>wc.once('did-finish-load',resolve));
    wc.reload();
    await loaded;
    await wait("!!document.querySelector('.usk-slider input')");
    await until(()=>children.every(c=>c.isDestroyed()) && !feeds.has(first),'reload cleanup');
    children.length=0;
    await open(['switcher']);
    await js("Hub.windows.close('switcher')");
    await until(()=>children[0].isDestroyed(),'replacement cleanup');
    console.log('Seven pop-outs shared one stream, closed on reload and rejoined on replacement');
  } finally {
    wc.removeListener('did-create-window',created);
    for (const c of children) if (!c.isDestroyed()) c.destroy();
  }
}

async function testDesktopClose() {
  const {desktopSafety}=require(path.join(root,'server/desktop-safety'));
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true}});
  const host={atem:{snapshot:()=>({recording:{state:1}})}};
  let count=0;
  const errors=[];
  desktopSafety({service:()=>host,main:()=>win,stopping:()=>false,
    ask:async()=>({response:count++}), report:e=>errors.push(e)}).watch(win,'about:blank');
  try {
    await win.loadURL('about:blank');
    win.close();
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.equal(count,1);
    assert.equal(win.isDestroyed(),false);
    win.close();
    for(let i=0;i<60 && !win.isDestroyed();i++) await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(count,2);
    assert.equal(win.isDestroyed(),true);
    assert.deepEqual(errors,[]);
    console.log('Recording close guard passed');
  } finally { if (!win.isDestroyed()) win.destroy(); }
}

async function run() {
  if (portable) assert.equal(require(path.join(root,'package.json')).version,require('../package.json').version);
  await testDesktopClose();
  if (process.argv.includes('--packaged')) {
    const source = path.resolve(__dirname, '..');
    let count = 0;
    function compare(relative) {
      const local = path.join(source,relative);
      const bundled = path.join(root,relative);
      if (fs.statSync(local).isDirectory()) {
        const files = fs.readdirSync(local).sort();
        assert.deepEqual(fs.readdirSync(bundled).sort(),files,'Unexpected packaged files in '+relative);
        for (const file of files) compare(path.join(relative,file));
      } else {
        assert.ok(fs.readFileSync(local).equals(fs.readFileSync(bundled)),'Stale package. Rebuild '+relative);
        count++;
      }
    }
    for (const item of ['desktop.js','public','server','guide']) compare(item);
    assert.equal(require(path.join(root,'package.json')).version,require('../package.json').version);
    console.log(count+' packaged files match source');
  }
  const driver = require(path.join(root,'node_modules/atem-connection'));
  assert.equal(typeof driver.Atem,'function');
  const { AtemManager } = require(path.join(root,'server/atem.js'));
  const client = new AtemManager()._createAtem();
  assert.ok(client instanceof driver.Atem);
  await client.destroy();
  const moves = [];
  assert.equal(typeof require(path.join(root,'node_modules/bonjour-service')).Bonjour,'function');
  const options = { dataFile:path.join(dir,'settings.json'), AtemClass:FakeAtem,
    Bonjour:class {
      server={mdns:new (require('node:events').EventEmitter)()};
      find(opts,found){
        found({name:'Studio',txt:{class:'AtemSwitcher'},addresses:['192.0.2.9']});
        return {stop(){}};
      }
      destroy(){}
    },
    visca:{run:async (cam,action,args) => moves.push([cam.id,action,action==='image'?args:args.n]), close(){}} };
  let service = await startDesktop(dir, options);
  const { port } = service.server.address();
  const feeds = new Set();
  service.server.on('request',(req,res)=>{
    if (req.url === '/events') { feeds.add(res); res.on('close',()=>feeds.delete(res)); }
  });
  const win = new BrowserWindow({ show:false, width:1440, height:960, webPreferences:{ preload:path.join(root,'server/update-preload.js'), partition:'stage-test', sandbox:true, backgroundThrottling:false } });
  const {createUpdates,attachUpdates}=require(path.join(root,'server/updates.js'));
  const updates=await createUpdates({packaged:true,platform:process.platform,release:require(path.join(root,'package.json')).stageRelease});
  attachUpdates(require('electron').ipcMain,updates,()=>win,'http://127.0.0.1:'+port);
  assert.equal(typeof require(path.join(root,'node_modules/electron-updater')).NsisUpdater,'function');
  const errors = [];
  const wc = win.webContents;
  require(path.join(root,'server/desktop-permissions.js')).attachPermissions(wc.session,'http://127.0.0.1:'+port,()=>win);
  wc.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
  const js = script => wc.executeJavaScript(script);
  const wait = async condition => {
    for (let i = 0; i < 100; i++) {
      if (await js(condition)) return;
      await new Promise(resolve => setTimeout(resolve,75));
    }
    throw Error('Timed out waiting for ' + condition + ' ' + errors.join(' '));
  };
  try {
    const state = service.atem.atem.state;
    state.info.apiVersion=131103;
    state.audio.monitor = {solo:false, soloSource:1};
    state.audio.channels[1].mixOption = 2;
    service.store.setCameras([{id:'wide', name:'Wide', atemInput:1, ptz:{type:'visca-raw',ip:'192.0.2.2'}}]);
    state.video.mixEffects[0].upstreamKeyers = [{ mixEffectKeyType:1, onAir:false, fillSource:1, cutSource:2,
      advancedChromaSettings:{properties:{spillSuppression:400}}, dveSettings:{} }];
    state.streaming = { status:{state:4,error:0}, stats:{encodingBitrate:4500000,cacheUsed:10} };
    state.recording = { status:{state:0,error:2,recordingTimeAvailable:7200} };
    await win.loadURL('http://127.0.0.1:' + port);
    await js("sessionStorage.setItem('stageTrellis.termsAcceptance', JSON.stringify({version:'1', acceptedAt:new Date().toISOString()}))");
    await win.loadURL('http://127.0.0.1:' + port);
    await wait("document.querySelector('.usk-slider input')?.value === '400'");
    await testRemoteRoles(port, await js('window.hub.bootstrap()'), errors);
    await testPopoutReload(wc,js,wait,feeds,service.atem.atem);
    await require('./helpers/operator-controls')(service.atem.atem,js,wait);
    assert.equal(await js("navigator.permissions.query({name:'window-management'}).then(s=>s.state)"),'granted');
    const setLayout = value => js(`var layoutBox=document.querySelector('.desk-nav select');layoutBox.value='${value}';layoutBox.dispatchEvent(new Event('change'))`);
    const fits = async () => {
      await js('new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      assert.equal(await js("document.documentElement.scrollWidth <= innerWidth"),true);
    };
    await fits();
    await setLayout('multiview');
    for (const width of [390,820]) {
      win.setContentSize(width,844);
      await fits();
      assert.equal(await js("document.querySelector('#desk-links').offsetWidth"),0);
      await js("document.querySelector('.nav-toggle').click()");
      await fits();
      assert.ok(await js("document.querySelector('#desk-links [title=Audio]').offsetWidth>0"));
      await js("document.querySelector('#desk-links [title=Audio]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
      assert.ok(await js("document.activeElement.matches('.nav-toggle') && document.querySelector('#desk-links').hidden"));
      await js("document.querySelector('.nav-toggle').click();document.querySelector('#desk-links [title=Audio]').click()");
      assert.ok(await js("document.querySelector('#desk-links').hidden && document.querySelector('.ch-actions').offsetWidth>0"));
      await js("document.querySelector('.nav-toggle').click();document.querySelector('#desk-links [title=Switcher]').click()");
    }
    win.setContentSize(1440,960);
    await fits();
    await js(`
      window.fixture={original:navigator.mediaDevices.getUserMedia, opens:0};
      navigator.mediaDevices.getUserMedia=async()=>{
        fixture.opens++;
        const canvas=fixture.canvas=document.createElement('canvas');
        canvas.width=640; canvas.height=360;
        const g=canvas.getContext('2d');
        fixture.timer=setInterval(()=>g.fillRect(0,0,1,1),60);
        return fixture.stream=canvas.captureStream(12);
      };
      fixture.hit=(x,y)=>{
        const r=document.querySelector('.hdmi-feed').getBoundingClientRect();
        return document.elementFromPoint(r.left+r.width*x,r.top+r.height*y)?.closest('.cam-hit') || null;
      };
      window.hub.setSetting('multiview','captureDeviceId','hdmi-fixture')`);
    await wait("document.querySelectorAll('.hdmi-zone .cam-hit').length===4");
    assert.equal(await js("Hub.captureStats()?.active"),true);
    await js(`(()=>{
      const track=fixture.stream.getVideoTracks()[0];
      const getSettings=track.getSettings.bind(track);
      track.getSettings=()=>({...getSettings(),deviceId:'hdmi-fixture'});
      navigator.mediaDevices.enumerateDevices=async()=>[{kind:'videoinput',label:'Main capture',deviceId:'hdmi-fixture'}];
      Hub.openSettings('setup');
    })()`);
    await wait("document.querySelector('[aria-label=\"Capture device for multiview\"]')?.value==='hdmi-fixture'");
    await js("[...document.querySelectorAll('.setup-guide button')].find(b=>b.textContent==='Test capture').click()");
    await wait("document.querySelector('.setup-guide').textContent.includes('640 × 360')");
    assert.equal(await js("document.querySelector('.setup-preview').srcObject===document.querySelector('.hdmi-feed').srcObject"),true);
    await js("[...document.querySelectorAll('.setup-guide button')].find(b=>b.textContent==='Stop test').click(); Hub.closeSettings(); delete navigator.mediaDevices.enumerateDevices");
    assert.equal(await js("fixture.opens===1 && document.querySelector('.hdmi-feed').srcObject.active"),true);
    const position=state.video.mixEffects[0].transitionPosition;
    Object.assign(position,{inTransition:true,handlePosition:3750});
    service.atem.atem.handlers.stateChanged();
    await wait("document.querySelector('.take-readout progress')?.value===38");
    assert.equal(await js("document.querySelector('.take-readout span').textContent"),'38%');
    position.inTransition=false;
    position.handlePosition=0;
    service.atem.atem.handlers.stateChanged();
    await wait("document.querySelector('.take-readout span')?.textContent==='Ready'");
    for (const [w,h] of [[1024,768],[1440,900]]) {
      win.setContentSize(w,h);
      await js('window.scrollTo(0,0)');
      await fits();
      assert.equal(await js("document.querySelectorAll('.hdmi-frame video').length"),1);
      assert.equal(await js("fixture.hit(.125,.625)?.title"),'Preview Wide');
      assert.equal(await js("fixture.hit(.125,.625)?.getAttribute('aria-label')"),'Preview Wide, on Program');
      assert.equal(await js("!!fixture.hit(.125,.875)"),false);
      assert.equal(await js("!!fixture.hit(.125,.25)"),false);
      assert.equal(await js("document.querySelector('.transition .btn.big').getBoundingClientRect().bottom <= innerHeight"),true);
      await js("document.querySelector('.nav-toggle').click()");
      await fits();
      assert.ok(await js("document.querySelector('.desk-nav').offsetWidth<=70 && document.querySelector('.nav-toggle').getAttribute('aria-expanded')==='false'"));
      assert.equal(await js("fixture.hit(.125,.625)?.title"),'Preview Wide');
      assert.equal(await js("localStorage.getItem('stageTrellis.compactNavigation')"),'1');
      await js("document.querySelector('.nav-toggle').click()");
      await fits();
      assert.equal(await js("fixture.opens"),1);
    }
    await js("fixture.hit(.625,.625).click()");
    await wait("Hub.currentSnap().me.preview===3 && Hub.currentSnap().me.program===1");
    await js("fixture.hit(.375,.625).click()");
    await wait("Hub.currentSnap().me.preview===2");
    for(let i=5;i<=8;i++) state.inputs[i]={shortName:'C'+i,longName:'Camera '+i};
    service.atem.atem.handlers.stateChanged();
    await js("window.hub.setSetting('multiview','captureInputs','8')");
    await wait("fixture.hit(.875,.875)?.title==='Preview Camera 8'");
    await js("window.hub.setSetting('multiview','captureInputs','monitor')");
    await wait("!document.querySelector('.hdmi-zone')");
    assert.equal(await js("fixture.opens"),1);
    await js("fixture.canvas.height=480");
    await wait("document.querySelector('.hdmi-feed').videoHeight===480");
    await js("window.hub.setSetting('multiview','captureInputs','4')");
    await wait("Hub.settings.multiview.captureInputs==='4' && !document.querySelector('.hdmi-zone')");
    await js("window.hub.setSetting('multiview','captureDeviceId','')");
    await wait("fixture.stream.getTracks()[0].readyState==='ended'");
    assert.equal(await js("Hub.captureStats()"),null);
    await js("clearInterval(fixture.timer); navigator.mediaDevices.getUserMedia=fixture.original; delete window.fixture");
    for(let i=5;i<=8;i++) delete state.inputs[i];
    service.atem.atem.handlers.stateChanged();
    win.setContentSize(1440,960);
    await setLayout('shader');
    await wait("document.querySelector('.cam-tabs .camera-tally')?.textContent==='● Program'");
    assert.equal(await js(`Hub.refreshTallies({connected:true,me:{program:2,preview:1}});
      document.querySelector('.cam-frame .camera-tally').textContent`),'▲ Preview');
    assert.equal(await js("Hub.refreshTallies({connected:false});document.querySelectorAll('.camera-tally:not([hidden])').length"),0);
    await js("Hub.refreshTallies(Hub.currentSnap())");
    for (const selector of ['.timer-button','[title="Keyboard shortcuts (?)"]','[title^="Pop out "]']) {
      assert.equal(await js(`(async()=>{
        const trigger=[...document.querySelectorAll(${JSON.stringify(selector)})].find(el=>el.getClientRects().length);
        if (!trigger) return 'missing trigger';
        const displays=Hub.windows.displays;
        try {
          Hub.windows.displays=async()=>[];
          trigger.focus(); trigger.click();
          await new Promise(resolve=>setTimeout(resolve,30));
          const dialog=document.querySelector('.overlay');
          if (!dialog?.contains(document.activeElement)) return 'missing focus';
          const items=[...dialog.querySelectorAll('button,input,select')].filter(el=>!el.disabled && el.getClientRects().length);
          const key=(key,shiftKey=false)=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true}));
          items[0].focus(); key('Tab',true);
          if (document.activeElement!==items.at(-1)) return 'backward tab escaped';
          key('Tab');
          if (document.activeElement!==items[0]) return 'forward tab escaped';
          key('Escape');
          return !dialog.isConnected && document.activeElement===trigger;
        } finally { Hub.windows.displays=displays; }
      })()`),true,selector);
    }
    assert.equal(await js(`(() => {
      const before=JSON.stringify(Hub.exportShortcuts());
      document.querySelector('[title="Keyboard shortcuts (?)"]').click();
      document.querySelector('.keys-table button').click();
      document.querySelector('.keys-overlay button').click();
      document.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyZ',key:'z'}));
      return JSON.stringify(Hub.exportShortcuts())===before;
    })()`),true);
    assert.equal(await js(`document.dispatchEvent(new KeyboardEvent('keydown',{code:'Digit1',repeat:true,cancelable:true}))`),true);
    // An existing operator keeps the old key map until explicitly swapping.
    assert.equal(await js("Hub.exportShortcuts().cut.code"),'Space');
    const keyDriver=service.atem.atem;
    const keyStart=keyDriver.calls.length;
    const press=code=>js(`document.dispatchEvent(new KeyboardEvent('keydown',{code:'${code}',bubbles:true,cancelable:true}))`);
    await js(`document.querySelector('[title="Keyboard shortcuts (?)"]').click();
      document.querySelector('.keys-actions button:last-child').click()`);
    assert.equal(await js("Hub.exportShortcuts().cut.code"),'Enter');
    assert.equal(await js("Hub.exportShortcuts().auto.code"),'Space');
    await press('Enter');
    await js(`document.querySelector('[data-action="preview3"]').click();
      document.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyZ',key:'z',cancelable:true}))`);
    assert.equal(await js("Hub.exportShortcuts().preview3.code"),'KeyZ');
    assert.equal(await js("Hub.setShortcut('cut','KeyZ',false)"),false);
    win.setContentSize(390,844);
    await fits();
    assert.equal(await js(`(()=>{
      const last=document.querySelector('[data-action="program9"]');
      last.focus();
      const rect=last.getBoundingClientRect();
      return document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===last &&
        [...document.querySelectorAll('.keys-modal,.keys-scroll')].every(el=>el.scrollWidth<=el.clientWidth);
    })()`),true,'Last binding reachable on phone');
    win.setContentSize(1024,768);
    await fits();
    wc.debugger.attach();
    try {
      await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{media:'print'});
      const printed=await js(`[...document.querySelectorAll('.key-binding')].filter(b=>b.checkVisibility() && b.offsetHeight>0)
        .map(b=>[b.dataset.action,b.innerText])`);
      assert.equal(printed.length,20);
      assert.equal(Object.fromEntries(printed).preview3,'Z');
      assert.equal(await js("document.querySelector('#app').offsetHeight"),0);
    } finally {
      await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{media:''});
      wc.debugger.detach();
    }
    for (const pageSize of ['Letter','A4']) {
      const pdf=await wc.printToPDF({pageSize});
      assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length,1,'Shortcut sheet fits '+pageSize);
    }
    win.setContentSize(1440,960);
    await js("document.querySelector('.keys-overlay button').click()");
    assert.equal(await js(`document.querySelector('.lock-btn').dispatchEvent(new KeyboardEvent('keydown',{code:'Enter',bubbles:true,cancelable:true}))`),true);
    await press('Space');
    await wait("Hub.currentSnap().me.program===2");
    await press('Enter');
    await wait("Hub.currentSnap().me.program===1");
    assert.deepEqual(keyDriver.calls.slice(keyStart).map(c=>c[0]),['autoTransition','cut']);
    const secondInput=state.inputs[2];
    delete state.inputs[2];
    keyDriver.handlers.stateChanged();
    await wait("!Hub.currentSnap().inputs.some(i=>i.id===2)");
    assert.equal(await press('Digit2'),true);
    assert.equal(await press('KeyZ'),false);
    await wait("Hub.currentSnap().me.preview===3");
    assert.deepEqual(keyDriver.calls.slice(keyStart+2).map(c=>c.slice(0,2)),[['changePreviewInput',3]]);
    state.inputs[2]=secondInput;
    keyDriver.handlers.stateChanged();
    await wait("Hub.currentSnap().inputs.some(i=>i.id===2)");
    await press('Digit2');
    await wait("Hub.currentSnap().me.preview===2");
    await js("Hub.setShortcut('preview3','Digit3',false)");
    // A damaged map must never switch the desk or hide the recovery controls.
    const beforeRecovery=keyDriver.calls.length;
    for (const damaged of ['{','null','{"cut":{"code":"Digit1"}}','{"auto":{"code":7}}','{"unknown":{}}']) {
      await js(`localStorage.setItem('stageTrellis.shortcuts.v1',${JSON.stringify(damaged)})`);
      assert.equal(await press('Enter'),true);
      assert.equal(await press('Space'),true);
      assert.equal(await press('Digit1'),true);
      assert.equal(await js("Hub.exportShortcuts()"),null);
    }
    await js(`window.prevConfirm=window.confirm;window.confirm=()=>false;
      document.querySelector('[title="Keyboard shortcuts (?)"]').click();
      document.querySelector('.keys-recovery button').click()`);
    assert.equal(await js("document.querySelector('.keys-recovery').hidden"),false);
    assert.equal(await js("document.querySelectorAll('.key-binding').length"),0);
    await js(`window.confirm=()=>true;
      document.querySelector('.keys-recovery button').click();
      window.confirm=prevConfirm;delete window.prevConfirm`);
    assert.equal(await js("document.querySelectorAll('.key-binding').length"),20);
    assert.equal(await js("Hub.exportShortcuts().cut.code"),'Enter');
    assert.equal(await js("Hub.exportShortcuts().auto.code"),'Space');
    assert.equal(keyDriver.calls.length,beforeRecovery);
    await js("document.querySelector('.keys-overlay button').click()");
    assert.equal(await js("document.querySelector('.ptz-body').offsetWidth>0"),true);
    await js("document.querySelector('.image-controls').open=true");
    await wait("!!document.querySelector('.shade-fields')");
    await js(`window.prompt=()=> 'Choir'; window.confirm=()=>true;
      const exposure=document.querySelector('.shade-fields [aria-label="Exposure"]');
      exposure.value='iris'; exposure.dispatchEvent(new Event('change'));
      const iris=document.querySelector('.shade-fields [aria-label="Iris position"]');
      iris.value='12';
      const imageClick=label=>Array.from(document.querySelectorAll('.shade-fields button')).find(b=>b.textContent===label).click();
      imageClick('Save look');iris.value='6';imageClick('Load look')`);
    assert.equal(await js("iris.value"),'12');
    assert.equal(moves.filter(m=>m[1]==='image').length,0);
    await js("imageClick('Apply to camera')");
    await wait("document.querySelector('.image-controls [role=status]:last-child').textContent.includes('Sent to Wide') || document.querySelector('.image-controls').textContent.includes('Sent to Wide')");
    assert.deepEqual(moves.find(m=>m[1]==='image'),['wide','image',{exposureMode:'iris',iris:12}]);
    assert.deepEqual(await js(`(() => {
      const canvas=document.createElement('canvas');canvas.width=canvas.height=100;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#808080';ctx.fillRect(40,40,20,20);
      Object.assign(canvas,{videoWidth:100,videoHeight:100,readyState:4});
      return Hub.imageTools.sample(canvas);
    })()`),[128,128,128]);
    await js("document.querySelector('.image-controls').open=false");
    await setLayout('director');
    await js("document.querySelector('.desk-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))");
    assert.equal(await js("document.querySelector('.desk-divider').getAttribute('aria-valuenow')"),'60');
    await setLayout('simple');
    assert.equal(await js("document.querySelector('.col-right').hidden"),true);
    await js("document.querySelector('.desk-nav [title=Audio]').click()");
    assert.equal(await js("document.querySelector('.ch-actions').offsetWidth>0"),true);
    await js("document.querySelector('.desk-nav [title=\"Reset layout\"]').click()");
    const popup = new BrowserWindow({ show:false, webPreferences:{ partition:'stage-test',sandbox:true,backgroundThrottling:false } });
    try {
      await popup.loadURL('http://127.0.0.1:' + port + '/?panel=switcher');
      await popup.webContents.executeJavaScript("sessionStorage.setItem('stageTrellis.termsAcceptance', JSON.stringify({version:'1',acceptedAt:new Date().toISOString()}))");
      await popup.loadURL('http://127.0.0.1:' + port + '/?panel=switcher');
      const popupWait = async expression => {
        for (let n=0;n<80;n++) {
          if (await popup.webContents.executeJavaScript(expression)) return;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        throw Error('Pop-out failed: ' + expression);
      };
      await popupWait("!!document.querySelector('.popout .bus-btn')");
      await popup.webContents.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown',{key:'?'}))");
      await popupWait("!!document.querySelector('.keys-overlay')");
      await js("document.querySelector('.lock-btn').click()");
      assert.equal(await js("document.querySelector('.desk').inert"),true);
      await popupWait("document.querySelector('.popout').inert && Hub.locked");
      await popupWait("!document.querySelector('.overlay')");
      assert.equal(await popup.webContents.executeJavaScript("Hub.ptz.recall(Hub.cams.list()[0],2,{}).then(reply=>reply.ok)"),false);
      assert.equal(await popup.webContents.executeJavaScript("Hub.send('cut').then(reply=>reply.ok)"),false);
      await js("document.querySelector('.lock-btn').click()");
      assert.equal(await js("document.querySelector('.desk').inert"),false);
      await popupWait("!document.querySelector('.popout').inert && !Hub.locked");
    } finally { popup.destroy(); }
    win.setContentSize(820,960);
    await fits();
    win.setContentSize(390,844);
    await fits();
    win.setContentSize(1440,960);
    await fits();
    const click = text => js("Array.from(document.querySelectorAll('.pane button')).find(b=>b.textContent===" + JSON.stringify(text) + ").click()");
    await js("window.confirm=()=>true; document.querySelector('.ch-actions [aria-label^=Solo]').click()");
    await wait("document.querySelector('.ch-actions [aria-label^=Solo]').getAttribute('aria-pressed')==='true'");
    await js("document.querySelector('.ch-actions button:last-child').click()");
    await wait("Hub.snapshot.audio[0].mixOption===0");
    await js("document.querySelector('.ch-actions button:last-child').click()");
    await wait("Hub.snapshot.audio[0].mixOption===2");
    await js("Hub.cams.setPreset('wide',2,{name:'Wide',data:{}});localStorage.setItem('stageTrellis.audioMixes.v1',JSON.stringify({Speech:{masterGain:-3,channels:[{id:1,gain:-10,mixOption:1}]}})); Hub.openSettings('scenes')");
    await js(`document.querySelector('[aria-label="Scene name"]').value='Sermon';
      document.querySelector('[aria-label="Scene mix"]').value='Speech';
      document.querySelector('[aria-label="Scene camera preset"]').value='0';
      document.querySelector('[aria-label="Network camera delay in seconds"]').value='0';
      document.querySelector('[aria-label="Lower third"]').value='clear';`);
    await click('Save current scene');
    await click('Edit');
    await js(`document.querySelector('[aria-label="Scene name"]').value='Message'`);
    await click('Update scene');
    await js("Hub.send('take',{id:3})");
    await wait("Hub.snapshot.me.program===3");
    await js("Hub.openSettings('rundown')");
    await click('Add rundown item');
    await js(`document.querySelector('[aria-label="Rundown input or scene"]').value='input:4';
      document.querySelector('[aria-label="Rundown item name"]').value='Closing';`);
    await click('Add rundown item');
    await js("Hub.cams.setPreset('wide',2,{data:null})");
    await click('Next — take to Program');
    await wait("document.querySelector('.cue-footer p').textContent.includes('unavailable')");
    assert.equal(state.video.mixEffects[0].programInput,3);
    assert.equal(await js("localStorage.getItem('stageTrellis.rundown.v1.cursor')"),'0');
    await js("Hub.cams.setPreset('wide',2,{data:{}})");
    // Lock during the network camera settling time, then immediately unlock.
    await js(`window.originalScenes=localStorage.getItem('stageTrellis.scenes.v1');
      const delayedScenes=JSON.parse(originalScenes);
      delayedScenes[0].camera.wait=30000;
      localStorage.setItem('stageTrellis.scenes.v1',JSON.stringify(delayedScenes));
      window.realDelay=Hub.panelDelay;
      Hub.panelDelay=(signal,ms)=>{
        if(ms===30000) window.preparingCamera=true;
        return realDelay(signal,ms);
      }; true`);
    await click('Next — take to Program');
    await wait("window.preparingCamera===true");
    await js("Hub.openSettings('rundown')");
    const nextButton = "document.querySelector('.rundown-next button')";
    assert.equal(await js(nextButton+".disabled && document.querySelector('.rundown-list').inert"),true);
    const oldSession = await js("Hub.snapshot.sessionId");
    service.atem.atem.handlers.disconnected();
    service.atem.atem.handlers.connected();
    await wait("Hub.snapshot.connected && Hub.snapshot.sessionId!=="+JSON.stringify(oldSession));
    await wait("document.querySelector('.cue-footer p').textContent.includes('Switcher connection changed')");
    assert.equal(await js("Hub.canUndoSwitch()"),false);
    assert.equal(await js(nextButton+".disabled"),false);
    assert.equal(await js("document.querySelector('.cue-footer button').disabled"),true);
    assert.equal(await js("localStorage.getItem('stageTrellis.rundown.v1.cursor')"),'0');
    assert.equal(state.video.mixEffects[0].programInput,3);
    await js('window.preparingCamera=false');
    await click('Next — take to Program');
    await wait("window.preparingCamera===true");
    assert.equal(await js(`(()=>{
      const stop=document.querySelector('.cue-lock');
      const r=stop.getBoundingClientRect();
      if(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==stop) return false;
      stop.click();
      const unlock=document.querySelector('.lock-btn');
      const ok=Hub.locked && document.querySelector('.lock-note').textContent.includes('cue steps cancelled') &&
        !document.querySelector('.overlay') && document.activeElement===unlock;
      unlock.click();
      Hub.panelDelay=realDelay;
      localStorage.setItem('stageTrellis.scenes.v1',originalScenes);
      return ok && !Hub.locked;
    })()`),true);
    await wait("JSON.parse(localStorage.getItem('stageTrellis.sceneHistory.v1'))?.[0]?.outcome.includes('Pending steps cancelled')");
    assert.equal(state.video.mixEffects[0].programInput,3);
    assert.equal(await js("localStorage.getItem('stageTrellis.rundown.v1.cursor')"),'0');
    assert.deepEqual(moves.filter(m=>m[1]==='recall'),Array(2).fill(['wide','recall',2]));
    await js("Hub.openSettings('rundown')");
    for (const width of [390,820,1440]) {
      win.setContentSize(width,844);
      await fits();
      assert.equal(await js("document.querySelector('.pane').scrollWidth<=document.querySelector('.pane').clientWidth"),true,'Rundown overflow at '+width);
      assert.equal(await js("document.querySelector('.rundown-list button').offsetHeight>=44"),true);
      assert.equal(await js(`(()=>{
        const button=${nextButton};
        const rect=button.getBoundingClientRect();
        return rect.height>=56 && document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===button;
      })()`),true,'Next unreachable at '+width);
    }
    win.setContentSize(1440,960);
    await js(`Hub.panelDelay=(signal,ms)=>ms===0 ? new Promise(resolve=>{window.resumeCue=resolve}) : realDelay(signal,ms); true`);
    await click('Next — take to Program');
    await wait("typeof window.resumeCue==='function'");
    await js("Hub.openSettings('rundown');Hub.refreshSettingsUI()");
    assert.equal(await js(nextButton+".disabled"),true);
    await js("Hub.panelDelay=realDelay;resumeCue()");
    await wait("document.querySelector('.cue-footer p').textContent==='Completed Message'");
    assert.equal(await js(nextButton+".disabled"),false);
    assert.equal(await js("document.querySelector('.rundown-list li.current strong').textContent"),'Next · Closing');
    assert.equal(await js("document.querySelector('#next-cue-name').textContent"),'Closing');
    assert.deepEqual(moves.filter(m=>m[1]==='recall'),Array(3).fill(['wide','recall',2]));
    assert.equal(state.video.mixEffects[0].programInput,1);
    assert.equal(state.video.mixEffects[0].previewInput,2);
    assert.equal(state.audio.channels[1].gain,-10);
    assert.equal(state.video.downstreamKeyers[0].onAir,false);
    assert.equal(await js("localStorage.getItem('stageTrellis.rundown.v1.cursor')"),'1');
    await click('Undo last cue');
    await wait("document.querySelector('.cue-footer p').textContent==='Completed Undo Message'");
    assert.equal(state.video.mixEffects[0].programInput,3);
    assert.equal(state.audio.channels[1].gain,-6);
    assert.equal(state.audio.channels[1].mixOption,2);
    assert.equal(state.video.downstreamKeyers[0].onAir,true);
    await js("Hub.closeSettings()");
    // Pressing a fader without moving it must not stop it following the switcher.
    await js(`for (const type of ['pointerdown','pointerup'])
      document.querySelector('.ch .fader').dispatchEvent(new PointerEvent(type,{bubbles:true}))`);
    state.audio.channels[1].gain=-22;
    service.atem.atem.handlers.stateChanged();
    await wait("document.querySelector('.ch .fader').value==='-22'");
    state.audio.channels[1].gain=-6;
    service.atem.atem.handlers.stateChanged();
    await wait("document.querySelector('.ch .fader').value==='-6'");
    await testFaders(wc,js,wait,service.atem.atem);
    // A completed request can resolve after lock and unlock. It must not trigger
    // the next command in a profile or delayed switch undo.
    assert.deepEqual(await js(`(async()=>{
      const commands=[];
      const atem=window.hub.atem;
      window.hub.atem=async name=>{commands.push(name);return {ok:true};};
      try {
        const tools=document.querySelector('.audio-mix-tools');
        const select=tools.querySelector('select');
        if(![...select.options].some(o=>o.value==='Speech'))select.add(new Option('Speech','Speech'));
        select.value='Speech';
        tools.querySelector('button.accent').click();
        Hub.setLocked(true); Hub.setLocked(false);
        await new Promise(resolve=>setTimeout(resolve,30));
        if(!tools.querySelector('[role=status]').textContent.includes('Pending steps cancelled'))return tools.innerText;
        await Hub.send('take',{id:2});
        const restore=Hub.undoLastSwitch();
        await new Promise(resolve=>setTimeout(resolve,20));
        Hub.setLocked(true); Hub.setLocked(false);
        const reply=await restore;
        return [commands,reply.ok,reply.error.includes('Pending steps cancelled')];
      } finally { window.hub.atem=atem; }
    })()`),[['audioMasterGain','take','take'],false,true]);
    assert.match(await js("document.querySelector('.output-strip').innerText"), /4.50 Mb/);
    await js(`window.deviceChecks=0;
      navigator.mediaDevices.enumerateDevices=async()=>{window.deviceChecks++;return []};
      const helpButton=document.querySelector('.desk-nav [title="Help & feedback"]');
      helpButton.focus();helpButton.click()`);
    wc.setWindowOpenHandler(() => ({action:'allow',overrideBrowserWindowOptions:{show:false}}));
    let guide;
    wc.once('did-create-window', child => { guide = child; });
    await js("document.querySelector('.operator-help a').click()");
    try {
      for (let i=0;i<100;i++) {
        if (guide && !guide.webContents.isLoading() && guide.webContents.getURL().endsWith('/guide/')) break;
        await new Promise(resolve=>setTimeout(resolve,75));
      }
      assert.equal(guide?.webContents.getURL(),'http://127.0.0.1:'+port+'/guide/');
      assert.equal(await guide.webContents.executeJavaScript(`
        new Promise(resolve=>{
          const videos=[...document.querySelectorAll('video')];
          const timer=setInterval(()=>{
            if(videos.length===2 && videos.every(v=>v.duration>30 && !v.error)){
              clearInterval(timer);resolve(true);
            }
          },100);
          setTimeout(()=>{clearInterval(timer);resolve(false)},6000);
        })`),true);
    } finally { guide?.destroy(); }
    assert.ok(await js("!!document.querySelector('.operator-help')"));
    assert.equal(await js(`const search=document.querySelector('.operator-help input');
      search.value='gray card';search.dispatchEvent(new Event('input'));
      document.querySelectorAll('.manual-results details[open]').length`),1);
    assert.equal(await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));
      document.activeElement.closest('.modal-foot')!==null`),true);
    const destination = path.join(dir,'feedback.json');
    const download = new Promise(resolve => {
      const timeout = setTimeout(()=>resolve('timeout'),5000);
      wc.session.once('will-download', (_,item)=>{
        item.setSavePath(destination);
        item.once('done',(_,state)=>{clearTimeout(timeout);resolve(state);});
      });
    });
    await js(`(()=>{
      const feedback=document.querySelector('.operator-help textarea');
      feedback.closest('details').open=true;
      feedback.value='Check camera ?key=hidden123';
      feedback.dispatchEvent(new Event('input'));
      Hub.refreshSettingsUI();
      document.querySelector('.operator-help button.accent').click();
    })()`);
    assert.equal(await download,'completed');
    const report = JSON.parse(fs.readFileSync(destination,'utf8'));
    assert.equal(report.feedback,'Check camera ?key=[removed]');
    assert.ok(report.settings && report.atem && report.log);
    assert.equal(report.atem.protocolVersion,'2.31');
    assert.equal(report.atem.operatorReportedFirmware,null);
    assert.equal(report.capture,null);
    assert.ok(Number.isFinite(report.server.cpu) && report.server.memoryMb>0 && report.server.roundTripMs>=0);
    assert.ok(report.cameras.some(c=>c.name==='Wide' && c.status));
    await js("Hub.closeSettings()");
    assert.equal(await js("document.activeElement.title"),'Help & feedback');
    await js("Hub.openSettings('system')");
    await wait("document.querySelector('.pane').innerText.includes('Automatic updates are unavailable')");
    assert.equal(await js("window.stageUpdates.install().then(s=>s.phase)"),'disabled');
    wc.send('stage:update-status',{phase:'available',message:'Test update available'});
    await wait("!!document.querySelector('.topbar .has-update') && document.querySelector('.pane').innerText.includes('Download update')");
    wc.send('stage:update-status',{phase:'disabled',message:'Updates disabled'});
    await wait("!document.querySelector('.topbar .has-update')");
    await js("Hub.openSettings('health')");
    await wait("document.querySelector('.health-table')?.innerText.includes('round trip')");
    assert.ok(await js("document.querySelector('.health-table').innerText.includes('2.31')"));
    assert.ok(await js("document.querySelector('.health-table').innerText.includes('Local desk')"));
    await wait("!!document.querySelector('.audit-list time')");
    await js(`
      window.originalAudit=window.hub.auditLog;
      window.hub.auditLog=async()=>({ok:false,error:'Offline'});
      window.refreshAuditButton=[...document.querySelectorAll('.pane button')].find(b=>b.innerText==='Refresh');
      refreshAuditButton.click();
    `);
    await wait("document.querySelector('.audit-list').innerText.includes('Audit unavailable')");
    await js("window.hub.auditLog=originalAudit;refreshAuditButton.click()");
    await wait("!!document.querySelector('.audit-list time')");
    await js(`
      window.firmwareField=document.querySelector('[aria-label="Verified ATEM firmware"]');
      firmwareField.value='9.4.1';
      firmwareField.dispatchEvent(new Event('input'));
      window.capturePopout=new BroadcastChannel('stagetrellis-stats');
      capturePopout.postMessage({src:'popout',active:true,info:'HDMI test',dropped:7,total:430});
    `);
    await wait("document.querySelector('.health-table').innerText.includes('7 of 430')");
    assert.equal(await js("firmwareField.value"),'9.4.1');
    const healthFile=path.join(dir,'support.json');
    const healthDownload=new Promise(resolve=>{
      const timeout=setTimeout(()=>resolve('timeout'),7500);
      wc.session.once('will-download',(_,item)=>{
        item.setSavePath(healthFile);
        item.once('done',(_,status)=>{clearTimeout(timeout);resolve(status);});
      });
    });
    await js("document.querySelector('.health-table').parentElement.querySelector('button.btn:not(.small)').click()");
    assert.equal(await healthDownload,'completed');
    const diagnostics=JSON.parse(fs.readFileSync(healthFile,'utf8'));
    assert.equal(diagnostics.atem.operatorReportedFirmware,'9.4.1');
    assert.equal(diagnostics.capture.dropped,7);
    assert.equal(diagnostics.capture.total,430);
    await js(`capturePopout.postMessage({src:'popout',active:false});
      capturePopout.close();
      window.originalMetrics=window.hub.metrics;
      window.hub.metrics=async()=>{throw new Error('Offline')};true`);
    await wait("document.querySelector('.health-table').innerText.includes('Server unreachable')");
    assert.ok(await js("document.querySelector('.health-table').innerText.includes('No active capture')"));
    await js("window.hub.metrics=originalMetrics; true");
    service.atem.atem.handlers.disconnected();
    service.atem.atem.handlers.connected();
    await wait("firmwareField.isConnected && firmwareField.value==='' && document.querySelector('.health-table').innerText.includes('round trip')");
    assert.equal(await js("window.deviceChecks"),0);
    await js("Hub.closeSettings()");
    assert.equal(await js("Hub.refreshHealth"),null);
    const driverStub = service.atem.atem;
    const audioSource = {properties:{faderGain:-8000,mixOption:2,supportedMixOptions:[1,2]}};
    state.fairlight = {inputs:{1001:{sources:{'-1':audioSource}}},master:{properties:{faderGain:-350}}};
    driverStub.setFairlightAudioMixerSourceProps = async (index,source,props) => {
      Object.assign(state.fairlight.inputs[index].sources[source].properties,props);
      driverStub.handlers.stateChanged();
    };
    driverStub.handlers.stateChanged();
    await wait("Hub.snapshot.audioMixer==='Fairlight' && document.querySelector('.ch-rail input')?.value==='-80'");
    assert.equal(await js("Hub.validAudioMix({masterGain:0,channels:[{id:1,gain:0,mixOption:1}]},Hub.snapshot)"),false);
    const levels={leftLevel:-602,rightLevel:-2000,leftPeak:0,rightPeak:-301};
    driverStub.handlers.levelChanged({system:'fairlight',type:'source',index:1001,source:-1n,levels});
    driverStub.handlers.levelChanged({system:'fairlight',type:'master',levels});
    await wait("document.querySelectorAll('.clip-indicator.clipping').length===2 && !document.querySelector('.audio-live').hidden");
    assert.equal(await js("document.querySelector('.master-meter .meter-fill').style.height"),'50%');
    await js("document.querySelector('.ch-actions button:last-child').click()");
    await wait("Hub.snapshot.audio[0].mixOption===0 && document.querySelector('.audio-live').hidden");
    assert.equal(audioSource.properties.mixOption,1);
    await wait("document.querySelectorAll('.clip-indicator.clipping').length===0");
    delete state.fairlight;
    driverStub.handlers.stateChanged();
    await wait("Hub.snapshot.audio[0].id===1");
    const { ClassicAudioLevelsUpdateCommand } = require(path.join(root,'server/atem-audio-levels'));
    const classicSample = new ClassicAudioLevelsUpdateCommand({inputs:{1:[20000,19000,32767,32767]}});
    driverStub.handlers.receivedCommands([classicSample]);
    await wait("!document.querySelector('.audio-live').hidden");
    await wait("document.querySelector('.audio-live').hidden");
    driverStub.handlers.receivedCommands([classicSample]);
    await wait("!document.querySelector('.audio-live').hidden");
    assert.ok(feeds.size);
    // Hold the bootstrap response while a newer snapshot arrives on /events.
    await js(`window.realFetch=window.fetch;
      window.fetch=async (url,options)=>{
        const response=await realFetch(url,options);
        if(url==='/rpc' && JSON.parse(options.body).method==='bootstrap'){
          await new Promise(resolve=>{window.finishBootstrap=resolve;});
        }
        return response;
      };
      window.hub.onAtemState(s=>{window.latestRecoveryPreview=s.me?.preview;});
      true`);
    for (const res of feeds) res.end();
    await wait("Hub.serverOffline && document.querySelector('.onair').hidden && document.querySelector('.audio-list').hidden");
    assert.equal(await js("Hub.send('cut').then(reply=>reply.ok)"),false);
    await wait("typeof window.finishBootstrap==='function'");
    const recoveryPreview=state.video.mixEffects[0].previewInput===4 ? 2 : 4;
    await driverStub.changePreviewInput(recoveryPreview);
    await wait("window.latestRecoveryPreview==="+recoveryPreview);
    await js("window.fetch=realFetch;finishBootstrap()");
    await wait("!Hub.serverOffline && Hub.snapshot.connected && !document.querySelector('.audio-list').hidden && !document.querySelector('.onair').hidden");
    assert.equal(await js('Hub.snapshot.me.preview'),recoveryPreview);
    assert.equal(await js("document.querySelector('.audio-live').hidden"),true);
    const showPath=path.join(dir,'roundtrip.json');
    const exported=new Promise(resolve=>{
      const timer=setTimeout(()=>resolve('timeout'),5000);
      wc.session.once('will-download',(_,item)=>{
        item.setSavePath(showPath);
        item.once('done',(_,result)=>{clearTimeout(timer);resolve(result);});
      });
    });
    const savedMix={masterGain:-75,channels:[{id:'fl:1001:-9007199254740993',mixOption:1,gain:-85}]};
    await js("window.hub.uploadStill('Bulletin',document.createElement('canvas').toDataURL().split(',')[1])");
    await js(`localStorage.setItem('stageTrellis.audioMixes.v1',JSON.stringify({Quiet:${JSON.stringify(savedMix)}}));
      localStorage.setItem('stageTrellis.audioChannels.v1',JSON.stringify({'fl:1001:-9007199254740993':{name:'Lectern',color:'#112233'}}));
      Hub.openSettings('showfiles')`);
    await click('Export show file');
    assert.equal(await exported,'completed');
    const showFile=fs.readFileSync(showPath,'utf8');
    assert.deepEqual(JSON.parse(showFile).audioMixes.Quiet,savedMix);
    const fileData=JSON.parse(showFile);
    assert.equal(fileData.stills.list[0].name,'Bulletin');
    assert.equal(fileData.macros[0].name,'Start');
    await js("window.hub.removeStill(Hub.stills().activeId)");
    await wait("!Hub.stills().list.length");
    const selectShow = show=>js(`(()=>{
      const file=document.querySelector('.pane input[type=file]');
      const data=new DataTransfer();
      data.items.add(new File([${JSON.stringify(JSON.stringify(show))}],'show.json',{type:'application/json'}));
      file.files=data.files;file.dispatchEvent(new Event('change'));
    })()`);
    const prior=await js('JSON.stringify({...localStorage})');
    const badKeys=structuredClone(fileData);
    badKeys.shortcuts.auto=badKeys.shortcuts.cut;
    await selectShow(badKeys);
    await click('Import show file');
    await wait("document.querySelector('.pane [role=status]').textContent.includes('Shortcut bindings are invalid')");
    assert.equal(service.store.getStills().list.length,0);
    const invalid=structuredClone(fileData);
    invalid.settings.ptz.speed=1000;
    invalid.scenes=[];
    await selectShow(invalid);
    await click('Import show file');
    await wait("document.querySelector('.pane [role=status]').textContent.includes('Invalid value')");
    assert.equal(service.store.getStills().list.length,0);
    assert.deepEqual(JSON.parse(await js('JSON.stringify({...localStorage})')),JSON.parse(prior));
    await selectShow({...fileData,rundown:[{name:'Storage check',input:1}]});
    await js(`window.realSet=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,v){
        if (key==='stageTrellis.showSpaceCheck') throw new DOMException('Full','QuotaExceededError');
        return realSet.call(this,key,v);
      };true`);
    await click('Import show file');
    await wait("document.querySelector('.pane [role=status]').textContent.includes('Browser storage')");
    await js("Storage.prototype.setItem=realSet;true");
    assert.equal(service.store.getStills().list.length,0);
    assert.deepEqual(JSON.parse(await js('JSON.stringify({...localStorage})')),JSON.parse(prior));
    await js(`(()=>{
      localStorage.removeItem('stageTrellis.audioMixes.v1');
      localStorage.removeItem('stageTrellis.audioChannels.v1');
      const file=document.querySelector('.pane input[type=file]');
      const data=new DataTransfer();
      data.items.add(new File([${JSON.stringify(showFile)}],'show.json',{type:'application/json'}));
      file.files=data.files;file.dispatchEvent(new Event('change'));
    })()`);
    await click('Import show file');
    await wait("document.querySelector('.pane [role=status]').textContent.includes('rundown imported')");
    await wait("Hub.snapshot.connected && Hub.stills().list[0]?.name==='Bulletin'");
    const restoreDriver=service.atem.atem;
    assert.notEqual(restoreDriver,driverStub);
    assert.equal(restoreDriver.calls.some(c=>c[0]==='uploadMacro'),false);
    assert.equal(driverStub.calls.some(c=>c[0]==='uploadMacro'),false);
    await js('window.confirm=()=>false; void 0');
    await click('Restore ATEM macros');
    await wait("Array.from(document.querySelectorAll('.pane button')).some(b=>b.textContent==='Restore ATEM macros' && !b.disabled)");
    assert.equal(restoreDriver.calls.some(c=>c[0]==='uploadMacro'),false);
    assert.equal(driverStub.calls.some(c=>c[0]==='uploadMacro'),false);
    await js('window.confirm=()=>true; void 0');
    await click('Restore ATEM macros');
    await wait("document.querySelector('.pane [role=status]').textContent.includes('Verified 1 ATEM')");
    assert.equal(driverStub.calls.filter(c=>c[0]==='uploadMacro').length,0);
    assert.equal(restoreDriver.calls.filter(c=>c[0]==='uploadMacro').length,1);
    assert.deepEqual(await js("JSON.parse(localStorage.getItem('stageTrellis.audioMixes.v1')).Quiet"),savedMix);
    assert.equal(await js("JSON.parse(localStorage.getItem('stageTrellis.audioChannels.v1'))['fl:1001:-9007199254740993'].name"),'Lectern');
    await js("delete navigator.mediaDevices.enumerateDevices");
    // Drop the reply after a real commit. Reopen the same profile and ensure
    // the preset belongs to the camera in the file, even after a reload.
    const interrupted=structuredClone(fileData);
    interrupted.cameras.push({id:'new-wide',name:'Incoming camera',ptz:{type:'none'}});
    interrupted.presets['new-wide']=[{name:'Balcony',data:{pan:4},speed:7}];
    await selectShow(interrupted);
    await js(`const importNormally=window.hub.importShow;
      window.hub.importShow=async show=>{
        const result=await importNormally(show);
        if(!result.ok)return result;
        throw Error('Dropped reply');
      };true`);
    await click('Import show file');
    await wait("Hub.locked && document.querySelector('.lock-note')?.textContent.includes('confirmation lost')");
    assert.equal(await js("localStorage.getItem('stageTrellis.presets.new-wide')"),null);
    assert.ok(service.store.getCameras().some(c=>c.id==='new-wide'));
    assert.match(service.store.showImportId,/^[a-f0-9]{32}$/);
    await win.loadURL('http://127.0.0.1:'+port);
    await wait("!!document.querySelector('.desk-nav')");
    assert.equal(await js("Hub.cams.presets('new-wide')[0].name"),'Balcony');
    assert.equal(await js("Hub.cams.presets('new-wide')[0].speed"),7);
    assert.equal(await js("Hub.locked"),true);
    assert.equal(await js("Hub.resumeShow("+JSON.stringify(service.store.showImportId)+")"),false);
    await js("document.querySelector('.lock-btn').click();window.confirm=()=>true;true");
    await wait("!Hub.locked && Hub.snapshot.connected");
    await js("Hub.closeSettings(); window.hub.setSetting('multiview','mode','cameras')");
    await wait("!!document.querySelector('.title-overlay')");
    // Unrelated settings must not rebuild the tiles, which restarts the cameras.
    await js("window.keptTile=document.querySelector('.cmv-box');window.savedTally=Hub.settings.multiview.showTally;window.hub.setSetting('multiview','showTally',!savedTally)");
    await wait("Hub.settings.multiview.showTally!==savedTally");
    assert.equal(await js("keptTile.isConnected"),true);
    await js("window.hub.setSetting('multiview','showTally',savedTally)");
    await wait("Hub.settings.multiview.showTally===savedTally");
    await js(`navigator.mediaDevices.enumerateDevices=async()=>[{kind:'videoinput',deviceId:'test-card',label:'Demo HDMI'}];
      navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Denied','NotAllowedError')};
      Hub.openSettings('setup')`);
    await wait("document.querySelector('.setup-guide option[value=test-card]')");
    await click('Test camera');
    await wait("document.querySelector('.setup-guide').textContent.includes('Assign a video source')");
    await js("document.querySelector('.setup-guide input').value='bad address'");
    await click('Test ATEM connection');
    await wait("document.querySelector('.setup-guide').textContent.includes('IPv4')");
    await click('Find ATEM');
    await wait("document.querySelector('.setup-guide').textContent.includes('Studio · 192.0.2.9')");
    await click('Studio · 192.0.2.9');
    await click('Test ATEM connection');
    await wait("document.querySelector('.setup-guide').textContent.includes('ATEM Mini Pro verified at 192.0.2.9')");
    assert.notEqual(await js("Hub.settings.connection.atemIp"),'192.0.2.9');
    await js("document.querySelector('[aria-label=\"Capture device for multiview\"]').value='test-card'");
    await click('Test capture');
    await wait("document.querySelector('.setup-guide').textContent.includes('Camera access denied')");
    assert.equal(await js("Hub.settings.multiview.captureDeviceId"),'');
    await js(`navigator.mediaDevices.getUserMedia=async()=>{
        const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
        const ctx=canvas.getContext('2d');
        const stream=canvas.captureStream(15);
        window.testVideoTrack=stream.getVideoTracks()[0];
        window.drawTest=setInterval(()=>ctx.fillRect(0,0,320,180),60);
        return stream;
      };void 0`);
    await click('Test capture');
    await wait("document.querySelector('.setup-guide').textContent.includes('320 × 180')");
    await click('Save capture device');
    await wait("Hub.settings.multiview.captureDeviceId==='test-card' && window.testVideoTrack.readyState==='ended'");
    await js("clearInterval(window.drawTest)");
    await click('Test capture');
    await wait("window.testVideoTrack.readyState==='live'");
    await js("Hub.closeSettings();clearInterval(window.drawTest)");
    assert.equal(await js("window.testVideoTrack.readyState"),'ended');
    await js(`window.originalList=Hub.cams.list;
      Hub.cams.list=()=>[{id:'demo',name:'Demo camera',deviceId:'usb-demo',ptz:{type:'none'}}];
      Hub.openSettings('setup')`);
    await click('Test camera');
    await wait("document.querySelector('.setup-guide').textContent.includes('320 × 180')");
    await click('Stop test');
    assert.equal(await js("window.testVideoTrack.readyState"),'ended');
    await js('Hub.cams.list=window.originalList;Hub.closeSettings();clearInterval(window.drawTest);delete navigator.mediaDevices.getUserMedia;delete navigator.mediaDevices.enumerateDevices');
    await js("Array.from(document.querySelectorAll('.welcome button')).find(b=>b.textContent==='Hide this')?.click()");
    if (process.argv.includes('--preview')) {
      await fits();
      fs.writeFileSync(path.join(dir,'desk.png'),(await wc.capturePage()).resize({width:1000}).toPNG());
      console.log('Workspace preview',path.join(dir,'desk.png'));
    }
    // The meter moves on animation frames, which a window that was never shown may not get.
    win.setOpacity(0);
    win.showInactive();
    await js("window.savedRate=Hub.virtual.prefs().ms; Hub.virtual.command('rate',{ms:1000});Hub.virtual.command('program',{id:1});Hub.virtual.command('preview',{id:2});Hub.virtual.command('auto')");
    await wait("document.querySelector('.take-readout.taking progress')?.value>0");
    await wait("Hub.currentSnap().me.program===2 && document.querySelector('.take-readout span').textContent==='Ready'");
    await js("Hub.virtual.command('rate',{ms:savedRate}); Hub.openSettings('stills')");
    await js("document.querySelector('.title-editor').open=true; const field=document.querySelector('.title-editor input'); field.value='Welcome'; field.dispatchEvent(new Event('input'));");
    assert.equal(await js("document.querySelector('.title-preview').getContext('2d').getImageData(110,810,1,1).data[3]"),255);
    assert.equal(await js("document.querySelector('.title-preview').getContext('2d').getImageData(8,8,1,1).data[3]"),0);
    await js("window.confirm=()=>true; document.querySelector('.title-editor .accent').click()");
    assert.equal(await js("document.querySelector('.title-overlay').getContext('2d').getImageData(110,810,1,1).data[3]"),255);
    await js("Hub.virtual.command('program',{id:0}); Hub.virtual.command('preview',{id:1}); Hub.openSettings('scenes')");
    await js(`document.querySelector('[aria-label="Scene name"]').value='Virtual welcome';
      document.querySelector('[aria-label="Lower third"]').value='show'`);
    await click('Save current scene');
    await js("Hub.virtual.command('program',{id:2}); Hub.virtual.command('preview',{id:0}); Hub.publishTitle(null); document.querySelectorAll('.rundown-list li:last-child button')[0].click()");
    await wait("Hub.currentTitle()?.name==='Welcome' && Hub.currentSnap().me.program===0 && Hub.currentSnap().me.preview===1");
    await click('Undo last cue');
    await wait("!Hub.currentTitle() && Hub.currentSnap().me.program===2 && Hub.currentSnap().me.preview===0");
    await js("localStorage.setItem('stageTrellis.selectedCamera','test-camera')");
    await win.loadURL('about:blank');
    await service.close();
    fs.writeFileSync(options.dataFile,'{"settings":');
    service = await startDesktop(dir, options);
    assert.equal(service.server.address().port, port);
    await win.loadURL('http://127.0.0.1:' + port);
    assert.equal(await js("localStorage.getItem('stageTrellis.selectedCamera')"), 'test-camera');
    await wait("document.querySelector('.recovery-notice')?.innerText.includes('Recovered settings')");
    assert.equal(await js('Hub.settings.connection.autoConnect'),false);
    assert.equal(service.atem.atem,null);
    assert.equal(await js("Hub.isVirtual()"),true);
    await js("document.querySelector('.recovery-notice button').click()");
    await wait("!!document.querySelector('.nav [data-tab=connection][aria-current=true]')");
    await js("Hub.closeSettings();document.querySelector('.recovery-notice button:last-child').click()");
    assert.equal(await js("!!document.querySelector('.recovery-notice')"),false);
    await wait("!!document.querySelector('.desk-nav')");
    await js("localStorage.removeItem('stageTrellis.setupShown');localStorage.removeItem('stageTrellis.welcomeHidden')");
    await win.loadURL('about:blank');
    await service.close();
    service=await startDesktop(dir,{...options,autoConnect:false,dataFile:path.join(dir,'fresh.json')});
    await win.loadURL('http://127.0.0.1:'+port);
    await wait("!!document.querySelector('.desk-nav')");
    assert.equal(await js("!!document.querySelector('.setup-guide')"),true,await js("JSON.stringify([Hub.cams.list().length,Hub.locked,Hub.snapshot.connected,Hub.settings.multiview.captureDeviceId,localStorage.getItem('stageTrellis.setupShown')])"));
    for (const width of [390,820,1440]) {
      win.setContentSize(width,844);
      await fits();
      assert.equal(await js("document.querySelector('.pane').scrollWidth<=document.querySelector('.pane').clientWidth"),true,'Setup overflows at '+width);
      assert.equal(await js(`(()=>{
        const nav=document.querySelector('.modal .nav');
        return getComputedStyle(nav).flexDirection==='column' || nav.clientHeight<100;
      })()`),true,'Navigation layout at '+width);
      for (const theme of ['light','night','contrast','dark']) {
        assert.equal(await js(`(()=>{
          document.documentElement.dataset.theme='${theme}';
          const lum=color=>{
            const [r,g,b]=color.match(/\\d+/g).slice(0,3).map(x=>Number(x)/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4);
            return .2126*r+.7152*g+.0722*b;
          };
          return [...document.querySelectorAll('.setup-guide input,.setup-guide select')].every(el=>{
            const css=getComputedStyle(el);
            const a=lum(css.color),b=lum(css.backgroundColor);
            return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5;
          });
        })()`),true,theme+' field contrast');
      }
      if (process.argv.includes('--preview')) {
        const file=path.join(dir,'setup-'+width+'.png');
        fs.writeFileSync(file,(await wc.capturePage()).toPNG());
        console.log('Setup preview',file);
      }
    }
    await click('Return to switcher');
    await win.loadURL('http://127.0.0.1:'+port);
    await wait("!!document.querySelector('.desk-nav')");
    assert.equal(await js("!!document.querySelector('.setup-guide')"),false);
    assert.deepEqual(errors,[]);
    console.log('Desktop smoke passed',root);
  } finally {
    win.destroy();
    await service.close();
  }
}
app.whenReady().then(run).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
