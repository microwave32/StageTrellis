'use strict';
const {contextBridge,ipcRenderer}=require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('stageUpdates',{
  subscribe:callback=>{
    const listen=(_,state)=>callback(state);
    ipcRenderer.on('stage:update-status',listen);
    return ()=>ipcRenderer.removeListener('stage:update-status',listen);
  },
  status:()=>ipcRenderer.invoke('stage:update','status'),
  check:()=>ipcRenderer.invoke('stage:update','check'),
  download:()=>ipcRenderer.invoke('stage:update','download'),
  install:()=>ipcRenderer.invoke('stage:update','install')
});
