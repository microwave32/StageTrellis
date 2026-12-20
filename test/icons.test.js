'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const zlib=require('node:zlib');
const {makeIcons}=require('../make-icon');
const {build}=require('../package.json');

function validatePng(png,size) {
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16),size);
  assert.equal(png.readUInt32BE(20),size);
  assert.equal(png.readUInt16BE(24),0x0806);
  assert.equal(png.toString('ascii',37,41),'IDAT');
  const pixels=zlib.inflateSync(png.subarray(41,41+png.readUInt32BE(33)));
  assert.equal(pixels.length,(size*4+1)*size);
  assert.equal(pixels[4],0,'transparent corner');
  const color=(x,y)=>pixels.subarray((size*4+1)*y+1+4*x,(size*4+1)*y+5+4*x).toString('hex');
  assert.equal(color(size/2,Math.floor(size*21/64)),'1687f8ff');
  if(size>=64) assert.equal(color(Math.floor(size*46/64),Math.floor(size*34/64)),'44d18aff');
}
test('desktop icons match the source design and contain the expected image sizes',()=>{
  const icons=makeIcons();
  for(const platform of ['win','mac','linux']) {
    const file=build[platform].icon;
    assert.ok(fs.readFileSync(path.join(__dirname,'..',file)).equals(icons[path.basename(file)]),'Run npm run icons for '+platform);
  }
  validatePng(icons['icon.png'],1024);
  const ico=icons['icon.ico'];
  assert.equal(ico.readUInt16LE(2),1);
  const sizes=[16,24,32,48,64,128,256];
  assert.equal(ico.readUInt16LE(4),sizes.length);
  sizes.forEach((size,i)=>{
    const pos=6+i*16;
    assert.equal(ico[pos]||256,size);
    const offset=ico.readUInt32LE(pos+12);
    validatePng(ico.subarray(offset,offset+ico.readUInt32LE(pos+8)),size);
  });
  const icns=icons['icon.icns'];
  assert.equal(icns.toString('ascii',0,4),'icns');
  assert.equal(icns.readUInt32BE(4),icns.length);
  const mac={icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024,ic11:32,ic12:64,ic13:256,ic14:512};
  for(let pos=8;pos<icns.length;) {
    const type=icns.toString('ascii',pos,pos+4);
    const length=icns.readUInt32BE(pos+4);
    assert.ok(length>8 && length<=icns.length-pos);
    validatePng(icns.subarray(pos+8,pos+length),mac[type]);
    delete mac[type];
    pos+=length;
  }
  assert.deepEqual(mac,{});
});
test('Mac builds declare the camera and switcher discovery use cases',()=>{
  const info=build.mac.extendInfo;
  assert.match(info.NSCameraUsageDescription,/capture cards/);
  assert.match(info.NSLocalNetworkUsageDescription,/ATEM/);
  assert.ok(info.NSBonjourServices.includes('_blackmagic._tcp'));
});
