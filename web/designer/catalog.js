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
  station: { color: '#475467', label: 'Panel station' },
  core: { color: '#1b1f27', label: 'Core' },
  imported: { color: '#0b6e99', label: 'Imported block' },
};
export const LOGIC_LABELS = { flipflop: 'Flip-flop', delay: 'Delay timer', and: 'AND', or: 'OR', nand: 'NAND', nor: 'NOR', xor: 'XOR', xnor: 'NOT XOR', oneofn: '1 of N', not: 'NOT', startup: 'Startup trigger' };
// Gates with a variable number of inputs (Input Count).
export const LOGIC_GATES = ['and', 'or', 'nand', 'nor', 'xor', 'xnor', 'oneofn'];
const gatePins = n => [...Array.from({ length: n }, (_, i) => `in.${i + 1}`), 'out'];
export const LOGIC_PINS = {
  flipflop: ['toggle', 'set', 'reset', 'out'], delay: ['in', 'out'], not: ['in', 'out'], startup: ['out'],
  ...Object.fromEntries(LOGIC_GATES.map(k => [k, gatePins])),
};

export function catOf(type) {
  if (type === 'dsp-input' || type === 'dsp-output') return 'dante';
  if (type.startsWith('dsp-')) return 'audio';
  if (type === 'custom') return 'control';
  if (type === 'logic') return 'logic';
  if (type === 'snapshot-bank') return 'snapshot';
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

const fromSpec = (name, s) => ({ name, label: s.label || name, type: s.type, mode: s.mode || 'rw', min: s.min, max: s.max, units: s.units || '', choices: s.choices });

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
  if (comp.type === 'logic') {
    const k = cfg.kind || 'flipflop', p = LOGIC_PINS[k];
    const names = typeof p === 'function' ? p(Math.max(2, Number(cfg.inputs) || 2)) : p;
    return names.map(n => ({ name: n, label: n, type: ['toggle', 'set', 'reset'].includes(n) || k === 'startup' ? 'trigger' : 'bool', mode: 'rw' }));
  }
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
