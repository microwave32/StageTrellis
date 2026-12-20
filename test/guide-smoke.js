'use strict';
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const root=path.resolve(__dirname,'../guide');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-web-'));
app.setPath('userData',dir);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor','1');
app.on('window-all-closed',()=>{});
async function check(){
  const win=new BrowserWindow({show:false,useContentSize:true,width:1440,height:960,webPreferences:{sandbox:true,backgroundThrottling:false}});
  const wc=win.webContents;
  const js=s=>wc.executeJavaScript(s);
  const errors=[];
  wc.on('console-message',d=>{if(d.level==='error')errors.push(d.message);});
  wc.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(d,cb)=>{errors.push(d.url);cb({cancel:true});});
  try {
    await win.loadFile(path.join(root,'index.html'));
    for(const link of await js("Array.from(document.querySelectorAll('[src],[href]'),el=>el.getAttribute('src')||el.getAttribute('href'))")){
      if(link.startsWith('#'))assert.ok(await js('!!document.getElementById('+JSON.stringify(link.slice(1))+')'),link);
      else assert.ok(fs.existsSync(path.join(root,link)),link);
    }
    assert.equal(await js("Array.from(document.images).every(i=>i.naturalWidth>0)"),true);
    for(const width of [1440,820,390,320]){
      win.setContentSize(width,960);
      await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(1))))');
      assert.equal(await js("document.documentElement.scrollWidth<=innerWidth"),true,'overflow at '+width);
      await wc.capturePage();
      fs.writeFileSync(path.join(dir,width+'.png'),(await wc.capturePage()).toPNG());
    }
    console.log('Rendered guide',dir);
    assert.equal(await js("document.querySelectorAll('details').length"),12);
    for (const query of ['guest tablet','monitor only']) {
      await js("search.value="+JSON.stringify(query)+";search.dispatchEvent(new Event('input'))");
      assert.equal(await js("document.querySelectorAll('details[open]:not([hidden])').length"),1,query);
    }
    assert.equal(await js(`search.value='exposure';search.dispatchEvent(new Event('input'));document.querySelectorAll('details[open]').length`),1);
    assert.equal(await js("search.value='no-match';search.dispatchEvent(new Event('input'));document.querySelectorAll('details:not([hidden])').length"),0);
    await js("document.querySelectorAll('.checks input').forEach(e=>e.click())");
    assert.equal(await js("document.querySelector('#progress').textContent"),'6 of 6 checked');
    const pdf=await wc.printToPDF({});
    assert.ok(pdf.length>1000);
    await js("document.querySelector('#reset').click()");
    assert.equal(await js("document.querySelectorAll(':checked').length"),0);
    for(let i=0;i<2;i++){
      const stats=await js(`(async()=>{
        const v=document.querySelectorAll('video')[${i}];
        v.muted=true;
        await v.play();
        for(const time of [1,12,v.duration-1]){
          await new Promise((resolve,reject)=>{
            const limit=setTimeout(()=>reject(Error('Seek timeout')),5000);
            v.onseeked=()=>{clearTimeout(limit);resolve();};
            v.currentTime=time;
          });
        }
        v.pause();
        return [v.videoWidth,v.videoHeight,Math.round(v.duration)];
      })()`);
      assert.deepEqual(stats,[1440,900,37+i]);
      console.log('Playback passed',stats);
    }
    assert.deepEqual(errors,[]);
  } finally {win.destroy();}
}
app.whenReady().then(check).then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});
