'use strict';

function releaseSettings(url,publisher) {
  let feed;
  try { feed=new URL(url); } catch { throw Error('Set STAGETRELLIS_UPDATE_URL to the HTTPS release directory.'); }
  if (feed.protocol!=='https:' || feed.username || feed.password || feed.search || feed.hash || !feed.pathname.endsWith('/'))
    throw Error('Use an HTTPS directory ending in / without credentials, parameters or fragments.');
  if (typeof publisher!=='string' || !publisher.trim() || /[\r\n]/.test(publisher))
    throw Error('Set STAGETRELLIS_PUBLISHER to the certificate publisher name.');
  return {url:feed.href,publisher:publisher.trim()};
}

function isBusy(manager) {
  const s=manager.snapshot();
  return !!(manager.macroTransferActive || manager._titlePending || s.me?.inTransition || s.me?.ftbInTransition ||
    s.dsk?.some(k=>k.inTransition) || s.macroRecorder?.isRecording || s.macroPlayer?.isRunning || s.macroPlayer?.isWaiting ||
    (s.streaming && s.streaming.state!==1) || (s.recording && s.recording.state!==0));
}

async function createUpdates({release,loadUpdater,busy,confirm,platform,packaged,clock=globalThis,notify=()=>{}}) {
  let state={phase:'disabled',message:'Automatic updates are unavailable in this build.'};
  let updater,version,first,daily,installer,closed=false;
  const status=()=>({...state});
  const set=(phase,message)=>{state={phase,message};notify(status());return status();};
  const failure=()=>set('error','Update failed. Check the connection and release configuration, then try again.');
  const stop=()=>{ closed=true;clock.clearTimeout(first);clock.clearInterval(daily); };
  const disabled={action:status,stop};
  if (!packaged || platform!=='win32' || !release) return disabled;
  try {
    const settings=releaseSettings(release.url,release.publisher);
    updater=loadUpdater();
    const config=await updater.configOnDisk.value;
    const names=[config.publisherName].flat();
    if (config.provider!=='generic' || config.url!==settings.url || names.length!==1 || names[0]!==settings.publisher)
      throw Error('Release configuration mismatch');
  } catch {
    set('disabled','Update configuration could not be verified. Contact the release manager.');
    return disabled;
  }
  updater.autoDownload=false;
  updater.disableWebInstaller=true;
  updater.autoInstallOnAppQuit=false;
  updater.allowPrerelease=false;
  updater.allowDowngrade=false;
  updater.on('error',failure);
  updater.on('download-progress',p=>{
    if (state.phase==='downloading') set('downloading','Downloading '+version+' · '+Math.round(p.percent)+'%');
  });
  set('idle','Automatic checks enabled. Downloads and installation require your approval.');
  let pending=false;
  async function action(kind) {
    if (closed || pending || kind==='status' || state.phase==='installing') return status();
    pending=true;
    try {
      if (kind==='check' && !['ready','available'].includes(state.phase)) {
        set('checking','Checking for a newer release…');
        const result=await updater.checkForUpdates();
        if (!result) return failure();
        if (!result.isUpdateAvailable) return set('current','StageTrellis is up to date.');
        version=result.updateInfo.version;
        return set('available','StageTrellis '+version+' is available.');
      }
      if (kind==='download' && state.phase==='available') {
        if (busy()) return set('available','Wait for production activity to finish before downloading.');
        set('downloading','Downloading '+version+'…');
        const paths=await updater.downloadUpdate();
        if (paths?.length!==1 || !/\.exe$/i.test(paths[0]) || state.phase==='error') return failure();
        installer=paths[0];
        return set('ready','Version '+version+' is ready. Save your show before restarting.');
      }
      if (kind==='install' && state.phase==='ready') {
        if (busy()) return set('ready','Wait for production activity to finish before restarting.');
        if (!await confirm(version) || closed || state.phase!=='ready') return status();
        if (await updater.verifyUpdateCodeSignature([release.publisher],installer)!==null)
          return set('error','Publisher verification failed. Installation cancelled.');
        if (closed || state.phase!=='ready') return status();
        if (busy()) return set('ready','Installation cancelled because production activity started.');
        set('installing','Restarting to install '+version+'…');
        updater.quitAndInstall();
      }
      return status();
    } catch { return failure(); }
    finally {pending=false;}
  }
  const check=()=>{if(!closed && !busy()) void action('check');};
  first=clock.setTimeout(check,60000);
  daily=clock.setInterval(check,86400000);
  return {action,stop};
}
function attachUpdates(ipcMain,updates,main,origin) {
  ipcMain.handle('stage:update',(event,action)=>{
    if (event.sender!==main()?.webContents || event.senderFrame!==event.sender.mainFrame ||
        !event.senderFrame?.url.startsWith(origin+'/')) throw Error('Main desktop window required');
    return updates.action(action);
  });
}
module.exports={releaseSettings,createUpdates,isBusy,attachUpdates};
