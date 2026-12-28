// Schematic editor, Q-SYS style: a component library on the left, a canvas you drag components onto
// and wire pin to pin, and a properties panel on the right. Double-click a block for its control panel.
//
// Audio pins (round) carry audio between audio blocks. Control pins (square) tie controls together:
// a wire from a control's output (right side) to another control's input (left side) is a control wire.
import { DSP_KINDS, dspPins, dspConfig } from '/shared/dsp-schema.js';
import { blockPanel, widget as controlWidget, snapReadout } from './block-panels.js';
import { Binder } from './dsp-editors.js';
import { enableDragOut, parseDrag, dragging, MIME, PICK } from './drag-out.js';
import { readoutBody } from './readouts.js';
import { styleChoices, defaultStyle, resolveStyle, minSize, placeGroup, enrolPlan, canSnapshot } from './readout-model.js';
import { renderProperties, dialog } from './properties.js';
import { CAT, LOGIC_LABELS, catOf, controlsOf, logicPins, sacnPins, prettyName, typeWord } from './catalog.js';
import { openPicker, closePicker } from './picker.js';
import { flagKey, parseFlagKey, flagReport, setFlag, sequenceNames, freeSourceName, allFlags, norm } from '/shared/flags.js';

let api = null;
const view = loadView();
let sel = new Set();          // selected node ids
let selWire = null;           // { kind: 'audio'|'ctrl', ref }
let clipboard = null;
const undo = [], redo = [];
const floats = new Map();     // open control panels: id -> {x,y}
let monLayer = null;          // HTML overlay for control readouts (monitors), transformed with the view
let selMons = new Set();      // selected readouts (monitor ids)
let activeFloat = null;       // the control panel last clicked in: { id, selectAll, clear }
let selShape = null;          // selected label-box shape id
let wrapEl = null, svgEl = null, vpEl = null, propsEl = null, libSearch = '';
let nodesById = new Map(), wireEls = [];
let everyNode = new Map();    // every block on every page (nodesById holds only the current page)
let flagRep = new Map();      // `${id}|${flagKey}` -> { flag, partners, error }
let selPins = [];             // selected pins, for naming flags: [{ id, kind, side, key }]
let selFlag = null;           // { id, fkey } of the selected flag
let traceOn = localStorage.getItem('cc-trace') === '1'; // signal tracing: highlight the selection's whole path
let traceRes = null;          // { wires: Set(ref), nodes: Set(id), pins: Set(pinId) } while tracing
let page = null;              // current schematic page id
let pagesEl = null;           // the page tab bar
let lastFlagClick = null;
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
      { name: 'Delay & utilities', items: dsp(['delay', 'meter', 'siggen', 'vad']) },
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

// ---------- schematic pages ----------
// design.schematicPages = [{ id, name }]; each block's ui.page says which page it is on (the first
// page when unset). Blocks on different pages connect with flags, never wires, as in Q-SYS.
function pages() {
  const d = api.design;
  if (!Array.isArray(d.schematicPages) || !d.schematicPages.length) d.schematicPages = [{ id: 'p1', name: 'Page 1' }];
  return d.schematicPages;
}
function pageOf(obj) { const ps = pages(), id = obj?.ui?.page; return ps.some(p => p.id === id) ? id : ps[0].id; }
function curPage() {
  const ps = pages();
  if (!ps.some(p => p.id === page)) { const saved = localStorage.getItem(`cc-schematic-page:${location.host}`); page = ps.some(p => p.id === saved) ? saved : ps[0].id; }
  return page;
}
function pageName(id) { return pages().find(p => p.id === id)?.name || 'Page'; }
const PAGE_VIEWS = 'cc-schematic-views';
function pageViews() { try { return JSON.parse(localStorage.getItem(PAGE_VIEWS)) || {}; } catch { return {}; } }
function showPage(id, { focus } = {}) {
  if (id === curPage() && !focus) return;
  const views = pageViews(); views[curPage()] = { x: view.x, y: view.y, z: view.z };
  page = id; localStorage.setItem(`cc-schematic-page:${location.host}`, id);
  sel.clear(); selWire = null; selPins = []; selFlag = null;
  const v = views[id];
  if (v) Object.assign(view, v);
  try { localStorage.setItem(PAGE_VIEWS, JSON.stringify(views)); } catch {}
  draw(); drawProps(); paintPages();
  if (focus) { sel = new Set([focus]); centerOn(focus); draw(); drawProps(); }
  else if (!v) requestAnimationFrame(fit);
}
function centerOn(id) {
  const n = nodesById.get(id); if (!n || !svgEl) return;
  const r = svgEl.getBoundingClientRect();
  view.z = Math.max(view.z, 0.9); // close enough to read the pins and flags
  view.x = r.width / 2 - (n.obj.ui.x + W / 2) * view.z; view.y = r.height / 2 - (n.obj.ui.y + n.h / 2) * view.z;
  applyView();
}
function addPage() {
  pushUndo();
  const ps = pages();
  let i = ps.length + 1; while (ps.some(p => p.name === `Page ${i}`)) i++;
  let id = 1; while (ps.some(p => p.id === `p${id}`)) id++;
  ps.push({ id: `p${id}`, name: `Page ${i}` });
  api.markDirty(); showPage(`p${id}`);
  setTimeout(() => renamePage(`p${id}`), 0);
}
function renamePage(id) {
  const tab = pagesEl?.querySelector(`[data-page-tab="${CSS.escape(id)}"]`);
  const pg = pages().find(p => p.id === id); if (!tab || !pg) return;
  const inp = api.h('input', { class: 'page-tab-edit', value: pg.name });
  const label = tab.querySelector('.page-tab-name'); label.replaceWith(inp);
  inp.focus(); inp.select();
  let done = false;
  const finish = ok => {
    if (done) return; done = true;
    const v = inp.value.trim();
    if (ok && v && v !== pg.name) { pushUndo(); pg.name = v; api.markDirty(); }
    paintPages();
  };
  inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
}
function deletePage(id) {
  const ps = pages();
  if (ps.length < 2) { api.toast('A design needs at least one page.', true); return; }
  const blocks = [...everyNode.values()].filter(n => pageOf(n.obj) === id && n.type !== 'core');
  const rest = ps.filter(p => p.id !== id);
  const to = rest[Math.max(0, ps.findIndex(p => p.id === id) - 1)] || rest[0];
  if (blocks.length && !confirm(`Delete page "${pageName(id)}"? Its ${blocks.length} block${blocks.length === 1 ? '' : 's'} move to "${to.name}" (nothing is deleted).`)) return;
  pushUndo();
  for (const n of everyNode.values()) if (pageOf(n.obj) === id) (n.obj.ui ||= {}).page = to.id;
  api.design.schematicPages = rest;
  api.markDirty();
  page = null; showPage(to.id, { focus: undefined }); draw(); paintPages();
}
function movePageTab(id, dir) {
  const ps = pages(), i = ps.findIndex(p => p.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= ps.length) return;
  pushUndo(); [ps[i], ps[j]] = [ps[j], ps[i]]; api.markDirty(); paintPages();
}
// The tab bar along the top of the canvas: click a tab to show the page, double-click to rename,
// drag to reorder, right-click for more. Drag blocks onto a tab to move them to that page.
function paintPages() {
  if (!pagesEl) return;
  const { h } = api;
  const cur = curPage(), counts = new Map();
  for (const n of everyNode.values()) if (n.type !== 'core') counts.set(pageOf(n.obj), (counts.get(pageOf(n.obj)) || 0) + 1);
  const flagsTo = new Map(); // flags on this page that go to other pages, per page
  for (const r of flagRep.values()) {
    const fn = everyNode.get(r.flag.id); if (!fn || pageOf(fn.obj) !== cur) continue;
    for (const f of r.partners) { const pn = everyNode.get(f.id); const pg = pn && pageOf(pn.obj); if (pg && pg !== cur) flagsTo.set(pg, (flagsTo.get(pg) || 0) + 1); }
  }
  pagesEl.innerHTML = '';
  pages().forEach(pg => {
    const tab = h('div', { class: `page-tab${pg.id === cur ? ' active' : ''}`, draggable: true, 'data-page-tab': pg.id,
      title: `${pg.name}: ${counts.get(pg.id) || 0} blocks${flagsTo.get(pg.id) ? ` · ${flagsTo.get(pg.id)} flag link${flagsTo.get(pg.id) === 1 ? '' : 's'} from this page` : ''}\nDouble-click to rename · drag to reorder · right-click for more · drop blocks here to move them`,
      onclick: () => showPage(pg.id), ondblclick: () => renamePage(pg.id),
      oncontextmenu: e => { e.preventDefault(); openPicker({ x: e.clientX, y: e.clientY, title: pg.name, search: false, onPick: it => it.value(), items: [
        { label: 'Rename', key: 'dbl-click', value: () => setTimeout(() => renamePage(pg.id), 0) },
        { label: 'Move left', value: () => movePageTab(pg.id, -1) }, { label: 'Move right', value: () => movePageTab(pg.id, 1) },
        { label: 'New page', value: addPage },
        { label: 'Delete page', sub: 'its blocks move to another page', value: () => deletePage(pg.id) },
      ] }); },
      ondragstart: e => { e.dataTransfer.setData('application/x-cc-page', pg.id); e.dataTransfer.effectAllowed = 'move'; },
      ondragover: e => { if (e.dataTransfer.types.includes('application/x-cc-page')) { e.preventDefault(); tab.classList.add('drop-hot'); } },
      ondragleave: () => tab.classList.remove('drop-hot'),
      ondrop: e => {
        const from = e.dataTransfer.getData('application/x-cc-page'); tab.classList.remove('drop-hot');
        if (!from || from === pg.id) return;
        e.preventDefault(); pushUndo();
        const ps = pages(), a = ps.findIndex(p => p.id === from), item = ps.splice(a, 1)[0];
        ps.splice(ps.findIndex(p => p.id === pg.id) + (a <= ps.findIndex(p => p.id === pg.id) ? 1 : 0), 0, item);
        api.markDirty(); paintPages();
      } },
      h('span', { class: 'page-tab-name' }, pg.name),
      h('span', { class: 'page-tab-count' }, String(counts.get(pg.id) || 0)),
      flagsTo.get(pg.id) ? h('span', { class: 'page-tab-flag', title: 'Flags on this page connect to that page' }, '⚑') : null,
      traceRes && pg.id !== cur && [...traceRes.nodes].some(id => { const n = everyNode.get(id); return n && pageOf(n.obj) === pg.id; }) ? h('span', { class: 'page-tab-trace', title: 'The traced signal continues on this page' }) : null);
    pagesEl.append(tab);
  });
  pagesEl.append(h('button', { class: 'page-add', title: 'New schematic page', onclick: addPage }, '+'));
}

// Move blocks to another page. Wires between them and blocks left behind become flags.
function moveToPage(ids, to, { noUndo, mons = [] } = {}) {
  ids = ids.filter(id => everyNode.has(id));
  if (!ids.length || to === curPage()) return;
  if (!noUndo) pushUndo();
  const moving = new Set(ids), d = api.design;
  for (const id of ids) { const n = everyNode.get(id); (n.obj.ui ||= {}).page = to; }
  for (const m of mons) m.ui.page = to;
  const crosses = (a, b) => moving.has(a) !== moving.has(b) && everyNode.has(a) && everyNode.has(b) && pageOf(everyNode.get(a).obj) !== pageOf(everyNode.get(b).obj);
  let made = 0;
  for (const w of [...d.audioWires]) if (!w.flag && crosses(w.from, w.to)) { wireToFlags({ kind: 'audio', ref: w }, { quiet: true }); made++; }
  for (const w of [...d.wires]) if (!w.flag && crosses(String(w.from).split('.')[0], String(w.to).split('.')[0])) { wireToFlags({ kind: 'ctrl', ref: w }, { quiet: true }); made++; }
  sel.clear();
  api.markDirty(); draw(); drawProps(); paintPages();
  api.toast(`Moved ${ids.length} block${ids.length === 1 ? '' : 's'} to "${pageName(to)}".${made ? ` ${made} wire${made === 1 ? '' : 's'} to blocks left here became flags.` : ''}`);
}

// ---------- flags ----------
const pinFlag = (n, kind, side, key) => n?.obj.ui?.flags?.[flagKey(kind, side, key)];
const pinLabelOf = (n, kind, side, key) => (kind === 'audio' ? (side === 'out' ? n.outs : n.ins)[Number(key)] || `${side === 'out' ? 'Out' : 'In'} ${Number(key) + 1}` : key);
// Turn a wire into a pair of flags (named after the source pin unless it already has one).
function wireToFlags(w, { quiet } = {}) {
  const d = api.design;
  let src, dst;
  if (w.kind === 'audio') { src = { id: w.ref.from, kind: 'audio', side: 'out', key: String(w.ref.fromPin - 1) }; dst = { id: w.ref.to, kind: 'audio', side: 'in', key: String(w.ref.toPin - 1) }; }
  else {
    const [fa, ...fr] = String(w.ref.from).split('.'), [ta, ...tr] = String(w.ref.to).split('.');
    src = { id: fa, kind: 'ctrl', side: 'out', key: fr.join('.') }; dst = { id: ta, kind: 'ctrl', side: 'in', key: tr.join('.') };
  }
  const sn = everyNode.get(src.id), dn = everyNode.get(dst.id);
  if (!sn || !dn) return;
  if (!quiet) pushUndo();
  let name = pinFlag(sn, src.kind, 'out', src.key);
  if (!name) { name = freeSourceName(d, src.kind, `${src.id} ${pinLabelOf(sn, src.kind, 'out', src.key)}`); setFlag(sn.obj, flagKey(src.kind, 'out', src.key), name); }
  setFlag(dn.obj, flagKey(dst.kind, 'in', dst.key), name);
  if (w.kind === 'ctrl') for (const [n, key] of [[sn, src.key], [dn, dst.key]]) { const ui = n.obj.ui; ui.pins = [...new Set([...(ui.pins ?? n.ctrl), key])]; }
  if (w.kind === 'audio') d.audioWires = d.audioWires.filter(x => x !== w.ref); else d.wires = d.wires.filter(x => x !== w.ref);
  if (!quiet) { selWire = null; api.markDirty(); draw(); drawProps(); api.toast(`The wire is now the flag "${name}".`); }
}
// The floating box where you type a flag name for the selected pins.
let flagBox = null;
function openFlagEditor(initial) {
  closeFlagEditor();
  if (!selPins.length || !svgEl) return;
  const first = selPins[0], n = nodesById.get(first.id); if (!n) return;
  const idx = first.kind === 'audio' ? Number(first.key) : n.ctrl.indexOf(first.key);
  const pos = pinPos(n, first.kind, first.side, idx);
  const r = svgEl.getBoundingClientRect(), wr = wrapEl.getBoundingClientRect();
  const sx = pos.x * view.z + view.x + (r.left - wr.left), sy = pos.y * view.z + view.y + (r.top - wr.top);
  const current = selPins.length === 1 ? pinFlag(n, first.kind, first.side, first.key) || '' : '';
  // suggestions: names on the other side that still need a partner, then the rest
  const other = allFlags(api.design).filter(f => f.kind === first.kind && f.side !== first.side);
  const names = [...new Set(other.map(f => f.name))].sort((a, b) => a.localeCompare(b));
  const listId = 'cc-flag-names';
  const inp = api.h('input', { class: 'flag-edit-in', value: initial ?? current, placeholder: first.side === 'out' ? 'Name this output…' : 'Name to connect to…', list: listId, spellcheck: false });
  const dl = api.h('datalist', { id: listId }, names.map(x => api.h('option', { value: x })));
  const help = api.h('div', { class: 'flag-edit-help' }, selPins.length > 1 ? `${selPins.length} pins: "Mix" names them Mix 1, Mix 2… · Enter to set · Esc to cancel` : `Enter to set${current ? ' · empty removes the flag' : ''} · Esc to cancel`);
  flagBox = api.h('div', { class: 'flag-edit', style: { left: `${first.side === 'out' ? sx + 12 : sx - 232}px`, top: `${sy - 16}px` } }, inp, dl, help);
  wrapEl.append(flagBox);
  inp.focus(); const L = inp.value.length; inp.setSelectionRange(L, L);
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') { const v = inp.value; closeFlagEditor(); applyFlagNames(v); }
    else if (e.key === 'Escape') closeFlagEditor();
  });
  inp.addEventListener('blur', () => setTimeout(() => { if (flagBox && !flagBox.contains(document.activeElement)) closeFlagEditor(); }, 120));
}
function closeFlagEditor() { flagBox?.remove(); flagBox = null; }
function applyFlagNames(typed) {
  const pins = sortPins(selPins);
  if (!pins.length) return;
  const { kind, side } = pins[0];
  const names = sequenceNames(typed, pins.length, { side, design: api.design, kind });
  if (side === 'out') {
    const mine = new Set(pins.map(p => `${p.id}|${flagKey(p.kind, p.side, p.key)}`));
    const taken = new Set(allFlags(api.design).filter(f => f.side === 'out' && f.kind === kind && !mine.has(`${f.id}|${f.fkey}`)).map(f => norm(f.name)));
    const clash = names.find(x => x && taken.has(norm(x)));
    if (clash) { api.toast(`Another output is already named "${clash}". An output's flag name must be unique; inputs can share it.`, true); return; }
  }
  pushUndo();
  pins.forEach((p, i) => {
    const n = everyNode.get(p.id); if (!n) return;
    setFlag(n.obj, flagKey(p.kind, p.side, p.key), names[i]);
    if (p.kind === 'ctrl' && names[i]) { const ui = n.obj.ui; ui.pins = [...new Set([...(ui.pins ?? n.ctrl), p.key])]; }
  });
  api.markDirty(); draw(); drawProps();
}
function sortPins(list) {
  const order = p => { const n = everyNode.get(p.id); const i = p.kind === 'audio' ? Number(p.key) : n ? n.ctrl.indexOf(p.key) : 0; return [n?.obj.ui.y ?? 0, n?.obj.ui.x ?? 0, i]; };
  return [...list].sort((a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
}
function removeFlags(pins) {
  const withFlag = pins.filter(p => pinFlag(everyNode.get(p.id), p.kind, p.side, p.key));
  if (!withFlag.length) return false;
  pushUndo();
  for (const p of withFlag) setFlag(everyNode.get(p.id).obj, flagKey(p.kind, p.side, p.key), '');
  api.markDirty(); draw(); drawProps();
  return true;
}
// Go to the block a flag connects to (switching page if needed).
function goToFlag(f) {
  const n = everyNode.get(f.id); if (!n) return;
  const pg = pageOf(n.obj);
  if (pg !== curPage()) showPage(pg, { focus: f.id });
  else { sel = new Set([f.id]); centerOn(f.id); }
  selFlag = { id: f.id, fkey: f.fkey }; selPins = [];
  draw(); drawProps();
}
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
  d.globalUi ||= {};
  d.globalSnapshots ||= { count: 8 };
  out.push({ id: 'Global', type: 'snapshot-bank', obj: { id: 'Global', label: 'Global snapshots', config: { global: true, count: d.globalSnapshots.count || 8 }, ui: d.globalUi } });
  for (const n of out) {
    n.cat = catOf(n.type);
    const pins = n.type.startsWith('dsp-') ? dspPins(n.type.slice(4), n.obj.config) : { ins: [], outs: [] };
    n.ins = pins.ins; n.outs = pins.outs;
    // control pins: chosen ones + any used by a control wire (+ defaults for logic)
    const ui = n.obj.ui ||= {};
    let chosen = ui.pins;
    if (!chosen && n.type === 'logic') chosen = logicPins(n.obj.config?.kind || 'flipflop', n.obj.config);
    if (!chosen && n.type === 'sacn') chosen = sacnPins(n.obj.config);
    const used = new Set(chosen || []);
    for (const w of d.wires) {
      if (w.from?.startsWith(n.id + '.')) used.add(w.from.slice(n.id.length + 1));
      if (w.to?.startsWith(n.id + '.')) used.add(w.to.slice(n.id.length + 1));
    }
    for (const fk of Object.keys(ui.flags || {})) { const f = parseFlagKey(fk); if (f.kind === 'ctrl') used.add(f.key); }
    n.ctrl = [...used];
    n.audioRows = Math.max(n.ins.length, n.outs.length);
    n.h = Math.max(56, HEADER + 6 + n.audioRows * ROW + (n.audioRows && n.ctrl.length ? 8 : 0) + n.ctrl.length * ROW + 8 + FOOT);
  }
  const pg = curPage();
  autoPlace(out.filter(n => pageOf(n.obj) === pg));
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
  return JSON.stringify({ components: d.components, stations: d.stations, audioWires: d.audioWires, wires: d.wires, coreUi: d.coreUi, globalUi: d.globalUi, globalSnapshots: d.globalSnapshots, monitors: d.monitors, shapes: d.shapes, panels: d.panels, schematicPages: d.schematicPages });
}
function pushUndo() { undo.push(snapshotState()); if (undo.length > 80) undo.shift(); redo.length = 0; }
function restore(json) {
  const s = JSON.parse(json), d = api.design;
  Object.assign(d, s);
  sel = new Set([...sel].filter(id => id === 'Core' || id === 'Global' || d.components.some(c => c.id === id) || d.stations.some(x => x.id === id)));
  selMons = new Set([...selMons].filter(id => (d.monitors || []).some(m => m.id === id)));
  selWire = null; api.markDirty(); draw(); drawProps();
}

function uniqueId(base) {
  base = String(base).replace(/\d+$/, '') || 'Item';
  const taken = id => id === 'Core' || id === 'Global' || api.design.components.some(c => c.id === id) || api.design.stations.some(s => s.id === id);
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
  obj.ui = { x: snap(x), y: snap(y), page: curPage() };
  sel = new Set([obj.id]); selWire = null; selPins = []; selFlag = null;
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
  if (Array.isArray(d.monitors)) for (const m of d.monitors) m.bind = re(m.bind);
  if (sel.has(oldId)) { sel.delete(oldId); sel.add(newId); }
  if (floats.has(oldId)) { floats.set(newId, floats.get(oldId)); floats.delete(oldId); }
}

function deleteNodes(ids, { noUndo } = {}) {
  const d = api.design;
  ids = ids.filter(id => id !== 'Core' && id !== 'Global');
  if (!ids.length) return;
  if (!noUndo) pushUndo();
  const gone = id => ids.includes(id);
  d.components = d.components.filter(c => !gone(c.id));
  d.stations = d.stations.filter(s => !gone(s.id));
  d.audioWires = d.audioWires.filter(w => !gone(w.from) && !gone(w.to));
  d.wires = d.wires.filter(w => !gone(String(w.from).split('.')[0]) && !gone(String(w.to).split('.')[0]));
  if (Array.isArray(d.monitors)) d.monitors = d.monitors.filter(m => !gone(String(m.bind).split('.')[0]));
  for (const id of ids) { sel.delete(id); floats.delete(id); }
  api.markDirty(); draw(); drawProps(); drawFloats();
}

function copySel() {
  const ids = [...sel].filter(id => id !== 'Core' && id !== 'Global');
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
  // Pasted blocks land on this page. Their input flags stay (they receive the same signals); output
  // flags are dropped, since an output's name must be unique.
  let dropped = 0;
  for (const x of [...c.components, ...c.stations]) {
    const nid = uniqueId(x.id); map.set(x.id, nid); x.id = nid;
    x.ui = { ...(x.ui || {}), x: (x.ui?.x || 0) + 48, y: (x.ui?.y || 0) + 48, page: curPage() };
    if (x.ui.flags) { for (const k of Object.keys(x.ui.flags)) if (parseFlagKey(k).side === 'out') { delete x.ui.flags[k]; dropped++; } if (!Object.keys(x.ui.flags).length) delete x.ui.flags; }
    fresh.push(nid);
  }
  if (dropped) setTimeout(() => api.toast(`Pasted. ${dropped} output flag${dropped === 1 ? ' was' : 's were'} left off: output names must be unique.`), 0);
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
function saveView() {
  try {
    localStorage.setItem('cc-schematic-view', JSON.stringify(view));
    if (api?.design && page) { const v = pageViews(); v[page] = { x: view.x, y: view.y, z: view.z }; localStorage.setItem(PAGE_VIEWS, JSON.stringify(v)); }
  } catch {}
}
function applyView() {
  if (vpEl) vpEl.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.z})`);
  if (monLayer) monLayer.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
  if (zoomLabel) zoomLabel.textContent = `${Math.round(view.z * 100)}%`;
  saveView();
}
const snap = v => Math.round(v / SNAP) * SNAP;
function toWorld(e) { const r = svgEl.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.z, y: (e.clientY - r.top - view.y) / view.z }; }
function fit() {
  const nodes = [...nodesById.values()];
  if (!nodes.length || !svgEl) return;
  const r = svgEl.getBoundingClientRect();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) { x0 = Math.min(x0, n.obj.ui.x); y0 = Math.min(y0, n.obj.ui.y); x1 = Math.max(x1, n.obj.ui.x + W); y1 = Math.max(y1, n.obj.ui.y + n.h); }
  for (const m of monsHere()) { const c = monCard(m.id); if (!c) continue; x0 = Math.min(x0, m.ui.x); y0 = Math.min(y0, m.ui.y); x1 = Math.max(x1, m.ui.x + c.offsetWidth); y1 = Math.max(y1, m.ui.y + c.offsetHeight); }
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
    g.append(el('circle', { cx: 0, cy: y, r: 5, class: `pin audio${pinSelected(n.id, 'audio', 'in', String(i)) ? ' pin-sel' : ''}`, 'data-pin': `${n.id}|audio|in|${i}` }));
    flagTag(g, n, 'audio', 'in', String(i), y);
  });
  n.outs.forEach((name, i) => {
    const y = HEADER + 6 + i * ROW + ROW / 2;
    g.append(el('text', { x: W - 10, y: y + 3.5, class: 'sn-pin-label', 'text-anchor': 'end' }, n.ins.length ? fitText(name, 13) : fitText(name, 26), el('title', {}, name)));
    g.append(el('circle', { cx: W, cy: y, r: 5, class: `pin audio${pinSelected(n.id, 'audio', 'out', String(i)) ? ' pin-sel' : ''}`, 'data-pin': `${n.id}|audio|out|${i}` }));
    flagTag(g, n, 'audio', 'out', String(i), y);
  });
  if (n.audioRows && n.ctrl.length) g.append(el('line', { x1: 8, x2: W - 8, y1: HEADER + 6 + n.audioRows * ROW + 4, y2: HEADER + 6 + n.audioRows * ROW + 4, class: 'sn-sep' }));
  n.ctrl.forEach((name, i) => {
    const y = HEADER + 6 + n.audioRows * ROW + (n.audioRows ? 8 : 0) + i * ROW + ROW / 2;
    const meta = controlMeta(n.id, name);
    g.append(el('text', { x: W / 2, y: y + 3.5, class: 'sn-pin-label ctrl', 'text-anchor': 'middle' }, name));
    if (!meta || meta.mode !== 'r') { g.append(el('rect', { x: -5, y: y - 5, width: 10, height: 10, rx: 2, class: `pin ctrl${pinSelected(n.id, 'ctrl', 'in', name) ? ' pin-sel' : ''}`, 'data-pin': `${n.id}|ctrl|in|${name}` })); flagTag(g, n, 'ctrl', 'in', name, y); }
    g.append(el('rect', { x: W - 5, y: y - 5, width: 10, height: 10, rx: 2, class: `pin ctrl${pinSelected(n.id, 'ctrl', 'out', name) ? ' pin-sel' : ''}`, 'data-pin': `${n.id}|ctrl|out|${name}` }));
    flagTag(g, n, 'ctrl', 'out', name, y);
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

const pinSelected = (id, kind, side, key) => selPins.some(p => p.id === id && p.kind === kind && p.side === side && p.key === key);
// A flag: a tag beside the pin with its name, pointing away from the block. Dashed red when it
// connects to nothing (or has a problem); hover for where it goes.
function flagTag(g, n, kind, side, key, y) {
  const fkey = flagKey(kind, side, key), name = n.obj.ui?.flags?.[fkey];
  if (!name) return;
  const r = flagRep.get(`${n.id}|${fkey}`);
  const shown = name.length > 22 ? name.slice(0, 21) + '…' : name;
  const tw = Math.max(28, shown.length * 6.1 + 16), stub = 12, hh = 15;
  const isSel = selFlag && selFlag.id === n.id && selFlag.fkey === fkey;
  const where = (r?.partners || []).map(f => { const pn = everyNode.get(f.id); return `${f.id} · ${pn ? pinLabelOf(pn, f.kind, f.side, f.key) : f.key}${pn && pageOf(pn.obj) !== curPage() ? ` (page ${pageName(pageOf(pn.obj))})` : ''}`; });
  const tip = `${side === 'out' ? 'Output' : 'Input'} flag "${name}"\n${r?.error ? '⚠ ' + r.error : (side === 'out' ? '→ ' : '← ') + where.join('\n   ')}\nDouble-click to go there.`;
  const x0 = side === 'out' ? W + stub : -stub - tw;
  const pts = side === 'out'
    ? `${x0},${y - hh / 2} ${x0 + tw - 7},${y - hh / 2} ${x0 + tw},${y} ${x0 + tw - 7},${y + hh / 2} ${x0},${y + hh / 2}`
    : `${x0 + tw},${y - hh / 2} ${x0 + 7},${y - hh / 2} ${x0},${y} ${x0 + 7},${y + hh / 2} ${x0 + tw},${y + hh / 2}`;
  const tag = el('g', { class: `flag ${kind}${r?.error ? ' bad' : ''}${isSel ? ' sel' : ''}`, 'data-flag': `${n.id}|${fkey}` },
    el('line', { x1: side === 'out' ? W + 5 : -5, y1: y, x2: side === 'out' ? x0 : x0 + tw, y2: y, class: 'flag-stub' }),
    el('polygon', { points: pts, class: 'flag-body' }),
    el('text', { x: side === 'out' ? x0 + 6 : x0 + tw - 6, y: y + 3.5, 'text-anchor': side === 'out' ? 'start' : 'end', class: 'flag-text' }, shown),
    el('title', {}, tip));
  g.append(tag);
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

// ---------- signal tracing (like Q-SYS's): follow the selection upstream and downstream ----------
// Through a block, audio goes from input i to output i on per-channel blocks (gain, EQ, delay …), and
// from every input to every output on mixing blocks. Control goes through logic blocks, from their
// inputs to their outputs. Flags are wires too (synced), so the trace crosses pages.
const MIXING = /^dsp-(mixer|router|automix|output)$|^dsp-comp$/;
const pinId = (id, kind, side, key) => `${id}|${kind}|${side}|${key}`;
function traceFrom(starts) {
  const d = api.design;
  const aw = d.audioWires.map(ref => ({ kind: 'audio', ref, a: pinId(ref.from, 'audio', 'out', String(ref.fromPin - 1)), b: pinId(ref.to, 'audio', 'in', String(ref.toPin - 1)) }));
  const cw = d.wires.map(ref => { const [fa, ...fr] = String(ref.from).split('.'), [ta, ...tr] = String(ref.to).split('.'); return { kind: 'ctrl', ref, a: pinId(fa, 'ctrl', 'out', fr.join('.')), b: pinId(ta, 'ctrl', 'in', tr.join('.')) }; });
  const all = [...aw, ...cw], byA = new Map(), byB = new Map();
  for (const w of all) { (byA.get(w.a) || byA.set(w.a, []).get(w.a)).push(w); (byB.get(w.b) || byB.set(w.b, []).get(w.b)).push(w); }
  // pins on the other side of a block
  const across = (pid) => {
    const [id, kind, side, key] = pid.split('|'), n = everyNode.get(id); if (!n) return [];
    const other = side === 'in' ? 'out' : 'in';
    if (kind === 'audio') {
      const mine = side === 'in' ? n.ins : n.outs, theirs = side === 'in' ? n.outs : n.ins;
      if (!theirs.length) return [];
      const perChannel = mine.length === theirs.length && !MIXING.test(n.type);
      const ks = perChannel ? [key] : theirs.map((_, i) => String(i));
      return ks.map(k => pinId(id, 'audio', other, k));
    }
    if (n.type !== 'logic') return [];
    const list = controlList(id);
    return list.filter(k => (other === 'out' ? k.mode === 'r' : k.mode !== 'r') && k.name !== key).map(k => pinId(id, 'ctrl', other, k.name));
  };
  const wires = new Set(), nodes = new Set(), pins = new Set();
  // downstream from output pins, upstream from input pins
  const walk = (pid, dir) => {
    const seen = new Set(), stack = [pid];
    while (stack.length) {
      const p = stack.pop(); if (seen.has(p)) continue; seen.add(p); pins.add(p); nodes.add(p.split('|')[0]);
      const side = p.split('|')[2];
      if (dir === 'down') { if (side === 'out') for (const w of byA.get(p) || []) { wires.add(w.ref); stack.push(w.b); } else stack.push(...across(p)); }
      else { if (side === 'in') for (const w of byB.get(p) || []) { wires.add(w.ref); stack.push(w.a); } else stack.push(...across(p)); }
    }
  };
  for (const st of starts) {
    if (st.wire) { const w = all.find(x => x.ref === st.wire); if (!w) continue; wires.add(w.ref); walk(w.b, 'down'); walk(w.a, 'up'); continue; }
    if (st.pin) { const [, , side] = st.pin.split('|'); walk(st.pin, side === 'out' ? 'down' : 'up'); if (side === 'in') for (const o of across(st.pin)) walk(o, 'down'); else for (const i of across(st.pin)) walk(i, 'up'); continue; }
    if (st.node) { const n = everyNode.get(st.node); if (!n) continue; nodes.add(n.id); n.ins.forEach((_, i) => walk(pinId(n.id, 'audio', 'in', String(i)), 'up')); n.outs.forEach((_, i) => walk(pinId(n.id, 'audio', 'out', String(i)), 'down')); for (const k of n.ctrl) { walk(pinId(n.id, 'ctrl', 'in', k), 'up'); walk(pinId(n.id, 'ctrl', 'out', k), 'down'); } }
  }
  return { wires, nodes, pins };
}
let traceLock = null;          // starts kept while "Lock trace" is on
function traceStarts() {
  if (traceLock) return traceLock;
  if (selWire) return [{ wire: selWire.ref }];
  if (selPins.length) return selPins.map(p => ({ pin: pinId(p.id, p.kind, p.side, p.key) }));
  if (selFlag) { const f = parseFlagKey(selFlag.fkey); return [{ pin: pinId(selFlag.id, f.kind, f.side, f.key) }]; }
  if (sel.size === 1) return [{ node: [...sel][0] }];
  return [];
}
function setTrace(on) {
  traceOn = on; localStorage.setItem('cc-trace', on ? '1' : '0');
  if (!on) traceLock = null;
  traceBtn?.classList.toggle('on', on);
  paintLockBtn();
  draw();
  if (on && !traceStarts().length) api.toast('Signal tracing is on: select a wire, pin, flag or block to see its whole path. T turns it off.');
}
let traceBtn = null, lockBtn = null;
function paintLockBtn() {
  if (!lockBtn) return;
  lockBtn.style.display = traceOn ? '' : 'none';
  lockBtn.classList.toggle('on', !!traceLock);
  lockBtn.textContent = traceLock ? '🔒 Locked' : '🔓 Lock';
}
function toggleTraceLock() {
  if (traceLock) traceLock = null;
  else { const st = traceStarts(); if (!st.length) { api.toast('Select a wire, pin, flag or block to trace first.'); return; } traceLock = st; }
  paintLockBtn(); paintTrace();
}
// Mark the traced wires, blocks, pins and flags (and the page tabs the path reaches).
function paintTrace({ tabs = true } = {}) {
  if (!vpEl) return;
  const had = !!traceRes;
  traceRes = traceOn ? traceFrom(traceStarts()) : null;
  if (traceRes && !traceRes.wires.size && traceRes.nodes.size < 2) traceRes = null;
  vpEl.classList.toggle('tracing', !!traceRes);
  vpEl.querySelectorAll('.traced').forEach(x => x.classList.remove('traced'));
  if (traceRes) {
    for (const { w, vis } of wireEls) if (traceRes.wires.has(w.ref)) vis.classList.add('traced');
    vpEl.querySelectorAll('[data-node]').forEach(g => { if (traceRes.nodes.has(g.dataset.node)) g.classList.add('traced'); });
    vpEl.querySelectorAll('[data-flag]').forEach(f => { const [id, fk] = f.dataset.flag.split('|'); const k = parseFlagKey(fk); if (traceRes.pins.has(pinId(id, k.kind, k.side, k.key))) f.classList.add('traced'); });
    vpEl.querySelectorAll('[data-pin]').forEach(p => { if (traceRes.pins.has(p.dataset.pin)) p.classList.add('traced'); });
  }
  if (tabs && (had || traceRes)) paintPages();
}

let zoomLabel = null;
function draw() {
  if (!vpEl) return;
  ctrlCache = new Map();
  const every = allNodes(), pg = curPage();
  everyNode = new Map(every.map(n => [n.id, n]));
  const nodes = every.filter(n => pageOf(n.obj) === pg);
  nodesById = new Map(nodes.map(n => [n.id, n]));
  flagRep = flagReport(api.design);
  selPins = selPins.filter(p => nodesById.has(p.id));
  if (selFlag && !flagRep.has(`${selFlag.id}|${selFlag.fkey}`)) selFlag = null;
  vpEl.innerHTML = '';
  vpEl.append(el('rect', { x: -50000, y: -50000, width: 100000, height: 100000, fill: 'url(#cc-grid)', 'data-bg': '1' }));
  const shapesG = el('g', { class: 'shapes-layer' });
  drawShapes(shapesG);
  vpEl.append(shapesG);
  const wiresG = el('g', { class: 'wires' });
  wireEls = [];
  const all = [...api.design.audioWires.map(ref => ({ kind: 'audio', ref })), ...api.design.wires.map(ref => ({ kind: 'ctrl', ref }))];
  for (const w of all) {
    if (w.ref.flag) continue; // made by flags: drawn as flags, not wires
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
  paintTrace({ tabs: false });
  vpEl.append(el('path', { class: 'wire temp', id: 'cc-temp-wire', d: '' }));
  vpEl.append(el('rect', { class: 'marquee', id: 'cc-marquee', x: 0, y: 0, width: 0, height: 0, visibility: 'hidden' }));
  vpEl.append(el('text', { class: 'wire-hint', id: 'cc-wire-hint', visibility: 'hidden' }));
  applyView();
  paintPages();
  drawMonitors();
}

function refreshWires(ids) {
  for (const { w, vis, hit } of wireEls) {
    if (w.ref.flag) continue;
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
  const pin = e.target.closest('[data-pin]'), wire = e.target.closest('[data-wire]'), node = e.target.closest('[data-node]'), addPins = e.target.closest('[data-addpins]'), flag = e.target.closest('[data-flag]');
  const p = toWorld(e);
  closeFlagEditor();
  activeFloat = null;
  // Dragging a block that's selected along with readouts moves them together.
  if (!e.shiftKey && !e.metaKey && !(node && !pin && !addPins && !flag && sel.has(node.dataset.node))) clearMonSel();
  clearShapeSel();
  if (flag) {
    const [id, ...fk] = flag.dataset.flag.split('|'), fkey = fk.join('|');
    // second click on the same flag: go to the other end (the DOM isn't rebuilt between clicks,
    // so this works like a double-click)
    const now = Date.now(), again = lastFlagClick && lastFlagClick.key === flag.dataset.flag && now - lastFlagClick.t < 450;
    lastFlagClick = { key: flag.dataset.flag, t: now };
    if (again) { lastFlagClick = null; const r = flagRep.get(`${id}|${fkey}`); if (r?.partners.length) goToFlag(r.partners[0]); else api.toast(r?.error || 'This flag connects to nothing yet.', true); e.preventDefault(); return; }
    selFlag = { id, fkey }; selPins = []; sel.clear(); selWire = null;
    vpEl.querySelectorAll('.sn.sel, .flag.sel, .pin.pin-sel').forEach(x => x.classList.remove('sel', 'pin-sel'));
    flag.classList.add('sel');
    drawProps(); e.preventDefault(); return;
  }
  if (addPins) { e.preventDefault(); const id = addPins.dataset.addpins; sel = new Set([id]); selWire = null; draw(); drawProps(); pinPicker(id, e.clientX, e.clientY); return; }
  if (pin) {
    const [id, kind, side, key] = pin.dataset.pin.split('|');
    const n = nodesById.get(id);
    const idx = kind === 'audio' ? Number(key) : n.ctrl.indexOf(key);
    const from = { id, kind, side, key };
    drag = { mode: 'wire', from, start: pinPos(n, kind, side, idx), targets: wireTargets(from), hot: null, sx: e.clientX, sy: e.clientY, moved: false, shift: e.shiftKey || e.metaKey };
    svgEl.classList.add(`wiring-${kind}`, `wiring-from-${side}`);
    svgEl.setPointerCapture(e.pointerId);
    e.preventDefault(); return;
  }
  if (wire) { selWire = wire.cc_wire; sel.clear(); selPins = []; selFlag = null; draw(); drawProps(); return; }
  selFlag = null;
  if (!e.shiftKey) selPins = [];
  if (node) {
    const id = node.dataset.node;
    if (e.shiftKey || e.metaKey) { sel.has(id) ? sel.delete(id) : sel.add(id); }
    else if (!sel.has(id)) sel = new Set([id]);
    selWire = null;
    const before = snapshotState();
    drag = { mode: 'move', p0: p, before, moved: false, starts: [...sel].map(sid => { const n = nodesById.get(sid); return n && { n, x: n.obj.ui.x, y: n.obj.ui.y }; }).filter(Boolean), mons: selectedMons().map(m => ({ m, x: m.ui.x || 0, y: m.ui.y || 0 })) };
    for (const g of vpEl.querySelectorAll('.sn')) g.classList.toggle('sel', sel.has(g.dataset.node));
    drawProps();
    svgEl.setPointerCapture(e.pointerId);
    return;
  }
  // empty canvas: marquee select
  if (!e.shiftKey) { sel.clear(); selWire = null; }
  drag = { mode: 'marquee', p0: p, keep: new Set(sel), keepMons: new Set(selMons) };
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
    shiftMons(drag.mons, snap(dx), snap(dy));
    refreshWires(ids);
    // over a page tab: let go to move the blocks to that page
    const tab = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-page-tab]');
    pagesEl?.querySelectorAll('.page-tab.drop-hot').forEach(x => x.classList.remove('drop-hot'));
    drag.toPage = tab && tab.dataset.pageTab !== curPage() ? tab.dataset.pageTab : null;
    if (drag.toPage) tab.classList.add('drop-hot');
  } else if (drag.mode === 'wire') {
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return; // still a click on the pin
    drag.moved = true;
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
    selMons = new Set(drag.keepMons);
    for (const mo of monsHere()) { const c = monCard(mo.id); if (c && mo.ui.x < x + w && mo.ui.x + c.offsetWidth > x && mo.ui.y < y + hh && mo.ui.y + c.offsetHeight > y) selMons.add(mo.id); }
    paintMonSel();
    for (const g of vpEl.querySelectorAll('.sn')) g.classList.toggle('sel', sel.has(g.dataset.node));
  }
}

function onUp(e) {
  if (!drag) return;
  const d = drag; drag = null;
  svgEl.classList.remove('wiring-audio', 'wiring-ctrl', 'wiring-from-in', 'wiring-from-out');
  if (d.mode === 'move' && d.moved) {
    pagesEl?.querySelectorAll('.page-tab.drop-hot').forEach(x => x.classList.remove('drop-hot'));
    if (d.toPage) { for (const st of d.starts) { st.n.obj.ui.x = st.x; st.n.obj.ui.y = st.y; } shiftMons(d.mons, 0, 0); moveToPage(d.starts.map(st => st.n.id), d.toPage, { mons: d.mons.map(s => s.m) }); return; }
    undo.push(d.before); redo.length = 0; api.markDirty();
  }
  if (d.mode === 'marquee') { document.getElementById('cc-marquee')?.setAttribute('visibility', 'hidden'); drawProps(); }
  if (d.mode === 'wire') {
    document.getElementById('cc-temp-wire')?.setAttribute('d', '');
    setHint('');
    d.hotEl?.classList.remove('pin-hot');
    for (const g of vpEl.querySelectorAll('.sn.drop-hot')) g.classList.remove('drop-hot');
    if (e.type === 'pointercancel') return;
    if (!d.moved) { // a click on a pin: select it (Shift adds pins); then type to give it a flag
      const pinRef = d.from;
      if (d.shift && selPins.length && (selPins[0].kind !== pinRef.kind || selPins[0].side !== pinRef.side)) selPins = [];
      if (d.shift) { const i = selPins.findIndex(x => x.id === pinRef.id && x.kind === pinRef.kind && x.side === pinRef.side && x.key === pinRef.key); if (i >= 0) selPins.splice(i, 1); else selPins.push(pinRef); }
      else selPins = [pinRef];
      sel.clear(); selWire = null; selFlag = null;
      draw(); drawProps();
      return;
    }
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
  // Pins or a flag selected: start typing to name a flag (Q-SYS Signal Names); Delete removes it.
  if ((selPins.length || selFlag) && !mod && !e.altKey) {
    const flagPins = () => { if (selPins.length) return selPins; const f = parseFlagKey(selFlag.fkey); return [{ id: selFlag.id, ...f }]; };
    if (e.key.length === 1 && e.key !== ' ') { e.preventDefault(); selPins = flagPins(); openFlagEditor(e.key); return; }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); selPins = flagPins(); openFlagEditor(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); const ps = flagPins(); selFlag = null; if (!removeFlags(ps)) api.toast('Type a name to give the pin a flag.'); return; }
    if (e.key === 'Escape') { selPins = []; selFlag = null; closeFlagEditor(); draw(); drawProps(); return; }
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    if (selShape) { removeShape(selShape); return; }
    if (selMons.size) {
      pushUndo();
      const ids = [...sel];
      removeMonitors([...selMons], { noUndo: true }); deleteNodes(ids, { noUndo: true });
      return;
    }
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
  else if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    if (activeFloat && floats.has(activeFloat.id)) { activeFloat.selectAll(); return; }
    sel = new Set(nodesById.keys()); selMons = new Set(monsHere().map(m => m.id)); draw(); drawProps();
  }
  else if (e.key === 'f' || e.key === 'F') fit();
  else if (e.key === 'T' && e.shiftKey && !mod) { if (!traceOn) setTrace(true); toggleTraceLock(); }
  else if (e.key === 't' && !mod) setTrace(!traceOn);
  else if ((e.key === '/' || e.key === 'Tab') && (t === document.body || svgEl?.contains(t))) {
    e.preventDefault();
    const r = svgEl.getBoundingClientRect();
    const at = lastPointer && lastPointer.clientX >= r.left && lastPointer.clientX <= r.right && lastPointer.clientY >= r.top && lastPointer.clientY <= r.bottom ? lastPointer : { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    quickAdd(at.clientX, at.clientY, toWorld(at));
  }
  else if (e.key.startsWith('Arrow') && (sel.size || selMons.size)) {
    e.preventDefault(); pushUndo();
    const step = e.shiftKey ? SNAP * 4 : SNAP, dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    for (const id of sel) { const n = nodesById.get(id); if (n) { n.obj.ui.x += dx; n.obj.ui.y += dy; } }
    for (const m of selectedMons()) { m.ui.x = (m.ui.x || 0) + dx; m.ui.y = (m.ui.y || 0) + dy; }
    api.markDirty(); draw();
  } else if (e.key === 'Escape') { activeFloat?.clear(); sel.clear(); selWire = null; clearMonSel(); clearShapeSel(); draw(); drawProps(); }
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
  const node = e.target.closest('[data-node]'), wire = e.target.closest('[data-wire]'), pinT = e.target.closest('[data-pin]'), flagT = e.target.closest('[data-flag]');
  const run = it => it.value();
  if (pinT || flagT) {
    let ref;
    if (flagT) { const [id, ...fk] = flagT.dataset.flag.split('|'); ref = { id, ...parseFlagKey(fk.join('|')) }; }
    else { const [id, kind, side, key] = pinT.dataset.pin.split('|'); ref = { id, kind, side, key }; }
    const n = nodesById.get(ref.id), fkey = flagKey(ref.kind, ref.side, ref.key), name = pinFlag(n, ref.kind, ref.side, ref.key);
    const r = flagRep.get(`${ref.id}|${fkey}`);
    if (!selPins.some(p => p.id === ref.id && p.kind === ref.kind && p.side === ref.side && p.key === ref.key)) selPins = [ref];
    selFlag = name ? { id: ref.id, fkey } : null; sel.clear(); selWire = null; draw(); drawProps();
    const items = [
      { label: name ? 'Rename flag…' : selPins.length > 1 ? `Name ${selPins.length} flags…` : 'Add a flag…', key: 'type', sub: 'connect without a wire, on any page', value: () => setTimeout(() => openFlagEditor(), 0) },
      ...(r?.partners || []).slice(0, 8).map(f => ({ label: `Go to ${f.id} · ${pinLabelOf(everyNode.get(f.id), f.kind, f.side, f.key)}`, sub: pageOf(everyNode.get(f.id).obj) !== curPage() ? `page ${pageName(pageOf(everyNode.get(f.id).obj))}` : 'this page', value: () => goToFlag(f) })),
      name ? { label: 'Remove flag', key: '⌫', value: () => removeFlags([ref]) } : null,
    ].filter(Boolean);
    openPicker({ x: e.clientX, y: e.clientY, title: `${ref.id} · ${pinLabelOf(n, ref.kind, ref.side, ref.key)}${name ? ` · flag "${name}"` : ''}`, search: false, items, onPick: run });
    return;
  }
  if (node) {
    const id = node.dataset.node, n = nodesById.get(id);
    if (!sel.has(id)) { sel = new Set([id]); selWire = null; draw(); drawProps(); }
    const many = sel.size > 1;
    const items = many ? [
      { label: `Copy ${sel.size} blocks`, key: '⌘C', value: () => copySel() },
      { label: `Duplicate ${sel.size} blocks`, key: '⌘D', value: () => { copySel(); paste(); } },
      { label: `Move ${sel.size} blocks to page…`, value: () => setTimeout(() => pagePicker([...sel], e.clientX, e.clientY), 0) },
      { label: `Delete ${sel.size} blocks`, key: '⌫', value: () => deleteNodes([...sel]) },
    ] : [
      { label: 'Open control panel', key: 'dbl-click', value: () => openFloat(id) },
      { label: 'Control pins…', value: () => setTimeout(() => pinPicker(id, e.clientX, e.clientY), 0) },
      api.addToPanel ? { label: 'Put its controls on a panel…', value: () => setTimeout(() => panelPicker(id, e.clientX, e.clientY), 0) } : null,
      n.type !== 'core' ? { label: 'Duplicate', key: '⌘D', value: () => { copySel(); paste(); } } : null,
      { label: 'Move to page…', sub: pageName(curPage()), value: () => setTimeout(() => pagePicker([id], e.clientX, e.clientY), 0) },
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
      { label: 'Replace with flags', sub: 'a named pair instead of the wire', value: () => wireToFlags(w) },
      { label: 'Delete wire', key: '⌫', value: () => onKey({ type: 'keydown', key: 'Delete', preventDefault() {}, target: document.body }) },
    ].filter(Boolean);
    openPicker({ x: e.clientX, y: e.clientY, title: w.kind === 'audio' ? 'Audio wire' : 'Control wire', search: false, items, onPick: run });
    return;
  }
  quickAdd(e.clientX, e.clientY, toWorld(e));
}

// Pick a schematic page to move blocks to.
function pagePicker(ids, cx, cy) {
  const items = pages().filter(p => p.id !== curPage()).map(p => ({ label: p.name, sub: `${[...everyNode.values()].filter(n => pageOf(n.obj) === p.id).length} blocks`, value: p.id }));
  items.push({ label: '+ New page', value: null });
  openPicker({ x: cx, y: cy, title: `Move ${ids.length === 1 ? ids[0] : `${ids.length} blocks`} to page`, items, search: items.length > 8,
    onPick: it => {
      if (it.value) return moveToPage(ids, it.value);
      pushUndo();
      const ps = pages(); let i = ps.length + 1; while (ps.some(p => p.name === `Page ${i}`)) i++;
      let k = 1; while (ps.some(p => p.id === `p${k}`)) k++;
      ps.push({ id: `p${k}`, name: `Page ${i}` });
      moveToPage(ids, `p${k}`, { noUndo: true });
    } });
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
  paintTrace();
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
  if (selShape) { drawShapeProps(pad); return; }
  if (selFlag || selPins.length) { drawFlagProps(pad); return; }
  if (!sel.size && selectedMons().length) { drawMonProps(pad); return; }
  if (!sel.size) {
    pad.append(h('h2', {}, 'Schematic'),
      h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Add blocks from the library, or double-click the canvas (or press /) and type what you want. Drag from a pin to wire it. Save to Core & Run runs the design on this Mac mini.'),
      h('table', { class: 't' }, [
        ['Add a block', 'double-click the canvas, / or Tab, then type'], ['Add a block already wired', 'drag a wire out of a pin, let go on empty space'],
        ['Wire', 'drag pin → pin (it snaps to the nearest pin)'], ['Wire to the next free input', 'drop the wire anywhere on a block'], ['Wire every channel', 'hold Shift as you let go'],
        ['Insert into a wire', 'drop a library block on an audio wire'], ['Wire controls', '+ control pins on a block, then drag ■ → ■'], ['More actions', 'right-click a block, wire or the canvas'],
        ['Pan', 'scroll, or hold Space and drag'], ['Zoom', '⌘/Ctrl + scroll, or pinch'], ['Select several', 'drag a box, or Shift-click'],
        ['Control panel', 'double-click a block'], ['Live readout on the canvas', 'drag a control or status out of a control panel onto the schematic'], ['Several at once', `${PICK} controls in the panel, draw a box around them, or ⌘/Ctrl+A; then drag any one`], ['Restyle a readout', 'click it: label, style, size and colour are in this panel'], ['Add to a snapshot', 'drag a control (or a whole block, by its panel title) onto a snapshot bank, or into its panel list'],
        ['Label box', 'click "▭ Label box" to group gear under a coloured, labelled box; double-click it to rename'],
        ['Copy / paste / duplicate', '⌘C · ⌘V · ⌘D'], ['Undo / redo', '⌘Z · ⇧⌘Z'], ['Delete', 'Delete key'], ['Fit to screen', 'F'], ['Nudge', 'arrow keys'], ['Trace a signal', 'T, then select a wire, pin or block'],
      ].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', { class: 'muted' }, b)))),
      h('h3', {}, 'Pins'),
      h('div', { class: 'muted', style: { fontSize: '13px' } }, '● Round pins carry audio. Each audio input takes one wire; an output can feed many.'),
      h('div', { class: 'muted', style: { fontSize: '13px', marginTop: '4px' } }, '■ Square pins are controls. Wire a control\'s right side to another control\'s left side and the second follows the first. Click "+ control pins" on a block to choose which controls show.'));
    return;
  }
  if (sel.size === 1 && sel.has('Global')) { drawGlobalProps(pad); return; }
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
      if (['core', 'global'].includes(v.toLowerCase()) || d.components.some(x => x.id === v) || d.stations.some(x => x.id === v)) { api.toast(`"${v}" is already used.`, true); drawProps(); return false; }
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

// Properties for selected pins / a selected flag: its name, what it connects to, and where.
function drawFlagProps(pad) {
  const { h } = api;
  const pins = selFlag && !selPins.length ? [{ id: selFlag.id, ...parseFlagKey(selFlag.fkey) }] : selPins;
  const first = pins[0], n = everyNode.get(first.id);
  if (!n) return;
  const kindWord = first.kind === 'audio' ? 'audio' : 'control';
  const sideWord = first.side === 'out' ? 'output' : 'input';
  pad.append(h('h2', {}, pins.length > 1 ? `${pins.length} ${kindWord} ${sideWord}s` : `${first.id} · ${pinLabelOf(n, first.kind, first.side, first.key)}`),
    h('div', { class: 'muted', style: { marginBottom: '10px' } }, pins.length > 1 ? `Selected ${kindWord} ${sideWord} pins. Type a name to flag them all: "Mix" names them Mix 1, Mix 2…` : `An ${kindWord} ${sideWord} pin.`));
  for (const p of pins.slice(0, 24)) {
    const pn = everyNode.get(p.id), fkey = flagKey(p.kind, p.side, p.key), name = pinFlag(pn, p.kind, p.side, p.key);
    const r = flagRep.get(`${p.id}|${fkey}`);
    const box = h('div', { class: 'flag-card' });
    if (pins.length > 1) box.append(h('div', { class: 'muted', style: { fontSize: '12px' } }, `${p.id} · ${pinLabelOf(pn, p.kind, p.side, p.key)}`));
    if (!name) box.append(h('div', { class: 'muted', style: { fontSize: '13px' } }, 'No flag. Start typing to add one.'));
    else {
      box.append(h('div', { class: `flag-chip ${p.kind}${r?.error ? ' bad' : ''}` }, name));
      if (r?.error) box.append(h('div', { class: 'flag-err' }, r.error));
      const list = h('div', { class: 'flag-links' });
      for (const f of r?.partners || []) {
        const fn = everyNode.get(f.id), pg = fn ? pageOf(fn.obj) : null;
        list.append(h('button', { class: 'ghost small flag-go', title: 'Go to this pin', onclick: () => goToFlag(f) },
          `${first.side === 'out' ? '→' : '←'} ${f.id} · ${fn ? pinLabelOf(fn, f.kind, f.side, f.key) : f.key}`, h('span', { class: 'muted' }, pg === curPage() ? 'this page' : `page ${pageName(pg)}`)));
      }
      box.append(list);
    }
    pad.append(box);
  }
  pad.append(h('div', { style: { display: 'flex', gap: '6px', marginTop: '10px', flexWrap: 'wrap' } },
    h('button', { class: 'primary small', onclick: () => { selPins = pins; openFlagEditor(); } }, pins.some(p => pinFlag(everyNode.get(p.id), p.kind, p.side, p.key)) ? 'Rename flag…' : 'Add flag…'),
    pins.some(p => pinFlag(everyNode.get(p.id), p.kind, p.side, p.key)) ? h('button', { class: 'ghost small danger', onclick: () => { selFlag = null; removeFlags(pins); } }, 'Remove flag') : null));
  pad.append(h('h3', {}, 'Flags'),
    h('div', { class: 'muted', style: { fontSize: '13px' } }, 'A flag connects pins without a wire, on this page or any other: an output flag feeds every input flag with the same name (names aren\'t case sensitive). Click a pin and start typing to name it; Shift-click more pins of the same kind to name several at once. Double-click a flag to jump to the other end.'));
}

// The built-in Global snapshot bank's properties (it can't be renamed or deleted).
function drawGlobalProps(pad) {
  const { h, field, select, check } = api;
  const g = api.design.globalSnapshots ||= { count: 8 };
  if (g.autosave === undefined) g.autosave = true;
  pad.append(h('h2', {}, 'Global snapshots'),
    h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'A built-in snapshot bank, like Q-SYS: it captures every read/write control in the whole design. It\u2019s always here and can\u2019t be renamed or deleted. Double-click it on the schematic for its Load/Save buttons.'),
    field('Snapshots', select(g, 'count', Array.from({ length: 24 }, (_, i) => [i + 1, String(i + 1)]), () => { api.markDirty(); draw(); drawFloats(); }), 'How many snapshots it holds (1\u201324).'),
    field('Auto-save', check(g, 'autosave', () => api.markDirty()), 'Save the loaded snapshot automatically about 30 seconds after any control changes, like Q-SYS\u2019s Global bank.'),
    h('button', { class: 'ghost small', style: { marginTop: '12px' }, onclick: () => openFloat('Global') }, 'Open control panel'));
}

// ---------- shapes: coloured label boxes to group and annotate the schematic (like Q-SYS graphics) ----------
// design.shapes = [{ id, x, y, w, h, fill, text, textColor, page }]. Drawn in the SVG behind the wires
// and blocks, so you can group gear under a labelled, coloured box. Move it, drag the corner to resize,
// double-click to rename, recolour it in Properties. Sits on one page, like a block.
const SHAPE_FILLS = ['#1f6feb', '#238636', '#8957e5', '#bb8009', '#cf222e', '#0f6b6b', '#d2691e', '#57606a'];
function shapeList() { const d = api.design; return Array.isArray(d.shapes) ? d.shapes : (d.shapes = []); }
function shapePage(s) { const ps = pages(), id = s?.page; return ps.some(p => p.id === id) ? id : ps[0].id; }
function shapeUniqueId() { let id; do { id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); } while (shapeList().some(s => s.id === id)); return id; }
// The fill is a faint tint over the light canvas, so dark text is the readable choice for 'auto'.
function shapeTextColor(s) { return s.textColor === 'light' ? '#eef2f6' : '#10151b'; }
function addShape(world) {
  pushUndo();
  const id = shapeUniqueId(), w = 260, hh = 160;
  const p = world || { x: (-view.x + (svgEl?.clientWidth || 800) / 2) / view.z - w / 2, y: (-view.y + (svgEl?.clientHeight || 600) / 2) / view.z - hh / 2 };
  shapeList().push({ id, x: snap(p.x), y: snap(p.y), w, h: hh, fill: SHAPE_FILLS[0], text: 'Label', textColor: 'auto', page: curPage() });
  selectShape(id); api.markDirty(); draw(); drawProps();
  api.toast('Added a label box. Drag to move, drag the corner to resize, double-click to rename; colour it in Properties.');
}
function removeShape(id) {
  const list = shapeList(), i = list.findIndex(s => s.id === id);
  if (i < 0) return;
  pushUndo(); list.splice(i, 1);
  if (selShape === id) selShape = null;
  api.markDirty(); draw(); drawProps();
}
function clearShapeSel() {
  if (selShape == null) return;
  const g = vpEl?.querySelector(`.shape[data-shape="${selShape}"]`);
  if (g) { g.classList.remove('sel'); g.querySelector('.shape-handle')?.remove(); g.querySelector('.shape-rect')?.setAttribute('stroke-width', '1.5'); }
  selShape = null;
}
function selectShape(id) { selShape = id; sel.clear(); selWire = null; selPins = []; selFlag = null; clearMonSel(); }
function drawShapes(group) {
  const pg = curPage();
  for (const s of shapeList()) {
    if (!s || shapePage(s) !== pg) continue;
    const isSel = selShape === s.id, w = Math.max(40, s.w || 60), hh = Math.max(28, s.h || 40);
    const g = el('g', { class: `shape${isSel ? ' sel' : ''}`, 'data-shape': s.id, transform: `translate(${s.x || 0},${s.y || 0})` });
    const rect = el('rect', { class: 'shape-rect', x: 0, y: 0, width: w, height: hh, rx: 10, fill: s.fill || SHAPE_FILLS[0], 'fill-opacity': 0.14, stroke: s.fill || SHAPE_FILLS[0], 'stroke-width': isSel ? 2.5 : 1.5 });
    const label = el('text', { class: 'shape-label', x: 12, y: 23, fill: shapeTextColor(s) }, s.text || '');
    g.append(rect, label);
    rect.addEventListener('pointerdown', e => startShapeMove(e, s, g));
    label.addEventListener('pointerdown', e => startShapeMove(e, s, g));
    g.addEventListener('dblclick', e => { e.stopPropagation(); editShapeLabel(s, g, label); });
    if (isSel) {
      const handle = el('rect', { class: 'shape-handle', x: w - 9, y: hh - 9, width: 15, height: 15, rx: 3 });
      handle.addEventListener('pointerdown', e => startShapeResize(e, s, g, rect));
      g.append(handle);
    }
    group.append(g);
  }
}
function startShapeMove(e, s, g) {
  if (e.button != null && e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const before = snapshotState(), was = selShape;
  const sx = e.clientX, sy = e.clientY, x0 = s.x || 0, y0 = s.y || 0; let moved = false;
  const mv = ev => { if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 2) moved = true; s.x = snap(x0 + (ev.clientX - sx) / view.z); s.y = snap(y0 + (ev.clientY - sy) / view.z); g.setAttribute('transform', `translate(${s.x},${s.y})`); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); selectShape(s.id); if (moved) { undo.push(before); redo.length = 0; api.markDirty(); } if (moved || was !== s.id) { draw(); drawProps(); } };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function startShapeResize(e, s, g, rect) {
  e.preventDefault(); e.stopPropagation();
  const before = snapshotState();
  const sx = e.clientX, sy = e.clientY, w0 = s.w || 60, h0 = s.h || 40; let moved = false;
  const mv = ev => { moved = true; s.w = Math.max(60, snap(w0 + (ev.clientX - sx) / view.z)); s.h = Math.max(40, snap(h0 + (ev.clientY - sy) / view.z)); rect.setAttribute('width', s.w); rect.setAttribute('height', s.h); const hnd = g.querySelector('.shape-handle'); if (hnd) { hnd.setAttribute('x', s.w - 9); hnd.setAttribute('y', s.h - 9); } };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) { undo.push(before); redo.length = 0; api.markDirty(); draw(); drawProps(); } };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function editShapeLabel(s, g, labelEl) {
  if (g.querySelector('foreignObject')) return;
  selectShape(s.id);
  const fo = el('foreignObject', { x: 6, y: 4, width: Math.max(80, (s.w || 60) - 12), height: 30 });
  const inp = document.createElement('input');
  inp.className = 'shape-edit'; inp.value = s.text || '';
  fo.append(inp); labelEl.style.display = 'none'; g.append(fo);
  setTimeout(() => { inp.focus(); inp.select(); }, 0);
  let done = false;
  const commit = keep => { if (done) return; done = true; if (keep) { const v = inp.value; if (v !== s.text) { pushUndo(); s.text = v; api.markDirty(); } } draw(); drawProps(); };
  inp.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter') { ev.preventDefault(); commit(true); } else if (ev.key === 'Escape') { ev.preventDefault(); commit(false); } });
  inp.addEventListener('blur', () => commit(true));
}
function drawShapeProps(pad) {
  const { h } = api;
  const s = shapeList().find(x => x.id === selShape);
  if (!s) { selShape = null; return; }
  const liveLabel = () => { const t = vpEl?.querySelector(`.shape[data-shape="${s.id}"] .shape-label`); if (t) t.textContent = s.text || ''; };
  pad.append(h('h2', {}, 'Label box'),
    h('div', { class: 'muted', style: { marginBottom: '8px', fontSize: '13px' } }, 'A coloured box to group and label gear. It sits behind the blocks. Drag to move, drag its corner to resize, double-click it to rename.'));
  pad.append(api.field('Label', api.text(s, 'text', { placeholder: 'e.g. Sanctuary rack', after: liveLabel }), 'Shown at the top of the box.'));
  const swatches = h('div', { class: 'shape-swatches' },
    SHAPE_FILLS.map(c => h('button', { class: `shape-swatch${(s.fill || '').toLowerCase() === c ? ' on' : ''}`, style: { background: c }, title: c, onclick: () => { pushUndo(); s.fill = c; api.markDirty(); draw(); drawProps(); } })));
  pad.append(api.field('Colour', swatches, 'Pick a preset, or choose a custom colour below.'));
  pad.append(api.field('Custom colour', api.color(s, 'fill', SHAPE_FILLS[0], () => { draw(); }), 'Fills faintly; the outline and label use this colour.'));
  pad.append(api.field('Text colour', api.select(s, 'textColor', [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], () => draw()), 'Auto reads well on the faint fill.'));
  pad.append(h('button', { class: 'ghost small danger', style: { marginTop: '12px' }, onclick: () => removeShape(s.id) }, 'Delete label box'));
}

// ---------- readouts ("monitors"): live, operable copies of controls, dropped onto the schematic ----------
// design.monitors = [{ id, bind: 'CompId.control', label, kind?, look?: 'plain', style?, color?, textSize?,
// hideLabel?, ui: { x, y, page, w?, h? } }]. Dragged out of a block's control panel (drag-out.js), one at a
// time or as a group. Rendered as HTML in monLayer, which is transformed with the view so they track the
// blocks as you pan and zoom. Styles and layout rules live in readout-model.js, drawing in readouts.js.
function monList() { const d = api.design; return Array.isArray(d.monitors) ? d.monitors : (d.monitors = []); }
function monPage(mo) { const ps = pages(), id = mo?.ui?.page; return ps.some(p => p.id === id) ? id : ps[0].id; }
function monsHere() { const pg = curPage(); return monList().filter(m => m && m.bind && monPage(m) === pg); }
function selectedMons() { return monsHere().filter(m => selMons.has(m.id)); }
function monUniqueId() { let id; do { id = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); } while (monList().some(m => m.id === id)); return id; }
const monCard = id => monLayer?.querySelector(`.schem-mon[data-mon="${CSS.escape(id)}"]`);
function monSpec(meta) {
  return { ...meta, def: meta.value ?? meta.def ?? (meta.type === 'bool' ? false : (meta.type === 'float' || meta.type === 'int') ? (meta.min ?? 0) : ''), min: meta.min ?? 0, max: meta.max ?? 100, decimals: meta.decimals ?? (meta.type === 'int' ? 0 : 1) };
}
function splitBind(bind) { const [compId, ...rest] = String(bind).split('.'); return [compId, rest.join('.')]; }
function bindMeta(bind) { return controlMeta(...splitBind(bind)); }
function ctlLabel(compId, name) { const m = controlMeta(compId, name); return m?.label && m.label !== name ? m.label : prettyName(name).replace(/\bOk\b/, 'OK'); }

function addMonitorAt(bind, label, p, kind) {
  pushUndo();
  const id = monUniqueId();
  monList().push({ id, bind, label, kind: kind || undefined, ui: { x: snap(p.x), y: snap(p.y), page: curPage() } });
  selectMons([id]); api.markDirty(); drawMonitors();
  api.toast(`Added a readout of ${label || bind}. Drag its header to move it; change its look in Properties; ✕ or Delete removes it.`);
}
// Several controls at once: compact copies, laid out as they were in the control panel. p is where the
// middle of the grabbed control lands (or the group's top left corner, when nothing was grabbed).
function addMonitorGroup(items, p, grab = -1) {
  const x0 = Math.min(...items.map(i => i.x)), y0 = Math.min(...items.map(i => i.y));
  const rects = placeGroup(items.map(i => {
    const [compId, name] = splitBind(i.bind), min = minSize(i.kind ? 'button' : defaultStyle(controlMeta(compId, name), name));
    return { x: i.x - x0, y: i.y - y0, sw: i.w, w: Math.max(i.w, min.w), h: Math.max(i.h, min.h) };
  }));
  const g = rects[grab], ox = snap(p.x - (g ? g.x + g.w / 2 : 0)), oy = snap(p.y - (g ? g.y + g.h / 2 : 0));
  pushUndo();
  const ids = items.map((i, k) => {
    const id = monUniqueId(), r = rects[k];
    monList().push({ id, bind: i.bind, label: i.label, kind: i.kind || undefined, look: 'plain', ui: { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h, page: curPage() } });
    return id;
  });
  selectMons(ids); api.markDirty(); drawMonitors();
  api.toast(`Added ${ids.length} readouts. They're selected: drag any one to move them together, or change their look in Properties.`);
}
function removeMonitors(ids, { noUndo } = {}) {
  const gone = new Set(ids);
  if (!monList().some(m => gone.has(m.id))) return;
  if (!noUndo) pushUndo();
  api.design.monitors = monList().filter(m => !gone.has(m.id));
  for (const id of gone) selMons.delete(id);
  api.markDirty(); drawMonitors(); drawProps();
}
function paintMonSel() { monLayer?.querySelectorAll('.schem-mon').forEach(c => c.classList.toggle('sel', selMons.has(c.dataset.mon))); }
// Select readouts and nothing else. Only touches classes, so a card isn't rebuilt under the pointer.
function selectMons(ids) {
  selMons = new Set(ids);
  sel.clear(); selPins = []; selFlag = null; clearShapeSel();
  const hadWire = selWire; selWire = null;
  vpEl?.querySelectorAll('.sn.sel, .flag.sel, .pin.pin-sel').forEach(x => x.classList.remove('sel', 'pin-sel'));
  if (hadWire) wireEls.forEach(x => x.vis.classList.remove('sel'));
  paintMonSel(); drawProps();
}
function clearMonSel() { if (!selMons.size) return; selMons.clear(); paintMonSel(); }

function drawMonitors() {
  if (!monLayer) return;
  monLayer.innerHTML = '';
  for (const mo of monsHere()) monLayer.append(monitorCard(mo));
}
function monitorCard(mo) {
  const { h } = api;
  const [compId, name] = splitBind(mo.bind);
  const isSnap = typeof mo.kind === 'string' && mo.kind.startsWith('snap-');
  const meta = isSnap ? null : controlMeta(compId, name);
  const label = mo.label || ctlLabel(compId, name);
  const plain = mo.look === 'plain', ui = mo.ui ||= {};
  const card = h('div', { class: `schem-mon${plain ? ' plain' : ''}${ui.w || ui.h ? ' sized' : ''}${mo.color ? ' tinted' : ''}${selMons.has(mo.id) ? ' sel' : ''}`, 'data-mon': mo.id,
    title: plain ? `${compId} · ${label}` : null, style: { left: `${ui.x || 0}px`, top: `${ui.y || 0}px`, width: ui.w ? `${ui.w}px` : '', height: ui.h ? `${ui.h}px` : '' } });
  if (mo.color) card.style.setProperty('--ro-c', mo.color);
  if (mo.textSize) card.style.setProperty('--ro-fs', `${mo.textSize}px`);
  if (!plain) card.append(h('div', { class: 'schem-mon-head' },
    h('span', { class: 'schem-mon-grip', title: 'Drag to move' }, '\u283f'),
    h('span', { class: 'schem-mon-label', title: `${compId} · ${label}` }, label),
    h('button', { class: 'schem-mon-x', title: 'Remove this readout', onclick: () => removeMonitors([mo.id]) }, '\u2715')));
  const body = h('div', { class: 'schem-mon-body' });
  card.append(body);
  const miss = t => body.append(h('div', { class: 'schem-mon-miss', title: plain ? t : null }, plain ? `${label}: ${t}` : t));
  const bankGone = isSnap && !everyNode.has(compId);
  if (isSnap && !bankGone) {
    try { body.append(snapReadout({ values: api.values, send: api.send }, mo.bind, mo.kind, label)); }
    catch (e) { console.error(e); miss('Could not show this button.'); }
  } else if (!meta) miss(bankGone || liveComp(compId) || compId === 'Core' || compId === 'Global' ? 'This control is gone.' : `${compId}: Save to Core & Run to show this.`);
  else {
    try {
      const specs = new Map([[name, monSpec(meta)]]);
      const comp = { id: compId, config: liveComp(compId)?.config || {} };
      const B = new Binder({ values: api.values, send: api.send, comp, specs }, card);
      const style = resolveStyle(mo, meta, name);
      // The panel's own widgets don't shrink, so a size is only the least they get.
      if (style === 'auto' && ui.h) { card.style.height = ''; card.style.minHeight = `${ui.h}px`; }
      if (style === 'auto') body.append(controlWidget(B, { values: api.values, send: api.send, specs, comp }, comp, compId, name, label));
      else {
        const min = minSize(style), w = ui.w || (plain ? min.w : 148), hh = (ui.h || min.h) - (plain ? 0 : 24);
        body.append(readoutBody(B, name, style, { label, showLabel: plain ? !mo.hideLabel : false, wide: w > hh }));
        if (!ui.h) body.style.height = `${min.h + (plain ? 0 : 12)}px`;
      }
    } catch (e) { console.error(e); miss('Could not show this control.'); }
  }
  // A compact button fills its readout, so it needs something else to move it by.
  if (plain) card.append(h('span', { class: 'ro-handle', title: 'Drag to move' }, '\u283f'));
  const corner = h('span', { class: 'ro-resize', title: 'Drag to resize' });
  card.append(corner);
  corner.addEventListener('pointerdown', e => startMonResize(e, mo, card));
  card.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target === corner || e.target.closest('.schem-mon-x')) return;
    closePicker();
    const live = !!e.target.closest('.schem-mon-body') && (!plain || !!e.target.closest('.ro-live, button, input, select, .kn-svg, .kn-val, .fd-track'));
    if (e.metaKey || e.ctrlKey || (e.shiftKey && !live)) { // add to or take from the selection, without operating it
      e.preventDefault(); e.stopPropagation();
      if (!selMons.delete(mo.id)) selMons.add(mo.id);
      paintMonSel(); drawProps();
      card.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); }, { capture: true, once: true });
      return;
    }
    if (!selMons.has(mo.id)) selectMons([mo.id]);
    if (!live) startMonMove(e, mo);
  }, true);
  card.addEventListener('contextmenu', e => { if (e.ctrlKey) e.preventDefault(); });
  return card;
}
// Move every selected readout, and any blocks selected with them.
function startMonMove(e, mo) {
  e.preventDefault(); e.stopPropagation();
  const before = snapshotState(), sx = e.clientX, sy = e.clientY, x0 = mo.ui.x || 0, y0 = mo.ui.y || 0;
  const mons = selectedMons().map(m => ({ m, x: m.ui.x || 0, y: m.ui.y || 0 }));
  const nodes = [...sel].map(id => nodesById.get(id)).filter(Boolean).map(n => ({ n, x: n.obj.ui.x, y: n.obj.ui.y }));
  let moved = false;
  const mv = ev => {
    if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) <= 3) return;
    moved = true;
    // Snap the one being dragged; the rest keep their distance from it.
    const dx = snap(x0 + (ev.clientX - sx) / view.z) - x0, dy = snap(y0 + (ev.clientY - sy) / view.z) - y0;
    shiftMons(mons, dx, dy);
    for (const s of nodes) { s.n.obj.ui.x = snap(s.x + dx); s.n.obj.ui.y = snap(s.y + dy); s.n.g.setAttribute('transform', `translate(${s.n.obj.ui.x},${s.n.obj.ui.y})`); }
    if (nodes.length) refreshWires(new Set(nodes.map(s => s.n.id)));
  };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); if (moved) { undo.push(before); redo.length = 0; api.markDirty(); drawProps(); } };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}
function shiftMons(starts, dx, dy) {
  for (const s of starts) { s.m.ui.x = s.x + dx; s.m.ui.y = s.y + dy; const c = monCard(s.m.id); if (c) { c.style.left = `${s.m.ui.x}px`; c.style.top = `${s.m.ui.y}px`; } }
}
function startMonResize(e, mo, card) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const before = snapshotState(), sx = e.clientX, sy = e.clientY, w0 = card.offsetWidth, h0 = card.offsetHeight;
  let moved = false;
  const mv = ev => {
    if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) <= 2) return;
    moved = true;
    mo.ui.w = Math.max(24, snap(w0 + (ev.clientX - sx) / view.z)); mo.ui.h = Math.max(24, snap(h0 + (ev.clientY - sy) / view.z));
    card.style.width = `${mo.ui.w}px`; card.style.height = `${mo.ui.h}px`;
  };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); if (moved) { undo.push(before); redo.length = 0; api.markDirty(); drawMonitors(); drawProps(); } };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}

// Properties of the selected readout, or of several together.
const TINTS = ['#7ee787', '#3fb950', '#39c5cf', '#58a6ff', '#a371f7', '#f0883e', '#f85149', '#e6e8ec'];
function drawMonProps(pad) {
  const { h, field } = api;
  const mons = selectedMons(), one = mons.length === 1 ? mons[0] : null;
  if (!mons.length) return;
  const same = get => { const v = get(mons[0]); return mons.every(m => get(m) === v) ? v : undefined; };
  // Each visit to a field is one undo step, however many keys are pressed.
  const edit = (input, set, ev = 'input') => {
    let before = snapshotState();
    input.addEventListener('focus', () => { before = snapshotState(); });
    input.addEventListener(ev, () => {
      if (before) { undo.push(before); if (undo.length > 80) undo.shift(); redo.length = 0; before = null; }
      for (const m of mons) set(m, input); api.markDirty(); drawMonitors();
    });
    return input;
  };
  const now = fn => { pushUndo(); mons.forEach(fn); api.markDirty(); drawMonitors(); drawProps(); };
  const pick = (value, options, set) => {
    const s = h('select', { onchange: () => now(m => set(m, s.value)) }, value === undefined ? h('option', { value: '', selected: true, disabled: true }, '(mixed)') : null,
      options.map(([v, l]) => h('option', { value: v, selected: v === value || null }, l)));
    return s;
  };
  const number = (get, set, min, max) => edit(h('input', { type: 'number', min, max, placeholder: same(get) === undefined && mons.some(get) ? '(mixed)' : 'auto', value: same(get) ?? '' }),
    (m, i) => { const v = Math.round(Number(i.value)); set(m, i.value !== '' && v >= min ? Math.min(max, v) : undefined); });

  pad.append(h('h2', {}, one ? 'Readout' : `${mons.length} readouts`),
    h('div', { class: 'muted', style: { marginBottom: '10px', fontSize: '13px' } }, one ? h('code', {}, one.bind) : 'Changes apply to all of them.',
      h('div', { style: { marginTop: '4px' } }, 'A live copy of the control: change either one and the other follows.')));
  if (one) {
    const [id, name] = splitBind(one.bind);
    pad.append(field('Label', edit(h('input', { value: one.label || '', placeholder: ctlLabel(id, name) }), (m, i) => { m.label = i.value; })));
  }
  pad.append(field('Look', pick(same(m => (m.look === 'plain' ? 'plain' : 'card')), [['card', 'Card with a title bar'], ['plain', 'Compact']], (m, v) => { if (v === 'plain') m.look = 'plain'; else delete m.look; }),
    'Compact drops the title bar. Move it by its label or background, or by the ⠿ that shows when you point at it.'));
  // Styles every selected readout can take. Snapshot buttons are always buttons.
  const lists = mons.map(m => (m.kind ? [] : styleChoices(bindMeta(m.bind), splitBind(m.bind)[1])));
  const styles = lists[0].filter(([v]) => lists.every(l => l.some(c => c[0] === v)));
  if (styles.length > 1) pad.append(field('Style', pick(same(m => m.style || defaultStyle(bindMeta(m.bind), splitBind(m.bind)[1])), styles, (m, v) => { m.style = v; }), 'How the control is drawn. Wider than it is tall lays a fader or meter on its side.'));
  pad.append(h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } },
    field('Width', number(m => m.ui.w, (m, v) => { if (v) m.ui.w = v; else delete m.ui.w; }, 24, 2000)),
    field('Height', number(m => m.ui.h, (m, v) => { if (v) m.ui.h = v; else delete m.ui.h; }, 24, 2000))));
  if (mons.some(m => !m.kind)) {
    const cur = same(m => m.color || '');
    pad.append(field('Colour', h('div', { class: 'shape-swatches' },
      TINTS.map(c => h('button', { class: `shape-swatch${cur === c ? ' on' : ''}`, style: { background: c }, title: c, onclick: e => { e.preventDefault(); now(m => { m.color = c; }); } })),
      edit(h('input', { type: 'color', value: cur || '#39c5cf', title: 'Custom colour' }), (m, i) => { m.color = i.value; }),
      h('button', { class: 'ghost small', onclick: e => { e.preventDefault(); now(m => { delete m.color; }); } }, 'Default')), 'Colours the value, the lit state or the level.'));
  }
  pad.append(field('Text size', number(m => m.textSize, (m, v) => { if (v) m.textSize = v; else delete m.textSize; }, 8, 96)));
  if (mons.some(m => m.look === 'plain' && !m.kind)) pad.append(field('Label shown', pick(same(m => (m.hideLabel ? 'no' : 'yes')), [['yes', 'Yes'], ['no', 'No']], (m, v) => { if (v === 'no') m.hideLabel = true; else delete m.hideLabel; })));
  if (pages().length > 1) pad.append(field('Page', pick(curPage(), pages().map(p => [p.id, p.name]), (m, v) => { m.ui.page = v; })));
  pad.append(h('div', { style: { display: 'flex', gap: '6px', marginTop: '12px', flexWrap: 'wrap' } },
    one && everyNode.has(splitBind(one.bind)[0]) ? h('button', { class: 'ghost small', onclick: () => openFloat(splitBind(one.bind)[0]) }, `Open ${splitBind(one.bind)[0]}'s control panel`) : null,
    h('button', { class: 'ghost small danger', onclick: () => removeMonitors(mons.map(m => m.id)) }, one ? 'Delete readout' : `Delete ${mons.length} readouts`)),
    h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '10px' } }, `${PICK} readouts to select several.`));
}

// ---------- drag controls or whole blocks onto a snapshot bank to enrol them ----------
// A control (dragged from a block's control panel, the same handle as a monitor) or a whole block
// (dragged by its control-panel title) dropped on a user snapshot bank is added to its Contents.
let dropBankEl = null; // the bank node highlighted as a drop target during a drag
function snapBankAt(e) {
  const t = document.elementFromPoint(e.clientX, e.clientY);
  const g = t && t.closest ? t.closest('[data-node]') : null;
  if (!g) return null;
  const n = nodesById.get(g.dataset.node);
  return n && n.type === 'snapshot-bank' ? n : null;
}
function clearBankHot() { if (dropBankEl) { dropBankEl.classList.remove('drop-hot'); dropBankEl = null; } }
// Add controls and whole blocks to a bank in one step. What can't go in is named, never dropped silently.
function enrolInBank(bankNode, members) {
  if (bankNode.id === 'Global') { api.toast('The Global bank already holds every read/write control — nothing to add.', true); return; }
  const comp = api.design.components.find(c => c.id === bankNode.id);
  if (!comp) return;
  const isBank = m => everyNode.get(String(m).split('.')[0])?.type === 'snapshot-bank';
  if (members.every(isBank)) { api.toast("A snapshot bank can't hold itself or another bank.", true); return; }
  comp.config ||= {};
  const plan = enrolPlan((comp.config.members || []).filter(Boolean), members.filter(m => !isBank(m)), bindMeta, controlList);
  const names = l => l.slice(0, 3).join(', ') + (l.length > 3 ? ` and ${l.length - 3} more` : '');
  const no = plan.readOnly.length ? `${names(plan.readOnly)} can't be saved: a snapshot only holds settings you can change, not statuses, meters or triggers.` : '';
  if (!plan.add.length) { api.toast(no || `${names(plan.already)} ${plan.already.length === 1 ? 'is' : 'are'} already in ${bankNode.id}.`, !!no); return; }
  pushUndo();
  comp.config.members = plan.members;
  api.markDirty(); draw(); drawProps(); drawFloats();
  api.toast(`Added ${names(plan.add)} to ${bankNode.id}.${no ? ` ${no}` : ''}`);
}
const canEnrol = items => items.some(i => !i.kind && canSnapshot(bindMeta(i.bind)));
function removeFromBank(bankNode, member) {
  const comp = api.design.components.find(c => c.id === bankNode.id);
  if (!comp || !Array.isArray(comp.config?.members)) return;
  const i = comp.config.members.indexOf(member);
  if (i < 0) return;
  pushUndo();
  comp.config.members.splice(i, 1);
  api.markDirty(); draw(); drawProps(); drawFloats();
  api.toast(`Removed ${member} from ${bankNode.id}.`);
}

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
    if (!everyNode.has(id)) { floats.delete(id); continue; }
    const n = everyNode.get(id);
    const live = liveComp(id);
    let ed = null;
    if (!pos.list) {
      const panelCtx = { values: api.values, send: api.send, live, controls: live ? null : controlsOf(api.design, api.live, id) };
      // A snapshot bank's panel gets an editable, drop-target member list (except the Global bank).
      if (n.type === 'snapshot-bank' && id !== 'Global') {
        panelCtx.onEnrol = m => enrolInBank(n, m);
        panelCtx.onRemove = m => removeFromBank(n, m);
        panelCtx.canEnrol = canEnrol; panelCtx.metaOf = bindMeta;
      }
      try { ed = blockPanel(n, panelCtx); }
      catch (e) { console.error(e); ed = null; }
    }
    const body = h('div', { class: 'cc-float-body' }, ed || (live ? api.liveControls(id) : h('div', { class: 'pad muted' }, 'This block has no controls yet. Add some in its properties, or Save to Core & Run, then open it again.')));
    const toggle = live ? h('button', { class: 'ghost small', title: 'Switch between the control panel and the full list of controls', onclick: () => { pos.list = !pos.list; drawFloats(); } }, pos.list ? 'Control panel' : 'Control list') : null;
    const idChip = h('strong', { class: 'cc-float-id', draggable: id === 'Global' ? null : 'true', title: id === 'Global' ? null : 'Drag onto a snapshot bank to add this whole block' }, id);
    if (id !== 'Global') idChip.addEventListener('dragstart', e => { e.stopPropagation(); e.dataTransfer.setData('application/x-cc-block', JSON.stringify({ id })); e.dataTransfer.effectAllowed = 'copy'; });
    const head = h('div', { class: 'cc-float-head' }, idChip, h('span', { class: 'muted', style: { marginLeft: '6px', fontSize: '12px' } }, typeLabel(n) + (n.obj.label ? ` · ${n.obj.label}` : '')), h('span', { style: { flex: 1 } }),
      toggle, h('button', { class: 'ghost small', style: { marginLeft: '6px' }, onclick: () => { floats.delete(id); drawFloats(); } }, '✕'));
    const box = h('div', { class: `cc-float${ed || !pos.list ? ' dark' : ''}`, style: { left: pos.x + 'px', top: pos.y + 'px' } }, head, body);
    if (ed) {
      const out = enableDragOut(body, { id, sel: pos.sel ||= new Set(), offline: !live, labelOf: name => ctlLabel(id, name),
        onPick: () => { activeFloat = { id, ...out }; },
        onAdd: items => {
          // beside the panel if there's room, otherwise in the middle of the view
          const f = box.getBoundingClientRect(), v = svgEl.getBoundingClientRect(), room = v.right - f.right > 260;
          addMonitorGroup(items, toWorld(room ? { clientX: f.right + 24, clientY: Math.max(f.top, v.top + 24) } : { clientX: v.left + v.width / 3, clientY: v.top + 60 }));
        } });
      box.append(out.bar);
    }
    box.addEventListener('pointerdown', () => { if (wrapEl.lastElementChild !== box) wrapEl.append(box); }, true); // bring to front
    head.addEventListener('pointerdown', e => {
      if (e.target.tagName === 'BUTTON' || (e.target.closest && e.target.closest('.cc-float-id'))) return;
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
  api.design.audioWires ||= []; api.design.wires ||= []; api.design.stations ||= []; api.design.shapes ||= [];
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
  monLayer = h('div', { class: 'schem-mon-layer' });
  // Scrolling over a readout pans and zooms like anywhere else. Its knobs never see the wheel, so
  // scrolling across the schematic can't change a live level.
  monLayer.addEventListener('wheel', e => { e.stopPropagation(); onWheel(e); }, { passive: false, capture: true });
  svgEl.addEventListener('pointerdown', onDown);
  svgEl.addEventListener('pointermove', onMove);
  svgEl.addEventListener('pointerup', onUp);
  svgEl.addEventListener('pointercancel', onUp);
  svgEl.addEventListener('wheel', onWheel, { passive: false });
  svgEl.addEventListener('dblclick', e => {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const node = t?.closest?.('[data-node]'), fl = t?.closest?.('[data-flag]'), shp = t?.closest?.('[data-shape]');
    if (fl) return; // handled on the second pointerdown
    if (shp) { const s = shapeList().find(x => x.id === shp.dataset.shape); const g = shp, lbl = g.querySelector('.shape-label'); if (s && lbl) { e.preventDefault(); editShapeLabel(s, g, lbl); } return; }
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
    const types = e.dataTransfer.types;
    const isMon = types.includes(MIME), isBlk = types.includes('application/x-cc-block');
    if (isMon || isBlk) {
      // Letting go over a control panel cancels: what landed there would be hidden under it.
      if (e.target.closest?.('.cc-float')) { clearBankHot(); return; }
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      // highlight a user snapshot bank under the pointer: drop there to enrol
      clearBankHot();
      const bank = snapBankAt(e);
      if (bank && bank.id !== 'Global' && bank.g && (isBlk || !dragging.items || canEnrol(dragging.items))) { bank.g.classList.add('drop-hot'); dropBankEl = bank.g; }
      return;
    }
    if (!types.includes('application/x-cc-item')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    clearHotWire();
    const w = wireUnder(e);
    if (w) wireEls.find(x => x.w.ref === w.ref)?.vis.classList.add('drop-hot');
  });
  wrapEl.addEventListener('dragleave', () => { clearHotWire(); clearBankHot(); });
  wrapEl.addEventListener('drop', e => {
    const mon = e.dataTransfer.getData(MIME);
    const blk = e.dataTransfer.getData('application/x-cc-block');
    if (mon || blk) {
      e.preventDefault(); clearHotWire(); clearBankHot();
      if (e.target.closest?.('.cc-float')) return;
      const bank = snapBankAt(e);
      if (blk) { // a whole block: only meaningful dropped on a bank
        try { const m = JSON.parse(blk); if (bank) enrolInBank(bank, [m.id]); else api.toast('Drop a block on a snapshot bank to add all its controls.'); } catch (err) { console.error(err); }
        return;
      }
      try {
        const { items, grab } = parseDrag(mon), p = toWorld(e);
        // On a bank: add the controls to it. Snapshot buttons (kind snap-*) can't go in one, so they land as readouts.
        if (bank && items.some(i => !i.kind)) { enrolInBank(bank, items.filter(i => !i.kind).map(i => i.bind)); return; }
        if (items.length === 1) addMonitorAt(items[0].bind, items[0].label, { x: p.x - 72, y: p.y - 14 }, items[0].kind);
        else addMonitorGroup(items, p, grab);
      } catch (err) { console.error(err); }
      return;
    }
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
    h('button', { class: 'ghost small', title: 'Add a coloured label box to group and annotate gear on this page', onclick: () => addShape() }, '▭ Label box'),
    traceBtn = h('button', { class: `ghost small trace-btn${traceOn ? ' on' : ''}`, title: 'Signal tracing (T): highlight everything upstream and downstream of the selected wire, pin, flag or block', onclick: () => setTrace(!traceOn) }, 'Trace'),
    lockBtn = h('button', { class: 'ghost small trace-btn', title: 'Lock trace (⇧T): keep this path lit while you select and edit other things', onclick: toggleTraceLock }, '🔓 Lock'),
    h('button', { class: 'ghost small', title: 'Undo (⌘Z)', onclick: () => onKey({ type: 'keydown', key: 'z', metaKey: true, preventDefault() {}, target: document.body }) }, 'Undo'),
    h('button', { class: 'ghost small', title: 'Redo (⇧⌘Z)', onclick: () => onKey({ type: 'keydown', key: 'z', metaKey: true, shiftKey: true, preventDefault() {}, target: document.body }) }, 'Redo'));
  pagesEl = h('div', { class: 'schem-pages' });
  const pv = pageViews()[curPage()]; if (pv) Object.assign(view, pv);
  wrapEl.append(svgEl, monLayer, tools, pagesEl);
  const center = h('div', { class: 'col fill', style: { position: 'relative', overflow: 'hidden' } }, wrapEl);

  propsEl = h('div', { class: 'col right', style: { width: '340px' } });
  main.append(lib, center, propsEl);
  const firstTime = !localStorage.getItem('cc-schematic-view');
  draw(); drawProps(); drawFloats(); paintLockBtn();
  if (firstTime) requestAnimationFrame(fit);
}

// Called when live data changes (after a deploy): refresh status dots and pins.
export function refreshSchematic() { if (vpEl && api?.tab() === 'schematic') { draw(); drawProps(); drawFloats(); } }
