// Dragging controls out of a block's control panel, Q-SYS style. Every widget marks itself with
// data-ctl="<control name>"; this file does the rest, the same way for every block: drag one control by
// its grip (or by itself, if clicking it does nothing), or pick several with
// ⌘/Ctrl-click, a box drawn on the panel's background or ⌘A, and drag them out together.
import { h } from './dsp-editors.js';
import { MAX_GROUP } from './readout-model.js';

export const MIME = 'application/x-cc-monitor';
// What's being dragged right now. A browser won't show the payload until the drop, and a snapshot bank
// needs to know sooner whether to light up.
export const dragging = { items: null };
export function parseDrag(json) {
  const p = JSON.parse(json);
  return { items: Array.isArray(p.items) ? p.items : [p], grab: p.grab || 0 };
}

const mac = /Mac|iP(hone|ad)/.test(navigator.platform);
export const PICK = mac ? '⌘-click' : 'Ctrl-click';

// A control's own rectangle, leaving out other controls drawn inside it (a fader holds its mute).
function rectOf(el) {
  const kids = [...el.children].filter(k => !k.matches('[data-ctl], .mon-grip') && k.getBoundingClientRect().width);
  if (!el.querySelector('[data-ctl]') || !kids.length) return el.getBoundingClientRect();
  const rs = kids.map(k => k.getBoundingClientRect());
  const left = Math.min(...rs.map(r => r.left)), top = Math.min(...rs.map(r => r.top));
  return { left, top, width: Math.max(...rs.map(r => r.right)) - left, height: Math.max(...rs.map(r => r.bottom)) - top };
}

// opts: { id, sel: Set of picked names (kept by the caller, so it survives a redraw), offline,
//         labelOf(name), onAdd(items) }. Returns { bar, selectAll, clear }.
export function enableDragOut(body, { id, sel, offline, labelOf, onAdd, onPick }) {
  const bar = h('div', { class: 'cc-float-foot' });
  const all = () => [...body.querySelectorAll('[data-ctl]')].filter(el => el.getBoundingClientRect().width);
  const ctlAt = t => t?.closest?.('[data-ctl]');
  // Ordinary buttons aren't draggable themselves (a shaky click on MUTE would become a drag): they get a grip.
  const own = el => offline || el.matches('.snap-btn, .st-item, .led-wrap, .mt, .mt-wrap, .lamp, .lamp-col, .lcd, .ro-src');

  function decorate() {
    // A widget made of another widget (a label and its drop-down) is one control, not two.
    for (const el of body.querySelectorAll('[data-ctl] [data-ctl]')) if (el.parentElement.closest('[data-ctl]').dataset.ctl === el.dataset.ctl) delete el.dataset.ctl;
    for (let el of body.querySelectorAll('[data-ctl]:not(.mon-src)')) {
      if (el.tagName === 'SELECT') { // a drop-down can't hold a grip: put it in a holder that can
        const holder = h('span', { class: 'ctl-holder', 'data-ctl': el.dataset.ctl });
        delete el.dataset.ctl; el.replaceWith(holder); holder.append(el); el = holder;
      }
      el.classList.add('mon-src');
      if (own(el)) el.setAttribute('draggable', 'true');
      if (el.matches('.st-item, .kn, .fd, .enum-row, .sel, .tog, .gc-big, .gc-relay, .sw, .ctl-holder')) el.append(h('span', { class: `mon-grip${el.matches('.st-item') ? ' inline' : ''}`, draggable: 'true', title: 'Drag onto the schematic for a live readout' }, '\u283f'));
    }
    paint();
  }
  function paint() {
    for (const el of body.querySelectorAll('[data-ctl]')) {
      const on = sel.has(el.dataset.ctl);
      el.classList.toggle('ctl-sel', on);
      if (on || own(el)) el.setAttribute('draggable', 'true'); else el.removeAttribute('draggable');
    }
    const n = sel.size;
    bar.classList.toggle('on', n > 0);
    bar.replaceChildren(...(n
      ? [h('b', {}, `${n} picked`), h('span', { class: 'foot-tip' }, 'Drag any of them onto the schematic'),
        h('button', { class: 'sw', title: 'Put them on the schematic without dragging', onclick: () => onAdd(collect(null).items) }, 'Add to schematic'),
        h('button', { class: 'sw', onclick: clear }, 'Clear')]
      : [h('span', { class: 'foot-tip' }, `Drag a control or status onto the schematic for a live readout. ${PICK} to pick several.`)]));
  }
  function clear() { if (sel.size) { sel.clear(); paint(); } }
  function selectAll() { for (const el of all()) sel.add(el.dataset.ctl); paint(); }

  // The controls to drag: every picked one, or just the one that was grabbed.
  function collect(grabbed) {
    const seen = new Set(), items = [];
    let grab = 0;
    for (const el of grabbed && !sel.has(grabbed.dataset.ctl) ? [grabbed] : all().filter(x => sel.has(x.dataset.ctl))) {
      const name = el.dataset.ctl;
      if (seen.has(name)) continue;
      seen.add(name);
      if (el === grabbed) grab = items.length;
      const r = rectOf(el);
      items.push({ bind: `${id}.${name}`, label: el.dataset.label || labelOf(name), kind: el.dataset.kind || undefined, x: r.left, y: r.top, w: r.width, h: r.height });
    }
    return { items: items.slice(0, MAX_GROUP), grab: Math.min(grab, MAX_GROUP - 1) };
  }

  body.addEventListener('dragstart', e => {
    const el = ctlAt(e.target);
    if (!el || !e.dataTransfer) return;
    e.stopPropagation();
    const p = collect(el);
    dragging.items = p.items;
    e.dataTransfer.setData(MIME, JSON.stringify(p));
    e.dataTransfer.effectAllowed = 'copy';
    if (p.items.length > 1) {
      const chip = h('div', { class: 'drag-chip' }, `${p.items.length} controls`);
      document.body.append(chip); e.dataTransfer.setDragImage(chip, 12, 12); setTimeout(() => chip.remove(), 0);
    }
  }, true);
  body.addEventListener('dragend', () => { dragging.items = null; });

  // Picking. Runs before the widgets see the event, so ⌘-clicking a button picks it without pressing it.
  let swallow = false;
  body.addEventListener('pointerdown', e => {
    swallow = false;
    onPick?.();
    if (e.button !== 0) return;
    const el = ctlAt(e.target), add = e.metaKey || e.ctrlKey;
    if (el && add) {
      e.preventDefault(); e.stopPropagation(); swallow = true;
      const n = el.dataset.ctl; if (!sel.delete(n)) sel.add(n);
      paint(); return;
    }
    if (el && (sel.has(el.dataset.ctl) || offline)) { e.stopPropagation(); swallow = true; return; } // may be the start of a drag
    if (el || e.target.closest('button, input, select, textarea, svg, a, .snap-drop, .cc-float-foot')) { clear(); return; }
    if (e.target === body && (e.offsetX > body.clientWidth || e.offsetY > body.clientHeight)) return; // the scroll bar
    boxSelect(e, add);
  }, true);
  body.addEventListener('mousedown', e => { if (swallow && (e.metaKey || e.ctrlKey)) e.preventDefault(); }, true);
  body.addEventListener('click', e => {
    if (!swallow) return;
    swallow = false; e.preventDefault(); e.stopPropagation();
    if (!e.metaKey && !e.ctrlKey) clear(); // a plain click on a picked control lets go of the lot
  }, true);
  if (offline) for (const t of ['dblclick', 'wheel']) body.addEventListener(t, e => { if (ctlAt(e.target)) e.stopPropagation(); }, true);
  body.addEventListener('contextmenu', e => { if (e.ctrlKey && ctlAt(e.target)) e.preventDefault(); }); // ctrl-click on a Mac

  function boxSelect(e, add) {
    const keep = new Set(add ? sel : []), x0 = e.clientX, y0 = e.clientY;
    const box = h('div', { class: 'ctl-box' });
    let on = false;
    const mv = ev => {
      if (!on && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!on) { on = true; document.body.append(box); }
      const l = Math.min(x0, ev.clientX), t = Math.min(y0, ev.clientY), r = Math.max(x0, ev.clientX), b = Math.max(y0, ev.clientY);
      Object.assign(box.style, { left: `${l}px`, top: `${t}px`, width: `${r - l}px`, height: `${b - t}px` });
      sel.clear(); for (const k of keep) sel.add(k);
      for (const el of all()) { const q = rectOf(el); if (q.left < r && q.left + q.width > l && q.top < b && q.top + q.height > t) sel.add(el.dataset.ctl); }
      paint();
    };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); box.remove(); if (!on && !add) clear(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }

  decorate();
  // Some panels redraw parts of themselves (mixer views, EQ bands).
  new MutationObserver(() => { if (body.querySelector('[data-ctl]:not(.mon-src)')) decorate(); }).observe(body, { childList: true, subtree: true });
  return { bar, selectAll, clear };
}
