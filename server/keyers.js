'use strict';

const classic = { hue: 3599, gain: 1000, ySuppress: 1000, lift: 1000 };
const advanced = { foregroundLevel: 1000, backgroundLevel: 1000, keyEdge: 1000, spillSuppression: 1000, flareSuppression: 1000 };

function describeKeys(me) {
  return Object.entries(me?.upstreamKeyers || {}).flatMap(([slot, key]) => {
    if (!key) return [];
    const properties = key.advancedChromaSettings?.properties || key.chromaSettings;
    const limits = key.advancedChromaSettings?.properties ? advanced : classic;
    const controls = Object.entries(limits).flatMap(([name, max]) =>
      Number.isInteger(properties?.[name]) ? [{ name, max, value: properties[name] }] : []);
    return [{ index: Number(slot), onAir: !!key.onAir, type: key.mixEffectKeyType,
      fill: key.fillSource, cut: key.cutSource, dve: !!key.dveSettings, controls }];
  });
}

async function changeKey(atem, args) {
  const me = atem.state.video?.mixEffects?.[0];
  const slot = args.index;
  const key = describeKeys(me).find(k => k.index === slot);
  if (!key) throw new Error('Upstream key unavailable');
  if (me.transitionPosition?.inTransition) throw new Error('Wait for the transition to finish');
  if (args.action === 'air' && typeof args.value === 'boolean') {
    return atem.setUpstreamKeyerOnAir(args.value, 0, slot);
  }
  if (key.onAir) throw new Error('Take this key off air before changing its settings');
  const value = args.value;
  switch (args.action) {
    case 'type':
      if (![0, 1, 2, 3].includes(value) || (value === 3 && !key.dve)) break;
      return atem.setUpstreamKeyerType({ mixEffectKeyType: value }, 0, slot);
    case 'fill':
    case 'cut':
      if (!Number.isInteger(value) || value < 0 || value > 65535 || !atem.state.inputs?.[value]) break;
      return args.action === 'fill' ? atem.setUpstreamKeyerFillSource(value, 0, slot) : atem.setUpstreamKeyerCutSource(value, 0, slot);
    case 'chroma': {
      const control = key.controls.find(c => c.name === args.field);
      if (key.type !== 1 || !control || !Number.isInteger(value) || value < 0 || value > control.max) break;
      const props = { [control.name]: value };
      return me.upstreamKeyers[slot].advancedChromaSettings?.properties
        ? atem.setUpstreamKeyerAdvancedChromaProperties(props, 0, slot)
        : atem.setUpstreamKeyerChromaSettings(props, 0, slot);
    }
    case 'pip': {
      if (key.type !== 3 || !key.dve || !['tl','tr','bl','br'].includes(value)) break;
      return atem.setUpstreamKeyerDVESettings({
        sizeX: 300, sizeY: 300, rotation: 0, maskEnabled: false,
        positionX: value[1] === 'l' ? -10000 : 10000,
        positionY: value[0] === 't' ? 5500 : -5500
      }, 0, slot);
    }
  }
  throw new Error('Invalid or unsupported upstream key setting');
}

module.exports = { describeKeys, changeKey };
