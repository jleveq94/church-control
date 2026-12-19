// The Properties panel, modelled on Q-SYS Designer's: select a block on the schematic and its properties
// show as a grid of name / value rows in collapsible sections, with a search box at the top and a
// description of the property you point at along the bottom. Select several blocks of the same type
// to change a property on all of them at once ("(mixed)" shows where they differ).
//
// A property: { key, label, desc, type: text|number|select|bool|color|textarea|readonly|action,
//   choices: [[value, label]], min, max, placeholder, get(obj), set(obj, v), redraw, rebuild, single, run(objs) }
import { DSP_KINDS, GAIN_RANGE_KINDS, dspPins } from '/shared/dsp-schema.js';
import { LOGIC_LABELS } from './catalog.js';

const collapsed = new Map(); // section title -> true when closed
let search = '';

const cfgProp = (key, label, desc, more = {}) => ({ key, label, desc, get: o => o.config?.[key], set: (o, v) => { (o.config ||= {})[key] = v; }, ...more });

export const ACCESS_CHOICES = [['none', 'None'], ['script', 'Script'], ['external', 'External'], ['all', 'All']];

function generalSection(objs, ctx) {
  const single = objs.length === 1;
  const props = [];
  if (single) props.push({ key: 'id', label: 'Code Name', type: 'text', single: true,
    desc: 'The block\'s unique name. Control addresses use it (Code Name.control), and so do the QRC API, wires, panels and snapshots. Renaming updates them all. Letters, numbers, - and _, starting with a letter.',
    get: o => o.id, set: (o, v) => ctx.rename(o.id, v) });
  props.push(
    { key: 'label', label: 'Label', type: 'text', redraw: true, placeholder: '(none)', desc: 'A friendly name shown on the block in the schematic, under its Code Name. It doesn\'t change any control address.', get: o => o.label, set: (o, v) => { o.label = v; } },
    { key: 'access', label: 'Script Access', type: 'select', choices: ACCESS_CHOICES,
      desc: 'Who can reach this block\'s controls from outside the design. None (default): nothing outside. Script: reserved for scripts. External: the QRC API (Bitfocus Companion, Crestron, AMX, Q-SYS-style control). All: everything.',
      get: o => o.access || 'none', set: (o, v) => { o.access = v; } },
    { key: 'color', label: 'Color', type: 'color', redraw: true, desc: 'The color of the block\'s title bar on the schematic. Clear it to go back to the color for its kind.', get: o => o.ui?.color || '', set: (o, v) => { (o.ui ||= {}).color = v || undefined; } },
    { key: 'notes', label: 'Notes', type: 'textarea', redraw: true, placeholder: 'What it\'s for, where it is…', desc: 'Your notes about this block. They show when you hover over it on the schematic.', get: o => o.notes, set: (o, v) => { o.notes = v || undefined; } });
  return { title: 'General', props };
}

// ---------- audio blocks ----------
const KIND_TITLES = { input: 'Dante Inputs', output: 'Dante Outputs', channel: 'Channel Strip', gain: 'Gain', mixer: 'Matrix Mixer', router: 'Router', peq: 'Parametric Equalizer', comp: 'Compressor', gate: 'Gate', limiter: 'Limiter', delay: 'Delay', meter: 'Meter', siggen: 'Signal Generator', automix: 'Gain-Sharing Automixer' };
const FIELD_DESC = {
  channels: 'How many audio channels the block has. Each channel gets its own pins and controls.',
  first: 'The first Dante Virtual Soundcard channel this block uses. With 8 channels starting at 9, it uses channels 9–16.',
  outputs: 'How many output pins the block has.',
  bands: 'How many EQ bands each channel gets (1–16). The first and last bands start as shelves.',
  maxDelay: 'The longest delay the Delay control can be set to, in milliseconds. Memory is set aside for it.',
};
function dspSections(kind, objs) {
  const k = DSP_KINDS[kind];
  const out = [];
  if (k.config.length) out.push({ title: KIND_TITLES[kind] || k.label, props: k.config.map(f => cfgProp(f.key, f.label,
    `${FIELD_DESC[f.key] || f.hint || ''} Range ${f.min}–${f.max}, default ${f.def}.${f.key === 'channels' || f.key === 'outputs' || f.key === 'bands' ? ' Changing it changes the pins and controls when you deploy; wires to pins that no longer exist are removed.' : ''}`.trim(),
    { type: 'number', min: f.min, max: f.max, placeholder: String(f.def), redraw: true, rebuild: true, get: o => o.config?.[f.key] ?? f.def })) });
  if (GAIN_RANGE_KINDS.includes(kind)) out.push({ title: 'Gain', props: [
    cfgProp('minGain', 'Min Gain (dB)', 'The bottom of the gain faders\' range, from −100 to +20 dB. Default −60 (the bottom is off).', { type: 'number', min: -100, max: 20, placeholder: '-60' }),
    cfgProp('maxGain', 'Max Gain (dB)', 'The top of the gain faders\' range, from −100 to +20 dB. Default +12. Lower it to stop anyone pushing a level too hot from a panel.', { type: 'number', min: -100, max: 20, placeholder: '12' }),
  ] });
  // channel names
  const o0 = objs[0];
  const pins = dspPins(kind, { ...o0.config, inLabels: [], outLabels: [] });
  const lists = {
    input: [['out', pins.outs, 'Channel Names']], output: [['in', pins.ins, 'Channel Names']],
    mixer: [['in', pins.ins, 'Input Names'], ['out', pins.outs, 'Output Names']], router: [['in', pins.ins, 'Input Names'], ['out', pins.outs, 'Output Names']],
    automix: [['in', pins.ins, 'Mic Names']],
  }[kind] || [];
  for (const [side, names, title] of lists) {
    if (!names.length || names.length > 128) continue;
    const key = side === 'in' ? 'inLabels' : 'outLabels';
    out.push({ title, closed: names.length > 16, props: names.map((n, i) => ({ key: `${key}.${i}`, label: n, type: 'text', placeholder: n, redraw: true,
      desc: `A name for ${n}, e.g. "Pulpit mic" or "Lobby speakers". It shows on the pin, on the block's control panel strips and in control pickers.`,
      get: o => o.config?.[key]?.[i] || '', set: (o, v) => { const c = (o.config ||= {}); const a = (c[key] ||= []); a[i] = v; while (a.length && !a[a.length - 1]) a.pop(); if (!a.length) delete c[key]; } })) });
  }
  return out;
}

// ---------- control blocks ----------
function snapshotSections(objs, ctx) {
  return [{ title: 'Snapshot Bank', props: [
    cfgProp('count', 'Number of Snapshots', 'How many snapshots the bank has, from 1 to 24. Each gets Load and Save buttons and a match state.', { type: 'number', min: 1, max: 24, placeholder: '8', redraw: true, get: o => o.config?.count ?? 8 }),
    cfgProp('ramp', 'Ramp Time (s)', 'How long a recall takes to glide to the saved values, from 0 to 60 seconds. On/off switches and choices change halfway through the ramp. Also a control (ramp) you can change live.', { type: 'number', min: 0, max: 60, placeholder: '0' }),
    cfgProp('mode', 'Mode', 'Normal: Save stores, Load recalls. Write Protect: Save buttons are disabled, so nobody overwrites a snapshot from a panel. Scene: loading a snapshot first saves the changes to the one that was loaded, like scenes on a console.', { type: 'select', choices: [['normal', 'Normal'], ['write-protect', 'Write Protect'], ['scene', 'Scene (save before switching)']], get: o => o.config?.mode || 'normal' }),
  ] }, { title: 'Contents', props: [
    { key: 'members', label: 'Controls in this bank', type: 'action', button: 'Edit…', desc: 'The controls this bank saves and recalls. Add whole blocks (every control they have) or single controls like Main.output.1.gain.',
      get: o => { const m = (o.config?.members || []).filter(Boolean); return m.length ? `${m.length} item${m.length === 1 ? '' : 's'}: ${m.slice(0, 3).join(', ')}${m.length > 3 ? '…' : ''}` : 'Empty'; },
      run: os => membersDialog(os, ctx), single: true },
  ] }];
}

function logicSections(objs) {
  const kind = objs[0].config?.kind || 'flipflop';
  const same = objs.every(o => (o.config?.kind || 'flipflop') === kind);
  const props = [cfgProp('kind', 'Logic Type', 'Flip-flop: Toggle flips the output, Set turns it on, Reset turns it off. Delay: the output follows the input after a delay. AND: on while every input is on. OR: on while any input is on. NOT: the opposite of its input. Startup trigger: fires once after the Core starts.',
    { type: 'select', choices: Object.entries(LOGIC_LABELS), redraw: true, rebuild: true, get: o => o.config?.kind || 'flipflop' })];
  if (same && (kind === 'and' || kind === 'or')) props.push(cfgProp('inputs', 'Input Count', 'How many inputs the gate has, from 2 to 16.', { type: 'number', min: 2, max: 16, placeholder: '2', redraw: true }));
  if (same && kind === 'delay') props.push(
    cfgProp('onDelay', 'On Delay (s)', 'How long the input has to stay on before the output turns on. Also a live control (on_delay).', { type: 'number', min: 0, max: 600, placeholder: '1' }),
    cfgProp('offDelay', 'Off Delay (s)', 'How long after the input turns off the output turns off. Also a live control (off_delay).', { type: 'number', min: 0, max: 600, placeholder: '0' }));
  if (same && kind === 'startup') props.push(cfgProp('delay', 'Delay After Start (s)', 'How many seconds after the Core starts the output fires. Give devices time to boot.', { type: 'number', min: 0, max: 600, placeholder: '5' }));
  return [{ title: 'Logic', props }];
}

function blockFileSections(objs, info) {
  const out = [];
  if (!info) return [{ title: 'Block', props: [{ key: 'missing', label: 'Block file', type: 'readonly', desc: 'Import this block\'s file on the Blocks tab to set it up.', get: () => 'Not imported on this Core' }] }];
  if (info.connection?.type && info.connection.type !== 'none') out.push({ title: 'Connection', props: [
    cfgProp('host', 'IP Address', 'The device\'s address on the control network (NIC 1).', { type: 'text', placeholder: '192.168.51.x' }),
    cfgProp('port', 'Port', `The device's ${info.connection.type.toUpperCase()} port.${info.connection.port ? ` Default ${info.connection.port}.` : ''}`, { type: 'number', min: 1, max: 65535, placeholder: String(info.connection.port || ''), get: o => o.config?.port ?? info.connection.port }),
  ] });
  if (info.settings?.length) out.push({ title: 'Settings', props: info.settings.map(s => cfgProp(s.key, s.label || s.key, s.hint || `${s.label || s.key}.`, {
    type: s.type === 'bool' ? 'bool' : s.type === 'enum' ? 'select' : s.type === 'int' || s.type === 'float' ? 'number' : s.type === 'password' ? 'password' : 'text',
    choices: (s.choices || []).map(c => [c, c]), min: s.min, max: s.max, placeholder: s.placeholder || (s.default != null ? String(s.default) : ''), get: o => o.config?.[s.key] ?? s.default })) });
  out.push({ title: 'About', closed: true, props: [
    { key: 'mfr', label: 'Manufacturer', type: 'readonly', desc: '', get: () => info.manufacturer || '—' },
    { key: 'ver', label: 'Block Version', type: 'readonly', desc: 'The version of the imported block file.', get: () => `${info.version || '—'} (${info.kind === 'code' ? 'code' : 'profile'})` },
    ...(info.notes ? [{ key: 'notes', label: 'Setup Notes', type: 'readonly', desc: info.notes, get: () => info.notes }] : []),
  ] });
  return out;
}

function deviceSections(type, objs, ctx) {
  const info = ctx.drivers.find(d => d.type === type);
  if (type.startsWith('block:')) return blockFileSections(objs, info);
  const edit = (label, button, desc, summary) => ({ key: `edit-${label}`, label, type: 'action', button, desc, single: true, get: summary, run: os => ctx.configDialog(os[0], label) });
  if (type === 'globalcache') return [{ title: 'Connection', props: [
    cfgProp('model', 'Model', 'Which Global Caché unit this is. It sets how many relays, sensors, IR ports and serial ports there are.', { type: 'select', choices: Object.entries(info?.models || {}), rebuild: true, redraw: true }),
    cfgProp('host', 'IP Address', 'The unit\'s address on the control network.', { type: 'text', placeholder: '192.168.51.60' }),
    cfgProp('port', 'Port', 'Always 4998 for Global Caché.', { type: 'number', placeholder: '4998' }),
  ] }, { title: 'Relays, Sensors, IR & Serial', props: [
    cfgProp('sequenceStep', 'Sequence Step (s)', 'Seconds between relays when sequence.on / sequence.off step through them (amps last on, first off).', { type: 'number', min: 0, max: 60, placeholder: '2' }),
    cfgProp('pollSeconds', 'Check States Every (s)', 'How often to ask the unit for its relay and sensor states.', { type: 'number', min: 1, max: 600, placeholder: '10' }),
    cfgProp('restoreOnReconnect', 'Restore Relays On Reconnect', 'If the unit loses power it forgets its relays; this puts them back when it reconnects.', { type: 'bool' }),
    edit('Names, IR codes and serial', 'Edit…', 'Name each relay and sensor, choose which relays are in the power sequence and their pulse times, add IR codes and set up RS-232.', o => `${(o.config?.relays || []).filter(r => r.label).length} named relays, ${(o.config?.irCommands || []).length} IR codes`),
  ] }];
  if (type === 'tcp-device') return [{ title: 'Connection', props: [
    cfgProp('protocol', 'Protocol', 'TCP keeps a connection open; UDP sends single packets.', { type: 'select', choices: [['tcp', 'TCP'], ['udp', 'UDP']], get: o => o.config?.protocol || 'tcp' }),
    cfgProp('host', 'IP Address', 'The device\'s address on the control network.', { type: 'text', placeholder: '192.168.51.50' }),
    cfgProp('port', 'Port', 'The device\'s control port (often 23 for telnet).', { type: 'number', min: 1, max: 65535, placeholder: '23' }),
    cfgProp('delimiter', 'Message End', 'What ends each message to and from the device.', { type: 'select', choices: [['cr', 'CR (\\r)'], ['lf', 'LF (\\n)'], ['crlf', 'CR LF'], ['none', 'None'], ['>', '> (Shure)']], get: o => o.config?.delimiter || 'cr' }),
  ] }, { title: 'Commands & Feedback', props: [
    edit('Commands and feedback', 'Edit…', 'Command buttons (strings to send), feedback controls, and the rules that set them from the device\'s replies.', o => `${(o.config?.commands || []).length} commands, ${(o.config?.feedback || []).length} feedback rules`),
  ] }];
  if (type === 'custom') return [{ title: 'Controls', props: [
    edit('Controls', 'Edit…', 'Your own knobs, faders, buttons and text fields: name, type, range and units for each.', o => `${(o.config?.controls || []).length} controls`),
  ] }];
  if (type === 'qsys-core') return [{ title: 'Q-SYS Core', props: [edit('Connection', 'Edit…', 'Address and login of the Q-SYS Core to bridge.', o => o.config?.host || 'Not set')] }];
  return [];
}

function stationSections(objs, ctx) {
  const s = objs[0];
  return [{ title: 'Station', props: [
    { key: 'name', label: 'Name', type: 'text', redraw: true, desc: 'The screen\'s name, e.g. "Booth iPad".', get: o => o.name, set: (o, v) => { o.name = v; } },
    { key: 'panelId', label: 'Shows Panel', type: 'select', choices: [['', '—'], ...ctx.design.panels.map(p => [p.id, p.name])], desc: 'Which panel this screen shows. Change it and deploy; the screen reloads by itself.', get: o => o.panelId || '', set: (o, v) => { o.panelId = v; } },
    { key: 'url', label: 'URL', type: 'readonly', single: true, desc: 'Open this address on the tablet or screen and add it to the home screen. It stays the same when you change which panel it shows.', get: () => `${location.origin}/p/${encodeURIComponent(s.id)}` },
  ] }];
}

export function sectionsFor(nodes, ctx) {
  const objs = nodes.map(n => n.obj), type = nodes[0].type;
  if (type === 'core') return [{ title: 'Core', props: [
    { key: 'name', label: 'Name', type: 'readonly', desc: 'Set the Core\'s name in Settings.', get: () => ctx.values['Core.name']?.v || 'This Mac mini' },
    { key: 'design', label: 'Running Design', type: 'readonly', desc: 'The design the Core is running now.', get: () => `${ctx.design.name || 'Untitled'} · version ${ctx.coreVersion ?? '—'}` },
    { key: 'what', label: 'Role', type: 'readonly', desc: 'This Mac mini runs the design: audio processing, device control on the control port, and the touch panels.', get: () => 'Audio, control and panels' },
  ] }];
  if (type === 'station') return [generalSectionFor(objs, ctx, true), ...stationSections(objs, ctx)];
  const out = [generalSection(objs, ctx)];
  if (type.startsWith('dsp-')) out.push(...dspSections(type.slice(4), objs));
  else if (type === 'snapshot-bank') out.push(...snapshotSections(objs, ctx));
  else if (type === 'logic') out.push(...logicSections(objs));
  else out.push(...deviceSections(type, objs, ctx));
  return out;
}
function generalSectionFor(objs, ctx, station) {
  const g = generalSection(objs, ctx);
  if (station) g.props = g.props.filter(p => p.key !== 'label');
  return g;
}

// ---------- rendering ----------
// ctx: { h, design, drivers, values, markDirty, pushUndo, draw, rerender, rename, configDialog, toast, description, extraSections }
export function renderProperties(container, nodes, ctx) {
  const { h } = ctx;
  const objs = nodes.map(n => n.obj);
  const sections = sectionsFor(nodes, ctx);
  const desc = h('div', { class: 'pg-desc' });
  const showDesc = (title, text) => { desc.innerHTML = ''; desc.append(h('div', { class: 'pg-desc-title' }, title), h('div', { class: 'pg-desc-text' }, text || '')); };
  const idle = () => showDesc(ctx.description.title, ctx.description.text);
  idle();

  const grid = h('div', { class: 'pg' });
  const searchIn = h('input', { class: 'pg-search', placeholder: 'Search properties', value: search, oninput: e => { search = e.target.value; filter(); } });
  const sectionEls = [];
  for (const sec of [...sections, ...(ctx.extraSections || [])]) {
    const isClosed = collapsed.has(sec.title) ? collapsed.get(sec.title) : !!sec.closed;
    const head = h('div', { class: `pg-sec${isClosed ? ' closed' : ''}` }, h('span', { class: 'pg-caret' }, '▾'), sec.title);
    const body = h('div', { class: 'pg-body' });
    if (isClosed) body.style.display = 'none';
    head.addEventListener('click', () => { const c = body.style.display !== 'none'; collapsed.set(sec.title, c); body.style.display = c ? 'none' : ''; head.classList.toggle('closed', c); });
    if (sec.element) body.append(sec.element);
    for (const p of sec.props || []) {
      if (p.single && objs.length > 1) continue;
      const row = h('div', { class: 'pg-row', 'data-label': p.label.toLowerCase() }, h('div', { class: 'pg-name', title: p.label }, p.label), h('div', { class: 'pg-val' }, editor(p, objs, ctx)));
      row.addEventListener('mouseenter', () => showDesc(p.label, p.desc));
      row.addEventListener('focusin', () => showDesc(p.label, p.desc));
      body.append(row);
    }
    sectionEls.push({ head, body, sec });
    grid.append(head, body);
  }
  grid.addEventListener('mouseleave', () => { if (!grid.contains(document.activeElement)) idle(); });
  const filter = () => {
    const q = search.trim().toLowerCase();
    for (const { head, body, sec } of sectionEls) {
      let any = !q || sec.title.toLowerCase().includes(q);
      body.querySelectorAll('.pg-row').forEach(r => { const m = !q || r.dataset.label.includes(q) || sec.title.toLowerCase().includes(q); r.style.display = m ? '' : 'none'; if (m) any = true; });
      head.style.display = any ? '' : 'none';
      if (q && any) body.style.display = ''; else if (!q) body.style.display = (collapsed.has(sec.title) ? collapsed.get(sec.title) : !!sec.closed) ? 'none' : '';
    }
  };
  filter();
  container.append(h('div', { class: 'pg-wrap' }, searchIn, grid), desc);
}

function editor(p, objs, ctx) {
  const { h } = ctx;
  const vals = objs.map(o => p.get(o));
  const mixed = vals.some(v => String(v ?? '') !== String(vals[0] ?? ''));
  const v0 = mixed ? '' : vals[0];
  const commit = v => {
    ctx.pushUndo();
    for (const o of objs) {
      const r = (p.set || ((obj, x) => { (obj.config ||= {})[p.key] = x; }))(o, v);
      if (r === false) return; // set refused (e.g. a Code Name already in use)
    }
    ctx.markDirty();
    if (p.redraw) ctx.draw();
    if (p.rebuild) ctx.rerender();
  };
  const num = x => (x === '' ? '' : Number(x));
  switch (p.type) {
    case 'readonly': return h('span', { class: 'pg-ro', title: String(v0 ?? '') }, String(v0 ?? '—'));
    case 'action': return h('div', { class: 'pg-action' }, h('span', { class: 'pg-ro', title: String(v0 ?? '') }, String(v0 ?? '')), h('button', { class: 'pg-btn', onclick: () => p.run(objs) }, p.button || 'Edit…'));
    case 'bool': {
      const c = h('input', { type: 'checkbox', checked: !!v0, onchange: e => commit(e.target.checked) });
      if (mixed) c.indeterminate = true;
      return c;
    }
    case 'select': {
      const s = h('select', { class: 'pg-in', onchange: e => commit(e.target.value) }, mixed ? h('option', { value: '', selected: true, disabled: true }, '(mixed)') : null,
        (p.choices || []).map(([v, l]) => h('option', { value: v, selected: !mixed && String(v0 ?? '') === String(v) }, l)));
      return s;
    }
    case 'color': {
      const c = h('input', { type: 'color', class: 'pg-color', value: v0 || '#7d8590', onchange: e => commit(e.target.value) });
      const clear = h('button', { class: 'pg-btn', title: 'Back to the color for this kind of block', onclick: () => commit('') }, v0 ? 'Reset' : 'Default');
      return h('div', { class: 'pg-action' }, c, clear);
    }
    case 'textarea': return h('textarea', { class: 'pg-in', rows: 2, placeholder: mixed ? '(mixed)' : p.placeholder || '', onchange: e => commit(e.target.value) }, String(v0 ?? ''));
    default: {
      const inp = h('input', { class: 'pg-in', type: p.type === 'number' ? 'number' : p.type === 'password' ? 'password' : 'text', value: v0 ?? '', placeholder: mixed ? '(mixed)' : p.placeholder || '', min: p.min, max: p.max });
      inp.addEventListener('change', () => {
        let v = p.type === 'number' ? num(inp.value) : inp.value;
        if (p.type === 'number' && v !== '' && Number.isFinite(v)) { if (p.min != null) v = Math.max(p.min, v); if (p.max != null) v = Math.min(p.max, v); inp.value = v; }
        commit(v);
      });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = v0 ?? ''; inp.blur(); } e.stopPropagation(); });
      return inp;
    }
  }
}

// ---------- dialogs ----------
export function dialog(h, title, body, onClose) {
  const close = () => { wrap.remove(); removeEventListener('keydown', key, true); onClose?.(); };
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const wrap = h('div', { class: 'pg-modal-bg', onclick: e => { if (e.target === wrap) close(); } },
    h('div', { class: 'pg-modal' }, h('div', { class: 'pg-modal-head' }, h('strong', {}, title), h('span', { style: { flex: 1 } }), h('button', { class: 'primary small', onclick: close }, 'Done')), h('div', { class: 'pg-modal-body' }, body)));
  addEventListener('keydown', key, true);
  document.body.append(wrap);
  return close;
}

function membersDialog(objs, ctx) {
  const { h } = ctx;
  const o = objs[0], cfg = (o.config ||= {});
  cfg.members ||= [];
  const list = h('div', { class: 'pg-members' });
  const paint = () => {
    list.innerHTML = '';
    if (!cfg.members.length) list.append(h('div', { class: 'muted' }, 'Empty. Add whole blocks (all their controls) or single controls.'));
    cfg.members.forEach((m, i) => list.append(h('div', { class: 'pg-member' }, h('code', {}, m), h('button', { class: 'ghost small', onclick: () => { ctx.pushUndo(); cfg.members.splice(i, 1); ctx.markDirty(); paint(); } }, 'Remove'))));
  };
  paint();
  const inp = h('input', { placeholder: 'Mixer, or Mixer.output.1.gain', list: 'pgMemberList', style: { flex: 1 } });
  const dl = h('datalist', { id: 'pgMemberList' },
    ctx.design.components.filter(c => c.id !== o.id).map(c => h('option', { value: c.id }, 'whole block')),
    [...document.querySelectorAll('#addrList option')].map(x => h('option', { value: x.value }, x.textContent)));
  const add = () => { const v = inp.value.trim(); if (v && !cfg.members.includes(v)) { ctx.pushUndo(); cfg.members.push(v); ctx.markDirty(); paint(); } inp.value = ''; inp.focus(); };
  inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') add(); });
  dialog(h, `${o.id} · Contents`, h('div', {},
    h('div', { class: 'muted', style: { marginBottom: '8px' } }, 'What this bank saves and recalls. A whole block means every control it has.'),
    list, h('div', { style: { display: 'flex', gap: '6px', marginTop: '10px' } }, inp, dl, h('button', { class: 'ghost', onclick: add }, 'Add'))), () => ctx.rerender());
}
