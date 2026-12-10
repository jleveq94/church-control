// Church Control designer: devices, wiring, panels (UCIs), stations, settings.
import { renderElement, addressesFor, ELEMENT_TYPES } from '/shared/render.js';
import { Live } from '/shared/live.js';
import { DSP_KINDS, dspPins, dspConfig } from '/shared/dsp-schema.js';
import { renderSchematic, refreshSchematic } from './schematic.js';
import { renderBlocks, blockConfigEditor, pickAndImport, dropTarget } from './blocks-ui.js';
import { renderEmulator, designFileButtons } from './emulator-ui.js';

// ---------- tiny DOM helper ----------
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
const $ = s => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 9);
function toast(msg, err = false, ms = 3500) {
  const t = h('div', { class: `toast${err ? ' err' : ''}` }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------- state ----------
let design = null, live = [], values = {}, drivers = [], dirty = false, tab = 'schematic', info = { emulate: false };
let selComp = null, selPanel = null, selPage = null, selEl = null, preview = false;
const PANEL_SIZES = [
  { label: 'Crestron TSW-1060 / TSW-1070 (1280 × 800)', w: 1280, h: 800 },
  { label: 'iPad Air / iPad 11" landscape (1180 × 820)', w: 1180, h: 820 },
  { label: 'iPad Pro 13" landscape (1376 × 1032)', w: 1376, h: 1032 },
  { label: 'iPad mini landscape (1133 × 744)', w: 1133, h: 744 },
  { label: 'Crestron TS-1070 (1920 × 1200)', w: 1920, h: 1200 },
  { label: 'Phone portrait (390 × 844)', w: 390, h: 844 },
];

function markDirty() { dirty = true; $('#deployBtn').classList.add('dirty'); }
function compDef(id) { return design.components.find(c => c.id === id); }
function liveComp(id) { return live.find(c => c.id === id); }

// ---------- data ----------
async function loadAll() {
  info = await fetch('/api/info').then(r => r.json()).catch(() => info);
  document.body.classList.toggle('emulating', !!info.emulate);
  if (info.emulate && !document.getElementById('emuBadge')) {
    const b = document.createElement('span');
    b.id = 'emuBadge'; b.className = 'emu-badge'; b.textContent = 'EMULATING';
    b.title = 'Running on this computer with simulated audio and devices. No Mac mini needed.';
    b.onclick = () => { tab = 'emulator'; render(); };
    document.querySelector('header .brand').after(b);
    document.title = 'Church Control · Emulator';
  }
  [design, drivers, live] = await Promise.all([
    fetch('/api/design').then(r => r.json()),
    fetch('/api/drivers').then(r => r.json()),
    fetch('/api/live').then(r => r.json()),
  ]);
  design.components ||= []; design.wires ||= []; design.audioWires ||= []; design.panels ||= []; design.stations ||= [];
  $('#designName').value = design.name || '';
  refreshLists();
  render();
}
async function reloadDrivers() { drivers = await fetch('/api/drivers').then(r => r.json()); }
async function refreshLive() {
  live = await fetch('/api/live').then(r => r.json());
  refreshLists();
}
function refreshLists() {
  const al = $('#addrList'); al.innerHTML = '';
  for (const c of live) for (const k of c.controls) al.append(h('option', { value: `${c.id}.${k.name}` }, `${k.type}${k.mode === 'r' ? ' · read-only' : ''}`));
  const cl = $('#compList'); cl.innerHTML = '';
  for (const c of live) cl.append(h('option', { value: c.id }, c.type));
}

async function deploy() {
  design.name = $('#designName').value || 'Untitled design';
  const r = await fetch('/api/design', { method: 'PUT', body: JSON.stringify(design) });
  const res = await r.json();
  if (!res.ok) { toast(res.errors?.join(' ') || 'Deploy failed', true, 7000); return; }
  dirty = false; $('#deployBtn').classList.remove('dirty');
  design.version = res.version;
  await refreshLive();
  render();
  toast(res.warnings?.length ? `Deployed with ${res.warnings.length} warning(s). Click "Check design" to see them.` : 'Deployed. Panels reload automatically.');
}

const liveConn = new Live({
  onStatus: ok => { $('#conn').className = `dot ${ok ? 'ok' : 'bad'}`; },
  onVals: vals => {
    Object.assign(values, vals);
    for (const [a, pl] of Object.entries(vals)) {
      document.querySelectorAll(`[data-live="${CSS.escape(a)}"]`).forEach(n => { n.textContent = pl.s === '' && typeof pl.v === 'boolean' ? String(pl.v) : (pl.s ?? String(pl.v)); });
      document.querySelectorAll(`[data-livein="${CSS.escape(a)}"]`).forEach(n => n.cc_set?.(pl));
    }
    canvasNodes.forEach(n => n.cc_addrs?.forEach(a => { if (a in vals) n.cc_update(a, vals[a]); }));
  },
  onMessage: async m => {
    if (m.t === 'structure') { await refreshLive(); if (tab === 'devices') render(); else refreshSchematic(); }
    if (m.t === 'drivers') { await reloadDrivers(); if (['schematic', 'blocks', 'devices'].includes(tab)) render(); }
  },
});
liveConn.subscribeAll();

// ---------- layout ----------
const TABS_ALL = () => info.emulate ? [['schematic', 'Schematic'], ['emulator', 'Emulator'], ...TABS.slice(1)] : TABS;
const TABS = [['schematic', 'Schematic'], ['devices', 'Devices'], ['audio', 'Audio list'], ['wiring', 'Wiring'], ['panels', 'Panels'], ['stations', 'Stations'], ['blocks', 'Blocks'], ['settings', 'Settings']];
function renderTabs() {
  const n = $('#tabs'); n.innerHTML = '';
  for (const [k, label] of TABS_ALL()) n.append(h('button', { class: tab === k ? 'active' : '', onclick: () => { tab = k; render(); } }, label));
}
function render() {
  renderTabs();
  const main = $('#main'); main.innerHTML = '';
  canvasNodes = [];
  ({ schematic: m => renderSchematic(m, schematicApi), devices: renderDevices, audio: renderAudio, wiring: renderWiring, panels: renderPanels, stations: renderStations, blocks: m => renderBlocks(m, blocksApi), emulator: m => renderEmulator(m, blocksApi), settings: renderSettings })[tab](main);
}

// ---------- reusable editors ----------
function field(label, input, hint) {
  return h('label', { class: 'f' }, h('span', {}, label), input, hint ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' } }, hint) : null);
}
function text(obj, key, attrs = {}) {
  return h('input', { value: obj[key] ?? '', ...attrs, oninput: e => { obj[key] = attrs.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value; markDirty(); attrs.after?.(); } });
}
function select(obj, key, options, after) {
  const s = h('select', { onchange: e => { obj[key] = e.target.value; markDirty(); after?.(); } });
  for (const o of options) {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    s.append(h('option', { value: v, selected: String(obj[key] ?? '') === String(v) }, l));
  }
  return s;
}
function color(obj, key, fallback, after) {
  return h('input', { type: 'color', value: obj[key] || fallback, oninput: e => { obj[key] = e.target.value; markDirty(); after?.(); } });
}
function check(obj, key, after) {
  return h('input', { type: 'checkbox', checked: !!obj[key], onchange: e => { obj[key] = e.target.checked; markDirty(); after?.(); } });
}
// rows: array of objects; cols: [{key,label,type:'text'|'number'|'select'|'check', options, width, placeholder}]
function tableEditor(rows, cols, { addLabel = 'Add row', newRow = () => ({}), onChange } = {}) {
  const wrap = h('div');
  const draw = () => {
    wrap.innerHTML = '';
    const t = h('table', { class: 't' }, h('tr', {}, cols.map(c => h('th', { style: { width: c.width || '' } }, c.label)), h('th', {})));
    rows.forEach((r, i) => {
      const tr = h('tr');
      for (const c of cols) {
        let inp;
        if (c.type === 'select') inp = select(r, c.key, c.options, onChange);
        else if (c.type === 'check') inp = check(r, c.key, onChange);
        else inp = text(r, c.key, { type: c.type === 'number' ? 'number' : 'text', placeholder: c.placeholder || '', list: c.list, step: 'any', after: onChange });
        if (c.list) inp.setAttribute('list', c.list);
        tr.append(h('td', {}, inp));
      }
      tr.append(h('td', {}, h('button', { class: 'ghost small danger', title: 'Remove', onclick: () => { rows.splice(i, 1); markDirty(); draw(); onChange?.(); } }, '✕')));
      t.append(tr);
    });
    wrap.append(t, h('button', { class: 'ghost small', style: { marginTop: '6px' }, onclick: () => { rows.push(newRow()); markDirty(); draw(); onChange?.(); } }, `+ ${addLabel}`));
  };
  draw();
  return wrap;
}
// Global Caché setup: model, address, relays (names, sequencing, pulse), IR commands, RS-232.
const GC_MODELS = {
  'itach-ip2cc': { relays: 3 }, 'flex-relay': { relays: 4, sensors: 4 }, 'gconnect-relay': { relays: 6 }, 'gc-100-12': { relays: 3, ir: ['4:1', '4:2', '4:3', '5:1', '5:2', '5:3'], serial: 2 },
  'gc-100-06': { ir: ['2:1', '2:2', '2:3'], serial: 1 }, 'itach-ip2ir': { ir: ['1:1', '1:2', '1:3'] }, 'itach-ip2sl': { serial: 1 }, 'flex-ir': { ir: ['1:1'] },
  'flex-serial': { serial: 1 }, 'gconnect-ir': { ir: ['1:1', '1:2', '1:3'] }, 'gconnect-serial': { serial: 1 },
};
function globalCacheEditor(c, box) {
  const cfg = c.config;
  const info = drivers.find(d => d.type === 'globalcache');
  const models = Object.entries(info?.models || {});
  const redraw = () => { const nb = h('div'); globalCacheEditor(c, nb); box.replaceWith(nb); box = nb; };
  const m = GC_MODELS[cfg.model] || GC_MODELS['itach-ip2cc'];
  box.append(h('div', { class: 'row' },
    field('Model', select(cfg, 'model', models, () => { markDirty(); redraw(); })),
    field('IP address (control LAN)', text(cfg, 'host', { placeholder: '192.168.51.60' })),
    field('Port', text(cfg, 'port', { type: 'number' }), 'Always 4998')));
  if (m.relays) {
    cfg.relays ||= [];
    while (cfg.relays.length < m.relays) cfg.relays.push({ label: '', sequence: true, pulseMs: 500 });
    cfg.relays.length = m.relays;
    box.append(h('h3', {}, 'Relays'),
      h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'Name each relay for what it switches (e.g. "Stage power strip", "Amp rack", "Screen down"). Controls: relay.N (on/off), relay.N.pulse, all.on / all.off, and sequence.on / sequence.off, which step through the ticked relays in order going up and in reverse going down.'));
    const t = h('table', { class: 't' }, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Name'), h('th', { style: { width: '90px' } }, 'In sequence'), h('th', { style: { width: '100px' } }, 'Pulse (ms)')));
    cfg.relays.forEach((r, i) => t.append(h('tr', {}, h('td', {}, `relay.${i + 1}`), h('td', {}, text(r, 'label', { placeholder: `Relay ${i + 1}` })), h('td', {}, check(r, 'sequence')), h('td', {}, text(r, 'pulseMs', { type: 'number' })))));
    box.append(t, h('div', { class: 'row', style: { marginTop: '8px' } },
      field('Seconds between sequence steps', text(cfg, 'sequenceStep', { type: 'number' })),
      field('Check states every (s)', text(cfg, 'pollSeconds', { type: 'number' })),
      field('Restore relays if the unit reboots', check(cfg, 'restoreOnReconnect'))));
  }
  if (m.sensors) {
    cfg.sensors ||= [];
    while (cfg.sensors.length < m.sensors) cfg.sensors.push({ label: '' });
    cfg.sensors.length = m.sensors;
    const t = h('table', { class: 't' }, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Sensor name (contact closure in)')));
    cfg.sensors.forEach((s2, i) => t.append(h('tr', {}, h('td', {}, `sensor.${i + 1}`), h('td', {}, text(s2, 'label', { placeholder: `Sensor ${i + 1}` })))));
    box.append(h('h3', {}, 'Sensors'), t);
  }
  if (m.ir) {
    box.append(h('h3', {}, 'IR commands'), h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'Paste a Global Caché code (from iLearn or the Control Tower database: "38000,1,1,341,170,…" or a full sendir line) or Pronto hex ("0000 006D …"). Each becomes a trigger ir.<name>.'),
      tableEditor(cfg.irCommands ||= [], [
        { key: 'name', label: 'Name', placeholder: 'power_on', width: '120px' }, { key: 'label', label: 'Label', width: '120px' },
        { key: 'port', label: 'IR port', type: 'select', options: m.ir, width: '80px' }, { key: 'code', label: 'Code', placeholder: '38000,1,1,341,170,22,…' },
        { key: 'repeat', label: 'Repeat', type: 'number', width: '70px' }],
        { addLabel: 'Add IR command', newRow: () => ({ name: '', label: '', port: m.ir[0], code: '', repeat: 1 }) }));
  }
  if (m.serial) {
    box.append(h('h3', {}, 'RS-232'), h('div', { class: 'row' },
      field('Baud', select(cfg, 'serialBaud', [['', 'Leave as set'], ...[1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200].map(b => [String(b), String(b)])])),
      field('Flow control', select(cfg, 'serialFlow', [['FLOW_NONE', 'None'], ['FLOW_HARDWARE', 'Hardware']])),
      field('Parity', select(cfg, 'serialParity', [['PARITY_NO', 'None'], ['PARITY_ODD', 'Odd'], ['PARITY_EVEN', 'Even']])),
      field('Message end', select(cfg, 'serialDelimiter', [['\\r', 'CR'], ['\\n', 'LF'], ['\\r\\n', 'CR LF'], ['', 'None']]))),
      m.serial > 1 ? field('Serial port', select(cfg, 'serialIndex', [['0', 'Port 1 (TCP 4999)'], ['1', 'Port 2 (TCP 5000)']])) : null,
      tableEditor(cfg.serialCommands ||= [], [{ key: 'name', label: 'Name', placeholder: 'projector_on' }, { key: 'label', label: 'Label' }, { key: 'string', label: 'String', placeholder: 'PWR ON\\r' }],
        { addLabel: 'Add serial command', newRow: () => ({ name: '', label: '', string: '' }) }));
  }
  box.append(h('div', { class: 'note' }, 'Put the unit on the control LAN (NIC 1) with a reserved address. For power strips and sequencers, wire the strip\'s remote/trigger input (or a contactor coil) to the relay contacts; never switch mains through the relay itself. These are low-voltage dry contacts (about 0.5 A on the iTach); check your model\'s datasheet.'));
}

const CONTROL_COLS = [
  { key: 'name', label: 'Name', placeholder: 'gain' },
  { key: 'type', label: 'Type', type: 'select', options: ['float', 'int', 'bool', 'trigger', 'string', 'enum'], width: '90px' },
  { key: 'min', label: 'Min', type: 'number', width: '70px' },
  { key: 'max', label: 'Max', type: 'number', width: '70px' },
  { key: 'units', label: 'Units', width: '60px' },
  { key: 'default', label: 'Start value', width: '90px' },
];

// A live control widget for testing a control from the designer.
function liveInput(addr, meta) {
  const pl = values[addr] || { v: meta.value, s: meta.string, p: meta.position };
  const send = v => liveConn.send({ t: 'set', addr, value: v });
  const ro = meta.mode === 'r';
  let el;
  if (meta.type === 'trigger') el = h('button', { class: 'ghost small', disabled: ro, onclick: () => send(true) }, 'Fire');
  else if (meta.type === 'bool') {
    el = h('input', { type: 'checkbox', checked: !!pl.v, disabled: ro, onchange: e => send(e.target.checked) });
    el.cc_set = p => { el.checked = !!p.v; };
  } else if ((meta.type === 'float' || meta.type === 'int') && !ro) {
    const r = h('input', { type: 'range', min: 0, max: 1, step: 0.001, value: pl.p, oninput: e => liveConn.send({ t: 'setpos', addr, pos: Number(e.target.value) }) });
    r.cc_set = p => { if (document.activeElement !== r) r.value = p.p; };
    r.dataset.livein = addr;
    el = h('div', { class: 'live-input' }, r);
    return el;
  } else if (!ro) {
    el = h('input', { value: pl.v ?? '', placeholder: meta.type === 'enum' ? (meta.choices || []).join(' / ') : 'type and press Enter', onkeydown: e => { if (e.key === 'Enter') send(e.target.value); } });
  } else el = h('span', { class: 'muted' }, 'read-only');
  if (el.cc_set) el.dataset.livein = addr;
  return el;
}

// What the schematic editor needs from the designer.
const schematicApi = {
  get design() { return design; }, get live() { return live; }, get drivers() { return drivers; }, values,
  h, field, text, select, check, toast, markDirty, configEditor, liveControls, makeComponent,
  send: m => liveConn.send(m),
  tab: () => tab,
  pickImport: () => pickAndImport(blocksApi),
  dropTarget: el => dropTarget(el, blocksApi),
};
const blocksApi = {
  h, field, text, select, check, toast, markDirty,
  design: () => design, drivers: () => drivers, reloadDrivers, render: () => render(), reload: () => loadAll(),
};

// ---------- Devices ----------
function makeComponent(type) {
  const dspKind = type.startsWith('dsp-') ? type.slice(4) : null;
  const blockInfo = type.startsWith('block:') ? drivers.find(d => d.type === type) : null;
  const base = blockInfo ? (blockInfo.prefix || (blockInfo.label.match(/[A-Za-z][A-Za-z0-9]*/g) || ['Device']).slice(0, 2).join('').slice(0, 14)) : dspKind ? DSP_KINDS[dspKind].prefix : ({ custom: 'Controls', 'tcp-device': 'Device', globalcache: 'iTach', 'qsys-core': 'QSYS', 'snapshot-bank': 'Snapshots', logic: 'Logic' }[type] || 'Item');
  let n = 1; while (base + n === 'Core' || design.components.some(c => c.id === `${base}${n}`) || design.stations.some(s => s.id === `${base}${n}`)) n++;
  const c = { id: `${base}${n}`, type, label: '', access: 'none', config: {} };
  if (type === 'custom') c.config.controls = [];
  if (type === 'tcp-device') Object.assign(c.config, { protocol: 'tcp', host: '', port: 23, delimiter: 'cr', commands: [], feedback: [], controls: [] });
  if (type === 'qsys-core') Object.assign(c.config, { host: '', port: 1710, user: '', password: '', components: '' });
  if (type === 'snapshot-bank') Object.assign(c.config, { count: 8, ramp: 0, mode: 'normal', members: [] });
  if (type === 'logic') Object.assign(c.config, { kind: 'flipflop' });
  if (blockInfo) { c.config.host = ''; if (blockInfo.connection?.port) c.config.port = blockInfo.connection.port; for (const st of blockInfo.settings || []) if (st.default != null) c.config[st.key] = st.default; c.access = 'external'; }
  if (type === 'globalcache') Object.assign(c.config, { host: '', port: 4998, model: 'itach-ip2cc', relays: [], irCommands: [], serialCommands: [], pollSeconds: 5, restoreOnReconnect: true, sequenceStep: 2 });
  if (dspKind) { Object.assign(c.config, dspConfig(dspKind, {})); c.access = 'external'; }
  return c;
}
function newComponent(type) {
  const c = makeComponent(type);
  design.components.push(c);
  selComp = c.id;
  markDirty();
  render();
}

function renderDevices(main) {
  const left = h('div', { class: 'col left' }, h('div', { class: 'pad' },
    h('h2', {}, 'Devices & blocks'),
    h('select', { onchange: e => { if (e.target.value) newComponent(e.target.value); } },
      h('option', { value: '' }, '+ Add…'),
      h('optgroup', { label: 'Devices, logic and snapshots' }, drivers.filter(d => d.group !== 'audio').map(d => h('option', { value: d.type }, d.label))),
      h('optgroup', { label: 'Audio processing (runs on this Mac mini)' }, drivers.filter(d => d.group === 'audio').map(d => h('option', { value: d.type }, d.label.replace('Audio · ', ''))))),
  ));
  const list = h('div', { class: 'list pad', style: { paddingTop: 0 } });
  const core = liveComp('Core');
  if (core) list.append(h('div', { class: `item${selComp === 'Core' ? ' sel' : ''}`, onclick: () => { selComp = 'Core'; render(); } },
    h('span', { class: `dot ${core.status?.online && core.controls.find(k => k.name === 'ok')?.value ? 'ok' : 'bad'}` }),
    h('div', {}, h('div', {}, 'Core'), h('div', { class: 'sub' }, `This Mac mini · ${core.controls.find(k => k.name === 'status')?.value || ''}`))));
  for (const c of design.components) {
    const st = liveComp(c.id)?.status;
    list.append(h('div', { class: `item${selComp === c.id ? ' sel' : ''}`, onclick: () => { selComp = c.id; render(); } },
      h('span', { class: `dot ${st ? (st.online ? 'ok' : 'bad') : ''}` }),
      h('div', {}, h('div', {}, c.id), h('div', { class: 'sub' }, (drivers.find(d => d.type === c.type)?.label || c.type) + (st?.text ? ` · ${st.text}` : '')))));
  }
  if (!design.components.length) list.append(h('div', { class: 'muted' }, 'Nothing yet. Add a network device, custom controls, logic or a snapshot bank.'));
  left.append(list);

  const center = h('div', { class: 'col fill' });
  if (selComp === 'Core') {
    const pad = h('div', { class: 'pad', style: { maxWidth: '980px' } });
    pad.append(h('h2', {}, 'Core'), h('div', { class: 'muted', style: { marginBottom: '12px' } },
      'This Mac mini is the core: it runs the design, talks to every device on the control port (NIC 1), carries Dante on NIC 2, and serves the panels. Bind Core.* controls to a panel for a status page. External systems reach these over QRC as component "Core".'));
    pad.append(liveControls('Core'));
    center.append(pad); main.append(left, center); return;
  }
  const c = compDef(selComp);
  if (!c) { center.append(h('div', { class: 'pad muted' }, 'Select or add a device.')); main.append(left, center); return; }
  const info = drivers.find(d => d.type === c.type);
  const pad = h('div', { class: 'pad', style: { maxWidth: '980px' } });
  pad.append(h('h2', {}, `${c.id}`), h('div', { class: 'muted', style: { marginBottom: '12px' } }, info?.description || ''));
  pad.append(h('div', { class: 'row' },
    field('Code name', text(c, 'id', { after: (() => { let prev = c.id; return () => { for (const w of design.audioWires) { if (w.from === prev) w.from = c.id; if (w.to === prev) w.to = c.id; } prev = c.id; selComp = c.id; }; })() }), 'Unique. Used in control addresses like Code.control'),
    field('Label', text(c, 'label')),
    field('External access', select(c, 'access', [['none', 'None'], ['script', 'Scripts only'], ['external', 'External API (QRC)'], ['all', 'All']]), 'Lets Companion / Crestron reach it over the QRC API'),
  ));
  pad.append(configEditor(c));
  pad.append(h('div', { class: 'row', style: { marginTop: '16px' } },
    h('div', {}, h('button', { class: 'ghost danger', onclick: () => { if (confirm(`Delete ${c.id}?`)) { design.components = design.components.filter(x => x !== c); selComp = null; markDirty(); render(); } } }, 'Delete component'))));
  pad.append(liveControls(c.id));
  center.append(pad);
  main.append(left, center);
}

function configEditor(c) {
  const cfg = c.config ||= {};
  const box = h('div');
  if (c.type.startsWith('dsp-')) {
    const kind = c.type.slice(4), fields = DSP_KINDS[kind].config;
    if (fields.length) box.append(h('h3', {}, 'Setup'), h('div', { class: 'row' }, fields.map(f => field(f.label, text(cfg, f.key, { type: 'number', min: f.min, max: f.max, after: () => { const pinsNow = dspPins(kind, cfg); pinNote.textContent = pinText(pinsNow); } }), f.hint || `${f.min}–${f.max}`))));
    const pinText = pn => `${pn.ins.length} input${pn.ins.length === 1 ? '' : 's'}, ${pn.outs.length} output${pn.outs.length === 1 ? '' : 's'}. Connect them on the Audio tab. Deploy to apply.`;
    const pinNote = h('div', { class: 'muted', style: { marginTop: '6px' } }, pinText(dspPins(kind, cfg)));
    box.append(pinNote);
    return box;
  }
  if (c.type === 'custom') {
    cfg.controls ||= [];
    box.append(h('h3', {}, 'Controls'),
      h('div', { class: 'row', style: { marginBottom: '8px' } },
        h('div', {}, h('button', { class: 'ghost small', onclick: () => { cfg.controls.push(...presetMixer()); markDirty(); render(); } }, 'Add test mixer (8 ch)'), ' ',
          h('button', { class: 'ghost small', onclick: () => { cfg.controls.push(...presetLights()); markDirty(); render(); } }, 'Add room lights'))),
      tableEditor(cfg.controls, CONTROL_COLS, { addLabel: 'Add control', newRow: () => ({ name: '', type: 'float', min: 0, max: 1 }) }));
  }
  if (c.type === 'tcp-device') {
    box.append(h('div', { class: 'row' },
      field('Protocol', select(cfg, 'protocol', [['tcp', 'TCP'], ['udp', 'UDP']])),
      field('IP address', text(cfg, 'host', { placeholder: '192.168.51.50' })),
      field('Port', text(cfg, 'port', { type: 'number' })),
      field('Message end', select(cfg, 'delimiter', [['cr', 'CR (\\r)'], ['lf', 'LF (\\n)'], ['crlf', 'CR LF'], ['none', 'None'], ['>', '> (Shure)']]))));
    box.append(h('div', { class: 'note' }, 'Strings accept \\r \\n \\t and \\xNN escapes, e.g. "PWR ON\\r" or "\\x02\\x30\\x03". Use the tx control below to send any string by hand.'));
    box.append(h('h3', {}, 'Command buttons'), tableEditor(cfg.commands ||= [], [
      { key: 'name', label: 'Control name', placeholder: 'power_on' }, { key: 'label', label: 'Label' }, { key: 'string', label: 'String to send', placeholder: 'PWR ON\\r' }],
      { addLabel: 'Add command', newRow: () => ({ name: '', label: '', string: '' }) }));
    box.append(h('h3', {}, 'Feedback controls'), tableEditor(cfg.controls ||= [], CONTROL_COLS, { addLabel: 'Add feedback control', newRow: () => ({ name: '', type: 'string' }) }));
    box.append(h('h3', {}, 'Feedback rules'), h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'When a reply matches the pattern (regular expression), set the control. Value: a fixed value, $1 for the first captured group, or blank for the first group.'),
      tableEditor(cfg.feedback ||= [], [{ key: 'match', label: 'Reply pattern', placeholder: 'PWR=(\\d)' }, { key: 'control', label: 'Control' }, { key: 'value', label: 'Value', placeholder: '$1' }],
        { addLabel: 'Add rule', newRow: () => ({ match: '', control: '', value: '' }) }));
  }
  if (c.type === 'globalcache') globalCacheEditor(c, box);
  if (c.type.startsWith('block:')) blockConfigEditor(c, box, blocksApi);
  if (c.type === 'qsys-core') {
    box.append(h('div', { class: 'row' },
      field('Core IP (control LAN)', text(cfg, 'host', { placeholder: 'LAN B address' })),
      field('Port', text(cfg, 'port', { type: 'number' })),
      field('Username', text(cfg, 'user', { placeholder: 'optional' })),
      field('PIN / password', text(cfg, 'password', { type: 'password' }))));
    box.append(field('Only these components (code names, comma separated)', text(cfg, 'components', { placeholder: 'leave blank for all accessible components' })),
      h('div', { class: 'note' }, 'In Q-SYS Designer set each component\'s Script Access to External or All, or it won\'t be visible here. Controls appear as ', h('b', {}, `${c.id}.<Component>:<control>`), ' after you deploy.'));
  }
  if (c.type === 'snapshot-bank') {
    box.append(h('div', { class: 'row' },
      field('Snapshots', text(cfg, 'count', { type: 'number', min: 1, max: 24 })),
      field('Default ramp (s)', text(cfg, 'ramp', { type: 'number' })),
      field('Mode', select(cfg, 'mode', [['normal', 'Normal'], ['write-protect', 'Write-protect'], ['scene', 'Scene (save before switching)']]))));
    cfg.members ||= [];
    const chips = h('div');
    const drawChips = () => { chips.innerHTML = ''; cfg.members.forEach((m, i) => chips.append(h('span', { class: 'chip' }, m, h('button', { onclick: () => { cfg.members.splice(i, 1); markDirty(); drawChips(); } }, '✕')))); if (!cfg.members.length) chips.append(h('span', { class: 'muted' }, 'Empty — add the controls or whole components this bank should recall.')); };
    drawChips();
    const inp = h('input', { placeholder: 'Mixer.gain.1 or a whole component like Mixer', list: 'addrList' });
    box.append(h('h3', {}, 'What this bank holds'), chips, h('div', { class: 'row', style: { marginTop: '6px' } }, inp,
      h('div', { style: { flex: 'none' } }, h('button', { class: 'ghost', onclick: () => { const v = inp.value.trim(); if (v && !cfg.members.includes(v)) { cfg.members.push(v); markDirty(); drawChips(); inp.value = ''; } } }, 'Add'))));
    box.append(h('div', { class: 'note' }, 'Panel snapshot buttons: tap loads, hold 2 seconds saves (if allowed). Colors: grey empty, slate saved, blue loaded, amber changed since loading.'));
  }
  if (c.type === 'logic') {
    box.append(h('div', { class: 'row' }, field('Kind', select(cfg, 'kind', [['flipflop', 'Flip-flop (toggle / set / reset)'], ['delay', 'Delay'], ['and', 'AND'], ['or', 'OR'], ['not', 'NOT'], ['startup', 'Startup trigger']], () => render()))));
    if (cfg.kind === 'and' || cfg.kind === 'or') box.append(field('Inputs', text(cfg, 'inputs', { type: 'number', min: 2, max: 16 })));
    if (cfg.kind === 'delay') box.append(h('div', { class: 'row' }, field('On delay (s)', text(cfg, 'onDelay', { type: 'number' })), field('Off delay (s)', text(cfg, 'offDelay', { type: 'number' }))));
    if (cfg.kind === 'startup') box.append(field('Fire this many seconds after boot', text(cfg, 'delay', { type: 'number' })));
  }
  return box;
}

function presetMixer() {
  const out = [];
  for (let i = 1; i <= 8; i++) out.push({ name: `gain.${i}`, type: 'float', min: -60, max: 12, units: 'dB', default: 0 }, { name: `mute.${i}`, type: 'bool' });
  out.push({ name: 'master', type: 'float', min: -60, max: 12, units: 'dB', default: 0 }, { name: 'master_mute', type: 'bool' }, { name: 'level', type: 'float', min: 0, max: 1, label: 'Test meter' });
  return out;
}
function presetLights() {
  return [{ name: 'house', type: 'float', min: 0, max: 100, units: '%', default: 100 }, { name: 'stage', type: 'float', min: 0, max: 100, units: '%' }, { name: 'walkin', type: 'trigger' }, { name: 'service', type: 'trigger' }];
}

function liveControls(id) {
  const lc = liveComp(id);
  const box = h('div', {}, h('h3', {}, 'Live controls'));
  if (!lc) { box.append(h('div', { class: 'muted' }, 'Deploy to see this component\'s controls and test them.')); return box; }
  if (!lc.controls.length) { box.append(h('div', { class: 'muted' }, 'No controls yet.')); return box; }
  const t = h('table', { class: 't' }, h('tr', {}, h('th', {}, 'Address'), h('th', {}, 'Type'), h('th', { style: { width: '160px' } }, 'Value'), h('th', { style: { width: '220px' } }, 'Test')));
  for (const k of lc.controls.slice(0, 600)) {
    const addr = `${id}.${k.name}`;
    const pl = values[addr];
    t.append(h('tr', {}, h('td', {}, h('code', {}, addr)), h('td', { class: 'muted' }, k.type + (k.mode === 'r' ? ' · read-only' : '')),
      h('td', { class: 'val', 'data-live': addr }, pl ? pl.s || String(pl.v) : k.string || String(k.value)), h('td', {}, liveInput(addr, k))));
  }
  box.append(t);
  if (lc.controls.length > 600) box.append(h('div', { class: 'muted' }, `Showing 600 of ${lc.controls.length} controls.`));
  return box;
}

// ---------- Wiring ----------
function renderWiring(main) {
  const pad = h('div', { class: 'pad', style: { maxWidth: '1000px' } });
  pad.append(h('h2', {}, 'Wiring'), h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'When the source control changes, the destination gets the same value. Use it to tie logic, devices and custom controls together.'));
  pad.append(tableEditor(design.wires, [
    { key: 'from', label: 'Source control', list: 'addrList', placeholder: 'Lights.service' },
    { key: 'to', label: 'Destination control', list: 'addrList', placeholder: 'Scenes.load.1' },
    { key: 'invert', label: 'Invert', type: 'check', width: '60px' }],
    { addLabel: 'Add wire', newRow: () => ({ from: '', to: '', invert: false }) }));
  main.append(h('div', { class: 'col fill' }, pad));
}

// ---------- Audio (signal flow) ----------
let audioStatus = null;
function dspBlocks() { return design.components.filter(c => c.type.startsWith('dsp-')); }
function sourceOf(to, toPin) { return design.audioWires.find(w => w.to === to && Number(w.toPin) === toPin); }
function setSource(to, toPin, value) {
  design.audioWires = design.audioWires.filter(w => !(w.to === to && Number(w.toPin) === toPin));
  if (value) { const [from, fromPin] = value.split('|'); design.audioWires.push({ from, fromPin: Number(fromPin), to, toPin }); }
  markDirty();
}
function renderAudio(main) {
  const blocks = dspBlocks();
  const pad = h('div', { class: 'pad', style: { maxWidth: '1100px' } });
  const status = h('div', { class: 'muted', style: { marginBottom: '12px' } }, 'Checking the audio engine…');
  fetch('/api/audio').then(r => r.json()).then(a => {
    audioStatus = a;
    status.innerHTML = '';
    status.append(h('span', { class: `dot ${a.state === 'running' ? 'ok' : 'bad'}`, style: { display: 'inline-block', marginRight: '6px' } }),
      a.state === 'running' ? `Audio engine running: ${a.text} · DSP load ${Math.round(a.cpu)}%` : `Audio engine: ${a.text}`);
  }).catch(() => {});
  pad.append(h('h2', {}, 'Audio'),
    h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'This Mac mini is the audio processor, like a Q-SYS Core. Audio comes in from Dante, runs through the blocks you add on the Devices tab (Add → Audio processing), and goes back out to Dante. Pick where each input gets its audio. Each input takes one source; an output can feed many inputs. Save & Deploy to apply.'),
    status);
  if (!blocks.length) { pad.append(h('div', { class: 'muted' }, 'No audio blocks yet. On the Devices tab, Add → Audio processing → Dante inputs, then a mixer, then Dante outputs.')); main.append(h('div', { class: 'col fill' }, pad)); return; }
  // every output pin, for the source pickers
  const sources = [];
  for (const b of blocks) { const pn = dspPins(b.type.slice(4), b.config); pn.outs.forEach((name, i) => sources.push({ value: `${b.id}|${i + 1}`, label: `${b.id} · ${name}`, block: b.id })); }
  const feeds = new Map();
  for (const w of design.audioWires) { const k = `${w.from}|${w.fromPin}`; if (!feeds.has(k)) feeds.set(k, []); feeds.get(k).push(`${w.to} ${w.toPin}`); }
  for (const b of blocks) {
    const kind = b.type.slice(4), pn = dspPins(kind, b.config);
    const card = h('div', { style: { border: '1px solid var(--line)', borderRadius: '8px', padding: '10px 12px', margin: '10px 0', background: 'var(--panel)' } });
    card.append(h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '10px' } },
      h('strong', {}, b.id), h('span', { class: 'muted' }, `${DSP_KINDS[kind].label}${b.label ? ' · ' + b.label : ''}`),
      h('span', { style: { flex: 1 } }),
      h('button', { class: 'ghost small', onclick: () => { selComp = b.id; tab = 'devices'; render(); } }, 'Controls')));
    if (pn.ins.length) {
      const others = blocks.filter(x => x.id !== b.id && dspPins(x.type.slice(4), x.config).outs.length);
      const bulk = h('select', { onchange: e => {
        const src = blocks.find(x => x.id === e.target.value); if (!src) return;
        const outs = dspPins(src.type.slice(4), src.config).outs.length;
        for (let i = 1; i <= Math.min(outs, pn.ins.length); i++) setSource(b.id, i, `${src.id}|${i}`);
        render();
      } }, h('option', { value: '' }, 'Wire inputs 1, 2, 3… from…'), others.map(x => h('option', { value: x.id }, x.id)));
      const t = h('table', { class: 't', style: { marginTop: '6px' } }, h('tr', {}, h('th', { style: { width: '160px' } }, 'Input'), h('th', {}, 'Gets audio from'), h('th', { style: { width: '230px' } }, bulk)));
      pn.ins.forEach((name, i) => {
        const cur = sourceOf(b.id, i + 1);
        const sel = h('select', { onchange: e => { setSource(b.id, i + 1, e.target.value); render(); } },
          h('option', { value: '' }, '— nothing —'),
          sources.filter(sx => sx.block !== b.id).map(sx => h('option', { value: sx.value, selected: cur && `${cur.from}|${cur.fromPin}` === sx.value }, sx.label)));
        t.append(h('tr', {}, h('td', {}, name), h('td', { colSpan: 2 }, sel)));
      });
      card.append(t);
    }
    if (pn.outs.length) {
      const outs = pn.outs.map((name, i) => { const f = feeds.get(`${b.id}|${i + 1}`); return `${name} → ${f ? f.join(', ') : 'nothing'}`; });
      card.append(h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } }, outs.join(' · ')));
    }
    pad.append(card);
  }
  main.append(h('div', { class: 'col fill', style: { overflow: 'auto' } }, pad));
}

// ---------- Panels (UCI builder) ----------
let canvasNodes = [];
function panelDef() { return design.panels.find(p => p.id === selPanel); }
function pageDef() { return panelDef()?.pages.find(p => p.id === selPage); }

function newPanel() {
  const size = PANEL_SIZES[0];
  const p = { id: `panel-${uid()}`, name: `Panel ${design.panels.length + 1}`, width: size.w, height: size.h, background: '#0d0f13', pages: [{ id: uid(), name: 'Home', elements: [] }] };
  design.panels.push(p);
  selPanel = p.id; selPage = p.pages[0].id; selEl = null;
  markDirty(); render();
}

function renderPanels(main) {
  if (!panelDef()) { selPanel = design.panels[0]?.id || null; selPage = design.panels[0]?.pages[0]?.id || null; }
  const p = panelDef();
  if (p && !pageDef()) selPage = p.pages[0]?.id;
  // left: panels, pages, palette
  const left = h('div', { class: 'col left' });
  const lp = h('div', { class: 'pad' }, h('h2', {}, 'Panels'));
  const plist = h('div', { class: 'list' });
  for (const x of design.panels) plist.append(h('div', { class: `item${x.id === selPanel ? ' sel' : ''}`, onclick: () => { selPanel = x.id; selPage = x.pages[0]?.id; selEl = null; render(); } }, h('div', {}, h('div', {}, x.name), h('div', { class: 'sub' }, `${x.width} × ${x.height} · ${x.pages.length} page(s)`))));
  lp.append(plist, h('button', { class: 'ghost small', onclick: newPanel }, '+ New panel'));
  left.append(lp);
  if (p) {
    const pg = h('div', { class: 'pad', style: { paddingTop: 0 } }, h('h3', {}, 'Pages'));
    const pgl = h('div', { class: 'list' });
    p.pages.forEach((x, i) => pgl.append(h('div', { class: `item${x.id === selPage ? ' sel' : ''}`, onclick: () => { selPage = x.id; selEl = null; render(); } },
      h('div', { style: { flex: 1 } }, x.name),
      i > 0 ? h('button', { class: 'ghost small', title: 'Move up', onclick: e => { e.stopPropagation(); p.pages.splice(i - 1, 0, p.pages.splice(i, 1)[0]); markDirty(); render(); } }, '↑') : null)));
    pg.append(pgl, h('button', { class: 'ghost small', onclick: () => { const np = { id: uid(), name: `Page ${p.pages.length + 1}`, elements: [] }; p.pages.push(np); selPage = np.id; selEl = null; markDirty(); render(); } }, '+ Add page'));
    left.append(pg);
    const pal = h('div', { class: 'pad palette', style: { paddingTop: 0 } }, h('h3', {}, 'Add element'));
    for (const [type, def] of Object.entries(ELEMENT_TYPES)) pal.append(h('button', { class: 'ghost', disabled: !pageDef(), onclick: () => addElement(type) }, def.label));
    left.append(pal);
  }
  // center: toolbar + canvas
  const center = h('div', { class: 'col fill', style: { display: 'flex', flexDirection: 'column' } });
  if (!p) {
    center.append(h('div', { class: 'pad' }, h('p', {}, 'No panels yet.'), h('button', { class: 'primary', onclick: newPanel }, 'Create a panel')));
    main.append(left, center);
    return;
  }
  const station = design.stations.find(s => s.panelId === p.id);
  center.append(h('div', { class: 'toolbar' },
    h('label', {}, h('input', { type: 'checkbox', checked: preview, onchange: e => { preview = e.target.checked; selEl = null; render(); } }), ' Live test mode'),
    h('span', { class: 'muted' }, preview ? 'Buttons and faders control the real system.' : 'Drag to move, corner to resize, arrows to nudge, Delete to remove.'),
    h('span', { class: 'spacer' }),
    h('a', { href: `/uci/${encodeURIComponent(p.id)}`, target: '_blank' }, 'Open panel in new tab'),
    station ? h('a', { href: `/p/${encodeURIComponent(station.id)}`, target: '_blank', style: { marginLeft: '10px' } }, `Station: ${station.id}`) : null));
  const wrap = h('div', { class: 'canvas-wrap' });
  center.append(wrap);
  requestAnimationFrame(() => drawCanvas(wrap));
  // right: properties
  const right = h('div', { class: 'col right' }, h('div', { class: 'pad' }, propsEditor()));
  main.append(left, center, right);
}

function addElement(type) {
  const page = pageDef(), p = panelDef();
  const def = ELEMENT_TYPES[type];
  const n = page.elements.length;
  const el = { id: uid(), type, x: Math.min(p.width - def.w, 40 + (n % 6) * 24), y: Math.min(p.height - def.h, 40 + (n % 6) * 24), w: def.w, h: def.h, bind: '', style: {}, ...structuredClone(def.defaults) };
  if (type === 'nav') el.page = p.pages[0]?.name || '';
  page.elements.push(el);
  selEl = el.id;
  markDirty(); render();
}

function drawCanvas(wrap) {
  const p = panelDef(), page = pageDef();
  if (!p || !page) return;
  const avail = Math.max(200, wrap.clientWidth - 48);
  const scale = Math.min(1, avail / p.width);
  const outer = h('div', { style: { width: `${p.width * scale}px`, height: `${p.height * scale}px`, flex: 'none' } });
  const canvas = h('div', { class: `canvas${preview ? '' : ' editing'}`, style: { width: `${p.width}px`, height: `${p.height}px`, transform: `scale(${scale})`, transformOrigin: '0 0', background: page.background || p.background || '#0d0f13' } });
  outer.append(canvas);
  wrap.innerHTML = '';
  wrap.append(outer);
  canvasNodes = [];
  const ctx = {
    interactive: preview,
    send: msg => liveConn.send(msg),
    navigate: name => { const t = p.pages.find(x => x.name === name); if (t) { selPage = t.id; render(); } },
    currentPage: () => page.name,
  };
  for (const el of page.elements) {
    const n = renderElement(el, ctx);
    n.cc_addrs = addressesFor(el);
    n.cc_addrs.forEach(a => values[a] && n.cc_update(a, values[a]));
    if (!preview) attachEditHandlers(n, el, scale, p);
    if (el.id === selEl && !preview) { n.classList.add('sel'); n.append(resizeHandle(n, el, scale, p)); }
    canvas.append(n);
    canvasNodes.push(n);
  }
  if (!preview) canvas.addEventListener('pointerdown', e => { if (e.target === canvas) { selEl = null; render(); } });
}

const SNAP = 8;
const snap = v => Math.round(v / SNAP) * SNAP;
function attachEditHandlers(node, el, scale, p) {
  node.addEventListener('pointerdown', e => {
    if (e.target.classList.contains('handle')) return;
    e.preventDefault(); e.stopPropagation();
    if (selEl !== el.id) { selEl = el.id; render(); return; }
    const sx = e.clientX, sy = e.clientY, ox = el.x, oy = el.y;
    node.setPointerCapture(e.pointerId);
    const move = ev => {
      el.x = Math.max(0, Math.min(p.width - el.w, snap(ox + (ev.clientX - sx) / scale)));
      el.y = Math.max(0, Math.min(p.height - el.h, snap(oy + (ev.clientY - sy) / scale)));
      node.style.left = `${el.x}px`; node.style.top = `${el.y}px`;
    };
    const up = () => { node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up); markDirty(); refreshProps(); };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
  });
}
function resizeHandle(node, el, scale, p) {
  const hd = h('div', { class: 'handle' });
  hd.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, ow = el.w, oh = el.h;
    hd.setPointerCapture(e.pointerId);
    const move = ev => {
      el.w = Math.max(16, Math.min(p.width - el.x, snap(ow + (ev.clientX - sx) / scale)));
      el.h = Math.max(16, Math.min(p.height - el.y, snap(oh + (ev.clientY - sy) / scale)));
      node.style.width = `${el.w}px`; node.style.height = `${el.h}px`;
    };
    const up = () => { hd.removeEventListener('pointermove', move); hd.removeEventListener('pointerup', up); markDirty(); render(); };
    hd.addEventListener('pointermove', move);
    hd.addEventListener('pointerup', up);
  });
  return hd;
}
function refreshProps() { const r = document.querySelector('.col.right .pad'); if (r) { r.innerHTML = ''; r.append(propsEditor()); } }

document.addEventListener('keydown', e => {
  if (tab !== 'panels' || preview || !selEl || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  const page = pageDef(); const el = page?.elements.find(x => x.id === selEl); if (!el) return;
  const step = e.shiftKey ? 1 : SNAP;
  if (e.key === 'Delete' || e.key === 'Backspace') { page.elements = page.elements.filter(x => x !== el); selEl = null; markDirty(); render(); e.preventDefault(); return; }
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (d) { el.x = Math.max(0, el.x + d[0]); el.y = Math.max(0, el.y + d[1]); markDirty(); render(); e.preventDefault(); }
});

function propsEditor() {
  const p = panelDef(), page = pageDef();
  const box = h('div');
  const el = page?.elements.find(x => x.id === selEl);
  const rerender = () => render();
  if (!el) {
    if (!p) return box;
    box.append(h('h2', {}, 'Panel'), field('Name', text(p, 'name')),
      field('Screen size', select({ s: `${p.width}x${p.height}` }, 's', [...PANEL_SIZES.map(s => [`${s.w}x${s.h}`, s.label]), ...(PANEL_SIZES.some(s => p.width === s.w && p.height === s.h) ? [] : [[`${p.width}x${p.height}`, `Custom (${p.width} × ${p.height})`]])])),
      h('div', { class: 'row' }, field('Width', text(p, 'width', { type: 'number', after: rerender })), field('Height', text(p, 'height', { type: 'number', after: rerender }))),
      field('Background', color(p, 'background', '#0d0f13', rerender)));
    // make size preset work
    box.querySelector('select').onchange = e => { const [w, hh] = e.target.value.split('x').map(Number); p.width = w; p.height = hh; markDirty(); render(); };
    if (page) box.append(h('h2', { style: { marginTop: '20px' } }, 'Page'), field('Page name', text(page, 'name', { after: () => {} }), 'Page buttons and stations refer to pages by name.'),
      h('button', { class: 'ghost small', onclick: () => { const c = structuredClone(page); c.id = uid(); c.name += ' copy'; c.elements.forEach(x => x.id = uid()); p.pages.push(c); selPage = c.id; markDirty(); render(); } }, 'Duplicate page'), ' ',
      p.pages.length > 1 ? h('button', { class: 'ghost small danger', onclick: () => { if (confirm(`Delete page ${page.name}?`)) { p.pages = p.pages.filter(x => x !== page); selPage = p.pages[0].id; markDirty(); render(); } } }, 'Delete page') : null);
    box.append(h('h2', { style: { marginTop: '20px' } }, ''), h('button', { class: 'ghost small danger', onclick: () => { if (confirm(`Delete panel ${p.name}?`)) { design.panels = design.panels.filter(x => x !== p); selPanel = null; markDirty(); render(); } } }, 'Delete panel'));
    return box;
  }
  el.style ||= {};
  box.append(h('h2', {}, ELEMENT_TYPES[el.type]?.label || el.type));
  if (!['meter', 'led'].includes(el.type)) box.append(field('Text', text(el, 'label', { after: rerender })));
  if (!['label', 'nav', 'snapshot'].includes(el.type)) {
    const bindIn = text(el, 'bind', { list: 'addrList', placeholder: 'Component.control', after: rerender });
    bindIn.setAttribute('list', 'addrList');
    const meta = findMeta(el.bind);
    box.append(field('Control', bindIn, el.bind ? (meta ? `${meta.type}${meta.mode === 'r' ? ', read-only' : ''} · now ${values[el.bind]?.s ?? meta.string}` : 'Not found in the running design (deploy first?)') : 'Pick from the list or type an address.'));
  }
  if (el.type === 'button') {
    box.append(field('Behavior', select(el, 'mode', [['toggle', 'Toggle (on/off)'], ['momentary', 'Momentary (on while held)'], ['trigger', 'Trigger (fire once)'], ['set', 'Set a value (radio button)'], ['step', 'Step up/down']], rerender)));
    if (el.mode === 'set') box.append(field('Value to set', text(el, 'value'), 'Lights up while the control equals this value. Several buttons with different values act as radio buttons.'));
    if (el.mode === 'step') box.append(field('Step by', text(el, 'step', { type: 'number' }), 'e.g. 1 or -1 (dB for gain controls)'));
    if ((el.mode || 'toggle') === 'toggle') box.append(field('Light when off', check(el, 'invert', rerender), 'For mute controls: the button lights when the sound is ON (mute = false).'));
    box.append(field('Show value', check(el, 'showValue', rerender)));
  }
  if (el.type === 'fader' || el.type === 'meter') box.append(field('Orientation', select(el, 'orientation', [['vertical', 'Vertical'], ['horizontal', 'Horizontal']], rerender)));
  if (el.type === 'nav') box.append(field('Go to page', select(el, 'page', p.pages.map(x => x.name), rerender)));
  if (el.type === 'snapshot') {
    box.append(field('Snapshot bank', select(el, 'bank', ['', ...design.components.filter(c => c.type === 'snapshot-bank').map(c => c.id)], rerender)),
      field('Snapshot number', text(el, 'index', { type: 'number', min: 1, max: 24, after: rerender })),
      field('Hold 2 s to save', check(el, 'allowSave')));
  }
  box.append(h('h3', {}, 'Look'),
    h('div', { class: 'row' }, field('On color', color(el.style, 'onColor', '#2f7df6', rerender)), field('Off color', color(el.style, 'offColor', '#2a2f3a', rerender))),
    h('div', { class: 'row' }, field('Text color', color(el.style, 'textColor', '#f2f4f8', rerender)), field('Text size', text(el.style, 'fontSize', { type: 'number', placeholder: el.type === 'label' ? '22' : '18', after: rerender }))),
    h('div', { class: 'row' }, field('Corner radius', text(el.style, 'radius', { type: 'number', placeholder: '12', after: rerender })), el.type === 'label' ? field('Align', select(el.style, 'align', ['center', 'left', 'right'], rerender)) : h('div')),
    h('h3', {}, 'Position'),
    h('div', { class: 'row' }, field('X', text(el, 'x', { type: 'number', after: rerender })), field('Y', text(el, 'y', { type: 'number', after: rerender }))),
    h('div', { class: 'row' }, field('W', text(el, 'w', { type: 'number', after: rerender })), field('H', text(el, 'h', { type: 'number', after: rerender }))),
    h('div', {}, h('button', { class: 'ghost small', onclick: () => { const c = structuredClone(el); c.id = uid(); c.x += 16; c.y += 16; page.elements.push(c); selEl = c.id; markDirty(); render(); } }, 'Duplicate'), ' ',
      h('button', { class: 'ghost small danger', onclick: () => { page.elements = page.elements.filter(x => x !== el); selEl = null; markDirty(); render(); } }, 'Delete')));
  return box;
}
function findMeta(addr) {
  if (!addr) return null;
  const i = addr.indexOf('.');
  return liveComp(addr.slice(0, i))?.controls.find(k => k.name === addr.slice(i + 1));
}

// ---------- Stations ----------
function renderStations(main) {
  const pad = h('div', { class: 'pad', style: { maxWidth: '1100px' } });
  pad.append(h('h2', {}, 'Panel stations'), h('div', { class: 'muted', style: { marginBottom: '10px' } },
    'One station per physical screen. Each gets a permanent URL. Change which panel it shows here, then deploy; the screen reloads by itself.'));
  const t = h('table', { class: 't' }, h('tr', {}, ['', 'Code name', 'Name', 'Panel', 'PIN', 'Idle (s)', 'Idle page', 'URL', ''].map(x => h('th', {}, x))));
  design.stations.forEach((s, i) => {
    const panel = design.panels.find(p => p.id === s.panelId);
    const url = `${location.origin}/p/${encodeURIComponent(s.id)}`;
    const online = values[`${s.id}.online`]?.v;
    t.append(h('tr', {},
      h('td', {}, h('span', { class: `dot ${online ? 'ok' : ''}`, title: online ? 'Online' : 'Offline' })),
      h('td', {}, text(s, 'id')), h('td', {}, text(s, 'name')),
      h('td', {}, select(s, 'panelId', [['', '—'], ...design.panels.map(p => [p.id, p.name])], () => render())),
      h('td', { style: { width: '90px' } }, text(s, 'pin', { placeholder: 'none' })),
      h('td', { style: { width: '80px' } }, text(s, 'idleSeconds', { type: 'number' })),
      h('td', {}, select(s, 'idlePage', ['', ...(panel?.pages || []).map(p => p.name)])),
      h('td', {}, h('a', { href: url, target: '_blank' }, url)),
      h('td', {}, h('button', { class: 'ghost small danger', onclick: () => { design.stations.splice(i, 1); markDirty(); render(); } }, '✕'))));
  });
  pad.append(t, h('button', { class: 'ghost small', style: { marginTop: '8px' }, onclick: () => {
    let n = 1; while (design.stations.some(s => s.id === `Station${n}`) || design.components.some(c => c.id === `Station${n}`)) n++;
    design.stations.push({ id: `Station${n}`, name: `Station ${n}`, panelId: design.panels[0]?.id || '', pin: '', idleSeconds: 0, idlePage: '' });
    markDirty(); render();
  } }, '+ Add station'));
  pad.append(h('h3', {}, 'Setting up screens'),
    h('div', { class: 'note' }, h('b', {}, 'iPad: '), 'open the station URL in Safari → Share → Add to Home Screen, then lock it with Guided Access (Settings → Accessibility → Guided Access). Turn Auto-Lock off.'),
    h('div', { class: 'note' }, h('b', {}, 'Crestron TSW-1060: '), 'needs the CH5 panel shell (coming in the next build). For a quick bench test you can try the EMS app mode with the station URL over http.'),
    h('div', { class: 'note' }, h('b', {}, 'Logic: '), 'every station is also a component with online, clients, touch and page controls. Set ', h('code', {}, '<Station>.page'), ' from logic or a button to change what a screen shows.'));
  main.append(h('div', { class: 'col fill' }, pad));
}

// ---------- Settings ----------
async function renderSettings(main) {
  const pad = h('div', { class: 'pad', style: { maxWidth: '820px' } });
  main.append(h('div', { class: 'col fill' }, pad));
  const [cfg, ifs, chk] = await Promise.all([fetch('/api/config').then(r => r.json()), fetch('/api/interfaces').then(r => r.json()), fetch('/api/check').then(r => r.json())]);
  const ifOptions = [['0.0.0.0', 'All ports (testing only)'], ...ifs.map(i => [i.address, `${i.name} · ${i.address}`])];
  pad.append(h('h2', {}, 'Network ports'),
    h('div', { class: 'note' }, 'NIC 1 (control) carries panels, the designer, the API and all device control. NIC 2 is reserved for Dante and is never used by this server.'),
    h('div', { class: 'row' }, field('Control port address (NIC 1)', select(cfg.control, 'bindAddress', ifOptions)), field('Dante port address (NIC 2)', select(cfg.dante, 'interfaceAddress', [['', 'Not set'], ...ifs.map(i => [i.address, `${i.name} · ${i.address}`])]))),
    h('div', { class: 'row' }, field('HTTP port', text(cfg.control, 'httpPort', { type: 'number' })), field('HTTPS port', text(cfg.control, 'httpsPort', { type: 'number' })), field('Host name', text(cfg.control, 'hostname', { placeholder: 'control.faithchurch.internal' }))),
    h('div', { class: 'row' }, field('Server certificate file', text(cfg.control, 'certFile', { placeholder: 'data/certs/server.crt' })), field('Server key file', text(cfg.control, 'keyFile', { placeholder: 'data/certs/server.key' }))),
    field('Root CA file (offered at /ca.crt for iPads)', text(cfg.control, 'caFile', { placeholder: 'data/certs/faith-root-ca.crt' })),
    h('h3', {}, 'Design file'),
    h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'Save the whole design (schematic, wiring, panels, stations) as a file, or load one, for example a design you built in the emulator on your laptop.'),
    designFileButtons(blocksApi),
    h('h3', {}, 'Audio engine (this Mac mini is the DSP)'),
    h('div', { class: 'note' }, 'Audio goes in and out through Dante Virtual Soundcard. In DVS, choose the Dante port (NIC 2), 48 kHz, and the channel count below. Run `make` in the engine folder once to build the engine.'),
    h('div', { class: 'row' }, field('Enabled', check(cfg.audio, 'enabled')), field('Audio device name contains', text(cfg.audio, 'device', { placeholder: 'Dante Virtual Soundcard' })), field('Sample rate', select(cfg.audio, 'rate', [[48000, '48 kHz'], [96000, '96 kHz']]))),
    h('div', { class: 'row' }, field('Block size (samples)', select(cfg.audio, 'block', [[32, '32 (0.7 ms)'], [64, '64 (1.3 ms)'], [128, '128 (2.7 ms)'], [256, '256 (5.3 ms)']]), 'Smaller = less latency, more CPU'), field('Engine control port (localhost only)', text(cfg.audio, 'port', { type: 'number' }))),
    h('h3', {}, 'External control API (QRC-compatible)'),
    h('div', { class: 'row' }, field('Enabled', check(cfg.api, 'enabled')), field('TCP port', text(cfg.api, 'qrcPort', { type: 'number' }))),
    h('button', { class: 'primary', onclick: async () => { const r = await fetch('/api/config', { method: 'PUT', body: JSON.stringify(cfg) }).then(r => r.json()); toast(r.note || 'Saved'); } }, 'Save settings'),
    h('span', { class: 'muted', style: { marginLeft: '10px' } }, 'Restart the runtime after changing network settings.'));
  pad.append(h('h3', {}, 'Design check'), chk.warnings.length ? h('ul', { class: 'warnbox' }, chk.warnings.map(w => h('li', {}, w))) : h('div', { class: 'note' }, 'No problems found.'));
}

// ---------- header actions ----------
$('#deployBtn').onclick = deploy;
$('#designName').oninput = markDirty;
$('#checkBtn').onclick = async () => {
  const r = await fetch('/api/check').then(r => r.json());
  toast(r.warnings.length ? r.warnings.join('\n') : 'No problems found.', false, r.warnings.length ? 9000 : 2500);
};
addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
addEventListener('resize', () => { if (tab === 'panels') render(); });

loadAll();
