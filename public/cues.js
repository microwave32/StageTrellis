'use strict';
(function () {
  const Hub = window.Hub;
  const h = Hub.h;
  const prefix = 'stageTrellis.';
  const scenesKey = prefix + 'scenes.v1', rundownKey = prefix + 'rundown.v1';
  const historyKey = prefix + 'sceneHistory.v1';
  const read = (key, fallback = []) => Hub.readStored(key, fallback);
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const mixList = () => read(prefix + 'audioMixes.v1', {});
  const sceneList = () => read(scenesKey).map((scene, i) => ({ ...scene, id:scene.id || 'legacy-' + i }));
  const snapshot = () => Hub.currentSnap() || {};
  const capture = () => {
    const s = snapshot();
    if (!s.connected || !s.me || s.me.inTransition) throw Error('Connect a switcher and wait for transitions to finish.');
    const { program, preview, style, rate, ms } = s.me;
    return { program, preview, style, rate, ms, virtual:!!s.virtual };
  };
  let running = false, undo = null, mixUntil = 0;
  const mixKey = prefix + 'sceneMixUntil';
  function holdMix(ms) {
    mixUntil = Date.now() + ms;
    try { localStorage.setItem(mixKey, String(mixUntil)); } catch (_) {}
    window.dispatchEvent(new Event('stagetrellis:scene-mix'));
  }
  window.addEventListener('storage', event => {
    if (event.key !== mixKey) return;
    mixUntil = Number(event.newValue);
    window.dispatchEvent(new Event('stagetrellis:scene-mix'));
  });
  Hub.sceneMixActive = () => Date.now() < mixUntil;
  window.addEventListener('stagetrellis:show-imported', () => { undo = null; });
  window.addEventListener('stagetrellis:switcher-reset', () => {
    undo = null;
    document.querySelectorAll('.cue-footer button').forEach(button => { button.disabled = true; });
  });
  function assertReady(state) {
    const s = snapshot();
    if (Hub.locked || Hub.accessRole !== 'controller') throw Error('Controller access and an unlocked panel are required.');
    if (!s.connected || !s.me || (state.virtual != null && !!s.virtual !== state.virtual)) throw Error('Check the switcher connection and mode.');
    if (s.me.ftbFullyBlack || s.me.ftbInTransition) throw Error('Clear Fade to Black first.');
    return s;
  }
  function validate(scene, mix) {
    const state = scene.state;
    const s = assertReady(state);
    if (s.me.inTransition) throw Error('A transition is already running.');
    const available = id => id===0 || s.inputs.some(x=>x.id===id) || (!s.virtual && id===Hub.STILL_ATEM);
    if (!available(state.program) || (state.preview != null && !available(state.preview))) throw Error('A cue input is unavailable.');
    if (state.style != null && ![0,1,2,3,4].includes(state.style)) throw Error('Unsupported transition.');
    if (state.rate != null && (!Number.isInteger(state.rate) || state.rate < 1 || state.rate > 250)) throw Error('Invalid transition duration.');
    if (scene.audioMix || mix) {
      if (s.virtual || !Hub.validAudioMix(mix,s)) throw Error('The saved mix or one of its channels is unavailable.');
    }
    if (scene.title && !['clear','show'].includes(scene.title)) throw Error('Invalid title action.');
    if (scene.title && !s.virtual && (!s.dsk?.[0] || s.dsk[0].inTransition)) throw Error('DSK 1 is unavailable or transitioning.');
    if (scene.title === 'show' && s.virtual && !scene.graphic?.name) throw Error('Capture a virtual title before recalling this scene.');
    if (scene.camera) {
      const cam = Hub.cams.list().find(c => c.id === scene.camera.id);
      const slot = scene.camera.slot;
      const preset = cam && Number.isInteger(slot) && Hub.cams.presets(cam.id)[slot];
      if (!cam || !Hub.ptz.canControl(cam) || !preset?.data) throw Error('The saved camera preset is unavailable.');
      return { cam, slot, preset };
    }
  }
  async function run(scene, restoring = false) {
    if (running) throw Error('Another cue is running.');
    const state = scene.state;
    const mix = restoring ? scene.mix : scene.audioMix ? mixList()[scene.audioMix] : null;
    const move = validate(scene, mix);
    const signal = Hub.switchSignal();
    const delay = ms => Hub.panelDelay(signal, ms);
    const ready = () => {
      signal.throwIfAborted();
      return assertReady(state);
    };
    const before = snapshot();
    const previous = { name:'Undo ' + scene.name, state:capture() };
    if (mix) previous.mix = { masterGain:before.audioMasterGain, channels:before.audio.map(c => ({...c})) };
    if (scene.title) {
      previous.graphic = Hub.currentTitle();
      previous.title = (before.virtual ? previous.graphic : before.dsk[0].onAir) ? 'show' : 'clear';
    }
    const send = async (name, args) => {
      ready();
      const reply = await Hub.send(name, args, { cue:true });
      signal.throwIfAborted();
      if (!reply?.ok) throw Error(reply?.error || 'Failed to apply ' + name);
    };
    const waitFor = async (check, timeout, label) => {
      const end = Date.now() + timeout;
      while (!check(ready())) {
        if (Date.now() >= end) throw Error('Switcher did not confirm ' + label + '. Check the live output.');
        await delay(40);
      }
    };
    running = true;
    document.body.classList.add('cue-running');
    let outcome = 'Interrupted';
    try {
      if (move) {
        const { cam, slot, preset } = move;
        if (cam.ptz.type === 'uvc') {
          previous.position = await Hub.ptz.save(cam, slot);
          if (!previous.position) throw Error('Could not read the USB camera position.');
          previous.cameraId = cam.id;
        }
        ready();
        const result = await Hub.ptz.recall(cam, slot, preset.data, preset.speed, signal);
        signal.throwIfAborted();
        if (!result?.ok) throw Error(result?.error || 'Camera recall failed.');
        if (cam.ptz.type !== 'uvc') await delay(Math.min(30000, Math.max(0, Number(scene.camera.wait) || 0)));
      }
      if (restoring && scene.position) {
        const cam = Hub.cams.list().find(c => c.id === scene.cameraId && c.ptz.type === 'uvc');
        if (!cam || !(await Hub.ptz.recall(cam,0,scene.position,5,signal))?.ok) throw Error('Could not restore the USB camera position.');
      }
      const now = ready();
      if (now.me.inTransition || now.me.program !== before.me.program) throw Error('Program changed while preparing this cue.');
      if (mix) {
        holdMix(35000);
      }
      // The app cannot select Stinger (4), so a scene saved with it leaves the switcher's transition alone.
      if (state.style != null && state.style !== 4) await send('style', { style:state.style });
      if (state.rate != null && state.style !== 4) await send('rate', { frames:state.rate, style:state.style, ms:state.ms });
      if (state.program !== before.me.program) await send('take', { id:state.program });
      await waitFor(s => !s.me.inTransition && s.me.program === state.program, 23000, 'Program');
      if (state.preview != null) {
        await send('preview', { id:state.preview });
        await waitFor(s => s.me.preview === state.preview, 3000, 'Preview');
      }
      if (scene.title) {
        ready();
        const onAir = scene.title === 'show';
        if (before.virtual) Hub.publishTitle(onAir ? scene.graphic : null);
        else {
          await send('dskOnAir', { index:0, onAir });
          await waitFor(s => s.dsk[0].onAir === onAir, 3000, 'DSK 1');
        }
      }
      if (mix) {
        if (Number.isFinite(mix.masterGain)) await send('audioMasterGain',{ gain:mix.masterGain });
        for (const {id,gain,mixOption} of mix.channels) {
          await send('audioGain',{id,gain});
          await send('audioMix',{id,mixOption});
        }
      }
      signal.throwIfAborted();
      const note = state.style === 4 && snapshot().me?.style !== 4 ? '. Stinger was not selected. Choose it in ATEM Software Control.' : '';
      outcome = 'Complete' + note;
      undo = restoring ? null : previous;
      return note;
    } catch (error) {
      const failure = signal.aborted ? signal.reason : error;
      outcome = failure.message;
      undo = signal.aborted ? null : restoring ? scene : previous;
      throw failure;
    } finally {
      if (mix) holdMix(400);
      running = false;
      document.body.classList.remove('cue-running');
      try { write(historyKey,[{name:scene.name, time:Date.now(), outcome}, ...read(historyKey)].slice(0,50)); }
      catch (_) { Hub.log('warn','Cue history could not be saved.'); }
    }
  }
  const button = (text, onclick, accent = false) => h('button', {type:'button', class:'btn small' + (accent ? ' accent' : ''), onclick}, text);
  const select = (label, options) => h('select', {'aria-label':label}, options.map(([value,text]) => h('option',{value},text)));
  // A pane reopened during a cue takes over the completion callback.
  let activeCue = null;
  function controls(status, refresh) {
    const history = h('ol',{class:'cue-history'});
    const back = button('Undo last cue', async () => {
      if (undo && window.confirm('Restore the previous switcher settings? Network camera movement cannot be undone.')) await trigger(undo, true);
    });
    function paint() {
      history.replaceChildren(...read(historyKey).slice(0,6).map(entry => h('li',null,
        new Date(entry.time).toLocaleTimeString() + ' · ' + entry.name + ' · ' + entry.outcome)));
      back.disabled = !undo || running;
    }
    function update(message) {
      status.textContent = message;
      paint();
      refresh();
    }
    async function trigger(scene, restoring = false, advance) {
      if (activeCue) return;
      activeCue = { message:'Preparing ' + scene.name + '…', update };
      let message;
      try {
        const result = run(scene, restoring);
        update(activeCue.message);
        message = 'Completed ' + scene.name + await result;
        advance?.();
      } catch (err) {
        message = err.message;
      } finally {
        const latest = activeCue.update;
        activeCue = null;
        latest(message);
      }
    }
    if (activeCue) {
      activeCue.update = update;
      status.textContent = activeCue.message;
    }
    paint();
    return { trigger, footer:h('div', {class:'cue-footer'}, status, back, h('h4',null,'Recent cues'), history) };
  }
  Hub.renderScenes = () => {
    const scenes = sceneList(), virtual = Hub.isVirtual();
    const name = h('input',{maxlength:48,placeholder:'Scene name','aria-label':'Scene name'});
    const audio = select('Scene mix', [['','Keep current mix'], ...Object.keys(mixList()).map(x=>[x,x])]);
    audio.hidden = virtual;
    const title = select('Lower third', [['','Keep current title'],['show',virtual ? 'Capture visible title' : 'Show prepared DSK 1'],['clear',virtual ? 'Clear title' : 'Hide DSK 1']]);
    const presets = [];
    for (const cam of Hub.cams.list()) if (Hub.ptz.canControl(cam)) {
      Hub.cams.presets(cam.id).forEach((p,slot) => {
        if (p.data) presets.push({ id:cam.id, slot, label:cam.name + ' · ' + (p.name || slot + 1) });
      });
    }
    const camera = select('Scene camera preset', [['','Keep camera position'],...presets.map((p,i)=>[i,p.label])]);
    const wait = h('input',{type:'number',min:0,max:30,step:0.5,value:2,'aria-label':'Network camera delay in seconds'});
    const list = h('ol',{class:'rundown-list'});
    const status = h('p',{role:'status'});
    const c = controls(status, paint);
    let editing = null;
    const updateState = h('input',{type:'checkbox'});
    const recapture = h('label',{hidden:true},updateState,' Capture current buses and transition again');
    function reset() {
      editing = null;
      name.value = camera.value = audio.value = title.value = '';
      wait.value = '2';
      recapture.hidden = cancel.hidden = true;
      updateState.checked = false;
      save.textContent = 'Save current scene';
    }
    const cancel = button('Cancel edit',reset);
    const save = button('Save current scene', () => {
      try {
        const label = name.value.trim();
        if (!label) throw Error('Enter a scene name.');
        const state = editing && !updateState.checked ? editing.state : capture();
        if (state.virtual != null && state.virtual !== virtual) throw Error('Switch modes or recapture the scene.');
        if (!editing && scenes.length >= 100) throw Error('Remove a scene before adding another.');
        const scene = {id:editing?.id || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'), name:label, state, title:title.value, audioMix:virtual ? '' : audio.value};
        if (virtual && scene.title === 'show') {
          scene.graphic = Hub.currentTitle() || editing?.graphic;
          if (!scene.graphic?.name) throw Error('Show a title in Stills before capturing it.');
        }
        if (camera.value !== '') {
          const {id,slot} = presets[Number(camera.value)];
          if (!wait.checkValidity()) throw Error('Choose a delay from 0 to 30 seconds.');
          scene.camera = {id,slot,wait:Number(wait.value)*1000};
        }
        const next = scenes.slice();
        if (editing) next[next.indexOf(editing)] = scene;
        else next.push(scene);
        write(scenesKey,next);
        scenes.splice(0,scenes.length,...next);
        reset(); paint(); status.textContent = 'Saved ' + label;
      } catch (e) { status.textContent = e.message; }
    },true);
    function edit(scene) {
      editing = scene;
      name.value = scene.name;
      audio.value = scene.audioMix || '';
      const index = presets.findIndex(p => p.id === scene.camera?.id && p.slot === scene.camera?.slot);
      camera.value = index < 0 ? '' : String(index);
      wait.value = (scene.camera?.wait ?? 2000) / 1000;
      title.value = scene.title || '';
      recapture.hidden = cancel.hidden = false;
      updateState.checked = false;
      save.textContent = 'Update scene';
      name.focus();
    }
    function paint() {
      list.replaceChildren(...scenes.map(scene => h('li',null,
        h('span',null,h('strong',null,scene.name),h('small',null,
          ['Program ' + scene.state.program, 'Preview ' + scene.state.preview, scene.audioMix, scene.title && 'Title ' + scene.title,
            scene.camera && 'Preset ' + (scene.camera.slot+1)].filter(Boolean).join(' · '))),
        h('span',{class:'row'},button('Recall',() => {
          if (window.confirm('Recall “' + scene.name + '” on the live switcher?' + (scene.camera ? ' This moves a camera.' : ''))) c.trigger(scene);
        },true),button('Edit',()=>edit(scene)),button('Delete',()=>{
          if (read(rundownKey).some(item=>item.sceneId===scene.id)) { status.textContent = 'Remove this scene from the rundown first.'; return; }
          if (!window.confirm('Delete ' + scene.name + '?')) return;
          scenes.splice(scenes.indexOf(scene),1); write(scenesKey,scenes); reset(); paint();
        })))));
    }
    reset(); paint();
    return [h('h3',null,'Scenes'), h('p',{class:'hint'},'Capture Program, Preview and transition settings. Camera movement happens before the take.'),
      h('div',{class:'row'},name,audio,title,camera),h('label',{class:'row'},'Network camera delay (seconds)',wait),recapture,
      h('div',{class:'row'},save,cancel),list,c.footer];
  };

  Hub.renderRundown = () => {
    const scenes = sceneList(), items = read(rundownKey);
    const position = () => Math.min(Math.max(0,parseInt(localStorage.getItem(rundownKey+'.cursor'),10)||0), Math.max(0,items.length-1));
    let current = position();
    const list = h('ol',{class:'rundown-list'}), status = h('p',{role:'status'});
    const name = h('input',{maxlength:48,placeholder:'Cue name','aria-label':'Rundown item name'});
    const source = select('Rundown input or scene',[
      ...scenes.map(x=>['scene:'+x.id,'Scene · '+x.name]),
      ...(snapshot().inputs||[]).map(x=>['input:'+x.id,'Input '+x.id+' · '+(x.longName||x.shortName)])]);
    const save = () => { write(rundownKey,items); write(rundownKey+'.cursor',current); paint(); };
    const c = controls(status,paint);
    const add = button('Add rundown item',()=>{
      const scene = scenes.find(s=>'scene:'+s.id===source.value);
      const label = name.value.trim() || scene?.name;
      if (!label || !source.value || items.length>=200) { status.textContent='Choose a source and cue name. Limit 200 cues.'; return; }
      items.push({name:label,input:scene ? scene.state.program : Number(source.value.slice(6)), sceneId:scene?.id});
      name.value=''; save();
    });
    const cueName = h('strong',{id:'next-cue-name'});
    const cueNumber = h('small',null);
    const next = button('Next — take to Program',async()=>{
      if (running || !items.length) return;
      const item = items[current];
      const scene = item.sceneId ? sceneList().find(s=>s.id===item.sceneId) : {name:item.name,state:{program:item.input}};
      if (!scene) { status.textContent='Scene missing. Replace this cue before continuing.'; return; }
      if (item.sceneId && !window.confirm('Run “'+scene.name+'” on Program?' + (scene.camera ? ' This moves a camera.' : ''))) return;
      await c.trigger(scene, false, () => write(rundownKey+'.cursor', (current+1)%items.length));
    },true);
    next.setAttribute('aria-describedby','next-cue-name');
    const nextRow = h('div',{class:'rundown-next'},h('div',null,cueNumber,cueName),next);
    function move(i,j) {
      if (j<0 || j>=items.length) return;
      const selected=items[current];
      [items[i],items[j]]=[items[j],items[i]];
      current=items.indexOf(selected); save();
    }
    function paint() {
      current = position();
      cueNumber.textContent = items.length ? 'Cue ' + (current+1) + ' of ' + items.length : 'Rundown';
      cueName.textContent = items[current]?.name || 'No cues yet';
      next.disabled = !items.length || running;
      add.disabled = list.inert = running;
      list.replaceChildren(...items.map((item,i) => h('li',{class:i===current?'current':''},
        h('span',null,h('strong',null,(i===current?'Next · ':'')+item.name),h('small',null,item.sceneId ?
          'Scene · '+(scenes.find(s=>s.id===item.sceneId)?.name||'Unavailable') : 'Input '+item.input)),
        h('span',{class:'row'}, button('Select',()=>{current=i;save();}),button('Up',()=>move(i,i-1)),button('Down',()=>move(i,i+1)),
          button('Remove',()=>{
            const selected=items[current]; items.splice(i,1);
            current=items.includes(selected)?items.indexOf(selected):Math.min(current,Math.max(0,items.length-1));
            save();
          })))));
    }
    paint();
    return [h('h3',null,'Service rundown'),nextRow,h('div',{class:'row rundown-add'},name,source,add),list,c.footer];
  };
})();
