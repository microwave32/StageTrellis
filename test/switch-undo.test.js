'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the actual panel lock and dispatch logic with a simulated switcher
// window. Advance only the Undo timer so interleavings are deterministic.
async function desk() {
  const calls = [];
  const timers = new Set();
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    body:{append(){},classList:{toggle(){},contains(){return false;}}},
    documentElement:{dataset:{}}, getElementById:()=>({append(){}}),
    querySelectorAll:()=>[]
  });
  const Hub = window.Hub = {
    h:()=>({append(){},remove(){}}), refreshTallies(){},
    panelFactories:{switcher:()=>({update(){}})}, panelTitles:{switcher:'Switcher'},
    createVirtualSwitcher:()=>({setInputs(){}}), cams:{set(){},list:()=>[]}
  };
  let state;
  const hub = window.hub = {
    bootstrap:async()=>({
      settings:{multiview:{mode:'capture'},switcher:{transitionOnProgram:false},performance:{}},
      snapshot:{connected:true,sessionId:'a',me:{program:1,preview:2,rate:30}}
    }),
    onServerStatus(){}, onAudioLevels(){}, onAtemState(fn){state=fn;},
    onSettings(){}, onStills(){}, onCameras(){}, onLog(){}, onStats(){},
    async atem(name,args) {
      calls.push([name,args?.id]);
      const me=Hub.snapshot.me;
      if (name==='preview') me.preview=args.id;
      if (name==='program') me.program=args.id;
      if (name==='take' && me.program!==args.id) {
        me.preview=me.program;
        me.program=args.id;
      }
      return {ok:true};
    }
  };
  const context=vm.createContext({
    window,document,Event,AbortController,AbortSignal,URLSearchParams,
    location:{search:'?panel=switcher'}, setInterval(){},clearInterval(){},
    setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}
  });
  for(const file of ['pro.js','app.js'])
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public',file),'utf8'),context,{filename:file});
  await new Promise(setImmediate);
  assert.equal(typeof state,'function',document.body.textContent);
  async function restoring() {
    await Hub.send('program',{id:3});
    const result=Hub.undoLastSwitch();
    await new Promise(setImmediate);
    assert.equal(timers.size,1);
    return {result};
  }
  function finish() {
    for (const fn of timers) fn();
    timers.clear();
  }
  return {Hub,hub,calls,state,restoring,finish,timers};
}

test('Undo restores both buses and ignores unrelated audio changes',async()=>{
  const {Hub,calls,restoring,finish}=await desk();
  const {result}=await restoring();
  await Hub.send('audioGain',{id:1,gain:-8});
  finish();
  assert.ok((await result).ok);
  assert.deepEqual(calls,[['program',3],['take',1],['audioGain',1],['preview',2]]);
  assert.equal(Hub.canUndoSwitch(),false);
});

test('a manual Preview during delayed Undo wins and can itself be undone',async()=>{
  const {Hub,calls,restoring,timers}=await desk();
  const {result}=await restoring();
  await Hub.send('preview',{id:4});
  assert.match((await result).error,/newer switcher command/);
  assert.equal(timers.size,0);
  assert.equal(Hub.snapshot.me.preview,4);
  assert.equal(Hub.canUndoSwitch(),true);
  await Hub.undoLastSwitch();
  assert.deepEqual(calls,[['program',3],['take',1],['preview',4],['preview',3]]);
  assert.equal(Hub.canUndoSwitch(),false);
});

test('Cut, Auto, macro, Fade to Black and cue routes supersede an ongoing restore',async()=>{
  for (const name of ['cut','auto','macro','ftb','preview','take']) {
    const {Hub,calls,restoring,finish}=await desk();
    const {result}=await restoring();
    await Hub.send(name,{id:4},{cue:true});
    finish();
    assert.equal((await result).ok,false,name);
    assert.equal(Hub.canUndoSwitch(),false,name);
    assert.equal(calls.length,3,name);
  }
});

test('a stale reply cannot replace the newer source Undo',async()=>{
  const {Hub,hub,calls}=await desk();
  const send=hub.atem;
  let resolve;
  hub.atem=async(...args)=>{
    const result=await send(...args);
    if (calls.length===1) await new Promise(done=>{resolve=done;});
    return result;
  };
  const old=Hub.send('preview',{id:3});
  await new Promise(setImmediate);
  await Hub.send('preview',{id:4});
  resolve();
  await old;
  await Hub.undoLastSwitch();
  assert.deepEqual(calls,[['preview',3],['preview',4],['preview',3]]);
});

test('lock and switcher session changes interrupt Undo even after immediate recovery',async()=>{
  for (const reason of ['lock','reconnect']) {
    const {Hub,calls,state,restoring,timers}=await desk();
    const {result}=await restoring();
    if (reason==='lock') {
      Hub.setLocked(true,false);
      Hub.setLocked(false,false);
    } else state({...Hub.snapshot,sessionId:'b'});
    assert.match((await result).error,/Pending steps cancelled/);
    assert.equal(timers.size,0);
    assert.deepEqual(calls,[['program',3],['take',1]]);
    assert.equal(Hub.canUndoSwitch(),false);
  }
});

test('Undo waits for a transition that runs longer than expected',async()=>{
  const {Hub,calls,state,restoring,finish}=await desk();
  const {result}=await restoring();
  const me=Hub.snapshot.me;
  state({...Hub.snapshot,me:{...me,inTransition:true}});
  finish();
  await new Promise(setImmediate);
  assert.deepEqual(calls,[['program',3],['take',1]]);
  state({...Hub.snapshot,me:{...me,inTransition:false}});
  finish();
  assert.ok((await result).ok);
  assert.deepEqual(calls.at(-1),['preview',2]);
});

test('Undo does not overwrite external bus changes',async()=>{
  for (const change of [{program:4},{preview:4}]) {
    const {Hub,calls,state,restoring,finish}=await desk();
    const {result}=await restoring();
    state({...Hub.snapshot,me:{...Hub.snapshot.me,...change}});
    finish();
    assert.match((await result).error,/Program or Preview changed/);
    assert.deepEqual(calls,[['program',3],['take',1]]);
  }
});
