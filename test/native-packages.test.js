'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {delivery,verifyDelivery}=require('../build/native-packages');
const {version}=require('../package.json');

test('native package selection matches the host architecture and target names',()=>{
  assert.equal(delivery('darwin','x64').file,'StageTrellis-'+version+'.dmg');
  assert.equal(delivery('darwin','arm64').file,'StageTrellis-'+version+'-arm64.dmg');
  assert.equal(delivery('linux','x64').file,'StageTrellis-'+version+'.AppImage');
  assert.throws(()=>delivery('linux','arm64'),/No native package/);
  assert.throws(()=>delivery('win32','x64'),/No native package/);
});

function put(file,bytes) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,bytes,{mode:0o700});
}
function fixture(t,platform,arch='x64') {
  const release=fs.mkdtempSync(path.join(os.tmpdir(),'stage-test-package-'));
  t.after(()=>{
    if (path.dirname(release)===path.resolve(os.tmpdir()) && path.basename(release).startsWith('stage-test-package-'))
      fs.rmSync(release,{recursive:true,force:true,maxRetries:4});
  });
  const spec=delivery(platform,arch);
  const artifact=path.join(release,spec.file);
  put(artifact,'test package');
  put(path.join(release,spec.unpacked,spec.archive),'expected');
  return {platform,arch,release,artifact};
}

test('Linux startup uses extracted AppRun and cleans up on success and stale archive',async t=>{
  const config=fixture(t,'linux');
  let launches=0,work;
  for(const bytes of ['expected','different']) {
    const check=verifyDelivery({...config,
      run(file,args,options) {
        assert.equal(file,config.artifact);
        assert.deepEqual(args,['--appimage-extract']);
        work=options.cwd;
        put(path.join(work,'squashfs-root','AppRun'),'fixture');
        put(path.join(work,'squashfs-root','resources','app.asar'),bytes);
      },
      async launch(entry) {
        assert.equal(entry,path.join(work,'squashfs-root','AppRun'));
        launches++;
      }
    });
    if (bytes==='expected') await check;
    else await assert.rejects(check,/differs from tested archive/);
    assert.equal(launches,1);
    assert.equal(fs.existsSync(work),false);
  }
});

test('macOS startup uses the mounted DMG and detaches on launch failure',async t=>{
  const config=fixture(t,'darwin','arm64');
  const calls=[];
  let mount;
  await assert.rejects(verifyDelivery({...config,
    run(file,args) {
      assert.equal(file,'/usr/bin/hdiutil');
      calls.push(args[0]);
      if(args[0]==='attach') {
        assert.ok(args.includes('-readonly') && args.includes('-nobrowse'));
        assert.equal(args.at(-1),config.artifact);
        mount=args[args.indexOf('-mountpoint')+1];
        const contents=path.join(mount,'StageTrellis.app','Contents');
        put(path.join(contents,'MacOS','StageTrellis'),'fixture');
        put(path.join(contents,'Resources','app.asar'),'expected');
      } else {
        assert.deepEqual(args,['detach',mount]);
        // Only the simulated bundle was created here. No disk is mounted.
        assert.equal(path.dirname(mount),path.resolve(os.tmpdir()));
        assert.ok(path.basename(mount).startsWith('stage-package-'));
        fs.rmSync(path.join(mount,'StageTrellis.app'),{recursive:true});
      }
    },
    async launch(entry) {
      calls.push('launch');
      assert.equal(entry,path.join(mount,'StageTrellis.app','Contents','MacOS','StageTrellis'));
      throw Error('Simulated launch failure');
    }
  }),/Simulated launch failure/);
  assert.deepEqual(calls,['attach','launch','detach']);
  assert.equal(fs.existsSync(mount),false);
});

test('failed disk attachment does not trigger launch or detach',async t=>{
  const config=fixture(t,'darwin');
  const calls=[];
  await assert.rejects(verifyDelivery({...config,
    run(file,args) { calls.push(args[0]); throw Error('Simulated attach failure'); },
    launch() { calls.push('launch'); }
  }),/Simulated attach failure/);
  assert.deepEqual(calls,['attach']);
});
