'use strict';

/**
 * The classic ATEM mixer sends realtime levels as AMLv, but atem-connection
 * currently only exposes the Fairlight level commands. Register the missing
 * classic packet with its parser while keeping transport/session handling in
 * atem-connection.
 */
class ClassicAudioLevelsUpdateCommand {
  constructor(properties) {
    this.properties = properties;
  }

  static deserialize(raw) {
    if (!Buffer.isBuffer(raw) || raw.length < 36) throw new Error('AMLv packet is truncated');
    const count = raw.readUInt16BE(0);
    const sourceListLength = ((count + 1) & ~1) * 2;
    const inputOffset = 36 + sourceListLength;
    const expected = inputOffset + count * 16;
    if (count > 256 || raw.length < expected) throw new Error('AMLv packet has an invalid channel count');
    // Each 32-bit slot carries a 16-bit meter value in bits 8..23.
    const readTuple = (offset) => [0, 4, 8, 12].map((step) => (raw.readUInt32BE(offset + step) >>> 8) & 0xffff);
    const readPair = (offset) => readTuple(offset);
    const inputs = {};
    for (let i = 0; i < count; i += 1) {
      const id = raw.readUInt16BE(36 + i * 2);
      inputs[id] = readPair(inputOffset + i * 16);
    }
    return new ClassicAudioLevelsUpdateCommand({ count, master: readPair(4), monitor: readPair(20), inputs });
  }

  // Meter packets are events, not state updates.
  applyToState() { return []; }
}
ClassicAudioLevelsUpdateCommand.rawName = 'AMLv';

class ClassicAudioSendLevelsCommand {
  constructor(sendLevels) {
    this.properties = { sendLevels: !!sendLevels };
    this.runOrderGroup = 0;
  }

  serialize() {
    const payload = Buffer.alloc(4);
    payload.writeUInt8(this.properties.sendLevels ? 1 : 0, 0);
    return payload;
  }
}
ClassicAudioSendLevelsCommand.rawName = 'SALN';

let installed = false;
function installClassicAudioLevelsParser() {
  if (installed) return;
  const { CommandParser } = require('atem-connection/dist/lib/atemCommandParser');
  const original = CommandParser.prototype.commandFromRawName;
  CommandParser.prototype.commandFromRawName = function (name) {
    if (name === 'AMLv') return ClassicAudioLevelsUpdateCommand;
    return original.call(this, name);
  };
  installed = true;
}

module.exports = { ClassicAudioLevelsUpdateCommand, ClassicAudioSendLevelsCommand, installClassicAudioLevelsParser };
