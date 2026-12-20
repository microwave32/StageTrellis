'use strict';
/** A stand-in for the atem-connection "Atem" class, used by the tests and the browser smoke test. */
class FakeAtem {
  constructor() {
    this.handlers = {};
    this.calls = [];
    this.state = {
      info: { productIdentifier: 'ATEM Mini Pro' },
      inputs: {
        1: { shortName: 'CAM1', longName: 'Wide' },
        2: { shortName: 'CAM2', longName: 'Pulpit' },
        3: { shortName: 'CAM3', longName: 'Choir' },
        4: { shortName: 'PC', longName: 'Slides' },
        1001: { shortName: 'MIC1', longName: 'Mic 1' }
      },
      video: {
        mixEffects: [
          {
            programInput: 1,
            previewInput: 2,
            transitionProperties: { nextStyle: 0 },
            transitionSettings: { mix: { rate: 30 } },
            fadeToBlack: { isFullyBlack: false },
            transitionPosition: { inTransition: false }
          }
        ],
        downstreamKeyers: [{ onAir: true }, { onAir: false }]
      },
      macro: { macroPlayer: { isRunning: false, isWaiting: false, macroIndex: 0 }, macroRecorder: { isRecording: false, macroIndex: 0 }, macroProperties: [{ isUsed: true, name: 'Start' }, { isUsed: false }] },
      audio: { master: { gain: 0 }, channels: { 1: { gain: -6, mixOption: 1 }, 2: { gain: 0, mixOption: 1 }, 1001: { gain: 0, mixOption: 0 } } }
    };

    const me = () => this.state.video.mixEffects[0];
    const changed = () => this.handlers.stateChanged && this.handlers.stateChanged();
    const record = (name) => async (...args) => {
      this.calls.push([name, ...args]);
    };

    this.changeProgramInput = async (id, ...rest) => {
      this.calls.push(['changeProgramInput', id, ...rest]);
      me().programInput = id;
      changed();
    };
    this.changePreviewInput = async (id, ...rest) => {
      this.calls.push(['changePreviewInput', id, ...rest]);
      me().previewInput = id;
      changed();
    };
    this.cut = async (...rest) => {
      this.calls.push(['cut', ...rest]);
      const p = me().programInput;
      me().programInput = me().previewInput;
      me().previewInput = p;
      changed();
    };
    this.autoTransition = async (...rest) => {
      this.calls.push(['autoTransition', ...rest]);
      const p = me().programInput;
      me().programInput = me().previewInput;
      me().previewInput = p;
      changed();
    };
    this.setClassicAudioMixerMonitorProps = async props => {
      this.calls.push(['setClassicAudioMixerMonitorProps', props]);
      Object.assign(this.state.audio.monitor, props);
      changed();
    };
    this.macroBytes = new Map([[0,Buffer.from('simulated ATEM macro')]]);
    this.downloadMacro = async index => this.macroBytes.get(index);
    this.uploadMacro = async (index,name,bytes)=>{
      this.calls.push(['uploadMacro',index,name]);
      this.macroBytes.set(index,bytes);
      this.state.macro.macroProperties[index]={name,isUsed:true};
      changed();
    };
    this.macroUpdateProperties = async (props,index)=>{
      Object.assign(this.state.macro.macroProperties[index],props);
      changed();
    };
    this.setClassicAudioMixerInputProps = async (id, props) => {
      this.calls.push(['setClassicAudioMixerInputProps', id, props]);
      Object.assign(this.state.audio.channels[id], props);
      changed();
    };
    this.setClassicAudioMixerMasterProps = async (props) => {
      this.calls.push(['setClassicAudioMixerMasterProps', props]);
      Object.assign(this.state.audio.master, props);
      changed();
    };
    this.setDownstreamKeyOnAir = async (onAir, index) => {
      this.calls.push(['setDownstreamKeyOnAir', onAir, index]);
      this.state.video.downstreamKeyers[index].onAir = onAir;
      changed();
    };
    for (const name of ['fadeToBlack', 'setTransitionStyle', 'setMixTransitionSettings', 'autoDownstreamKey', 'macroRun', 'macroStartRecord', 'macroStopRecord', 'macroStop', 'macroDelete']) {
      this[name] = record(name);
    }
  }

  on(event, fn) {
    this.handlers[event] = fn;
  }

  connect() {
    setImmediate(() => this.handlers.connected && this.handlers.connected());
    return Promise.resolve();
  }

  disconnect() {}
}

module.exports = { FakeAtem };
