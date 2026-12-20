'use strict';
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const target = {win32:'win',darwin:'mac',linux:'linux'}[process.platform];
if (!target || !process.env.npm_execpath) throw Error('Run npm run verify:native on Windows, macOS or Linux.');
if (process.arch !== 'x64' && !(process.platform==='darwin' && process.arch==='arm64')) {
  throw Error('Use a supported native build host for this architecture.');
}
const steps = [
  ['test'], ['run','test:guide'], ['run','test:desktop'],
  ['run',target==='mac' && process.arch==='arm64' ? 'dist:studio' : 'dist:'+target],
  target==='win' ? ['run','verify:installer'] : ['run','test:desktop','--','--packaged']
];
for (const args of steps) {
  const result = spawnSync(process.execPath,[process.env.npm_execpath,...args],{
    cwd:path.resolve(__dirname,'..'), stdio:'inherit'
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
// Windows already runs packaged-startup from verify:installer. Other hosts
// must also launch the app shipped in the disk image, beyond ASAR checks.
if (target!=='win') {
  const result=spawnSync(process.execPath,[path.join(__dirname,'..','test','packaged-startup.js')],{stdio:'inherit'});
  if (result.error) throw result.error;
  if (result.status!==0) process.exit(result.status || 1);
}
console.log('Native package checks passed for',process.platform,process.arch);
