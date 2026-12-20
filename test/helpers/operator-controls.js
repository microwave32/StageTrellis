'use strict';
const assert = require('node:assert/strict');
const { FakeAtem } = require('./fake-atem');

// Run through the rendered controls, the normal local server and the simulated driver.
module.exports = async function operatorControls(driver, js, wait) {
  assert.ok(driver instanceof FakeAtem);
  const state = driver.state;
  const key = state.video.mixEffects[0].upstreamKeyers[0];
  const methods = {
    startStreaming:()=>state.streaming.status.state=4,
    stopStreaming:()=>state.streaming.status.state=1,
    startRecording:()=>state.recording.status.state=1,
    stopRecording:()=>state.recording.status.state=0,
    setUpstreamKeyerType:props=>Object.assign(key,props),
    setUpstreamKeyerOnAir:on=>key.onAir=on,
    setUpstreamKeyerAdvancedChromaProperties:props=>Object.assign(key.advancedChromaSettings.properties,props),
    setUpstreamKeyerDVESettings:props=>Object.assign(key.dveSettings,props),
    macroRun:()=>state.macro.macroPlayer.isRunning=true,
    macroStop:()=>state.macro.macroPlayer.isRunning=false,
    macroStartRecord:()=>state.macro.macroRecorder.isRecording=true,
    macroStopRecord:()=>state.macro.macroRecorder.isRecording=false
  };
  const previous = new Map();
  for (const [name,apply] of Object.entries(methods)) {
    previous.set(name,driver[name]);
    driver[name]=async (...args)=>{
      driver.calls.push([name,...args]);
      apply(...args);
      driver.handlers.stateChanged();
    };
  }
  async function operate(label, name, confirmation=true, value=null) {
    const before=driver.calls.length;
    const select=label.startsWith('.') ? 'document.querySelector('+JSON.stringify(label)+')' :
      '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+')';
    await wait('!!('+select+')?.matches(":enabled") && !('+select+').closest("[inert]")');
    const result=await js(`(async()=>{
      const el=${select}, send=Hub.send, confirm=window.confirm;
      let prompts=0, sent;
      Hub.send=(...args)=>sent=send(...args);
      try {
        if (${confirmation}) {
          window.confirm=()=>{ prompts++; return false; };
          el.click();
          if (prompts!==1 || sent) throw Error("Cancellation failed for "+el.textContent);
        }
        window.confirm=()=>{ prompts++; return true; };
        const value=${JSON.stringify(value)};
        if(value===null) el.click();
        else { el.value=value; el.dispatchEvent(new Event("change",{bubbles:true})); }
        return [prompts,await sent];
      } finally { Hub.send=send; window.confirm=confirm; }
    })()`);
    assert.equal(result[0],confirmation?2:0,label);
    assert.equal(result[1]?.ok,true,label+' '+JSON.stringify(result));
    assert.deepEqual(driver.calls.slice(before).map(call=>call[0]),[name],label);
    return driver.calls.at(-1).slice(1);
  }
  try {
    await operate('Stop streaming','stopStreaming');
    await operate('Start streaming','startStreaming');
    state.recording.status.error=0;
    driver.handlers.stateChanged();
    await wait('[...document.querySelectorAll(".output-status button")].some(b=>b.textContent==="Start recording" && b.disabled)');
    state.recording.status.error=2;
    driver.handlers.stateChanged();
    await operate('Start recording','startRecording');
    await operate('Stop recording','stopRecording');
    await operate('Fade to black','fadeToBlack');
    assert.deepEqual(await operate('DSK 1 - On air','setDownstreamKeyOnAir'),[false,0]);
    assert.deepEqual(await operate('DSK 1 - Off','setDownstreamKeyOnAir',false),[true,0]);
    await operate('.keys .key button[aria-label]','autoDownstreamKey');
    await operate('.usk-slider input','setUpstreamKeyerAdvancedChromaProperties',false,500);
    assert.equal(key.advancedChromaSettings.properties.spillSuppression,500);
    await operate('.usk-slider input','setUpstreamKeyerAdvancedChromaProperties',false,400);
    await operate('.usk-fields select','setUpstreamKeyerType',false,3);
    for (const [label,x,y] of [['Top left',-1,1],['Top right',1,1],['Bottom left',-1,-1],['Bottom right',1,-1]]) {
      const [props]=await operate(label,'setUpstreamKeyerDVESettings',false);
      assert.deepEqual([props.positionX,props.positionY],[10000*x,5500*y]);
    }
    await operate('.usk-fields select','setUpstreamKeyerType',false,1);
    await operate('USK 1 · Off','setUpstreamKeyerOnAir');
    await wait('document.querySelector(".usk-fields").disabled');
    await operate('USK 1 · On air','setUpstreamKeyerOnAir');
    assert.deepEqual(await operate('.macros button','macroRun'),[0]);
    await operate('Stop playback','macroStop',false);
    await js('document.querySelector(".macro-editor input").value="Rehearsal"');
    assert.deepEqual(await operate('Record new macro','macroStartRecord'),[1,'Rehearsal','']);
    await operate('.macro-editor button:nth-of-type(2)','macroStopRecord',false);
    await operate('.macros button[aria-label]','macroDelete');
    console.log('Output, fade, keyer, picture-in-picture and macro controls passed');
  } finally {
    for (const [name,original] of previous) {
      if (original) driver[name]=original;
      else delete driver[name];
    }
  }
};
