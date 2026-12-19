// Turns design controls into touch-panel (UCI) elements: one control becomes the element that suits it
// (fader, toggle, trigger, meter, indicator, choice buttons), and a whole block becomes a ready-made group
// (channel strips, per-channel Dante strips, snapshot buttons, a device's buttons and status).
//
// Every builder returns { w, h, elements } with element positions relative to the group's top-left.
import { prettyName, isMeterish } from './catalog.js';

const RED = '#d64545', AMBER = '#c98a1b';
const GAP = 8;
const mk = (type, x, y, w, h, props = {}) => ({ type, x, y, w, h, bind: '', style: {}, ...props });
const group = elements => ({ elements, w: Math.max(0, ...elements.map(e => e.x + e.w)), h: Math.max(0, ...elements.map(e => e.y + e.h)) });
const shift = (g, dx, dy) => g.elements.map(e => ({ ...e, x: e.x + dx, y: e.y + dy }));
const isLevel = k => (k.type === 'float' || k.type === 'int') && k.mode !== 'r';
const isDbLevel = k => isLevel(k) && k.units === 'dB';

// What to call a control on a panel: its own label if it has one, otherwise "<block> <control>".
export function controlTitle(compLabel, k) {
  if (k.label && k.label !== k.name) return k.label;
  if (k.name === 'gain') return compLabel;
  return `${compLabel} ${prettyName(k.name).toLowerCase()}`;
}
function buttonStyle(k) {
  if (/(^|\.)mute$/.test(k.name)) return { onColor: RED };
  if (/bypass/.test(k.name)) return { onColor: AMBER };
  return {};
}

// One control -> the element(s) that suit it.
// opts.title overrides the text; opts.horizontal makes dB levels horizontal faders too.
export function elementsForControl(compId, compLabel, k, opts = {}) {
  const bind = `${compId}.${k.name}`, title = opts.title ?? controlTitle(compLabel, k);
  if (k.type === 'trigger') return group([mk('button', 0, 0, 160, 72, { bind, label: title, mode: 'trigger' })]);
  // Gain ramp Increase / Decrease work while held, so they become momentary buttons.
  const held = /(^|\.)(increase|decrease)$/.test(k.name);
  if (k.type === 'bool' && k.mode !== 'r') return group([mk('button', 0, 0, 160, 72, { bind, label: held ? (k.name.endsWith('increase') ? '▲ Volume up' : '▼ Volume down') : title, mode: held ? 'momentary' : 'toggle', style: buttonStyle(k) })]);
  if (k.type === 'bool') return group([mk('led', 0, 8, 32, 32, { bind }), mk('label', 44, 0, 220, 48, { label: title, style: { align: 'left', fontSize: 18 } })]);
  if (isDbLevel(k) && !opts.horizontal) return group([mk('fader', 0, 0, 110, 320, { bind, label: title, orientation: 'vertical' })]);
  if (isLevel(k)) return group([mk('label', 0, 0, 420, 36, { label: title, style: { align: 'left', fontSize: 18 } }), mk('fader', 0, 40, 420, 64, { bind, orientation: 'horizontal' })]);
  if (isMeterish(k)) return group([mk('label', 0, 0, 96, 28, { label: title, style: { fontSize: 13 } }), mk('meter', 32, 32, 32, 240, { bind, orientation: 'vertical' })]);
  if (k.type === 'enum' && k.mode !== 'r' && k.choices?.length) {
    const choices = k.choices.slice(0, 8);
    return group([mk('label', 0, 0, choices.length * (140 + GAP) - GAP, 36, { label: title, style: { align: 'left', fontSize: 18 } }),
      ...choices.map((c, i) => mk('button', i * (140 + GAP), 40, 140, 64, { bind, label: c, mode: 'set', value: c }))]);
  }
  return group([mk('value', 0, 0, 280, 56, { bind, label: `${title}:` })]);
}

// A console-style strip: name, fader (+ meter beside it), mute. Sized to fit (w × h).
function strip(title, { gain, mute, meter }, W = 110, H = 384) {
  const fh = H - 32 - 8 - (mute ? 64 : 0);
  const els = [mk('label', 0, 0, W, 32, { label: title, style: { fontSize: W < 100 ? 13 : 15 } })];
  if (gain) els.push(mk('fader', 0, 40, meter ? W - 30 : W, fh, { bind: gain, orientation: 'vertical' }));
  if (meter) els.push(mk('meter', W - 22, 58, 18, Math.max(40, fh - 62), { bind: meter, orientation: 'vertical' }));
  if (mute) els.push(mk('button', 0, H - 56, W, 56, { bind: mute, label: 'Mute', mode: 'toggle', style: { onColor: RED, fontSize: W < 100 ? 14 : 16 } }));
  return group(els);
}
// A row (or rows) of strips, narrowed and shortened so they fit maxW × maxH where possible.
function stripRow(list, maxW, maxH, gap = 12) {
  const n = list.length;
  if (!n) return group([]);
  const W = Math.max(80, Math.min(110, Math.floor((maxW + gap) / n) - gap));
  const perRow = Math.max(1, Math.floor((maxW + gap) / (W + gap)));
  const rows = Math.ceil(n / perRow);
  const H = Math.max(220, Math.min(384, Math.floor((maxH - (rows - 1) * gap * 2) / rows)));
  return flow(list.map(s => strip(s.title, s, W, H)), maxW, gap);
}
// Lay groups out in rows that fit maxW.
function flow(groups, maxW, gap = 12) {
  const out = [];
  let x = 0, y = 0, rowH = 0;
  for (const g of groups) {
    if (x > 0 && x + g.w > maxW) { x = 0; y += rowH + gap * 2; rowH = 0; }
    out.push(...shift(g, x, y));
    x += g.w + gap; rowH = Math.max(rowH, g.h);
  }
  return group(out);
}
function withHeader(title, g, maxW) {
  return group([mk('label', 0, 0, Math.min(maxW, Math.max(g.w, 240)), 40, { label: title, style: { align: 'left', fontSize: 22 } }), ...shift(g, 0, 48)]);
}

const has = (ctrls, name) => ctrls.some(k => k.name === name);
const addr = (id, ctrls, name) => (has(ctrls, name) ? `${id}.${name}` : null);
const MAX_STRIPS = 32, MAX_GENERIC = 32;

// A whole block -> a group of elements. comp: { id, type, label, obj }, ctrls: its controls.
export function elementsForComponent(comp, ctrls, maxW = 1200, maxH = 750) {
  const id = comp.id, name = comp.label || id, a = n => addr(id, ctrls, n);
  const count = re => Math.max(0, ...ctrls.map(k => Number(k.name.match(re)?.[1]) || 0));
  let note = '';
  // list: [{ title, gain, mute, meter }] -> strips under a heading, fitted to the screen
  const strips = list => { if (list.length > MAX_STRIPS) note = `Added the first ${MAX_STRIPS} of ${list.length} strips.`; return stripRow(list.slice(0, MAX_STRIPS), maxW, maxH - 48); };
  let g = null;
  switch (comp.type) {
    case 'dsp-channel': g = strip(name, { gain: a('gain'), mute: a('mute'), meter: a('meter.out') }, 110, Math.min(384, maxH)); break;
    case 'dsp-gain': g = strip(name, { gain: a('gain'), mute: a('mute') }, 110, Math.min(384, maxH)); break;
    case 'dsp-input': case 'dsp-output': {
      const first = Number(comp.obj?.config?.first) || 1, n = count(/^gain\.(\d+)$/);
      g = withHeader(name, strips(Array.from({ length: n }, (_, i) => ({ title: `${comp.type === 'dsp-input' ? 'In' : 'Out'} ${first + i}`, gain: a(`gain.${i + 1}`), mute: a(`mute.${i + 1}`), meter: a(`meter.${i + 1}`) }))), maxW);
      break;
    }
    case 'dsp-automix': {
      const n = count(/^channel\.(\d+)\.gain$/);
      g = withHeader(name, strips([...Array.from({ length: n }, (_, i) => ({ title: `Mic ${i + 1}`, gain: a(`channel.${i + 1}.gain`), mute: a(`channel.${i + 1}.mute`) })), { title: 'Mix', gain: a('gain'), mute: a('mute') }]), maxW);
      break;
    }
    case 'dsp-mixer': {
      const ni = count(/^input\.(\d+)\.gain$/), no = count(/^output\.(\d+)\.gain$/);
      g = withHeader(name, strips([
        ...Array.from({ length: ni }, (_, i) => ({ title: `In ${i + 1}`, gain: a(`input.${i + 1}.gain`), mute: a(`input.${i + 1}.mute`) })),
        ...Array.from({ length: no }, (_, o) => ({ title: `Out ${o + 1}`, gain: a(`output.${o + 1}.gain`), mute: a(`output.${o + 1}.mute`), meter: a(`output.${o + 1}.level`) })),
      ]), maxW);
      break;
    }
    case 'dsp-meter': {
      const n = count(/^meter\.(\d+)$/);
      g = withHeader(name, flow(Array.from({ length: n }, (_, i) => group([mk('label', 0, 0, 48, 28, { label: String(i + 1), style: { fontSize: 14 } }), mk('meter', 8, 32, 32, 240, { bind: `${id}.meter.${i + 1}`, orientation: 'vertical' })])), maxW, 8), maxW);
      break;
    }
    case 'snapshot-bank': {
      const n = count(/^load\.(\d+)$/) || Number(comp.obj?.config?.count) || 8;
      const cols = Math.max(1, Math.min(4, Math.floor((maxW + GAP) / (160 + GAP))));
      const btns = Array.from({ length: n }, (_, i) => ({ type: 'snapshot', x: (i % cols) * (160 + GAP), y: Math.floor(i / cols) * (72 + GAP), w: 160, h: 72, bind: '', style: {}, label: `Scene ${i + 1}`, bank: id, index: i + 1, allowSave: false }));
      g = withHeader(name, group(btns), maxW);
      break;
    }
  }
  if (!g) ({ g, note } = generic(comp, ctrls, maxW));
  return { ...g, note };
}

// Anything else: its buttons, then its levels, then its status, under a heading.
function generic(comp, ctrls, maxW) {
  const name = comp.label || comp.id;
  // leave out raw strings, per-relay pulses, diagnostics and snapshot internals; drag those singly if wanted
  const usable = ctrls.filter(k => !/^(tx|rx|version|firmware|last_error)$|(^|\.)pulse$|^(state|save)\.\d+$/.test(k.name));
  const list = usable.slice(0, MAX_GENERIC);
  const note = usable.length > list.length ? `Added ${list.length} of ${usable.length} controls. Drag single controls for the rest.` : '';
  // the block's name is the group's heading, so each control is titled by itself
  const inGroup = k => elementsForControl(comp.id, name, k, { horizontal: true, title: k.label && k.label !== k.name ? k.label : prettyName(k.name) });
  const buttons = list.filter(k => k.type === 'trigger' || (k.type === 'bool' && k.mode !== 'r'));
  const choices = list.filter(k => k.type === 'enum' && k.mode !== 'r' && k.choices?.length);
  const levels = list.filter(isLevel);
  const status = list.filter(k => !buttons.includes(k) && !choices.includes(k) && !levels.includes(k));
  const sections = [];
  if (buttons.length) sections.push(flow(buttons.map(inGroup), maxW, GAP / 2));
  for (const k of choices) sections.push(inGroup(k));
  if (levels.length) sections.push(flow(levels.map(inGroup), maxW, 12));
  if (status.length) sections.push(flow(status.map(inGroup), maxW, GAP / 2));
  const out = [];
  let y = 0;
  for (const s of sections) { out.push(...shift(s, 0, y)); y += s.h + 20; }
  if (!out.length) return { g: null, note: '' };
  return { g: withHeader(name, group(out), maxW), note };
}
