'use strict';
(function () {
  const Hub = window.Hub;
  const h = Hub.h;
  const labels = { hue:'Hue', gain:'Gain', ySuppress:'Y suppression', lift:'Lift',
    foregroundLevel:'Foreground', backgroundLevel:'Background', keyEdge:'Edge', spillSuppression:'Spill', flareSuppression:'Flare' };
  Hub.createKeyControls = ctx => {
    const rows = h('div', { class: 'usk-list' });
    const status = h('div', { role: 'status', class: 'hint' });
    const el = h('div', { class: 'buses', hidden: true }, h('div', { class: 'label' }, 'Upstream keys'), rows, status);
    let last, signature, pending = false;
    async function send(index, action, value, field) {
      if (pending) return;
      pending = true;
      rows.inert = true;
      status.textContent = 'Sending…';
      try {
        const result = await ctx.send('upstream', { index, action, value, field });
        status.textContent = result?.ok === false ? result.error : '';
        if (result?.ok === false) { signature = null; update(last); }
      } finally { pending = false; rows.inert = false; }
    }
    function row(key) {
      const id = 'USK ' + (key.index + 1);
      const air = h('button', { class: 'btn small' + (key.onAir ? ' on-air' : ''), type:'button',
        'aria-pressed': String(key.onAir), onclick: () => {
          if (window.confirm('Take ' + id + (key.onAir ? ' off air?' : ' on air?'))) send(key.index, 'air', !key.onAir);
        } }, id + (key.onAir ? ' · On air' : ' · Off'));
      const fields = h('fieldset', { class:'usk-fields', disabled:key.onAir, 'aria-label':id + ' setup' });
      function select(title, action, current, options) {
        if (!options.some(([value]) => value === current)) options.unshift([current, 'Source ' + current]);
        const control = h('select', { 'aria-label':id + ' ' + title, onchange: () => send(key.index, action, Number(control.value)) },
          options.map(([value, text]) => h('option', { value, selected:current === value }, text)));
        fields.append(h('label', null, title, control));
      }
      select('Type', 'type', key.type, ['Luma','Chroma','Pattern','DVE'].map((name,i) => [i,name]).filter(([i]) => i !== 3 || key.dve));
      const sources = () => last.inputs.map(input => [input.id, input.longName || input.shortName]);
      select('Fill', 'fill', key.fill, sources());
      if (key.type === 0) select('Key source', 'cut', key.cut, sources());
      if (key.type === 1) for (const c of key.controls) {
        const output = h('output', null, c.value);
        const slider = h('input', { type:'range', min:0, max:c.max, value:c.value, 'aria-label':id + ' ' + labels[c.name],
          oninput: () => { output.textContent = slider.value; },
          onchange: () => send(key.index, 'chroma', Number(slider.value), c.name) });
        fields.append(h('label', { class:'usk-slider' }, labels[c.name], slider, output));
      }
      if (key.type === 3 && key.dve) {
        fields.append(h('div', { class:'pip-corners', role:'group', 'aria-label':'Picture-in-picture position' },
          ...['Top left','Top right','Bottom left','Bottom right'].map((name,i) =>
            h('button', { type:'button', class:'btn small', onclick: () => send(key.index, 'pip', ['tl','tr','bl','br'][i]) }, name))));
      }
      return h('div', { class:'usk-row' }, air, fields);
    }
    function update(snap) {
      last = snap;
      el.hidden = !snap?.connected || !snap.usk?.length || Hub.accessRole !== 'controller';
      if (el.hidden) return;
      const next = JSON.stringify([snap.usk, snap.inputs]);
      if (signature === next) return;
      signature = next;
      const focused = rows.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
      rows.replaceChildren(...snap.usk.map(row));
      if (focused) [...rows.querySelectorAll('[aria-label]')].find(node => node.getAttribute('aria-label') === focused)?.focus();
    }
    return { el, update };
  };
})();
