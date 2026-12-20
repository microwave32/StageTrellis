'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AtemManager } = require('../server/atem');
const { FakeAtem } = require('./helpers/fake-atem');
const { Atem, Commands } = require('atem-connection');
const source = -9007199254740993n;
async function fixture(t) {
  const sent = [];
  const fake = new FakeAtem();
  const props = {faderGain:-625,mixOption:2,supportedMixOptions:[1,2]};
  fake.state.fairlight = {
    inputs:{1001:{sources:{[source]:{properties:props},'-2':{properties:{...props,mixOption:4,supportedMixOptions:[1,2,4]}}}}},
    master:{properties:{faderGain:-150}},solo:{solo:true,index:1001,source:String(source)}
  };
  for (const method of ['startFairlightMixerSendLevels','setFairlightAudioMixerSourceProps','setFairlightAudioMixerMasterProps','setFairlightAudioMixerMonitorSolo'])
    fake[method] = Atem.prototype[method];
  fake.sendCommand = async command=>sent.push([command.constructor.rawName,command.serialize()]);
  const manager = new AtemManager({AtemClass:class {constructor(){return fake;}}});
  t.after(()=>manager.disconnect());
  const connected = new Promise(resolve=>manager.once('state',resolve));
  manager.connect('127.0.0.1');
  await connected;
  await new Promise(resolve=>setImmediate(resolve));
  return {manager,sent,fake};
}

test('Fairlight keeps split sources distinct and serializes exact driver fader, AFV and monitor commands',async t=>{
  const {manager,sent}=await fixture(t);
  assert.deepEqual(sent,[['SFLN',Buffer.from([1,0,0,0])]]);
  const snap=manager.snapshot();
  const id='fl:1001:'+source;
  assert.equal(snap.audioMasterGain,-1.5);
  assert.equal(snap.monitor.source,id);
  assert.deepEqual(snap.audio.map(c=>[c.id,c.gain,c.mixOption]),[[id,-6.25,1],['fl:1001:-2',-6.25,2]]);
  assert.doesNotThrow(()=>JSON.stringify(snap));
  await manager.command('audioGain',{id,gain:-3.75});
  assert.equal(sent[1][1].readBigInt64BE(8),source);
  assert.equal(sent[1][1].readUInt16BE(2),1001);
  assert.equal(sent[1][1].readInt32BE(40),-375);
  assert.equal(sent[1][1].readUInt16BE(0),128);
  await manager.command('audioMix',{id:'fl:1001:-2',mixOption:2});
  assert.equal(sent[2][1][44],4);
  await manager.command('audioSolo',{id,solo:true});
  assert.equal(sent[3][1].readBigInt64BE(16),source);
  await manager.command('audioMasterGain',{gain:2});
  assert.equal(sent[4][1].readInt32BE(12),200);
  await assert.rejects(manager.command('audioMix',{id,mixOption:2}),/Unsupported/);
  await assert.rejects(manager.command('audioGain',{id:1001,gain:0}),/unavailable/);
  await assert.rejects(manager.command('audioMasterGain',{gain:7}),/gain/);
  await assert.rejects(manager.command('audioSolo',{id:'fl:1001:-2',solo:false}),/Another/);
  assert.equal(sent.length,5);
});

test('Fairlight FMLv and FDLv packets merge without losing sources, expire and clear on disconnect',async t=>{
  const {manager,fake}=await fixture(t);
  const raw=Buffer.alloc(40);
  raw.writeBigInt64BE(source);
  raw.writeUInt16BE(1001,8);
  [-602,-2000,0,-301].forEach((v,i)=>raw.writeInt16BE(v,32+i*2));
  const input=Commands.FairlightMixerSourceLevelsUpdateCommand.deserialize(raw);
  const master=Commands.FairlightMixerMasterLevelsUpdateCommand.deserialize(raw.subarray(12));
  const frame = new Promise(resolve=>manager.once('audioLevels',resolve));
  fake.handlers.levelChanged({system:'fairlight',type:'source',index:input.index,source:input.source,levels:input.properties});
  fake.handlers.levelChanged({system:'fairlight',type:'master',levels:master.properties});
  const result=await frame;
  const id='fl:1001:'+source;
  assert.deepEqual(result.inputs[id],result.master);
  assert.equal(result.master[2],32767);
  assert.ok(Math.abs(result.rms[id][0]-0.5)<0.001);
  assert.ok(Math.abs(result.rms.master[1]-0.1)<0.001);
  manager._meters.get(id).time-=1100;
  const next=await new Promise(resolve=>manager.once('audioLevels',resolve));
  assert.deepEqual(next.inputs,{});
  assert.ok(next.master);
  fake.handlers.disconnected();
  assert.equal(manager.audioLevels,null);
  assert.equal(manager._meterTimer,null);
  assert.equal(manager._audioLevelHistory.size,0);
});
const {
  ClassicAudioLevelsUpdateCommand,
  ClassicAudioSendLevelsCommand,
  installClassicAudioLevelsParser
} = require('../server/atem-audio-levels');

test('classic ATEM audio level packets decode stereo levels, peaks, and channel ids', () => {
  const count = 2;
  const packet = Buffer.alloc(36 + 4 + count * 16);
  packet.writeUInt16BE(count, 0);
  const writeTuple = (offset, values) => values.forEach((value, i) => packet.writeUInt32BE(value << 8, offset + i * 4));
  writeTuple(4, [100, 200, 300, 400]);
  writeTuple(20, [10, 20, 30, 40]);
  packet.writeUInt16BE(1, 36);
  packet.writeUInt16BE(1001, 38);
  writeTuple(40, [1000, 2000, 30000, 31000]);
  writeTuple(56, [0, 0, 0, 0]);

  const command = ClassicAudioLevelsUpdateCommand.deserialize(packet);
  assert.deepStrictEqual(command.properties.master, [100, 200, 300, 400]);
  assert.deepStrictEqual(command.properties.monitor, [10, 20, 30, 40]);
  assert.deepStrictEqual(command.properties.inputs, { 1: [1000, 2000, 30000, 31000], 1001: [0, 0, 0, 0] });
  assert.throws(() => ClassicAudioLevelsUpdateCommand.deserialize(packet.subarray(0, 37)), /truncated|invalid/);
});

test('classic ATEM audio level parser is registered and SALN enable/disable packets are valid', () => {
  installClassicAudioLevelsParser();
  const { CommandParser } = require('atem-connection/dist/lib/atemCommandParser');
  assert.strictEqual(new CommandParser().commandFromRawName('AMLv'), ClassicAudioLevelsUpdateCommand);
  assert.deepStrictEqual(new ClassicAudioSendLevelsCommand(true).serialize(), Buffer.from([1, 0, 0, 0]));
  assert.deepStrictEqual(new ClassicAudioSendLevelsCommand(false).serialize(), Buffer.from([0, 0, 0, 0]));
});

test('classic audio meter stream starts on connection and reports a rolling RMS value', async () => {
  const fake = new FakeAtem();
  const sent = [];
  fake.sendCommand = async (command) => sent.push(command.serialize());
  const manager = new AtemManager({ AtemClass: class extends FakeAtem { constructor() { super(); return fake; } } });
  manager.on('log', () => {});
  const connected = new Promise((resolve) => manager.on('state', (state) => state.connected && resolve()));
  manager.connect('127.0.0.1');
  await connected;
  assert.deepStrictEqual(sent, [Buffer.from([1, 0, 0, 0])]);
  const first = manager._formatAudioLevels({ inputs: { 1: [16384, 32767, 30000, 32767] } });
  assert.ok(Math.abs(first.rms['1'][0] - 16384 / 32767) < 0.0001);
  const second = manager._formatAudioLevels({ inputs: { 1: [0, 0, 0, 0] } });
  assert.ok(second.rms['1'][0] > 0.35 && second.rms['1'][0] < 0.36);
});
