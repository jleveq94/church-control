// Draws a readout on the schematic in the style chosen in its properties: text, LED, button, knob,
// fader or meter, filling whatever size it was given. `ro-live` marks the parts you operate; the rest
// of a compact readout is for dragging it around.
import { h, knob, typeIn, fmt, unitLabel, posOf, valAt, clamp } from './dsp-editors.js';

export function readoutBody(B, name, style, { label, showLabel = true, wide = false }) {
  const sp = B.spec(name), num = sp.type === 'float' || sp.type === 'int', ro = sp.mode === 'r';
  const say = v => num ? `${fmt(sp, Number(v) || 0)} ${unitLabel(sp)}`.trim() : sp.type === 'bool' ? (v ? sp.onText || 'On' : sp.offText || 'Off') : v == null || v === '' ? '—' : String(v);
  const lab = showLabel ? h('span', { class: 'ro-label' }, label) : null;
  const value = () => { const s = h('span', { class: 'ro-value' }); B.watch(name, v => { s.textContent = say(v); }); return s; };

  if (style === 'text' || style === 'led') {
    const val = value();
    if (style === 'text' && num && !ro) { val.classList.add('ro-live', 'ro-type'); val.title = 'Click to type a value'; val.addEventListener('click', () => typeIn(val, B, name)); }
    if (style === 'text' && name.endsWith('last_error')) val.classList.add('err');
    let dot = null;
    if (style === 'led') { dot = h('span', { class: 'led' }); B.watch(name, v => { dot.classList.toggle('on', !!v); dot.classList.toggle('bad', !v && /ok|safe|connected|online|running/.test(name)); }); }
    return h('div', { class: `ro ro-row${showLabel ? '' : ' solo'}` }, lab, h('span', { class: 'ro-val' }, dot, val));
  }

  if (style === 'button' || style === 'momentary') {
    const trigger = sp.type === 'trigger';
    const b = h('button', { class: 'ro-btn ro-live', disabled: ro || null }, showLabel || trigger ? h('span', { class: 'ro-btn-name' }, label) : null);
    if (!trigger) { const st = h('span', { class: 'ro-btn-state' }); b.append(st); B.watch(name, v => { b.classList.toggle('on', !!v); st.textContent = say(v); }); }
    if (/mute/.test(name)) b.classList.add('mute');
    if (style === 'momentary') {
      // Let go anywhere (or lose the pointer) and it turns off, even if this readout was redrawn meanwhile.
      b.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        B.set(name, true);
        const up = () => { for (const t of ['pointerup', 'pointercancel', 'blur']) removeEventListener(t, up); B.set(name, false); };
        for (const t of ['pointerup', 'pointercancel', 'blur']) addEventListener(t, up);
      });
    } else b.addEventListener('click', () => (trigger ? B.ctx.send({ t: 'set', addr: B.addr(name), value: true }) : B.set(name, !B.get(name))));
    return h('div', { class: 'ro' }, b);
  }

  if (style === 'combo') {
    const s = h('select', { class: 'dsel ro-combo ro-live', onchange: e => B.set(name, e.target.value) }, (sp.choices || []).map(c => h('option', { value: c }, c)));
    B.watch(name, v => { s.value = v; });
    return h('div', { class: 'ro ro-row' }, lab, s);
  }

  if (style === 'knob') {
    const k = knob(B, name, '', 'var(--ro-c, #39c5cf)');
    k.classList.add('ro-knob');
    const svg = k.querySelector('svg');
    svg.setAttribute('viewBox', '0 0 56 50'); svg.classList.add('ro-live');
    k.querySelector('.kn-val').classList.add('ro-live');
    return h('div', { class: 'ro ro-col' }, lab, k);
  }

  // Fader and meter: upright, or lying down when they're wider than they are tall (as in Q-SYS).
  const meter = style === 'meter';
  const fill = h('div', { class: 'ro-fill' }), cap = meter ? null : h('div', { class: 'ro-cap' });
  const track = h('div', { class: `${meter ? 'ro-meter' : 'ro-fader ro-live'}${/(^|\.)gr$/.test(name) ? ' gr' : ''}` }, fill, cap);
  B.watch(name, v => {
    const p = clamp(posOf(sp, Number(v) || 0), 0, 1) * 100;
    fill.style[wide ? 'width' : 'height'] = `${p}%`;
    if (cap) cap.style[wide ? 'left' : 'bottom'] = `${p}%`;
  });
  if (!meter) {
    track.title = 'Drag to change it · Shift: fine';
    // Moves by how far you drag, never jumping to the pointer: a stray click can't change a level.
    track.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault(); track.setPointerCapture(e.pointerId);
      const r = track.getBoundingClientRect(), len = wide ? r.width : r.height;
      let p = posOf(sp, Number(B.get(name))), last = wide ? e.clientX : e.clientY;
      const mv = ev => { const at = wide ? ev.clientX : ev.clientY; if (at === last) return; p = clamp(p + (wide ? at - last : last - at) / (len * (ev.shiftKey ? 4 : 1)), 0, 1); last = at; B.set(name, valAt(sp, p)); };
      const up = () => { for (const [t, f] of [['pointermove', mv], ['pointerup', up], ['pointercancel', up]]) track.removeEventListener(t, f); };
      for (const [t, f] of [['pointermove', mv], ['pointerup', up], ['pointercancel', up]]) track.addEventListener(t, f);
    });
  }
  const val = value();
  if (!meter) { val.classList.add('ro-live', 'ro-type'); val.title = 'Click to type a value'; val.addEventListener('click', () => typeIn(val, B, name)); }
  return h('div', { class: `ro ${wide ? 'ro-wide' : 'ro-col'}` }, lab, track, val);
}
