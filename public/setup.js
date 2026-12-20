'use strict';
(function(){
  const Hub=window.Hub, h=Hub.h;
  const button=(label,onclick,primary=false)=>h('button',{type:'button',class:'btn small'+(primary?' accent':''),onclick},label);
  const note=text=>h('p',{class:'hint'},text);
  const row=(...nodes)=>h('div',{class:'row'},...nodes);
  const step=(title,...nodes)=>h('section',{class:'setup-step'},h('h4',null,title),...nodes);
  const status=()=>h('p',{role:'status',class:'setup-result'});

  async function openFeed(deviceId,cam) {
    if (cam) return Hub.streams.acquire(deviceId,{...Hub.cameraStreamOptions(),ptz:cam.ptz?.type==='uvc'});
    const existing=[...document.querySelectorAll('.hdmi-feed')].map(v=>v.srcObject).find(stream=>{
      const track=stream?.getVideoTracks()[0];
      return stream?.active && track?.readyState==='live' && track.getSettings().deviceId===deviceId;
    });
    if (existing) return {stream:existing,release(){}};
    const constraints=Hub.captureConstraints(Hub.settings);
    constraints.video.deviceId={exact:deviceId};
    const stream=await navigator.mediaDevices.getUserMedia(constraints);
    return {stream,release:()=>stream.getTracks().forEach(t=>t.stop())};
  }

  function videoTest(cam,source) {
    const display=h('video',{class:'setup-preview',hidden:true,playsinline:true,'aria-label':cam?.name||'Capture preview'});
    display.muted=true;
    const result=status();
    let lease,token=0,timeout,frame;
    const save=button('Save capture device',async()=>{
      if (!lease || Hub.locked) return;
      const id=source.value;
      stop();
      const response=await window.hub.setSetting('multiview','captureDeviceId',id);
      result.textContent=response.ok?'Capture device saved.':response.error;
    },true);
    save.hidden=true;
    const test=button(cam?'Test camera':'Test capture',async()=>{
      if (lease || test.dataset.testing) {stop();return;}
      const id=cam?cam.deviceId:source.value;
      if (!id) {result.textContent=cam?'Assign a video source in Cameras to test this feed.':'Choose a capture device first.';return;}
      const mine=++token;
      test.dataset.testing='yes';
      test.textContent='Stop test';
      result.textContent='Waiting for a video frame…';
      timeout=setTimeout(()=>stop('No video frame received. Check permissions, the cable and the device selection.'),10000);
      try {
        const opened=await openFeed(id,cam);
        if (mine!==token) {opened.release();return;}
        lease=opened;
        const track=lease.stream.getVideoTracks()[0];
        if (!track || track.readyState!=='live') throw Error('No active video track');
        track.addEventListener('ended',ended,{once:true});
        display.hidden=false;
        display.srcObject=lease.stream;
        const ready=()=>{
          if (mine!==token || !display.videoWidth) return;
          clearTimeout(timeout);
          const fps=Math.round(track.getSettings().frameRate||0);
          result.textContent='Video received · '+display.videoWidth+' × '+display.videoHeight+(fps?' · '+fps+' fps':'')+'. Confirm the picture is correct.';
          save.hidden=!!cam;
        };
        if (display.requestVideoFrameCallback) frame=display.requestVideoFrameCallback(ready);
        else display.onplaying=ready;
        await display.play();
      } catch(err) {
        if (mine===token) stop(err.name==='NotAllowedError'?'Camera access denied. Allow video access and retry.':'Video unavailable. Check the device and close other capture apps. '+err.message);
      }
    });
    function ended(){stop('Video disconnected. Reconnect the device and retry.');}
    function stop(message='') {
      token++;
      clearTimeout(timeout);
      if (frame!=null) display.cancelVideoFrameCallback(frame);
      frame=null;
      display.onplaying=null;
      display.srcObject=null;
      display.hidden=save.hidden=true;
      lease?.stream.getVideoTracks()[0]?.removeEventListener('ended',ended);
      lease?.release();
      lease=null;
      delete test.dataset.testing;
      test.textContent=cam?'Test camera':'Test capture';
      result.textContent=message;
    }
    source?.addEventListener('change',()=>stop());
    return {el:h('div',{class:'setup-test'},row(cam?h('strong',null,cam.name):null,test,save),display,result),stop};
  }

  Hub.createSetup=refresh=>{
    let closed=false,verified='';
    const ip=h('input',{type:'text',inputmode:'decimal','aria-label':'Switcher IP address',value:Hub.settings.connection.atemIp});
    const connection=status(),matches=h('div',{class:'row'});
    const apply=button('Use this ATEM',async()=>{
      if (Hub.locked || !verified || verified!==ip.value.trim()) return;
      if (Hub.snapshot?.connected && Hub.snapshot.ip!==verified && !window.confirm('Disconnect the current ATEM and use '+verified+'?')) return;
      const address=verified;
      apply.disabled=true;
      let r=await window.hub.setSetting('connection','atemIp',address);
      if (r.ok && !Hub.settings.connection.autoConnect) r=await window.hub.connect();
      connection.textContent=r.ok?'Saved '+address+'. Check the connection indicator on the desk.':r.error;
      apply.disabled=false;
    },true);
    function reset(){ verified='';apply.hidden=true;connection.textContent=''; }
    reset();
    ip.addEventListener('input',reset);
    const find=button('Find ATEM',async()=>{
      reset();
      find.disabled=test.disabled=true;
      matches.replaceChildren();
      connection.textContent='Looking for ATEM announcements on this network…';
      try {
        const list=await window.hub.findSwitchers();
        connection.textContent=list.length?'Select a switcher and test its address.':'No ATEM announced itself. Enter the IP address manually.';
        for (const item of list) matches.append(button(item.name+' · '+item.ip,()=>{reset();ip.value=item.ip;test.focus();}));
      } catch(err){connection.textContent=err.message;}
      finally { find.disabled=test.disabled=false; }
    });
    const test=button('Test ATEM connection',async()=>{
      const address=ip.value.trim();
      reset();
      find.disabled=test.disabled=true;
      connection.textContent='Testing '+address+'…';
      try {
        const reply=await window.hub.testSwitcher(address);
        if (closed || ip.value.trim()!==address) return;
        verified=reply.ip;
        connection.textContent=reply.model+' verified at '+verified+'.';
        apply.hidden=Hub.snapshot?.connected && Hub.snapshot.ip===verified;
      } catch(err){if (ip.value.trim()===address) connection.textContent=err.message;}
      finally {find.disabled=test.disabled=false;}
    });
    const select=h('select',{'aria-label':'Capture device for multiview'});
    const capture=videoTest(null,select);
    const cameraTests=Hub.cams.list().map(cam=>videoTest(cam));
    function devices(list) {
      const old=select.value || Hub.settings.multiview.captureDeviceId;
      select.replaceChildren(h('option',{value:''},'Choose a capture device'),...list.map((d,i)=>h('option',{value:d.deviceId},d.label||'Video input '+(i+1))));
      if (list.some(d=>d.deviceId===old)) select.value=old;
    }
    const allow=button('Refresh devices / allow camera access',async()=>{
      capture.stop();
      allow.disabled=true;
      const list=await refresh();
      if (!closed) devices(list);
      allow.disabled=false;
    });
    const mode=h('select',{'aria-label':'Switcher mode'},h('option',{value:'capture'},'ATEM and capture card'),h('option',{value:'cameras'},'Virtual switcher'));
    mode.value=Hub.settings.multiview.mode;
    const modeResult=status();
    const choose=button('Use selected mode',async()=>{
      if (Hub.locked || mode.value===Hub.settings.multiview.mode) return;
      if (!window.confirm('Switch the desk to '+mode.selectedOptions[0].textContent+'?')) return;
      const r=await window.hub.setSetting('multiview','mode',mode.value);
      modeResult.textContent=r.ok?'Mode saved.':r.error;
    });
    const el=h('div',{class:'setup-guide'},h('h3',null,'Guided setup'),
      row(mode,choose),modeResult,note('For a virtual show, skip to cameras. Hardware tests always check the physical ATEM.'),
      step('1. Connect the switcher',row(find,ip),matches,row(test,apply),connection),
      step('2. Check the HDMI multiview',note('Connect the capture card and confirm the live picture before saving.'),row(select,allow),capture.el),
      step('3. Check cameras',note('Add a camera, assign a video source and link its input. A preview test leaves camera motors untouched.'),
        row(button('Open camera setup',()=>Hub.openSettings('cameras')),button('Assign multiview boxes',()=>Hub.openSettings('multiview'))),
        ...cameraTests.map(t=>t.el)),
      row(button('Return to switcher',()=>Hub.closeSettings(),true)));
    return {el,devices,close(){closed=true;capture.stop();cameraTests.forEach(t=>t.stop());}};
  };
})();
