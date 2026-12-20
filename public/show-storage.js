'use strict';
(function () {
  const Hub = window.Hub;
  const database = 'stageTrellis.pendingShow';
  const lockName = 'stageTrellis.importShow';
  function requireReload(message) {
    Hub.setLocked(true);
    const note=document.querySelector('.lock-note');
    if (note) note.replaceChildren(message+' ',Hub.h('button',{type:'button',class:'btn small',onclick:()=>location.reload()},'Reload'));
    const unlock=document.querySelector('.lock-btn');
    if (unlock) unlock.disabled=true;
    throw Error(message);
  }

  // Keep the prepared browser settings separate from the active show. A reload
  // may finish the write only when the server committed the same import ID.
  function journal(action) {
    return new Promise((resolve,reject)=>{
      const open = indexedDB.open(database,1);
      open.onupgradeneeded=()=>open.result.createObjectStore('imports');
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{
        const db=open.result;
        try {
          const tx=db.transaction('imports','readwrite',{durability:'strict'});
          const request=action(tx.objectStore('imports'));
          tx.oncomplete=()=>resolve(request.result);
          tx.onabort=()=>reject(tx.error || Error('Could not save pending show.'));
        } catch(error) { reject(error); }
        finally { db.close(); }
      };
    });
  }

  const probeKey='stageTrellis.showSpaceCheck';
  function checkSpace(entries) {
    // Exercise browser quota without temporarily replacing live control data.
    let growth=0;
    try {
      for (const [key,value] of entries) {
        const prior=localStorage.getItem(key);
        growth+=value.length+(prior===null ? key.length : -prior.length);
      }
      localStorage.setItem(probeKey,' '.repeat(Math.max(0,growth)));
      localStorage.removeItem(probeKey);
    } catch {
      throw Error('Browser storage could not save the show. Check available space and storage permissions.');
    }
  }

  function apply(entries) {
    const changes=[...entries].map(([key,value])=>{
      const before=localStorage.getItem(key);
      return {key,value,before,growth:value.length+(before===null ? key.length : -before.length)};
    }).filter(item=>item.value!==item.before).sort((a,b)=>a.growth-b.growth);
    let written=0;
    try {
      for (const {key,value} of changes) {
        localStorage.setItem(key,value);
        written++;
      }
    } catch {
      while (written) {
        const {key,before}=changes[--written];
        if (before===null) localStorage.removeItem(key);
        else localStorage.setItem(key,before);
      }
      throw Error('Check browser storage space and reload to finish importing the saved show.');
    }
  }

  Hub.commitShow = async (show,entries,signal) => {
    if (!navigator.locks || !window.indexedDB) throw Error('Show import needs browser storage and a local or HTTPS connection.');
    return navigator.locks.request(lockName,{ifAvailable:true},async lock=>{
      if (!lock) throw Error('A show is already being imported.');
      signal.throwIfAborted();
      checkSpace(entries);
      const importId=crypto.randomUUID().replaceAll('-','');
      await journal(store=>store.put({importId,entries},'pending'));
      const discard=()=>journal(store=>store.delete('pending'));
      if (signal.aborted) { await discard(); signal.throwIfAborted(); }
      let result;
      try {
        result=await window.hub.importShow({...show,importId});
      } catch {
        // The HTTP response can be lost after the server has saved the show.
        requireReload('Import confirmation lost. Reconnect and reload to check which show was saved.');
      }
      if (!result.ok) {
        await discard();
        throw Error(result.error);
      }
      try {
        apply(entries);
        await discard();
      } catch {
        requireReload('Show saved on the server. Check browser storage and reload to finish the import.');
      }
    });
  };

  Hub.resumeShow = async id => {
    try { localStorage.removeItem(probeKey); } catch { /* Storage can be disabled. */ }
    if (!id || !navigator.locks) return false;
    return navigator.locks.request(lockName,async()=>{
      const pending=await journal(store=>store.get('pending'));
      if (pending?.importId!==id) return false;
      apply(pending.entries);
      await journal(store=>store.delete('pending'));
      return true;
    });
  };
  Hub.clearPendingShow=()=>indexedDB.deleteDatabase(database);
})();
