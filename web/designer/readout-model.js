// The rules behind readouts (controls dragged out of a block's control panel onto the schematic):
// which styles suit a control, how a group keeps its layout, and what a snapshot bank can hold.
// No browser code and no imports, so the tests can load it in Node.

export const MAX_GROUP = 100;

const isNum = m => m.type === 'float' || m.type === 'int';
const isMeter = (m, name) => m.mode === 'r' && isNum(m) && (/(^|\.)(meter|level|peak|gr|rms)(\.|$)/.test(name) || m.units === 'dB');
// Ramp buttons act while they're held, so a latching button would leave them running.
const isHeld = name => /(^|\.)(increase|decrease)$/.test(name);

// The styles a control can be drawn as: [[value, label]], the usual one first. 'auto' in the result
// means "the same widget as the control panel" (source selectors, choices, text entry).
export function styleChoices(meta, name = '') {
  if (!meta) return [];
  const ro = meta.mode === 'r';
  if (meta.type === 'trigger') return [['button', 'Button']];
  if (meta.type === 'bool') {
    if (ro) return [['led', 'LED'], ['text', 'Text']];
    const on = [['button', 'Button (on/off)'], ['momentary', 'Button (while held)']];
    return [...(isHeld(name) ? on.reverse() : on), ['led', 'LED (view only)'], ['text', 'Text (view only)']];
  }
  if (isNum(meta)) {
    if (ro) return isMeter(meta, name) ? [['meter', 'Meter'], ['text', 'Text']] : [['text', 'Text'], ['meter', 'Meter']];
    const dB = meta.units === 'dB' && /gain|level|volume|vol/.test(name);
    const selector = meta.type === 'int' && (meta.max ?? 100) - (meta.min ?? 0) <= 16;
    const list = dB ? [['fader', 'Fader'], ['knob', 'Knob']] : [['knob', 'Knob'], ['fader', 'Fader']];
    return [...(selector ? [['auto', 'Buttons']] : []), ...list, ['text', 'Text (click to type)'], ['meter', 'Meter (view only)']];
  }
  if (meta.type === 'enum') return ro ? [['text', 'Text']] : [['auto', 'Buttons'], ['combo', 'Drop-down'], ['text', 'Text (view only)']];
  return ro ? [['text', 'Text']] : [['auto', 'Text entry'], ['text', 'Text (view only)']];
}
export const defaultStyle = (meta, name) => styleChoices(meta, name)[0]?.[0] || 'auto';

// The style a readout is drawn in. One nobody has restyled or resized keeps the control panel's own
// widget ('auto'); a compact or resized one needs a style that scales.
export function resolveStyle(mo, meta, name) {
  const choices = styleChoices(meta, name).map(c => c[0]);
  if (mo.style && choices.includes(mo.style)) return mo.style;
  if (choices[0] === 'momentary') return 'momentary';
  return mo.look === 'plain' || mo.ui?.w || mo.ui?.h ? choices[0] || 'auto' : 'auto';
}

const MIN = { text: [96, 24], led: [96, 24], button: [64, 32], momentary: [64, 32], knob: [66, 86], fader: [52, 130], meter: [60, 90], combo: [96, 32], auto: [120, 40] };
export const minSize = style => { const [w, h] = MIN[style] || MIN.auto; return { w, h }; };

// Lay a group out as it was in the control panel. rects: [{x, y, w, h}] in panel pixels. Items keep
// their places; where one had to grow and now overlaps, it moves right (if it was to the right) or down.
export function placeGroup(rects, gap = 6) {
  const order = rects.map((r, i) => ({ ...r, i, sx: r.x, sw: r.sw ?? r.w })).sort((a, b) => a.y - b.y || a.x - b.x);
  const placed = [];
  for (const r of order) {
    for (let guard = 0; guard < 2000; guard++) {
      const o = placed.find(q => r.x < q.x + q.w + gap && r.x + r.w + gap > q.x && r.y < q.y + q.h + gap && r.y + r.h + gap > q.y);
      if (!o) break;
      if (r.sx >= o.sx + o.sw - 1) r.x = o.x + o.w + gap; else r.y = o.y + o.h + gap;
    }
    placed.push(r);
  }
  const out = [];
  for (const r of placed) out[r.i] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
  return out;
}

// Snapshots save settings you can change: not read-only statuses and meters, and not triggers.
// A control we know nothing about yet (its block isn't running) gets the benefit of the doubt.
export const canSnapshot = meta => !meta || (meta.mode !== 'r' && meta.type !== 'trigger');

// Sort what was dropped on a bank. binds: ['Comp.control' | 'Comp']; metaOf(bind) -> its spec;
// controlsOf(id) -> the block's controls. Returns { add, members, readOnly, already }.
export function enrolPlan(members, binds, metaOf, controlsOf) {
  let next = [...members];
  const add = [], readOnly = [], already = [];
  for (const b of binds) {
    const whole = !b.includes('.'), base = b.split('.')[0];
    const list = whole ? controlsOf(b) : null;
    if (whole ? list?.length && !list.some(canSnapshot) : !canSnapshot(metaOf(b))) { readOnly.push(b); continue; }
    if (next.includes(b) || (!whole && next.includes(base))) { already.push(b); continue; }
    if (whole) next = next.filter(m => String(m).split('.')[0] !== base); // the block covers its single controls
    next.push(b); add.push(b);
  }
  return { add, members: next, readOnly, already };
}
