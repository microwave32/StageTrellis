'use strict';
/** Hardware telemetry only. Guests never mount capture streams or command panels. */
(function () {
  const Hub = window.Hub, h = Hub.h;
  const streamStates = { 1:'Off', 2:'Connecting', 4:'On air', 32:'Stopping' };
  const recordStates = { 0:'Idle', 1:'Recording', 128:'Stopping' };
  const diskErrors = { 0:'No disk', 4:'Disk full', 8:'Disk error', 16:'Format required', 32:'Dropping frames' };

  function readout(label, kind) {
    const value = h('strong'), detail = h('span');
    const el = h('section', { class:'monitor-cell ' + kind }, h('h2', null, label), value, detail);
    function show(text, note = '', active = false) {
      if (value.textContent !== text) value.textContent = text;
      if (detail.textContent !== note) detail.textContent = note;
      el.classList.toggle('active', active);
    }
    return { el, show };
  }

  Hub.createGuestMonitor = () => {
    const status = h('span', { class:'monitor-connection', role:'status' });
    const preview = readout('Preview','monitor-preview'), program = readout('Program','monitor-program');
    const inputs = h('section', { class:'monitor-inputs', 'aria-label':'Input tally' });
    const stream = readout('Streaming','monitor-stream'), disk = readout('Recording','monitor-record');
    const keys = readout('Keys on air','monitor-keys');
    const tracks = ['L','R'].map(side => {
      const fill = h('i'), peak = h('b');
      const el = h('div', null, side, h('span', null, fill, peak));
      return { el, fill, peak };
    });
    const meterStatus = h('span');
    const master = h('section', { class:'monitor-cell monitor-master' },
      h('h2', null, 'Master audio'), ...tracks.map(t => t.el), meterStatus);
    const offline = h('p', { class:'monitor-notice' }, 'Virtual video stays on the host. This screen shows ATEM status and tally.');
    const el = h('main', { class:'guest-monitor' },
      h('header', null, h('span', { class:'brand-mark', 'aria-hidden':'true' }),
        h('h1', null, 'ATEM monitor'), h('span', { class:'guest-badge' }, 'READ ONLY'),
        Hub.operator && h('span', { class:'monitor-operator' }, Hub.operator), status),
      offline,
      h('div', { class:'monitor-wall' },
        h('div', { class:'monitor-buses' }, preview.el, program.el),
        inputs,
        h('div', { class:'monitor-outputs' }, master, keys.el, disk.el, stream.el)));

    let connected = false, previousInputs, timeout;
    function audioLevels(levels) {
      clearTimeout(timeout);
      const sample = connected && levels?.master;
      const peak = sample ? Math.max(sample[2], sample[3]) : 0;
      const clipping = peak >= 32600;
      const label = !sample ? 'No level data' : clipping ? 'Clipping' :
        peak > 0 ? 'Peak ' + (20 * Math.log10(peak / 32767)).toFixed(1) + ' dBFS' : 'Silent';
      if (meterStatus.textContent !== label) meterStatus.textContent = label;
      master.classList.toggle('active', clipping);
      for (const [i, track] of tracks.entries()) {
        const rms = sample ? levels.rms?.master?.[i] ?? sample[i] / 32767 : 0;
        const hold = sample ? sample[i + 2] / 32767 : 0;
        track.fill.style.width = 100 * Math.min(1, Math.max(0, rms || 0)) + '%';
        track.peak.hidden = !hold;
        track.peak.style.left = 100 * Math.min(1, Math.max(0, hold || 0)) + '%';
      }
      if (sample) timeout = setTimeout(() => audioLevels(null), 2000);
    }

    function update(snap) {
      connected = !!(snap?.connected && snap.me);
      const connection = !connected ? 'No ATEM connected' : snap.model || 'ATEM connected';
      if (status.textContent !== connection) status.textContent = connection;
      status.classList.toggle('online', connected);
      offline.hidden = connected;
      const me = connected ? snap.me : {};
      const sources = connected ? snap.inputs || [] : [];
      const sourceName = id => {
        const input = sources.find(source => source.id === id);
        return input?.longName || input?.shortName || (id === 0 ? 'Black' : id != null ? 'Source ' + id : '—');
      };
      const sourceDetail = id => sources.some(s => s.id === id) ? 'Input ' + id : '';
      const black = me.ftbFullyBlack && !me.ftbInTransition;
      preview.show(sourceName(me.preview), sourceDetail(me.preview), me.preview != null);
      program.show(black ? 'Black' : sourceName(me.program),
        me.ftbInTransition ? 'Fading' : black ? 'Fade to black' : me.inTransition ? 'In transition' : sourceDetail(me.program),
        me.program != null);

      // Keep the input tiles mounted across unrelated switcher and output updates.
      const signature = JSON.stringify([sources, me.program, me.preview, black]);
      if (signature !== previousInputs) {
        previousInputs = signature;
        inputs.hidden = !sources.length;
        inputs.replaceChildren(...sources.map(({id}) => {
          const pgm = !black && me.program === id, pvw = me.preview === id;
          return h('div', { class:'monitor-cell' + (pgm ? ' pgm' : '') + (pvw ? ' pvw' : '') },
            h('span', null, 'Input ' + id), h('strong', null, sourceName(id)),
            h('div', null, pgm && h('b', null, 'Program'), pvw && h('em', null, 'Preview')));
        }));
      }
      const s = connected && snap.streaming, r = connected && snap.recording;
      const stats = [];
      if (Number.isFinite(s?.bitrate)) stats.push((s.bitrate / 1e6).toFixed(2) + ' Mb/s');
      if (Number.isFinite(s?.cache)) stats.push(s.cache + '% cache');
      stream.show(streamStates[s?.state] || '—', s?.error ? 'Stream error ' + s.error : stats.join(' · '), s?.state === 4);
      const remaining = Number.isFinite(r?.seconds) && r.seconds >= 0 && r.seconds < 0xffffffff
        ? Math.floor(r.seconds / 60) + ' min left' : '';
      disk.show(recordStates[r?.state] || '—', diskErrors[r?.error] || remaining, r?.state === 1);
      const usk = connected ? snap.usk || [] : [], dsk = connected ? snap.dsk || [] : [];
      const up = usk.filter(k => k.onAir).length, down = dsk.filter(k => k.onAir).length;
      if (usk.length || dsk.length) keys.show(String(up + down), up + ' upstream · ' + down + ' downstream', up + down > 0);
      else keys.show('—');
      if (!connected) audioLevels(null);
    }

    audioLevels(null);
    return { el, update, audioLevels, settingsChanged() {}, destroy() { clearTimeout(timeout); } };
  };
})();
