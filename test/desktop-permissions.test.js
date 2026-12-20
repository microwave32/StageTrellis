'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { attachPermissions } = require('../server/desktop-permissions');
const { desktopSafety } = require('../server/desktop-safety');
const { EventEmitter } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');

function safetyFixture(snapshot) {
  const win=new EventEmitter(), host={atem:{snapshot:()=>snapshot}};
  const current={win,host,stopping:false}, prompts=[], errors=[],loaded=[];
  win.webContents=new EventEmitter();
  win.isDestroyed=()=>false;
  win.loadURL=url=>loaded.push(url);
  win.closes=0;
  win.close=()=>{
    const event={preventDefault(){this.cancelled=true;}};
    win.emit('close',event);
    if (!event.cancelled) win.closes++;
  };
  const safety=desktopSafety({
    service:()=>current.host,main:()=>current.win,stopping:()=>current.stopping,
    ask:(_,options)=>new Promise(resolve=>prompts.push({options,choose:response=>resolve({response})})),
    report:error=>errors.push(error)
  });
  safety.watch(win,'http://127.0.0.1:3010');
  return {win,current,safety,prompts,errors,loaded};
}

test('desktop close stays available when idle and confirms only once during production',async()=>{
  const idle=safetyFixture({});
  idle.win.close();
  assert.equal(idle.win.closes,1);
  for (const snapshot of [{streaming:{state:4}},{recording:{state:1}},{me:{inTransition:true}},{macroRecorder:{isRecording:true}}]) {
    const {win,prompts,errors}=safetyFixture(snapshot);
    win.close(); win.close();
    await nextTurn();
    assert.equal(win.closes,0);
    assert.equal(prompts.length,1);
    assert.equal(prompts[0].options.cancelId,0);
    prompts[0].choose(0);
    await nextTurn();
    assert.equal(win.closes,0);
    win.close();
    await nextTurn();
    prompts[1].choose(1);
    await nextTurn();
    assert.equal(win.closes,1);
    assert.deepEqual(errors,[]);
  }
});

test('OS quit ignores stale confirmations and a second request during a prompt',async()=>{
  const {safety,prompts,current}=safetyFixture({me:{ftbInTransition:true}});
  const event={preventDefault(){this.cancelled=true;}};
  let quits=0;
  const quit=()=>safety.guard(event,()=>quits++);
  const first=quit();
  quit();
  await nextTurn();
  assert.equal(event.cancelled,true);
  assert.equal(prompts.length,1);
  current.win=null;
  prompts[0].choose(1);
  await first;
  assert.equal(quits,0);
  const last=quit();
  await nextTurn();
  prompts[1].choose(1);
  await last;
  assert.equal(quits,1);
});

test('recovery opens the original local desk once and never reopens during shutdown',async()=>{
  const {win,current,prompts,loaded}=safetyFixture({});
  const gone=reason=>win.webContents.emit('render-process-gone',{}, {reason});
  gone('clean-exit');
  assert.equal(prompts.length,0);
  gone('crashed'); gone('oom');
  assert.equal(prompts.length,1);
  prompts[0].choose(0);
  await nextTurn();
  assert.deepEqual(loaded,['http://127.0.0.1:3010']);
  gone('crashed');
  current.stopping=true;
  prompts[1].choose(0);
  await nextTurn();
  assert.equal(loaded.length,1);
});

const origin = 'http://127.0.0.1:3010';
function windowAt(url) {
  return {webContents:{getURL:()=>url,isDestroyed:()=>false}};
}

function setup() {
  const session = {
    setPermissionCheckHandler(fn) { this.check=fn; },
    setPermissionRequestHandler(fn) { this.request=fn; }
  };
  const main = windowAt(origin+'/');
  let active = main;
  attachPermissions(session,origin,()=>active);
  function verify(contents, permission, expected, details={isMainFrame:true,requestingUrl:contents?.getURL()}) {
    assert.equal(session.check(contents,permission,origin,details),expected);
    const results=[];
    session.request(contents,permission,answer=>results.push(answer),details);
    assert.deepEqual(results,[expected]);
  }
  return {session,main,verify,setMain:next=>{active=next;}};
}

test('only the active main desk can enumerate monitors',()=>{
  const {main,verify,setMain}=setup();
  const permission='window-management';
  verify(main.webContents,permission,true);
  verify(windowAt(origin+'/').webContents,permission,false);
  verify(windowAt(origin+'/?panel=switcher').webContents,permission,false);
  const next=windowAt(origin+'/');
  setMain(null);
  verify(main.webContents,permission,false);
  setMain(next);
  verify(next.webContents,permission,true);
  next.webContents.getURL=()=>origin+'/guide/';
  verify(next.webContents,permission,false);
});

test('display permission rejects other origins, child frames, and stale requests',()=>{
  const {main,session,verify}=setup();
  const permission='window-management';
  const desk=main.webContents;
  const request={isMainFrame:true,requestingUrl:origin+'/'};
  verify(null,permission,false);
  verify(desk,permission,false,{...request,isMainFrame:false});
  verify(desk,permission,false,{isMainFrame:true});
  for (const other of [origin+'0/', 'https://example.org/', 'about:blank']) {
    assert.equal(session.check(desk,permission,other,request),false);
    verify(desk,permission,false,{...request,requestingUrl:other});
    desk.getURL=()=>other;
    verify(desk,permission,false,request);
    desk.getURL=()=>origin+'/';
  }
  desk.isDestroyed=()=>true;
  verify(desk,permission,false);
});

test('camera previews and fullscreen remain available in local panels',()=>{
  const {main,verify}=setup();
  const panel=windowAt(origin+'/?panel=multiview').webContents;
  for (const permission of ['media','fullscreen','display-capture']) {
    verify(main.webContents,permission,true);
    verify(panel,permission,true);
    verify(windowAt(origin+'0/').webContents,permission,false);
  }
  verify(main.webContents,'geolocation',false);
});
