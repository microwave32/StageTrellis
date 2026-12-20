'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { MAX_STILLS } = require('./settings');

const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function encode(data) {
  return { data:data.toString('base64'), sha256:hash(data) };
}
function decode(item) {
  if (typeof item?.data !== 'string' || !item.data || item.data.length > 8*1024*1024)
    throw Error('Missing or oversized show asset');
  const data = Buffer.from(item.data,'base64');
  if (data.toString('base64') !== item.data || hash(data)!==item.sha256)
    throw Error('Damaged show asset. Check the original export.');
  return data;
}
function picture(data) {
  if (data.length>8 && data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'png';
  if (data.length>3 && data[0]===255 && data[1]===216 && data[2]===255) return 'jpg';
  throw Error('Only JPEG and PNG pictures can be used');
}
const filename = (dir,item) => path.join(dir,item.id+'.'+item.ext);

function exportStills(store, dir) {
  const {list,activeId} = store.getStills();
  return {activeId,list:list.map(item=>{
    const bytes = fs.readFileSync(filename(dir,item));
    if (picture(bytes)!==item.ext) throw Error('Invalid still image ' + item.name);
    return {...item,...encode(bytes)};
  })};
}

function importConfiguration(store,dir,show,log) {
  const media = show.stills;
  if (media === undefined) return store.replaceConfiguration(show.settings,show.cameras,undefined,show.importId);
  if (!Array.isArray(media?.list) || media.list.length>MAX_STILLS ||
      new Set(media.list.map(item=>item?.id)).size!==media.list.length ||
      (media.list.length ? !media.list.some(item=>item?.id===media.activeId) : media.activeId!==''))
    throw Error('Invalid still library or active picture');
  const old = store.getStills();
  const staged = [];
  const discard = entry => {
    try { fs.unlinkSync(filename(dir,entry)); }
    catch (err) { if (err.code!=='ENOENT') log('warn','Could not remove unused image '+entry.id); }
  };
  let config;
  try {
    if (media.list.length) fs.mkdirSync(dir,{recursive:true});
    let activeId = '';
    for (const item of media.list) {
      const bytes = decode(item);
      if (typeof item.id!=='string' || !/^[a-f0-9]{12}$/.test(item.id) || picture(bytes)!==item.ext || typeof item.name!=='string')
        throw Error('Invalid still entry');
      const entry = {id:crypto.randomBytes(6).toString('hex'),ext:item.ext,name:item.name};
      const fd = fs.openSync(filename(dir,entry),'wx',0o600);
      staged.push(entry);
      try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      if (item.id===media.activeId) activeId=entry.id;
    }
    config=store.replaceConfiguration(show.settings,show.cameras,{list:staged,activeId},show.importId);
  } catch (err) {
    staged.forEach(discard);
    throw err;
  }
  old.list.forEach(discard);
  return config;
}

function macroTransfers(manager) {
  async function transfer(index,task) {
    if (manager.macroTransferActive) throw Error('A macro transfer is already in progress');
    const device = manager.atem;
    const snap = manager.snapshot();
    if (!snap.connected || !device?.state?.macro || !Number.isInteger(index) || index<0 ||
        index>=Math.min(100,device.state.info?.macroPool?.macroCount ?? 100))
      throw Error('Connect a switcher with the requested macro slot');
    if (snap.macroRecorder.isRecording || snap.macroPlayer.isRunning || snap.macroPlayer.isWaiting)
      throw Error('Stop macro playback and recording before transferring');
    let interrupted=false;
    const observe=state=>{ if (!state.connected || state.sessionId!==snap.sessionId || state.ip!==snap.ip || state.model!==snap.model) interrupted=true; };
    const check=()=>{
      const current=manager.snapshot();
      observe(current);
      if (interrupted || manager.atem!==device || current.macroRecorder.isRecording ||
          current.macroPlayer.isRunning || current.macroPlayer.isWaiting)
        throw Error('Switcher state changed during transfer. Check slot '+(index+1)+' before retrying.');
    };
    manager.on('state',observe);
    manager.macroTransferActive=true;
    try { return await task(device,device.state.macro.macroProperties[index],snap,check); }
    finally {
      manager.off('state',observe);
      manager.macroTransferActive=false;
    }
  }
  return {
    exportMacro: (index,session)=>transfer(index,async (a,slot,snap,check)=>{
      if (session!==undefined && session!==snap.sessionId) throw Error('ATEM connection changed. Restart the export.');
      if (!slot?.isUsed) throw Error('Macro slot is empty');
      const bytes = await a.downloadMacro(index);
      check();
      if (!bytes?.length || bytes.length>1024*1024) throw Error('Empty or oversized ATEM macro');
      return {index,name:slot.name || '',description:slot.description || '',model:snap.model,...encode(bytes)};
    }),
    restoreMacro: (item,target)=>transfer(item?.index,async (a,slot,snap,check)=>{
      if (!target || target.ip!==snap.ip || target.model!==snap.model || target.model!==item.model ||
          (target.sessionId!==undefined && target.sessionId!==snap.sessionId) ||
          target.occupied!==!!slot?.isUsed || (slot?.isUsed && target.name!==(slot.name || 'Macro '+(item.index+1))))
        throw Error('The switcher or slot differs from the confirmed target. Review it again.');
      if ([item.name,item.description].some(s=>typeof s!=='string'||Buffer.byteLength(s)>1024||s.includes('\0')))
        throw Error('Invalid macro metadata');
      const bytes = decode(item);
      if (bytes.length>1024*1024) throw Error('Oversized ATEM macro');
      await a.uploadMacro(item.index,item.name,bytes);
      check();
      await a.macroUpdateProperties({name:item.name,description:item.description},item.index);
      check();
      const saved=await a.downloadMacro(item.index);
      check();
      if (!bytes.equals(saved)) throw Error('Macro readback differs. Inspect slot '+(item.index+1)+' on the ATEM.');
      return {ok:true};
    })
  };
}
module.exports = {picture,exportStills,importConfiguration,macroTransfers};
