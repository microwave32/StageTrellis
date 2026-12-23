'use strict';
/**
 * ATEM connection manager.
 *
 * Wraps the "atem-connection" library, turns its large state object into a small
 * plain snapshot the UI can render, and exposes a single command() entry point.
 *
 * The library is loaded lazily, and can be replaced in tests via { AtemClass }.
 * Every state read is defensive, because field names differ a little between
 * library versions. Anything unexpected is reported to the activity log
 * instead of crashing the app.
 */
const { EventEmitter } = require('events');
const { randomUUID } = require('node:crypto');
const { describeKeys, changeKey } = require('./keyers');
const { ClassicAudioLevelsUpdateCommand, ClassicAudioSendLevelsCommand, installClassicAudioLevelsParser } = require('./atem-audio-levels');
const fairlight = require('./fairlight');

// Transition styles as the ATEM numbers them.
const STYLE_NAMES = ['mix', 'dip', 'wipe', 'DVE', 'stinger']; // the library's own key for DVE is upper case
const RATE_SETTERS = ['setMixTransitionSettings', 'setDipTransitionSettings', 'setWipeTransitionSettings', 'setDVETransitionSettings'];

function clampInt(value, min, max) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) throw new Error('Expected a number');
  return Math.min(max, Math.max(min, n));
}

class AtemManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.AtemClass = options.AtemClass || null;
    this.atem = null;
    this.ip = '';
    this.connected = false;
    this.sessionId = null;
    this.wantConnected = false;
    this.lastError = '';
    this._stateTimer = null;
    this._retryTimer = null;
    this.audioLevels = null;
    this._audioLevelsRequested = false;
    this._audioLevelHistory = new Map();
    this._meters = new Map();
  }

  _log(level, message) {
    this.emit('log', { level, message });
  }

  _createAtem() {
    if (!this.AtemClass) {
      // Loaded here so the rest of the app (and tests) work without the library installed.
      installClassicAudioLevelsParser();
      this.AtemClass = require('atem-connection').Atem;
    }
    const atem = new this.AtemClass();
    atem.on('connected', () => {
      if (!this.wantConnected || atem !== this.atem) return;
      this.sessionId = randomUUID();
      this._ftbWasBlack = this._ftbToBlack = this._ftbSent = undefined;
      this._trackFtb(atem);
      this.connected = true;
      this.lastError = '';
      this._log('info', 'Connected to ATEM at ' + this.ip);
      this._requestAudioLevels(atem);
      this.emit('state', this.snapshot());
    });
    atem.on('disconnected', () => {
      if (atem !== this.atem) return;
      this.sessionId = null;
      this.connected = false;
      this._clearMeters();
      this._log('warn', 'ATEM disconnected');
      this.emit('state', this.snapshot());
      this._scheduleRetry();
    });
    atem.on('error', (err) => {
      if (atem !== this.atem) return;
      this.lastError = String((err && err.message) || err);
      this._log('error', 'ATEM error: ' + this.lastError);
      this.emit('state', this.snapshot());
    });
    atem.on('levelChanged', event => {
      if (atem !== this.atem || !this.connected || !atem.state?.fairlight) return;
      const sample = fairlight.sample(event);
      if (!sample) return;
      const data = this._formatAudioLevels(sample);
      const id = sample.master ? 'master' : Object.keys(sample.inputs)[0];
      this._meters.set(id, {time:data.timestamp, tuple:sample.master || sample.inputs[id], rms:data.rms[id]});
      if (!this._meterTimer) this._meterTimer = setTimeout(()=>this._flushMeters(),50);
    });
    atem.on('receivedCommands', (commands) => {
      if (atem !== this.atem || !this.connected || atem.state?.fairlight) return;
      for (const command of commands || []) {
        if (!(command instanceof ClassicAudioLevelsUpdateCommand)) continue;
        this.audioLevels = this._formatAudioLevels(command.properties);
        this.emit('audioLevels', this.audioLevels);
        clearTimeout(this._classicExpiry);
        this._classicExpiry = setTimeout(()=>{
          this.audioLevels = null;
          this._audioLevelHistory.clear();
          this.emit('audioLevels',null);
        },1000);
        this._classicExpiry.unref();
      }
    });
    atem.on('stateChanged', () => {
      if (atem !== this.atem) return;
      this._trackFtb(atem);
      this._scheduleState();
    });
    return atem;
  }

  _formatAudioLevels(sample) {
    const now = Date.now();
    const rms = {};
    const remember = (id, values) => {
      const history = this._audioLevelHistory.get(id) || [];
      history.push({ time: now, left: values[0] / 32767, right: values[1] / 32767 });
      while (history.length && now - history[0].time > 500) history.shift();
      this._audioLevelHistory.set(id, history);
      const meanSquare = (key) => history.reduce((sum, entry) => sum + entry[key] * entry[key], 0) / Math.max(1, history.length);
      return [Math.sqrt(meanSquare('left')), Math.sqrt(meanSquare('right'))];
    };
    for (const [id, values] of Object.entries(sample.inputs || {})) rms[id] = remember(id, values);
    if (sample.master) rms.master = remember('master', sample.master);
    return { ...sample, rms, timestamp: now };
  }

  _clearMeters() {
    clearTimeout(this._classicExpiry);
    clearTimeout(this._meterTimer);
    this._meterTimer = null;
    this._meters.clear();
    this._audioLevelsRequested = false;
    this.audioLevels = null;
    this._audioLevelHistory.clear();
    this.emit('audioLevels', null);
  }

  _flushMeters() {
    this._meterTimer = null;
    const timestamp = Date.now();
    const frame = {inputs:{},rms:{},timestamp};
    for (const [id,data] of this._meters) {
      if (timestamp - data.time >= 1000) {
        this._meters.delete(id);
        this._audioLevelHistory.delete(id);
        continue;
      }
      if (id === 'master') frame.master = data.tuple;
      else frame.inputs[id] = data.tuple;
      frame.rms[id] = data.rms;
    }
    this.audioLevels = this._meters.size ? frame : null;
    this.emit('audioLevels',this.audioLevels);
    if (this._meters.size && !this._meterTimer) this._meterTimer = setTimeout(()=>this._flushMeters(),50);
  }

  _requestAudioLevels(atem) {
    const state = atem && atem.state;
    if (this._audioLevelsRequested || !state) return;
    if (!state.fairlight && (!state.audio?.channels || typeof atem.sendCommand !== 'function')) return;
    this._audioLevelsRequested = true;
    const session=this.sessionId;
    Promise.resolve().then(() => {
      if (session !== this.sessionId || atem !== this.atem) return;
      return state.fairlight ? atem.startFairlightMixerSendLevels() : atem.sendCommand(new ClassicAudioSendLevelsCommand(true));
    }).catch((err) => {
      if (session !== this.sessionId || atem !== this.atem) return;
      this._audioLevelsRequested = false;
      this._log('warn', 'Could not enable ATEM audio meters: ' + (err && err.message ? err.message : err));
    });
  }

  connect(ip) {
    if (ip && ip !== this.ip && this.atem) this.disconnect();
    if (ip) this.ip = ip;
    if (!this.ip) {
      this._log('error', 'No ATEM IP address set');
      return;
    }
    this.wantConnected = true;
    clearTimeout(this._retryTimer);
    try {
      if (!this.atem) this.atem = this._createAtem();
      this._log('info', 'Connecting to ATEM at ' + this.ip + ' ...');
      const driver=this.atem;
      const result = driver.connect(this.ip);
      if (result && typeof result.catch === 'function') {
        result.catch((e) => {
          if (driver !== this.atem || this.connected || !this.wantConnected) return;
          this.lastError = String((e && e.message) || e);
          this._log('error', 'Could not connect: ' + this.lastError);
          this.emit('state', this.snapshot());
          this._scheduleRetry();
        });
      }
    } catch (e) {
      this.lastError = String((e && e.message) || e);
      this._log('error', 'Could not start ATEM connection: ' + this.lastError);
      this._scheduleRetry();
    }
    this.emit('state', this.snapshot());
  }

  disconnect() {
    // Retire the driver before cleanup, which can emit synchronous or delayed events.
    const previous=this.atem;
    this.atem=null;
    this.sessionId = null;
    this.connected=false;
    this.wantConnected = false;
    this.lastError='';
    this._clearMeters();
    clearTimeout(this._retryTimer);
    clearTimeout(this._stateTimer);
    this._stateTimer=null;
    if (previous) {
      const warn=()=>this._log('warn','Could not close the previous ATEM connection cleanly');
      try {
        const closing=previous.destroy ? previous.destroy() : previous.disconnect?.();
        Promise.resolve(closing).catch(warn);
      } catch (e) {
        warn();
      }
    }
    this.emit('state', this.snapshot());
  }

  _scheduleRetry() {
    if (!this.wantConnected) return;
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => {
      if (this.wantConnected && !this.connected) this.connect();
    }, 3000);
  }

  _scheduleState() {
    if (this._stateTimer) return;
    this._stateTimer = setTimeout(() => {
      this._stateTimer = null;
      this.emit('state', this.snapshot());
    }, 30);
  }

  /** A small plain-object view of the ATEM state for the UI. */
  snapshot() {
    const base = {
      connected: this.connected,
      reconnecting: this.wantConnected && !this.connected,
      sessionId: this.sessionId,
      ip: this.ip,
      error: this.lastError,
      model: '',
      me: null,
      inputs: [],
      dsk: [],
      usk: [],
      macros: [],
      macroRecorder: { isRecording: false, macroIndex: -1 },
      macroPlayer: { isRunning: false, isWaiting: false, macroIndex: -1 },
      audio: []
    };
    const st = this.atem && this.atem.state;
    if (!this.connected || !st) return base;

    try {
      base.model = (st.info && (st.info.productIdentifier || st.info.model)) || 'ATEM';
      // _ver is the wire protocol revision, not the installed firmware.
      const api = st.info?.apiVersion;
      if (Number.isInteger(api) && api > 0 && api <= 0xffffffff)
        base.protocolVersion = (api >>> 16) + '.' + (api & 0xffff);
      // Only forward telemetry. The streaming service object contains a private key.
      if (st.streaming?.status) {
        const { state, error } = st.streaming.status;
        base.streaming = { state, error, bitrate: st.streaming.stats?.encodingBitrate, cache: st.streaming.stats?.cacheUsed };
      }
      if (st.recording?.status) {
        const { state, error, recordingTimeAvailable } = st.recording.status;
        base.recording = { state, error, seconds: recordingTimeAvailable };
      }

      const inputsObj = st.inputs || {};
      base.inputs = Object.keys(inputsObj)
        .map(Number)
        .filter((id) => id >= 1 && id <= 40)
        .sort((a, b) => a - b)
        .map((id) => ({
          id,
          shortName: inputsObj[id].shortName || 'IN ' + id,
          longName: inputsObj[id].longName || ''
        }));

      const mes = st.video && st.video.mixEffects;
      const me = Array.isArray(mes) ? mes[0] : mes && mes[0];
      if (me) {
        const props = me.transitionProperties || {};
        const style = props.nextStyle !== undefined ? props.nextStyle : props.style !== undefined ? props.style : 0;
        const settings = me.transitionSettings || {};
        const styleSettings = settings[STYLE_NAMES[style]] || {};
        const ftb = me.fadeToBlack || {};
        base.me = {
          program: me.programInput,
          preview: me.previewInput,
          style,
          rate: typeof styleSettings.rate === 'number' ? styleSettings.rate : null,
          inTransition: !!(me.transitionPosition && me.transitionPosition.inTransition),
          handlePosition: Number.isFinite(me.transitionPosition?.handlePosition)
            ? Math.max(0, Math.min(10000, me.transitionPosition.handlePosition)) : null,
          ftbFullyBlack: !!ftb.isFullyBlack,
          ftbInTransition: !!ftb.inTransition
        };
      }

      const dsks = st.video && st.video.downstreamKeyers;
      base.usk = describeKeys(me);
      const dskList = Array.isArray(dsks) ? dsks : dsks ? Object.values(dsks) : [];
      base.dsk = dskList.map((k) => ({ onAir: !!(k && k.onAir), inTransition: !!(k && k.inTransition) }));

      const macroProps = st.macro && st.macro.macroProperties;
      const macroEntries = Array.isArray(macroProps)
        ? macroProps.map((value, index) => [index, value])
        : macroProps && typeof macroProps === 'object' ? Object.entries(macroProps).map(([index, value]) => [Number(index), value]) : [];
      base.macros = macroEntries
        .map(([index, m]) => ({ index, name: m && m.name, used: !!(m && m.isUsed) }))
        .filter((m) => Number.isInteger(m.index) && m.index >= 0 && m.index < 100)
        .filter((m) => m.used)
        .map((m) => ({ index: m.index, name: m.name || 'Macro ' + (m.index + 1) }));
      const recorder = st.macro && st.macro.macroRecorder;
      const player = st.macro && st.macro.macroPlayer;
      if (recorder) base.macroRecorder = { isRecording: !!recorder.isRecording, macroIndex: Number.isInteger(recorder.macroIndex) ? recorder.macroIndex : -1 };
      if (player) base.macroPlayer = { isRunning: !!player.isRunning, isWaiting: !!player.isWaiting, macroIndex: Number.isInteger(player.macroIndex) ? player.macroIndex : -1 };
      // Classic audio mixer. A fader at the bottom is -Infinity, which JSON cannot carry, so report the lowest level the panel has.
      const channels = st.audio && st.audio.channels;
      if (st.audio?.monitor && st.audio.hasMonitor !== false) {
        const monitor = st.audio.monitor;
        base.monitor = { solo: !!monitor.solo, source: monitor.soloSource };
      }
      if (st.fairlight) {
        Object.assign(base, fairlight.snapshot(st.fairlight, inputsObj));
      } else if (channels && typeof channels === 'object') {
        if (st.audio.master && typeof st.audio.master.gain === 'number') base.audioMasterGain = Math.max(-60, st.audio.master.gain);
        base.audio = Object.keys(channels)
          .map(Number)
          .filter((id) => Number.isFinite(id) && channels[id])
          .sort((a, b) => a - b)
          .map((id) => {
            const c = channels[id];
            const input = inputsObj[id];
            return {
              id,
              name: id >= 1000 ? 'MIC ' + (id - 1000) : (input && input.shortName) || 'IN ' + id,
              gain: typeof c.gain === 'number' ? Math.max(-60, c.gain) : 0,
              mixOption: typeof c.mixOption === 'number' ? c.mixOption : 1
            };
          });
      }
    } catch (e) {
      this._log('error', 'Could not read ATEM state: ' + e.message);
    }
    const mode = this.atem && this.atem.videoMode;
    if (mode && mode.width && mode.height) base.stillResolution = { width: mode.width, height: mode.height };
    return base;
  }

  // The driver can reconnect with the same object, IP address and model.
  // A command started on an earlier connection must never continue on this one.
  _requireSession(id) {
    if (!this.connected || !this.atem) throw new Error('Not connected to the ATEM');
    if (!id || this.sessionId !== id) throw Error('ATEM connection changed. Check the live output and try again.');
  }

  /**
   * Puts a picture in the ATEM's media pool (slot 1) and shows it on Media Player 1.
   * rgba is width*height*4 bytes at the ATEM's own video size.
   */
  async uploadStill(width, height, rgba, title = false, session = this.sessionId) {
    this._requireSession(session);
    const a = this.atem;
    if (typeof a.uploadStill !== 'function') throw new Error('This version of the ATEM library cannot upload pictures. Load the still with ATEM Software Control instead.');
    const mode = a.videoMode;
    if (!mode || !mode.width || !mode.height) throw new Error('The ATEM has not reported its video format yet. Try again in a moment.');
    if (width !== mode.width || height !== mode.height || rgba.length !== width * height * 4) {
      throw new Error('The picture must be ' + mode.width + 'x' + mode.height + ' for this ATEM');
    }
    if (title) {
      if (this._titlePending) throw new Error('A title is already uploading');
      const check = () => {
        this._requireSession(session);
        const state = a.state;
        const dsk = state?.video?.downstreamKeyers?.[0];
        if (!this.connected || this.atem !== a || !dsk || !state.inputs?.[3010] || !state.inputs?.[3011] ||
            !(state.info?.mediaPool?.stillCount >= 2)) throw new Error('Requires DSK 1, Media Player 1 and two still slots');
        if (dsk.onAir || dsk.inTransition || dsk.properties?.tie || state.video.mixEffects?.[0]?.transitionPosition?.inTransition)
          throw new Error('Take DSK 1 off air, untie it and finish transitions before preparing a title');
        const visible = a.listVisibleInputs('program', 0);
        if (visible.includes(3010) || visible.includes(3011) ||
            state.media?.players?.some((p, i) => p?.sourceType === 1 && p.stillIndex === 1 && visible.includes(3010 + i * 10)))
          throw new Error('Media Player 1 or still slot 2 is on air');
      };
      this._titlePending = true;
      try {
        check();
        await a.uploadStill(1, rgba, 'StageTrellis lower third', '');
        check();
        await a.setMediaPlayerSource({ sourceType: 1, stillIndex: 1 }, 0);
        check();
        await a.setDownstreamKeyFillSource(3010, 0);
        check();
        await a.setDownstreamKeyCutSource(3011, 0);
        check();
        await a.setDownstreamKeyGeneralProperties({ preMultiply: true, invert: false }, 0);
        check();
        await a.setDownstreamKeyMaskSettings({ enabled: false }, 0);
        this._requireSession(session);
      } finally { this._titlePending = false; }
      return;
    }
    if (this._titlePending) throw new Error('Wait for the title upload to finish');
    // This version of the library takes plain RGBA pixels and does the colour conversion itself.
    await a.uploadStill(0, rgba, 'StageTrellis still', '');
    this._requireSession(session);
    await a.setMediaPlayerSource({ sourceType: 1, stillIndex: 0 }, 0); // 1 = Still
    this._requireSession(session);
    this._log('info', 'Sent the still to the ATEM (Media Player 1)');
  }

  _meState(a) {
    return (a.state && a.state.video && a.state.video.mixEffects && a.state.video.mixEffects[0]) || {};
  }

  // Fade to Black is a toggle, and the ATEM reports that a fade is running but not its direction.
  // Work it out from the last command sent here, or else from where the last fade ended.
  // shortcut: a fade reversed partway on another panel is missed, fix if the protocol ever reports direction.
  _headingToBlack(a) {
    const ftb = this._meState(a).fadeToBlack;
    const sent = this._ftbSent;
    if (sent && performance.now() < sent.until) return sent.toBlack; // the reports can still be from before it
    return ftb?.inTransition ? this._ftbToBlack ?? !this._ftbWasBlack : !!ftb?.isFullyBlack;
  }

  _trackFtb(a) {
    const ftb = this._meState(a).fadeToBlack;
    const sent = this._ftbSent;
    if (ftb?.inTransition) {
      // Keep inferred direction independent of a request that can still fail.
      if (sent) sent.sawTransition = true;
      if (sent?.until !== Infinity) this._ftbToBlack = this._headingToBlack(a);
    } else {
      this._ftbWasBlack = !!ftb?.isFullyBlack;
      this._ftbToBlack = undefined;
      // A bus update can repeat the starting endpoint during a rapid reversal.
      if (sent && sent.until !== Infinity && sent.toBlack === this._ftbWasBlack &&
          (sent.sawTransition || sent.startedBlack !== this._ftbWasBlack)) this._ftbSent = undefined;
    }
  }

  async _toggleFtb(a, me) {
    if (this._ftbSent?.until === Infinity) throw Error('A Fade to Black command is still pending.');
    const ftb = this._meState(a).fadeToBlack;
    const previous = this._ftbSent;
    const sent = this._ftbSent = {
      toBlack: !this._headingToBlack(a), startedBlack: !!ftb?.isFullyBlack,
      sawTransition: !!ftb?.inTransition, until: Infinity
    };
    try {
      sent.done = a.fadeToBlack(me);
      await sent.done;
      sent.until = performance.now() + 1000;
      if (this._ftbSent === sent) this._trackFtb(a);
    } catch (e) {
      if (this._ftbSent === sent) {
        // A refused reversal does not undo the previously accepted toggle.
        this._ftbSent = previous;
        this._trackFtb(a);
      }
      throw e;
    }
  }

  /** If Fade to Black is on the output is black, so no transition could ever be seen. Turn it off first. */
  async _clearFtb(a, me, beforeClear) {
    // Reversing an unconfirmed toggle could turn black ON if that toggle fails.
    const session = this.sessionId;
    while (this._ftbSent?.until === Infinity) {
      await this._ftbSent.done;
      this._requireSession(session);
      beforeClear?.();
    }
    if (!this._headingToBlack(a)) return;
    await this._toggleFtb(a, me);
    this._log('info', 'Fade to black was on, so it was turned off to bring the picture back');
  }

  // A command acknowledgement can arrive before the switcher's state update.
  // Auto acts on the current Preview, so never follow a stale take with Auto.
  async _take(a, me, session, id) {
    if (this._pendingTake?.session === session) throw Error('Another take is already pending. Check Program and Preview.');
    const initial = this._meState(a);
    const { programInput, previewInput } = initial;
    let prepared = false;
    const pending = { session, cancelled: false };
    const check = () => {
      this._requireSession(session);
      const current = this._meState(a);
      if (pending.cancelled) throw Error('Take cancelled by another command. Check Program and Preview.');
      if (!Number.isInteger(programInput) || current.programInput !== programInput)
        throw Error('Program changed or is unavailable. Take stopped.');
      if (current.transitionPosition?.inTransition || current.transitionPosition?.handlePosition > 0)
        throw Error('A transition is already in progress. Take stopped.');
      if (prepared && this._headingToBlack(a))
        throw Error('Fade to Black changed. Take stopped.');
      return current.previewInput;
    };
    this._pendingTake = pending;
    try {
      check();
      const checkPreview = () => {
        if (check() !== previewInput) throw Error('Preview changed while preparing the take.');
      };
      await this._clearFtb(a, me, checkPreview);
      prepared = true;
      checkPreview();
      if (programInput === id) return;
      const deadline = performance.now() + 1000;
      const unconfirmed = () => Error('The ATEM did not confirm Preview. Check the selected input.');
      let timeout;
      try {
        await Promise.race([
          a.changePreviewInput(id, me),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(unconfirmed()), 1000); })
        ]);
      } finally {
        clearTimeout(timeout);
      }
      for (;;) {
        const preview = check();
        if (performance.now() >= deadline) throw unconfirmed();
        if (preview === id) break;
        if (preview !== previewInput) throw Error('Preview changed while preparing the take.');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await this._autoTransition(a, me, session, () => {
        if (check() !== id) throw Error('Preview changed while preparing the take.');
      });
    } finally {
      if (this._pendingTake === pending) this._pendingTake = null;
    }
  }

  /** Starts an Auto transition, makes sure it will include the background, and says why if nothing happens. */
  async _autoTransition(a, me, session, beforeAuto) {
    this._requireSession(session);
    const st = this._meState(a);
    const props = st.transitionProperties || {};
    const selection = Array.isArray(props.nextSelection) ? props.nextSelection : [1];
    if (!selection.includes(1)) {
      await a.setTransitionStyle({ nextSelection: [1, ...selection] }, me);
      this._requireSession(session);
      this._log('info', 'The next transition did not include the background, so it was added');
    }
    const current = this._meState(a);
    const before = { program: current.programInput, preview: current.previewInput };
    if (before.program === before.preview) this._log('warn', 'Program and Preview are the same input, so an Auto transition has nothing to change');
    beforeAuto?.();
    await a.autoTransition(me);
    this._requireSession(session);
    // Check that the ATEM really started it, and explain if it did not.
    setTimeout(() => {
      try {
        if (this.sessionId !== session) return;
        const now = this._meState(a);
        const moved = (now.transitionPosition && (now.transitionPosition.inTransition || now.transitionPosition.handlePosition > 0)) || now.programInput !== before.program;
        if (!moved && before.program !== before.preview) {
          this._log('warn', 'The ATEM did not start the transition. Check that Fade to Black is off and that no other transition is already running.');
        }
      } catch (e) {
        /* diagnostics only */
      }
    }, 700);
  }

  /** Runs one named command. Throws a readable Error on failure. */
  async command(name, args = {}, session = this.sessionId) {
    this._requireSession(session);
    const a = this.atem;
    const me = 0;
    if (this._titlePending && ['dskOnAir','dskAuto'].includes(name)) throw new Error('Wait for the title upload to finish');
    if (this.macroTransferActive && ['macro','macroRecordStart','macroDelete'].includes(name))
      throw Error('Wait for the macro transfer to finish');
    // Supersede a pending take even when hardware feedback for a new command
    // has not arrived yet. Do not queue competing takes for later playback.
    if (this._pendingTake?.session === session && ['preview','program','auto','cut','ftb','macro'].includes(name))
      this._pendingTake.cancelled = true;
    if (['audioMasterGain','audioSolo','audioGain','audioMix'].includes(name)) {
      if (a.state?.fairlight) return fairlight.command(a,name,args);
      if (name !== 'audioMasterGain' && (!Number.isInteger(args.id) || !a.state?.audio?.channels?.[args.id])) throw Error('Invalid classic audio channel');
    }
    switch (name) {
      case 'startStreaming':
      case 'stopStreaming':
      case 'startRecording':
      case 'stopRecording': {
        const stream = name.endsWith('Streaming');
        const status = (stream ? a.state.streaming : a.state.recording)?.status;
        if (!status || typeof a[name] !== 'function') throw new Error('This ATEM does not report that output');
        const starting = name.startsWith('start');
        const allowed = stream ? (starting ? [1] : [2, 4]) : (starting ? [0] : [1]);
        if (!allowed.includes(status.state)) throw new Error('Output state changed. Check the switcher before trying again.');
        if (!stream && starting && status.error !== 2) throw new Error('Check the recording disk before starting.');
        await a[name]();
        break;
      }
      case 'program':
        await this._clearFtb(a, me);
        this._requireSession(session);
        await a.changeProgramInput(clampInt(args.id, 0, 65535), me);
        break;
      case 'take':
        await this._take(a, me, session, clampInt(args.id, 0, 65535));
        break;
      case 'preview':
        await a.changePreviewInput(clampInt(args.id, 0, 65535), me);
        break;
      case 'cut':
        await this._clearFtb(a, me);
        this._requireSession(session);
        await a.cut(me);
        break;
      case 'auto':
        await this._clearFtb(a, me);
        await this._autoTransition(a, me, session);
        break;
      case 'ftb':
        await this._toggleFtb(a, me);
        break;
      case 'style':
        await a.setTransitionStyle({ nextStyle: clampInt(args.style, 0, 3) }, me);
        break;
      case 'rate': {
        if (Number(args.style) > 3) throw new Error('The length of a Stinger comes from its clip. Set it in ATEM Software Control.');
        const frames = clampInt(args.frames, 1, 250);
        const style = clampInt(args.style === undefined ? 0 : args.style, 0, 3);
        const fn = RATE_SETTERS[style];
        if (typeof a[fn] !== 'function') throw new Error('This library version cannot set the rate for that transition style');
        await a[fn]({ rate: frames }, me);
        this._requireSession(session);
        // The ATEM keeps Fade to Black timing separately, so keep it matching.
        if (typeof a.setFadeToBlackRate === 'function') await a.setFadeToBlackRate(frames, me);
        break;
      }
      case 'upstream':
        await changeKey(a, args);
        break;
      case 'dskOnAir':
        await a.setDownstreamKeyOnAir(!!args.onAir, clampInt(args.index, 0, 3));
        break;
      case 'dskAuto':
        await a.autoDownstreamKey(clampInt(args.index, 0, 3));
        break;
      case 'macro':
        await a.macroRun(clampInt(args.index, 0, 99));
        break;
      case 'macroRecordStart': {
        if (typeof a.macroStartRecord !== 'function') throw new Error('This switcher does not support macro recording');
        const name = String(args.name || '').trim().slice(0, 64);
        const description = String(args.description || '').trim().slice(0, 128);
        if (!name) throw new Error('Enter a macro name before recording');
        await a.macroStartRecord(clampInt(args.index, 0, 99), name, description);
        break;
      }
      case 'macroRecordStop':
        if (typeof a.macroStopRecord !== 'function') throw new Error('This switcher does not support macro recording');
        await a.macroStopRecord();
        break;
      case 'macroStop':
        if (typeof a.macroStop !== 'function') throw new Error('This switcher does not support stopping macros');
        await a.macroStop();
        break;
      case 'macroDelete':
        if (typeof a.macroDelete !== 'function') throw new Error('This switcher does not support deleting macros');
        await a.macroDelete(clampInt(args.index, 0, 99));
        break;
      case 'audioSolo': {
        const audio = a.state?.audio;
        if (!audio?.monitor || audio.hasMonitor === false || typeof a.setClassicAudioMixerMonitorProps !== 'function')
          throw new Error('Monitor solo is unavailable on this switcher');
        if (!Number.isInteger(args.id) || !audio.channels?.[args.id] || typeof args.solo !== 'boolean')
          throw new Error('Invalid monitor channel');
        if (!args.solo && audio.monitor.soloSource !== args.id) throw new Error('Another channel is selected for solo');
        await a.setClassicAudioMixerMonitorProps(args.solo ? {solo:true, soloSource:args.id} : {solo:false});
        break;
      }
      case 'audioGain': {
        const gain = Math.min(6, Math.max(-60, Number(args.gain)));
        if (!Number.isFinite(gain)) throw new Error('Expected a gain in dB');
        await a.setClassicAudioMixerInputProps(clampInt(args.id, 0, 65535), { gain });
        break;
      }
      case 'audioMix':
        // 0 = off (muted), 1 = on, 2 = audio-follow-video
        await a.setClassicAudioMixerInputProps(clampInt(args.id, 0, 65535), { mixOption: clampInt(args.mixOption, 0, 2) });
        break;
      case 'audioMasterGain': {
        const gain = Math.min(6, Math.max(-60, Number(args.gain)));
        if (!Number.isFinite(gain)) throw new Error('Expected a master gain in dB');
        if (typeof a.setClassicAudioMixerMasterProps !== 'function') throw new Error('This switcher does not support a classic audio master fader');
        await a.setClassicAudioMixerMasterProps({ gain });
        break;
      }
      default:
        throw new Error('Unknown ATEM command: ' + name);
    }
    this._requireSession(session);
  }
}

module.exports = { AtemManager, STYLE_NAMES };
