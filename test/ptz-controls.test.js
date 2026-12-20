'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const cam = { id:'wide', name:'Wide', ptz:{type:'visca-raw'} };
function controls(respond) {
  const calls = [], timers = new Set(), errors = [];
  const Hub = { log: (level, message) => errors.push([level, message]) };
  const window = Object.assign(new EventTarget(), { Hub, hub:{
    ptz: async (id, action, args) => {
      calls.push([id,action,{...args}]);
      return respond?.(action,args) ?? {ok:true, motionId:'token-' + calls.length};
    }
  }});
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/ptz.js'),'utf8'),{
    window,
    setTimeout(fn,ms) { assert.equal(ms,300); timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  async function tick() {
    for (const timer of [...timers]) {
      if (timers.delete(timer)) await timer();
    }
  }
  return { Hub, calls, timers, errors, tick };
}

test('network PTZ renews only current held movements and leaves stop retries to the host',async()=>{
  const {Hub,calls,timers,tick}=controls();
  await Hub.ptz.move(cam,1,0);
  await Hub.ptz.move(cam,0.4,0);
  await Hub.ptz.zoom(cam,0.5);
  await tick();
  assert.deepEqual(calls.slice(-2),[
    ['wide','hold',{axis:'move',motionId:'token-2'}],
    ['wide','hold',{axis:'zoom',motionId:'token-3'}]
  ]);
  await Hub.ptz.zoom(cam,0);
  await tick();
  assert.equal(timers.size,1);
  assert.equal(calls.at(-1)[2].axis,'move');
  await Hub.ptz.stop(cam);
  await Hub.ptz.recall(cam,2);
  assert.equal(timers.size,0);
  assert.deepEqual(calls.slice(-2).map(call=>call[1]),['stop','recall']);
  await Hub.ptz.zoom(cam,-0.6);
  await Hub.ptz.home(cam);
  assert.equal(timers.size,0);
});

test('a late move or renewal response cannot restart a released control',async()=>{
  let ack;
  const {Hub,timers,tick}=controls(action=>['move','hold'].includes(action) ? new Promise(resolve=>{ack=resolve;}) : undefined);
  const starting=Hub.ptz.move(cam,1,0);
  await Hub.ptz.stop(cam);
  ack({ok:true,motionId:'obsolete'});
  await starting;
  assert.equal(timers.size,0);
  await Hub.ptz.zoom(cam,1);
  const renewal=tick();
  await Hub.ptz.recall(cam,1);
  ack({ok:true});
  await renewal;
  assert.equal(timers.size,0);
});

test('renewals stop after an expired hold, panel lock or host loss',async()=>{
  const {Hub,calls,timers,tick,errors}=controls(action=>action==='hold' ? {ok:false} : undefined);
  await Hub.ptz.move(cam,1,0);
  await tick();
  assert.equal(timers.size,0);
  assert.match(errors[0][1],/movement interrupted/);
  for (const flag of ['locked','serverOffline']) {
    await Hub.ptz.zoom(cam,1);
    Hub[flag]=true;
    await tick();
    assert.equal(timers.size,0);
    const count=calls.length;
    assert.equal((await Hub.ptz.move(cam,1,0)).ok,false);
    assert.equal(calls.length,count);
    await Hub.ptz.zoom(cam,0);
    assert.equal(calls.at(-1)[2].v,0);
    Hub[flag]=false;
  }
});
