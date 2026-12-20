'use strict';

// A Fairlight input can be split. Its signed 64-bit source ID must never pass through Number.
const sourceKey = (index, source) => 'fl:' + index + ':' + source;
const mixOptions = [1, 2, 4]; // Off, On, AFV
function sources(mixer) {
  const result = [];
  for (const [index, input] of Object.entries(mixer.inputs || {})) {
    for (const [source, channel] of Object.entries(input?.sources || {})) {
      const p = channel?.properties;
      if (!p || !Number.isFinite(p.faderGain) || !mixOptions.includes(p.mixOption)) continue;
      result.push({id:sourceKey(index,source), index:Number(index), source, p});
    }
  }
  return result;
}

function snapshot(mixer, inputs) {
  const channels = sources(mixer);
  const audio = channels.map(({id,index,source,p}) => {
    const name = inputs[index]?.shortName || (index >= 1001 && index <= 1002 ? 'MIC ' + (index-1000) : 'IN ' + index);
    const split = channels.filter(c=>c.index===index);
    return {
      id, name:split.length>1 ? name + ' / ' + (split.findIndex(c=>c.source===source)+1) : name,
      gain:p.faderGain/100, mixOption:mixOptions.indexOf(p.mixOption),
      supportedMixOptions:mixOptions.map((v,i)=>p.supportedMixOptions?.includes(v) ? i : -1).filter(i=>i>=0)
    };
  });
  const solo = mixer.solo;
  const master = mixer.master?.properties?.faderGain;
  return { audio, audioMixer:'Fairlight', audioMasterGain:Number.isFinite(master) ? master/100 : null,
    monitor:solo ? {solo:solo.solo, source:sourceKey(solo.index,solo.source)} : null };
}

function fader(gain) {
  if (!Number.isFinite(gain) || gain < -100 || gain > 6) throw Error('Fairlight gain must be between -100 and +6 dB');
  return {faderGain:Math.round(gain*100)};
}

async function command(atem,name,args) {
  const mixer = atem.state.fairlight;
  if (name === 'audioMasterGain') {
    if (!mixer.master?.properties) throw Error('Fairlight master is unavailable');
    return atem.setFairlightAudioMixerMasterProps(fader(args.gain));
  }
  const channel = sources(mixer).find(c=>c.id===args.id);
  if (!channel) throw Error('Fairlight source is unavailable');
  const {index,source,p} = channel;
  if (name === 'audioSolo') {
    if (!mixer.solo || typeof args.solo !== 'boolean') throw Error('Fairlight solo is unavailable');
    if (!args.solo && sourceKey(mixer.solo.index,mixer.solo.source)!==args.id) throw Error('Another channel is selected for solo');
    return atem.setFairlightAudioMixerMonitorSolo({solo:args.solo,index,source});
  }
  if (name === 'audioGain') return atem.setFairlightAudioMixerSourceProps(index,source,fader(args.gain));
  const mixOption = mixOptions[args.mixOption];
  if (!Number.isInteger(args.mixOption) || !mixOption || !p.supportedMixOptions?.includes(mixOption)) throw Error('Unsupported Fairlight mix option');
  return atem.setFairlightAudioMixerSourceProps(index,source,{mixOption});
}

// Normalize signed hundredths of a dB to the same amplitude scale as AMLv.
function sample(event) {
  if (event?.system !== 'fairlight' || !['master','source'].includes(event.type)) return;
  const values = ['leftLevel','rightLevel','leftPeak','rightPeak'].map(k=>event.levels?.[k]);
  if (!values.every(Number.isFinite)) return;
  const tuple = values.map(v => Math.round(32767 * Math.pow(10,Math.min(0,v)/2000)));
  return event.type === 'master' ? {master:tuple} : {inputs:{[sourceKey(event.index,event.source)]:tuple}};
}
module.exports = {snapshot,command,sample};
