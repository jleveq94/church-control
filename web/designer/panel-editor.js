// Panel (UCI) builder: pages of touch-panel elements for iPads, browsers and Crestron screens.
//
// Build a page by dragging from the left: an element type from "Elements", or anything from
// "From the design": a single control becomes the element that suits it, and a whole block
// becomes a ready-made group (strips, buttons, meters). Drop a control on an element to rebind it.
import { renderElement, addressesFor, ELEMENT_TYPES } from '/shared/render.js';
import { DSP_KINDS } from '/shared/dsp-schema.js';
import { CAT, LOGIC_LABELS, catOf, controlsOf, designComponents, typeGlyph, typeWord } from './catalog.js';
import { elementsForControl, elementsForComponent } from './uci-build.js';
import { openPicker, closePicker } from './picker.js';

export const PANEL_SIZES = [
  { label: 'Crestron TSW-1060 / TSW-1070 (1280 × 800)', w: 1280, h: 800 },
  { label: 'iPad Air / iPad 11" landscape (1180 × 820)', w: 1180, h: 820 },
  { label: 'iPad Pro 13" landscape (1376 × 1032)', w: 1376, h: 1032 },
  { label: 'iPad mini landscape (1133 × 744)', w: 1133, h: 744 },
  { label: 'Crestron TS-1070 (1920 × 1200)', w: 1920, h: 1200 },
  { label: 'iPad portrait (820 × 1180)', w: 820, h: 1180 },
  { label: 'Phone portrait (390 × 844)', w: 390, h: 844 },
];
const ELEMENT_GLYPHS = { button: '▭', fader: '⇕', meter: '▮', value: '#', led: '●', label: 'T', nav: '↦', snapshot: '★' };
const DRAG_TYPE = 'application/x-cc-ui';
const SNAP = 8, GUIDE = 6;

let api = null;
let selPanel = null, selPage = null, preview = false;
let sel = new Set();                 // selected element ids
let canvasNodes = [];
let clipboard = null;
const undo = [], redo = [];
let browserQuery = '';
const browserOpen = new Set();
let wrapEl = null, propsEl = null, canvasEl = null, scale = 1;

const uid = () => Math.random().toString(36).slice(2, 9);
const snap = v => Math.round(v / SNAP) * SNAP;
export function panelCanvasNodes() { return canvasNodes; }

function panelDef() { return api.design.panels.find(p => p.id === selPanel); }
function pageDef() { return panelDef()?.pages.find(p => p.id === selPage); }
function selected() { return (pageDef()?.elements || []).filter(e => sel.has(e.id)); }

// ---------- undo ----------
function pushUndo() { undo.push(JSON.stringify(api.design.panels)); if (undo.length > 100) undo.shift(); redo.length = 0; }
function restore(json) {
  api.design.panels.splice(0, Infinity, ...JSON.parse(json));
  const ids = new Set((pageDef()?.elements || []).map(e => e.id));
  sel = new Set([...sel].filter(id => ids.has(id)));
  api.markDirty(); api.render();
}
function doUndo() { if (!undo.length) return; redo.push(JSON.stringify(api.design.panels)); restore(undo.pop()); }
function doRedo() { if (!redo.length) return; undo.push(JSON.stringify(api.design.panels)); restore(redo.pop()); }

// ---------- panels and pages ----------
function newPanel() {
  const size = PANEL_SIZES[0];
  const p = { id: `panel-${uid()}`, name: `Panel ${api.design.panels.length + 1}`, width: size.w, height: size.h, background: '#0d0f13', pages: [{ id: uid(), name: 'Home', elements: [] }] };
  api.design.panels.push(p);
  selPanel = p.id; selPage = p.pages[0].id; sel.clear();
  api.markDirty();
  return p;
}

// ---------- the design browser's data ----------
function compTypeLabel(c) {
  if (c.type.startsWith('dsp-')) return DSP_KINDS[c.type.slice(4)]?.label || c.type;
  if (c.type === 'logic') return LOGIC_LABELS[c.obj.config?.kind] || 'Logic';
  if (c.type === 'station') return 'Panel station';
  if (c.type === 'core') return 'This Mac mini';
  return api.drivers.find(d => d.type === c.type)?.label || c.type;
}
function findComp(id) { return designComponents(api.design).find(c => c.id === id); }
function controlMeta(addr) {
  if (!addr) return null;
  const i = addr.indexOf('.');
  return controlsOf(api.design, api.live, addr.slice(0, i)).find(k => k.name === addr.slice(i + 1)) || null;
}

// ---------- placing new elements ----------
function overlaps(a, list, pad = 8) { return list.some(b => a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y); }
// First spot on the page where a w×h block fits without covering anything.
function freeSpot(w, h) {
  const p = panelDef(), els = pageDef()?.elements || [];
  for (let y = 24; y + h <= p.height - 8; y += 16) for (let x = 24; x + w <= p.width - 8; x += 16) if (!overlaps({ x, y, w, h }, els)) return { x, y };
  return { x: 24, y: 24 };
}
// Put a group on the page with its top-left at (x, y), inside the page, and select it.
function insertGroup(g, x, y, { noUndo = false } = {}) {
  const p = panelDef(), page = pageDef();
  if (!g?.elements?.length) return [];
  if (!noUndo) pushUndo();
  const ox = Math.max(0, Math.min(p.width - g.w, snap(x))), oy = Math.max(0, Math.min(p.height - g.h, snap(y)));
  const fresh = g.elements.map(e => ({ ...structuredClone(e), id: uid(), x: e.x + ox, y: e.y + oy }));
  page.elements.push(...fresh);
  sel = new Set(fresh.map(e => e.id));
  api.markDirty();
  if (g.h > p.height || g.w > p.width) api.toast('That group is bigger than the screen: some of it hangs off the edge. Make the panel larger, or move things to another page.', true, 6000);
  return fresh;
}
function groupFor(data) {
  const p = panelDef(), maxW = p.width - 48, maxH = p.height - 48;
  if (data.kind === 'element') {
    const def = ELEMENT_TYPES[data.type];
    const el = { type: data.type, x: 0, y: 0, w: Math.min(def.w, p.width), h: Math.min(def.h, p.height), bind: '', style: {}, ...structuredClone(def.defaults) };
    if (data.type === 'nav') { el.page = p.pages[0]?.name || ''; el.label = el.page || 'Page'; }
    return { w: el.w, h: el.h, elements: [el] };
  }
  const comp = findComp(data.comp);
  if (!comp) return null;
  const ctrls = controlsOf(api.design, api.live, comp.id);
  if (data.kind === 'control') {
    const k = ctrls.find(x => x.name === data.name);
    return k ? elementsForControl(comp.id, comp.label || comp.id, k) : null;
  }
  if (!ctrls.length) { api.toast(`${comp.id} has no controls yet. Save to Core & Run, then try again.`, true); return null; }
  const g = elementsForComponent(comp, ctrls, maxW, maxH);
  if (g.note) api.toast(g.note);
  return g;
}
function addAtFreeSpot(data) {
  if (!pageDef()) return;
  const g = groupFor(data); if (!g) return;
  const at = freeSpot(Math.min(g.w, panelDef().width - 32), Math.min(g.h, panelDef().height - 32));
  insertGroup(g, at.x, at.y); paint();
}

// Called from the schematic: put a block's controls on a panel page, then show it.
export function addComponentToPanel(theApi, compId, target = {}) {
  api = theApi;
  if (!findComp(compId)) return;
  const prevPanel = selPanel, prevPage = selPage;
  pushUndo();   // one undo step takes back the new panel too
  if (!target.panel) newPanel();
  else { selPanel = target.panel; selPage = target.page || panelDef()?.pages[0]?.id; }
  const g = pageDef() && groupFor({ kind: 'comp', comp: compId });
  if (!g) { undo.pop(); if (!target.panel) { api.design.panels.pop(); selPanel = prevPanel; selPage = prevPage; } return; }
  const at = freeSpot(Math.min(g.w, panelDef().width - 32), Math.min(g.h, panelDef().height - 32));
  insertGroup(g, at.x, at.y, { noUndo: true });
  browserOpen.add(compId);
  api.setTab('panels');
  api.toast(`Added ${compId} to ${panelDef().name} › ${pageDef().name}. ⌘Z undoes it.`);
}

// ---------- layout ----------
export function renderPanels(main, theApi) {
  api = theApi;
  const d = api.design;
  if (!panelDef()) { selPanel = d.panels[0]?.id || null; selPage = d.panels[0]?.pages[0]?.id || null; sel.clear(); }
  const p = panelDef();
  if (p && !pageDef()) { selPage = p.pages[0]?.id; sel.clear(); }
  const { h } = api;

  // left: panels, pages, elements, the design
  const left = h('div', { class: 'col left', style: { width: '290px', display: 'flex', flexDirection: 'column' } });
  const top = h('div', { class: 'pad', style: { paddingBottom: '4px' } });
  const panelSel = h('select', { onchange: e => { if (e.target.value === '+') { newPanel(); } else { selPanel = e.target.value; selPage = panelDef()?.pages[0]?.id; sel.clear(); } api.render(); } },
    d.panels.map(x => h('option', { value: x.id, selected: x.id === selPanel }, `${x.name}  (${x.width}×${x.height})`)), h('option', { value: '+' }, '+ New panel…'));
  top.append(h('h2', {}, 'Panel'), d.panels.length ? panelSel : h('button', { class: 'primary', onclick: () => { newPanel(); api.render(); } }, 'Create a panel'));
  left.append(top);
  if (p) {
    const pg = h('div', { class: 'pad', style: { paddingTop: '6px', paddingBottom: '4px' } });
    const tabs = h('div', { class: 'page-tabs' });
    p.pages.forEach((x, i) => {
      const t = h('div', { class: `page-tab${x.id === selPage ? ' sel' : ''}`, draggable: true, title: 'Click to open · drag to reorder · double-click to rename',
        onclick: e => {
          if (e.detail >= 2) { const n = prompt('Page name', x.name); if (n && n.trim() && n.trim() !== x.name) { pushUndo(); renamePage(p, x, n.trim()); api.render(); } return; }
          if (x.id !== selPage) { selPage = x.id; sel.clear(); api.render(); }
        },
        ondragstart: e => { e.dataTransfer.setData('application/x-cc-page', String(i)); },
        ondragover: e => { if (e.dataTransfer.types.includes('application/x-cc-page')) e.preventDefault(); },
        ondrop: e => { const from = Number(e.dataTransfer.getData('application/x-cc-page')); if (Number.isFinite(from) && from !== i) { pushUndo(); p.pages.splice(i, 0, p.pages.splice(from, 1)[0]); api.markDirty(); api.render(); } } }, x.name);
      tabs.append(t);
    });
    tabs.append(h('div', { class: 'page-tab add', title: 'Add a page', onclick: () => { pushUndo(); const np = { id: uid(), name: `Page ${p.pages.length + 1}`, elements: [] }; p.pages.push(np); selPage = np.id; sel.clear(); api.markDirty(); api.render(); } }, '+'));
    pg.append(h('h3', { style: { marginTop: '6px' } }, 'Pages'), tabs);
    left.append(pg);
    left.append(elementPalette(), designBrowser());
  }

  // center: toolbar + canvas
  const center = h('div', { class: 'col fill', style: { display: 'flex', flexDirection: 'column' } });
  if (!p) {
    center.append(h('div', { class: 'pad' }, h('p', {}, 'No panels yet. A panel is a touch screen layout: pages of buttons, faders and meters. Build one by dragging controls from your design onto it.'), h('button', { class: 'primary', onclick: () => { newPanel(); api.render(); } }, 'Create a panel')));
    main.append(left, center);
    return;
  }
  const station = d.stations.find(s => s.panelId === p.id);
  center.append(h('div', { class: 'toolbar' },
    h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: preview, onchange: e => { preview = e.target.checked; sel.clear(); paint(); } }), ' Live test'),
    h('span', { class: 'muted', style: { fontSize: '13px' } }, preview ? 'Buttons and faders control the real system.' : 'Drag controls from the left onto the page. Drop one on an element to rebind it.'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'ghost small', title: 'Undo (⌘Z)', onclick: doUndo }, 'Undo'),
    h('button', { class: 'ghost small', title: 'Redo (⇧⌘Z)', onclick: doRedo }, 'Redo'),
    h('a', { href: `/uci/${encodeURIComponent(p.id)}`, target: '_blank', style: { marginLeft: '8px' } }, 'Open panel ↗'),
    station ? h('a', { href: `/p/${encodeURIComponent(station.id)}`, target: '_blank', style: { marginLeft: '10px' } }, `Station: ${station.id} ↗`) : null));
  wrapEl = h('div', { class: 'canvas-wrap' });
  center.append(wrapEl);
  canvasDrop(wrapEl);
  propsEl = h('div', { class: 'col right' });
  main.append(left, center, propsEl);
  requestAnimationFrame(paint);
}

function renamePage(p, page, name) {
  const old = page.name;
  page.name = name;
  for (const pg of p.pages) for (const e of pg.elements) if (e.type === 'nav' && e.page === old) { e.page = name; if (e.label === old) e.label = name; }
  for (const s of api.design.stations) if (s.panelId === p.id && s.idlePage === old) s.idlePage = name;
  api.markDirty();
}

// Redraw the canvas and the properties (selection changes, edits).
function paint() { drawCanvas(); drawProps(); }

// ---------- left: elements palette ----------
function elementPalette() {
  const { h } = api;
  const box = h('div', { class: 'pad', style: { paddingTop: '6px', paddingBottom: '4px' } }, h('h3', { style: { marginTop: '6px' } }, 'Elements'));
  const grid = h('div', { class: 'el-grid' });
  for (const [type, def] of Object.entries(ELEMENT_TYPES)) {
    grid.append(h('div', { class: 'el-tile', draggable: true, title: `Drag onto the page, or click to add ${def.label.toLowerCase()}`,
      ondragstart: e => dragData(e, { kind: 'element', type }),
      onclick: () => addAtFreeSpot({ kind: 'element', type }) }, h('span', { class: 'el-glyph' }, ELEMENT_GLYPHS[type] || '▭'), def.label));
  }
  box.append(grid);
  return box;
}
function dragData(e, data) { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(data)); e.dataTransfer.effectAllowed = 'copy'; currentDrag = data; }
let currentDrag = null;
addEventListener('dragend', () => { currentDrag = null; });

// ---------- left: the design's components and controls ----------
function designBrowser() {
  const { h } = api;
  const box = h('div', { class: 'pad', style: { paddingTop: '6px', flex: 1, display: 'flex', flexDirection: 'column', minHeight: '240px' } });
  const search = h('input', { placeholder: 'Search blocks and controls…', value: browserQuery, oninput: e => { browserQuery = e.target.value; paintList(); } });
  const list = h('div', { class: 'cb-list' });
  box.append(h('h3', { style: { marginTop: '6px' } }, 'From the design'),
    h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '6px' } }, 'Drag a block for a ready-made group, or open it and drag one control. Double-click to add.'),
    search, list);
  const paintList = () => {
    list.innerHTML = '';
    const words = browserQuery.toLowerCase().split(/\s+/).filter(Boolean);
    const m = s => words.every(w => s.toLowerCase().includes(w));
    let any = false;
    for (const c of designComponents(api.design)) {
      const ctrls = controlsOf(api.design, api.live, c.id);
      const tl = compTypeLabel(c);
      const compHit = !words.length || m(`${c.id} ${c.label} ${tl}`);
      const shownCtrls = compHit ? ctrls : ctrls.filter(k => m(`${c.id}.${k.name} ${k.label || ''}`));
      if (!compHit && !shownCtrls.length) continue;
      any = true;
      const open = (words.length && !compHit) || browserOpen.has(c.id);
      const head = h('div', { class: 'cb-comp', draggable: true, title: `Drag onto the page for ${c.id}'s controls as a group`,
        ondragstart: e => dragData(e, { kind: 'comp', comp: c.id }),
        onclick: e => {
          if (e.detail === 2) { open ? browserOpen.delete(c.id) : browserOpen.add(c.id); addAtFreeSpot({ kind: 'comp', comp: c.id }); paintList(); return; }
          if (e.detail > 2) return;
          open ? browserOpen.delete(c.id) : browserOpen.add(c.id); paintList();
        } },
        h('span', { class: `lib-chev${open ? ' open' : ''}` }, '▸'),
        h('span', { class: 'lib-swatch', style: { background: CAT[catOf(c.type)].color } }),
        h('span', { class: 'cb-name' }, c.id),
        h('span', { class: 'cb-sub' }, c.label && c.label !== c.id ? c.label : tl),
        h('span', { class: 'lib-count' }, String(ctrls.length)));
      list.append(head);
      if (!open) continue;
      const body = h('div', { class: 'cb-body' });
      if (!ctrls.length) body.append(h('div', { class: 'muted', style: { fontSize: '12px', padding: '4px 6px' } }, 'Save to Core & Run to list its controls.'));
      for (const k of shownCtrls.slice(0, 300)) {
        body.append(h('div', { class: 'cb-ctrl', draggable: true, title: `${c.id}.${k.name} · ${typeWord(k)}. Drag onto the page, or onto an element to rebind it.`,
          ondragstart: e => dragData(e, { kind: 'control', comp: c.id, name: k.name }),
          ondblclick: () => addAtFreeSpot({ kind: 'control', comp: c.id, name: k.name }) },
          h('span', { class: 'cb-glyph' }, typeGlyph(k)), h('span', { class: 'cb-name' }, k.name), h('span', { class: 'cb-sub' }, typeWord(k))));
      }
      if (shownCtrls.length > 300) body.append(h('div', { class: 'muted', style: { fontSize: '12px', padding: '4px 6px' } }, `${shownCtrls.length - 300} more: search to narrow down.`));
      list.append(body);
    }
    if (!any) list.append(h('div', { class: 'muted', style: { fontSize: '12px', padding: '6px' } }, 'Nothing matches.'));
  };
  paintList();
  return box;
}

// ---------- canvas ----------
function toCanvas(e) { const r = canvasEl.getBoundingClientRect(); return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }; }
function elementAt(e) {
  const n = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.cc-el');
  return n && canvasEl?.contains(n) ? pageDef()?.elements.find(x => x.id === n.dataset.id) : null;
}
const bindable = el => el && !['label', 'nav', 'snapshot'].includes(el.type);

function canvasDrop(wrap) {
  const hint = api.h('div', { class: 'drop-hint' });
  const clear = () => { canvasEl?.querySelectorAll('.drop-rebind').forEach(x => x.classList.remove('drop-rebind')); hint.remove(); };
  wrap.addEventListener('dragover', e => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE) || preview || !canvasEl) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    clear();
    const target = currentDrag?.kind === 'control' ? elementAt(e) : null;
    if (bindable(target)) {
      canvasEl.querySelector(`[data-id="${target.id}"]`)?.classList.add('drop-rebind');
      hint.textContent = `Bind to ${currentDrag.comp}.${currentDrag.name}`;
      Object.assign(hint.style, { left: `${e.clientX + 14}px`, top: `${e.clientY + 10}px` });
      document.body.append(hint);
    }
  });
  wrap.addEventListener('dragleave', e => { if (!wrap.contains(e.relatedTarget)) clear(); });
  wrap.addEventListener('drop', e => {
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    clear();
    if (!raw || preview || !canvasEl) return;
    e.preventDefault();
    const data = JSON.parse(raw), pt = toCanvas(e);
    const target = data.kind === 'control' ? elementAt(e) : null;
    if (bindable(target)) {
      pushUndo();
      target.bind = `${data.comp}.${data.name}`;
      sel = new Set([target.id]); api.markDirty(); paint();
      api.toast(`${target.label || ELEMENT_TYPES[target.type].label} now controls ${target.bind}.`);
      return;
    }
    const g = groupFor(data); if (!g) return;
    // single elements land centered on the pointer; groups hang from it
    const x = g.elements.length === 1 ? pt.x - g.w / 2 : pt.x - 20, y = g.elements.length === 1 ? pt.y - g.h / 2 : pt.y - 20;
    insertGroup(g, x, y); paint();
  });
}

function drawCanvas() {
  const p = panelDef(), page = pageDef();
  if (!p || !page || !wrapEl) return;
  const { h } = api;
  const availW = Math.max(200, wrapEl.clientWidth - 48), availH = Math.max(320, wrapEl.clientHeight - 48);
  scale = Math.max(0.35, Math.min(1, availW / p.width, availH / p.height));
  const outer = h('div', { style: { width: `${p.width * scale}px`, height: `${p.height * scale}px`, flex: 'none', position: 'relative' } });
  canvasEl = h('div', { class: `canvas${preview ? '' : ' editing'}`, style: { width: `${p.width}px`, height: `${p.height}px`, transform: `scale(${scale})`, transformOrigin: '0 0', background: page.background || p.background || '#0d0f13' } });
  outer.append(canvasEl);
  wrapEl.innerHTML = '';
  wrapEl.append(outer);
  canvasNodes = [];
  const ctx = {
    interactive: preview,
    send: msg => api.send(msg),
    navigate: name => { const t = p.pages.find(x => x.name === name); if (t) { selPage = t.id; api.render(); } },
    currentPage: () => page.name,
  };
  for (const el of page.elements) {
    const n = renderElement(el, ctx);
    n.cc_addrs = addressesFor(el);
    n.cc_addrs.forEach(a => api.values[a] && n.cc_update(a, api.values[a]));
    if (!preview) {
      n.addEventListener('pointerdown', e => onElementDown(e, el));
      n.addEventListener('contextmenu', e => onElementMenu(e, el));
      if (bindable(el) && !el.bind) n.classList.add('unbound');
    }
    if (sel.has(el.id) && !preview) {
      n.classList.add('sel');
      if (sel.size === 1) n.append(resizeHandle(n, el, p));
    }
    canvasEl.append(n);
    canvasNodes.push(n);
  }
  if (!preview) {
    canvasEl.addEventListener('pointerdown', onCanvasDown);
    if (!page.elements.length) canvasEl.append(h('div', { class: 'canvas-empty' }, 'Drag controls or blocks from "From the design" on the left, or elements from "Elements".'));
  }
}

function onCanvasDown(e) {
  if (e.target !== canvasEl && !e.target.classList.contains('canvas-empty')) return;
  closePicker();
  const keep = e.shiftKey || e.metaKey ? new Set(sel) : new Set();
  const p0 = toCanvas(e);
  const box = api.h('div', { class: 'ui-marquee' });
  canvasEl.append(box);
  canvasEl.setPointerCapture(e.pointerId);
  let moved = false;
  const move = ev => {
    const p1 = toCanvas(ev);
    const r = { x: Math.min(p0.x, p1.x), y: Math.min(p0.y, p1.y), w: Math.abs(p1.x - p0.x), h: Math.abs(p1.y - p0.y) };
    if (r.w + r.h > 4) moved = true;
    Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    sel = new Set(keep);
    for (const el of pageDef().elements) if (el.x < r.x + r.w && el.x + el.w > r.x && el.y < r.y + r.h && el.y + el.h > r.y) sel.add(el.id);
    canvasEl.querySelectorAll('.cc-el').forEach(n => n.classList.toggle('sel', sel.has(n.dataset.id)));
  };
  const up = () => { canvasEl.removeEventListener('pointermove', move); canvasEl.removeEventListener('pointerup', up); box.remove(); if (!moved) sel = keep; paint(); };
  canvasEl.addEventListener('pointermove', move);
  canvasEl.addEventListener('pointerup', up);
}

// Drag selected elements, snapping to other elements' edges and centers (with guide lines), else to the grid.
function onElementDown(e, el) {
  if (e.button !== 0 || e.target.classList.contains('handle')) return;
  e.preventDefault(); e.stopPropagation();
  closePicker();
  if (e.shiftKey || e.metaKey) { sel.has(el.id) ? sel.delete(el.id) : sel.add(el.id); paint(); return; }
  // double-click (the canvas redraws between clicks, so the browser's dblclick can't be relied on)
  const now = Date.now();
  if (lastDown && lastDown.id === el.id && now - lastDown.t < 400 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 6) {
    lastDown = null;
    if (bindable(el)) { sel = new Set([el.id]); paint(); bindPicker(el, e.clientX, e.clientY); }
    return;
  }
  lastDown = { id: el.id, t: now, x: e.clientX, y: e.clientY };
  const wasSelected = sel.has(el.id);
  if (!wasSelected) sel = new Set([el.id]);
  canvasEl.querySelectorAll('.cc-el').forEach(n => n.classList.toggle('sel', sel.has(n.dataset.id)));
  const p = panelDef(), page = pageDef();
  const moving = page.elements.filter(x => sel.has(x.id));
  const others = page.elements.filter(x => !sel.has(x.id));
  const starts = moving.map(x => ({ el: x, x: x.x, y: x.y, node: canvasEl.querySelector(`[data-id="${x.id}"]`) }));
  const bb = { x: Math.min(...moving.map(x => x.x)), y: Math.min(...moving.map(x => x.y)) };
  bb.w = Math.max(...moving.map(x => x.x + x.w)) - bb.x; bb.h = Math.max(...moving.map(x => x.y + x.h)) - bb.y;
  const xs = [0, p.width / 2, p.width, ...others.flatMap(o => [o.x, o.x + o.w / 2, o.x + o.w])];
  const ys = [0, p.height / 2, p.height, ...others.flatMap(o => [o.y, o.y + o.h / 2, o.y + o.h])];
  const before = JSON.stringify(api.design.panels);
  const sx = e.clientX, sy = e.clientY;
  let moved = false;
  const gx = api.h('div', { class: 'guide v' }), gy = api.h('div', { class: 'guide h' });
  const snapAxis = (pos, size, lines, free) => {
    if (free) return { v: Math.round(pos), line: null };
    let best = null;
    for (const [off, kind] of [[0, 0], [size / 2, 1], [size, 2]]) for (const L of lines) { const d = L - (pos + off); if (Math.abs(d) <= GUIDE / scale && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, L }; }
    return best ? { v: pos + best.d, line: best.L } : { v: snap(pos), line: null };
  };
  node(el).setPointerCapture(e.pointerId);
  const move = ev => {
    const dx = (ev.clientX - sx) / scale, dy = (ev.clientY - sy) / scale;
    if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    moved = true;
    const free = ev.altKey;
    const ax = snapAxis(bb.x + dx, bb.w, xs, free), ay = snapAxis(bb.y + dy, bb.h, ys, free);
    const nx = Math.max(0, Math.min(p.width - bb.w, ax.v)), ny = Math.max(0, Math.min(p.height - bb.h, ay.v));
    for (const s of starts) { s.el.x = Math.round(s.x + nx - bb.x); s.el.y = Math.round(s.y + ny - bb.y); if (s.node) { s.node.style.left = `${s.el.x}px`; s.node.style.top = `${s.el.y}px`; } }
    if (ax.line != null) { gx.style.left = `${ax.line}px`; canvasEl.append(gx); } else gx.remove();
    if (ay.line != null) { gy.style.top = `${ay.line}px`; canvasEl.append(gy); } else gy.remove();
  };
  const up = () => {
    const n = node(el);
    n.removeEventListener('pointermove', move); n.removeEventListener('pointerup', up); n.removeEventListener('pointercancel', up);
    gx.remove(); gy.remove();
    if (moved) { undo.push(before); redo.length = 0; api.markDirty(); }
    else if (wasSelected && sel.size > 1) sel = new Set([el.id]);
    paint();
  };
  const n = node(el);
  n.addEventListener('pointermove', move); n.addEventListener('pointerup', up); n.addEventListener('pointercancel', up);
}
let lastDown = null;
const node = el => canvasEl.querySelector(`[data-id="${el.id}"]`);

function resizeHandle(n, el, p) {
  const hd = api.h('div', { class: 'handle' });
  hd.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, ow = el.w, oh = el.h;
    const before = JSON.stringify(api.design.panels);
    hd.setPointerCapture(e.pointerId);
    const move = ev => {
      el.w = Math.max(16, Math.min(p.width - el.x, ev.altKey ? Math.round(ow + (ev.clientX - sx) / scale) : snap(ow + (ev.clientX - sx) / scale)));
      el.h = Math.max(16, Math.min(p.height - el.y, ev.altKey ? Math.round(oh + (ev.clientY - sy) / scale) : snap(oh + (ev.clientY - sy) / scale)));
      n.style.width = `${el.w}px`; n.style.height = `${el.h}px`;
    };
    const up = () => { hd.removeEventListener('pointermove', move); hd.removeEventListener('pointerup', up); undo.push(before); redo.length = 0; api.markDirty(); paint(); };
    hd.addEventListener('pointermove', move);
    hd.addEventListener('pointerup', up);
  });
  return hd;
}

// ---------- menus ----------
function onElementMenu(e, el) {
  e.preventDefault(); e.stopPropagation();
  if (!sel.has(el.id)) { sel = new Set([el.id]); paint(); }
  const n = sel.size;
  const items = [
    n === 1 && bindable(el) ? { label: el.bind ? `Change control (${el.bind})…` : 'Choose its control…', key: 'dbl-click', value: () => setTimeout(() => bindPicker(el, e.clientX, e.clientY), 0) } : null,
    { label: n > 1 ? `Duplicate ${n}` : 'Duplicate', key: '⌘D', value: duplicateSel },
    { label: 'Copy', key: '⌘C', value: copySel },
    { label: 'Bring to front', value: () => reorder(true) },
    { label: 'Send to back', value: () => reorder(false) },
    { label: n > 1 ? `Delete ${n}` : 'Delete', key: '⌫', value: deleteSel },
  ].filter(Boolean);
  openPicker({ x: e.clientX, y: e.clientY, title: n > 1 ? `${n} elements` : (el.label || ELEMENT_TYPES[el.type]?.label), search: false, items, onPick: it => it.value() });
}
function allControlItems() {
  const out = [];
  for (const c of designComponents(api.design)) for (const k of controlsOf(api.design, api.live, c.id)) out.push({ label: `${c.id}.${k.name}`, sub: typeWord(k), glyph: typeGlyph(k), group: c.id, value: `${c.id}.${k.name}` });
  return out;
}
function bindPicker(el, x, y) {
  openPicker({ x, y, title: `What should this ${ELEMENT_TYPES[el.type].label.toLowerCase()} control?`, placeholder: 'Search: pulpit mute, relay, main gain…', items: allControlItems(),
    onPick: it => { pushUndo(); el.bind = it.value; api.markDirty(); paint(); } });
}

// ---------- editing commands ----------
function deleteSel() { const page = pageDef(); if (!page || !sel.size) return; pushUndo(); page.elements = page.elements.filter(x => !sel.has(x.id)); sel.clear(); api.markDirty(); paint(); }
function copySel() { const s = selected(); if (!s.length) return; clipboard = structuredClone(s); api.toast(`Copied ${s.length} element${s.length > 1 ? 's' : ''}. ⌘V pastes, on any page or panel.`); }
function pasteClip() {
  const page = pageDef(), p = panelDef();
  if (!clipboard?.length || !page) return;
  const sameSpot = clipboard.every(c => page.elements.some(e => e.x === c.x && e.y === c.y && e.type === c.type));
  const off = sameSpot ? 16 : 0;
  pushUndo();
  const fresh = clipboard.map(c => ({ ...structuredClone(c), id: uid(), x: Math.min(p.width - c.w, c.x + off), y: Math.min(p.height - c.h, c.y + off) }));
  page.elements.push(...fresh);
  clipboard = clipboard.map(c => ({ ...c, x: c.x + off, y: c.y + off }));
  sel = new Set(fresh.map(e => e.id));
  api.markDirty(); paint();
}
function duplicateSel() { const keep = clipboard; copySelQuiet(); pasteClip(); clipboard = keep; }
function copySelQuiet() { clipboard = structuredClone(selected()); }
function reorder(front) {
  const page = pageDef(); pushUndo();
  const s = page.elements.filter(x => sel.has(x.id)), rest = page.elements.filter(x => !sel.has(x.id));
  page.elements = front ? [...rest, ...s] : [...s, ...rest];
  api.markDirty(); paint();
}
function align(how) {
  const s = selected(); if (s.length < 2) return;
  pushUndo();
  const x0 = Math.min(...s.map(e => e.x)), x1 = Math.max(...s.map(e => e.x + e.w)), y0 = Math.min(...s.map(e => e.y)), y1 = Math.max(...s.map(e => e.y + e.h));
  for (const e of s) {
    if (how === 'left') e.x = x0; if (how === 'right') e.x = x1 - e.w; if (how === 'hcenter') e.x = Math.round((x0 + x1 - e.w) / 2);
    if (how === 'top') e.y = y0; if (how === 'bottom') e.y = y1 - e.h; if (how === 'vcenter') e.y = Math.round((y0 + y1 - e.h) / 2);
  }
  if (how === 'hdist' || how === 'vdist') {
    const k = how === 'hdist' ? ['x', 'w'] : ['y', 'h'];
    const sorted = [...s].sort((a, b) => a[k[0]] - b[k[0]]);
    const total = sorted.reduce((n, e) => n + e[k[1]], 0), span = (how === 'hdist' ? x1 - x0 : y1 - y0);
    const gap = (span - total) / (sorted.length - 1);
    let pos = how === 'hdist' ? x0 : y0;
    for (const e of sorted) { e[k[0]] = Math.round(pos); pos += e[k[1]] + gap; }
  }
  if (how === 'samew') { const w = s.find(e => e.id === [...sel][0])?.w || s[0].w; for (const e of s) e.w = w; }
  if (how === 'sameh') { const hh = s.find(e => e.id === [...sel][0])?.h || s[0].h; for (const e of s) e.h = hh; }
  api.markDirty(); paint();
}

document.addEventListener('keydown', e => {
  if (!api || api.tab() !== 'panels' || preview) return;
  const t = document.activeElement;
  if (t && (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName) || t.isContentEditable)) return;
  if (document.querySelector('.picker')) return;
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
  if (mod && k === 'y') { e.preventDefault(); doRedo(); return; }
  if (mod && k === 'v') { e.preventDefault(); pasteClip(); return; }
  if (mod && k === 'a') { e.preventDefault(); sel = new Set((pageDef()?.elements || []).map(x => x.id)); paint(); return; }
  if (!sel.size) return;
  if (mod && k === 'c') { e.preventDefault(); copySel(); return; }
  if (mod && k === 'd') { e.preventDefault(); duplicateSel(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSel(); return; }
  if (e.key === 'Escape') { sel.clear(); paint(); return; }
  const step = e.shiftKey ? 1 : SNAP;
  const dxy = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (dxy) {
    e.preventDefault(); pushUndo();
    const p = panelDef();
    for (const el of selected()) { el.x = Math.max(0, Math.min(p.width - el.w, el.x + dxy[0])); el.y = Math.max(0, Math.min(p.height - el.h, el.y + dxy[1])); }
    api.markDirty(); paint();
  }
});
addEventListener('resize', () => { if (api?.tab() === 'panels') drawCanvas(); });

// ---------- right: properties ----------
function drawProps() {
  if (!propsEl) return;
  propsEl.innerHTML = '';
  const pad = api.h('div', { class: 'pad' });
  propsEl.append(pad);
  pad.append(propsEditor());
}
function propsEditor() {
  const { h, field, text, select, color, check } = api;
  const p = panelDef(), page = pageDef(), d = api.design;
  const box = h('div');
  const rerender = () => paint();
  const s = selected();
  if (!s.length) {
    if (!p) return box;
    box.append(h('h2', {}, 'Panel'), field('Name', text(p, 'name', { after: () => {} })));
    const sizeSel = select({ s: `${p.width}x${p.height}` }, 's', [...PANEL_SIZES.map(z => [`${z.w}x${z.h}`, z.label]), ...(PANEL_SIZES.some(z => p.width === z.w && p.height === z.h) ? [] : [[`${p.width}x${p.height}`, `Custom (${p.width} × ${p.height})`]])]);
    sizeSel.onchange = e => { pushUndo(); const [w, hh] = e.target.value.split('x').map(Number); p.width = w; p.height = hh; api.markDirty(); api.render(); };
    box.append(field('Screen size', sizeSel),
      h('div', { class: 'row' }, field('Width', text(p, 'width', { type: 'number', after: rerender })), field('Height', text(p, 'height', { type: 'number', after: rerender }))),
      field('Background', color(p, 'background', '#0d0f13', rerender)));
    if (page) {
      const nameIn = h('input', { value: page.name, onchange: e => { const v = e.target.value.trim(); if (v && v !== page.name) { pushUndo(); renamePage(p, page, v); api.render(); } } });
      box.append(h('h2', { style: { marginTop: '20px' } }, 'Page'), field('Page name', nameIn, 'Page buttons and stations refer to pages by name; renaming updates them.'),
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h('button', { class: 'ghost small', onclick: () => { pushUndo(); const c = structuredClone(page); c.id = uid(); c.name += ' copy'; c.elements.forEach(x => x.id = uid()); p.pages.push(c); selPage = c.id; sel.clear(); api.markDirty(); api.render(); } }, 'Duplicate page'),
          h('button', { class: 'ghost small', title: 'Adds a row of page buttons for every page, for moving between pages', onclick: () => addNavBar() }, 'Add page buttons'),
          p.pages.length > 1 ? h('button', { class: 'ghost small danger', onclick: () => { if (confirm(`Delete page ${page.name}?`)) { pushUndo(); p.pages = p.pages.filter(x => x !== page); selPage = p.pages[0].id; sel.clear(); api.markDirty(); api.render(); } } }, 'Delete page') : null));
    }
    box.append(h('h3', {}, 'Building a page'), h('table', { class: 't' }, [
      ['Add a control', 'drag it from "From the design"'], ['Add a block\'s controls', 'drag the block itself'], ['Change what an element controls', 'drop a control on it, or double-click it'],
      ['Select several', 'drag a box, or Shift-click'], ['Line things up', 'drag: it snaps to other elements (hold ⌥ to place freely)'], ['Copy / paste / duplicate', '⌘C · ⌘V · ⌘D (pastes on any page)'],
      ['Undo / redo', '⌘Z · ⇧⌘Z'], ['Nudge', 'arrow keys (⇧ = 1 px)'], ['More', 'right-click an element'],
    ].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', { class: 'muted' }, b)))));
    box.append(h('div', { style: { marginTop: '20px' } }, h('button', { class: 'ghost small danger', onclick: () => { if (confirm(`Delete panel ${p.name}?`)) { pushUndo(); d.panels.splice(d.panels.indexOf(p), 1); selPanel = null; sel.clear(); api.markDirty(); api.render(); } } }, 'Delete panel')));
    return box;
  }
  if (s.length > 1) {
    const btn = (label, how, title) => h('button', { class: 'ghost small', title, onclick: () => align(how) }, label);
    box.append(h('h2', {}, `${s.length} elements`),
      h('h3', {}, 'Align'), h('div', { class: 'btn-row' }, btn('⇤ Left', 'left'), btn('↔ Center', 'hcenter'), btn('Right ⇥', 'right')),
      h('div', { class: 'btn-row' }, btn('⤒ Top', 'top'), btn('↕ Middle', 'vcenter'), btn('Bottom ⤓', 'bottom')),
      h('h3', {}, 'Spacing and size'), h('div', { class: 'btn-row' }, btn('Space evenly ↔', 'hdist', 'Even gaps left to right'), btn('Space evenly ↕', 'vdist', 'Even gaps top to bottom')),
      h('div', { class: 'btn-row' }, btn('Same width', 'samew', 'As the first one you selected'), btn('Same height', 'sameh', 'As the first one you selected')));
    const look = { onColor: s[0].style?.onColor || '#2f7df6', offColor: s[0].style?.offColor || '#2a2f3a', textColor: s[0].style?.textColor || '#f2f4f8' };
    const setAll = key => { pushUndo(); for (const e of s) (e.style ||= {})[key] = look[key]; api.markDirty(); drawCanvas(); };
    box.append(h('h3', {}, 'Look (all of them)'),
      h('div', { class: 'row' }, field('On color', color(look, 'onColor', look.onColor, () => setAll('onColor'))), field('Off color', color(look, 'offColor', look.offColor, () => setAll('offColor'))), field('Text', color(look, 'textColor', look.textColor, () => setAll('textColor')))),
      h('div', { style: { display: 'flex', gap: '6px', marginTop: '12px' } }, h('button', { class: 'ghost small', onclick: duplicateSel }, 'Duplicate'), h('button', { class: 'ghost small danger', onclick: deleteSel }, 'Delete')));
    return box;
  }
  const el = s[0];
  el.style ||= {};
  box.append(h('h2', {}, ELEMENT_TYPES[el.type]?.label || el.type));
  if (bindable(el)) {
    const meta = controlMeta(el.bind);
    const bindIn = text(el, 'bind', { list: 'addrList', placeholder: 'Component.control', after: () => drawCanvas() });
    bindIn.setAttribute('list', 'addrList');
    const pickBtn = h('button', { class: 'ghost small', style: { flex: 'none' }, onclick: e => bindPicker(el, e.clientX - 260, e.clientY) }, 'Choose…');
    box.append(field('Controls', h('div', { style: { display: 'flex', gap: '6px' } }, bindIn, pickBtn),
      el.bind ? (meta ? `${typeWord(meta)}${api.values[el.bind] ? ` · now ${api.values[el.bind].s ?? api.values[el.bind].v}` : ''}` : 'Not found in the design. Deploy, or choose another.') : 'Choose a control, or drag one from the left onto this element.'));
  }
  if (!['meter', 'led'].includes(el.type)) box.append(field('Text', text(el, 'label', { after: () => drawCanvas() })));
  if (el.type === 'button') {
    box.append(field('Behavior', select(el, 'mode', [['toggle', 'Toggle (on/off)'], ['momentary', 'Momentary (on while held)'], ['trigger', 'Trigger (fire once)'], ['set', 'Set a value (radio button)'], ['step', 'Step up/down']], rerender)));
    if (el.mode === 'set') box.append(field('Value to set', text(el, 'value', { after: () => drawCanvas() }), 'Lights up while the control equals this value. Several buttons with different values act as radio buttons.'));
    if (el.mode === 'step') box.append(field('Step by', text(el, 'step', { type: 'number' }), 'e.g. 1 or -1 (dB for gain controls)'));
    if ((el.mode || 'toggle') === 'toggle') box.append(field('Light when off', check(el, 'invert', rerender), 'For mute controls: the button lights when the sound is ON (mute = false).'));
    box.append(field('Show value', check(el, 'showValue', rerender)));
  }
  if (el.type === 'fader' || el.type === 'meter') box.append(field('Orientation', select(el, 'orientation', [['vertical', 'Vertical'], ['horizontal', 'Horizontal']], () => { pushUndo(); [el.w, el.h] = [el.h, el.w]; paint(); })));
  if (el.type === 'nav') box.append(field('Go to page', select(el, 'page', p.pages.map(x => x.name), rerender)));
  if (el.type === 'snapshot') {
    box.append(field('Snapshot bank', select(el, 'bank', ['', ...d.components.filter(c => c.type === 'snapshot-bank').map(c => c.id)], rerender)),
      field('Snapshot number', text(el, 'index', { type: 'number', min: 1, max: 24, after: () => drawCanvas() })),
      field('Hold 2 s to save', check(el, 'allowSave')));
  }
  box.append(h('h3', {}, 'Look'),
    h('div', { class: 'row' }, field('On color', color(el.style, 'onColor', '#2f7df6', () => drawCanvas())), field('Off color', color(el.style, 'offColor', '#2a2f3a', () => drawCanvas()))),
    h('div', { class: 'row' }, field('Text color', color(el.style, 'textColor', '#f2f4f8', () => drawCanvas())), field('Text size', text(el.style, 'fontSize', { type: 'number', placeholder: el.type === 'label' ? '22' : '18', after: () => drawCanvas() }))),
    h('div', { class: 'row' }, field('Corner radius', text(el.style, 'radius', { type: 'number', placeholder: '12', after: () => drawCanvas() })), el.type === 'label' ? field('Align', select(el.style, 'align', ['center', 'left', 'right'], rerender)) : h('div')),
    h('h3', {}, 'Position'),
    h('div', { class: 'row' }, field('X', text(el, 'x', { type: 'number', after: () => drawCanvas() })), field('Y', text(el, 'y', { type: 'number', after: () => drawCanvas() }))),
    h('div', { class: 'row' }, field('W', text(el, 'w', { type: 'number', after: () => drawCanvas() })), field('H', text(el, 'h', { type: 'number', after: () => drawCanvas() }))),
    h('div', { style: { display: 'flex', gap: '6px' } }, h('button', { class: 'ghost small', onclick: duplicateSel }, 'Duplicate'), h('button', { class: 'ghost small danger', onclick: deleteSel }, 'Delete')));
  return box;
}

// A row of page buttons across the top right, one per page.
function addNavBar() {
  const p = panelDef();
  const w = 120, gap = 8, total = p.pages.length * (w + gap) - gap;
  const g = { w: total, h: 56, elements: p.pages.map((pg, i) => ({ type: 'nav', x: i * (w + gap), y: 0, w, h: 56, bind: '', style: {}, label: pg.name, page: pg.name })) };
  const page = pageDef();
  const hasBar = page.elements.some(e => e.type === 'nav');
  insertGroup(g, p.width - total - 24, hasBar ? freeSpot(total, 56).y : 24);
  paint();
}
