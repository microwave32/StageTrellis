'use strict';
/**
 * A 2D joystick. Drag the knob anywhere inside the ring; it springs back to the centre on release.
 * onChange(x, y) gets values from -1 to 1 (x: right is positive, y: up is positive), shaped by the
 * dead zone and response curve from the settings, so a small push gives slow, precise movement.
 * Arrow keys work too when the joystick has focus (hold Shift for full speed).
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;
  const KNOB = 70; // px, matches .joy-knob in the stylesheet

  function shape(magnitude, response, deadzone) {
    if (magnitude <= deadzone) return 0;
    const t = (magnitude - deadzone) / (1 - deadzone);
    if (response === 'linear') return t;
    return response === 'precise' ? t * t * t : t * t;
  }

  Hub.createJoystick = function (opts) {
    const knob = h('div', { class: 'joy-knob' });
    const el = h(
      'div',
      {
        class: 'joystick',
        tabindex: '0',
        role: 'group',
        'aria-label': 'Pan and tilt joystick. Drag the knob, or use the arrow keys.'
      },
      h('span', { class: 'joy-mark up', 'aria-hidden': 'true' }),
      h('span', { class: 'joy-mark down', 'aria-hidden': 'true' }),
      h('span', { class: 'joy-mark left', 'aria-hidden': 'true' }),
      h('span', { class: 'joy-mark right', 'aria-hidden': 'true' }),
      knob
    );

    let disabled = false;
    let dragging = false;
    let last = { x: 0, y: 0 };
    const keys = new Set();

    function config() {
      const c = (opts.config && opts.config()) || {};
      return { response: c.response || 'gentle', deadzone: Number(c.deadzone) || 0.1 };
    }

    function emit(x, y) {
      if (x === last.x && y === last.y) return;
      last = { x, y };
      opts.onChange(x, y);
    }

    function place(dx, dy, radius) {
      knob.style.transform = dx || dy ? 'translate(' + dx * radius + 'px, ' + dy * radius + 'px)' : '';
    }

    function fromPointer(e) {
      const rect = el.getBoundingClientRect();
      const radius = rect.width / 2 - KNOB / 2;
      let dx = (e.clientX - (rect.left + rect.width / 2)) / radius;
      let dy = (e.clientY - (rect.top + rect.height / 2)) / radius;
      let mag = Math.hypot(dx, dy);
      if (mag > 1) {
        dx /= mag;
        dy /= mag;
        mag = 1;
      }
      place(dx, dy, radius);
      const c = config();
      const out = shape(mag, c.response, c.deadzone);
      emit(mag ? (dx / mag) * out : 0, mag ? (-dy / mag) * out : 0);
    }

    function release() {
      dragging = false;
      keys.clear();
      el.classList.remove('dragging');
      place(0, 0, 0);
      emit(0, 0);
    }

    el.addEventListener('pointerdown', (e) => {
      if (disabled || e.button > 0) return;
      dragging = true;
      el.classList.add('dragging');
      el.focus({ preventScroll: true });
      try {
        el.setPointerCapture(e.pointerId);
      } catch (err) {
        /* pointer already gone */
      }
      fromPointer(e);
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (dragging) fromPointer(e);
    });
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', () => dragging && release());
    el.addEventListener('blur', release);

    function fromKeys(shift) {
      const dx = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
      const dy = (keys.has('ArrowDown') ? 1 : 0) - (keys.has('ArrowUp') ? 1 : 0);
      const size = shift ? 1 : 0.55;
      const mag = Math.hypot(dx, dy) || 1;
      place((dx / mag) * size * 0.9, (dy / mag) * size * 0.9, (el.getBoundingClientRect().width / 2 - KNOB / 2));
      emit((dx / mag) * size, (-dy / mag) * size);
    }

    el.addEventListener('keydown', (e) => {
      if (disabled || !e.key.startsWith('Arrow')) return;
      keys.add(e.key);
      fromKeys(e.shiftKey);
      e.preventDefault();
    });
    el.addEventListener('keyup', (e) => {
      if (!e.key.startsWith('Arrow')) return;
      keys.delete(e.key);
      if (keys.size) fromKeys(e.shiftKey);
      else release();
      e.preventDefault();
    });

    const onHide = () => document.hidden && release();
    document.addEventListener('visibilitychange', onHide);

    return {
      el,
      release,
      destroy() {
        release();
        document.removeEventListener('visibilitychange', onHide);
      },
      setDisabled(value) {
        disabled = !!value;
        el.classList.toggle('disabled', disabled);
        el.setAttribute('aria-disabled', String(disabled));
        el.tabIndex = disabled ? -1 : 0;
        if (disabled) release();
      }
    };
  };
})();
