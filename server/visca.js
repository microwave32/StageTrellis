'use strict';
/**
 * VISCA over IP for network PTZ cameras.
 *
 * Two common flavours are supported:
 *   visca-sony: UDP, default port 52381, every message wrapped in an 8-byte VISCA-over-IP header
 *               (Sony and many cameras that follow the Sony specification).
 *   visca-raw : UDP, default port 1259, bare VISCA bytes (PTZOptics and similar).
 *
 * Messages are fire-and-forget. Replies from the camera are ignored.
 */
const dgram = require('dgram');
const { randomBytes } = require('crypto');

const MODES = {
  'visca-sony': { port: 52381, header: true },
  'visca-raw': { port: 1259, header: false }
};
const MAX_PAN_SPEED = 0x18;
const MAX_TILT_SPEED = 0x14;
const HOLD_MS = 1000;
const RETRY_MS = 150;
const STOP = { move: panTilt(0, 0), zoom: zoom(0) };

function endpoint({ ptz }) {
  return ptz.ip + ':' + (ptz.port || MODES[ptz.type].port);
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function speedFor(v, max) {
  return clamp(Math.round(Math.abs(v) * (max - 1)) + 1, 1, max);
}

/** pan: -1 (left) .. 1 (right). tilt: -1 (down) .. 1 (up). 0 stops that axis. */
function panTilt(pan, tilt) {
  const p = clamp(Number(pan) || 0, -1, 1);
  const t = clamp(Number(tilt) || 0, -1, 1);
  const panDir = p === 0 ? 0x03 : p < 0 ? 0x01 : 0x02;
  const tiltDir = t === 0 ? 0x03 : t > 0 ? 0x01 : 0x02;
  return Buffer.from([0x81, 0x01, 0x06, 0x01, speedFor(p, MAX_PAN_SPEED), speedFor(t, MAX_TILT_SPEED), panDir, tiltDir, 0xff]);
}

/** v: -1 (wide) .. 1 (tele). 0 stops. */
function zoom(v) {
  const z = clamp(Number(v) || 0, -1, 1);
  let b = 0x00;
  if (z > 0) b = 0x20 | clamp(Math.round(z * 7), 0, 7);
  else if (z < 0) b = 0x30 | clamp(Math.round(-z * 7), 0, 7);
  return Buffer.from([0x81, 0x01, 0x04, 0x07, b, 0xff]);
}

function home() {
  return Buffer.from([0x81, 0x01, 0x06, 0x04, 0xff]);
}

function preset(kind, n) {
  const slot = Number(n);
  if (!Number.isInteger(slot) || slot < 0 || slot > 15) throw new Error('Preset number must be 0 to 15');
  return Buffer.from([0x81, 0x01, 0x04, 0x3f, kind === 'save' ? 0x01 : 0x02, slot, 0xff]);
}

// Validate the entire look before sending any part of it. VISCA direct values
// use one byte per nibble, with modes preceding the matching manual controls.
function imageCommands(settings) {
  const fields = {
    whiteBalanceMode:[0x35,{auto:0, indoor:1, outdoor:2, manual:5}],
    redGain:[0x43,255,'whiteBalanceMode','manual'],
    blueGain:[0x44,255,'whiteBalanceMode','manual'],
    exposureMode:[0x39,{auto:0,manual:3,iris:11}],
    iris:[0x4b,255,'exposureMode','manual','iris'],
    focusMode:[0x38,{auto:2,manual:3}],
    focusPosition:[0x48,65535,'focusMode','manual']
  };
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      !Object.keys(settings).length || Object.keys(settings).some(k=>!Object.hasOwn(fields,k))) {
    throw Error('Invalid camera image settings');
  }
  const packets = [];
  for (const [name,[command,limit,parent,...modes]] of Object.entries(fields)) {
    if (!Object.hasOwn(settings,name)) continue;
    const value = settings[name];
    let data;
    if (typeof limit === 'object') {
      if (typeof value !== 'string' || !Object.hasOwn(limit,value)) throw Error('Invalid ' + name);
      data = [limit[value]];
    } else {
      if (!Number.isInteger(value) || value < 0 || value > limit || !modes.includes(settings[parent])) throw Error('Invalid ' + name);
      data = [12,8,4,0].map(shift => (value >>> shift) & 15);
    }
    packets.push(Buffer.from([0x81,1,4,command,...data,0xff]));
  }
  return packets;
}

function withHeader(payload, type, seq) {
  const head = Buffer.alloc(8);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(payload.length, 2);
  head.writeUInt32BE(seq >>> 0, 4);
  return Buffer.concat([head, payload]);
}

class ViscaClient {
  constructor() {
    this.socket = null;
    this.seq = new Map();
    this.resetDone = new Set();
    this.imaging = new Set();
    this.motions = new Map();
    this.pending = new Map();
    this.closing = null;
  }

  _socket() {
    if (!this.socket) {
      this.socket = dgram.createSocket('udp4');
      this.socket.on('error', () => {});
      if (typeof this.socket.unref === 'function') this.socket.unref();
    }
    return this.socket;
  }

  _send(buf, ip, port) {
    return new Promise((resolve, reject) => {
      this._socket().send(buf, port, ip, (err) => (err ? reject(err) : resolve()));
    });
  }

  // Keep datagrams in intent order, including commands received while Sony's
  // first sequence reset is still in flight. A failed send mustn't block stop.
  _sendVisca(cam, payload) {
    const key = endpoint(cam);
    const previous = this.pending.get(key);
    const send = () => this._writeVisca(cam, payload);
    const request = (previous ? previous.then(send, send) : send()).finally(() => {
      if (this.pending.get(key) === request) this.pending.delete(key);
    });
    this.pending.set(key, request);
    return request;
  }

  async _writeVisca(cam, payload) {
    const mode = MODES[cam.ptz.type];
    const port = cam.ptz.port || mode.port;
    const ip = cam.ptz.ip;
    if (!mode.header) return this._send(payload, ip, port);

    const key = ip + ':' + port;
    if (!this.resetDone.has(key)) {
      // The Sony style asks for a sequence-number reset before the first command.
      await this._send(withHeader(Buffer.from([0x01]), 0x0200, 0), ip, port);
      this.resetDone.add(key);
      this.seq.set(key, 0);
    }
    const seq = (this.seq.get(key) || 0) + 1;
    this.seq.set(key, seq);
    return this._send(withHeader(payload, 0x0100, seq), ip, port);
  }

  _cancel(key) {
    const state = this.motions.get(key);
    if (state) {
      clearTimeout(state.timer);
      this.motions.delete(key);
    }
  }

  // Each physical endpoint has separate pan/tilt and zoom deadlines. A stop
  // stays in the same slot until retried, so newer intent cancels that retry.
  _arm(state) {
    const { key, cam, axis, motionId } = state;
    clearTimeout(state.timer);
    state.deadline = performance.now() + HOLD_MS;
    state.timer = setTimeout(() => {
      if (this.motions.get(key) !== state) return;
      if (motionId) {
        this._drive(cam, axis, STOP[axis]).catch(() => {});
      } else {
        this.motions.delete(key);
        this._sendVisca(cam, STOP[axis]).catch(() => {});
      }
    }, motionId ? HOLD_MS : RETRY_MS);
  }

  async _drive(cam, axis, payload) {
    const key = endpoint(cam) + '/' + axis;
    const motionId = payload.equals(STOP[axis]) ? undefined : randomBytes(12).toString('hex');
    this._cancel(key);
    const state = { key, cam, axis, motionId };
    this.motions.set(key, state);
    this._arm(state);
    await this._sendVisca(cam, payload);
    return motionId;
  }

  /** action: move {pan,tilt} | zoom {v} | hold {axis,motionId} | stop | home | recall {n} | save {n} | image */
  async run(cam, action, args = {}) {
    if (this.closing) throw Error('Camera control closed');
    if (!cam || !cam.ptz || !Object.hasOwn(MODES, cam.ptz.type)) throw new Error('This camera is not set up for network control');
    if (!cam.ptz.ip) throw new Error('No IP address is set for ' + cam.name);
    // Preserve the original stop destination even if settings change mid-move.
    const { type, ip, port } = cam.ptz;
    cam = { ptz: { type, ip, port } };
    const id = endpoint(cam);
    switch (action) {
      case 'image': {
        const packets = imageCommands(args);
        if (this.imaging.has(id)) throw Error('Camera settings are already being sent');
        this.imaging.add(id);
        try {
          for (let i=0; i<packets.length; i++) {
            if (i) await new Promise(resolve=>setTimeout(resolve,80));
            if (!this.imaging.has(id)) throw Error('Camera control closed');
            await this._sendVisca(cam, packets[i]);
          }
        } finally { this.imaging.delete(id); }
        return;
      }
      case 'move':
        return this._drive(cam, action, panTilt(args.pan, args.tilt));
      case 'zoom':
        return this._drive(cam, action, zoom(args.v));
      case 'hold': {
        if (args.axis !== 'move' && args.axis !== 'zoom') throw Error('Invalid camera motion axis');
        const state = this.motions.get(id + '/' + args.axis);
        if (!state?.motionId || state.motionId !== args.motionId || state.cam.ptz.type !== type ||
            performance.now() >= state.deadline) throw Error('Camera motion expired or superseded');
        this._arm(state);
        return;
      }
      case 'stop':
        await Promise.all(Object.keys(STOP).map(axis => this._drive(cam, axis, STOP[axis])));
        return;
      case 'home':
      case 'recall': {
        const payload = action === 'home' ? home() : preset('recall', args.n);
        // Home may move only the head, leaving an active zoom running. Queue
        // every required stop before positioning, with no retries afterwards.
        const commands = [];
        for (const axis of Object.keys(STOP)) {
          const key = id + '/' + axis;
          const active = this.motions.get(key);
          this._cancel(key);
          if (active?.motionId) commands.push(this._sendVisca(active.cam, STOP[axis]));
        }
        commands.push(this._sendVisca(cam, payload));
        await Promise.all(commands);
        return;
      }
      case 'save':
        return this._sendVisca(cam, preset('save', args.n));
      default:
        throw new Error('Unknown camera action: ' + action);
    }
  }

  close() {
    if (this.closing) return this.closing;
    this.imaging.clear();
    for (const { key, cam, axis } of this.motions.values()) {
      this._cancel(key);
      this._sendVisca(cam, STOP[axis]).catch(() => {});
    }
    this.closing = Promise.allSettled(this.pending.values()).then(() => {
      if (this.socket) {
        try {
          this.socket.close();
        } catch (e) {
          /* already closed */
        }
        this.socket = null;
      }
    });
    return this.closing;
  }
}

module.exports = { ViscaClient, MODES, panTilt, zoom, home, preset, withHeader };
