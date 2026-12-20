'use strict';
/**
 * System tools: Quit, Factory reset, and the goodbye screen.
 * Factory reset deletes every file StageTrellis saved (settings, cameras, stills) through the server,
 * wipes everything this browser stored (layouts, presets, transition choices, the accepted Agreement),
 * then closes the program. The next start shows the Agreement again.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;
  let leaving = false;

  function wipeBrowserData() {
    try { Hub.clearPendingShow(); } catch (_) { /* Browser storage unavailable */ }
    for (const name of ['localStorage', 'sessionStorage']) {
      try {
        window[name].clear();
      } catch (e) {
        /* blocked storage has nothing to wipe */
      }
    }
  }

  /** Replaces the whole page with a calm final message. Safe to call more than once. */
  function showGoodbye(kind) {
    if (leaving) return;
    leaving = true;
    if (window.hub && window.hub.disconnect) window.hub.disconnect();
    if (Hub.streams && Hub.streams.stopAll) Hub.streams.stopAll();
    for (const v of document.querySelectorAll('video')) {
      try {
        if (v.srcObject) v.srcObject.getTracks().forEach((t) => t.stop());
      } catch (e) {
        /* already stopped */
      }
    }
    const reset = kind === 'reset';
    const screen = h(
      'main',
      { class: 'goodbye', role: 'status' },
      h(
        'section',
        { class: 'goodbye-card' },
        h('div', { class: 'terms-brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', null, 'STAGETRELLIS')),
        h('h1', null, reset ? 'Factory reset complete' : 'StageTrellis has stopped'),
        h(
          'p',
          null,
          reset
            ? 'All saved data was erased from this computer and the program was closed. The next time you start StageTrellis it will ask you to accept the Agreement again.'
            : 'Your settings were saved and the program was closed. Start it again from its launcher whenever you need it.'
        ),
        h('p', { class: 'hint' }, 'You can close this browser tab now.')
      )
    );
    document.body.replaceChildren(screen);
    document.title = 'StageTrellis - stopped';
    // Pop-out windows can close themselves. The main tab usually cannot, which is why the message stays.
    try {
      if (window.opener) window.close();
    } catch (e) {
      /* ignore */
    }
  }
  Hub.showGoodbye = showGoodbye;

  Hub.quit = async function () {
    if (Hub.locked) return { ok: false, error: 'Panel is locked' };
    const r = await window.hub.quit();
    if (r && r.ok === false) {
      Hub.log('error', r.error);
      return r;
    }
    showGoodbye('quit');
    return r;
  };

  Hub.factoryReset = async function (word) {
    const r = await window.hub.factoryReset(word);
    if (r && r.ok === false) return r;
    wipeBrowserData();
    showGoodbye('reset');
    return r;
  };

  // Another window (or this one) did a factory reset: wipe this window's data too, then say goodbye.
  window.hub.onFactoryReset(() => {
    wipeBrowserData();
    showGoodbye('reset');
    setTimeout(wipeBrowserData, 500); // in case a late write slipped in
  });

  function updatePanel() {
    const api=window.stageUpdates;
    if (!api || Hub.isPopout) return [];
    const info=h('p',{class:'hint',role:'status'},'Loading update status…');
    const button=h('button',{class:'btn small',type:'button',hidden:true});
    const section=h('section',null,h('h3',null,'StageTrellis '+Hub.version),info,button);
    function display({phase,message}) {
      info.textContent=message;
      const next=phase==='ready'?'install':phase==='available'?'download':'check';
      button.hidden=['disabled','checking','downloading','installing'].includes(phase);
      button.textContent={check:'Check for updates',download:'Download update',install:'Restart and install'}[next];
      button.disabled=false;
      button.onclick=()=>{if (!Hub.locked) refresh(next);};
    }
    const update=e=>display(e.detail);
    window.addEventListener('stage:update-status',update);
    const observer=new MutationObserver(()=>{
      if (!section.isConnected) {
        window.removeEventListener('stage:update-status',update);
        observer.disconnect();
      }
    });
    observer.observe(document.body,{childList:true,subtree:true});
    async function refresh(action='status') {
      button.disabled=true;
      try {
        display(await api[action]());
      } catch { info.textContent='Update service unavailable.'; }
    }
    refresh();
    return [section];
  }

  Hub.renderSystemPane = function () {
    const status = h('div', { class: 'hint', role: 'status' });
    const word = h('input', { type: 'text', id: 'reset-word', autocomplete: 'off', spellcheck: 'false', placeholder: 'Type RESET here' });
    const go = h('button', { class: 'btn danger-solid', type: 'button', disabled: true }, 'Erase everything and close');
    word.addEventListener('input', () => {
      go.disabled = word.value.trim() !== 'RESET';
    });
    go.addEventListener('click', async () => {
      go.disabled = true;
      status.textContent = 'Erasing...';
      status.classList.remove('bad');
      const r = await Hub.factoryReset(word.value.trim());
      if (r && r.ok === false) {
        status.textContent = r.error;
        status.classList.add('bad');
        go.disabled = false;
      }
    });

    const quitBtn = Hub.confirmButton('Quit StageTrellis', 'Click again to quit', () => Hub.quit());
    const quitMsg = !Hub.isPopout
      ? [
          h('div', { class: 'pane-head' }, h('h3', null, 'Quit')),
          h('div', { class: 'hint' }, 'Saves your settings and closes the program. Anything you have on air from a connected ATEM stays as it is.'),
          h('div', { class: 'field' }, quitBtn)
        ]
      : [];

    return [
      ...updatePanel(),
      ...quitMsg,
      h('div', { class: 'pane-head danger-head' }, h('h3', null, 'Factory reset')),
      h(
        'div',
        { class: 'danger-box' },
        h('p', null, 'This permanently erases everything StageTrellis has stored on this computer, then closes the program:'),
        h(
          'ul',
          null,
          h('li', null, 'All settings, cameras and their presets'),
          h('li', null, 'Every uploaded still picture'),
          h('li', null, 'Saved window layouts and transition choices'),
          h('li', null, 'Your acceptance of the Agreement. You will be asked to accept it again next time.')
        ),
        h('p', null, 'It does not change anything inside your ATEM or cameras. It cannot be undone.'),
        h('div', { class: 'field' }, h('label', { for: 'reset-word' }, 'To confirm, type RESET'), h('div', { class: 'row' }, word, go)),
        status
      )
    ];
  };
})();
