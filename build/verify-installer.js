'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {gunzipSync} = require('node:zlib');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {blake2b} = require('@noble/hashes/blake2.js');
const manifest = require('../package.json');

function verifyMap(bytes,map) {
  assert.equal(String(map.version),'2');
  assert.equal(map.files.length,1);
  const {offset,sizes,checksums} = map.files[0];
  assert.equal(offset,0);
  assert.equal(sizes.length,checksums.length);
  let pos = 0;
  for (const [i,n] of sizes.entries()) {
    assert.ok(Number.isSafeInteger(n) && n>0 && pos+n<=bytes.length,'Invalid block '+i);
    const hash = blake2b(bytes.subarray(pos,pos+n),{dkLen:18});
    assert.equal(Buffer.from(hash).toString('base64'),checksums[i],'Installer mismatch at block '+i);
    pos+=n;
  }
  assert.equal(pos,bytes.length,'Block map does not cover the whole installer');
  return sizes.length;
}

function digest(file) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(1024*1024);
  const fd = fs.openSync(file,'r');
  try {
    for (;;) {
      const n = fs.readSync(fd,buffer,0,buffer.length,null);
      if (!n) return hash.digest('hex');
      hash.update(buffer.subarray(0,n));
    }
  } finally { fs.closeSync(fd); }
}

function compare(source,copy) {
  const entries = fs.readdirSync(source).sort();
  assert.deepEqual(fs.readdirSync(copy).sort(),entries,'Unexpected contents of '+copy);
  let count = 0;
  for (const name of entries) {
    const a = path.join(source,name), b = path.join(copy,name);
    if (fs.lstatSync(a).isDirectory()) {
      assert.ok(fs.lstatSync(b).isDirectory());
      count+=compare(a,b);
    } else {
      assert.ok(fs.lstatSync(a).isFile() && fs.lstatSync(b).isFile());
      assert.equal(digest(a),digest(b),'Payload differs at '+name);
      count++;
    }
  }
  return count;
}

function verify() {
  assert.equal(process.platform,'win32','Requires Windows');
  const root = path.resolve(__dirname,'..');
  const release = path.join(root,'release');
  const name = manifest.build.productName;
  const installer = path.join(release,name+' Setup '+manifest.version+'.exe');
  const map = JSON.parse(gunzipSync(fs.readFileSync(installer+'.blockmap')));
  console.log(verifyMap(fs.readFileSync(installer),map),'installer blocks verified');
  const work = fs.mkdtempSync(path.join(os.tmpdir(),'stage-installer-'));
  try {
    const vendor = path.join(root,'node_modules','electron-winstaller','vendor');
    for (const ext of ['exe','dll']) {
      fs.copyFileSync(path.join(vendor,'7z-x64.'+ext),path.join(work,'7z.'+ext));
    }
    const extract = (...args) => execFileSync(path.join(work,'7z.exe'),args,{cwd:work,windowsHide:true});
    const uninstall = 'Uninstall '+name+'.exe';
    extract('e',installer,'$PLUGINSDIR\\app-64.7z','$R0\\'+uninstall,'-y');
    assert.ok(fs.statSync(path.join(work,uninstall)).size>0);
    extract('x','app-64.7z','-opayload','-y');
    const payload = path.join(work,'payload');
    console.log(compare(path.join(release,'win-unpacked'),payload),'files match the Windows build');
    execFileSync(process.execPath,['test/packaged-startup.js',payload],
      {cwd:root,windowsHide:true,stdio:'inherit'});
    execFileSync(require('electron'),['test/desktop-smoke.js','--packaged','--payload='+payload],
      {cwd:root,windowsHide:true,stdio:'inherit'});
    console.log('Installer SHA-256',digest(installer));
  } finally {
    if (path.dirname(work)===path.resolve(os.tmpdir()) && path.basename(work).startsWith('stage-installer-')) {
      fs.rmSync(work,{recursive:true,force:true,maxRetries:4});
    }
  }
}
if (require.main===module) verify();
module.exports = {verifyMap,compare};
