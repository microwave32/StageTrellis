'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// Same 64-unit geometry and palette as public/favicon.svg. Sample subpixels
// so the play symbol and rounded corners remain legible in small taskbars.
const base = [16,23,34], blue = [22,135,248], green = [68,209,138];
function color(x,y) {
  if (Math.max(0,Math.abs(x-32)-17)**2 + Math.max(0,Math.abs(y-32)-17)**2 > 225) return null;
  if (x>=12 && ((x<52 && ((y>=17 && y<25) || (y>=43 && y<51))) ||
    (x<38 && y>=30 && y<38))) return blue;
  if (x>=43 && x<54 && Math.abs(y-34)*11 <= (54-x)*6) return green;
  return base;
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buffer) {
  let c = 0xffffffff;
  for (const b of buffer) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const body = Buffer.concat([name, data]);
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0); name.copy(result, 4); data.copy(result, 8); result.writeUInt32BE(crc32(body), data.length + 8);
  return result;
}

function render(size) {
  const samples=size<=128 ? 8 : 2;
  const stride=size*4+1;
  const scanlines=Buffer.alloc(size*stride);
  for (let y=0;y<size;y++) for(let x=0;x<size;x++) {
    let r=0,g=0,b=0,n=0;
    for(let j=0;j<samples;j++) for(let i=0;i<samples;i++) {
      const c=color((x+(i+0.5)/samples)*64/size,(y+(j+0.5)/samples)*64/size);
      if (c) { r+=c[0]; g+=c[1]; b+=c[2]; n++; }
    }
    if (!n) continue;
    const offset=y*stride+4*x+1;
    scanlines[offset]=Math.round(r/n);
    scanlines[offset+1]=Math.round(g/n);
    scanlines[offset+2]=Math.round(b/n);
    scanlines[offset+3]=Math.round(n*255/(samples*samples));
  }
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(size,0); ihdr.writeUInt32BE(size,4); ihdr[8]=8; ihdr[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),
    chunk('IDAT',zlib.deflateSync(scanlines)),chunk('IEND',Buffer.alloc(0))]);
}

function makeIcons() {
  const sizes=[16,24,32,48,64,128,256];
  const png=new Map([...sizes,512,1024].map(size=>[size,render(size)]));
  const directory=Buffer.alloc(6+16*sizes.length);
  directory.writeUInt16LE(1,2);
  directory.writeUInt16LE(sizes.length,4);
  let offset=directory.length;
  sizes.forEach((size,i)=>{
    const pos=6+16*i;
    directory[pos]=directory[pos+1]=size%256;
    directory.writeUInt16LE(1,pos+4);
    directory.writeUInt16LE(32,pos+6);
    directory.writeUInt32LE(png.get(size).length,pos+8);
    directory.writeUInt32LE(offset,pos+12);
    offset+=png.get(size).length;
  });
  function block(type,body) {
    const header=Buffer.alloc(8);
    header.write(type,0,4,'ascii');
    header.writeUInt32BE(body.length+8,4);
    return Buffer.concat([header,body]);
  }
  const mac={icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024,
    ic11:32,ic12:64,ic13:256,ic14:512};
  return {
    'icon.ico':Buffer.concat([directory,...sizes.map(size=>png.get(size))]),
    'icon.icns':block('icns',Buffer.concat(Object.entries(mac).map(([type,size])=>block(type,png.get(size))))),
    'icon.png':png.get(1024)
  };
}
if (require.main===module) {
  const dir=path.join(__dirname,'build');
  fs.mkdirSync(dir,{recursive:true});
  for (const [name,data] of Object.entries(makeIcons())) {
    fs.writeFileSync(path.join(dir,name),data);
    console.log('Created '+name);
  }
}
module.exports={makeIcons};
