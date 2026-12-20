'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {setTimeout:pause} = require('node:timers/promises');
const assert = require('node:assert/strict');
const manifest = require('../package.json');
const {verifyDelivery} = require('../build/native-packages');

async function check(executable, entry = []) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(),'stage-launch-'));
  const profile = path.join(work,'profile');
  const data = path.join(work,'settings.json');
  const marker = randomUUID();
  fs.mkdirSync(profile);
  fs.writeFileSync(data,JSON.stringify({
    settings:{connection:{autoConnect:false,atemIp:'192.0.2.1'}},
    cameras:[{id:marker,name:'Isolated startup test',ptz:{type:'none'}}]
  }));
  let savedPort;
  const env={...process.env,STAGETRELLIS_DATA:data};
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.platform!=='win32') {
    // Keep caches, launch preferences and the test profile out of the user's home.
    if (process.platform==='linux' && !env.XAUTHORITY) env.XAUTHORITY=path.join(os.homedir(),'.Xauthority');
    env.HOME=work;
    env.XDG_CONFIG_HOME=path.join(work,'config');
    env.XDG_CACHE_HOME=path.join(work,'cache');
    env.XDG_DATA_HOME=path.join(work,'data');
    delete env.APPDIR;
    delete env.APPIMAGE;
  }
  async function launch(first, recovery=false) {
    const child = spawn(executable,[...entry,'--user-data-dir='+profile,'--disable-gpu'],{
      cwd:work,windowsHide:true,stdio:'ignore',
      env
    });
    let failed;
    child.once('error',err=>{failed=err;});
    const exited = new Promise(resolve=>child.once('close',resolve));
    try {
      const portFile=path.join(profile,'stage-port');
      for(let i=0;i<200;i++) {
        if(failed) throw failed;
        assert.equal(child.exitCode,null,'Packaged app exited before startup');
        if(fs.existsSync(portFile) && fs.readFileSync(portFile,'utf8').trim()) break;
        await pause(100);
      }
      const port=Number(fs.readFileSync(portFile,'utf8'));
      assert.ok(Number.isInteger(port) && port>=1024 && port<=65535);
      if(first) savedPort=port;
      else assert.equal(port,savedPort,'Profile origin changed on restart');
      const origin='http://127.0.0.1:'+port;
      async function rpc(method,...args) {
        const res=await fetch(origin+'/rpc',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
          headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify({method,args})});
        assert.equal(res.status,200);
        const reply=await res.json();
        assert.ok(reply.ok,reply.error);
        return reply.result;
      }
      // A saved port can exist before the second process starts listening.
      let boot;
      for (let i=0;i<100;i++) {
        if(failed) throw failed;
        assert.equal(child.exitCode,null);
        try { boot=await rpc('bootstrap'); break; }
        catch(err) { if(err.cause?.code!=='ECONNREFUSED') throw err; }
        await pause(100);
      }
      // Never change settings or request quit until the temporary profile is identified.
      assert.equal(boot?.cameras?.[0]?.id,marker,'Unexpected local service');
      assert.equal(boot.version,manifest.version);
      assert.equal(boot.settings.connection.autoConnect,false);
      assert.equal(boot.snapshot.connected,false);
      assert.equal(boot.settings.appearance.theme,first?'dark':'night');
      if(recovery) assert.match(boot.recoveryMessage,/Recovered settings/);
      else assert.equal(boot.recoveryMessage,'');
      const page=await fetch(origin+'/',{redirect:'error',signal:AbortSignal.timeout(5000)});
      assert.equal(page.status,200);
      assert.match(await page.text(),/terms-gate\.js/);
      if(first) assert.equal((await rpc('setSetting','appearance','theme','night')).ok,true);
      assert.equal((await rpc('quit')).ok,true);
      for(let n=0;n<100 && child.exitCode===null;n++) await pause(100);
      assert.equal(child.exitCode,0,'Packaged app did not exit cleanly');
      await exited;
      console.log(recovery?'Packaged executable recovered the damaged profile and quit':
        first?'Packaged executable saved settings and quit':'Packaged executable restored theme and local origin and quit');
    } finally {
      if(child.pid && child.exitCode===null && child.signalCode===null) child.kill();
      await exited;
    }
  }
  try {
    await launch(true);
    await launch(false);
    const damaged='{"settings":';
    fs.writeFileSync(data,damaged);
    await launch(false,true);
    assert.equal(fs.readFileSync(data+'.damaged','utf8'),damaged);
    assert.equal(JSON.parse(fs.readFileSync(data,'utf8')).settings.appearance.theme,'night');
  }
  finally {
    if(path.dirname(work)===path.resolve(os.tmpdir()) && path.basename(work).startsWith('stage-launch-'))
      fs.rmSync(work,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  }
}

async function main() {
  const release=path.resolve(__dirname,'../release');
  if (process.argv[2]==='--portable') {
    const archive=path.resolve(process.argv[3]);
    const bundled = !!process.versions.electron;
    // Electron exposes .asar as a directory, while a standalone Node process sees a file.
    if (bundled) assert.ok(fs.statSync(path.join(archive,'desktop.js')).isFile());
    else assert.ok(fs.statSync(archive).isFile());
    if (bundled && process.platform==='darwin') assert.equal(process.arch,'arm64','Expected Apple Silicon');
    await check(bundled ? process.execPath : require('electron'),[archive]);
    console.log('Portable startup checks passed on',process.platform,process.arch);
    return;
  }
  if (process.platform==='win32') {
    const payload=process.argv[2] || path.join(release,'win-unpacked');
    return check(path.join(payload,manifest.build.productName+'.exe'));
  }
  return verifyDelivery({platform:process.platform,arch:process.arch,release,launch:check});
}
if (require.main===module) main().catch(err=>{console.error(err);process.exitCode=1;});
