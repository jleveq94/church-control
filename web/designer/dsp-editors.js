// Console-style editors for audio blocks, opened by double-clicking a block on the schematic.
// Modelled on a digital console's processing screen (dLive-style): EQ graph with draggable bands,
// filter, gate and compressor curves with live meters, knobs and faders.
//
// ctx: { comp, values, send(msg) }. Values arrive through elements with data-livein + cc_set (see designer.js).
import { dspControls, EQ_TYPES, pinLabel } from '/shared/dsp-schema.js';

// ---------- small helpers ----------
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  for (const k of kids) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const posOf = (sp, v) => sp.taper === 'log' && sp.min > 0 ? Math.log(clamp(v, sp.min, sp.max) / sp.min) / Math.log(sp.max / sp.min) : (clamp(v, sp.min, sp.max) - sp.min) / (sp.max - sp.min);
const valAt = (sp, p) => { p = clamp(p, 0, 1); return sp.taper === 'log' && sp.min > 0 ? sp.min * Math.pow(sp.max / sp.min, p) : sp.min + p * (sp.max - sp.min); };
const roundTo = (sp, v) => { const d = sp.decimals ?? 2; const m = Math.pow(10, d); return Math.round(v * m) / m; };
function fmt(sp, v) {
  if (sp.type === 'bool') return v ? 'On' : 'Off';
  if (sp.type === 'enum') return String(v);
  if (sp.units === 'Hz') return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)}k` : `${Math.round(v)}`;
  if (sp.units === 'dB' && v <= sp.min && sp.min <= -60) return '−∞';
  const n = Number(v).toFixed(sp.decimals ?? 1);
  return sp.units === ':1' ? `${n}:1` : n;
}
const unitLabel = sp => (sp.units === ':1' ? '' : sp.units || '');

// Live binding: one hidden listener per address, calling fn(value) on every change.
class Binder {
  constructor(ctx, root) { this.ctx = ctx; this.root = root; this.raf = 0; this.redraws = new Set(); }
  get(name) { const pl = this.ctx.values[this.addr(name)]; return pl ? pl.v : this.spec(name)?.def; }
  addr(name) { return `${this.ctx.comp.id}.${name}`; }
  spec(name) { return this.ctx.specs.get(name); }
  watch(name, fn) {
    const n = h('i', { style: { display: 'none' } });
    n.dataset.livein = this.addr(name);
    n.cc_set = pl => fn(pl.v);
    this.root.append(n);
    fn(this.get(name));
  }
  redrawOn(names, fn) {
    const go = () => { if (this.raf) return; this.raf = requestAnimationFrame(() => { this.raf = 0; for (const f of this.redraws) f(); }); };
    this.redraws.add(fn);
    for (const n of names) this.watch(n, go);
  }
  set(name, value) {
    const sp = this.spec(name); if (!sp) return;
    if (sp.type === 'float' || sp.type === 'int') value = roundTo(sp, clamp(Number(value), sp.min, sp.max));
    const a = this.addr(name);
    // optimistic local update so graphs follow the mouse without waiting for the echo
    const pl = this.ctx.values[a] = { ...(this.ctx.values[a] || {}), v: value };
    document.querySelectorAll(`[data-livein="${CSS.escape(a)}"]`).forEach(n => n.cc_set?.(pl));
    this.ctx.send({ t: 'set', addr: a, value });
  }
}

// ---------- widgets ----------
// Marks an element as the control `name`, so it can be picked and dragged out of its panel (drag-out.js).
const tag = (el, name, kind, label) => { el.dataset.ctl = name; if (kind) el.dataset.kind = kind; if (label) el.dataset.label = label; return el; };
function knob(B, name, label, color = '#39c5cf') {
  const sp = B.spec(name); if (!sp) return h('div');
  const R = 20, cx = 28, cy = 26, a0 = 135, a1 = 405;
  const arcPath = (p) => { const a = (a0 + (a1 - a0) * p) * Math.PI / 180, s0 = a0 * Math.PI / 180;
    const large = (a1 - a0) * p > 180 ? 1 : 0;
    return `M${cx + R * Math.cos(s0)} ${cy + R * Math.sin(s0)} A${R} ${R} 0 ${large} 1 ${cx + R * Math.cos(a)} ${cy + R * Math.sin(a)}`; };
  const track = s('path', { d: arcPath(1), stroke: '#2b3038', 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round' });
  const valArc = s('path', { stroke: color, 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round' });
  const dot = s('circle', { r: 3.2, fill: '#e6e8ec' });
  const svg = s('svg', { width: 56, height: 50, class: 'kn-svg' }, track, valArc, s('circle', { cx, cy, r: 13, fill: '#2b3038' }), dot);
  const val = h('div', { class: 'kn-val', title: 'Click to type a value' });
  const box = h('div', { class: 'kn' }, h('div', { class: 'kn-label' }, label), svg, val);
  B.watch(name, v => {
    const p = posOf(sp, Number(v)), a = (a0 + (a1 - a0) * p) * Math.PI / 180;
    valArc.setAttribute('d', p > 0.002 ? arcPath(p) : '');
    dot.setAttribute('cx', cx + 9 * Math.cos(a)); dot.setAttribute('cy', cy + 9 * Math.sin(a));
    val.textContent = `${fmt(sp, Number(v))} ${unitLabel(sp)}`.trim();
  });
  svg.addEventListener('pointerdown', e => {
    e.preventDefault(); svg.setPointerCapture(e.pointerId);
    let p = posOf(sp, Number(B.get(name))), last = e.clientY;
    const mv = ev => { p = clamp(p + (last - ev.clientY) / (ev.shiftKey ? 800 : 200), 0, 1); last = ev.clientY; B.set(name, valAt(sp, p)); };
    const up = () => { svg.removeEventListener('pointermove', mv); svg.removeEventListener('pointerup', up); };
    svg.addEventListener('pointermove', mv); svg.addEventListener('pointerup', up);
  });
  svg.addEventListener('dblclick', () => B.set(name, sp.def));
  svg.addEventListener('wheel', e => { e.preventDefault(); B.set(name, valAt(sp, posOf(sp, Number(B.get(name))) - Math.sign(e.deltaY) * 0.01)); }, { passive: false });
  val.addEventListener('click', () => typeIn(val, B, name));
  return tag(box, name);
}

function typeIn(anchor, B, name) {
  const sp = B.spec(name);
  const inp = h('input', { class: 'kn-input', value: String(B.get(name)) });
  anchor.replaceWith(inp); inp.focus(); inp.select();
  let over = false; // Enter takes the box away, which also blurs it
  const done = commit => {
    if (over) return; over = true;
    if (commit) { let v = inp.value.trim().toLowerCase(); let n = parseFloat(v); if (/k$/.test(v)) n *= 1000; if (Number.isFinite(n)) B.set(name, n); }
    inp.replaceWith(anchor);
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
  inp.addEventListener('blur', () => done(true));
  void sp;
}

// A latching button. invert: lit when the control is false (e.g. "IN" lit when bypass is off).
function sw(B, name, label, { invert = false, color = '#39c5cf', cls = '' } = {}) {
  const b = h('button', { class: `sw ${cls}` }, label);
  B.watch(name, v => { const on = invert ? !v : !!v; b.classList.toggle('on', on); b.style.setProperty('--sw', color); });
  b.addEventListener('click', () => B.set(name, !B.get(name)));
  return tag(b, name);
}

function choice(B, name, labels) {
  const sp = B.spec(name);
  const sel = h('select', { class: 'dsel', onchange: e => B.set(name, e.target.value) }, (sp.choices || []).map((c, i) => h('option', { value: c }, labels?.[i] ?? c)));
  B.watch(name, v => { sel.value = v; });
  return tag(sel, name);
}

function meter(B, name, { height = 180, width = 12, label = '' } = {}) {
  const sp = B.spec(name);
  const fill = h('div', { class: 'mt-fill' }), peak = h('div', { class: 'mt-peak' });
  const bar = h('div', { class: 'mt', style: { height: height + 'px', width: width + 'px' } }, fill, peak);
  let hold = -100, holdT = 0;
  B.watch(name, v => {
    v = Number(v); const p = clamp(posOf(sp, v), 0, 1);
    fill.style.height = `${p * 100}%`;
    const now = performance.now();
    if (v >= hold || now - holdT > 1200) { hold = v; holdT = now; }
    peak.style.bottom = `${clamp(posOf(sp, hold), 0, 1) * 100}%`;
    peak.style.display = hold > sp.min + 0.5 ? 'block' : 'none';
  });
  return tag(label ? h('div', { class: 'mt-wrap' }, bar, h('div', { class: 'mt-label' }, label)) : bar, name);
}

function grMeter(B, name, { height = 150 } = {}) {
  const sp = B.spec(name);
  const fill = h('div', { class: 'gr-fill' });
  const bar = h('div', { class: 'gr', style: { height: height + 'px' } }, fill);
  B.watch(name, v => { fill.style.height = `${clamp(Number(v) / sp.max, 0, 1) * 100}%`; });
  return tag(h('div', { class: 'mt-wrap' }, bar, h('div', { class: 'mt-label' }, 'GR')), name);
}

function led(B, name, label, color = '#3fb950') {
  const d = h('span', { class: 'led' });
  B.watch(name, v => { d.style.background = v ? color : '#2b3038'; d.style.boxShadow = v ? `0 0 8px ${color}` : 'none'; });
  return tag(h('span', { class: 'led-wrap' }, d, label), name);
}

const SCALE = [12, 6, 0, -6, -12, -24, -40, -60];
function fader(B, name, { height = 260, label = '', meterName = null, muteName = null } = {}) {
  const sp = B.spec(name);
  const cap = h('div', { class: 'fd-cap' }), fillEl = h('div', { class: 'fd-fill' });
  const track = h('div', { class: 'fd-track', style: { height: height + 'px' } }, fillEl, cap);
  const marks = h('div', { class: 'fd-scale', style: { height: height + 'px' } }, SCALE.filter(d => d >= sp.min && d <= sp.max).map(d => h('span', { style: { bottom: `${posOf(sp, d) * 100}%` } }, d > 0 ? `+${d}` : `${d}`)));
  const val = h('div', { class: 'kn-val' });
  B.watch(name, v => { const p = posOf(sp, Number(v)); cap.style.bottom = `calc(${p * 100}% - 11px)`; fillEl.style.height = `${p * 100}%`; val.textContent = `${fmt(sp, Number(v))} ${unitLabel(sp)}`; });
  track.addEventListener('pointerdown', e => {
    e.preventDefault(); track.setPointerCapture(e.pointerId);
    const r = track.getBoundingClientRect();
    const onCap = e.target === cap;
    let p = onCap ? posOf(sp, Number(B.get(name))) : 1 - (e.clientY - r.top) / r.height, last = e.clientY;
    if (!onCap) B.set(name, valAt(sp, p));
    const mv = ev => { p = clamp(p + (last - ev.clientY) / (r.height * (ev.shiftKey ? 4 : 1)), 0, 1); last = ev.clientY; B.set(name, valAt(sp, p)); };
    const up = () => { track.removeEventListener('pointermove', mv); track.removeEventListener('pointerup', up); };
    track.addEventListener('pointermove', mv); track.addEventListener('pointerup', up);
  });
  track.addEventListener('dblclick', () => B.set(name, 0));
  val.addEventListener('click', () => typeIn(val, B, name));
  const row = h('div', { class: 'fd-row' }, marks, track, meterName ? meter(B, meterName, { height }) : null);
  return tag(h('div', { class: 'fd' }, label ? h('div', { class: 'kn-label' }, label) : null, row, val, muteName ? sw(B, muteName, 'MUTE', { color: '#f85149', cls: 'mute' }) : null), name);
}

// ---------- EQ math (same RBJ formulas as the engine) ----------
function coef(type, f, g, q, rate = 48000) {
  f = clamp(f, 10, rate * 0.45); q = clamp(q, 0.1, 20);
  const A = Math.pow(10, g / 40), w0 = 2 * Math.PI * f / rate, cs = Math.cos(w0), sn = Math.sin(w0), al = sn / (2 * q), sa = 2 * Math.sqrt(A) * al;
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 1: b0 = A * ((A + 1) - (A - 1) * cs + sa); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - sa); a0 = (A + 1) + (A - 1) * cs + sa; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sa; break;
    case 2: b0 = A * ((A + 1) + (A - 1) * cs + sa); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - sa); a0 = (A + 1) - (A - 1) * cs + sa; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sa; break;
    case 3: b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; break;
    case 4: b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; break;
    default: b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A;
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function magDb(c, f, rate = 48000) {
  const w = 2 * Math.PI * f / rate, cw = Math.cos(w), sw1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = c[0] + c[1] * cw + c[2] * c2, ni = -c[1] * sw1 - c[2] * s2, dr = 1 + c[3] * cw + c[4] * c2, di = -c[3] * sw1 - c[4] * s2;
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}
const BAND_COLORS = ['#f2cc60', '#f0883e', '#f85149', '#db61a2', '#a371f7', '#58a6ff', '#3fb950', '#39c5cf', '#e3b341', '#ff7b72', '#bc8cff', '#79c0ff', '#56d364', '#ffa657', '#d2a8ff', '#a5d6ff'];

// The EQ graph. bands: number of bands; filters: include HPF/LPF handles (channel strip).
function eqSection(B, { bands, filters = false, width = 640, height = 250, bypassName, side = false }) {
  const W = width, H = height, L = 34, Rr = 8, T = 10, Bm = 22, F0 = 20, F1 = 20000, G = 18;
  const fx = f => L + (Math.log10(f / F0) / Math.log10(F1 / F0)) * (W - L - Rr);
  const xf = x => F0 * Math.pow(F1 / F0, (x - L) / (W - L - Rr));
  const gy = g => T + (1 - (g + G) / (2 * G)) * (H - T - Bm);
  const yg = y => (1 - (y - T) / (H - T - Bm)) * 2 * G - G;
  const svg = s('svg', { width: W, height: H, class: 'eq-svg' });
  const grid = s('g');
  for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    grid.append(s('line', { x1: fx(f), x2: fx(f), y1: T, y2: H - Bm, class: 'eq-grid' }));
    grid.append(s('text', { x: fx(f), y: H - 6, class: 'eq-tick', 'text-anchor': 'middle' }, f >= 1000 ? `${f / 1000}k` : f));
  }
  for (const g of [18, 12, 6, 0, -6, -12, -18]) {
    grid.append(s('line', { x1: L, x2: W - Rr, y1: gy(g), y2: gy(g), class: g === 0 ? 'eq-zero' : 'eq-grid' }));
    grid.append(s('text', { x: L - 6, y: gy(g) + 4, class: 'eq-tick', 'text-anchor': 'end' }, g > 0 ? `+${g}` : g));
  }
  const fills = s('g'), total = s('path', { class: 'eq-total' }), handles = s('g');
  svg.append(grid, fills, total, handles);
  let selBand = 1;
  const N = 200, freqs = Array.from({ length: N }, (_, i) => F0 * Math.pow(F1 / F0, i / (N - 1)));
  const items = Array.from({ length: bands }, (_, i) => i + 1);
  const bandParam = (b, k) => B.get(`band.${b}.${k}`);
  const typeIdx = b => Math.max(0, EQ_TYPES.indexOf(bandParam(b, 'type')));
  function curves() {
    const eqOn = !B.get(bypassName);
    const parts = [];
    for (const b of items) {
      if (!eqOn || bandParam(b, 'bypass')) continue;
      const c = coef(typeIdx(b), Number(bandParam(b, 'frequency')), Number(bandParam(b, 'gain')), Number(bandParam(b, 'q')));
      parts.push({ b, c });
    }
    const filt = [];
    if (filters) {
      for (const [k, type] of [['hpf', 3], ['lpf', 4]]) {
        if (B.get(`${k}.bypass`)) continue;
        const f = Number(B.get(`${k}.frequency`)), steep = String(B.get(`${k}.slope`)).startsWith('24');
        if (steep) filt.push(coef(type, f, 0, 0.5412), coef(type, f, 0, 1.3066)); else filt.push(coef(type, f, 0, 0.7071));
      }
    }
    return { parts, filt };
  }
  function draw() {
    const { parts, filt } = curves();
    fills.innerHTML = '';
    for (const { b, c } of parts) {
      const d = freqs.map((f, i) => `${i ? 'L' : 'M'}${fx(f).toFixed(1)} ${gy(clamp(magDb(c, f), -G - 6, G + 6)).toFixed(1)}`).join('');
      fills.append(s('path', { d: `${d}L${fx(F1)} ${gy(0)}L${fx(F0)} ${gy(0)}Z`, fill: BAND_COLORS[b - 1], 'fill-opacity': b === selBand ? 0.28 : 0.12, stroke: 'none' }));
    }
    const all = [...parts.map(p => p.c), ...filt];
    total.setAttribute('d', freqs.map((f, i) => `${i ? 'L' : 'M'}${fx(f).toFixed(1)} ${gy(clamp(all.reduce((a, c) => a + magDb(c, f), 0), -G - 8, G + 8)).toFixed(1)}`).join(''));
    total.classList.toggle('off', !!B.get(bypassName));
    handles.innerHTML = '';
    const mk = (key, x, y, color, text, title) => {
      const g = s('g', { class: `eq-h${key === selBand ? ' sel' : ''}`, transform: `translate(${x},${y})`, 'data-h': key }, s('circle', { r: 10, fill: color }), s('text', { y: 4, 'text-anchor': 'middle' }, text), s('title', {}, title));
      handles.append(g);
    };
    if (filters) {
      for (const [k, t] of [['hpf', 'H'], ['lpf', 'L']]) {
        const on = !B.get(`${k}.bypass`), f = Number(B.get(`${k}.frequency`));
        mk(k, fx(f), gy(-12), on ? '#c9a227' : '#4b525d', t, `${k === 'hpf' ? 'High-pass' : 'Low-pass'} ${fmt({ units: 'Hz' }, f)} Hz — drag sideways; click to switch in/out`);
      }
    }
    for (const b of items) {
      const t = typeIdx(b), f = Number(bandParam(b, 'frequency')), g = t >= 3 ? 0 : Number(bandParam(b, 'gain'));
      const off = !!bandParam(b, 'bypass') || !!B.get(bypassName);
      mk(b, fx(f), gy(g), off ? '#4b525d' : BAND_COLORS[b - 1], String(b), `Band ${b}: ${EQ_TYPES[t]} ${fmt({ units: 'Hz' }, f)} Hz ${g.toFixed(1)} dB · drag; scroll for Q`);
    }
  }
  // drag handles
  svg.addEventListener('pointerdown', e => {
    const hEl = e.target.closest('[data-h]'); if (!hEl) return;
    e.preventDefault(); svg.setPointerCapture(e.pointerId);
    const key = hEl.dataset.h, r = svg.getBoundingClientRect();
    if (key === 'hpf' || key === 'lpf') {
      let moved = false;
      const mv = ev => { moved = true; B.set(`${key}.frequency`, xf(ev.clientX - r.left)); };
      const up = () => { svg.removeEventListener('pointermove', mv); svg.removeEventListener('pointerup', up); if (!moved) B.set(`${key}.bypass`, !B.get(`${key}.bypass`)); };
      svg.addEventListener('pointermove', mv); svg.addEventListener('pointerup', up);
      return;
    }
    const b = Number(key); selBand = b; showBand(); draw();
    const mv = ev => {
      B.set(`band.${b}.frequency`, xf(clamp(ev.clientX - r.left, L, W - Rr)));
      if (typeIdx(b) < 3) B.set(`band.${b}.gain`, clamp(yg(ev.clientY - r.top), -G, G));
    };
    const up = () => { svg.removeEventListener('pointermove', mv); svg.removeEventListener('pointerup', up); };
    svg.addEventListener('pointermove', mv); svg.addEventListener('pointerup', up);
  });
  svg.addEventListener('wheel', e => {
    const hEl = e.target.closest('[data-h]'); if (!hEl || isNaN(Number(hEl.dataset.h))) return;
    e.preventDefault();
    const b = Number(hEl.dataset.h), sp = B.spec(`band.${b}.q`);
    B.set(`band.${b}.q`, valAt(sp, posOf(sp, Number(bandParam(b, 'q'))) - Math.sign(e.deltaY) * 0.03));
  }, { passive: false });
  svg.addEventListener('dblclick', e => { const hEl = e.target.closest('[data-h]'); if (hEl && !isNaN(Number(hEl.dataset.h))) B.set(`band.${hEl.dataset.h}.gain`, 0); });
  // band strip under the graph
  const tabs = h('div', { class: 'eq-tabs' });
  const bandPanel = h('div', { class: 'eq-band' });
  function showBand() {
    tabs.innerHTML = '';
    for (const b of items) tabs.append(h('button', { class: `eq-tab${b === selBand ? ' sel' : ''}`, style: { '--bc': BAND_COLORS[b - 1] }, onclick: () => { selBand = b; showBand(); draw(); } }, String(b)));
    bandPanel.innerHTML = '';
    const b = selBand, c = BAND_COLORS[b - 1];
    bandPanel.append(
      h('div', { class: 'eq-band-col' }, h('div', { class: 'kn-label' }, `Band ${b}`), choice(B, `band.${b}.type`), sw(B, `band.${b}.bypass`, 'IN', { invert: true, color: c })),
      knob(B, `band.${b}.frequency`, 'Freq', c), knob(B, `band.${b}.gain`, 'Gain', c), knob(B, `band.${b}.q`, 'Width (Q)', c));
  }
  const names = [bypassName, ...items.flatMap(b => ['type', 'frequency', 'gain', 'q', 'bypass'].map(k => `band.${b}.${k}`))];
  if (filters) names.push('hpf.bypass', 'hpf.frequency', 'hpf.slope', 'lpf.bypass', 'lpf.frequency', 'lpf.slope');
  B.redrawOn(names, draw);
  showBand();
  if (side) { bandPanel.classList.add('vcol'); return h('div', { class: 'eq-side' }, svg, h('div', { class: 'eq-under vcol' }, tabs, bandPanel)); }
  return h('div', {}, svg, h('div', { class: 'eq-under' }, tabs, bandPanel));
}

// Dynamics transfer curve: comp, limiter or gate.
function dynGraph(B, { kind, prefix = '', size = 170, liveIn = null }) {
  const S = size, P = 18, lo = -60;
  const px = v => P + (v - lo) / -lo * (S - P - 6), py = v => S - P - (v - lo) / -lo * (S - P - 6);
  const svg = s('svg', { width: S, height: S, class: 'dyn-svg' });
  const g = s('g');
  for (const v of [-60, -48, -36, -24, -12, 0]) { g.append(s('line', { x1: px(v), x2: px(v), y1: py(lo), y2: py(0), class: 'eq-grid' }), s('line', { x1: px(lo), x2: px(0), y1: py(v), y2: py(v), class: 'eq-grid' })); }
  g.append(s('line', { x1: px(lo), y1: py(lo), x2: px(0), y2: py(0), class: 'dyn-unity' }));
  g.append(s('text', { x: px(-30), y: S - 3, class: 'eq-tick', 'text-anchor': 'middle' }, 'input dB'));
  const curve = s('path', { class: 'dyn-curve' }), thr = s('line', { class: 'dyn-thr' }), dot = s('circle', { r: 4, class: 'dyn-dot' });
  svg.append(g, curve, thr, dot);
  const N = (n) => `${prefix}${n}`;
  const names = kind === 'gate' ? ['threshold', 'range', 'bypass'] : kind === 'limiter' ? ['threshold', 'bypass'] : ['threshold', 'ratio', 'knee', 'makeup', 'bypass'];
  const draw = () => {
    const T = Number(B.get(N('threshold')));
    const out = x => {
      if (kind === 'gate') return x >= T ? x : x - Number(B.get(N('range')));
      const R = kind === 'limiter' ? 1000 : Number(B.get(N('ratio'))), W = kind === 'limiter' ? 0 : Number(B.get(N('knee'))), M = kind === 'limiter' ? 0 : Number(B.get(N('makeup')));
      const over = x - T, sl = 1 - 1 / R;
      let gr = over > 0 ? sl * over : 0;
      if (W > 0 && 2 * Math.abs(over) <= W) gr = sl * (over + W / 2) ** 2 / (2 * W); else if (W > 0 && 2 * over < -W) gr = 0;
      return x - gr + M;
    };
    const pts = []; for (let x = lo; x <= 0.001; x += 0.5) pts.push(`${pts.length ? 'L' : 'M'}${px(x).toFixed(1)} ${py(clamp(out(x), lo - 40, 6)).toFixed(1)}`);
    curve.setAttribute('d', pts.join('')); curve.classList.toggle('off', !!B.get(N('bypass')));
    thr.setAttribute('x1', px(T)); thr.setAttribute('x2', px(T)); thr.setAttribute('y1', py(lo)); thr.setAttribute('y2', py(0));
    svg.cc_out = out;
  };
  B.redrawOn(names.map(N), draw);
  if (liveIn) B.watch(liveIn, v => { v = clamp(Number(v), lo, 0); const o = svg.cc_out ? svg.cc_out(v) : v; dot.setAttribute('cx', px(v)); dot.setAttribute('cy', py(clamp(o, lo, 0))); dot.style.display = v > lo + 1 ? '' : 'none'; });
  else dot.style.display = 'none';
  // drag threshold line sideways
  svg.addEventListener('pointerdown', e => {
    e.preventDefault(); svg.setPointerCapture(e.pointerId);
    const r = svg.getBoundingClientRect();
    const mv = ev => B.set(N('threshold'), clamp(lo + (ev.clientX - r.left - P) / (S - P - 6) * -lo, B.spec(N('threshold')).min, B.spec(N('threshold')).max));
    mv(e);
    const up = () => { svg.removeEventListener('pointermove', mv); svg.removeEventListener('pointerup', up); };
    svg.addEventListener('pointermove', mv); svg.addEventListener('pointerup', up);
  });
  svg.append(s('title', {}, 'Drag to set the threshold'));
  return svg;
}

const section = (title, color, ...kids) => h('div', { class: 'sec', style: { '--sc': color } }, h('div', { class: 'sec-title' }, title), ...kids);
const row = (...k) => h('div', { class: 'krow' }, ...k);
const C = { input: '#8aa4c8', filt: '#c9a227', gate: '#3fb950', eq: '#39c5cf', comp: '#f0883e', delay: '#a371f7', out: '#e6e8ec' };

const mixerView = new Map(); // comp id -> 'console' | 'grid'

// Shared drag behaviour for a crosspoint: click = on/off, drag = level (turns it on), double-click = 0 dB.
function crossDrag(el, B, gn, on, axis) {
  el.addEventListener('pointerdown', e => {
    e.preventDefault(); el.setPointerCapture(e.pointerId);
    const sp = B.spec(gn); let p = posOf(sp, Number(B.get(gn))), lastX = e.clientX, lastY = e.clientY, moved = false;
    const mv = ev => {
      if (Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) > 3) moved = true;
      if (!moved) return;
      const d = axis === 'x' ? (ev.clientX - lastX) / 160 : (lastY - ev.clientY) / 300;
      p = clamp(p + d / (ev.shiftKey ? 4 : 1), 0, 1); lastX = ev.clientX; lastY = ev.clientY;
      B.set(gn, valAt(sp, p)); if (!B.get(on)) B.set(on, true);
    };
    const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); if (!moved) B.set(on, !B.get(on)); };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
  });
  el.addEventListener('dblclick', () => B.set(gn, 0));
}
function crossCell(B, gn, on) {
  const cell = h('td', { class: 'mx-x', title: 'Click: on/off · drag up/down: level · double-click: 0 dB · to drag it out, ⌘/Ctrl-click it first' });
  const label = h('span');
  B.redrawOn([on, gn], () => { const v = B.get(on); cell.classList.toggle('on', !!v); const g = Number(B.get(gn)); label.textContent = v ? (Math.abs(g) < 0.05 ? '0' : g.toFixed(0)) : ''; });
  cell.append(label);
  crossDrag(cell, B, gn, on, 'y');
  return tag(cell, gn);
}
// A console-style send: label, level bar and value; lit when the send is on.
function sendBar(B, gn, on, label) {
  const sp = B.spec(gn);
  const fill = h('div', { class: 'snd-fill' }), val = h('span', { class: 'snd-val' });
  const el = h('div', { class: 'snd', title: 'Click: on/off · drag sideways: level · double-click: 0 dB · to drag it out, ⌘/Ctrl-click it first' }, fill, h('span', { class: 'snd-name' }, label), val);
  B.redrawOn([on, gn], () => { const v = !!B.get(on), g = Number(B.get(gn)); el.classList.toggle('on', v); fill.style.width = `${posOf(sp, g) * 100}%`; val.textContent = v ? (g <= sp.min ? '−∞' : (Math.abs(g) < 0.05 ? '0' : g.toFixed(0))) : 'off'; });
  crossDrag(el, B, gn, on, 'x');
  return tag(el, gn);
}

// ---------- editors per block kind ----------
const EDITORS = {
  channel(B) {
    const input = section('Input', C.input, row(knob(B, 'trim', 'Trim', C.input), h('div', { class: 'kcol' }, sw(B, 'polarity', 'Ø', { color: C.input, cls: 'big' }), h('div', { class: 'kn-label' }, 'Polarity'))), h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '6px' } }, meter(B, 'meter.in', { height: 90, label: 'IN' })));
    const filt = section('Filters', C.filt,
      row(h('div', { class: 'kcol' }, h('div', { class: 'kn-label' }, 'High-pass'), sw(B, 'hpf.bypass', 'IN', { invert: true, color: C.filt }), choice(B, 'hpf.slope')), knob(B, 'hpf.frequency', 'HPF freq', C.filt)),
      row(h('div', { class: 'kcol' }, h('div', { class: 'kn-label' }, 'Low-pass'), sw(B, 'lpf.bypass', 'IN', { invert: true, color: C.filt }), choice(B, 'lpf.slope')), knob(B, 'lpf.frequency', 'LPF freq', C.filt)));
    const gate = section('Gate', C.gate,
      h('div', { class: 'dyn-top' }, dynGraph(B, { kind: 'gate', prefix: 'gate.', size: 150, liveIn: 'meter.in' }), h('div', { class: 'kcol' }, sw(B, 'gate.bypass', 'IN', { invert: true, color: C.gate }), led(B, 'gate.open', 'Open'))),
      row(knob(B, 'gate.threshold', 'Threshold', C.gate), knob(B, 'gate.range', 'Depth', C.gate), knob(B, 'gate.attack', 'Attack', C.gate)),
      row(knob(B, 'gate.hold', 'Hold', C.gate), knob(B, 'gate.release', 'Release', C.gate)));
    const eq = section('Parametric EQ', C.eq, h('div', { class: 'sec-head-right' }, sw(B, 'eq.bypass', 'EQ IN', { invert: true, color: C.eq })),
      eqSection(B, { bands: 6, filters: true, width: 770, height: 250, bypassName: 'eq.bypass', side: true }));
    const comp = section('Compressor', C.comp,
      h('div', { class: 'dyn-top' }, dynGraph(B, { kind: 'comp', prefix: 'comp.', size: 150 }), grMeter(B, 'comp.gr', { height: 140 }), h('div', { class: 'kcol' }, sw(B, 'comp.bypass', 'IN', { invert: true, color: C.comp }))),
      row(knob(B, 'comp.threshold', 'Threshold', C.comp), knob(B, 'comp.ratio', 'Ratio', C.comp), knob(B, 'comp.knee', 'Knee', C.comp)),
      row(knob(B, 'comp.attack', 'Attack', C.comp), knob(B, 'comp.release', 'Release', C.comp), knob(B, 'comp.makeup', 'Gain', C.comp)));
    const out = section('Output', C.out,
      h('div', { class: 'kcol' }, h('div', { class: 'kn-label' }, 'Delay'), sw(B, 'delay.bypass', 'IN', { invert: true, color: C.delay }), knob(B, 'delay.ms', 'ms', C.delay)),
      fader(B, 'gain', { height: 230, meterName: 'meter.out', muteName: 'mute' }));
    out.classList.add('sec-out');
    return h('div', { class: 'ed-grid ch' }, input, filt, gate, comp, out, eq);
  },
  peq(B, comp) {
    const bands = Number(comp.config?.bands) || 6;
    return h('div', { class: 'ed-grid one' }, section('Parametric EQ', C.eq, h('div', { class: 'sec-head-right' }, sw(B, 'bypass', 'EQ IN', { invert: true, color: C.eq })), eqSection(B, { bands, width: 680, height: 260, bypassName: 'bypass' })));
  },
  comp(B) {
    return h('div', { class: 'ed-grid one' }, section('Compressor', C.comp,
      h('div', { class: 'dyn-top' }, dynGraph(B, { kind: 'comp', size: 190 }), grMeter(B, 'gr', { height: 180 }), h('div', { class: 'kcol' }, sw(B, 'bypass', 'IN', { invert: true, color: C.comp }))),
      row(knob(B, 'threshold', 'Threshold', C.comp), knob(B, 'ratio', 'Ratio', C.comp), knob(B, 'knee', 'Knee', C.comp)),
      row(knob(B, 'attack', 'Attack', C.comp), knob(B, 'release', 'Release', C.comp), knob(B, 'makeup', 'Gain', C.comp))));
  },
  limiter(B) {
    return h('div', { class: 'ed-grid one' }, section('Limiter', C.comp,
      h('div', { class: 'dyn-top' }, dynGraph(B, { kind: 'limiter', size: 190 }), grMeter(B, 'gr', { height: 180 }), h('div', { class: 'kcol' }, sw(B, 'bypass', 'IN', { invert: true, color: C.comp }))),
      row(knob(B, 'threshold', 'Threshold', C.comp), knob(B, 'release', 'Release', C.comp))));
  },
  gate(B) {
    return h('div', { class: 'ed-grid one' }, section('Gate', C.gate,
      h('div', { class: 'dyn-top' }, dynGraph(B, { kind: 'gate', size: 190 }), h('div', { class: 'kcol' }, sw(B, 'bypass', 'IN', { invert: true, color: C.gate }), led(B, 'open', 'Open'))),
      row(knob(B, 'threshold', 'Threshold', C.gate), knob(B, 'range', 'Depth', C.gate), knob(B, 'attack', 'Attack', C.gate)),
      row(knob(B, 'hold', 'Hold', C.gate), knob(B, 'release', 'Release', C.gate))));
  },
  delay(B) {
    const ft = h('div', { class: 'kn-label', style: { marginTop: '6px' } });
    B.watch('delay', v => { ft.textContent = `≈ ${(Number(v) * 1.125).toFixed(1)} ft · ${(Number(v) * 0.343).toFixed(2)} m of air`; });
    return h('div', { class: 'ed-grid one' }, section('Delay', C.delay, row(sw(B, 'bypass', 'IN', { invert: true, color: C.delay }), knob(B, 'delay', 'Delay (ms)', C.delay)), ft));
  },
  gain(B, comp) {
    const ramp = B.spec('increase');
    const hold = (name, label) => {
      const b = h('button', { class: 'gc-big small', title: 'Click for one step; hold to ramp' }, label);
      const up = () => { b.classList.remove('on'); B.set(name, false); };
      b.addEventListener('pointerdown', e => { b.setPointerCapture?.(e.pointerId); b.classList.add('on'); B.set(name, true); });
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
      return tag(b, name);
    };
    const rampCol = ramp ? h('div', { class: 'kcol', style: { gap: '8px' } },
      hold('increase', '▲ Increase'), hold('decrease', '▼ Decrease'),
      knob(B, 'holdoff', 'Hold Off', C.out), knob(B, 'time', 'Time', C.out),
      B.spec('step') ? h('div', { class: 'kn-label' }, 'Step ', (() => { const v = tag(h('strong', { class: 'ro-src' }, '0'), 'step'); B.watch('step', x => { v.textContent = `${x ?? 0} / ${B.spec('step').max}`; }); return v; })()) : null) : null;
    return h('div', { class: 'ed-grid one' }, section('Gain', C.out, row(fader(B, 'gain', { height: 240, muteName: 'mute' }), h('div', { class: 'kcol' }, sw(B, 'invert', 'Ø', { color: C.input, cls: 'big' }), h('div', { class: 'kn-label' }, 'Polarity')), rampCol)));
  },
  vad(B, comp) {
    // A big speech lamp, a confidence bar with the threshold marked on it, and the settings.
    const lampEl = tag(h('div', { class: 'vad-lamp ro-src' }, 'QUIET'), 'voice');
    B.watch('voice', v => { lampEl.classList.toggle('on', !!v); lampEl.textContent = v ? 'SPEECH' : 'QUIET'; });
    const fill = h('div', { class: 'vad-fill' }), mark = h('div', { class: 'vad-mark' });
    B.watch('confidence', v => { fill.style.width = `${clamp(Number(v) || 0, 0, 100)}%`; });
    B.watch('threshold', v => { mark.style.left = `${clamp(Number(v) || 0, 0, 100)}%`; });
    const conf = h('div', { class: 'vad-conf', title: 'How sure the detector is that this is speech. Voice turns on when the bar passes the threshold mark.' }, fill, mark);
    const confText = tag(h('strong', { class: 'ro-src' }, '0%'), 'confidence'), floor = tag(h('strong', { class: 'ro-src' }, '—'), 'noise_floor');
    B.watch('confidence', v => { confText.textContent = `${Math.round(Number(v) || 0)}%`; });
    B.watch('noise_floor', v => { floor.textContent = Number(v) <= -99 ? '—' : `${Number(v).toFixed(0)} dB`; });
    const knobs = [knob(B, 'threshold', 'Threshold', C.gate), knob(B, 'hold', 'Hold', C.gate), knob(B, 'min_level', 'Min level', C.gate)];
    if (B.spec('lookahead')) knobs.push(knob(B, 'lookahead', 'Look-ahead', C.gate));
    return h('div', { class: 'ed-grid one' }, section('Voice detector', C.gate,
      h('div', { class: 'vad-top' }, lampEl, h('div', { class: 'vad-side' }, conf,
        h('div', { class: 'kn-label', style: { textAlign: 'left' } }, 'Confidence ', confText, ' · noise floor ', floor))),
      row(...knobs),
      h('div', { class: 'kn-label', style: { textAlign: 'left', marginTop: '8px', whiteSpace: 'normal' } },
        'Voice turns on while someone is talking and stays on for the Hold time after they stop. Steady sounds (music held under the speech, noise, tones) are learned as background. Raise the Threshold if music or noise sets it off; lower it if quiet talkers are missed. Below Min level, nothing counts as speech.')));
  },
  input(B, comp) { return ioStrips(B, comp, 'Dante inputs', 'Dante in'); },
  output(B, comp) { return ioStrips(B, comp, 'Dante outputs', 'Dante out'); },
  automix(B, comp) {
    const n = Number(comp.config?.channels) || 4;
    const strips = Array.from({ length: n }, (_, i) => h('div', { class: 'strip' }, h('div', { class: 'strip-name' }, pinLabel(comp.config, 'in', i + 1, `Mic ${i + 1}`)),
      h('div', { style: { display: 'flex', gap: '6px', alignItems: 'flex-end' } }, fader(B, `channel.${i + 1}.gain`, { height: 200, muteName: `channel.${i + 1}.mute` }), grMeter(B, `channel.${i + 1}.gr`, { height: 200 }))));
    strips.push(h('div', { class: 'strip master' }, h('div', { class: 'strip-name' }, 'Mix'), fader(B, 'gain', { height: 200, muteName: 'mute' })));
    return h('div', { class: 'ed-grid one' }, section('Gain-sharing automixer', C.eq, h('div', { class: 'kn-label', style: { margin: '-4px 0 8px' } }, 'The mic being spoken into stays up; the others come down. GR shows how far each mic is turned down right now.'), h('div', { class: 'strips' }, strips)));
  },
  mixer(B, comp) {
    const ins = Number(comp.config?.channels) || 8, outs = Number(comp.config?.outputs) || 2;
    const view = mixerView.get(comp.id) || (outs <= 8 && ins <= 32 ? 'console' : 'grid');
    const holder = h('div');
    const tabs = h('div', { class: 'view-tabs' }, ['console', 'grid'].map(v => h('button', { class: `sw tiny${v === view ? ' on' : ''}`, title: v === 'console' ? 'Channel strips with a send to each output, like a mixing desk' : 'Every input × output crosspoint in one grid', onclick: () => { mixerView.set(comp.id, v); const nb = EDITORS.mixer(B, comp); holder.closest('.ed-grid')?.replaceWith(nb); } }, v === 'console' ? 'Console' : 'Crosspoints')));
    const outStrips = Array.from({ length: outs }, (_, o) => h('div', { class: 'strip master' }, h('div', { class: 'strip-name' }, pinLabel(comp.config, 'out', o + 1, `Out ${o + 1}`)), fader(B, `output.${o + 1}.gain`, { height: 200, meterName: `output.${o + 1}.level`, muteName: `output.${o + 1}.mute` })));
    if (view === 'console') {
      const strips = [];
      for (let i = 1; i <= ins; i++) {
        const sends = h('div', { class: 'mx-sends' }, Array.from({ length: outs }, (_, o) => sendBar(B, `crosspoint.${i}.${o + 1}.gain`, `crosspoint.${i}.${o + 1}.on`, `→${o + 1}`)));
        strips.push(h('div', { class: 'strip' }, h('div', { class: 'strip-name' }, pinLabel(comp.config, 'in', i, `In ${i}`)), sends, fader(B, `input.${i}.gain`, { height: 170, muteName: `input.${i}.mute` })));
      }
      holder.append(h('div', { class: 'console' }, h('div', { class: 'console-ins' }, strips), h('div', { class: 'console-outs' }, outStrips)));
      return h('div', { class: 'ed-grid one' }, section('Mixer', C.eq, h('div', { class: 'sec-head-right' }, tabs),
        h('div', { class: 'kn-label', style: { textAlign: 'left', margin: '-2px 0 8px' } }, 'Each input strip has a send to every output: click a send to turn it on, drag sideways to set its level, double-click for 0 dB.'), holder));
    }
    const grid = h('table', { class: 'mx' });
    grid.append(h('tr', {}, h('th', {}), h('th', {}), Array.from({ length: outs }, (_, o) => h('th', {}, pinLabel(comp.config, 'out', o + 1, `Out ${o + 1}`)))));
    for (let i = 1; i <= ins; i++) {
      const tr = h('tr', {}, h('th', {}, pinLabel(comp.config, 'in', i, `In ${i}`)), h('td', { class: 'mx-in' }, knob(B, `input.${i}.gain`, '', C.input), sw(B, `input.${i}.mute`, 'M', { color: '#f85149', cls: 'tiny' })));
      for (let o = 1; o <= outs; o++) tr.append(crossCell(B, `crosspoint.${i}.${o}.gain`, `crosspoint.${i}.${o}.on`));
      grid.append(tr);
    }
    holder.append(h('div', { class: 'mx-wrap' }, grid));
    return h('div', { class: 'ed-grid mixer' }, section('Crosspoints', C.eq, h('div', { class: 'sec-head-right' }, tabs), holder), section('Outputs', C.out, h('div', { class: 'strips' }, outStrips)));
  },
  router(B, comp) {
    const ins = Number(comp.config?.channels) || 4, outs = Number(comp.config?.outputs) || 1;
    const style = comp.config?.selection || 'buttons'; // Q-SYS "Selection Controls"
    const inName = i => (i ? pinLabel(comp.config, 'in', i, `In ${i}`) : 'None');
    if (style === 'combo' || style === 'knob') {
      const rows = Array.from({ length: outs }, (_, k) => {
        const o = k + 1, name = `select.${o}`;
        let ctl;
        if (style === 'combo') {
          ctl = h('select', { class: 'rt-combo', onchange: e => B.set(name, Number(e.target.value)) }, Array.from({ length: ins + 1 }, (_, i) => h('option', { value: i }, inName(i))));
          B.watch(name, v => { ctl.value = String(Number(v) || 0); });
          tag(ctl, name);
        } else {
          const label = h('div', { class: 'kn-label' });
          B.watch(name, v => { label.textContent = inName(Number(v) || 0); });
          ctl = h('div', { class: 'kcol' }, knob(B, name, '', C.eq), label);
        }
        return h('div', { class: style === 'combo' ? 'rt-row' : 'kcol' }, h('div', { class: 'strip-name' }, pinLabel(comp.config, 'out', o, `Out ${o}`)), ctl);
      });
      return h('div', { class: 'ed-grid one' }, section('Router', C.eq, h('div', { class: style === 'combo' ? 'rt-list' : 'krow' }, rows)));
    }
    const grid = h('table', { class: 'mx' }, h('tr', {}, h('th', {}), Array.from({ length: ins + 1 }, (_, i) => h('th', {}, inName(i)))));
    for (let o = 1; o <= outs; o++) {
      const tr = h('tr', {}, tag(h('th', { class: 'ro-src' }, pinLabel(comp.config, 'out', o, `Out ${o}`)), `select.${o}`));
      for (let i = 0; i <= ins; i++) {
        const cell = h('td', { class: 'mx-x' });
        B.watch(`select.${o}`, v => cell.classList.toggle('on', Number(v) === i));
        cell.addEventListener('click', () => B.set(`select.${o}`, i));
        tr.append(cell);
      }
      grid.append(tr);
    }
    return h('div', { class: 'ed-grid one' }, section('Router', C.eq, h('div', { class: 'mx-wrap' }, grid)));
  },
  meter(B, comp) {
    const n = Number(comp.config?.channels) || 2;
    return h('div', { class: 'ed-grid one' }, section('Meters', C.out, h('div', { class: 'strips' }, Array.from({ length: n }, (_, i) => h('div', { class: 'strip' }, h('div', { class: 'strip-name' }, `${i + 1}`), h('div', { style: { display: 'flex', gap: '4px' } }, meter(B, `meter.${i + 1}`, { height: 200, label: 'RMS' }), meter(B, `peak.${i + 1}`, { height: 200, label: 'Peak' })))))));
  },
  siggen(B) {
    return h('div', { class: 'ed-grid one' }, section('Signal generator', C.delay,
      row(h('div', { class: 'kcol' }, h('div', { class: 'kn-label' }, 'Type'), choice(B, 'type'), sw(B, 'mute', 'ON', { invert: true, color: '#e3b341', cls: 'big' })), knob(B, 'frequency', 'Frequency', C.delay), fader(B, 'level', { height: 160 }))));
  },
};

function ioStrips(B, comp, title, pre) {
  const n = Number(comp.config?.channels) || 8, first = Number(comp.config?.first) || 1;
  return h('div', { class: 'ed-grid one' }, section(title, C.input, h('div', { class: 'strips' }, Array.from({ length: n }, (_, i) => h('div', { class: 'strip' },
    h('div', { class: 'strip-name' }, pinLabel(comp.config, comp.type === 'dsp-input' ? 'out' : 'in', i + 1, `${pre} ${first + i}`)), fader(B, `gain.${i + 1}`, { height: 180, meterName: `meter.${i + 1}`, muteName: `mute.${i + 1}` }), sw(B, `invert.${i + 1}`, 'Ø', { color: C.input, cls: 'tiny' }))))));
}

// Build the editor for a DSP component. Returns null for kinds without a console view.
export function dspEditor(comp, ctx) {
  const kind = comp.type.slice(4);
  const make = EDITORS[kind];
  if (!make) return null;
  const root = h('div', { class: 'dsp-ed' });
  const specs = new Map(dspControls(kind, comp.config));
  const B = new Binder({ ...ctx, comp, specs }, root);
  root.append(make(B, comp));
  return root;
}

// ---------- Global Caché: power / relay control screen ----------
export function globalCacheEditor(comp, ctx, live) {
  const root = h('div', { class: 'dsp-ed' });
  const specs = new Map((live?.controls || []).map(k => [k.name, { ...k, def: k.value }]));
  const B = new Binder({ ...ctx, comp, specs }, root);
  const has = n => specs.has(n);
  const statusLine = h('div', { class: 'gc-status' });
  B.redrawOn(['connected', 'status', 'last_error'], () => {
    statusLine.innerHTML = '';
    statusLine.append(led(B, 'connected', ''), h('span', {}, String(B.get('status') || '')));
    const err = B.get('last_error'); if (err) statusLine.append(h('span', { class: 'gc-err' }, ` · ${err}`));
  });
  const parts = [statusLine];
  const relays = [...specs.keys()].filter(n => /^relay\.\d+$/.test(n));
  if (relays.length) {
    const tiles = relays.map(n => {
      const label = specs.get(n).label || n;
      const tile = h('div', { class: 'gc-tile' });
      const btn = h('button', { class: 'gc-relay' }, h('div', { class: 'gc-relay-name' }, label), h('div', { class: 'gc-relay-state' }));
      B.watch(n, v => { btn.classList.toggle('on', !!v); btn.lastChild.textContent = v ? 'ON' : 'OFF'; });
      btn.addEventListener('click', () => B.set(n, !B.get(n)));
      tag(btn, n);
      tile.append(btn, h('div', { class: 'gc-tile-foot' }, h('span', { class: 'kn-label' }, n), has(`${n}.pulse`) ? tag(h('button', { class: 'sw tiny', onclick: () => ctx.send({ t: 'set', addr: `${comp.id}.${n}.pulse`, value: true }) }, 'PULSE'), `${n}.pulse`) : null));
      return tile;
    });
    const seqState = tag(h('span', { class: 'gc-seq-state ro-src' }), 'sequence.state');
    B.watch('sequence.state', v => { seqState.textContent = v || ''; });
    const trig = (n, label, cls) => tag(h('button', { class: `gc-big ${cls}`, onclick: () => ctx.send({ t: 'set', addr: `${comp.id}.${n}`, value: true }) }, label), n);
    parts.push(section('Power sequence', '#3fb950',
      h('div', { class: 'gc-seq' }, trig('sequence.on', 'Power up', 'up'), trig('sequence.off', 'Power down', 'down'), knob(B, 'sequence.step', 'Step (s)', '#3fb950'),
        h('div', { class: 'kcol' }, led(B, 'sequence.running', 'Sequencing'), seqState)),
      h('div', { class: 'kn-label', style: { textAlign: 'left', marginTop: '4px' } }, 'Up switches the ticked relays on in order; down switches them off in reverse. All on / all off switch every relay at once.'),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } }, trig('all.on', 'All on', 'small'), trig('all.off', 'All off', 'small'))));
    parts.push(section('Relays', '#c9a227', h('div', { class: 'gc-tiles' }, tiles)));
  }
  const sensors = [...specs.keys()].filter(n => /^sensor\.\d+$/.test(n));
  if (sensors.length) parts.push(section('Sensors (contact closure in)', '#58a6ff', h('div', { class: 'gc-sensors' }, sensors.map(n => led(B, n, `${specs.get(n).label || n}`, '#58a6ff')))));
  const ir = [...specs.keys()].filter(n => n.startsWith('ir.'));
  if (ir.length) parts.push(section('IR', '#db61a2', h('div', { class: 'gc-tiles' }, ir.map(n => tag(h('button', { class: 'gc-big small', onclick: () => ctx.send({ t: 'set', addr: `${comp.id}.${n}`, value: true }) }, specs.get(n).label || n.slice(3)), n)))));
  if (has('serial.tx')) {
    const inp = h('input', { class: 'gc-input', placeholder: 'String to send, e.g. PWR ON\\r' });
    const rx = tag(h('code', { class: 'gc-rx ro-src' }), 'serial.rx');
    B.watch('serial.rx', v => { rx.textContent = v || '—'; });
    const cmds = [...specs.keys()].filter(n => n.startsWith('serial.') && !['serial.tx', 'serial.rx', 'serial.connected'].includes(n));
    parts.push(section('RS-232', '#a371f7',
      h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, led(B, 'serial.connected', ''), inp, h('button', { class: 'sw on', style: { '--sw': '#a371f7' }, onclick: () => { ctx.send({ t: 'set', addr: `${comp.id}.serial.tx`, value: inp.value }); } }, 'SEND')),
      h('div', { class: 'kn-label', style: { textAlign: 'left', margin: '6px 0' } }, 'Last reply: ', rx),
      cmds.length ? h('div', { class: 'gc-tiles' }, cmds.map(n => tag(h('button', { class: 'gc-big small', onclick: () => ctx.send({ t: 'set', addr: `${comp.id}.${n}`, value: true }) }, specs.get(n).label || n.slice(7)), n))) : null));
  }
  root.append(h('div', { class: 'ed-grid gc' }, ...parts));
  return root;
}

// Building blocks shared with block-panels.js (snapshot, logic and device control panels).
export { h, tag, s as svgEl, Binder, knob, sw, choice, meter, led, fader, section, row, typeIn, fmt, unitLabel, posOf, valAt, clamp, C };
