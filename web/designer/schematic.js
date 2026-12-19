// Schematic editor, Q-SYS style: a component library on the left, a canvas you drag components onto
// and wire pin to pin, and a properties panel on the right. Double-click a block for its control panel.
//
// Audio pins (round) carry audio between audio blocks. Control pins (square) tie controls together:
// a wire from a control's output (right side) to another control's input (left side) is a control wire.
import { DSP_KINDS, dspPins, dspConfig } from '/shared/dsp-schema.js';
import { blockPanel } from './block-panels.js';
import { renderProperties, dialog } from './properties.js';
import { CAT, LOGIC_LABELS, catOf, controlsOf, prettyName, typeWord } from './catalog.js';
import { openPicker, closePicker } from './picker.js';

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

const SNAP = 8, W = 210, HEADER = 38, ROW = 18, FOOT = 18;
const NS = 'http://www.w3.org/2000/svg';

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
function typeLabel(n) {
  if (n.type.startsWith('dsp-')) return DSP_KINDS[n.type.slice(4)]?.label || n.type;
  if (n.type === 'logic') return LOGIC_LABELS[n.obj.config?.kind] || 'Logic';
  if (n.type === 'station') return 'Panel station';
  if (n.type === 'core') return 'This Mac mini';
  if (n.type.startsWith('block:') && !api.drivers.find(d => d.type === n.type)) return `${n.type.slice(6)} (not imported)`;
  return api.drivers.find(d => d.type === n.type)?.label || n.type;
}
function liveComp(id) { return api.live.find(c => c.id === id); }
// Cached per redraw: a big mixer has thousands of controls.
let ctrlCache = new Map();
function controlList(id) { if (!ctrlCache.has(id)) ctrlCache.set(id, controlsOf(api.design, api.live, id)); return ctrlCache.get(id); }
function controlNames(n) { return controlList(n.id).map(k => k.name); }
function controlMeta(id, name) { return controlList(id).find(k => k.name === name); }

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
    n.h = Math.max(56, HEADER + 6 + n.audioRows * ROW + (n.audioRows && n.ctrl.length ? 8 : 0) + n.ctrl.length * ROW + 8 + FOOT);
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
  noteRecent(item);
  draw();
  clearSpot(obj);
  api.markDirty(); draw(); drawProps();
  return obj;
}
// If a new block lands on top of another, slide it to the nearest clear spot.
function clearSpot(obj) {
  const me = nodesById.get(obj.id);
  if (!me) return;
  const others = [...nodesById.values()].filter(n => n !== me);
  const hits = (x, y) => others.some(n => x < n.obj.ui.x + W + 16 && x + W + 16 > n.obj.ui.x && y < n.obj.ui.y + n.h + 16 && y + me.h + 16 > n.obj.ui.y);
  const x0 = obj.ui.x, y0 = obj.ui.y;
  if (!hits(x0, y0)) return;
  for (let r = 1; r < 40; r++) {
    for (const [dx, dy] of [[0, r], [0, -r], [r, 0], [-r, 0], [r, r], [-r, r], [r, -r], [-r, -r]]) {
      const x = snap(x0 + dx * 24), y = snap(y0 + dy * 24);
      if (!hits(x, y)) { obj.ui.x = x; obj.ui.y = y; return; }
    }
  }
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
  g.append(el('path', { d: `M0 6 a6 6 0 0 1 6 -6 h${W - 12} a6 6 0 0 1 6 6 v${HEADER - 6} h${-W} z`, fill: n.obj.ui?.color || c.color }));
  if (n.obj.notes) g.append(el('title', {}, `${n.id}: ${n.obj.notes}`));
  const fitText = (t, max) => (t.length > max ? t.slice(0, max - 1) + '…' : t);
  const sub = n.obj.label && n.type !== 'station' ? `${typeLabel(n)} · ${n.obj.label}` : typeLabel(n);
  g.append(el('text', { x: 10, y: 16, class: 'sn-title' }, fitText(n.id, 24), el('title', {}, n.id)));
  g.append(el('text', { x: 10, y: 31, class: 'sn-type' }, fitText(sub, 32), el('title', {}, sub)));
  if (st) g.append(el('circle', { cx: W - 12, cy: 12, r: 4.5, class: st.online ? 'sn-ok' : 'sn-bad' }, el('title', {}, st.text || '')));
  n.ins.forEach((name, i) => {
    const y = HEADER + 6 + i * ROW + ROW / 2;
    g.append(el('text', { x: 10, y: y + 3.5, class: 'sn-pin-label' }, n.outs.length ? fitText(name, 13) : fitText(name, 26), el('title', {}, name)));
    g.append(el('circle', { cx: 0, cy: y, r: 5, class: 'pin audio', 'data-pin': `${n.id}|audio|in|${i}` }));
  });
  n.outs.forEach((name, i) => {
    const y = HEADER + 6 + i * ROW + ROW / 2;
    g.append(el('text', { x: W - 10, y: y + 3.5, class: 'sn-pin-label', 'text-anchor': 'end' }, n.ins.length ? fitText(name, 13) : fitText(name, 26), el('title', {}, name)));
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
  // footer: add or remove control pins without leaving the canvas
  const fy = n.h - FOOT / 2 - 3;
  const add = el('g', { class: 'sn-add', 'data-addpins': n.id },
    el('rect', { x: 6, y: fy - 8, width: W - 12, height: 16, rx: 4 }),
    el('text', { x: W / 2, y: fy + 3.5, 'text-anchor': 'middle' }, n.ctrl.length ? '+ control pins' : '+ add control pins to wire controls'),
    el('title', {}, 'Choose which controls show as square pins, so you can wire them'));
  g.append(add);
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
  ctrlCache = new Map();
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
  vpEl.append(el('text', { class: 'wire-hint', id: 'cc-wire-hint', visibility: 'hidden' }));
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
let lastPointer = null;   // last pointer position over the canvas, for keyboard quick-add
const HOT_RADIUS = 26;    // screen pixels: how close a pin must be to snap a wire to it

// Pins a wire that started at `from` may end on.
function wireTargets(from) {
  const out = [];
  for (const n of nodesById.values()) {
    if (from.kind === 'audio') {
      if (n.id === from.id) continue;
      const list = from.side === 'out' ? n.ins : n.outs;
      list.forEach((name, i) => out.push({ id: n.id, kind: 'audio', side: from.side === 'out' ? 'in' : 'out', key: String(i), label: name, pos: pinPos(n, 'audio', from.side === 'out' ? 'in' : 'out', i) }));
    } else {
      n.ctrl.forEach((name, i) => {
        if (from.side === 'out' && controlMeta(n.id, name)?.mode === 'r') return; // read-only controls have no input
        if (n.id === from.id && name === from.key) return;
        out.push({ id: n.id, kind: 'ctrl', side: from.side === 'out' ? 'in' : 'out', key: name, label: name, pos: pinPos(n, 'ctrl', from.side === 'out' ? 'in' : 'out', i) });
      });
    }
  }
  return out;
}
const pinEl = t => vpEl.querySelector(`[data-pin="${CSS.escape(`${t.id}|${t.kind}|${t.side}|${t.key}`)}"]`);
function nodeAt(p) {
  let hit = null;
  for (const n of nodesById.values()) if (p.x >= n.obj.ui.x && p.x <= n.obj.ui.x + W && p.y >= n.obj.ui.y && p.y <= n.obj.ui.y + n.h) hit = n;
  return hit;
}
// How many parallel audio wires a Shift-drop would make.
function multiCount(from, to) {
  const a = nodesById.get(from.id), b = nodesById.get(to.id);
  if (!a || !b) return 1;
  const src = from.side === 'out' ? from : to, dst = from.side === 'out' ? to : from;
  const sn = nodesById.get(src.id), dn = nodesById.get(dst.id);
  return Math.max(1, Math.min(sn.outs.length - Number(src.key), dn.ins.length - Number(dst.key)));
}
// Where a wire dropped on a block body (not on a pin) goes: the first free input, or the matching output.
function bodyTarget(from, n) {
  if (from.kind !== 'audio' || n.id === from.id) return null;
  if (from.side === 'out') {
    if (!n.ins.length) return null;
    const i = n.ins.findIndex((_, k) => !api.design.audioWires.some(w => w.to === n.id && Number(w.toPin) === k + 1));
    return i < 0 ? { full: true } : { id: n.id, kind: 'audio', side: 'in', key: String(i), label: n.ins[i], pos: pinPos(n, 'audio', 'in', i) };
  }
  if (!n.outs.length) return null;
  const i = Math.min(Number(from.key), n.outs.length - 1);
  return { id: n.id, kind: 'audio', side: 'out', key: String(i), label: n.outs[i], pos: pinPos(n, 'audio', 'out', i) };
}
function setHint(text, p) {
  const t = document.getElementById('cc-wire-hint');
  if (!t) return;
  if (!text) { t.setAttribute('visibility', 'hidden'); return; }
  t.textContent = text;
  t.setAttribute('x', p.x + 14 / view.z); t.setAttribute('y', p.y - 10 / view.z);
  t.setAttribute('font-size', 12 / view.z);
  t.setAttribute('visibility', 'visible');
}

function onDown(e) {
  closePicker();
  if (e.button === 1 || (e.button === 0 && spaceDown)) { drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; svgEl.setPointerCapture(e.pointerId); e.preventDefault(); return; }
  if (e.button !== 0) return;
  const pin = e.target.closest('[data-pin]'), wire = e.target.closest('[data-wire]'), node = e.target.closest('[data-node]'), addPins = e.target.closest('[data-addpins]');
  const p = toWorld(e);
  if (addPins) { e.preventDefault(); const id = addPins.dataset.addpins; sel = new Set([id]); selWire = null; draw(); drawProps(); pinPicker(id, e.clientX, e.clientY); return; }
  if (pin) {
    const [id, kind, side, key] = pin.dataset.pin.split('|');
    const n = nodesById.get(id);
    const idx = kind === 'audio' ? Number(key) : n.ctrl.indexOf(key);
    const from = { id, kind, side, key };
    drag = { mode: 'wire', from, start: pinPos(n, kind, side, idx), targets: wireTargets(from), hot: null };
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
  lastPointer = { clientX: e.clientX, clientY: e.clientY };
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
    // snap to the nearest compatible pin
    let best = null, bd = HOT_RADIUS / view.z;
    for (const t of drag.targets) { const d = Math.hypot(t.pos.x - p.x, t.pos.y - p.y); if (d < bd) { bd = d; best = t; } }
    let body = null;
    if (!best) { const n = nodeAt(p); if (n) { body = bodyTarget(drag.from, n) || {}; body.node = n; } }
    const hot = best || (body && body.id ? body : null);
    if (drag.hot && drag.hotEl) drag.hotEl.classList.remove('pin-hot');
    drag.hot = hot; drag.hotEl = hot ? pinEl(hot) : null;
    drag.hotEl?.classList.add('pin-hot');
    for (const g of vpEl.querySelectorAll('.sn.drop-hot')) g.classList.remove('drop-hot');
    if (!best && body) body.node.g?.classList.add('drop-hot');
    const end = hot ? hot.pos : p;
    const t = document.getElementById('cc-temp-wire');
    t.setAttribute('class', `wire temp ${drag.from.kind}`);
    t.setAttribute('d', drag.from.side === 'out' ? wirePath(drag.start, end) : wirePath(end, drag.start));
    let hint = '';
    if (hot) {
      hint = `→ ${hot.id} · ${hot.label}`;
      if (hot.kind === 'audio') { const n = multiCount(drag.from, hot); if (n > 1) hint += e.shiftKey ? `   (all ${n} channels)` : `   ⇧ Shift: wire ${n} channels`; }
    } else if (body?.full) hint = 'Every input is wired: drop on a pin to replace one';
    else if (body?.node && drag.from.kind === 'ctrl') hint = `→ ${body.node.id}: choose a control…`;
    else if (!body) hint = 'Let go on empty space to add a block here';
    setHint(hint, p);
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
    setHint('');
    d.hotEl?.classList.remove('pin-hot');
    for (const g of vpEl.querySelectorAll('.sn.drop-hot')) g.classList.remove('drop-hot');
    if (e.type === 'pointercancel') return;
    const p = toWorld(e);
    if (d.hot) { connect(d.from, d.hot, { count: e.shiftKey && d.hot.kind === 'audio' ? multiCount(d.from, d.hot) : 1 }); return; }
    const n = nodeAt(p);
    if (n) {
      const bt = bodyTarget(d.from, n);
      if (bt?.full) api.toast(`Every input on ${n.id} is already wired. Drop on a pin to replace that wire.`, true);
      else if (d.from.kind === 'ctrl') wireToControl(d.from, n.id, e.clientX, e.clientY);
      else if (!bt) api.toast(d.from.side === 'out' ? `${n.id} has no audio inputs.` : `${n.id} has no audio outputs.`, true);
      return;
    }
    // dropped on empty space: add a block here, already wired
    quickAdd(e.clientX, e.clientY, p, d.from);
  }
}

// Wire a control pin to a control on a block chosen from a list (adds the pin if it isn't shown).
function wireToControl(from, id, cx, cy) {
  const list = controlList(id).filter(k => from.side === 'in' || k.mode !== 'r');
  if (!list.length) { api.toast(liveComp(id) ? `${id} has no controls to wire to.` : `Save to Core & Run to list ${id}'s controls.`, true); return; }
  openPicker({ x: cx, y: cy, title: `Wire ${from.id}.${from.key} ${from.side === 'out' ? 'to' : 'from'} a control on ${id}`, placeholder: `Search ${list.length} controls…`,
    items: list.map(k => ({ label: k.name, sub: typeWord(k), value: k.name })),
    onPick: it => connect(from, { id, kind: 'ctrl', side: from.side === 'out' ? 'in' : 'out', key: it.value }) });
}

function connect(a, b, { count = 1, noUndo = false } = {}) {
  if (a.kind !== b.kind) { api.toast('Audio pins connect to audio pins, control pins to control pins.', true); return; }
  if (a.side === b.side) { api.toast(a.side === 'out' ? 'Connect an output (right side) to an input (left side).' : 'Connect an input (left side) to an output (right side).', true); return; }
  const src = a.side === 'out' ? a : b, dst = a.side === 'out' ? b : a;
  if (src.id === dst.id && a.kind === 'audio') { api.toast('A block can\'t feed its own input.', true); return; }
  const d = api.design;
  if (a.kind === 'audio') {
    if (!noUndo) pushUndo();
    for (let i = 0; i < count; i++) {
      const toPin = Number(dst.key) + 1 + i, fromPin = Number(src.key) + 1 + i;
      d.audioWires = d.audioWires.filter(w => !(w.to === dst.id && Number(w.toPin) === toPin));
      d.audioWires.push({ from: src.id, fromPin, to: dst.id, toPin });
    }
    if (count > 1) api.toast(`Wired ${count} channels: ${src.id} ${Number(src.key) + 1}–${Number(src.key) + count} → ${dst.id} ${Number(dst.key) + 1}–${Number(dst.key) + count}`);
  } else {
    const from = `${src.id}.${src.key}`, to = `${dst.id}.${dst.key}`;
    if (from === to) return;
    if (!noUndo) pushUndo();
    // make sure both ends show as pins
    for (const [id, key] of [[src.id, src.key], [dst.id, dst.key]]) {
      const n = nodesById.get(id);
      if (n && !n.ctrl.includes(key)) { const ui = n.obj.ui; ui.pins = [...new Set([...(ui.pins ?? n.ctrl), key])]; }
    }
    if (!d.wires.some(w => w.from === from && w.to === to)) d.wires.push({ from, to, invert: false });
  }
  selWire = null; api.markDirty(); draw(); drawProps();
}

// ---------- quick add (search to place a block; optionally wired to a dangling wire) ----------
function flatLibrary() {
  const out = [];
  const walk = (f, path) => { for (const it of f.items || []) out.push({ ...it, path }); for (const sf of f.folders || []) walk(sf, `${path} › ${sf.name}`); };
  for (const f of library()) walk(f, f.name);
  return out;
}
function itemPins(it) {
  if (!it.type.startsWith('dsp-')) return { ins: [], outs: [] };
  const k = it.type.slice(4);
  return dspPins(k, dspConfig(k, it.config || {}));
}
const itemKey = it => `${it.type}|${it.config?.kind || ''}`;
function recentItems() { try { return JSON.parse(localStorage.getItem('cc-lib-recent')) || []; } catch { return []; } }
function noteRecent(it) {
  const list = [{ type: it.type, label: it.label, desc: it.desc, config: it.config }, ...recentItems().filter(x => itemKey(x) !== itemKey(it))].slice(0, 6);
  localStorage.setItem('cc-lib-recent', JSON.stringify(list));
}

function quickAdd(cx, cy, p, from) {
  let items = flatLibrary();
  if (from?.kind === 'audio') items = items.filter(it => (from.side === 'out' ? itemPins(it).ins.length : itemPins(it).outs.length));
  const recent = recentItems().map(itemKey);
  const rows = items.map(it => ({ label: it.label, sub: it.path, color: CAT[catOf(it.type === 'station' ? 'station' : it.type)].color, group: recent.includes(itemKey(it)) ? 'Recent' : it.path.split(' › ')[0], value: it, _r: recent.indexOf(itemKey(it)) }));
  rows.sort((a, b) => (a._r < 0 ? 99 : a._r) - (b._r < 0 ? 99 : b._r));
  const title = !from ? 'Add a component here' : from.kind === 'audio' ? `Add a block wired ${from.side === 'out' ? 'from' : 'to'} ${from.id}` : `Add a block, then pick the control to wire`;
  openPicker({ x: cx, y: cy, title, placeholder: 'Type to search: mixer, eq, relay…', items: rows, hint: '↑↓ to choose · Enter to add · Esc to cancel',
    onPick: r => {
      const it = r.value;
      const pins = itemPins(it);
      // line the new block's pin up with the end of the wire
      let x = p.x - 20, y = p.y - 14;
      if (from?.kind === 'audio') { x = from.side === 'out' ? p.x + 30 : p.x - W - 30; y = p.y - HEADER - 6 - ROW / 2; }
      const obj = createAt(it, x, y);
      if (!from) return;
      if (from.kind === 'audio') {
        const i = from.side === 'out' ? 0 : Math.min(Number(from.key), pins.outs.length - 1);
        connect(from, { id: obj.id, kind: 'audio', side: from.side === 'out' ? 'in' : 'out', key: String(Math.max(0, i)) }, { noUndo: true });
      } else setTimeout(() => wireToControl(from, obj.id, cx, cy), 0);
    } });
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
  else if ((e.key === '/' || e.key === 'Tab') && (t === document.body || svgEl?.contains(t))) {
    e.preventDefault();
    const r = svgEl.getBoundingClientRect();
    const at = lastPointer && lastPointer.clientX >= r.left && lastPointer.clientX <= r.right && lastPointer.clientY >= r.top && lastPointer.clientY <= r.bottom ? lastPointer : { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    quickAdd(at.clientX, at.clientY, toWorld(at));
  }
  else if (e.key.startsWith('Arrow') && sel.size) {
    e.preventDefault(); pushUndo();
    const step = e.shiftKey ? SNAP * 4 : SNAP, dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    for (const id of sel) { const n = nodesById.get(id); if (n) { n.obj.ui.x += dx; n.obj.ui.y += dy; } }
    api.markDirty(); draw();
  } else if (e.key === 'Escape') { sel.clear(); selWire = null; draw(); drawProps(); }
}
document.addEventListener('keydown', e => api && onKey(e));
document.addEventListener('keyup', e => api && e.code === 'Space' && onKey(e));

// ---------- control pins picker ----------
function pinPicker(id, cx, cy) {
  const n = nodesById.get(id);
  if (!n) return;
  const list = controlList(id);
  if (!list.length) { api.toast(liveComp(id) || id === 'Core' ? `${id} has no controls.` : `${id} has no controls yet. Add some in its properties, or Save to Core & Run to list them.`, true); return; }
  openPicker({ x: cx, y: cy, title: `Control pins on ${id}`, placeholder: `Search ${list.length} controls…`, keepOpen: true,
    hint: 'Click to show or hide a pin · Esc when done',
    items: () => { const cur = nodesById.get(id) || n; return list.map(k => ({ label: k.name, sub: typeWord(k), checked: cur.ctrl.includes(k.name), value: k.name })); },
    onPick: it => {
      const cur = nodesById.get(id) || n;
      pushUndo();
      const ui = cur.obj.ui; ui.pins = [...new Set(ui.pins ?? cur.ctrl)];
      if (cur.ctrl.includes(it.value)) {
        if (api.design.wires.some(w => w.from === `${id}.${it.value}` || w.to === `${id}.${it.value}`)) { api.toast('That pin has wires. Delete them first.', true); undo.pop(); return; }
        ui.pins = ui.pins.filter(x => x !== it.value);
      } else ui.pins.push(it.value);
      api.markDirty(); draw(); drawProps();
    } });
}

// ---------- right-click menus ----------
function onContext(e) {
  e.preventDefault();
  const node = e.target.closest('[data-node]'), wire = e.target.closest('[data-wire]');
  const run = it => it.value();
  if (node) {
    const id = node.dataset.node, n = nodesById.get(id);
    if (!sel.has(id)) { sel = new Set([id]); selWire = null; draw(); drawProps(); }
    const many = sel.size > 1;
    const items = many ? [
      { label: `Copy ${sel.size} blocks`, key: '⌘C', value: () => copySel() },
      { label: `Duplicate ${sel.size} blocks`, key: '⌘D', value: () => { copySel(); paste(); } },
      { label: `Delete ${sel.size} blocks`, key: '⌫', value: () => deleteNodes([...sel]) },
    ] : [
      { label: 'Open control panel', key: 'dbl-click', value: () => openFloat(id) },
      { label: 'Control pins…', value: () => setTimeout(() => pinPicker(id, e.clientX, e.clientY), 0) },
      api.addToPanel ? { label: 'Put its controls on a panel…', value: () => setTimeout(() => panelPicker(id, e.clientX, e.clientY), 0) } : null,
      n.type !== 'core' ? { label: 'Duplicate', key: '⌘D', value: () => { copySel(); paste(); } } : null,
      n.type !== 'core' ? { label: 'Delete', key: '⌫', value: () => deleteNodes([id]) } : null,
    ].filter(Boolean);
    openPicker({ x: e.clientX, y: e.clientY, title: many ? `${sel.size} selected` : id, search: false, items, onPick: run });
    return;
  }
  if (wire) {
    const w = wire.cc_wire;
    selWire = w; sel.clear(); draw(); drawProps();
    const items = [
      w.kind === 'ctrl' ? { label: w.ref.invert ? 'Don\'t invert' : 'Invert (on ↔ off)', value: () => { pushUndo(); w.ref.invert = !w.ref.invert; api.markDirty(); draw(); drawProps(); } } : null,
      { label: 'Delete wire', key: '⌫', value: () => onKey({ type: 'keydown', key: 'Delete', preventDefault() {}, target: document.body }) },
    ].filter(Boolean);
    openPicker({ x: e.clientX, y: e.clientY, title: w.kind === 'audio' ? 'Audio wire' : 'Control wire', search: false, items, onPick: run });
    return;
  }
  quickAdd(e.clientX, e.clientY, toWorld(e));
}

// Pick a panel page for a block's controls.
function panelPicker(id, cx, cy) {
  const pages = [];
  for (const p of api.design.panels) for (const pg of p.pages || []) pages.push({ label: `${p.name} › ${pg.name}`, sub: `${pg.elements?.length || 0} elements`, value: { panel: p.id, page: pg.id } });
  pages.push({ label: '+ New panel', sub: 'Make a new panel for it', value: { panel: null } });
  openPicker({ x: cx, y: cy, title: `Put ${id} on a panel page`, items: pages, search: pages.length > 6, onPick: it => api.addToPanel(id, it.value) });
}

// ---------- properties panel ----------
function drawProps() {
  if (!propsEl) return;
  const { h, field, text, select } = api;
  propsEl.innerHTML = '';
  propsEl.classList.remove('pg-host');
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
  if (!sel.size) {
    pad.append(h('h2', {}, 'Schematic'),
      h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Add blocks from the library, or double-click the canvas (or press /) and type what you want. Drag from a pin to wire it. Save to Core & Run runs the design on this Mac mini.'),
      h('table', { class: 't' }, [
        ['Add a block', 'double-click the canvas, / or Tab, then type'], ['Add a block already wired', 'drag a wire out of a pin, let go on empty space'],
        ['Wire', 'drag pin → pin (it snaps to the nearest pin)'], ['Wire to the next free input', 'drop the wire anywhere on a block'], ['Wire every channel', 'hold Shift as you let go'],
        ['Insert into a wire', 'drop a library block on an audio wire'], ['Wire controls', '+ control pins on a block, then drag ■ → ■'], ['More actions', 'right-click a block, wire or the canvas'],
        ['Pan', 'scroll, or hold Space and drag'], ['Zoom', '⌘/Ctrl + scroll, or pinch'], ['Select several', 'drag a box, or Shift-click'],
        ['Control panel', 'double-click a block'], ['Copy / paste / duplicate', '⌘C · ⌘V · ⌘D'], ['Undo / redo', '⌘Z · ⇧⌘Z'], ['Delete', 'Delete key'], ['Fit to screen', 'F'], ['Nudge', 'arrow keys'],
      ].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', { class: 'muted' }, b)))),
      h('h3', {}, 'Pins'),
      h('div', { class: 'muted', style: { fontSize: '13px' } }, '● Round pins carry audio. Each audio input takes one wire; an output can feed many.'),
      h('div', { class: 'muted', style: { fontSize: '13px', marginTop: '4px' } }, '■ Square pins are controls. Wire a control\'s right side to another control\'s left side and the second follows the first. Click "+ control pins" on a block to choose which controls show.'));
    return;
  }
  const all = [...sel].map(x => nodesById.get(x)).filter(Boolean);
  if (!all.length) return;
  // Several blocks: the Core has no shared properties, so leave it out of the grid.
  const nodes = all.length > 1 ? all.filter(x => x.type !== 'core') : all;
  const sameType = nodes.every(x => x.type === nodes[0].type);
  const n = nodes[0], id = n.id, multi = nodes.length > 1;
  const groupLabel = sameType ? typeLabel(n) : 'blocks';
  const c = CAT[n.cat];
  propsEl.classList.add('pg-host');
  pad.classList.add('pg-pad');
  pad.append(h('div', { class: 'pg-head' },
    h('span', { style: { width: '12px', height: '12px', borderRadius: '3px', background: sameType ? n.obj.ui?.color || c.color : 'var(--muted)', flex: 'none' } }),
    h('div', { style: { minWidth: 0 } }, h('div', { class: 'pg-title' }, multi ? (sameType ? `${nodes.length} × ${groupLabel}` : `${nodes.length} blocks selected`) : id), h('div', { class: 'muted', style: { fontSize: '12px' } }, multi ? nodes.map(x => x.id).join(', ') : typeLabel(n)))),
    h('div', { class: 'pg-tools' },
      !multi ? h('button', { class: 'ghost small', title: 'Double-click the block for the same', onclick: () => openFloat(id) }, 'Control panel') : null,
      !multi && api.addToPanel && n.type !== 'station' ? h('button', { class: 'ghost small', title: 'Make touch-panel controls for this block (faders, buttons, meters) on a panel page', onclick: e => panelPicker(id, e.clientX, e.clientY) }, 'Put on a panel…') : null,
      n.type !== 'core' ? h('button', { class: 'ghost small danger', onclick: () => deleteNodes(nodes.map(x => x.id)) }, multi ? 'Delete all' : 'Delete') : null),
    ...(multi && !sameType ? [h('div', { class: 'muted', style: { fontSize: '12px', flex: 'none', padding: '0 12px 8px' } }, 'Different kinds of block: only the properties they share are shown. Select blocks of one kind to change their own settings together.')] : []));
  // control pins (single block): Q-SYS lists them in Properties too
  const extra = [];
  if (!multi) {
    const pinBox = h('div', { class: 'pg-pins' });
    const pinPad = { append: (...k) => pinBox.append(...k) };
    ((pad) => {
  // control pins
  const names = controlNames(n);
  if (!names.length) pad.append(h('div', { class: 'muted' }, 'Save to Core & Run to list this block\'s controls.'));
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
    })(pinPad);
    extra.push({ title: 'Control Pins', closed: true, element: pinBox });
  }
  const info = api.drivers.find(d => d.type === n.type);
  const kind = n.type.startsWith('dsp-') ? DSP_KINDS[n.type.slice(4)] : null;
  renderProperties(pad, nodes, {
    h, design: d, drivers: api.drivers, values: api.values, coreVersion: d.version,
    markDirty: api.markDirty, pushUndo, draw: () => { clearTimeout(propsRedraw); propsRedraw = setTimeout(() => { draw(); drawFloats(); }, 60); }, rerender: () => drawProps(),
    rename: (oldId, v) => {
      v = String(v || '').trim();
      if (v === oldId) return false;
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(v)) { api.toast('Code names start with a letter and use letters, numbers, - or _.', true); drawProps(); return false; }
      if (v.toLowerCase() === 'core' || d.components.some(x => x.id === v) || d.stations.some(x => x.id === v)) { api.toast(`"${v}" is already used.`, true); drawProps(); return false; }
      if (floats.has(oldId)) { floats.set(v, floats.get(oldId)); floats.delete(oldId); }
      renameEverywhere(oldId, v); nodesById.get(oldId).obj.id = v; sel.clear(); sel.add(v); draw(); drawProps(); drawFloats();
      return true;
    },
    configDialog: (obj, label) => {
      const box = api.configEditor(obj);
      dialog(h, `${obj.id} · ${label}`, box, () => { draw(); drawProps(); drawFloats(); });
    },
    toast: api.toast,
    description: { title: multi ? `${nodes.length} ${groupLabel}${sameType ? ' blocks' : ''}` : typeLabel(n), text: kind?.description || info?.description || (n.type === 'station' ? 'A touch screen: an iPad, tablet or PC that shows one of your panels at its own URL.' : n.type === 'core' ? 'This Mac mini, the Core: it runs the design.' : '') },
    extraSections: extra,
  });
}
let propsRedraw = 0;

// ---------- floating control panels (double-click a block) ----------
function openFloat(id) {
  if (!floats.has(id)) floats.set(id, { x: 24 + floats.size * 28, y: 64 + floats.size * 28 });
  drawFloats();
}
function drawFloats() {
  if (!wrapEl) return;
  wrapEl.querySelectorAll('.cc-float').forEach(x => x.remove());
  const { h } = api;
  for (const [id, pos] of floats) {
    if (!nodesById.has(id)) { floats.delete(id); continue; }
    const n = nodesById.get(id);
    const live = liveComp(id);
    let ed = null;
    if (!pos.list) {
      try { ed = blockPanel(n, { values: api.values, send: api.send, live, controls: live ? null : controlsOf(api.design, api.live, id) }); }
      catch (e) { console.error(e); ed = null; }
    }
    const body = h('div', { class: 'cc-float-body' }, ed || (live ? api.liveControls(id) : h('div', { class: 'pad muted' }, 'This block has no controls yet. Add some in its properties, or Save to Core & Run, then open it again.')));
    const toggle = live ? h('button', { class: 'ghost small', title: 'Switch between the control panel and the full list of controls', onclick: () => { pos.list = !pos.list; drawFloats(); } }, pos.list ? 'Control panel' : 'Control list') : null;
    const head = h('div', { class: 'cc-float-head' }, h('strong', {}, id), h('span', { class: 'muted', style: { marginLeft: '6px', fontSize: '12px' } }, typeLabel(n) + (n.obj.label ? ` · ${n.obj.label}` : '')), h('span', { style: { flex: 1 } }),
      toggle, h('button', { class: 'ghost small', style: { marginLeft: '6px' }, onclick: () => { floats.delete(id); drawFloats(); } }, '✕'));
    const box = h('div', { class: `cc-float${ed || !pos.list ? ' dark' : ''}`, style: { left: pos.x + 'px', top: pos.y + 'px' } }, head, body);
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
    const recent = recentItems();
    const tree = recent.length ? [{ name: 'Recent', items: recent }, ...library()] : library();
    for (const f of tree) { const el = folder(f, f.name, 0); if (el) { libList.append(el); any = true; } }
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
    if (node && !t.closest('[data-pin]') && !t.closest('[data-addpins]')) openFloat(node.dataset.node);
    else if (!node && !t?.closest?.('[data-wire]')) quickAdd(e.clientX, e.clientY, toWorld(e));
  });
  svgEl.addEventListener('contextmenu', onContext);
  // Safari trackpad pinch
  let gz = 1;
  svgEl.addEventListener('gesturestart', e => { e.preventDefault(); gz = 1; });
  svgEl.addEventListener('gesturechange', e => { e.preventDefault(); const r = svgEl.getBoundingClientRect(); zoomAt(e.scale / gz, e.clientX - r.left, e.clientY - r.top); gz = e.scale; });
  // Dropping a library block on an audio wire puts it in the middle of that wire.
  const wireUnder = e => { const w = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-wire]')?.cc_wire; return w?.kind === 'audio' ? w : null; };
  const clearHotWire = () => vpEl.querySelectorAll('.wire.drop-hot').forEach(x => x.classList.remove('drop-hot'));
  wrapEl.addEventListener('dragover', e => {
    if (!e.dataTransfer.types.includes('application/x-cc-item')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    clearHotWire();
    const w = wireUnder(e);
    if (w) wireEls.find(x => x.w.ref === w.ref)?.vis.classList.add('drop-hot');
  });
  wrapEl.addEventListener('dragleave', clearHotWire);
  wrapEl.addEventListener('drop', e => {
    const raw = e.dataTransfer.getData('application/x-cc-item'); if (!raw) return;
    e.preventDefault(); clearHotWire();
    const it = JSON.parse(raw), p = toWorld(e), w = wireUnder(e), pins = itemPins(it);
    if (w && pins.ins.length && pins.outs.length) {
      const obj = createAt(it, p.x - W / 2, p.y - HEADER - 6 - ROW / 2);
      const d = api.design, ref = w.ref;
      d.audioWires = d.audioWires.filter(x => x !== ref);
      d.audioWires.push({ from: ref.from, fromPin: ref.fromPin, to: obj.id, toPin: 1 }, { from: obj.id, fromPin: 1, to: ref.to, toPin: ref.toPin });
      api.markDirty(); draw(); drawProps();
      api.toast(`Inserted ${obj.id} between ${ref.from} and ${ref.to}.`);
      return;
    }
    createAt(it, p.x - 20, p.y - 14);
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
