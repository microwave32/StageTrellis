'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {configuration}=require('../build/release-win');
const {verifyMap,compare}=require('../build/verify-installer');
test('installer checks reject damaged blocks, truncated maps and trailing bytes',()=>{
  const {blake2b}=require('@noble/hashes/blake2.js');
  const chunks=[Buffer.from('first'),Buffer.from('second')];
  const bytes=Buffer.concat(chunks);
  const file={offset:0,sizes:chunks.map(c=>c.length),
    checksums:chunks.map(c=>Buffer.from(blake2b(c,{dkLen:18})).toString('base64'))};
  const map={version:'2',files:[file]};
  assert.equal(verifyMap(bytes,map),2);
  assert.throws(()=>verifyMap(bytes.subarray(1),map),/mismatch/);
  assert.throws(()=>verifyMap(Buffer.concat([bytes,Buffer.from('extra')]),map),/whole installer/);
  assert.throws(()=>verifyMap(bytes.subarray(0,7),map),/Invalid block/);
  file.checksums[1]=file.checksums[0];
  assert.throws(()=>verifyMap(bytes,map),/mismatch at block 1/);
  file.checksums.pop();
  assert.throws(()=>verifyMap(bytes,map),assert.AssertionError);
});

test('installer checks compare nested files and reject missing, changed and extra files',t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'stage-compare-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const [a,b]=['source','payload'].map(name=>path.join(temp,name));
  for(const dir of [a,b])fs.mkdirSync(path.join(dir,'resources'),{recursive:true});
  const archive=dir=>path.join(dir,'resources','app.asar');
  fs.writeFileSync(archive(a),'ready');
  assert.throws(()=>compare(a,b),/Unexpected contents/);
  fs.writeFileSync(archive(b),'stale');
  assert.throws(()=>compare(a,b),/Payload differs/);
  fs.copyFileSync(archive(a),archive(b));
  assert.equal(compare(a,b),1);
  fs.writeFileSync(path.join(b,'extra'),'unexpected');
  assert.throws(()=>compare(a,b),/Unexpected contents/);
});
const {createUpdates,attachUpdates,isBusy}=require('../server/updates');
const release={url:'https://release.example.invalid/win/',publisher:'Stage Test'};
const env={STAGETRELLIS_UPDATE_URL:release.url,STAGETRELLIS_PUBLISHER:release.publisher,CSC_LINK:'test.pfx'};
test('installed NSIS updater parses a local release fixture and resolves the correct metadata URL',async t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const {NsisUpdater}=require('electron-updater');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-updater-'));
  const config=path.join(dir,'app-update.yml');
  fs.writeFileSync(config,'provider: generic\nurl: '+release.url+'\npublisherName:\n  - Stage Test\n');
  const driver=new NsisUpdater(null,{appUpdateConfigPath:config,userDataPath:dir,version:'0.8.0',isPackaged:true,whenReady:async()=>{}});
  driver.logger=null;
  driver._testOnlyOptions={platform:'win32'};
  let request;
  driver.httpExecutor={request:async options=>{
    request=options;
    return 'version: 0.9.0\nfiles:\n  - url: StageTrellis-0.9.0.exe\n    sha512: fixture\n';
  }};
  const updates=await createUpdates({release,platform:'win32',packaged:true,loadUpdater:()=>driver,busy:()=>false});
  t.after(()=>updates.stop());
  const state=await updates.action('check');
  assert.equal(state.phase,'available');
  assert.match(state.message,/0\.9\.0/);
  assert.equal(request.protocol,'https:');
  assert.equal(request.hostname,'release.example.invalid');
  assert.equal(request.path.split('?')[0],'/win/latest.yml');
  assert.equal(driver.autoDownload,false);
});
test('signed build requires an explicit HTTPS feed, publisher and certificate',()=>{
  for (const url of ['http://example.invalid/','https://user:pass@example.invalid/','https://example.invalid/a?token=1','file:///a/'])
    assert.throws(()=>configuration({...env,STAGETRELLIS_UPDATE_URL:url}),/HTTPS/);
  assert.throws(()=>configuration({...env,STAGETRELLIS_PUBLISHER:''}),/publisher/);
  assert.throws(()=>configuration({...env,CSC_LINK:''}),/certificate/);
  const c=configuration(env);
  assert.equal(c.forceCodeSigning,true);
  assert.equal(c.win.signtoolOptions.publisherName,release.publisher);
  assert.deepEqual(c.extraMetadata.stageRelease,release);
  assert.equal(c.publish[0].url,release.url);
  assert.ok(!JSON.stringify(c).includes(env.CSC_LINK));
});
async function setup(overrides={}) {
  const driver=new EventEmitter();
  const calls=[];
  const clock={
    setTimeout(fn,ms){this.first=fn;assert.equal(ms,60000);},
    setInterval(fn,ms){this.daily=fn;assert.equal(ms,86400000);},
    clearTimeout(){this.first=null;},clearInterval(){this.daily=null;}
  };
  driver.configOnDisk={value:Promise.resolve({provider:'generic',url:release.url,publisherName:[release.publisher]})};
  driver.checkForUpdates=async()=>{calls.push('check');return {isUpdateAvailable:true,updateInfo:{version:'1.0.0'}};};
  driver.downloadUpdate=async()=>{calls.push('download');return ['update.exe'];};
  driver.verifyUpdateCodeSignature=async(names,file)=>{calls.push([names,file]);return null;};
  driver.quitAndInstall=()=>calls.push('install');
  const settings={release,platform:'win32',packaged:true,loadUpdater:()=>driver,clock,busy:()=>false,confirm:async()=>true,...overrides};
  return {driver,calls,clock,...await createUpdates(settings)};
}
test('unsigned, developer and mismatched release builds never request updates',async()=>{
  for (const overrides of [{release:null},{packaged:false},{platform:'linux'},{release:{...release,publisher:'Other'}},{release:{...release,url:'https://wrong.invalid/'}}]) {
    const {action,clock,calls}=await setup(overrides);
    assert.equal((await action('check')).phase,'disabled');
    assert.equal(clock.first,undefined);
    assert.deepEqual(calls,[]);
  }
});
test('automatic checks skip production and never auto-install, concurrent requests are serialized',async()=>{
  let busy=true;
  const {driver,action,calls,clock,stop}=await setup({busy:()=>busy});
  assert.equal(driver.autoDownload,false);
  assert.equal(driver.autoInstallOnAppQuit,false);
  assert.equal(driver.disableWebInstaller,true);
  clock.first();
  assert.deepEqual(calls,[]);
  busy=false;
  clock.daily();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await action('status')).phase,'available');
  await Promise.all([action('download'),action('download')]);
  assert.deepEqual(calls,['check','download']);
  await Promise.all([action('install'),action('install')]);
  assert.deepEqual(calls,['check','download',[[release.publisher],'update.exe'],'install']);
  stop();
  assert.ok(!clock.first && !clock.daily);
});
test('cancellation, production starting during confirmation, and failed publisher checks prevent installation',async()=>{
  let busy=false,confirm=()=>false;
  const {action,calls,driver}=await setup({busy:()=>busy,confirm:()=>confirm()});
  await action('check');
  busy=true;
  assert.equal((await action('download')).phase,'available');
  busy=false;
  await action('download');
  await action('install');
  confirm=()=>{busy=true;return true;};
  assert.equal((await action('install')).phase,'ready');
  busy=false;confirm=()=>true;
  driver.verifyUpdateCodeSignature=async()=> 'invalid';
  assert.equal((await action('install')).phase,'error');
  assert.ok(!calls.includes('install'));
});
test('failed downloads can be retried without leaking diagnostic details',async()=>{
  const {action,driver}=await setup();
  await action('check');
  driver.downloadUpdate=async()=>{throw Error('private details');};
  const failed=await action('download');
  assert.equal(failed.phase,'error');
  assert.doesNotMatch(failed.message,/private/);
  driver.checkForUpdates=async()=>({isUpdateAvailable:false});
  assert.equal((await action('check')).phase,'current');
});
test('busy switcher state and IPC origin guards',()=>{
  const busy=s=>isBusy({snapshot:()=>s});
  assert.equal(busy({streaming:{state:1},recording:{state:0}}),false);
  for(const s of [{streaming:{state:4}},{recording:{state:1}},{me:{inTransition:true}},{macroRecorder:{isRecording:true}},{dsk:[{inTransition:true}]}])
    assert.equal(busy(s),true);
  let handler;
  const origin='http://127.0.0.1:3030',frame={url:origin+'/'},sender={mainFrame:frame};
  attachUpdates({handle:(_,fn)=>{handler=fn;}},{action:k=>k},()=>({webContents:sender}),origin);
  assert.equal(handler({sender,senderFrame:frame},'status'),'status');
  assert.throws(()=>handler({sender,senderFrame:{...frame}}),/Main desktop/);
  frame.url=origin+'0/';
  assert.throws(()=>handler({sender,senderFrame:frame}),/Main desktop/);
});
