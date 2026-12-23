'use strict';
/**
 * The virtual switcher: a small ATEM-style switcher that runs inside StageTrellis itself, so the
 * multiview, switching and transitions work with no ATEM at all ("Build it from my cameras" mode).
 * It also holds the transition choice (style + length) at all times, so it can be adjusted even
 * while no ATEM is connected.
 *
 * It makes the same kind of snapshot the ATEM does, so the Switcher panel needs no special cases.
 * Every window (main and pop-outs) runs its own copy; commands are shared between windows with a
 * BroadcastChannel so they all agree.
 */
(function (root) {
  const STYLES = [0, 1, 2, 3]; // Mix, Dip, Wipe, DVE (push)
  const MAX_MS = 20000; // same ceiling as OBS
  const PREFS_KEY = 'stageTrellis.transitionPrefs';

  function loadPrefs(storage) {
    try {
      const p = JSON.parse(storage.getItem(PREFS_KEY) || '{}');
      let ms = 1000;
      if (Number.isInteger(p.ms) && p.ms >= 0 && p.ms <= MAX_MS) ms = p.ms;
      else if (Number.isInteger(p.rate) && p.rate >= 1 && p.rate <= 250) ms = Math.round((p.rate / 30) * 1000); // older versions stored frames
      return { style: STYLES.includes(p.style) ? p.style : 0, ms };
    } catch (e) {
      return { style: 0, ms: 1000 };
    }
  }

  /**
   * opts: now() ms clock, fps() frames per second used to turn "length in frames" into time,
   * storage (localStorage-like or null), channel (BroadcastChannel-like or null), onChange().
   */
  function createVirtualSwitcher(opts) {
    const now = opts.now || (() => Date.now());
    const fps = () => Number(opts.fps && opts.fps()) || 30;
    const storage = opts.storage || { getItem: () => null, setItem() {} };
    const changed = () => opts.onChange && opts.onChange();
    const say = (level, text) => opts.log && opts.log(level, text);
    const STYLE_LABELS = ['Mix', 'Dip', 'Wipe', 'Push'];
    const nameOf = (id) => {
      const i = inputs.find((x) => x.id === id);
      return i ? i.longName || i.shortName : 'Black';
    };
    const prefs = loadPrefs(storage);
    let inputs = [];
    let program = 0;
    let preview = 0;
    let transition = null; // { from, to, style, start, duration }
    let ftb = { on: false, from: 0, to: 0, start: 0, duration: 0 }; // fade to black
    let timer = null;
    let ftbTimer = null;

    function savePrefs() {
      try {
        storage.setItem(PREFS_KEY, JSON.stringify(prefs));
      } catch (e) {
        /* private mode: the choice just isn't remembered */
      }
    }

    const hasInput = (id) => id === 0 || inputs.some((i) => i.id === id);

    function finish() {
      clearTimeout(timer);
      timer = null;
      if (!transition) return;
      const { from, to } = transition;
      transition = null;
      program = to;
      preview = from;
      changed();
    }

    function ftbOpacity() {
      if (!ftb.duration) return ftb.to;
      const p = Math.min(1, Math.max(0, (now() - ftb.start) / ftb.duration));
      return ftb.from + (ftb.to - ftb.from) * p;
    }

    function finishFtb() {
      ftb.duration = 0;
      changed();
    }

    // Fade to black hides everything, so cutting or fading to another source brings the picture back.
    function clearFtb() {
      clearTimeout(ftbTimer);
      ftb = { on: false, from: 0, to: 0, start: 0, duration: 0 };
    }

    const commands = {
      program({ id }) {
        if (!hasInput(id)) return;
        clearFtb();
        transition = null;
        clearTimeout(timer);
        program = id;
      },
      // Switch to a source using the selected transition (what clicking the Program row does).
      take({ id }) {
        if (!hasInput(id) || transition) return;
        if (id === program) return;
        preview = id;
        commands.auto();
      },
      preview({ id }) {
        if (hasInput(id)) preview = id;
      },
      cut() {
        clearFtb();
        transition = null;
        clearTimeout(timer);
        [program, preview] = [preview, program];
      },
      auto() {
        if (transition) return;
        if (program === preview) return say('warn', 'Auto did nothing because Program and Preview are the same source. Choose a different Preview first.');
        clearFtb();
        if (prefs.ms === 0) return commands.cut(); // a zero-length transition is a cut
        const duration = prefs.ms;
        transition = { from: program, to: preview, style: prefs.style, start: now(), duration };
        say('info', 'Auto transition: ' + STYLE_LABELS[prefs.style] + ', ' + prefs.ms + ' ms, ' + nameOf(program) + ' to ' + nameOf(preview));
        timer = setTimeout(finish, duration);
      },
      ftb() {
        const from = ftbOpacity();
        const to = ftb.on ? 0 : 1;
        const duration = Math.max(1, prefs.ms);
        ftb = { on: to === 1, from, to, start: now(), duration };
        clearTimeout(ftbTimer);
        ftbTimer = setTimeout(finishFtb, duration);
      },
      style({ style }) {
        if (!STYLES.includes(style)) return;
        prefs.style = style;
        savePrefs();
      },
      rate({ ms, frames, style }) {
        if (Number.isFinite(ms)) prefs.ms = Math.min(MAX_MS, Math.max(0, Math.round(ms)));
        else if (Number.isInteger(frames) && frames >= 1 && frames <= 250) prefs.ms = Math.round((frames / fps()) * 1000);
        if (STYLES.includes(style)) prefs.style = style;
        savePrefs();
      }
    };

    function apply(name, args) {
      const fn = Object.prototype.hasOwnProperty.call(commands, name) ? commands[name] : null;
      if (!fn) return false; // keys, macros and audio need a real ATEM
      // Hidden windows run timers late. End a transition that is over first, or the windows disagree.
      if (transition && now() - transition.start >= transition.duration) finish();
      fn(args || {});
      changed();
      return true;
    }

    let gotState = false;
    let incoming = null; // state from another window, applied as soon as the inputs are known
    function applyIncoming() {
      if (!incoming || !inputs.length) return;
      const m = incoming;
      incoming = null;
      if (hasInput(m.program)) program = m.program;
      if (hasInput(m.preview)) preview = m.preview;
      if (m.prefs) Object.assign(prefs, loadPrefs({ getItem: () => JSON.stringify(m.prefs) }));
      if (m.transition && hasInput(m.transition.from) && hasInput(m.transition.to)) {
        transition = m.transition;
        clearTimeout(timer);
        timer = setTimeout(finish, transition.start + transition.duration - now());
      }
      // A window still running the previous version only sends its endpoint.
      const endpoint = m.ftbOn ? 1 : 0;
      ftb = m.ftb || { on: !!endpoint, from: endpoint, to: endpoint, start: 0, duration: 0 };
      clearTimeout(ftbTimer);
      if (ftb.duration) ftbTimer = setTimeout(finishFtb, ftb.start + ftb.duration - now());
    }

    function shareState() {
      // Each window's clock starts when it opens, so send how long a fade or transition has run, not when it began.
      const elapsed = (x) => x && { ...x, elapsed: now() - x.start };
      return { program, preview, prefs: { ...prefs }, ftbOn: ftb.on, ftb: elapsed(ftb), transition: elapsed(transition) };
    }

    if (opts.channel) {
      opts.channel.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'cmd' && typeof m.name === 'string') apply(m.name, m.args);
        else if (m.type === 'hello' && inputs.length) opts.channel.postMessage({ type: 'state', state: shareState() });
        else if (m.type === 'state' && m.state && !gotState) {
          gotState = true;
          incoming = m.state;
          for (const x of [incoming.ftb, incoming.transition]) if (x) x.start = now() - x.elapsed;
          applyIncoming();
          changed();
        }
      };
      opts.channel.postMessage({ type: 'hello' });
    }

    return {
      /** inputs: [{ id, shortName, longName }] */
      setInputs(list) {
        const first = !inputs.length;
        inputs = list;
        if (first || !hasInput(program)) program = list[0] ? list[0].id : 0;
        if (first || !hasInput(preview)) {
          const other = list.find((i) => i.id !== program);
          preview = other ? other.id : 0;
        }
        applyIncoming();
        changed();
      },
      command(name, args) {
        const handled = apply(name, args);
        if (handled && opts.channel) opts.channel.postMessage({ type: 'cmd', name, args });
        return handled;
      },
      prefs: () => ({ ...prefs }),
      /** For drawing: the running transition, and how far through it is (0..1). */
      transition() {
        if (!transition) return null;
        return { ...transition, p: Math.min(1, Math.max(0, (now() - transition.start) / transition.duration)) };
      },
      fadeToBlack: ftbOpacity,
      animating: () => !!transition || (ftb.duration > 0 && now() - ftb.start < ftb.duration + 50),
      snapshot() {
        return {
          connected: true,
          virtual: true,
          ip: '',
          error: null,
          model: 'Virtual switcher',
          inputs,
          dsk: [],
          macros: [],
          audio: [],
          me: {
            program,
            preview,
            style: prefs.style,
            rate: Math.min(250, Math.max(1, Math.round((prefs.ms * fps()) / 1000))),
            ms: prefs.ms,
            inTransition: !!transition,
            ftbFullyBlack: ftb.on && !(ftb.duration > 0 && now() - ftb.start < ftb.duration),
            ftbInTransition: ftb.duration > 0 && now() - ftb.start < ftb.duration
          }
        };
      },
      destroy() {
        clearTimeout(timer);
        clearTimeout(ftbTimer);
        if (opts.channel) opts.channel.onmessage = null;
      }
    };
  }

  createVirtualSwitcher.MAX_MS = MAX_MS;

  if (typeof module !== 'undefined' && module.exports) module.exports = { createVirtualSwitcher, loadPrefs };
  else (root.Hub = root.Hub || {}).createVirtualSwitcher = createVirtualSwitcher;
})(typeof window !== 'undefined' ? window : globalThis);
