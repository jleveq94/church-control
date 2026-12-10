// Schematic editor, Q-SYS style: a component library on the left, a canvas you drag components onto
// and wire pin to pin, and a properties panel on the right. Double-click a block for its control panel.
//
// Audio pins (round) carry audio between audio blocks. Control pins (square) tie controls together:
// a wire from a control's output (right side) to another control's input (left side) is a control wire.
import { DSP_KINDS, dspPins, dspConfig } from '/shared/dsp-schema.js';
import { dspEditor, globalCacheEditor } from './dsp-editors.js';

let api = null;
const view = loadView();
let sel = new Set();          // selected node ids
let selWire = null;           // { kind: 'audio'|'ctrl', ref }
let clipboard = null;
const undo = [], redo = [];
const floats = new Map();     // open control panels: id -> {x,y}
let wrapEl = null, svgEl = null, vpEl = null, propsEl = null, libSearch = '';
let nodesById = new Map(), wireEls = [];
let spaceDown = false;

const SNAP = 8, W = 210, HEADER = 38, ROW = 18;
const NS = 'http://www.w3.org/2000/svg';
const CAT = {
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
const LOGIC_LABELS = { flipflop: 'Flip-flop', delay: 'Delay timer', and: 'AND', or: 'OR', not: 'NOT', startup: 'Startup trigger' };
const LOGIC_PINS = {
  flipflop: ['toggle', 'set', 'reset', 'out'], delay: ['in', 'out'], not: ['in', 'out'], startup: ['out'],
  and: n => [...Array.from({ length: n }, (_, i) => `in.${i + 1}`), 'out'], or: n => [...Array.from({ length: n }, (_, i) => `in.${i + 1}`), 'out'],
};

// ---------- library ----------
// The library is a tree of folders. A folder has `items`, sub-`folders`, or both.
function library() {
  const dsp = keys => keys.map(k => ({ type: `dsp-${k}`, label: DSP_KINDS[k].label, desc: DSP_KINDS[k].description }));
  const imported = Object.entries(api.drivers.filter(d => d.group === 'imported').reduce((acc, d) => { (acc[d.category || 'Other'] ||= []).push(d); return acc; }, {}))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cat, list]) => ({ name: cat, items: list.map(d => ({ type: d.type, label: d.label, desc: `${d.manufacturer ? d.manufacturer + ' · ' : ''}v${d.version}. ${d.description || ''}` })) }));
  return [
    { name: 'Audio', folders: [
      { name: 'Dante I/O', items: dsp(['input', 'output']) },
      { name: 'Mixing & routing', items: dsp(['channel', 'mixer', 'router', 'gain', 'automix']) },
      { name: 'EQ & dynamics', items: dsp(['peq', 'comp', 'gate', 'limiter']) },
      { name: 'Delay & utilities', items: dsp(['delay', 'meter', 'siggen']) },
    ] },
    { name: 'Control', items: [
      { type: 'custom', label: 'Custom controls', desc: 'Your own buttons, faders and values: virtual devices and panel-only state.' },
      { type: 'snapshot-bank', label: 'Snapshot bank', desc: 'Save and recall the controls you add to it, with ramp times.' },
    ] },
    { name: 'Logic', items: Object.entries(LOGIC_LABELS).map(([kind, label]) => ({ type: 'logic', config: { kind }, label, desc: `Logic: ${label.toLowerCase()}. Wire controls into and out of it.` })) },
    { name: 'Devices', folders: [
      { name: 'Generic', items: api.drivers.filter(d => !d.group && !['custom', 'snapshot-bank', 'logic'].includes(d.type)).map(d => ({ type: d.type, label: d.label, desc: d.description })) },
      ...imported,
    ] },
    { name: 'Panels', items: [{ type: 'station', label: 'Panel station', desc: 'One per physical screen (iPad, TSW). Gets a permanent URL.' }] },
  ];
}
// Which library folders are open, remembered between visits. Top-level folders start open.
const libOpen = (() => { try { return JSON.parse(localStorage.getItem('cc-lib-open')) || {}; } catch { return {}; } })();
function libIsOpen(path, depth) { return path in libOpen ? libOpen[path] : depth === 0; }
function libSetOpen(path, v) { libOpen[path] = v; localStorage.setItem('cc-lib-open', JSON.stringify(libOpen)); }

// ---------- model helpers ----------
function catOf(type) {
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
function typeLabel(n) {
  if (n.type.startsWith('dsp-')) return DSP_KINDS[n.type.slice(4)]?.label || n.type;
  if (n.type === 'logic') return LOGIC_LABELS[n.obj.config?.kind] || 'Logic';
  if (n.type === 'station') return 'Panel station';
  if (n.type === 'core') return 'This Mac mini';
  if (n.type.startsWith('block:') && !api.drivers.find(d => d.type === n.type)) return `${n.type.slice(6)} (not imported)`;
  return api.drivers.find(d => d.type === n.type)?.label || n.type;
}
function liveComp(id) { return api.live.find(c => c.id === id); }
function controlNames(n) {
  const lc = liveComp(n.id);
  if (lc) return lc.controls.map(k => k.name);
  if (n.type === 'logic') { const k = n.obj.config?.kind || 'flipflop', p = LOGIC_PINS[k]; return typeof p === 'function' ? p(Math.max(2, Number(n.obj.config?.inputs) || 2)) : p; }
  if (n.type === 'custom') return (n.obj.config?.controls || []).map(c => c.name).filter(Boolean);
  return [];
}
function controlMeta(id, name) { return liveComp(id)?.controls.find(k => k.name === name); }

function allNodes() {
  const d = api.design, out = [];
  for (const c of d.components) out.push({ id: c.id, type: c.type, obj: c });
  for (const s of d.stations) out.push({ id: s.id, type: 'station', obj: s });
  d.coreUi ||= {};
  out.push({ id: 'Core', type: 'core', obj: { id: 'Core', ui: d.coreUi } });
  for (const n of out) {
    n.cat = catOf(n.type);
    const pins = n.type.startsWith('dsp-') ? dspPins(n.type.slice(4), n.obj.config) : { ins: [], outs: [] };
    n.ins = pins.ins; n.outs = pins.outs;
    // control pins: chosen ones + any used by a control wire (+ defaults for logic)
    const ui = n.obj.ui ||= {};
    let chosen = ui.pins;
    if (!chosen && n.type === 'logic') chosen = controlNames(n);
    const used = new Set(chosen || []);
    for (const w of d.wires) {
      if (w.from?.startsWith(n.id + '.')) used.add(w.from.slice(n.id.length + 1));
      if (w.to?.startsWith(n.id + '.')) used.add(w.to.slice(n.id.length + 1));
    }
    n.ctrl = [...used];
    n.audioRows = Math.max(n.ins.length, n.outs.length);
    n.h = Math.max(56, HEADER + 6 + n.audioRows * ROW + (n.audioRows && n.ctrl.length ? 8 : 0) + n.ctrl.length * ROW + 8);
  }
  autoPlace(out);
  return out;
}

// Place anything without a position: audio blocks left-to-right by signal flow, the rest below.
function autoPlace(nodes) {
  const missing = nodes.filter(n => !Number.isFinite(n.obj.ui?.x));
  if (!missing.length) return;
  const depth = new Map();
  const audio = nodes.filter(n => n.ins.length || n.outs.length);
  for (let pass = 0; pass < 30; pass++) {
    let changed = false;
    for (const w of api.design.audioWires) {
      const d = (depth.get(w.from) || 0) + 1;
      if ((depth.get(w.to) || 0) < d && d < 40) { depth.set(w.to, d); changed = true; }
    }
    if (!changed) break;
  }
  const colY = new Map();
  let maxY = 40;
  for (const n of audio) {
    if (Number.isFinite(n.obj.ui.x)) { maxY = Math.max(maxY, n.obj.ui.y + n.h); continue; }
    const col = depth.get(n.id) || 0, y = colY.get(col) ?? 40;
    n.obj.ui.x = 40 + col * (W + 70); n.obj.ui.y = y; colY.set(col, y + n.h + 32);
    maxY = Math.max(maxY, y + n.h);
  }
  let x = 40, y = maxY + 60, rowH = 0;
  for (const n of nodes) {
    if (Number.isFinite(n.obj.ui.x)) continue;
    if (x > 40 + 5 * (W + 40)) { x = 40; y += rowH + 40; rowH = 0; }
    n.obj.ui.x = x; n.obj.ui.y = y; x += W + 40; rowH = Math.max(rowH, n.h);
  }
}

function pinPos(n, kind, side, i) {
  const x0 = n.obj.ui.x, y0 = n.obj.ui.y;
  const y = kind === 'audio'
    ? y0 + HEADER + 6 + i * ROW + ROW / 2
    : y0 + HEADER + 6 + n.audioRows * ROW + (n.audioRows ? 8 : 0) + i * ROW + ROW / 2;
  return { x: side === 'in' ? x0 : x0 + W, y };
}

function snapshotState() {
  const d = api.design;
  return JSON.stringify({ components: d.components, stations: d.stations, audioWires: d.audioWires, wires: d.wires, coreUi: d.coreUi, panels: d.panels });
}
function pushUndo() { undo.push(snapshotState()); if (undo.length > 80) undo.shift(); redo.length = 0; }
function restore(json) {
  const s = JSON.parse(json), d = api.design;
  Object.assign(d, s);
  sel = new Set([...sel].filter(id => id === 'Core' || d.components.some(c => c.id === id) || d.stations.some(x => x.id === id)));
  selWire = null; api.markDirty(); draw(); drawProps();
}

function uniqueId(base) {
  base = String(base).replace(/\d+$/, '') || 'Item';
  const taken = id => id === 'Core' || api.design.components.some(c => c.id === id) || api.design.stations.some(s => s.id === id);
  let n = 1; while (taken(`${base}${n}`)) n++;
  return `${base}${n}`;
}

function createAt(item, x, y) {
  pushUndo();
  let obj;
  if (item.type === 'station') {
    const id = uniqueId('Station');
    obj = { id, name: id.replace(/(\d+)$/, ' $1'), panelId: api.design.panels[0]?.id || '', pin: '', idleSeconds: 0, idlePage: '' };
    api.design.stations.push(obj);
  } else {
    obj = api.makeComponent(item.type);
    if (item.config) Object.assign(obj.config, item.config);
    if (item.type === 'logic') obj.id = uniqueId(LOGIC_LABELS[item.config.kind].replace(/[^A-Za-z]/g, ''));
    api.design.components.push(obj);
  }
  obj.ui = { x: snap(x), y: snap(y) };
  sel = new Set([obj.id]); selWire = null;
  api.markDirty(); draw(); drawProps();
}

// Rename a component everywhere it's referenced (wires, audio wires, panels, snapshots, starting values).
function renameEverywhere(oldId, newId) {
  const d = api.design, re = a => (typeof a === 'string' && a.startsWith(oldId + '.') ? newId + a.slice(oldId.length) : a);
  for (const w of d.audioWires) { if (w.from === oldId) w.from = newId; if (w.to === oldId) w.to = newId; }
  for (const w of d.wires) { w.from = re(w.from); w.to = re(w.to); }
  for (const p of d.panels) for (const pg of p.pages || []) for (const el of pg.elements || []) { el.bind = re(el.bind); if (el.bank === oldId) el.bank = newId; }
  for (const c of d.components) if (c.type === 'snapshot-bank') c.config.members = (c.config.members || []).map(m => (m === oldId ? newId : re(m)));
  if (d.values) for (const k of Object.keys(d.values)) { const nk = re(k); if (nk !== k) { d.values[nk] = d.values[k]; delete d.values[k]; } }
  if (sel.has(oldId)) { sel.delete(oldId); sel.add(newId); }
  if (floats.has(oldId)) { floats.set(newId, floats.get(oldId)); floats.delete(oldId); }
}

function deleteNodes(ids) {
  const d = api.design;
  ids = ids.filter(id => id !== 'Core');
  if (!ids.length) return;
  pushUndo();
  const gone = id => ids.includes(id);
  d.components = d.components.filter(c => !gone(c.id));
  d.stations = d.stations.filter(s => !gone(s.id));
  d.audioWires = d.audioWires.filter(w => !gone(w.from) && !gone(w.to));
  d.wires = d.wires.filter(w => !gone(String(w.from).split('.')[0]) && !gone(String(w.to).split('.')[0]));
  for (const id of ids) { sel.delete(id); floats.delete(id); }
  api.markDirty(); draw(); drawProps(); drawFloats();
}

function copySel() {
  const ids = [...sel].filter(id => id !== 'Core');
  if (!ids.length) return;
  const d = api.design, has = id => ids.includes(id);
  clipboard = {
    components: structuredClone(d.components.filter(c => has(c.id))),
    stations: structuredClone(d.stations.filter(s => has(s.id))),
    audioWires: structuredClone(d.audioWires.filter(w => has(w.from) && has(w.to))),
    wires: structuredClone(d.wires.filter(w => has(String(w.from).split('.')[0]) && has(String(w.to).split('.')[0]))),
  };
  api.toast(`Copied ${ids.length} item${ids.length > 1 ? 's' : ''}`);
}
function paste() {
  if (!clipboard) return;
  pushUndo();
  const d = api.design, map = new Map(), c = structuredClone(clipboard);
  const fresh = [];
  for (const x of [...c.components, ...c.stations]) { const nid = uniqueId(x.id); map.set(x.id, nid); x.id = nid; x.ui = { ...(x.ui || {}), x: (x.ui?.x || 0) + 48, y: (x.ui?.y || 0) + 48 }; fresh.push(nid); }
  const re = a => { const [h0, ...r] = String(a).split('.'); return map.has(h0) ? [map.get(h0), ...r].join('.') : a; };
  d.components.push(...c.components); d.stations.push(...c.stations);
  d.audioWires.push(...c.audioWires.map(w => ({ ...w, from: map.get(w.from), to: map.get(w.to) })));
  d.wires.push(...c.wires.map(w => ({ ...w, from: re(w.from), to: re(w.to) })));
  // next paste lands a step further
  for (const x of [...clipboard.components, ...clipboard.stations]) x.ui = { ...(x.ui || {}), x: (x.ui?.x || 0) + 48, y: (x.ui?.y || 0) + 48 };
  sel = new Set(fresh); selWire = null;
  api.markDirty(); draw(); drawProps();
}

// ---------- view ----------
function loadView() { try { return { x: 0, y: 0, z: 1, ...JSON.parse(localStorage.getItem('cc-schematic-view') || '{}') }; } catch { return { x: 0, y: 0, z: 1 }; } }
function saveView() { try { localStorage.setItem('cc-schematic-view', JSON.stringify(view)); } catch {} }
function applyView() { if (vpEl) vpEl.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.z})`); if (zoomLabel) zoomLabel.textContent = `${Math.round(view.z * 100)}%`; saveView(); }
const snap = v => Math.round(v / SNAP) * SNAP;
function toWorld(e) { const r = svgEl.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.z, y: (e.clientY - r.top - view.y) / view.z }; }
function fit() {
  const nodes = [...nodesById.values()];
  if (!nodes.length || !svgEl) return;
  const r = svgEl.getBoundingClientRect();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) { x0 = Math.min(x0, n.obj.ui.x); y0 = Math.min(y0, n.obj.ui.y); x1 = Math.max(x1, n.obj.ui.x + W); y1 = Math.max(y1, n.obj.ui.y + n.h); }
  const z = Math.min(1.5, Math.max(0.2, Math.min((r.width - 80) / (x1 - x0), (r.height - 80) / (y1 - y0))));
  view.z = z; view.x = (r.width - (x1 - x0) * z) / 2 - x0 * z; view.y = (r.height - (y1 - y0) * z) / 2 - y0 * z;
  applyView();
}
function zoomAt(factor, cx, cy) {
  const z = Math.min(3, Math.max(0.15, view.z * factor));
  view.x = cx - (cx - view.x) * (z / view.z); view.y = cy - (cy - view.y) * (z / view.z); view.z = z;
  applyView();
}

// ---------- SVG drawing ----------
function el(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  for (const k of kids) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
const wirePath = (a, b) => { const dx = Math.max(40, Math.abs(b.x - a.x) / 2); return `M${a.x} ${a.y} C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`; };

function drawNode(n) {
  const c = CAT[n.cat], st = liveComp(n.id)?.status;
  const g = el('g', { class: `sn${sel.has(n.id) ? ' sel' : ''}`, 'data-node': n.id, transform: `translate(${n.obj.ui.x},${n.obj.ui.y})` });
  g.append(el('rect', { class: 'sn-body', width: W, height: n.h, rx: 6 }));
  g.append(el('path', { d: `M0 6 a6 6 0 0 1 6 -6 h${W - 12} a6 6 0 0 1 6 6 v${HEADER - 6} h${-W} z`, fill: c.color }));
  const fitText = (t, max) => (t.length > max ? t.slice(0, max - 1) + '…' : t);
  const sub = n.obj.label && n.type !== 'station' ? `${typeLabel(n)} · ${n.obj.label}` : typeLabel(n);
  g.append(el('text', { x: 10, y: 16, class: 'sn-title' }, fitText(n.id, 24), el('title', {}, n.id)));
  g.append(el('text', { x: 10, y: 31, class: 'sn-type' }, fitText(sub, 32), el('title', {}, sub)));
  if (st) g.append(el('circle', { cx: W - 12, cy: 12, r: 4.5, class: st.online ? 'sn-ok' : 'sn-bad' }, el('title', {}, st.text || '')));
  n.ins.forEach((name, i) => {
    const y = HEADER + 6 + i * ROW + ROW / 2;
    g.append(el('text', { x: 10, y: y + 3.5, class: 'sn-pin-label' }, name));
    g.append(el('circle', { cx: 0, cy: y, r: 5, class: 'pin audio', 'data-pin': `${n.id}|audio|in|${i}` }));
  });
  n.outs.forEach((name, i) => {
    const y = HEADER + 6 + i * ROW + ROW / 2;
    g.append(el('text', { x: W - 10, y: y + 3.5, class: 'sn-pin-label', 'text-anchor': 'end' }, name));
    g.append(el('circle', { cx: W, cy: y, r: 5, class: 'pin audio', 'data-pin': `${n.id}|audio|out|${i}` }));
  });
  if (n.audioRows && n.ctrl.length) g.append(el('line', { x1: 8, x2: W - 8, y1: HEADER + 6 + n.audioRows * ROW + 4, y2: HEADER + 6 + n.audioRows * ROW + 4, class: 'sn-sep' }));
  n.ctrl.forEach((name, i) => {
    const y = HEADER + 6 + n.audioRows * ROW + (n.audioRows ? 8 : 0) + i * ROW + ROW / 2;
    const meta = controlMeta(n.id, name);
    g.append(el('text', { x: W / 2, y: y + 3.5, class: 'sn-pin-label ctrl', 'text-anchor': 'middle' }, name));
    if (!meta || meta.mode !== 'r') g.append(el('rect', { x: -5, y: y - 5, width: 10, height: 10, rx: 2, class: 'pin ctrl', 'data-pin': `${n.id}|ctrl|in|${name}` }));
    g.append(el('rect', { x: W - 5, y: y - 5, width: 10, height: 10, rx: 2, class: 'pin ctrl', 'data-pin': `${n.id}|ctrl|out|${name}` }));
  });
  if (!n.audioRows && !n.ctrl.length) g.append(el('text', { x: W / 2, y: HEADER + 12, class: 'sn-hint', 'text-anchor': 'middle' }, 'select → Control pins to wire it'));
  return g;
}

function wireEnds(w) {
  if (w.kind === 'audio') {
    const a = nodesById.get(w.ref.from), b = nodesById.get(w.ref.to);
    if (!a || !b) return null;
    return [pinPos(a, 'audio', 'out', w.ref.fromPin - 1), pinPos(b, 'audio', 'in', w.ref.toPin - 1)];
  }
  const [fa, ...fr] = String(w.ref.from).split('.'), [ta, ...tr] = String(w.ref.to).split('.');
  const a = nodesById.get(fa), b = nodesById.get(ta);
  if (!a || !b) return null;
  const ia = a.ctrl.indexOf(fr.join('.')), ib = b.ctrl.indexOf(tr.join('.'));
  if (ia < 0 || ib < 0) return null;
  return [pinPos(a, 'ctrl', 'out', ia), pinPos(b, 'ctrl', 'in', ib)];
}

let zoomLabel = null;
function draw() {
  if (!vpEl) return;
  const nodes = allNodes();
  nodesById = new Map(nodes.map(n => [n.id, n]));
  vpEl.innerHTML = '';
  vpEl.append(el('rect', { x: -50000, y: -50000, width: 100000, height: 100000, fill: 'url(#cc-grid)', 'data-bg': '1' }));
  const wiresG = el('g', { class: 'wires' });
  wireEls = [];
  const all = [...api.design.audioWires.map(ref => ({ kind: 'audio', ref })), ...api.design.wires.map(ref => ({ kind: 'ctrl', ref }))];
  for (const w of all) {
    const ends = wireEnds(w);
    if (!ends) continue;
    const d = wirePath(...ends), isSel = selWire && selWire.ref === w.ref;
    const hit = el('path', { d, class: 'wire-hit', 'data-wire': '1' });
    const vis = el('path', { d, class: `wire ${w.kind}${isSel ? ' sel' : ''}${w.kind === 'ctrl' && w.ref.invert ? ' inv' : ''}` });
    hit.cc_wire = w;
    wiresG.append(vis, hit);
    wireEls.push({ w, vis, hit });
  }
  vpEl.append(wiresG);
  for (const n of nodes) { const g = drawNode(n); n.g = g; vpEl.append(g); }
  vpEl.append(el('path', { class: 'wire temp', id: 'cc-temp-wire', d: '' }));
  vpEl.append(el('rect', { class: 'marquee', id: 'cc-marquee', x: 0, y: 0, width: 0, height: 0, visibility: 'hidden' }));
  applyView();
}

function refreshWires(ids) {
  for (const { w, vis, hit } of wireEls) {
    const touches = w.kind === 'audio' ? ids.has(w.ref.from) || ids.has(w.ref.to) : ids.has(String(w.ref.from).split('.')[0]) || ids.has(String(w.ref.to).split('.')[0]);
    if (!touches) continue;
    const ends = wireEnds(w); if (!ends) continue;
    const d = wirePath(...ends); vis.setAttribute('d', d); hit.setAttribute('d', d);
  }
}

// ---------- pointer interaction ----------
let drag = null;
function onDown(e) {
  if (e.button === 1 || (e.button === 0 && spaceDown)) { drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; svgEl.setPointerCapture(e.pointerId); e.preventDefault(); return; }
  if (e.button !== 0) return;
  const pin = e.target.closest('[data-pin]'), wire = e.target.closest('[data-wire]'), node = e.target.closest('[data-node]');
  const p = toWorld(e);
  if (pin) {
    const [id, kind, side, key] = pin.dataset.pin.split('|');
    const n = nodesById.get(id);
    const idx = kind === 'audio' ? Number(key) : n.ctrl.indexOf(key);
    drag = { mode: 'wire', from: { id, kind, side, key }, start: pinPos(n, kind, side, idx) };
    svgEl.classList.add(`wiring-${kind}`, `wiring-from-${side}`);
    svgEl.setPointerCapture(e.pointerId);
    e.preventDefault(); return;
  }
  if (wire) { selWire = wire.cc_wire; sel.clear(); draw(); drawProps(); return; }
  if (node) {
    const id = node.dataset.node;
    if (e.shiftKey || e.metaKey) { sel.has(id) ? sel.delete(id) : sel.add(id); }
    else if (!sel.has(id)) sel = new Set([id]);
    selWire = null;
    const before = snapshotState();
    drag = { mode: 'move', p0: p, before, moved: false, starts: [...sel].map(sid => { const n = nodesById.get(sid); return n && { n, x: n.obj.ui.x, y: n.obj.ui.y }; }).filter(Boolean) };
    for (const g of vpEl.querySelectorAll('.sn')) g.classList.toggle('sel', sel.has(g.dataset.node));
    drawProps();
    svgEl.setPointerCapture(e.pointerId);
    return;
  }
  // empty canvas: marquee select
  if (!e.shiftKey) { sel.clear(); selWire = null; }
  drag = { mode: 'marquee', p0: p, keep: new Set(sel) };
  for (const g of vpEl.querySelectorAll('.sn')) g.classList.toggle('sel', sel.has(g.dataset.node));
  drawProps();
  svgEl.setPointerCapture(e.pointerId);
}

function onMove(e) {
  if (!drag) return;
  if (drag.mode === 'pan') { view.x = drag.vx + e.clientX - drag.sx; view.y = drag.vy + e.clientY - drag.sy; applyView(); return; }
  const p = toWorld(e);
  if (drag.mode === 'move') {
    const dx = p.x - drag.p0.x, dy = p.y - drag.p0.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
    if (!drag.moved) return;
    const ids = new Set();
    for (const s of drag.starts) { s.n.obj.ui.x = snap(s.x + dx); s.n.obj.ui.y = snap(s.y + dy); s.n.g.setAttribute('transform', `translate(${s.n.obj.ui.x},${s.n.obj.ui.y})`); ids.add(s.n.id); }
    refreshWires(ids);
  } else if (drag.mode === 'wire') {
    const t = document.getElementById('cc-temp-wire');
    t.setAttribute('class', `wire temp ${drag.from.kind}`);
    t.setAttribute('d', drag.from.side === 'out' ? wirePath(drag.start, p) : wirePath(p, drag.start));
  } else if (drag.mode === 'marquee') {
    const x = Math.min(p.x, drag.p0.x), y = Math.min(p.y, drag.p0.y), w = Math.abs(p.x - drag.p0.x), hh = Math.abs(p.y - drag.p0.y);
    const m = document.getElementById('cc-marquee');
    m.setAttribute('x', x); m.setAttribute('y', y); m.setAttribute('width', w); m.setAttribute('height', hh); m.setAttribute('visibility', 'visible');
    sel = new Set(drag.keep);
    for (const n of nodesById.values()) if (n.obj.ui.x < x + w && n.obj.ui.x + W > x && n.obj.ui.y < y + hh && n.obj.ui.y + n.h > y) sel.add(n.id);
    for (const g of vpEl.querySelectorAll('.sn')) g.classList.toggle('sel', sel.has(g.dataset.node));
  }
}

function onUp(e) {
  if (!drag) return;
  const d = drag; drag = null;
  svgEl.classList.remove('wiring-audio', 'wiring-ctrl', 'wiring-from-in', 'wiring-from-out');
  if (d.mode === 'move' && d.moved) { undo.push(d.before); redo.length = 0; api.markDirty(); }
  if (d.mode === 'marquee') { document.getElementById('cc-marquee')?.setAttribute('visibility', 'hidden'); drawProps(); }
  if (d.mode === 'wire') {
    document.getElementById('cc-temp-wire')?.setAttribute('d', '');
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-pin]');
    if (target) connect(d.from, target.dataset.pin.split('|'));
  }
}

function connect(a, [id, kind, side, key]) {
  const b = { id, kind, side, key };
  if (a.kind !== b.kind) { api.toast('Audio pins connect to audio pins, control pins to control pins.', true); return; }
  if (a.side === b.side) { api.toast(a.side === 'out' ? 'Connect an output (right side) to an input (left side).' : 'Connect an input (left side) to an output (right side).', true); return; }
  const src = a.side === 'out' ? a : b, dst = a.side === 'out' ? b : a;
  if (src.id === dst.id && kind === 'audio') { api.toast('A block can\'t feed its own input.', true); return; }
  const d = api.design;
  pushUndo();
  if (kind === 'audio') {
    const toPin = Number(dst.key) + 1, fromPin = Number(src.key) + 1;
    d.audioWires = d.audioWires.filter(w => !(w.to === dst.id && Number(w.toPin) === toPin));
    d.audioWires.push({ from: src.id, fromPin, to: dst.id, toPin });
  } else {
    const from = `${src.id}.${src.key}`, to = `${dst.id}.${dst.key}`;
    if (from === to) return;
    if (!d.wires.some(w => w.from === from && w.to === to)) d.wires.push({ from, to, invert: false });
  }
  selWire = null; api.markDirty(); draw(); drawProps();
}

function onWheel(e) {
  e.preventDefault();
  const r = svgEl.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
  else { view.x -= e.deltaX; view.y -= e.deltaY; applyView(); }
}

function onKey(e) {
  if (api.tab() !== 'schematic') return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const mod = e.metaKey || e.ctrlKey;
  if (e.code === 'Space') { spaceDown = e.type === 'keydown'; svgEl?.classList.toggle('panning', spaceDown); e.preventDefault(); return; }
  if (e.type !== 'keydown') return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    if (selWire) {
      pushUndo();
      if (selWire.kind === 'audio') api.design.audioWires = api.design.audioWires.filter(w => w !== selWire.ref);
      else api.design.wires = api.design.wires.filter(w => w !== selWire.ref);
      selWire = null; api.markDirty(); draw(); drawProps();
    } else deleteNodes([...sel]);
  } else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) { if (redo.length) { undo.push(snapshotState()); restore(redo.pop()); } } else if (undo.length) { redo.push(snapshotState()); restore(undo.pop()); } }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); if (redo.length) { undo.push(snapshotState()); restore(redo.pop()); } }
  else if (mod && e.key.toLowerCase() === 'c') { copySel(); }
  else if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); paste(); }
  else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); copySel(); paste(); }
  else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); sel = new Set(nodesById.keys()); draw(); drawProps(); }
  else if (e.key === 'f' || e.key === 'F') fit();
  else if (e.key.startsWith('Arrow') && sel.size) {
    e.preventDefault(); pushUndo();
    const step = e.shiftKey ? SNAP * 4 : SNAP, dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    for (const id of sel) { const n = nodesById.get(id); if (n) { n.obj.ui.x += dx; n.obj.ui.y += dy; } }
    api.markDirty(); draw();
  } else if (e.key === 'Escape') { sel.clear(); selWire = null; draw(); drawProps(); }
}
document.addEventListener('keydown', e => api && onKey(e));
document.addEventListener('keyup', e => api && e.code === 'Space' && onKey(e));

// ---------- properties panel ----------
function drawProps() {
  if (!propsEl) return;
  const { h, field, text, select } = api;
  propsEl.innerHTML = '';
  const pad = h('div', { class: 'pad' });
  propsEl.append(pad);
  const d = api.design;
  if (selWire) {
    const w = selWire.ref;
    pad.append(h('h2', {}, selWire.kind === 'audio' ? 'Audio wire' : 'Control wire'));
    if (selWire.kind === 'audio') {
      const a = nodesById.get(w.from), b = nodesById.get(w.to);
      pad.append(h('div', {}, `${w.from} · ${a?.outs[w.fromPin - 1] || 'Out ' + w.fromPin}`), h('div', { class: 'muted' }, '↓'), h('div', {}, `${w.to} · ${b?.ins[w.toPin - 1] || 'In ' + w.toPin}`));
    } else {
      pad.append(h('div', {}, w.from), h('div', { class: 'muted' }, '↓ when it changes, set'), h('div', {}, w.to),
        field('Invert', api.check(w, 'invert', () => draw()), 'Sends the opposite value (on ↔ off).'));
    }
    pad.append(h('button', { class: 'ghost small danger', style: { marginTop: '12px' }, onclick: () => onKey({ type: 'keydown', key: 'Delete', preventDefault() {}, target: document.body }) }, 'Delete wire'));
    return;
  }
  if (sel.size > 1) {
    pad.append(h('h2', {}, `${sel.size} selected`),
      h('div', { class: 'muted' }, 'Drag to move them together. ⌘C / ⌘V copies them with the wires between them. Delete removes them.'),
      h('button', { class: 'ghost small danger', style: { marginTop: '12px' }, onclick: () => deleteNodes([...sel]) }, 'Delete selected'));
    return;
  }
  if (!sel.size) {
    pad.append(h('h2', {}, 'Schematic'),
      h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Drag components from the library onto the canvas. Drag from a pin to another pin to wire them. Save & Deploy runs the design on this Mac mini.'),
      h('table', { class: 't' }, [
        ['Wire', 'drag pin → pin'], ['Pan', 'scroll, or hold Space and drag'], ['Zoom', '⌘/Ctrl + scroll, or pinch'], ['Select several', 'drag a box, or Shift-click'],
        ['Control panel', 'double-click a block'], ['Copy / paste / duplicate', '⌘C · ⌘V · ⌘D'], ['Undo / redo', '⌘Z · ⇧⌘Z'], ['Delete', 'Delete key'], ['Fit to screen', 'F'], ['Nudge', 'arrow keys'],
      ].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', { class: 'muted' }, b)))),
      h('h3', {}, 'Pins'),
      h('div', { class: 'muted', style: { fontSize: '13px' } }, '● Round pins carry audio. Each audio input takes one wire; an output can feed many.'),
      h('div', { class: 'muted', style: { fontSize: '13px', marginTop: '4px' } }, '■ Square pins are controls. Wire a control\'s right side to another control\'s left side and the second follows the first. Choose which controls show as pins in a block\'s properties.'));
    return;
  }
  const id = [...sel][0], n = nodesById.get(id);
  if (!n) return;
  const c = CAT[n.cat];
  pad.append(h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' } },
    h('span', { style: { width: '12px', height: '12px', borderRadius: '3px', background: c.color, flex: 'none' } }),
    h('h2', { style: { margin: 0 } }, id), h('span', { class: 'muted' }, typeLabel(n))));
  if (n.type !== 'core') {
    const nameIn = h('input', { value: id, onchange: e => {
      const v = e.target.value.trim();
      if (v === id) return;
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(v)) { api.toast('Code names start with a letter and use letters, numbers, - or _.', true); e.target.value = id; return; }
      if (v.toLowerCase() === 'core' || d.components.some(x => x.id === v) || d.stations.some(x => x.id === v)) { api.toast(`"${v}" is already used.`, true); e.target.value = id; return; }
      pushUndo(); renameEverywhere(id, v); n.obj.id = v; api.markDirty(); draw(); drawProps(); drawFloats();
    } });
    pad.append(field('Code name', nameIn, 'Renaming updates wires, panel buttons and snapshots.'));
  }
  if (n.type === 'core') {
    pad.append(h('div', { class: 'muted' }, 'This Mac mini. It runs the design, does the audio processing, controls every device on the control port and serves the panels. Its status controls (Core.status, Core.dsp_load…) can be wired and put on panels.'));
  } else if (n.type === 'station') {
    const s = n.obj, url = `${location.origin}/p/${encodeURIComponent(s.id)}`;
    pad.append(field('Name', text(s, 'name', { after: () => draw() })),
      field('Shows panel', select(s, 'panelId', [['', '—'], ...d.panels.map(p => [p.id, p.name])])),
      field('URL', h('a', { href: url, target: '_blank' }, url)));
  } else {
    pad.append(field('Label', text(n.obj, 'label', { after: () => draw() })),
      field('External access', select(n.obj, 'access', [['none', 'None'], ['script', 'Scripts only'], ['external', 'External API (QRC)'], ['all', 'All']]), 'Companion / Crestron can reach it over QRC'));
    const cfgBox = api.configEditor(n.obj);
    let t = null;
    const redrawSoon = () => { clearTimeout(t); t = setTimeout(() => draw(), 250); };
    cfgBox.addEventListener('input', redrawSoon); cfgBox.addEventListener('change', redrawSoon);
    pad.append(cfgBox);
  }
  // control pins
  const names = controlNames(n);
  pad.append(h('h3', {}, 'Control pins'));
  if (!names.length) pad.append(h('div', { class: 'muted' }, 'Save & Deploy to list this block\'s controls.'));
  else {
    const filter = h('input', { placeholder: `Filter ${names.length} controls…`, oninput: () => paint() });
    const list = h('div', { style: { maxHeight: '260px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: '6px', padding: '4px 8px', marginTop: '6px' } });
    const shown = new Set(n.ctrl);
    const paint = () => {
      list.innerHTML = '';
      const q = filter.value.toLowerCase();
      for (const name of names.filter(x => x.toLowerCase().includes(q)).slice(0, 400)) {
        const meta = controlMeta(n.id, name);
        list.append(h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '13px', padding: '2px 0' } },
          h('input', { type: 'checkbox', checked: shown.has(name), onchange: e => {
            pushUndo();
            const ui = n.obj.ui; ui.pins = [...new Set(ui.pins ?? n.ctrl)];
            if (e.target.checked) ui.pins.push(name); else ui.pins = ui.pins.filter(x => x !== name);
            if (e.target.checked) shown.add(name); else shown.delete(name);
            api.markDirty(); draw();
          } }), h('code', {}, name), h('span', { class: 'muted', style: { fontSize: '11px' } }, meta ? meta.type + (meta.mode === 'r' ? ' · read-only' : '') : '')));
      }
    };
    paint();
    pad.append(filter, list);
  }
  pad.append(h('div', { style: { display: 'flex', gap: '8px', marginTop: '14px' } },
    h('button', { class: 'ghost small', onclick: () => openFloat(id) }, 'Open control panel'),
    n.type !== 'core' ? h('button', { class: 'ghost small danger', onclick: () => deleteNodes([id]) }, 'Delete') : null));
}

// ---------- floating control panels (double-click a block) ----------
function openFloat(id) {
  const dsp = nodesById.get(id)?.type.startsWith('dsp-') || nodesById.get(id)?.type === 'globalcache';
  if (!floats.has(id)) floats.set(id, dsp ? { x: 24 + floats.size * 28, y: 64 + floats.size * 28 } : { x: 40 + floats.size * 28, y: 40 + floats.size * 28 });
  drawFloats();
}
function drawFloats() {
  if (!wrapEl) return;
  wrapEl.querySelectorAll('.cc-float').forEach(x => x.remove());
  const { h } = api;
  for (const [id, pos] of floats) {
    if (!nodesById.has(id)) { floats.delete(id); continue; }
    const n = nodesById.get(id);
    const rich = n.type.startsWith('dsp-') || n.type === 'globalcache';
    const ed = rich && !pos.list && liveComp(id) ? (n.type === 'globalcache' ? globalCacheEditor(n.obj, { values: api.values, send: api.send }, liveComp(id)) : dspEditor(n.obj, { values: api.values, send: api.send })) : null;
    const notDeployed = rich && !liveComp(id);
    const body = h('div', { class: 'cc-float-body' }, notDeployed ? h('div', { class: 'pad muted' }, 'Save & Deploy to bring this block to life, then open it again.') : (ed || api.liveControls(id)));
    const toggle = rich ? h('button', { class: 'ghost small', title: 'Switch between the console view and the full control list', onclick: () => { pos.list = !pos.list; drawFloats(); } }, pos.list ? (n.type === 'globalcache' ? 'Control screen' : 'Console view') : 'Control list') : null;
    const head = h('div', { class: 'cc-float-head' }, h('strong', {}, id), h('span', { class: 'muted', style: { marginLeft: '6px', fontSize: '12px' } }, typeLabel(n) + (n.obj.label ? ` · ${n.obj.label}` : '')), h('span', { style: { flex: 1 } }),
      toggle, h('button', { class: 'ghost small', style: { marginLeft: '6px' }, onclick: () => { floats.delete(id); drawFloats(); } }, '✕'));
    const box = h('div', { class: `cc-float${ed ? ' dark' : ''}`, style: { left: pos.x + 'px', top: pos.y + 'px' } }, head, body);
    box.addEventListener('pointerdown', () => { if (wrapEl.lastElementChild !== box) wrapEl.append(box); }, true); // bring to front
    head.addEventListener('pointerdown', e => {
      if (e.target.tagName === 'BUTTON') return;
      const sx = e.clientX, sy = e.clientY, x0 = pos.x, y0 = pos.y;
      const mv = ev => { pos.x = x0 + ev.clientX - sx; pos.y = y0 + ev.clientY - sy; box.style.left = pos.x + 'px'; box.style.top = pos.y + 'px'; };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    });
    wrapEl.append(box);
  }
}

// ---------- page ----------
export function renderSchematic(main, theApi) {
  api = theApi;
  const { h } = api;
  api.design.audioWires ||= []; api.design.wires ||= []; api.design.stations ||= [];
  // library
  const lib = h('div', { class: 'col left', style: { width: '250px' } });
  const libPad = h('div', { class: 'pad' });
  const search = h('input', { placeholder: 'Search components…', value: libSearch, oninput: e => { libSearch = e.target.value; paintLib(); } });
  const libList = h('div', { style: { marginTop: '8px' } });
  const paintLib = () => {
    libList.innerHTML = '';
    const q = libSearch.toLowerCase();
    const match = i => !q || i.label.toLowerCase().includes(q) || (i.desc || '').toLowerCase().includes(q);
    const itemRow = it => {
      const color = CAT[catOf(it.type === 'station' ? 'station' : it.type)].color;
      return h('div', { class: 'lib-item', draggable: true, title: it.desc || '',
        ondragstart: e => { e.dataTransfer.setData('application/x-cc-item', JSON.stringify(it)); e.dataTransfer.effectAllowed = 'copy'; },
        ondblclick: () => { const r = svgEl.getBoundingClientRect(); createAt(it, (r.width / 2 - view.x) / view.z - W / 2, (r.height / 2 - view.y) / view.z - 40); } },
        h('span', { class: 'lib-swatch', style: { background: color } }), it.label);
    };
    // Returns the folder element, or null when nothing in it matches the search.
    const folder = (f, path, depth) => {
      const items = (f.items || []).filter(match);
      const subs = (f.folders || []).map(sf => folder(sf, `${path}/${sf.name}`, depth + 1)).filter(Boolean);
      if (!items.length && !subs.length) return null;
      const count = items.length + subs.reduce((n, el) => n + Number(el.dataset.count), 0);
      const open = q ? true : libIsOpen(path, depth);
      const body = h('div', { class: 'lib-folder-body', style: { display: open ? '' : 'none' } }, ...subs, ...items.map(itemRow));
      const head = h('div', { class: `lib-folder-head depth-${Math.min(depth, 1)}`, title: open ? 'Click to collapse' : 'Click to expand',
        onclick: () => { if (q) return; libSetOpen(path, !libIsOpen(path, depth)); paintLib(); } },
        h('span', { class: `lib-chev${open ? ' open' : ''}` }, '▸'), h('span', { class: 'lib-folder-icon' }, open ? '📂' : '📁'),
        h('span', { style: { flex: 1 } }, f.name), h('span', { class: 'lib-count' }, String(count)));
      const el = h('div', { class: 'lib-folder' }, head, body);
      el.dataset.count = count;
      return el;
    };
    let any = false;
    for (const f of library()) { const el = folder(f, f.name, 0); if (el) { libList.append(el); any = true; } }
    if (!any) libList.append(h('div', { class: 'muted', style: { fontSize: '12px', padding: '6px 8px' } }, 'No components match.'));
  };
  paintLib();
  libPad.append(h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } }, h('h2', { style: { margin: 0 } }, 'Components'),
      h('button', { class: 'ghost small', title: 'Import a product block (.ccblock). You can also drop block files here.', onclick: () => api.pickImport() }, '+ Import')),
    h('div', { style: { height: '8px' } }), search, libList,
    h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '12px' } }, 'Drag onto the schematic, or double-click to drop it in the middle. Drop .ccblock files here to import new products.'));
  api.dropTarget(lib);
  lib.append(libPad);

  // canvas
  wrapEl = h('div', { class: 'schem-wrap' });
  svgEl = el('svg', { class: 'schem' });
  const defs = el('defs', {}, el('pattern', { id: 'cc-grid', width: 16, height: 16, patternUnits: 'userSpaceOnUse' }, el('circle', { cx: 1, cy: 1, r: 1, fill: '#d5dae3' })));
  vpEl = el('g');
  svgEl.append(defs, vpEl);
  svgEl.addEventListener('pointerdown', onDown);
  svgEl.addEventListener('pointermove', onMove);
  svgEl.addEventListener('pointerup', onUp);
  svgEl.addEventListener('pointercancel', onUp);
  svgEl.addEventListener('wheel', onWheel, { passive: false });
  svgEl.addEventListener('dblclick', e => {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const node = t?.closest?.('[data-node]');
    if (node && !t.closest('[data-pin]')) openFloat(node.dataset.node);
  });
  // Safari trackpad pinch
  let gz = 1;
  svgEl.addEventListener('gesturestart', e => { e.preventDefault(); gz = 1; });
  svgEl.addEventListener('gesturechange', e => { e.preventDefault(); const r = svgEl.getBoundingClientRect(); zoomAt(e.scale / gz, e.clientX - r.left, e.clientY - r.top); gz = e.scale; });
  wrapEl.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-cc-item')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  wrapEl.addEventListener('drop', e => {
    const raw = e.dataTransfer.getData('application/x-cc-item'); if (!raw) return;
    e.preventDefault();
    const p = toWorld(e);
    createAt(JSON.parse(raw), p.x - 20, p.y - 14);
  });
  zoomLabel = h('span', { class: 'muted', style: { minWidth: '44px', textAlign: 'center', fontSize: '12px' } });
  const r = svgEl;
  const tools = h('div', { class: 'schem-tools' },
    h('button', { class: 'ghost small', title: 'Zoom out', onclick: () => { const b = r.getBoundingClientRect(); zoomAt(1 / 1.2, b.width / 2, b.height / 2); } }, '−'), zoomLabel,
    h('button', { class: 'ghost small', title: 'Zoom in', onclick: () => { const b = r.getBoundingClientRect(); zoomAt(1.2, b.width / 2, b.height / 2); } }, '+'),
    h('button', { class: 'ghost small', title: 'Fit (F)', onclick: fit }, 'Fit'),
    h('button', { class: 'ghost small', title: 'Undo (⌘Z)', onclick: () => onKey({ type: 'keydown', key: 'z', metaKey: true, preventDefault() {}, target: document.body }) }, 'Undo'),
    h('button', { class: 'ghost small', title: 'Redo (⇧⌘Z)', onclick: () => onKey({ type: 'keydown', key: 'z', metaKey: true, shiftKey: true, preventDefault() {}, target: document.body }) }, 'Redo'));
  wrapEl.append(svgEl, tools);
  const center = h('div', { class: 'col fill', style: { position: 'relative', overflow: 'hidden' } }, wrapEl);

  propsEl = h('div', { class: 'col right', style: { width: '340px' } });
  main.append(lib, center, propsEl);
  const firstTime = !localStorage.getItem('cc-schematic-view');
  draw(); drawProps(); drawFloats();
  if (firstTime) requestAnimationFrame(fit);
}

// Called when live data changes (after a deploy): refresh status dots and pins.
export function refreshSchematic() { if (vpEl && api?.tab() === 'schematic') { draw(); drawProps(); drawFloats(); } }
