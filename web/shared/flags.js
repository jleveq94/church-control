// Flags: Q-SYS "Signal Names". Give a pin a name and it connects, without a wire, to every pin of the
// other side with the same name, on any schematic page. An output (source) name may be used once;
// any number of inputs may share it. Names are not case sensitive.
//
// A flag is stored on the block that owns the pin: obj.ui.flags = { 'a:out:0': 'Mix 1', 'c:in:mute': 'Mute all' }
// ('a' audio pin by index from 0, 'c' control pin by control name). syncFlags turns matching names into
// ordinary audio wires and control wires marked { flag: name }, so the Core, Check Design and the
// Audio list need nothing new. Wires marked with a flag are rebuilt each time and never drawn.
import { dspPins } from './dsp-schema.js';

export const flagKey = (kind, side, key) => `${kind === 'audio' ? 'a' : 'c'}:${side}:${key}`;
export function parseFlagKey(k) {
  const [t, side, ...rest] = String(k).split(':');
  return { kind: t === 'a' ? 'audio' : 'ctrl', side, key: rest.join(':') };
}
export const norm = s => String(s ?? '').trim().toLowerCase();

// Every block that can carry flags: components, stations and the Core.
function owners(design) {
  const out = [...(design.components || []), ...(design.stations || [])];
  design.coreUi ||= {};
  out.push({ id: 'Core', ui: design.coreUi });
  return out;
}

// [{ id, obj, kind, side, key, fkey, name }]
export function allFlags(design) {
  const out = [];
  for (const obj of owners(design)) {
    for (const [fkey, name] of Object.entries(obj.ui?.flags || {})) {
      if (!String(name ?? '').trim()) continue;
      out.push({ id: obj.id, obj, fkey, name: String(name).trim(), ...parseFlagKey(fkey) });
    }
  }
  return out;
}

const audioPinCount = (obj, side) => {
  if (!obj.type?.startsWith('dsp-')) return 0;
  const p = dspPins(obj.type.slice(4), obj.config);
  return side === 'out' ? p.outs.length : p.ins.length;
};

// What each flag connects to, and what's wrong with it.
// Returns Map(`${id}|${fkey}` -> { flag, partners: [flag], error })
export function flagReport(design) {
  const flags = allFlags(design), byName = new Map(), rep = new Map();
  for (const f of flags) {
    const g = `${f.kind}|${norm(f.name)}`;
    if (!byName.has(g)) byName.set(g, { out: [], in: [] });
    byName.get(g)[f.side === 'out' ? 'out' : 'in'].push(f);
  }
  const manualFeeds = new Set((design.audioWires || []).filter(w => !w.flag).map(w => `${w.to}|${Number(w.toPin)}`));
  for (const f of flags) {
    const g = byName.get(`${f.kind}|${norm(f.name)}`);
    const partners = f.side === 'out' ? g.in : g.out;
    let error = '';
    if (f.kind === 'audio' && Number(f.key) >= audioPinCount(f.obj, f.side)) error = 'This pin no longer exists (the block has fewer channels now).';
    else if (g.out.length > 1) error = f.side === 'out' ? `Another output is also named "${f.name}". An output's name must be unique.` : `More than one output is named "${f.name}", so this input isn't connected.`;
    else if (f.kind === 'audio' && f.side === 'in' && g.out.length && manualFeeds.has(`${f.id}|${Number(f.key) + 1}`)) error = 'This input already has a wire. An input takes one source.';
    else if (!partners.length) error = f.side === 'out' ? `No input is named "${f.name}" yet.` : `No output is named "${f.name}" yet.`;
    rep.set(`${f.id}|${f.fkey}`, { flag: f, partners, error, unmatched: !partners.length });
  }
  return rep;
}

// Rebuild the wires that flags make. Call after any change to the design.
export function syncFlags(design) {
  design.audioWires = (design.audioWires || []).filter(w => !w.flag);
  design.wires = (design.wires || []).filter(w => !w.flag);
  const rep = flagReport(design);
  for (const { flag: f, partners, error } of rep.values()) {
    if (f.side !== 'in' || error || partners.length !== 1) continue;
    const src = partners[0];
    if (rep.get(`${src.id}|${src.fkey}`)?.error && !rep.get(`${src.id}|${src.fkey}`).unmatched) continue;
    if (f.kind === 'audio') {
      if (src.id === f.id) continue; // a block can't feed itself
      design.audioWires.push({ from: src.id, fromPin: Number(src.key) + 1, to: f.id, toPin: Number(f.key) + 1, flag: src.name });
    } else {
      const from = `${src.id}.${src.key}`, to = `${f.id}.${f.key}`;
      if (from === to || design.wires.some(w => w.from === from && w.to === to)) continue;
      design.wires.push({ from, to, invert: false, flag: src.name });
    }
  }
  return rep;
}

export function setFlag(obj, fkey, name) {
  obj.ui ||= {};
  const flags = (obj.ui.flags ||= {});
  if (String(name ?? '').trim()) flags[fkey] = String(name).trim();
  else delete flags[fkey];
  if (!Object.keys(flags).length) delete obj.ui.flags;
}

// Names for several selected pins at once, as Q-SYS numbers them: "Mix" on 4 outputs gives
// Mix 1–Mix 4; "CX168" gives CX168, CX169, …; "Mix 3" starts at 3. On inputs, typing the exact
// name of an existing output gives every input that same name (one output feeding many inputs).
export function sequenceNames(typed, count, { side, design, kind }) {
  const name = String(typed).trim();
  if (!name) return Array(count).fill('');
  if (count === 1) return [name];
  if (side === 'in' && allFlags(design).some(f => f.side === 'out' && f.kind === kind && norm(f.name) === norm(name))) return Array(count).fill(name);
  const m = name.match(/^(.*?)(\d+)$/);
  if (m) return Array.from({ length: count }, (_, i) => `${m[1]}${Number(m[2]) + i}`);
  return Array.from({ length: count }, (_, i) => `${name} ${i + 1}`);
}

// A name nobody else's output uses yet, based on `base`.
export function freeSourceName(design, kind, base) {
  const used = new Set(allFlags(design).filter(f => f.side === 'out' && f.kind === kind).map(f => norm(f.name)));
  if (!used.has(norm(base))) return base;
  let i = 2; while (used.has(norm(`${base} ${i}`))) i++;
  return `${base} ${i}`;
}
