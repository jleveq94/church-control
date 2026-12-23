// Control panels for every block on the schematic, opened by double-clicking it (like Q-SYS Designer).
// Audio blocks and Global Caché units have their own console screens in dsp-editors.js; this file adds
// the Snapshot Bank (Load / Save buttons, ramp time, match state), Logic blocks (a gate drawing with
// its inputs and output lamp) and a laid-out panel for any other device, custom controls or the Core.
// Before the design is deployed the panel still opens, with defaults, greyed out.
import { dspEditor, globalCacheEditor, h, svgEl, Binder, knob, sw, choice, meter, led, fader, section, fmt, unitLabel, posOf, clamp, C } from './dsp-editors.js';
import { prettyName, isMeterish, LOGIC_LABELS, LOGIC_GATES } from './catalog.js';

// ctx: { values, send, live (running component or undefined), controls (design fallback list) }
export function blockPanel(node, ctx) {
  const { type, obj } = node;
  const offline = !ctx.live;
  let ed = null;
  if (type.startsWith('dsp-')) ed = dspEditor(obj, ctx);
  else if (type === 'globalcache' && ctx.live) ed = globalCacheEditor(obj, ctx, ctx.live);
  else if (type === 'snapshot-bank') ed = snapshotPanel(obj, ctx);
  else if (type === 'logic') ed = logicPanel(obj, ctx);
  else ed = autoPanel(node, ctx);
  if (!ed) return null;
  if (!offline) return ed;
  return h('div', { class: 'panel-offline' },
    h('div', { class: 'offline-note' }, '● Not running yet. These are the controls this block will have: Save to Core & Run to use them.'),
    h('div', { class: 'offline-body' }, ed));
}

// Specs for the Binder, from the running component or the design's own list.
function specsOf(ctx) {
  const list = ctx.live?.controls || ctx.controls || [];
  return new Map(list.map(k => [k.name, { ...k, def: k.value ?? k.def ?? (k.type === 'bool' ? false : k.type === 'float' || k.type === 'int' ? (k.min ?? 0) : ''), decimals: k.decimals ?? (k.type === 'int' ? 0 : 1) }]));
}
const nice = (sp, n) => (sp.label && sp.label !== n ? sp.label : prettyName(n).replace(/\bOk\b/, 'OK'));
const fire = (ctx, comp, name) => ctx.send({ t: 'set', addr: `${comp.id}.${name}`, value: true });

// ---------- Snapshot Bank ----------
const SNAP_STATE = ['Empty', 'Saved', 'Loaded', 'Changed'];
function snapshotPanel(comp, ctx) {
  const cfg = comp.config || {};
  const global = !!cfg.global;
  const count = clamp(Number(cfg.count) || 8, 1, 24);
  const lockable = !global && (cfg.mode === 'write-protect' || cfg.mode === 'scene');
  const root = h('div', { class: 'dsp-ed' });
  const specs = specsOf(ctx);
  if (!global && !specs.has('ramp')) specs.set('ramp', { type: 'float', min: 0, max: 60, units: 's', def: Number(cfg.ramp) || 0, decimals: 1 });
  if (!specs.has('last')) specs.set('last', { type: 'int', min: 0, max: count, def: 0, decimals: 0 });
  if (lockable && !specs.has('write_protect')) specs.set('write_protect', { type: 'bool', def: cfg.mode === 'write-protect', onText: 'Protected', offText: 'Unlocked' });
  for (let n = 1; n <= count; n++) if (!specs.has(`state.${n}`)) specs.set(`state.${n}`, { type: 'int', min: 0, max: 3, def: 0, decimals: 0 });
  const B = new Binder({ ...ctx, comp, specs }, root);

  // In a control panel on the schematic (ctx.dragOut), snapshot buttons can be dragged out onto the
  // canvas to drop a live, clickable readout there — a Load button keeps its match-state colour, a
  // Save button follows write-protect. Same payload channel as a control monitor, with a snap kind.
  const dragOut = (elm, kind, label, addr) => {
    if (!ctx.dragOut) return elm;
    elm.setAttribute('draggable', 'true');
    elm.addEventListener('dragstart', e => { e.stopPropagation(); e.dataTransfer.setData('application/x-cc-monitor', JSON.stringify({ bind: `${comp.id}.${addr}`, label, kind })); e.dataTransfer.effectAllowed = 'copy'; });
    elm.title = (elm.title ? elm.title + ' · ' : '') + 'Drag onto the schematic for a live button';
    return elm;
  };
  const saveBtns = [];
  const rows = Math.min(count, 8);
  const grid = h('div', { class: 'snap-grid', style: { gridTemplateRows: `repeat(${rows + 1}, auto)` } });
  for (let col = 0; col < Math.ceil(count / rows); col++) {
    grid.append(h('div', { class: 'snap-head', style: { gridColumn: col + 1 } }, h('span', {}, 'Load'), h('span', {}, 'Save')));
  }
  for (let n = 1; n <= count; n++) {
    const load = dragOut(h('button', { class: 'snap-btn load', title: 'Recall the values saved in this snapshot', onclick: () => fire(ctx, comp, `load.${n}`) }, `Load ${n}`), 'snap-load', `Load ${n}`, `load.${n}`);
    const save = dragOut(h('button', { class: 'snap-btn save', title: 'Store the current values in this snapshot', onclick: () => fire(ctx, comp, `save.${n}`) }, `Save ${n}`), 'snap-save', `Save ${n}`, `save.${n}`);
    saveBtns.push(save);
    const state = h('span', { class: 'snap-state' });
    B.watch(`state.${n}`, v => {
      v = Number(v) || 0;
      load.dataset.state = v; state.textContent = SNAP_STATE[v];
      load.title = ['Nothing saved here yet', 'Recall this snapshot', 'Loaded, and every control still matches it', 'Loaded, but controls have changed since'][v];
    });
    const col = Math.floor((n - 1) / rows) + 1;
    grid.append(h('div', { class: 'snap-row', style: { gridColumn: col } }, load, save, state));
  }
  // Write protect: disable every Save while it's on (set by mode, or toggled live).
  const setProtected = p => saveBtns.forEach(b => { b.disabled = p; b.title = p ? 'This bank is write-protected' : 'Store the current values in this snapshot'; });
  if (lockable) B.watch('write_protect', v => setProtected(!!v)); else if (global) {/* global never locks */}

  const prevNext = h('div', { class: 'snap-prevnext' },
    dragOut(h('button', { class: 'gc-big small', title: 'Load the snapshot before the one showing now', onclick: () => fire(ctx, comp, 'load_previous') }, '◀ Prev'), 'snap-trigger', '◀ Prev', 'load_previous'),
    dragOut(h('button', { class: 'gc-big small', title: 'Load the snapshot after the one showing now', onclick: () => fire(ctx, comp, 'load_next') }, 'Next ▶'), 'snap-trigger', 'Next ▶', 'load_next'));

  const last = h('div', { class: 'lcd' });
  B.watch('last', v => { last.textContent = Number(v) ? `Snapshot ${v}` : '—'; });
  const members = (cfg.members || []).filter(Boolean);
  // When opened as a control panel on the schematic (ctx.onEnrol/onRemove provided), the "Holds"
  // section becomes an editable list you can drag controls and whole blocks into. Elsewhere
  // (e.g. a monitor) it stays a read-only chip summary.
  const editable = !global && typeof ctx.onEnrol === 'function';
  let holds;
  if (global) {
    holds = h('div', { class: 'kn-label', style: { textAlign: 'left' } }, 'Every read/write control in the design. Auto-saves the loaded snapshot a few seconds after anything changes, like Q-SYS.');
  } else if (editable) {
    holds = snapDropList(ctx, members);
  } else if (members.length) {
    holds = h('div', { class: 'snap-chips' }, members.slice(0, 12).map(m => h('span', { class: 'snap-chip' }, m)), members.length > 12 ? h('span', { class: 'snap-chip' }, `+${members.length - 12} more`) : null);
  } else {
    holds = h('div', { class: 'warn-line' }, 'No controls in this bank yet: drag a control or a whole block onto this bank on the schematic, add them in its properties, or wire control pins into it.');
  }
  const modeNote = global ? '' : ({ 'write-protect': 'Write-protected: snapshots can be loaded but not saved.', scene: 'Scene mode: loading a snapshot first saves changes to the one that was loaded.' }[cfg.mode] || '');

  const side = h('div', { class: 'kcol snap-side' },
    global ? null : knob(B, 'ramp', 'Ramp time', '#3fb950'),
    lockable ? sw(B, 'write_protect', 'Write protect', { color: '#d29922' }) : null,
    h('div', { class: 'kn-label' }, 'Last loaded'), last,
    h('div', { class: 'snap-key' }, h('span', { class: 'snap-dot s2' }), 'matches', h('span', { class: 'snap-dot s3' }), 'changed', h('span', { class: 'snap-dot s1' }), 'saved'));
  root.append(h('div', { class: 'ed-grid one' }, section(global ? 'Global snapshots' : 'Snapshots', '#3fb950',
    h('div', { class: 'snap-wrap' }, grid, side),
    prevNext,
    modeNote ? h('div', { class: 'kn-label', style: { textAlign: 'left', marginTop: '8px' } }, modeNote) : null,
    h('div', { class: 'kn-label', style: { textAlign: 'left', margin: '10px 0 4px' } }, global ? 'Holds' : 'Controls this bank saves & recalls'), holds,
    global ? null : h('div', { class: 'kn-label', style: { textAlign: 'left', marginTop: '6px', opacity: .7 } },
      editable
        ? 'Tip: double-click a device to open its controls, then drag a control — or the whole block by its panel title — into the list above.'
        : 'Tip: drag a control — or a whole block by its panel title — onto this bank on the schematic to add it.'))));
  return root;
}

// The editable "Holds" list shown in a snapshot bank's control panel. Drop a control
// (application/x-cc-monitor) or a whole block (application/x-cc-block) to enrol it; ✕ removes one.
// ctx.onEnrol(member) and ctx.onRemove(member) do the work (dedup, undo and redraw live upstream).
function snapDropList(ctx, members) {
  const wrap = h('div', { class: 'snap-drop' });
  if (!members.length) {
    wrap.append(h('div', { class: 'snap-drop-empty' },
      h('div', { class: 'snap-drop-big' }, '⊕ Drag controls here'),
      h('div', { class: 'snap-drop-sub' }, 'from any block — or a whole block by its panel title')));
  } else {
    const list = h('div', { class: 'snap-members' });
    members.forEach(m => {
      const whole = !String(m).includes('.');
      list.append(h('div', { class: 'snap-member' },
        h('code', { class: 'snap-member-name', title: m }, m),
        whole ? h('span', { class: 'snap-member-tag' }, 'whole block') : null,
        h('span', { style: { flex: 1 } }),
        h('button', { class: 'snap-member-x', title: 'Remove from this bank', onclick: () => ctx.onRemove(m) }, '✕')));
    });
    wrap.append(list, h('div', { class: 'snap-drop-more' }, '＋ drag more controls or blocks here'));
  }
  const accepts = e => [...e.dataTransfer.types].some(t => t === 'application/x-cc-monitor' || t === 'application/x-cc-block');
  wrap.addEventListener('dragover', e => { if (!accepts(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; wrap.classList.add('drop-hot'); });
  wrap.addEventListener('dragleave', e => { if (!wrap.contains(e.relatedTarget)) wrap.classList.remove('drop-hot'); });
  wrap.addEventListener('drop', e => {
    const blk = e.dataTransfer.getData('application/x-cc-block');
    const mon = e.dataTransfer.getData('application/x-cc-monitor');
    if (!blk && !mon) return;
    e.preventDefault(); e.stopPropagation(); wrap.classList.remove('drop-hot');
    try { ctx.onEnrol(blk ? JSON.parse(blk).id : JSON.parse(mon).bind); } catch (err) { console.error(err); }
  });
  return wrap;
}

// A single snapshot button (Load N, Save N, or Prev/Next) as a live, clickable readout for the
// schematic, built from the monitor's bind + kind. 'snap-load' keeps the match-state colour,
// 'snap-save' follows write-protect, 'snap-trigger' is a plain momentary (Prev/Next).
// ctx: { values, send }. Returns a small element with its own Binder bound to the live values.
export function snapReadout(ctx, bind, kind, label) {
  const [compId, ...rest] = String(bind).split('.');
  const addr = rest.join('.');                       // load.3 | save.2 | load_next | load_previous
  const n = Number(addr.split('.')[1]) || 0;
  const comp = { id: compId, config: {} };
  const root = h('div', { class: 'snap-readout' });
  const specs = new Map();
  if (kind === 'snap-load') specs.set(`state.${n}`, { type: 'int', min: 0, max: 3, def: 0, decimals: 0 });
  if (kind === 'snap-save') specs.set('write_protect', { type: 'bool', def: false });
  const B = new Binder({ values: ctx.values, send: ctx.send, comp, specs }, root);
  const cls = kind === 'snap-save' ? 'snap-btn save' : kind === 'snap-load' ? 'snap-btn load' : 'gc-big small';
  const btn = h('button', { class: cls, onclick: () => ctx.send({ t: 'set', addr: `${compId}.${addr}`, value: true }) }, label || addr);
  if (kind === 'snap-load') B.watch(`state.${n}`, v => { v = Number(v) || 0; btn.dataset.state = v; btn.title = ['Nothing saved here yet', 'Recall this snapshot', 'Loaded, and every control still matches it', 'Loaded, but controls have changed since'][v]; });
  if (kind === 'snap-save') B.watch('write_protect', v => { btn.disabled = !!v; btn.title = v ? 'This bank is write-protected' : 'Store the current values in this snapshot'; });
  root.append(btn);
  return root;
}

// ---------- Logic ----------
const AND_PATH = 'M0 0 H34 A30 30 0 0 1 34 60 H0 Z', OR_PATH = 'M0 0 Q20 30 0 60 Q44 60 70 30 Q44 0 0 0 Z';
// Gate shapes: [body, bubble on the output, extra input curve (XOR)]
const LOGIC_DRAW = {
  and: [AND_PATH], nand: [AND_PATH, true], or: [OR_PATH], nor: [OR_PATH, true], xor: [OR_PATH, false, true], xnor: [OR_PATH, true, true],
  not: ['M0 0 L56 30 L0 60 Z', true],
};
function gateSymbol(kind, inputs) {
  const W = 150, H = 96, gx = 40, gy = 18;
  const g = svgEl('svg', { width: W, height: H, class: 'logic-svg' });
  const shape = LOGIC_DRAW[kind];
  const orish = shape && shape[0] === OR_PATH;
  const show = Math.min(inputs, 8); // past 8 inputs, the symbol just shows 8 wires
  const ys = Array.from({ length: show }, (_, i) => gy + (60 * (i + 1)) / (show + 1));
  for (const y of ys) g.append(svgEl('line', { x1: 0, y1: y, x2: gx + (orish ? 10 : 0) - (shape?.[2] ? 8 : 0), y2: y, class: 'logic-wire' }));
  const bodyEnd = kind === 'not' ? 56 : 70, bubble = shape?.[1];
  const outX = gx + bodyEnd + (bubble ? 10 : 0);
  g.append(svgEl('line', { x1: outX, y1: gy + 30, x2: W, y2: gy + 30, class: 'logic-wire' }));
  if (shape) {
    g.append(svgEl('path', { d: shape[0], transform: `translate(${gx} ${gy})`, class: 'logic-body' }));
    if (shape[2]) g.append(svgEl('path', { d: 'M-8 0 Q12 30 -8 60', transform: `translate(${gx} ${gy})`, class: 'logic-body', fill: 'none' }));
    if (bubble) g.append(svgEl('circle', { cx: gx + bodyEnd + 5, cy: gy + 30, r: 5, class: 'logic-body' }));
  } else {
    g.append(svgEl('rect', { x: gx, y: gy - 4, width: 70, height: 68, rx: 6, class: 'logic-body' }));
    const word = { flipflop: ['FLIP', 'FLOP'], delay: ['DELAY', '⏱'], startup: ['START', 'UP'], oneofn: ['1 OF', 'N'] }[kind] || [kind.toUpperCase(), ''];
    g.append(svgEl('text', { x: gx + 35, y: gy + 26, class: 'logic-word' }, word[0]), svgEl('text', { x: gx + 35, y: gy + 44, class: 'logic-word' }, word[1]));
  }
  return g;
}
function lamp(B, name, label) {
  const d = h('div', { class: 'lamp' });
  B.watch(name, v => d.classList.toggle('on', !!v));
  return h('div', { class: 'kcol' }, d, h('div', { class: 'kn-label' }, label));
}
function logicPanel(comp, ctx) {
  const cfg = comp.config || {};
  const kind = cfg.kind || 'flipflop';
  if (kind === 'sequencer') return sequencerPanel(comp, ctx);
  if (kind === 'when') return whenPanel(comp, ctx);
  const n = Math.max(2, Number(cfg.inputs) || 2);
  const root = h('div', { class: 'dsp-ed' });
  const specs = specsOf(ctx);
  const ensure = (name, spec) => { if (!specs.has(name)) specs.set(name, spec); };
  ensure('out', { type: 'bool', def: kind === 'not' || ['nand', 'nor', 'xnor'].includes(kind), mode: 'r' });
  const toggleIn = name => { ensure(name, { type: 'bool', def: false }); return sw(B, name, prettyName(name).replace(/^In /, 'In '), { color: '#d29922', cls: 'big' }); };
  const B = new Binder({ ...ctx, comp, specs }, root);
  const pulse = (name, label) => h('button', { class: 'gc-big small', onclick: () => fire(ctx, comp, name) }, label);
  let ins = [], extra = [], symIns = 1;
  if (kind === 'flipflop') { ins = [pulse('toggle', 'Toggle'), pulse('set', 'Set'), pulse('reset', 'Reset')]; symIns = 3; }
  else if (kind === 'delay') {
    ins = [toggleIn('in')];
    ensure('on_delay', { type: 'float', min: 0, max: 600, units: 's', def: Number(cfg.onDelay) || 1, decimals: 1 });
    ensure('off_delay', { type: 'float', min: 0, max: 600, units: 's', def: Number(cfg.offDelay) || 0, decimals: 1 });
    extra = [knob(B, 'on_delay', 'On delay', '#d29922'), knob(B, 'off_delay', 'Off delay', '#d29922')];
  } else if (LOGIC_GATES.includes(kind)) { ins = Array.from({ length: n }, (_, i) => toggleIn(`in.${i + 1}`)); symIns = n; }
  else if (kind === 'not') ins = [toggleIn('in')];
  else if (kind === 'startup') {
    ensure('delay', { type: 'float', min: 0, max: 600, units: 's', def: Number(cfg.delay) || 5, decimals: 1 });
    extra = [knob(B, 'delay', 'After boot', '#d29922')];
    ins = [h('div', { class: 'kn-label' }, 'Fires once,', h('br'), 'after the Core starts')];
  }
  const outLamp = lamp(B, 'out', kind === 'startup' ? 'Fired' : 'Out');
  const blurb = {
    flipflop: 'Toggle flips the output; Set turns it on; Reset turns it off.',
    delay: 'The output follows the input after the on or off delay.',
    and: 'The output is on only while every input is on.',
    or: 'The output is on while any input is on.',
    nand: 'The output is off only while every input is on.',
    nor: 'The output is on only while every input is off.',
    xor: 'The output is on while an odd number of inputs are on.',
    xnor: 'The output is on while none, or an even number, of the inputs are on.',
    oneofn: 'The output is on while exactly one input is on.',
    not: 'The output is the opposite of the input.',
    startup: 'Wire Out to anything that should happen when the system starts.',
  }[kind];
  root.append(h('div', { class: 'ed-grid one' }, section(LOGIC_LABELS?.[kind] || prettyName(kind), '#d29922',
    h('div', { class: 'logic-row' }, h('div', { class: 'logic-ins' }, ins), gateSymbol(kind, symIns), outLamp),
    extra.length ? h('div', { class: 'krow', style: { justifyContent: 'center' } }, extra) : null,
    h('div', { class: 'kn-label', style: { textAlign: 'left', marginTop: '8px', whiteSpace: 'normal' } }, blurb))));
  return root;
}

// Number specs from the design's own list carry no range: give them one.
function ranged(specs, name, spec) {
  const cur = specs.get(name);
  specs.set(name, { ...spec, ...(cur || {}), min: cur?.min ?? spec.min, max: cur?.max ?? spec.max, units: cur?.units ?? spec.units, decimals: cur?.decimals ?? spec.decimals });
}

// ---------- Sequencer: steps that turn on one after another ----------
function sequencerPanel(comp, ctx) {
  const cfg = comp.config || {};
  const n = clamp(Number(cfg.steps) || 4, 1, 32);
  const gap = Number(cfg.stepDelay ?? 2);
  const root = h('div', { class: 'dsp-ed' });
  const specs = specsOf(ctx);
  for (let i = 1; i <= n; i++) {
    ranged(specs, `delay.${i}`, { type: 'float', min: 0, max: 600, units: 's', def: i === 1 ? 0 : gap, decimals: 1 });
    ranged(specs, `length.${i}`, { type: 'float', min: 0, max: 600, units: 's', def: 0, decimals: 1 });
    if (!specs.has(`enable.${i}`)) specs.set(`enable.${i}`, { type: 'bool', def: true });
    if (!specs.has(`out.${i}`)) specs.set(`out.${i}`, { type: 'bool', def: false, mode: 'r' });
  }
  for (const k of ['running', 'loop']) if (!specs.has(k)) specs.set(k, { type: 'bool', def: k === 'loop' ? !!Number(cfg.loop) : false });
  if (!specs.has('step')) specs.set('step', { type: 'int', min: 0, max: n, def: 0, decimals: 0, mode: 'r' });
  const B = new Binder({ ...ctx, comp, specs }, root);
  const btn = (name, label, title) => h('button', { class: 'gc-big small', title, onclick: () => fire(ctx, comp, name) }, label);
  const status = h('div', { class: 'lcd' });
  B.redrawOn(['running', 'step'], () => { const r = B.get('running'), s = Number(B.get('step')) || 0; status.textContent = r ? `Running: step ${s || 1} of ${n}` : s ? `Stopped at step ${s}` : 'Idle'; });
  const steps = h('div', { class: 'seq-steps' });
  for (let i = 1; i <= n; i++) {
    const l = h('div', { class: 'lamp' });
    B.watch(`out.${i}`, v => l.classList.toggle('on', !!v));
    const tile = h('div', { class: 'seq-step' },
      h('div', { class: 'seq-head' }, l, h('b', {}, `Step ${i}`), sw(B, `enable.${i}`, 'Use', { color: '#d29922' })),
      h('div', { class: 'krow' }, knob(B, `delay.${i}`, i === 1 ? 'Wait' : 'After prev.', '#d29922'), knob(B, `length.${i}`, 'On for', '#d29922')));
    B.watch(`enable.${i}`, v => tile.classList.toggle('off', v === false));
    steps.append(tile);
  }
  root.append(h('div', { class: 'ed-grid one' }, section('Sequencer', '#d29922',
    h('div', { class: 'krow', style: { alignItems: 'center', gap: '10px' } },
      btn('start', '▶ Start', 'Turn the steps on one after another'),
      btn('off', '◀ Off', 'Turn the steps off in reverse order'),
      btn('stop', '■ Stop', 'Stop where it is: outputs keep their state'),
      sw(B, 'loop', 'Loop', { color: '#d29922' }), lamp(B, 'running', 'Running'), status),
    steps,
    h('div', { class: 'kn-label', style: { textAlign: 'left', marginTop: '8px', whiteSpace: 'normal' } },
      'Start turns step 1 on after its wait, then each step after the one before. "On for" 0 keeps a step on until Off; Off turns them off in reverse with the same gaps. Use it for amp racks, projector power or anything that must come on in order.'))));
  return root;
}

// ---------- When: a weekly schedule ----------
const DAY_NAMES = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
function whenPanel(comp, ctx) {
  const cfg = comp.config || {};
  const root = h('div', { class: 'dsp-ed' });
  const specs = specsOf(ctx);
  ranged(specs, 'hour', { type: 'int', min: 0, max: 23, def: Number(cfg.hour ?? 9), decimals: 0 });
  ranged(specs, 'minute', { type: 'int', min: 0, max: 59, def: Number(cfg.minute ?? 0), decimals: 0 });
  ranged(specs, 'duration', { type: 'float', min: 0, max: 1440, units: 'min', def: Number(cfg.duration ?? 60), decimals: 0 });
  for (const d of Object.keys(DAY_NAMES)) if (!specs.has(`day.${d}`)) specs.set(`day.${d}`, { type: 'bool', def: Array.isArray(cfg.days) ? cfg.days.includes(d) : true });
  for (const k of ['enable', 'active']) if (!specs.has(k)) specs.set(k, { type: 'bool', def: k === 'enable' });
  if (!specs.has('next')) specs.set('next', { type: 'string', def: '', mode: 'r' });
  const B = new Binder({ ...ctx, comp, specs }, root);
  const next = h('div', { class: 'lcd' });
  B.watch('next', v => { next.textContent = v || '—'; });
  const time = h('div', { class: 'lcd' });
  B.redrawOn(['hour', 'minute', 'duration'], () => {
    const hh = Number(B.get('hour')) || 0, mm = Number(B.get('minute')) || 0, dur = Number(B.get('duration')) || 0;
    const end = (hh * 60 + mm + dur) % 1440, p = x => String(x).padStart(2, '0');
    time.textContent = `${p(hh)}:${p(mm)} → ${p(Math.floor(end / 60))}:${p(Math.round(end % 60))}`;
  });
  const days = h('div', { class: 'when-days' }, Object.entries(DAY_NAMES).map(([d, label]) => sw(B, `day.${d}`, label, { color: '#d29922' })));
  root.append(h('div', { class: 'ed-grid one' }, section('When (schedule)', '#d29922',
    h('div', { class: 'krow', style: { alignItems: 'center', gap: '12px' } }, sw(B, 'enable', 'Enabled', { color: '#3fb950', cls: 'big' }), lamp(B, 'active', 'Active now'),
      h('div', { class: 'kcol' }, h('div', { class: 'kn-label' }, 'Next start'), next)),
    days,
    h('div', { class: 'krow', style: { alignItems: 'center' } }, knob(B, 'hour', 'Hour', '#d29922'), knob(B, 'minute', 'Minute', '#d29922'), knob(B, 'duration', 'Lasts', '#d29922'), time),
    h('div', { class: 'kn-label', style: { textAlign: 'left', marginTop: '8px', whiteSpace: 'normal' } },
      'Active is on from the start time for as long as it lasts, on each ticked day; Start and End pulse at the edges. Times are the Core\'s clock. Wire Active to a mute, a snapshot or a Sequencer.'))));
  return root;
}

// ---------- Any other block: devices, block files, custom controls, TCP devices, the Core ----------
// Numbered controls (outlet.1, outlet.1.reset, outlet.2 …) become one tile per number; the rest are
// sorted into Status, Controls and Text, each drawn as the control it is (lamp, knob, button …).
const STATUS_NAMES = /^(connected|online|ok|status|last_error|model|firmware|version|name)$/;
function autoPanel(node, ctx) {
  const comp = node.obj.id ? node.obj : { ...node.obj, id: node.id };
  const specs = specsOf(ctx);
  if (!specs.size) return null;
  const root = h('div', { class: 'dsp-ed' });
  const B = new Binder({ ...ctx, comp: { ...comp, id: node.id }, specs }, root);
  const names = [...specs.keys()].filter(n => !/(^|\.)pulse$/.test(n));

  // families
  const fam = new Map(); // base -> Map(idx -> [{name, sub}])
  const parse = n => { const m = n.match(/^([A-Za-z_][\w-]*?)\.(\d+)(?:\.(.+))?$/); return m ? { base: m[1], idx: Number(m[2]), sub: m[3] || '' } : null; };
  for (const n of names) {
    const p = parse(n); if (!p) continue;
    if (!fam.has(p.base)) fam.set(p.base, new Map());
    const m = fam.get(p.base); if (!m.has(p.idx)) m.set(p.idx, []);
    m.get(p.idx).push({ name: n, sub: p.sub });
  }
  const inFamily = new Set();
  const famSections = [];
  // Families numbered the same way (gain.1–8 and mute.1–8) belong together: one strip per number.
  const groups = new Map(); // "1,2,3…" -> [base]
  for (const [base, m] of fam) {
    if (m.size < 2) continue;
    const sig = [...m.keys()].sort((x, y) => x - y).join(',');
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push(base);
  }
  for (const [sig, bases] of groups) {
    const merged = bases.length > 1;
    const audio = bases.some(x => /gain|level|volume|mute/.test(x));
    const tiles = [];
    for (const idx of sig.split(',').map(Number)) {
      const parts = [];
      let title = '';
      for (const base of bases) {
        const list = fam.get(base).get(idx);
        list.forEach(x => inFamily.add(x.name));
        const main = list.find(x => !x.sub);
        if (!title && !merged && main) { const l = specs.get(main.name).label; if (l && l !== main.name) title = l; }
        for (const x of list.sort((p, q) => (p.sub ? 1 : 0) - (q.sub ? 1 : 0))) {
          const label = [merged ? prettyName(base) : '', x.sub ? prettyName(x.sub) : ''].filter(Boolean).join(' ').replace(/^(\w)/, c => c.toUpperCase());
          parts.push(widget(B, ctx, comp, node.id, x.name, merged && specs.get(x.name).type === 'bool' && /mute/.test(base) ? 'Mute' : label, true));
        }
      }
      if (!title) title = merged && audio ? `Ch ${idx}` : `${prettyName(bases[0])} ${idx}`;
      tiles.push(h('div', { class: `tile${audio ? ' strip-tile' : ''}` }, h('div', { class: 'tile-name' }, title), parts));
    }
    const name = merged ? (audio ? 'Channels' : bases.map(prettyName).join(' · ')) : `${prettyName(bases[0])}s`.replace(/ss$/, 's');
    famSections.push(section(name, colorFor(bases[0]), h('div', { class: 'tiles' }, tiles)));
  }

  const rest = names.filter(n => !inFamily.has(n));
  const status = [], controls = [], text = [];
  for (const n of rest) {
    const sp = specs.get(n);
    if (sp.mode === 'r' || STATUS_NAMES.test(n)) status.push(n);
    else if (sp.type === 'string') text.push(n);
    else controls.push(n);
  }
  const out = [];
  if (status.length) out.push(section('Status', '#58a6ff', h('div', { class: 'status-grid' }, status.map(n => widget(B, ctx, comp, node.id, n, nice(specs.get(n), n))))));
  if (controls.length) {
    const kinds = { trigger: [], bool: [], level: [], enum: [] };
    for (const n of controls) { const t = specs.get(n).type; (t === 'trigger' ? kinds.trigger : t === 'bool' ? kinds.bool : t === 'enum' ? kinds.enum : kinds.level).push(n); }
    const lab = n => nice(specs.get(n), n);
    out.push(section('Controls', '#39c5cf',
      kinds.trigger.length ? h('div', { class: 'btn-grid' }, kinds.trigger.map(n => widget(B, ctx, comp, node.id, n, lab(n)))) : null,
      kinds.bool.length ? h('div', { class: 'btn-grid' }, kinds.bool.map(n => widget(B, ctx, comp, node.id, n, lab(n)))) : null,
      kinds.level.length ? h('div', { class: 'krow' }, kinds.level.map(n => widget(B, ctx, comp, node.id, n, lab(n)))) : null,
      kinds.enum.length ? h('div', { class: 'enum-col' }, kinds.enum.map(n => widget(B, ctx, comp, node.id, n, lab(n)))) : null));
  }
  if (text.length) out.push(section('Send', '#a371f7', text.map(n => widget(B, ctx, comp, node.id, n, nice(specs.get(n), n)))));
  out.push(...famSections);
  root.append(h('div', { class: 'ed-grid auto' }, out));
  return root;
}

function colorFor(base) {
  if (/outlet|relay|power/.test(base)) return '#c9a227';
  if (/input|in|source/.test(base)) return '#3fb950';
  if (/output|out|zone/.test(base)) return '#db61a2';
  if (/preset|scene|snapshot/.test(base)) return '#a371f7';
  return '#39c5cf';
}

// One control, drawn by what it is. In a block's control panel (ctx.dragOut) each control can be
// dragged onto the schematic to drop a live readout there; monitors render with ctx.dragOut off.
export function widget(B, ctx, comp, id, name, label, compact = false) {
  const node = widget0(B, ctx, comp, id, name, label, compact);
  return ctx && ctx.dragOut ? makeDraggable(node, id, name, label) : node;
}
function makeDraggable(node, id, name, label) {
  if (!node || typeof node.addEventListener !== 'function') return node;
  const bind = `${id}.${name}`;
  const start = e => { if (e.dataTransfer) { e.dataTransfer.setData('application/x-cc-monitor', JSON.stringify({ bind, label: label || prettyName(name) })); e.dataTransfer.effectAllowed = 'copy'; } };
  const mkGrip = (inline) => {
    const g = h('span', { class: inline ? 'mon-grip inline' : 'mon-grip', title: 'Drag onto the schematic for a live readout — or onto a snapshot bank to add it' }, '\u283f');
    g.setAttribute('draggable', 'true');
    g.addEventListener('dragstart', e => { e.stopPropagation(); start(e); });
    g.addEventListener('pointerdown', e => e.stopPropagation());
    return g;
  };
  node.classList.add('mon-src');
  // Status rows render with `display: contents` (no box of their own), so the row itself can't be
  // grabbed. Make each cell draggable and drop a visible grip into a real (non-SVG) cell.
  if (node.classList.contains('st-item')) {
    const cells = [...node.children];
    for (const c of cells) { c.setAttribute('draggable', 'true'); c.addEventListener('dragstart', start); c.classList.add('mon-cell'); }
    const host = cells.reverse().find(c => c instanceof HTMLElement) || cells[0];
    if (host) { if (!host.style.position) host.style.position = 'relative'; host.appendChild(mkGrip(true)); }
    return node;
  }
  const interactive = node.tagName === 'BUTTON' || /\b(tog|kn|fader|sel|radio|enum-row|gc-input)\b/.test(node.className || '') || !!node.querySelector?.('button,input,svg,.sw,.sel-btn');
  if (!interactive) { node.setAttribute('draggable', 'true'); node.addEventListener('dragstart', start); }
  if (!node.style.position) node.style.position = 'relative';
  node.appendChild(mkGrip(false));
  return node;
}
function widget0(B, ctx, comp, id, name, label, compact = false) {
  const sp = B.spec(name);
  const ro = sp.mode === 'r';
  if (sp.type === 'trigger') return h('button', { class: `gc-big small${compact ? ' tiny' : ''}`, disabled: ro || null, onclick: () => ctx.send({ t: 'set', addr: `${id}.${name}`, value: true }) }, label || 'Go');
  if (sp.type === 'bool') {
    if (ro) {
      const lampEl = h('span', { class: 'led' }), word = h('span', { class: 'st-word' });
      B.watch(name, v => { lampEl.classList.toggle('on', !!v); lampEl.classList.toggle('bad', !v && /ok|safe|connected|online|running/.test(name)); word.textContent = v ? (sp.onText || 'On') : (sp.offText || 'Off'); });
      return h('div', { class: 'st-item' }, h('span', { class: 'st-label' }, label), h('span', { class: 'st-val' }, lampEl, word));
    }
    const b = h('button', { class: `tog${compact ? ' wide' : ''}${/mute/.test(name) ? ' mute' : ''}` }, h('span', { class: 'tog-name' }, compact && !label ? '' : label), h('span', { class: 'tog-state' }));
    B.watch(name, v => { b.classList.toggle('on', !!v); b.lastChild.textContent = v ? (sp.onText || 'ON') : (sp.offText || 'OFF'); });
    b.addEventListener('click', () => B.set(name, !B.get(name)));
    return b;
  }
  if (sp.type === 'enum') {
    const choices = sp.choices || [];
    if (ro || choices.length > 6) {
      if (ro) { const v = h('span', { class: 'lcd' }); B.watch(name, x => { v.textContent = String(x ?? ''); }); return h('div', { class: 'st-item' }, h('span', { class: 'st-label' }, label), v); }
      return h('div', { class: 'enum-row' }, h('span', { class: 'kn-label' }, label), choice(B, name));
    }
    const btns = choices.map(c => { const b = h('button', { class: 'sw' }, c); b.addEventListener('click', () => B.set(name, c)); return b; });
    B.watch(name, v => btns.forEach((b, i) => b.classList.toggle('on', choices[i] === v)));
    return h('div', { class: 'enum-row' }, h('span', { class: 'kn-label' }, label), h('div', { class: 'radio' }, btns));
  }
  if (sp.type === 'float' || sp.type === 'int') {
    const num = { ...sp, min: sp.min ?? 0, max: sp.max ?? 100 };
    B.ctx.specs.set(name, num);
    if (ro) {
      if (isMeterish({ ...num, name })) return h('div', { class: 'st-item' }, h('span', { class: 'st-label' }, label), meter(B, name, { height: 70, width: 10 }));
      const val = h('span', { class: 'lcd' });
      const bar = num.units === '%' || (num.max - num.min <= 1000 && num.units) ? h('div', { class: 'gauge' }, h('div', { class: 'gauge-fill' })) : null;
      B.watch(name, v => { val.textContent = `${fmt(num, Number(v))} ${unitLabel(num)}`.trim(); if (bar) bar.firstChild.style.width = `${clamp(posOf(num, Number(v)), 0, 1) * 100}%`; });
      return h('div', { class: 'st-item' }, h('span', { class: 'st-label' }, label), h('span', { class: 'st-val' }, val, bar));
    }
    if (num.units === 'dB' && /gain|level|volume|vol/.test(name)) return fader(B, name, { height: 140, label });
    const cfg = comp.config || {};
    const top = /source|input/.test(name) && Number(cfg.inputs) ? Math.min(num.max, Number(cfg.inputs)) : /output/.test(name) && Number(cfg.outputs) ? Math.min(num.max, Number(cfg.outputs)) : num.max;
    if (sp.type === 'int' && top - num.min <= 32 && (top - num.min <= 16 || /source|input|preset|select|scene/.test(name))) {
      // a source / preset selector: one button per value, like a router
      const vals = Array.from({ length: top - num.min + 1 }, (_, i) => num.min + i);
      const btns = vals.map(v => { const b = h('button', { class: 'sel-btn', title: v === 0 && num.min === 0 ? 'None' : String(v) }, v === 0 && num.min === 0 ? '✕' : String(v)); b.addEventListener('click', () => B.set(name, v)); return b; });
      B.watch(name, x => btns.forEach((b, i) => b.classList.toggle('on', vals[i] === Number(x))));
      return h('div', { class: 'sel' }, h('div', { class: 'kn-label', style: { textAlign: 'left' } }, label), h('div', { class: 'sel-grid' }, btns));
    }
    return knob(B, name, label, '#39c5cf');
  }
  // string
  if (ro) {
    const v = h('span', { class: `lcd${name === 'last_error' ? ' err' : ''}` });
    B.watch(name, x => { v.textContent = x == null || x === '' ? '—' : String(x); });
    return h('div', { class: 'st-item' }, h('span', { class: 'st-label' }, label), v);
  }
  const inp = h('input', { class: 'gc-input', placeholder: label });
  B.watch(name, v => { if (document.activeElement !== inp) inp.value = v ?? ''; });
  const go = () => ctx.send({ t: 'set', addr: `${id}.${name}`, value: inp.value });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  return h('div', { class: 'enum-row' }, h('span', { class: 'kn-label' }, label), inp, h('button', { class: 'sw on', style: { '--sw': '#a371f7' }, onclick: go }, 'SEND'));
}
