'use strict';
const {app,BrowserWindow}=require('electron');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {startDesktop}=require('../server/desktop-origin');
const {FakeAtem}=require('../test/helpers/fake-atem');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-guide-'));
const out=path.resolve(__dirname,'../guide');
app.setPath('userData',dir);
app.commandLine.appendSwitch('force-device-scale-factor','1');
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});

// Synthetic rehearsal slates. No device access or production data is required.
function studio() {
  window.confirm=message=>message.startsWith('Restore the previous switcher settings?');
  navigator.mediaDevices.getUserMedia=async constraints=>{
    const i=Number(constraints.video.deviceId.exact.slice(-1))-1;
    const canvas=document.createElement('canvas');
    canvas.width=960;canvas.height=540;
    const g=canvas.getContext('2d');
    const [top,bottom,rock,ink,title]=[
      ['#4858aa','#ffae76','#302b67','#17193b','Welcome'],
      ['#006b85','#a4f2d1','#12677b','#0b3040','Worship'],
      ['#9f383f','#ffce7d','#8b3147','#441e38','Message'],
      ['#393a86','#d792f6','#583587','#211a4e','Together']
    ][i];
    const gradient=g.createLinearGradient(0,0,0,460);
    gradient.addColorStop(0,top);gradient.addColorStop(1,bottom);
    g.fillStyle=gradient;g.fillRect(0,0,960,540);
    g.fillStyle='#fff3c6';g.beginPath();g.arc(740-i*100,210+i*21,95,0,Math.PI*2);g.fill();
    for(let j=0;j<5;j++){
      g.fillStyle=j<3?rock:ink;g.globalAlpha=.32+.17*j;
      g.beginPath();g.moveTo(0,540);
      for(let x=0;x<=960;x+=4) g.lineTo(x,310+j*38+48*Math.sin(x/130+i+j)+15*Math.sin(x/53+j)+5*Math.cos(x/13));
      g.lineTo(960,540);g.fill();
    }
    g.globalAlpha=1;g.fillStyle='#fff';g.font='600 23px Segoe UI';g.fillText('S U N D A Y    /    0'+(i+1),62,103);
    g.font='bold 108px Georgia';g.fillText(title,55,226);
    const stream=canvas.captureStream(10);
    const draw=setInterval(()=>{g.fillStyle=ink;g.fillRect(0,539,960,1);},100);
    stream.getVideoTracks()[0].addEventListener('ended',()=>clearInterval(draw));
    return stream;
  };
  const names=['Welcome','Worship','Message','Together'];
  Hub.cams.set(names.map((name,i)=>({name,id:'source-'+i,deviceId:'demo'+(i+1),atemInput:i+1,ptz:{type:'none'}})));
  Hub.virtual.setInputs(names.map((name,i)=>({id:i+1,shortName:name,longName:name})));
  window.selectTarget=selector=>selector.startsWith('!')?
    [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===selector.slice(1)):document.querySelector(selector);
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;z-index:1000000;border:4px solid #ffc73b;box-shadow:0 0 0 2px #000b,0 0 20px #ffbc2266;border-radius:11px;pointer-events:none';
  overlay.hidden=true;
  document.body.append(overlay);
  window.highlight=selector=>{
    overlay.hidden=!selector;
    if(!selector) return;
    const element=selectTarget(selector);
    if(!element) throw Error('Missing '+selector);
    if(element.getBoundingClientRect().bottom>innerHeight-90 || element.getBoundingClientRect().top<0) element.scrollIntoView({block:'center'});
    const {x,y,width,height}=element.getBoundingClientRect();
    if (!width || !height || x<0 || y<0 || y+height>innerHeight+1) throw Error('Not visible '+selector);
    Object.assign(overlay.style,{left:x-4+'px',top:y-4+'px',width:width+8+'px',height:height+8+'px'});
  };
}

async function record(){
  fs.mkdirSync(out,{recursive:true});
  const service=await startDesktop(dir,{dataFile:path.join(dir,'demo.json'),AtemClass:FakeAtem,autoConnect:false});
  service.store.set('multiview','mode','cameras');
  const preview=process.argv.includes('--multiview-preview');
  if(preview) service.store.set('multiview','programSide','right');
  const win=new BrowserWindow({show:false,useContentSize:true,width:1440,height:810,webPreferences:{sandbox:true,backgroundThrottling:false}});
  const wc=win.webContents,js=code=>wc.executeJavaScript(code);
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const wait=async condition=>{
    for(let n=0;n<100;n++){if(await js(condition))return;await pause(80);}
    throw Error('Missing state '+condition);
  };
  const url='http://127.0.0.1:'+service.server.address().port;
  let encoder,done,part,steps;
  async function shot(){return (await wc.capturePage()).toPNG();}
  async function settled(){
    await wc.capturePage();
    await pause(150);
    await wc.capturePage();
    await pause(110);
    return shot();
  }
  function start(id){
    part=id;steps=[];
    encoder=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-framerate','10','-vcodec','png','-i','pipe:0','-an','-c:v','libx264','-preset','veryfast','-crf','17','-threads','4','-pix_fmt','yuv420p','-movflags','+faststart',path.join(out,id+'.mp4')],{windowsHide:true,stdio:['pipe','ignore','inherit']});
    done=once(encoder,'close');
  }
  async function finish(){
    encoder.stdin.end();
    if((await done)[0]!==0) throw Error('Video encoding failed');
    fs.writeFileSync(path.join(out,part+'.txt'),steps.join('\n\n')+'\n');
    encoder=null;
  }
  async function write(frame,count){
    for(let n=0;n<count;n++) if (!encoder.stdin.write(frame)) await once(encoder.stdin,'drain');
  }
  async function step(text,target,click=false,verify='',motion=false){
    console.log(part,text);
    steps.push(steps.length+1+'. '+text);
    await js('highlight('+JSON.stringify(target)+');document.querySelector("#caption").textContent='+JSON.stringify(text));
    await pause(120);
    const frame=await settled();
    if (steps.length===(part==='switching'?1:5)) fs.writeFileSync(path.join(out,part+'.png'),frame);
    await write(frame,30);
    if(click) await js('selectTarget('+JSON.stringify(target)+').click();highlight(null)');
    if(motion){
      const begin=Date.now();
      for(let i=0;i<10;i++){
        await pause(Math.max(0,begin+i*100-Date.now()));
        await write(await shot(),1);
      }
    }
    if(verify) await wait(verify);
    await pause(230);
    await write(await settled(),15);
  }
  try{
    await win.loadURL(url);
    await js("sessionStorage.setItem('stageTrellis.termsAcceptance',JSON.stringify({version:'1',acceptedAt:new Date().toISOString()}));localStorage.setItem('stageTrellis.welcomeHidden','1');localStorage.setItem('stageTrellis.workspace.v1',JSON.stringify({layout:'operator',width:57}))");
    await win.loadURL(url);
    await wait("!!document.querySelector('.desk-nav')");
    await js('('+studio.toString()+')()');
    await wait("Array.from(document.querySelectorAll('.cmv-box video')).filter(v=>v.videoWidth>0).length>=6");
    await pause(400);
    if(preview){
      await js("const layout=document.querySelector('.desk-nav select');layout.value='multiview';layout.dispatchEvent(new Event('change'))");
      for(const [width,height] of [[1440,900],[1024,768],[820,1024],[390,844]]){
        win.setContentSize(width,height);
        const file=path.join(dir,width+'.png');
        fs.writeFileSync(file,await settled());
        if (width===1024) {
          await js("document.querySelector('.nav-toggle').click()");
          fs.writeFileSync(path.join(dir,'compact.png'),await settled());
          await js("document.querySelector('.nav-toggle').click()");
        }
        console.log(file,await js("JSON.stringify([innerHeight,document.querySelector('.transition .btn.big').getBoundingClientRect().bottom,document.documentElement.scrollWidth])"));
      }
      return;
    }
    fs.writeFileSync(path.join(out,'desk.png'),await settled());
    win.setContentSize(1440,900);
    await js(`const caption=document.createElement('div');caption.id='caption';
      caption.style.cssText='position:fixed;inset:auto 0 0;z-index:2000000;height:84px;display:grid;place-items:center;color:white;background:#061325;font:600 26px Segoe UI;border-top:4px solid #169bff;text-align:center';
      document.body.append(caption)`);
    start('switching');
    await step('Program is live. Here it shows the Welcome slide.','.cmv-box.big');
    await step('Choose Message on the Preview row. Program stays on Welcome.','[aria-label="Preview Message"]',true,'Hub.currentSnap().me.preview===3');
    await step('Check the green Preview window before switching.','.cmv-box.big:nth-child(2)');
    await step('Press Cut to put Message on Program immediately.','!Cut',true,'Hub.currentSnap().me.program===3');
    await step('Select Worship for the next shot.','[aria-label="Preview Worship"]',true,'Hub.currentSnap().me.preview===2');
    await step('Choose Mix for a dissolve.','!Mix',true);
    await js('highlight(null);window.scrollTo(0,0)');
    await pause(120);
    await step('Press Auto. Watch the Program window change over one second.','!Auto',true,'Hub.currentSnap().me.program===2',true);
    await step('Confirm Worship is on air. Message is now in Preview.','.onair');
    await finish();
    await js('highlight(null);window.scrollTo(0,0)');
    start('rundown');
    await step('Open Rundown to plan the order of your service.','[title="Rundown"]',true,"!!document.querySelector('.rundown-list')");
    const cue=async(name,id)=>js(`document.querySelector('[aria-label="Rundown item name"]').value='${name}';document.querySelector('[aria-label="Rundown input or scene"]').value='input:${id}'`);
    await cue('Opening',1);
    await step('Name the first cue Opening and choose input 1, Welcome.','[aria-label="Rundown input or scene"]');
    await step('Add the item. The first cue is marked Next.','!Add rundown item',true,"document.querySelectorAll('.rundown-list li').length===1");
    await cue('Sermon',3);
    await step('Add a second cue for the sermon using input 3, Message.','!Add rundown item',true,"document.querySelectorAll('.rundown-list li').length===2");
    await step('Check the order. Select changes which cue will run next.','.rundown-list');
    await step('Next takes Opening to Program. Use it only when ready to switch.','!Next — take to Program',true,"document.querySelector('.cue-footer p').textContent==='Completed Opening'",true);
    await step('Check that Sermon is next and Opening appears in the history.','.rundown-list li.current');
    await step('Confirm Undo to restore the previous setup. Viewers still saw the first take.','!Undo last cue',true,'Hub.currentSnap().me.program===2',true);
    await finish();
  } finally {
    if(encoder)encoder.stdin.end();
    win.destroy();
    await service.close();
  }
}
app.whenReady().then(record).then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});
