'use strict';
const { app, BrowserWindow, session, dialog, ipcMain } = require('electron');
const { createUpdates, isBusy, attachUpdates } = require('./server/updates');
const path=require('node:path');
const { startDesktop } = require('./server/desktop-origin');
const { attachPermissions } = require('./server/desktop-permissions');

let service;
let updates;
let windowRef;
let shuttingDown = false;
const safety=require('./server/desktop-safety').desktopSafety({
  service:()=>service,main:()=>windowRef,stopping:()=>shuttingDown,
  ask:(window,options)=>window ? dialog.showMessageBox(window,options) : dialog.showMessageBox(options),
  report:error=>dialog.showErrorBox('StageTrellis desktop',error.message)
});

function createWindow(url) {
  windowRef = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0a0d12',
    title: 'StageTrellis',
    webPreferences: {
      preload:path.join(__dirname,'server','update-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  safety.watch(windowRef,url);
  windowRef.loadURL(url);
  windowRef.on('closed', () => { windowRef = null; });
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  updates?.stop();
  try { if (service) await service.close(); } finally { app.quit(); }
}

if (!app.requestSingleInstanceLock()) app.exit(0);
function showDesk() {
  if (shuttingDown) return;
  if (!windowRef && service?.server.listening) createWindow('http://127.0.0.1:' + service.server.address().port);
  if (windowRef?.isMinimized()) windowRef.restore();
  windowRef?.focus();
}
app.on('second-instance',showDesk);
app.whenReady().then(async () => {
  service = await startDesktop(app.getPath('userData'), { onQuit:shutdown });
  const origin = 'http://127.0.0.1:' + service.server.address().port;
  attachPermissions(session.defaultSession,origin,()=>windowRef);
  updates=await createUpdates({
    release:require('./package.json').stageRelease, platform:process.platform, packaged:app.isPackaged,
    loadUpdater:()=>require('electron-updater').autoUpdater,
    notify:state=>{
      const contents=windowRef?.webContents;
      if (contents && !contents.isDestroyed() && contents.getURL().startsWith(origin+'/'))
        contents.send('stage:update-status',state);
    },
    busy:()=>shuttingDown || isBusy(service.atem),
    confirm:async version=>(await dialog.showMessageBox(windowRef,{
      type:'warning',buttons:['Cancel','Restart and install'],defaultId:0,cancelId:0,
      message:'Close StageTrellis and install '+version+'?',
      detail:'Confirm the show has ended and your work is saved. All control windows will close.'
    })).response===1
  });
  attachUpdates(ipcMain,updates,()=>windowRef,origin);
  createWindow(origin);
}).catch(err => {
  dialog.showErrorBox('StageTrellis could not start', err.code === 'EADDRINUSE'
    ? 'Another program is using StageTrellis port ' + err.port + '. Close it and restart StageTrellis to reopen your saved workspace.'
    : err.message);
  app.exit(1);
});

app.on('activate',showDesk);
app.on('before-quit', (event) => {
  if (shuttingDown) return;
  event.preventDefault();
  safety.guard(event,shutdown);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') shutdown(); });

