'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkRuntime } = require('../build/check-runtime');
const project = path.resolve(__dirname, '..');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'stagetrellis-launch-'));
  const root = path.join(base, 'StageTrellis & setup');
  const write = (file, value) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o755 });
  };
  t.after(() => {
    if (path.dirname(base) === path.resolve(os.tmpdir()) && path.basename(base).startsWith('stagetrellis-launch-'))
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const dependencies = {'atem-connection':'^3.0.0','bonjour-service':'1.4.4'};
  write('package.json', {dependencies});
  write('package-lock.json', {packages:{
    '':{dependencies},
    'node_modules/atem-connection':{version:'3.11.1'},
    'node_modules/bonjour-service':{version:'1.4.4'},
    'node_modules/atem-connection/node_modules/child':{version:'1.0.1'},
    'node_modules/optional':{version:'1.0.0',optional:true},
    'node_modules/tooling':{version:'2.0.0',dev:true}
  }});
  for (const name of Object.keys(dependencies)) {
    write('node_modules/'+name+'/index.js', "throw Error('The check must not execute package code');");
  }
  write('node_modules/atem-connection/package.json', {version:'3.11.1'});
  write('node_modules/atem-connection/node_modules/child/package.json', {version:'1.0.1'});
  return { base, root, write };
}

test('source dependency check catches missing, stale and broken packages without loading drivers', t => {
  const {root, write} = fixture(t);
  assert.equal(checkRuntime(root),'node_modules/bonjour-service');
  write('node_modules/bonjour-service/package.json',{version:'1.4.4'});
  assert.equal(checkRuntime(root),null);
  write('node_modules/atem-connection/node_modules/child/package.json',{version:'0.9.0'});
  assert.equal(checkRuntime(root),'node_modules/atem-connection/node_modules/child');
  write('node_modules/atem-connection/node_modules/child/package.json','{');
  assert.equal(checkRuntime(root),'node_modules/atem-connection/node_modules/child');
  write('package.json',{dependencies:{'new-package':'1.0.0'}});
  assert.throws(()=>checkRuntime(root),/disagree/);
});

// Only npm is mocked. Both real launchers run the shared check against a
// disposable copy of the project tree. No StageTrellis process or network.
function launcherTest(t, windows) {
  const {base,root,write} = fixture(t);
  const launcher = windows ? 'Start StageTrellis.bat' : 'Start StageTrellis.command';
  const bash = process.platform==='win32' ? path.join(process.env.ProgramFiles,'Git','bin','bash.exe') : '/bin/bash';
  if (!windows && !fs.existsSync(bash)) return t.skip('Bash unavailable');
  for (const file of [launcher,'build/check-runtime.js']) write(file,fs.readFileSync(path.join(project,file),'utf8'));
  const manifest = 'node_modules/bonjour-service/package.json';
  write('mock-npm.js',`
    const fs=require('node:fs');
    const command=process.argv.slice(2).join(' ');
    fs.appendFileSync('calls.txt',command+'\\n');
    if (command==='install --omit=dev --no-audit --no-fund') {
      if (process.env.MOCK==='fail-install') process.exitCode=1;
      else if (process.env.MOCK!=='incomplete') fs.writeFileSync('${manifest}','{"version":"1.4.4"}');
    } else if (command!=='start' || process.env.MOCK==='fail-start') process.exitCode=1;
  `);
  write('bin/npm.cmd','@echo off\r\nnode mock-npm.js %*\r\nexit /b %errorlevel%\r\n');
  write('bin/npm','#!/bin/bash\nexec node mock-npm.js "$@"\n');
  const install='install --omit=dev --no-audit --no-fund';
  function run(mode,status,expected) {
    write('calls.txt','');
    const env = {...process.env, MOCK:mode, npm_config_offline:'true'};
    const pathKey = Object.keys(env).find(k=>k.toUpperCase()==='PATH');
    env[pathKey] = path.join(root,'bin')+path.delimiter+env[pathKey];
    const result=spawnSync(windows?process.env.ComSpec:bash,
      windows ? ['/d','/c','call "StageTrellis & setup\\Start StageTrellis.bat"'] :
        ['--noprofile','--norc','StageTrellis & setup/Start StageTrellis.command'],
      {env,cwd:base,windowsVerbatimArguments:windows,windowsHide:true,encoding:'utf8',input:'\n',timeout:12000});
    assert.ifError(result.error);
    assert.equal(result.status,status,result.stdout+result.stderr);
    assert.deepEqual(fs.readFileSync(path.join(root,'calls.txt'),'utf8').trim().split('\n').filter(Boolean),expected,result.stdout+result.stderr);
  }
  run('fail-install',1,[install]);
  run('incomplete',1,[install]);
  run('repair',0,[install,'start']);
  run('ready',0,['start']);
  run('fail-start',1,['start']);
  write('package-lock.json','{');
  run('bad-lock',1,[]);
}

test('Windows launcher checks repairs and returns startup failures',{skip:process.platform!=='win32'},t=>launcherTest(t,true));
test('Mac launcher checks repairs and returns startup failures',t=>launcherTest(t,false));
