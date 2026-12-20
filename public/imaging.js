'use strict';
(function () {
  const Hub = window.Hub;
  const h = Hub.h;
  const storageKey = 'stageTrellis.cameraLooks.v1';
  const names = {
    whiteBalanceMode:'White balance',colorTemperature:'Temperature (K)',redGain:'Red gain',blueGain:'Blue gain',
    exposureMode:'Exposure',iris:'Iris position', exposureTime:'Exposure time',exposureCompensation:'Exposure compensation',
    iso:'ISO',focusMode:'Focus',focusDistance:'Focus distance',focusPosition:'Focus position',
    brightness:'Brightness',contrast:'Contrast',saturation:'Saturation',sharpness:'Sharpness'
  };
  const network = {
    whiteBalanceMode:['auto','indoor','outdoor','manual'], redGain:{min:0,max:255},blueGain:{min:0,max:255},
    exposureMode:['auto','iris','manual'],iris:{min:0,max:255},focusMode:['auto','manual'],focusPosition:{min:0,max:65535}
  };
  const parent = {colorTemperature:'whiteBalanceMode',redGain:'whiteBalanceMode',blueGain:'whiteBalanceMode',
    focusDistance:'focusMode',focusPosition:'focusMode',iris:'exposureMode',exposureTime:'exposureMode',iso:'exposureMode'};
  function valid(cap,value) {
    return Array.isArray(cap) ? cap.includes(value) : cap && Number.isFinite(value) && value>=cap.min && value<=cap.max;
  }
  function enabled(key,values,caps) {
    const mode = parent[key];
    return !mode || !caps[mode] || values[mode]==='manual' || (key==='iris' && values[mode]==='iris');
  }
  function supported(caps) {
    return Object.keys(names).filter(k=>Array.isArray(caps[k]) ? caps[k].length :
      Number.isFinite(caps[k]?.min) && Number.isFinite(caps[k]?.max) && caps[k].max>caps[k].min);
  }
  function cleanLooks(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(x=>x && typeof x.name==='string' && ['usb','visca'].includes(x.driver) && x.values && typeof x.values==='object')
      .slice(0,64).map(x=>({name:x.name.slice(0,48), driver:x.driver, values:Object.fromEntries(Object.entries(x.values)
        .filter(([key,v])=>Object.hasOwn(names,key) && (Number.isFinite(v) || typeof v==='string' && v.length<32)))}));
  }
  Hub.cameraLooks = () => {
    try { return cleanLooks(JSON.parse(localStorage.getItem(storageKey))); } catch (_) { return []; }
  };
  Hub.importCameraLooks = (list,storage=localStorage) => storage.setItem(storageKey,JSON.stringify(cleanLooks(list)));

  async function applyUsb(track, values) {
    const signal = Hub.panelSignal();
    signal.throwIfAborted();
    if (!track || track.readyState==='ended') throw Error('Reopen the camera preview.');
    const caps=track.getCapabilities();
    const keys=supported(caps);
    const current={...track.getSettings(),...values};
    const entries=Object.entries(values);
    if (!entries.length || entries.some(([k,v])=>!keys.includes(k) || !valid(caps[k],v) || !enabled(k,current,caps)))
      throw Error('Check the camera modes and value ranges.');
    const modes=Object.fromEntries(entries.filter(([k])=>k.endsWith('Mode')));
    if (Object.keys(modes).length && entries.length>Object.keys(modes).length) {
      await track.applyConstraints({advanced:[modes]});
      if (signal.aborted || track.readyState==='ended') throw Error('Camera control interrupted after mode change.');
    }
    await track.applyConstraints({advanced:[values]});
    const actual=track.getSettings();
    const missed=entries.filter(([k,v])=>typeof v==='number'
      ? !Number.isFinite(actual[k]) || Math.abs(actual[k]-v)>(caps[k].step||0)/2+1e-6 : actual[k]!==v);
    if (missed.length) throw Error('Camera did not confirm ' + missed.map(([k])=>names[k]).join(', ') + '. Check the live preview.');
  }

  // Compare a central neutral patch, avoiding overlays and sensor-edge shading.
  function sample(video) {
    if (!video.videoWidth || !video.videoHeight || video.readyState<2) throw Error('Wait for a live video preview.');
    const canvas=h('canvas',{width:48,height:48});
    const c=canvas.getContext('2d');
    const w=video.videoWidth, height=video.videoHeight;
    c.drawImage(video,w*.4,height*.4,w*.2,height*.2,0,0,48,48);
    const pixels=c.getImageData(0,0,48,48).data;
    const rgb=[0,0,0];
    for (let i=0;i<pixels.length;i+=4) for (let j=0;j<3;j++) rgb[j]+=pixels[i+j];
    return rgb.map(n=>Math.round(n/(48*48)));
  }
  function compare(reference,current) {
    const luma=([r,g,b])=>0.2126*r+0.7152*g+0.0722*b;
    const amount=Math.round(luma(current)-luma(reference));
    const warmth=current[0]-current[2]-(reference[0]-reference[2]);
    const tint=current[1]-(current[0]+current[2])/2-reference[1]+(reference[0]+reference[2])/2;
    if ([...current,...reference].some(v=>v<8||v>247)) return 'Sample is near black or clipped. Use a mid-gray target.';
    const changes=[];
    if (Math.abs(amount)>4) changes.push(amount>0?'Reduce exposure':'Raise exposure');
    if (Math.abs(warmth)>5) changes.push(warmth>0?'Cool the white balance':'Warm the white balance');
    if (Math.abs(tint)>5) changes.push(tint>0?'Reduce green tint':'Reduce magenta tint');
    return changes.length ? changes.join(' · ') : 'Center samples match within tolerance.';
  }
  Hub.imageTools={applyUsb,compare,sample};
  let reference;
  Hub.createImageControls = video => {
    const el=h('details',{class:'image-controls'});
    const content=h('div',{class:'image-body'});
    const status=h('p',{class:'hint',role:'status'});
    el.append(h('summary',null,'Color, exposure & focus'), content,status);
    let cam;
    const track=()=>video.srcObject?.getVideoTracks()[0];
    const button=(label,onclick)=>h('button',{type:'button',class:'btn small',onclick},label);
    function render() {
      content.replaceChildren();
      status.textContent='';
      if (!cam || Hub.accessRole!=='controller' || !el.open) return;
      const selected=cam;
      const visca=cam.ptz?.type?.startsWith('visca');
      const driver=visca?'visca':'usb';
      const source=track();
      const caps=visca ? network : source?.getCapabilities?.() || {};
      const initial=visca ? {} : source?.getSettings?.() || {};
      const fields=h('fieldset',{class:'shade-fields'});
      const controls={};
      const keys=supported(caps);
      const values=()=>Object.fromEntries(keys.filter(k=>controls[k].value!=='').map(k=>
        [k,Array.isArray(caps[k])?controls[k].value:Number(controls[k].value)]));
      const update=()=>{
        const settings=values();
        for(const k of keys) controls[k].parentElement.hidden=!enabled(k,settings,caps);
      };
      for(const key of keys) {
        const cap=caps[key];
        const input=Array.isArray(cap)
          ? h('select',{'aria-label':names[key]},h('option',{value:''},'Keep current'),cap.map(v=>h('option',{value:v},v==='iris'?'Iris priority':v)))
          : h('input',{type:'number',min:cap.min,max:cap.max,step:cap.step|| (visca?1:'any'),placeholder:cap.min+' – '+cap.max,'aria-label':names[key]});
        if (valid(cap,initial[key])) input.value=String(initial[key]);
        input.addEventListener('change',update);
        controls[key]=input;
        fields.append(h('label',null,names[key],input));
      }
      update();
      const collect=()=>{
        const settings=values();
        for(const key of keys) {
          if(!enabled(key,settings,caps)) delete settings[key];
          else if(!controls[key].checkValidity()) throw Error('Check '+names[key]+'.');
        }
        if(!Object.keys(settings).length) throw Error('Choose at least one setting.');
        return settings;
      };
      const apply=button('Apply to camera',async()=>{
        if (Hub.locked || Hub.accessRole!=='controller' || cam!==selected) return;
        const message=(text)=>{ if (cam===selected && content.contains(fields)) status.textContent=text; };
        try {
          const settings=collect();
          if(!window.confirm('Apply image settings to '+selected.name+'? This changes the live camera.')) return;
          fields.disabled=true;
          message('Applying…');
          if (visca) {
            const result=await window.hub.ptz(selected.id,'image',settings);
            if (!result?.ok) throw Error(result?.error||'Camera command failed.');
            message('Sent to '+selected.name+'. Check the picture to verify.');
          } else {
            await applyUsb(source,settings);
            message('Camera settings verified.');
          }
        } catch(err) { message(err.message); }
        finally { fields.disabled=false; }
      });
      apply.classList.add('accent');
      const list=h('select',{'aria-label':'Camera look'});
      const refresh=()=>{
        list.replaceChildren(h('option',{value:''},'Saved looks'),...Hub.cameraLooks().filter(x=>x.driver===driver).map(x=>h('option',{value:x.name},x.name)));
      };
      refresh();
      const save=button('Save look',()=>{
        try {
          const settings=collect();
          const name=window.prompt('Name this camera look',list.value)?.trim().slice(0,48);
          if (!name) return;
          const looks=Hub.cameraLooks();
          const index=looks.findIndex(x=>x.name===name&&x.driver===driver);
          if(index>=0 && !window.confirm('Replace '+name+'?')) return;
          if(index<0 && looks.length>=64) throw Error('Delete a look before saving another.');
          looks[index<0?looks.length:index]={name,driver,values:settings};
          Hub.importCameraLooks(looks); refresh(); list.value=name;
          status.textContent='Saved '+name+'.';
        } catch(err) { status.textContent=err.message; }
      });
      const load=button('Load look',()=>{
        const look=Hub.cameraLooks().find(x=>x.driver===driver&&x.name===list.value);
        if (!look) { status.textContent='Choose a saved look.'; return; }
        const ignored=[];
        for (const k of keys) controls[k].value='';
        for (const [k,v] of Object.entries(look.values)) {
          if (controls[k] && valid(caps[k],v)) controls[k].value=String(v);
          else ignored.push(names[k]);
        }
        update();
        status.textContent='Review settings before applying.'+(ignored.length?' Skipped unsupported values for '+ignored.join(', ')+'.':'');
      });
      const remove=button('Delete look',()=>{
        if(!list.value || !window.confirm('Delete '+list.value+'?')) return;
        Hub.importCameraLooks(Hub.cameraLooks().filter(x=>x.driver!==driver||x.name!==list.value));
        refresh(); status.textContent='Look deleted.';
      });
      if(keys.length) {
        fields.append(h('div',{class:'row'},apply,save),h('div',{class:'row'},list,load,remove));
        content.append(h('div',{class:'hint'},visca?'VISCA values are camera-specific. Blank fields keep the current setting.':'Only controls reported by this camera are shown.'),fields);
      } else content.append(h('div',{class:'hint'},source?'This camera reports no adjustable image controls.':'Connect a camera preview to view supported controls.'));
      const result=h('p',{class:'hint',role:'status'},reference?'Reference · '+reference.name+' · RGB '+reference.rgb.join(' / '):'');
      const capture=button('Set reference',()=>{
        try {
          reference={name:selected.name,rgb:sample(video)};
          result.textContent='Reference · '+reference.name+' · RGB '+reference.rgb.join(' / ');
        } catch(err) { result.textContent=err.message; }
      });
      const match=button('Compare',()=>{
        if (!reference) {result.textContent='Set a reference from the first camera.';return;}
        try {
          const rgb=sample(video);
          result.textContent='RGB '+rgb.join(' / ')+' vs '+reference.name+' · '+compare(reference.rgb,rgb);
        } catch(err) {result.textContent=err.message;}
      });
      content.append(h('div',{class:'label'},'Match cameras'),h('p',{class:'hint'},'Center the same gray card in both previews. Set a reference, select the other camera, then compare.'),
        h('div',{class:'row'},capture,match),result);
    }
    el.addEventListener('toggle',render);
    window.addEventListener('stagetrellis:show-imported',render);
    return {
      el,
      show(next) { cam=next; el.hidden=!cam || Hub.accessRole!=='controller'; render(); },
      destroy() { cam=null; window.removeEventListener('stagetrellis:show-imported',render); }
    };
  };
})();
