'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const manifest = require('../package.json');

// Match the target names produced by electron-builder for this release.
// The x64 artifact has no suffix. Apple Silicon uses -arm64.
function delivery(platform,arch) {
  const product = manifest.build.productName;
  const base = product+'-'+manifest.version;
  if (platform==='darwin' && ['x64','arm64'].includes(arch)) {
    const suffix=arch==='arm64' ? '-arm64' : '';
    const contents=path.join(product+'.app','Contents');
    return {
      file:base+suffix+'.dmg',unpacked:'mac'+suffix,
      archive:path.join(contents,'Resources','app.asar'),
      entry:path.join(contents,'MacOS',product)
    };
  }
  if (platform==='linux' && arch==='x64') {
    return {
      file:base+'.AppImage',unpacked:'linux-unpacked',
      archive:path.join('resources','app.asar'),entry:'AppRun'
    };
  }
  throw Error('No native package configured for '+platform+' '+arch);
}

async function digest(file) {
  const hash=createHash('sha256');
  for await (const part of fs.createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}

async function verifyDelivery({platform,arch,release,launch,run=execFileSync}) {
  const spec=delivery(platform,arch);
  const artifact=path.join(release,spec.file);
  assert.ok(fs.lstatSync(artifact).isFile(),'Expected packaged file '+artifact);
  const mac=platform==='darwin';
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'stage-package-'));
  const root=mac ? work : path.join(work,'squashfs-root');
  let mounted=false;
  try {
    const options={stdio:'ignore',timeout:120000};
    if (mac) {
      run('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',root,artifact],options);
      mounted=true;
    } else {
      // Exercise the AppImage runtime and bundled launcher without requiring FUSE.
      run(artifact,['--appimage-extract'],{...options,cwd:work});
    }
    const archive=path.join(root,spec.archive);
    const entry=path.join(root,spec.entry);
    for (const file of [archive,entry]) {
      assert.ok(fs.lstatSync(file).isFile() && fs.realpathSync(file).startsWith(fs.realpathSync(root)+path.sep),
        'Invalid file in package: '+file);
    }
    const built=path.join(release,spec.unpacked,spec.archive);
    assert.equal(await digest(archive),await digest(built),'Packaged app differs from tested archive');
    fs.accessSync(entry,fs.constants.X_OK);
    await launch(entry);
  } finally {
    if (mac) {
      // Never recursively remove a mount point, even if detach fails.
      if (mounted) run('/usr/bin/hdiutil',['detach',root],{stdio:'inherit',timeout:60000});
      if (fs.existsSync(work)) fs.rmdirSync(work);
    } else if (path.dirname(work)===path.resolve(os.tmpdir()) && path.basename(work).startsWith('stage-package-')) {
      fs.rmSync(work,{recursive:true,force:true,maxRetries:4});
    }
  }
}

module.exports={delivery,verifyDelivery};
