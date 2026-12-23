'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { SCHEMA,allDefaults }=require('../server/settings');

function support() {
  const settings=allDefaults();
  settings.connection.atemIp='192.0.2.8';
  settings.multiview.captureDeviceId='private-capture';
  settings.connection.extra={secret:'private-field'};
  const logs=[
    'Connecting to 192.0.2.8 and desk.local:3000',
    'Camera private-usb unavailable. Capture private-capture busy.',
    'Camera rtsp://user:private-pass@studio.example/live',
    'Authorization: Basic private-basic',
    'Cookie: hubrole=controller; hubkey=private-cookie',
    'Bearer private-bearer',
    'STAGETRELLIS_PASSWORD_MIXER=private-login',
    'HUB_KEY=private-login',
    'cameraPassword="private phrase"',
    'Missing input 3'
  ].map((message,time)=>({time,level:'warn',message,meta:'private-metadata'}));
  logs.push({level:'warning',message:{credentials:'private-object'}});
  const Hub={
    h:()=>({click(){},remove(){}}),
    schema:SCHEMA,settings,logs,
    cams:{list:()=>[{name:'Wide',deviceId:'private-usb',ptz:{type:'visca-sony',ip:'192.0.2.9'}}]},
    cameraStatus:()=> 'Live',
    isVirtual:()=>false,
    currentSnap:()=>({model:'ATEM Mini',connected:true,sessionId:'private-session',protocolVersion:'2.31',error:'Lost 192.0.2.9'}),
    sampleServer:async()=>({cpu:5.1,memoryMb:55,roundTripMs:3,metadata:'private-data'}),
    captureStats:()=>({dropped:7,total:150,t:Date.now(),info:'1280x720 @ 30 fps'})
  };
  let blob;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/pro.js'),'utf8'),{
    window:{Hub,addEventListener(){}},document:{addEventListener(){},body:{append(){}}},
    screen:{width:1440,height:900},navigator:{userAgent:'Test browser'},Blob,AbortController,
    URL:{createObjectURL:data=>{blob=data;return 'blob:example';},revokeObjectURL(){}},setTimeout(){}
  });
  return {Hub,async download(text){await Hub.downloadSupport(text);return blob.text();}};
}

test('support download excludes identifiers, credentials and device addresses, preserving diagnostics',async()=>{
  const {Hub,download}=support();
  const original=JSON.stringify([Hub.settings,Hub.logs]);
  const text=await download();
  assert.doesNotMatch(text,/private|192\.0\.2|desk\.local|studio\.example|cameraPassword|hubkey/i);
  assert.equal(JSON.stringify([Hub.settings,Hub.logs]),original);
  const report=JSON.parse(text);
  assert.equal(report.settings.connection.autoConnect,true);
  assert.equal(report.settings.multiview.mode,'capture');
  assert.equal(report.settings.ptz.speed,5);
  assert.equal(report.capture.dropped,7);
  assert.equal(report.server.roundTripMs,3);
  assert.equal(report.atem.protocolVersion,'2.31');
  assert.equal(report.cameras[0].name,'Wide');
  assert.equal(report.cameras[0].status,'Live');
  assert.equal(report.log.at(-1).message,'Missing input 3');
  assert.equal(report.feedback,undefined);
});

test('feedback download removes inline links and keys even when copied into a message',async()=>{
  const {download}=support();
  const report=JSON.parse(await download('Check camera ?key=private'));
  assert.equal(report.feedback,'Check camera ?key=[removed]');
  const text=await download('Check https://host.example/?key=private\n?access_token=private\n&password=private\nCamera private-usb unavailable');
  assert.doesNotMatch(text,/private|host\.example/);
  assert.match(JSON.parse(text).feedback,/unavailable/);
});

test('pop-outs listen on the main window\'s event stream and let go of it when they close',()=>{
  class Stream extends EventTarget {
    static CLOSED=2;
    static opened=0;
    constructor() { super(); Stream.opened++; this.readyState=1; }
    close() { this.readyState=2; }
  }
  const load=opener=>{
    const window=Object.assign(new EventTarget(),{opener});
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/hub-client.js'),'utf8'),
      {window,EventSource:Stream,AbortController,BroadcastChannel:undefined});
    return window;
  };
  const main=load(null), popout=load(main);
  assert.equal(Stream.opened,1);
  const seen=[];
  main.hub.onSettings(()=>seen.push('main'));
  popout.hub.onSettings(()=>seen.push('popout'));
  const change=()=>main.hub.stream.dispatchEvent(new MessageEvent('settings:changed',{data:'{}'}));
  change();
  popout.dispatchEvent(new Event('pagehide'));
  change();
  assert.deepEqual(seen,['main','popout','main']);
  popout.hub.disconnect();
  assert.equal(main.hub.stream.readyState,1);
  main.hub.disconnect();
  load(main);
  assert.equal(Stream.opened,2);
});

test('saved outer bounds survive repeated layout restores with window decorations', () => {
  const window = new EventTarget();
  const data = new Map();
  const localStorage = {getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)};
  let child;
  window.open = (url,name,features) => {
    const size = key => Number(features.match(new RegExp(key+'=(\\d+)'))[1]);
    return child = {
      outerWidth:size('width')+16, outerHeight:size('height')+44, screenX:12, screenY:34,
      resizeTo(w,h){ this.outerWidth=w; this.outerHeight=h; },
      moveTo(x,y){ this.screenX=x; this.screenY=y; },
      close(){ this.closed=true; }, focus(){}
    };
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/windows.js'),'utf8'),
    {window,localStorage,setInterval:()=>1});
  const desk=window.Hub.windows;
  desk.popOut('audio');
  desk.saveLayout('Sound');
  const saved = data.get('stageTrellis.layouts');
  for (let i=0;i<3;i++) {
    desk.close('audio');
    desk.loadLayout('Sound');
    desk.saveLayout('Sound');
    assert.equal(data.get('stageTrellis.layouts'),saved);
    child.resizeTo(800,600);
    child.moveTo(0,0);
    desk.loadLayout('Sound');
    desk.saveLayout('Sound');
    assert.equal(data.get('stageTrellis.layouts'),saved);
  }
});
