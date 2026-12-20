'use strict';
const {isBusy}=require('./updates');

// Handle both window close and OS Quit. Waiting for a native dialog must leave
// the switcher connection, camera watchdogs and recording telemetry running.
function desktopSafety({service,main,stopping,ask,report}) {
  let pending=false;
  function guard(event,proceed,allowIdleClose=false) {
    if (stopping()) return;
    if (pending) { event.preventDefault(); return; }
    const host=service();
    if (!host || !isBusy(host.atem)) {
      if (!allowIdleClose) return proceed();
      return;
    }
    event.preventDefault();
    pending=true;
    const window=main();
    const options={
      type:'warning',buttons:['Keep open','Close controls'],defaultId:0,cancelId:0,
      message:'The ATEM is busy. Close the control desk?',
      detail:'Streaming, recording or a switcher operation is active. Closing the desk can interrupt pending cues. Check the hardware output before leaving.'
    };
    return Promise.resolve().then(()=>ask(window,options)).then(({response})=>{
      pending=false;
      if (response===1 && !stopping() && service()===host && main()===window) proceed();
    }).catch(error=>{ pending=false; report(error); });
  }
  function watch(window,url) {
    let closing=false, recovering=false;
    window.on('close',event=>{
      if (closing || stopping()) return;
      guard(event,()=>{
        if (window.isDestroyed()) return;
        closing=true;
        try { window.close(); } finally { closing=false; }
      },true);
    });
    window.webContents.on('render-process-gone',async(_,details)=>{
      if (recovering || stopping() || closing || window.isDestroyed() || details.reason==='clean-exit') return;
      recovering=true;
      try {
        const {response}=await ask(window,{
          type:'warning',buttons:['Reopen desk','Leave closed'],defaultId:0,cancelId:1,
          message:'The control window stopped responding.',
          detail:'Check the live output before continuing. Reopening reconnects the desk without replaying interrupted cues.'
        });
        if (main()!==window || stopping() || window.isDestroyed()) return;
        if (response===0) await window.loadURL(url);
        else window.close();
      } catch (error) { report(error); }
      finally { recovering=false; }
    });
  }
  return {guard,watch};
}

module.exports={desktopSafety};
