// What's in a design, shared by the schematic and the panel (UCI) builder: categories and colors,
// and the list of controls each component has, known before deploy wherever the design says so.
import { DSP_KINDS, dspControls } from '/shared/dsp-schema.js';

export const CAT = {
  dante: { color: '#0e7c74', label: 'Dante I/O' },
  audio: { color: '#2f6fe4', label: 'Audio' },
  control: { color: '#7a5af8', label: 'Control' },
  logic: { color: '#a15c07', label: 'Logic' },
  snapshot: { color: '#16833f', label: 'Snapshots' },
  device: { color: '#c4320a', label: 'Device' },
  lighting: { color: '#d4a017', label: 'Lighting (sACN)' },
  station: { color: '#475467', label: 'Panel station' },
  core: { color: '#1b1f27', label: 'Core' },
  imported: { color: '#0b6e99', label: 'Imported block' },
};
export const LOGIC_LABELS = { flipflop: 'Flip-flop', delay: 'Delay timer', and: 'AND', or: 'OR', nand: 'NAND', nor: 'NOR', xor: 'XOR', xnor: 'NOT XOR', oneofn: '1 of N', not: 'NOT', startup: 'Startup trigger', sequencer: 'Sequencer', when: 'When (schedule)' };
// Gates with a variable number of inputs (Input Count).
export const LOGIC_GATES = ['and', 'or', 'nand', 'nor', 'xor', 'xnor', 'oneofn'];
export const WHEN_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const seqSteps = cfg => Math.max(1, Math.min(32, Math.round(Number(cfg?.steps)) || 4));
const T = (name, extra = {}) => ({ name, label: name, type: 'trigger', mode: 'rw', ...extra });
const B = (name, extra = {}) => ({ name, label: name, type: 'bool', mode: 'rw', ...extra });
const F = (name, extra = {}) => ({ name, label: name, type: 'float', mode: 'rw', ...extra });
// The controls of each logic kind, known before deploy: [{ name, label, type, mode }]
export function logicControls(kind, cfg = {}) {
  if (LOGIC_GATES.includes(kind)) return [...Array.from({ length: Math.max(2, Number(cfg.inputs) || 2) }, (_, i) => B(`in.${i + 1}`)), B('out', { mode: 'r' })];
  switch (kind) {
    case 'flipflop': return [T('toggle'), T('set'), T('reset'), B('out', { mode: 'r' })];
    case 'delay': return [B('in'), B('out', { mode: 'r' })];
    case 'not': return [B('in'), B('out', { mode: 'r' })];
    case 'startup': return [T('out', { mode: 'r' })];
    case 'sequencer': {
      const n = seqSteps(cfg), out = [T('start', { label: 'Start' }), T('off', { label: 'Off (reverse)' }), T('stop', { label: 'Stop' }), B('loop')];
      for (let i = 1; i <= n; i++) out.push(B(`out.${i}`, { mode: 'r', label: `Step ${i}` }));
      out.push(B('running', { mode: 'r' }), { name: 'step', label: 'step', type: 'int', mode: 'r' }, T('done', { mode: 'r' }));
      for (let i = 1; i <= n; i++) out.push(F(`delay.${i}`, { units: 's' }), F(`length.${i}`, { units: 's' }), B(`enable.${i}`));
      return out;
    }
    case 'when': return [B('enable'), ...WHEN_DAYS.map(d => B(`day.${d}`)), { name: 'hour', label: 'hour', type: 'int', mode: 'rw' }, { name: 'minute', label: 'minute', type: 'int', mode: 'rw' },
      F('duration', { units: 'min' }), B('active', { mode: 'r' }), T('start', { mode: 'r' }), T('end', { mode: 'r' }), { name: 'next', label: 'next', type: 'string', mode: 'r' }];
  }
  return [];
}
// Pins shown on the schematic by default (the rest can be added with + control pins).
export function logicPins(kind, cfg = {}) {
  if (kind === 'sequencer') return ['start', 'off', ...Array.from({ length: seqSteps(cfg) }, (_, i) => `out.${i + 1}`), 'running', 'done'];
  if (kind === 'when') return ['enable', 'active', 'start', 'end'];
  return logicControls(kind, cfg).map(c => c.name);
}

// sACN block controls, known before deploy (must match server/drivers/sacn.js).
export function sacnControls(cfg = {}) {
  const send = cfg.direction === 'send';
  const first = Math.max(1, Math.min(63999, Number(cfg.universe) || 1));
  const nUni = Math.max(1, Math.min(8, Number(cfg.universes) || 1));
  const nCh = Math.max(1, Math.min(512, Number(cfg.channels) || 24));
  const raw = !!cfg.raw, multi = nUni > 1, max = raw ? 255 : 100, units = raw ? '' : '%';
  const out = [];
  for (let u = first; u < first + nUni; u++) for (let c = 1; c <= nCh; c++)
    out.push({ name: multi ? `ch.${u}.${c}` : `ch.${c}`, label: multi ? `U${u} ch ${c}` : `Channel ${c}`, type: 'float', mode: send ? 'rw' : 'r', min: 0, max, units });
  out.push({ name: 'active', label: send ? 'Sending' : 'Receiving', type: 'bool', mode: 'r' });
  if (send) out.push({ name: 'master', label: 'Master', type: 'float', mode: 'rw', min: 0, max: 100, units: '%' }, { name: 'blackout', label: 'Blackout', type: 'bool', mode: 'rw' });
  else out.push({ name: 'source', label: 'sACN source', type: 'string', mode: 'r' }, { name: 'priority', label: 'Source priority', type: 'int', mode: 'r', min: 0, max: 200 });
  return out;
}
// Default pins on the schematic: the first few channels plus the useful status/master controls.
export function sacnPins(cfg = {}) {
  const send = cfg.direction === 'send';
  const first = Math.max(1, Math.min(63999, Number(cfg.universe) || 1));
  const multi = (Number(cfg.universes) || 1) > 1;
  const nCh = Math.min(8, Math.max(1, Number(cfg.channels) || 24));
  const chans = Array.from({ length: nCh }, (_, i) => multi ? `ch.${first}.${i + 1}` : `ch.${i + 1}`);
  return send ? [...chans, 'master', 'blackout', 'active'] : [...chans, 'active', 'source'];
}

export function catOf(type) {
  if (type === 'dsp-input' || type === 'dsp-output') return 'dante';
  if (type.startsWith('dsp-')) return 'audio';
  if (type === 'custom') return 'control';
  if (type === 'logic') return 'logic';
  if (type === 'snapshot-bank') return 'snapshot';
  if (type === 'sacn') return 'lighting';
  if (type === 'station') return 'station';
  if (type === 'core') return 'core';
  if (type.startsWith('block:')) return 'imported';
  return 'device';
}

// Every component in a design, including stations and the Core: [{ id, type, obj, label }]
export function designComponents(design) {
  const out = [{ id: 'Core', type: 'core', obj: { id: 'Core' }, label: 'This Mac mini' }];
  for (const c of design.components || []) out.push({ id: c.id, type: c.type, obj: c, label: c.label || '' });
  for (const s of design.stations || []) out.push({ id: s.id, type: 'station', obj: s, label: s.name || '' });
  return out;
}

const fromSpec = (name, s) => ({ name, label: s.label || name, type: s.type, mode: s.mode || 'rw', min: s.min, max: s.max, units: s.units || '', choices: s.choices, def: s.def ?? s.default, decimals: s.decimals });

// The controls a component has: [{ name, label, type, mode, min, max, units, choices }].
// Audio blocks come from the design (always current, even before deploy); others from the running
// design, falling back to what the design itself declares.
export function controlsOf(design, live, id) {
  const comp = (design.components || []).find(c => c.id === id);
  if (comp?.type.startsWith('dsp-')) return dspControls(comp.type.slice(4), comp.config).map(([n, s]) => fromSpec(n, s));
  const lc = live.find(c => c.id === id);
  if (lc && (!comp || lc.type === comp.type)) return lc.controls;
  if (!comp) return [];
  const cfg = comp.config || {};
  if (comp.type === 'custom' || comp.type === 'tcp-device') {
    const out = (cfg.controls || []).filter(c => c.name).map(c => fromSpec(c.name, c));
    if (comp.type === 'tcp-device') out.push(...(cfg.commands || []).filter(c => c.name).map(c => ({ name: c.name, label: c.label || c.name, type: 'trigger', mode: 'rw' })));
    return out;
  }
  if (comp.type === 'logic') return logicControls(cfg.kind || 'flipflop', cfg);
  if (comp.type === 'sacn') return sacnControls(cfg);
  if (comp.type === 'snapshot-bank') {
    const out = [];
    for (let i = 1; i <= (Number(cfg.count) || 8); i++) out.push({ name: `load.${i}`, label: `Load ${i}`, type: 'trigger', mode: 'rw' }, { name: `save.${i}`, label: `Save ${i}`, type: 'trigger', mode: 'rw' });
    return out;
  }
  return [];
}

// "input.3.mute" -> "Input 3 mute", "gain.1" -> "Gain 1"
export function prettyName(name) {
  const s = String(name).replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Short type glyph for lists.
export function typeGlyph(k) {
  if (k.type === 'trigger') return '⏵';
  if (k.type === 'bool') return k.mode === 'r' ? '●' : '⏻';
  if (k.type === 'float' || k.type === 'int') return k.mode === 'r' ? '▮' : '⇕';
  if (k.type === 'enum') return '☰';
  return 'T';
}
export function typeWord(k) {
  const ro = k.mode === 'r';
  if (k.type === 'trigger') return 'trigger';
  if (k.type === 'bool') return ro ? 'status' : 'on/off';
  if (k.type === 'float' || k.type === 'int') return ro ? (isMeterish(k) ? 'meter' : 'value') : `level${k.units ? ' · ' + k.units : ''}`;
  if (k.type === 'enum') return 'choice';
  return ro ? 'text' : 'text in';
}
export function isMeterish(k) { return k.mode === 'r' && (k.type === 'float' || k.type === 'int') && (/(^|\.)(meter|level|peak|gr|rms)(\.|$)/.test(k.name) || k.units === 'dB'); }
