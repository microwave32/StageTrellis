'use strict';
/** First-run terms screen. The application modules are not loaded until acceptance is recorded. */
(function (root) {
  const ACCEPTANCE_KEY = 'stageTrellis.termsAcceptance';
  const TERMS_VERSION = '1';
  const APP_SCRIPTS = [
    'hub-client.js', 'panels.js', 'virtual.js', 'streams.js', 'cameras.js', 'ptz.js',
    'joystick.js', 'imaging.js', 'cameras-panels.js', 'keyers.js', 'windows.js', 'cues.js', 'setup.js', 'settings-ui.js',
    'camera-settings.js', 'stills-settings.js', 'show-storage.js', 'system.js', 'pro.js', 'help.js', 'workspace.js', 'guest.js', 'app.js'
  ];

  function readAcceptance(storage) {
    if (!storage) return null;
    try {
      const value = JSON.parse(storage.getItem(ACCEPTANCE_KEY) || 'null');
      if (!value || value.version !== TERMS_VERSION || typeof value.acceptedAt !== 'string' || !Number.isFinite(Date.parse(value.acceptedAt))) return null;
      return value;
    } catch (_) { return null; }
  }

  function saveAcceptance(storage, date = new Date()) {
    if (!storage) throw new Error('Browser storage is unavailable');
    const record = { version: TERMS_VERSION, acceptedAt: new Date(date).toISOString() };
    storage.setItem(ACCEPTANCE_KEY, JSON.stringify(record));
    return record;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ACCEPTANCE_KEY, TERMS_VERSION, readAcceptance, saveAcceptance };
    return;
  }
  if (!root.document) return;

  const doc = root.document;
  const gate = doc.getElementById('terms-gate');
  const app = doc.getElementById('app');
  const checkbox = doc.getElementById('terms-checkbox');
  const acceptButton = doc.getElementById('terms-accept');
  const status = doc.getElementById('terms-status');
  if (!gate || !app || !checkbox || !acceptButton || !status) return;

  function storage(name) {
    try { return root[name]; } catch (_) { return null; }
  }

  function showStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('error', isError);
    status.hidden = !message;
  }

  function loadApplication() {
    const splash=doc.getElementById('startup');
    const message=doc.getElementById('startup-status');
    const retry=doc.getElementById('startup-retry');
    gate.hidden = true;
    splash.hidden=false;
    message.textContent='Opening the switcher…';
    retry.addEventListener('click',()=>root.location.reload());
    app.hidden = false;
    function problem(text) {
      message.textContent=text+' Check that StageTrellis is running and the connection is available.';
      retry.hidden=false;
    }
    // Start watching before the first script. A slow connection can still finish.
    const timeout=root.setTimeout(()=>problem('Startup is taking longer than expected.'),12000);
    function failed(text) {
      root.clearTimeout(timeout);
      app.hidden=true;
      problem(text);
      retry.focus();
    }
    root.addEventListener('commandhub:failed',event=>failed(event.detail),{once:true});
    root.addEventListener('commandhub:ready',()=>{
      root.clearTimeout(timeout);
      splash.hidden=true;
    },{once:true});
    let index = 0;
    function next() {
      if (index >= APP_SCRIPTS.length) return;
      const filename = APP_SCRIPTS[index++];
      const script = doc.createElement('script');
      script.src = filename;
      script.onload = next;
      script.onerror = () => failed('StageTrellis could not load '+filename+'.');
      doc.body.appendChild(script);
    }
    next();
  }

  function priorAcceptance() {
    return readAcceptance(storage('localStorage')) || readAcceptance(storage('sessionStorage'));
  }

  const prior = priorAcceptance();
  if (prior) {
    loadApplication();
  } else {
    checkbox.addEventListener('change', () => { acceptButton.disabled = !checkbox.checked; });
    acceptButton.addEventListener('click', () => {
      if (!checkbox.checked) return;
      acceptButton.disabled = true;
      // An existing operator may have learned the original implicit key map.
      // Seed the new transition keys only on first use of an empty profile.
      const local=storage('localStorage');
      let firstUse=false;
      try { firstUse=local && !Object.keys(local).some(key=>key.startsWith('stageTrellis.')); } catch (_) {}
      let saved = false;
      try { saveAcceptance(local); saved = true; } catch (_) {}
      if (!saved) {
        try { saveAcceptance(storage('sessionStorage')); saved = true; } catch (_) {}
      }
      if (!saved) {
        showStatus('This browser could not save the acceptance record. Enable browser storage and try again.', true);
        acceptButton.disabled = false;
        return;
      }
      if (firstUse) try {
        local.setItem('stageTrellis.shortcuts.v1',JSON.stringify({
          cut:{code:'Enter',shift:false},auto:{code:'Space',shift:false}
        }));
      } catch (_) { /* Storage is unavailable. Keep the existing profile unchanged. */ }
      loadApplication();
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
