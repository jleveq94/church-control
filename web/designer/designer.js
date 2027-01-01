// Church Control designer: devices, wiring, panels (UCIs), stations, settings.
import { Live } from '/shared/live.js';
import { DSP_KINDS, dspPins, dspConfig } from '/shared/dsp-schema.js';
import { renderSchematic, refreshSchematic } from './schematic.js';
import { openPicker } from './picker.js';
import { dialog } from './properties.js';
import { syncFlags } from '/shared/flags.js';
import { renderBlocks, blockConfigEditor, pickAndImport, dropTarget } from './blocks-ui.js';
import { renderEmulator, designFileButtons } from './emulator-ui.js';
import { renderPanels, panelCanvasNodes, addComponentToPanel } from './panel-editor.js';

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
let selComp = null;
let baseVersion = null;   // the Core's design version this edit started from
let deploying = false;

// ---------- unsaved work (kept in this browser until you Save to Core or Load from Core) ----------
const DRAFT_KEY = `cc-draft:${location.host}`;
let draftTimer = 0;
function writeDraft() { clearTimeout(draftTimer); draftTimer = 0; try { design.name = $('#designName').value || design.name; localStorage.setItem(DRAFT_KEY, JSON.stringify({ design, baseVersion, savedAt: Date.now() })); } catch {} }
function saveDraft() { clearTimeout(draftTimer); draftTimer = setTimeout(writeDraft, 400); }
function clearDraft() { clearTimeout(draftTimer); try { localStorage.removeItem(DRAFT_KEY); } catch {} }
// The Mac app asks this before it closes the designer window or quits.
window.ccHasUnsavedChanges = () => dirty;
function readDraft() { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; } }
function setDirty(v) {
  dirty = v;
  $('#deployBtn').classList.toggle('dirty', v);
  const st = $('#coreState');
  if (st) { st.textContent = v ? 'Unsaved changes' : (baseVersion ? `In sync with Core · v${baseVersion}` : ''); st.classList.toggle('dirty', v); st.title = v ? 'Your changes are kept in this browser. Save to Core & Run (F5) runs them; Load from Core (F8) throws them away.' : 'The designer shows the design running on the Core.'; }
}
function normalize(d) {
  d.components ||= []; d.wires ||= []; d.audioWires ||= []; d.panels ||= []; d.stations ||= []; d.monitors ||= [];
  d.globalSnapshots ||= { count: 8 };
  if (!Array.isArray(d.schematicPages) || !d.schematicPages.length) d.schematicPages = [{ id: 'p1', name: 'Page 1' }];
  syncFlags(d);
  return d;
}
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleString(); };

// Every change goes through here: flags (signal names) are turned back into wires first.
function markDirty() { if (design) syncFlags(design); setDirty(true); saveDraft(); }
function compDef(id) { return design.components.find(c => c.id === id); }
function liveComp(id) { return live.find(c => c.id === id); }

// System mute: a red badge in the header while every Dante output is muted; click it to unmute.
function paintSystemMute(on) {
  let b = document.getElementById('sysMuteBadge');
  if (!on) { b?.remove(); return; }
  if (b) return;
  b = document.createElement('button');
  b.id = 'sysMuteBadge'; b.className = 'sysmute-badge'; b.textContent = 'SYSTEM MUTE';
  b.title = 'Every Dante output is muted (Core → System mute). Click to unmute.';
  b.onclick = () => { if (confirm('Unmute all Dante outputs?')) liveConn.send({ t: 'set', addr: 'Core.system_mute', value: false }); };
  (document.getElementById('emuBadge') || document.querySelector('header .brand')).after(b);
}

// ---------- data ----------
async function loadAll() {
  info = await fetch('/api/info').then(r => r.json()).catch(() => info);
  document.body.classList.toggle('emulating', !!info.emulate);
  paintWhere();
  if (remoteCore && !info.emulate && info.name) document.title = `${info.name} · Church Control`;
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
  normalize(design);
  baseVersion = design.version ?? null;
  // Unsaved edits from last time? Offer them back, like reopening a design file.
  const draft = readDraft();
  let restored = false;
  if (draft?.design) {
    if (draft.baseVersion === baseVersion) restored = true;
    else restored = confirm(`You have unsaved changes from ${ago(draft.savedAt)}, made to version ${draft.baseVersion ?? '—'} of the design. The Core has since been given version ${baseVersion ?? '—'}${design.deployedAt ? ` (${new Date(design.deployedAt).toLocaleString()})` : ''}.\n\nOK: keep editing your changes (saving them to the Core will replace its newer design).\nCancel: throw them away and load the design running on the Core.`);
    if (restored) { design = normalize(draft.design); baseVersion = draft.baseVersion ?? baseVersion; }
    else clearDraft();
  }
  $('#designName').value = design.name || '';
  setDirty(restored);
  if (restored) toast(`Restored your unsaved changes from ${ago(draft.savedAt)}. Save to Core & Run (F5) to run them, or Load from Core (F8) to throw them away.`, false, 7000);
  refreshLists();
  render();
}

// Q-SYS "Load from Core & Connect": throw away local edits and open the design the Core is running.
// File > Load from Core & Connect (F8): like Q-SYS, a list of Cores with their status and the design
// each runs; pick one and load its design. This server is the one Core.
async function loadFromCore() {
  const [core, about] = await Promise.all([fetch('/api/design').then(r => r.json()).catch(() => null), fetch('/api/info').then(r => r.json()).catch(() => null)]);
  const ok = !!core && Array.isArray(core.components);
  const name = values['Core.name']?.v || 'This Mac mini';
  const status = !core ? ['err', 'Error', 'Designer can\'t reach this Core on the network.'] : !ok ? ['err', 'Error', 'The Core isn\'t running a design.'] : ['ok', about?.emulate ? 'Available (emulating)' : 'Available', 'The Core is online.'];
  let close;
  const load = async () => {
    close();
    design = normalize(core); baseVersion = core.version ?? null;
    clearDraft();
    $('#designName').value = design.name || '';
    setDirty(false);
    await refreshLive();
    render();
    toast(`Loaded "${design.name || 'Untitled design'}" (version ${baseVersion ?? '—'}) from the Core.`);
  };
  const row = h('tr', { class: 'lc-row sel', title: status[2], ondblclick: () => ok && load() },
    h('td', {}, h('span', { class: `lc-dot ${status[0]}` }), status[1]),
    h('td', {}, h('strong', {}, name), h('div', { class: 'muted' }, location.host)),
    h('td', {}, ok ? core.name || 'Untitled design' : '—'),
    h('td', {}, ok ? `v${core.version ?? '—'}` : '—'),
    h('td', {}, ok && core.deployedAt ? new Date(core.deployedAt).toLocaleString() : '—'),
    h('td', {}, 'LAN / Local'));
  const body = h('div', { class: 'lc' },
    h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Choose a Core to load the design it is running. You can then change controls live, edit the design, and Save to Core & Run (F5) when you are ready.'),
    h('table', { class: 't lc-table' }, h('tr', {}, ['Status', 'Core', 'Running design', 'Version', 'Saved', 'Path'].map(x => h('th', {}, x))), row),
    dirty ? h('div', { class: 'lc-warn' }, 'You have unsaved changes. Loading from the Core throws them away. To keep them, close this and Save to Core & Run, or File ▸ Save design file.') : null,
    h('div', { class: 'lc-actions' },
      h('button', { class: 'ghost', title: 'Settings for this Core: name, network, audio, updates', onclick: () => { close(); tab = 'settings'; render(); } }, 'Manage Core'),
      h('span', { style: { flex: 1 } }),
      h('button', { class: 'primary', disabled: !ok, onclick: load }, dirty ? 'Discard Changes & Load' : 'Load From Selected Core')));
  close = dialog(h, 'Load from Core & Connect', body, null, { closeLabel: 'Cancel' });
}

// File > New / Open / Save: design files on this computer.
function newDesign() {
  if (dirty && !confirm('Throw away your unsaved changes and start a new, empty design? (The Core keeps running its design until you Save to Core & Run.)')) return;
  design = normalize({ name: 'Untitled design', version: design.version });
  $('#designName').value = design.name;
  markDirty(); render();
}
function openDesignFile() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,.ccdesign';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    let d; try { d = JSON.parse(await f.text()); } catch { toast('That file isn\'t a design (not JSON).', true); return; }
    if (d.design && Array.isArray(d.design.components)) d = d.design;
    if (!Array.isArray(d.components)) { toast('That file isn\'t a Church Control design.', true); return; }
    if (dirty && !confirm(`Throw away your unsaved changes and open "${d.name || f.name}"?`)) return;
    design = normalize(d);
    $('#designName').value = design.name || '';
    markDirty(); render();
    toast(`Opened "${design.name || f.name}". It isn't running yet: Save to Core & Run (F5) to run it.`, false, 6000);
  };
  inp.click();
}
function saveDesignFile() {
  design.name = $('#designName').value || design.name || 'Untitled design';
  const blob = new Blob([JSON.stringify(design, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(design.name || 'design').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'design'} ${new Date().toISOString().slice(0, 10)}.ccdesign.json`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Saved a copy of this design to your Downloads.');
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

// Q-SYS "Save to Core & Run": send the design to the Core and run it.
async function deploy() {
  design.name = $('#designName').value || 'Untitled design';
  deploying = true;
  const put = force => fetch(`/api/design?base=${baseVersion ?? ''}${force ? '&force=1' : ''}`, { method: 'PUT', headers: { 'X-CC-Client': CLIENT_NAME }, body: JSON.stringify(design) });
  let r = await put(false).catch(() => null);
  if (r?.status === 409) {
    // Someone else (another Mac, or another window) saved to the Core after this design was loaded.
    const c = await r.json();
    if (!confirm(`The Core's design has changed since you loaded it: it now runs version ${c.version}${c.deployedBy ? `, saved from ${c.deployedBy}` : ''}${c.deployedAt ? ` at ${new Date(c.deployedAt).toLocaleString()}` : ''}. You started from version ${baseVersion}.\n\nOK: replace it with your design (their changes are lost).\nCancel: keep editing (Load from Core shows theirs, but throws yours away; File → Save design to file keeps a copy of yours first).`)) { deploying = false; return; }
    r = await put(true).catch(() => null);
  }
  setTimeout(() => { deploying = false; }, 1500);
  if (!r) { toast(`Couldn't reach the Core${info.name ? ` "${info.name}"` : ''}. Your changes are kept here as a draft.`, true, 7000); return; }
  const res = await r.json();
  if (!res.ok) { toast(res.errors?.join(' ') || 'Not saved to the Core.', true, 7000); return; }
  design.version = res.version; baseVersion = res.version;
  clearDraft();
  setDirty(false);
  await refreshLive();
  render();
  toast(res.warnings?.length ? `Saved to the Core and running (version ${res.version}), with ${res.warnings.length} warning(s). Click "Check design" to see them.` : `Saved to the Core and running (version ${res.version}). Panels reload automatically.`);
}

// Who this designer is, so other designers open on the same Core can see it. The Mac app sets
// window.ccClientName to the computer's name; in a browser it's the browser and system.
const CLIENT_NAME = window.ccClientName || (() => {
  const ua = navigator.userAgent, os = /iPad/.test(ua) ? 'iPad' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux PC' : 'computer';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  return `${br} on a ${os}`;
})();
const CLIENT_ID = (() => { try { let id = sessionStorage.getItem('cc-client-id'); if (!id) sessionStorage.setItem('cc-client-id', id = Math.random().toString(36).slice(2, 10)); return id; } catch { return Math.random().toString(36).slice(2, 10); } })();
const remoteCore = !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

// Header: which Core this designer edits (when it's another computer) and who else has it open.
let otherDesigners = [];
function paintWhere() {
  const el = document.getElementById('whereBadge') || (() => {
    const b = document.createElement('span'); b.id = 'whereBadge'; b.className = 'where-badge';
    document.getElementById('conn').before(b); return b;
  })();
  el.innerHTML = '';
  if (remoteCore && !info.emulate) el.append(h('span', { class: 'where-core', title: `This designer edits the Core at ${location.host}. Save to Core & Run sends your changes there.` }, `⇄ ${info.name || location.hostname}`));
  if (otherDesigners.length) el.append(h('span', { class: 'where-others', title: `Also open on:\n${otherDesigners.map(d => `• ${d.name}${d.ip ? ` (${d.ip.replace(/^::ffff:/, '')})` : ''}`).join('\n')}\n\nIf two people change the design, the second to save is asked before replacing the first one's changes.` },
    `👥 ${otherDesigners.length === 1 ? otherDesigners[0].name : `${otherDesigners.length} others`} also editing`));
}

const liveConn = new Live({
  hello: { role: 'designer', client: CLIENT_NAME, id: CLIENT_ID },
  onStatus: ok => { $('#conn').className = `dot ${ok ? 'ok' : 'bad'}`; $('#conn').title = ok ? `Connected to the Core${info.name ? ` "${info.name}"` : ''} (${location.host})` : `Not connected to the Core at ${location.host}: retrying…`; },
  onVals: vals => {
    Object.assign(values, vals);
    if ('Core.system_mute' in vals) paintSystemMute(!!vals['Core.system_mute'].v);
    for (const [a, pl] of Object.entries(vals)) {
      document.querySelectorAll(`[data-live="${CSS.escape(a)}"]`).forEach(n => { n.textContent = pl.s === '' && typeof pl.v === 'boolean' ? String(pl.v) : (pl.s ?? String(pl.v)); });
      document.querySelectorAll(`[data-livein="${CSS.escape(a)}"]`).forEach(n => n.cc_set?.(pl));
    }
    if (tab === 'panels') panelCanvasNodes().forEach(n => n.cc_addrs?.forEach(a => { if (a in vals) n.cc_update(a, vals[a]); }));
  },
  onMessage: async m => {
    if (m.t === 'reload' && !deploying) {
      const core = await fetch('/api/design').then(r => r.json()).catch(() => null);
      if (core && core.version !== baseVersion) {
        if (!dirty) { design = normalize(core); baseVersion = core.version; $('#designName').value = design.name || ''; setDirty(false); await refreshLive(); render(); toast(`Someone saved version ${core.version} to the Core; showing it now.`, false, 6000); }
        else toast(`Someone saved version ${core.version} to the Core while you were editing. Load from Core (F8) to get it, or Save to Core & Run (F5) to replace it with yours.`, true, 9000);
      }
    }
    if (m.t === 'designers') { otherDesigners = (m.list || []).filter(d => d.id !== CLIENT_ID); paintWhere(); }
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
  ({ schematic: m => renderSchematic(m, schematicApi), devices: renderDevices, audio: renderAudio, wiring: renderWiring, panels: m => renderPanels(m, panelApi), stations: renderStations, blocks: m => renderBlocks(m, blocksApi), emulator: m => renderEmulator(m, blocksApi), settings: renderSettings })[tab](main);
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
function tableEditor(rows, cols, { addLabel = 'Add row', newRow = () => ({}), onChange, commit } = {}) {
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
      tr.append(h('td', {}, h('button', { class: 'ghost small danger', title: 'Remove', onclick: () => { rows.splice(i, 1); commit?.(); markDirty(); draw(); onChange?.(); } }, '✕')));
      t.append(tr);
    });
    wrap.append(t, h('button', { class: 'ghost small', style: { marginTop: '6px' }, onclick: () => { rows.push(newRow()); commit?.(); markDirty(); draw(); onChange?.(); } }, `+ ${addLabel}`));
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
  h, field, text, select, color, check, toast, markDirty, configEditor, liveControls, makeComponent,
  send: m => liveConn.send(m),
  tab: () => tab,
  pickImport: () => pickAndImport(blocksApi),
  dropTarget: el => dropTarget(el, blocksApi),
};
// What the panel (UCI) builder needs from the designer.
const panelApi = {
  get design() { return design; }, get live() { return live; }, get drivers() { return drivers; }, values,
  h, field, text, select, color, check, toast, markDirty,
  send: m => liveConn.send(m),
  tab: () => tab, setTab: t => { tab = t; render(); }, render: () => render(),
};
schematicApi.addToPanel = (id, target) => addComponentToPanel(panelApi, id, target);
const blocksApi = {
  h, field, text, select, check, toast, markDirty,
  design: () => design, drivers: () => drivers, reloadDrivers, render: () => render(), reload: () => loadAll(),
};

// ---------- Devices ----------
function makeComponent(type) {
  const dspKind = type.startsWith('dsp-') ? type.slice(4) : null;
  const blockInfo = type.startsWith('block:') ? drivers.find(d => d.type === type) : null;
  const base = blockInfo ? (blockInfo.prefix || (blockInfo.label.match(/[A-Za-z][A-Za-z0-9]*/g) || ['Device']).slice(0, 2).join('').slice(0, 14)) : dspKind ? DSP_KINDS[dspKind].prefix : ({ custom: 'Controls', 'tcp-device': 'Device', globalcache: 'iTach', 'qsys-core': 'QSYS', 'snapshot-bank': 'Snapshots', logic: 'Logic', sacn: 'Lights' }[type] || 'Item');
  let n = 1; while (base + n === 'Core' || design.components.some(c => c.id === `${base}${n}`) || design.stations.some(s => s.id === `${base}${n}`)) n++;
  const c = { id: `${base}${n}`, type, label: '', access: 'none', config: {} };
  if (type === 'custom') c.config.controls = [];
  if (type === 'tcp-device') Object.assign(c.config, { protocol: 'tcp', host: '', port: 23, delimiter: 'cr', commands: [], feedback: [], controls: [] });
  if (type === 'qsys-core') Object.assign(c.config, { host: '', port: 1710, user: '', password: '', components: '' });
  if (type === 'snapshot-bank') Object.assign(c.config, { count: 8, ramp: 0, mode: 'normal', members: [] });
  if (type === 'logic') Object.assign(c.config, { kind: 'flipflop' });
  if (type === 'sacn') { Object.assign(c.config, { direction: 'receive', universe: 1, universes: 1, channels: 24, raw: false, priority: 100, fps: 30, nicAddress: '', host: '', sourceName: 'Church Control' }); c.access = 'external'; }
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
    const pinText = pn => `${pn.ins.length} input${pn.ins.length === 1 ? '' : 's'}, ${pn.outs.length} output${pn.outs.length === 1 ? '' : 's'}. Connect them on the Audio tab. Save to Core & Run to apply.`;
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
    box.append(h('div', { class: 'row' }, field('Kind', select(cfg, 'kind', [['flipflop', 'Flip-flop (toggle / set / reset)'], ['delay', 'Delay'], ['and', 'AND'], ['or', 'OR'], ['nand', 'NAND'], ['nor', 'NOR'], ['xor', 'XOR'], ['xnor', 'NOT XOR'], ['oneofn', '1 of N'], ['not', 'NOT'], ['startup', 'Startup trigger'], ['sequencer', 'Sequencer (steps in order)'], ['when', 'When (weekly schedule)']], () => render()))));
    if (['and', 'or', 'nand', 'nor', 'xor', 'xnor', 'oneofn'].includes(cfg.kind)) box.append(field('Inputs', text(cfg, 'inputs', { type: 'number', min: 2, max: 64 })));
    if (cfg.kind === 'delay') box.append(h('div', { class: 'row' }, field('On delay (s)', text(cfg, 'onDelay', { type: 'number' })), field('Off delay (s)', text(cfg, 'offDelay', { type: 'number' }))));
    if (cfg.kind === 'startup') box.append(field('Fire this many seconds after boot', text(cfg, 'delay', { type: 'number' })));
    if (cfg.kind === 'sequencer') box.append(h('div', { class: 'row' }, field('Steps', text(cfg, 'steps', { type: 'number', min: 1, max: 32 })), field('Seconds between steps', text(cfg, 'stepDelay', { type: 'number', min: 0 }))));
    if (cfg.kind === 'when') box.append(h('div', { class: 'row' }, field('Hour (0–23)', text(cfg, 'hour', { type: 'number', min: 0, max: 23 })), field('Minute', text(cfg, 'minute', { type: 'number', min: 0, max: 59 })), field('Lasts (min)', text(cfg, 'duration', { type: 'number', min: 0 }))),
      h('div', { class: 'note' }, 'Tick the days in its control panel (double-click it on the schematic) or wire its day pins.'));
  }
  if (c.type === 'sacn') {
    const send = cfg.direction === 'send';
    box.append(h('div', { class: 'row' },
      field('Direction', select(cfg, 'direction', [['receive', 'Receive (a console into the design)'], ['send', 'Send (the design out to fixtures / a node)']], () => render()), send ? 'Streams the channels below out as sACN.' : 'Brings each DMX channel in as a live, read-only value.'),
      field('First universe', text(cfg, 'universe', { type: 'number', min: 1, max: 63999 })),
      field('Universes', text(cfg, 'universes', { type: 'number', min: 1, max: 8 }), 'Consecutive, from the first.')));
    box.append(h('div', { class: 'row' },
      field('Channels per universe', text(cfg, 'channels', { type: 'number', min: 1, max: 512 }), 'How many channel pins to make (1–512).'),
      field('Raw DMX values', check(cfg, 'raw', () => render()), 'Off = 0–100 %. On = raw 0–255.'),
      field('Lighting NIC (this Mac)', text(cfg, 'nicAddress', { placeholder: 'e.g. 10.20.20.31 — blank = default' }), 'The Mac mini\'s address on the lighting VLAN.')));
    if (send) box.append(h('div', { class: 'row' },
      field('sACN priority', text(cfg, 'priority', { type: 'number', min: 1, max: 200 }), 'Higher wins. A console usually sends at 100.'),
      field('Frames / sec', text(cfg, 'fps', { type: 'number', min: 1, max: 44 })),
      field('Destination IP', text(cfg, 'host', { placeholder: 'blank = multicast' }), 'Blank sends multicast; or a node\'s address for unicast.'),
      field('Source name', text(cfg, 'sourceName', { placeholder: 'Church Control' }))));
    const uni = Math.max(1, Math.min(8, Number(cfg.universe) || 1)), n = Math.max(1, Math.min(8, Number(cfg.universes) || 1));
    const groups = Array.from({ length: n }, (_, i) => `239.255.${((uni + i) >> 8) & 255}.${(uni + i) & 255}`).join(', ');
    box.append(h('div', { class: 'note' }, send
      ? `Streaming universe ${Array.from({ length: n }, (_, i) => uni + i).join(', ')} to ${cfg.host ? cfg.host : `multicast (${groups})`} on UDP 5568. Wire or set the Channel pins; use Master and Blackout for the whole rig. Set the node's ports to these universes.`
      : `Listening on universe ${Array.from({ length: n }, (_, i) => uni + i).join(', ')} (multicast ${groups}) on UDP 5568. Each channel appears as a read-only value; wire it into logic, gains or a panel. Highest sACN priority wins.`));
    box.append(h('div', { class: 'note' }, 'The first 8 channels show as pins on the schematic — use "+ control pins" on the block for the rest. Double-click the block for all channels.'));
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
  if (!lc) { box.append(h('div', { class: 'muted' }, 'Save to Core & Run to see this component\'s controls and test them.')); return box; }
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
  const flagged = design.wires.filter(w => w.flag);
  if (flagged.length) pad.append(h('div', { class: 'muted', style: { marginBottom: '10px' } }, `Plus ${flagged.length} connection${flagged.length > 1 ? 's' : ''} made by flags on the Schematic: ${flagged.map(w => `⚑ ${w.flag} (${w.from} → ${w.to})`).join(', ')}.`));
  const manual = design.wires.filter(w => !w.flag);
  pad.append(tableEditor(manual, [
    { key: 'from', label: 'Source control', list: 'addrList', placeholder: 'Lights.service' },
    { key: 'to', label: 'Destination control', list: 'addrList', placeholder: 'Scenes.load.1' },
    { key: 'invert', label: 'Invert', type: 'check', width: '60px' }],
    { addLabel: 'Add wire', newRow: () => ({ from: '', to: '', invert: false }), commit: () => { design.wires = [...manual, ...design.wires.filter(w => w.flag)]; } }));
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
    h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'This Mac mini is the audio processor, like a Q-SYS Core. Audio comes in from Dante, runs through the blocks you add on the Devices tab (Add → Audio processing), and goes back out to Dante. Pick where each input gets its audio. Each input takes one source; an output can feed many inputs. Save to Core & Run to apply.'),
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
        if (cur?.flag) { t.append(h('tr', {}, h('td', {}, name), h('td', { colSpan: 2 }, h('span', { class: 'muted', title: 'Set by a flag on the Schematic. Rename or remove the flag there.' }, `⚑ ${cur.flag} ← ${cur.from} · out ${cur.fromPin}`)))); return; }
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
      h('td', { style: { whiteSpace: 'nowrap' } }, h('button', { class: 'ghost small', title: 'Load this station onto a Crestron TSW touch panel', onclick: () => crestronDialog(s) }, 'Crestron…'), ' ',
        h('button', { class: 'ghost small danger', onclick: () => { design.stations.splice(i, 1); markDirty(); render(); } }, '✕'))));
  });
  pad.append(t, h('button', { class: 'ghost small', style: { marginTop: '8px' }, onclick: () => {
    let n = 1; while (design.stations.some(s => s.id === `Station${n}`) || design.components.some(c => c.id === `Station${n}`)) n++;
    design.stations.push({ id: `Station${n}`, name: `Station ${n}`, panelId: design.panels[0]?.id || '', pin: '', idleSeconds: 0, idlePage: '' });
    markDirty(); render();
  } }, '+ Add station'));
  // Crestron panels that have enrolled themselves (loaded the bootstrap once; now they show up here).
  pad.append(h('h3', { style: { marginTop: '22px' } }, 'Crestron panels'),
    h('div', { class: 'muted', style: { marginBottom: '8px' } },
      'Load a TSW panel once with a bootstrap project, and from then on it appears here whenever it\u2019s on. Pick which station it shows \u2014 you never reload the panel to change it. (Prefer a fixed station per panel instead? Use ', h('b', {}, 'Crestron\u2026'), ' on a station row above.)'),
    h('button', { class: 'primary small', onclick: () => crestronAddDialog() }, '+ Add a Crestron panel'), ' ',
    h('button', { class: 'ghost small', title: 'Turn a Crestron panel into a Companion surface, like a Stream Deck', onclick: () => companionSurfaceDialog() }, 'Companion surface\u2026'));
  const panelsBox = h('div', { style: { marginTop: '10px' } });
  pad.append(panelsBox);
  renderCrestronPanels(panelsBox);

  pad.append(h('h3', {}, 'Setting up screens'),
    h('div', { class: 'note' }, h('b', {}, 'iPad: '), 'open the station URL in Safari → Share → Add to Home Screen, then lock it with Guided Access (Settings → Accessibility → Guided Access). Turn Auto-Lock off.'),
    h('div', { class: 'note' }, h('b', {}, 'Crestron TSW panels (TSW-760, 770, 1060, 1070…): '), 'two ways. For a panel that always shows one station, click ', h('b', {}, 'Crestron…'), ' on its station row. For panels you want to set up from here, use ', h('b', {}, 'Add a Crestron panel'), ' — load the bootstrap once, then assign it to a station. Either way the project frames the station full screen and reconnects by itself.'),
    h('div', { class: 'note' }, h('b', {}, 'Logic: '), 'every station is also a component with online, clients, touch and page controls. Set ', h('code', {}, '<Station>.page'), ' from logic or a button to change what a screen shows.'));
  main.append(h('div', { class: 'col fill' }, pad));
}

let crestronPoll = null;
// The enrolled-panels table, refreshed every few seconds from the Core while the Stations tab is open.
function renderCrestronPanels(box) {
  if (crestronPoll) { clearInterval(crestronPoll); crestronPoll = null; }
  const ago = ms => { if (!ms) return '—'; const s = Math.round((Date.now() - ms) / 1000); return s < 5 ? 'now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
  const post = (path, body) => fetch(`/api/crestron/panels/${path}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
  const refresh = () => {
    if (!document.body.contains(box)) { clearInterval(crestronPoll); crestronPoll = null; return; }
    if (box.contains(document.activeElement)) return; // don't yank a control out from under the user
    fetch('/api/crestron/panels').then(r => r.json()).then(({ panels }) => {
      box.innerHTML = '';
      if (!panels.length) { box.append(h('div', { class: 'muted' }, 'No Crestron panels yet. Click ', h('b', {}, '+ Add a Crestron panel'), ' to load one.')); return; }
      const t = h('table', { class: 't' }, h('tr', {}, ['', 'Name', 'Where', 'Seen', 'Shows station', ''].map(x => h('th', {}, x))));
      for (const pnl of panels) {
        const name = h('input', { value: pnl.label, style: { width: '160px' }, onchange: e => post('label', { token: pnl.token, label: e.target.value }) });
        const assign = h('select', { onchange: e => post('assign', { token: pnl.token, station: e.target.value }).then(r => { if (r.error) toast(r.error, true); }) },
          h('option', { value: '' }, 'Not assigned yet'),
          design.stations.map(s => h('option', { value: s.id, selected: s.id === pnl.station }, `${s.name} (${s.id})`)));
        t.append(h('tr', {},
          h('td', {}, h('span', { class: `dot ${pnl.online ? 'ok' : ''}`, title: pnl.online ? 'On and connected' : 'Not connected now' })),
          h('td', {}, name),
          h('td', {}, h('span', { class: 'muted' }, pnl.ip || pnl.host || '—')),
          h('td', {}, h('span', { class: 'muted', title: pnl.token }, ago(pnl.lastSeen))),
          h('td', {}, assign),
          h('td', {}, h('button', { class: 'ghost small danger', title: 'Forget this panel', onclick: () => { if (confirm(`Forget "${pnl.label}"? The panel keeps running until you load something else on it, but it won\u2019t show here.`)) post('forget', { token: pnl.token }).then(refresh); } }, '✕'))));
      }
      box.append(t);
    }).catch(() => {});
  };
  setTimeout(refresh, 0); // after this render has attached the box to the page
  crestronPoll = setInterval(refresh, 4000);
}

// Add a Crestron panel: send the bootstrap over the network, or download it to load with Toolbox.
function crestronAddDialog() {
  const coreSel = h('select', {}, h('option', { value: '' }, 'Finding this Core\u2019s addresses\u2026'));
  fetch('/api/crestron/addresses').then(r => r.json()).then(a => {
    coreSel.innerHTML = '';
    for (const u of a.addresses) coreSel.append(h('option', { value: u, selected: u === a.suggested }, u));
  }).catch(() => { coreSel.innerHTML = ''; coreSel.append(h('option', { value: '' }, 'This Core')); });
  const inp = (v, attrs = {}) => h('input', { value: v ?? '', ...attrs });
  const label = inp('New panel', { placeholder: 'e.g. Lobby TSW' });
  const host = inp('', { placeholder: '192.168.1.50' });
  const user = inp('admin');
  const pass = inp('', { type: 'password', placeholder: 'not saved' });
  const port = inp('22', { type: 'number', style: { width: '80px' } });
  const out = h('div', { class: 'muted', style: { marginTop: '8px', whiteSpace: 'pre-line' } });
  const go = h('button', { class: 'primary', onclick: async () => {
    if (!host.value.trim()) { host.focus(); return; }
    go.disabled = true; out.style.color = ''; out.textContent = `Sending the bootstrap to ${host.value.trim()}\u2026`;
    try {
      const r = await post({ label: label.value, host: host.value.trim(), username: user.value.trim() || 'admin', password: pass.value, port: Number(port.value) || 22, core: coreSel.value });
      out.style.color = r.ok ? '' : 'var(--bad, #c0392b)';
      out.textContent = r.ok ? 'Loaded. When the panel finishes restarting it appears in the list below; assign it to a station there.' : r.error;
      if (r.ok) setTimeout(close, 1200);
    } catch (e) { out.style.color = 'var(--bad, #c0392b)'; out.textContent = `Couldn't reach the Core: ${e.message}`; }
    go.disabled = false;
  } }, 'Send to panel');
  const dl = h('a', { class: 'ghost-btn', target: '_blank' }, 'Download bootstrap .ch5z');
  const post = body => fetch('/api/crestron/panels/add', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
  const download = async () => {
    const r = await post({ label: label.value, core: coreSel.value });
    if (r.download) { dl.href = r.download; dl.click(); out.style.color = ''; out.textContent = 'Downloaded. Load it with Crestron Toolbox (Send to panel) or a USB stick. It appears below once it\u2019s on.'; }
  };
  const body = h('div', { style: { maxWidth: '640px' } },
    h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'This loads a one-time bootstrap project onto a TSW panel. After that the panel shows up in the list whenever it powers on, and you choose which station it shows \u2014 no need to send it anything again.'),
    field('Panel name (yours to pick)', label),
    field('The panel reaches this Core at', coreSel, 'Use the control port (NIC 1) address. A fixed IP or DNS name is safest.'),
    h('h3', {}, 'Send over the network'),
    h('div', { class: 'row' }, field('Panel IP address', host), field('Port', port), field('Panel user', user), field('Password', pass)),
    h('div', {}, go), out,
    h('h3', {}, 'Or load it by hand'),
    h('div', {}, h('button', { class: 'ghost small', onclick: download }, 'Make bootstrap\u2026'), ' ', dl, h('span', { class: 'muted', style: { marginLeft: '8px' } }, 'for Crestron Toolbox or a USB stick.')),
    h('h3', {}, 'First time on a panel'),
    h('ol', { class: 'muted', style: { paddingLeft: '18px', lineHeight: 1.5 } },
      h('li', {}, 'Finish the panel\u2019s setup screen (new firmware makes you create an admin user) and give it a fixed IP.'),
      h('li', {}, 'Make sure SSH is on (Setup \u2192 Network, or ', h('code', {}, 'ssh on'), ' from Toolbox\u2019s Text Console). Sending uses SSH/SFTP on port 22.'),
      h('li', {}, 'Set the panel\u2019s application mode to a user project (not Zoom/Teams).')));
  const close = dialog(h, 'Add a Crestron panel', body, () => render());
}

// A Crestron panel as a Bitfocus Companion surface (a Stream Deck on the wall). It doesn't use this Core.
function companionSurfaceDialog() {
  const KEY = 'cc-companion-surface';
  let was = {}; try { was = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* first time */ }
  const inp = (v, attrs = {}) => h('input', { value: v ?? '', ...attrs });
  const sizes = [['8x4', '8 \u00d7 4 (Stream Deck XL)'], ['5x3', '5 \u00d7 3 (Stream Deck)'], ['3x2', '3 \u00d7 2 (Stream Deck Mini)'], ['6x4', '6 \u00d7 4'], ['10x5', '10 \u00d7 5']];
  const companion = inp(was.companion, { placeholder: '192.168.1.20' }), name = inp(was.name || 'Booth');
  const grid = h('select', {}, sizes.map(([v, l]) => h('option', { value: v, selected: v === (was.grid || '8x4') }, l)));
  const host = inp(was.host, { placeholder: '192.168.1.50' }), user = inp(was.username || 'admin'), pass = inp('', { type: 'password', placeholder: 'not saved' }), port = inp(was.port || 22, { type: 'number', style: { width: '80px' } });
  const out = h('div', { class: 'muted', style: { marginTop: '8px', whiteSpace: 'pre-line' } });
  const values = () => { const [cols, rows] = grid.value.split('x').map(Number); return { name: name.value.trim(), companion: companion.value.trim(), cols, rows }; };
  const keep = () => localStorage.setItem(KEY, JSON.stringify({ companion: companion.value.trim(), name: name.value.trim(), grid: grid.value, host: host.value.trim(), username: user.value.trim(), port: Number(port.value) || 22 }));
  const dl = h('button', { class: 'ghost small', onclick: () => { keep(); const a = h('a', { download: '', href: `/api/crestron/companion?${new URLSearchParams(values())}` }); document.body.append(a); a.click(); a.remove(); } }, 'Download .ch5z');
  const go = h('button', { class: 'primary', onclick: async () => {
    if (!host.value.trim()) { host.focus(); return; }
    keep(); go.disabled = true; out.style.color = ''; out.textContent = `Sending to ${host.value.trim()}\u2026`;
    try {
      const r = await fetch('/api/crestron/companion', { method: 'POST', body: JSON.stringify({ ...values(), host: host.value.trim(), port: Number(port.value) || 22, username: user.value.trim() || 'admin', password: pass.value }) }).then(r => r.json());
      out.style.color = r.ok ? '' : 'var(--bad, #c0392b)';
      out.textContent = r.ok ? `Sent ${r.file}. In about a minute the panel appears in Companion under Surfaces.${r.log?.length ? '\n' + r.log.join('\n') : ''}` : r.error;
    } catch (e) { out.style.color = 'var(--bad, #c0392b)'; out.textContent = `Couldn't reach the Core: ${e.message}`; }
    go.disabled = false;
  } }, 'Send to panel');
  dialog(h, 'Crestron panel as a Companion surface', h('div', { style: { maxWidth: '640px' } },
    h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Makes the panel a Companion surface, like a Stream Deck on the wall: live buttons, presses and pages. It connects to Companion by itself and keeps working when Church Control is off. Needs Companion 3.5 or later.'),
    h('div', { class: 'row' }, field('Companion\u2019s IP address', companion, 'The computer that runs Companion. Give it a fixed address. Leave empty to type or search for it on the panel.'), field('Panel name', name, 'Shown in Companion. Give each panel its own name.'), field('Buttons', grid)),
    h('h3', {}, 'Send over the network'),
    h('div', { class: 'row' }, field('Panel IP address', host), field('Port', port), field('Panel user', user), field('Password', pass)),
    h('div', {}, go), out,
    h('h3', {}, 'Or load it by hand'), h('div', {}, dl, h('span', { class: 'muted', style: { marginLeft: '8px' } }, 'then load it with Crestron Toolbox.')),
    h('div', { class: 'muted', style: { marginTop: '12px', fontSize: '13px' } }, 'The panel can use DHCP. This replaces whatever project is on it now. To change Companion\u2019s address later, hold \u201cHold for setup\u201d in the panel\u2019s bottom corner.')), () => {});
}
// Crestron TSW: build the CH5 shell for a station and send it to the panel
function crestronDialog(s) {
  if (dirty) toast('Save to the Core first: the panel loads the station as the Core has it.', true, 5000);
  const cr = (s.crestron ||= {});
  const coreSel = h('select', {}, h('option', { value: '' }, 'Finding this Core\u2019s addresses\u2026'));
  const dl = h('a', { class: 'ghost-btn', download: '' }, 'Download .ch5z');
  const setLink = () => { dl.href = `/api/crestron/ch5z?station=${encodeURIComponent(s.id)}&core=${encodeURIComponent(coreSel.value)}`; };
  fetch('/api/crestron/addresses').then(r => r.json()).then(a => {
    coreSel.innerHTML = '';
    for (const u of a.addresses) coreSel.append(h('option', { value: u, selected: u === (cr.core || a.suggested) }, u));
    setLink();
  }).catch(() => { coreSel.innerHTML = ''; coreSel.append(h('option', { value: '' }, 'This Core')); setLink(); });
  coreSel.onchange = () => { cr.core = coreSel.value; markDirty(); setLink(); };
  const inp = (v, attrs = {}) => h('input', { value: v ?? '', ...attrs });
  const host = inp(cr.host, { placeholder: '192.168.1.50', onchange: e => { cr.host = e.target.value.trim(); markDirty(); } });
  const user = inp(cr.username || 'admin', { onchange: e => { cr.username = e.target.value.trim(); markDirty(); } });
  const pass = inp('', { type: 'password', placeholder: 'not saved' });
  const port = inp(cr.port || 22, { type: 'number', style: { width: '80px' }, onchange: e => { cr.port = Number(e.target.value) || 22; markDirty(); } });
  const out = h('div', { class: 'muted', style: { marginTop: '8px', whiteSpace: 'pre-line' } });
  const go = h('button', { class: 'primary', onclick: async () => {
    if (!host.value.trim()) { host.focus(); return; }
    go.disabled = true; out.textContent = `Sending to ${host.value.trim()}\u2026`;
    try {
      const r = await fetch('/api/crestron/send', { method: 'POST', body: JSON.stringify({ station: s.id, host: host.value.trim(), port: Number(port.value) || 22, username: user.value.trim() || 'admin', password: pass.value, core: coreSel.value }) }).then(r => r.json());
      out.style.color = r.ok ? '' : 'var(--bad, #c0392b)';
      out.textContent = r.ok ? `Sent ${r.file}. The panel is loading it now; it shows the station in about a minute.${r.log?.length ? '\n' + r.log.join('\n') : ''}` : r.error;
    } catch (e) { out.style.color = 'var(--bad, #c0392b)'; out.textContent = `Couldn't reach the Core: ${e.message}`; }
    go.disabled = false;
  } }, 'Send to panel');
  const body = h('div', { style: { maxWidth: '640px' } },
    h('div', { class: 'muted', style: { marginBottom: '10px' } }, `This loads a small CH5 project onto a Crestron TSW panel. It shows station ${s.id} full screen, and reconnects by itself if the Core restarts. Later panel changes need no new project: deploy, and the panel updates.`),
    field('The panel reaches this Core at', coreSel, 'Use the control port (NIC 1) address. A fixed IP or a DNS name is safest.'),
    h('h3', {}, 'Send over the network'),
    h('div', { class: 'row' }, field('Panel IP address', host), field('Port', port), field('Panel user', user), field('Password', pass)),
    h('div', {}, go), out,
    h('h3', {}, 'Or load it by hand'),
    h('div', {}, dl, h('span', { class: 'muted', style: { marginLeft: '8px' } }, 'then Crestron Toolbox \u2192 Send to panel, or a USB stick.')),
    h('h3', {}, 'First time on a panel'),
    h('ol', { class: 'muted', style: { paddingLeft: '18px', lineHeight: 1.5 } },
      h('li', {}, 'On the panel\u2019s setup screen, create the admin user if asked (new firmware requires one), and give the panel a fixed IP.'),
      h('li', {}, 'Make sure SSH is on (Setup \u2192 Network, or ', h('code', {}, 'ssh on'), ' from Toolbox\u2019s Text Console). Sending uses SSH and SFTP on port 22.'),
      h('li', {}, 'Set the panel\u2019s application mode to a user project (not Zoom/Teams), then Send to panel.')));
  dialog(h, `Crestron panel \u00b7 ${s.name || s.id}`, body, () => render());
}

// ---------- Settings ----------
async function renderSettings(main) {
  const pad = h('div', { class: 'pad', style: { maxWidth: '820px' } });
  main.append(h('div', { class: 'col fill' }, pad));
  const [cfg, ifs, chk] = await Promise.all([fetch('/api/config').then(r => r.json()), fetch('/api/interfaces').then(r => r.json()), fetch('/api/check').then(r => r.json())]);
  const ifOptions = [['0.0.0.0', 'All ports (testing only)'], ...ifs.map(i => [i.address, `${i.name} · ${i.address}`])];
  cfg.core ||= {};
  const port = cfg.control.httpPort || 8080, urls = [info.host, ...(info.addresses || [])].filter(Boolean).map(a => `http://${a}:${port}/designer/`);
  pad.append(h('h2', {}, 'This Core'),
    h('div', { class: 'row' }, field('Core name', text(cfg.core, 'name', { placeholder: info.name || 'Sanctuary' }), 'The name other Macs see under File → Connect to a Core.')),
    h('div', { class: 'note' }, 'Edit this design from another Mac: open the Church Control app there and choose ', h('b', {}, 'Connect to a Core…'), ' (⌘K), then pick this Core. Or open one of these in a browser:',
      h('div', { style: { marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '2px' } }, urls.map(u => h('code', {}, u)))));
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
$('#loadBtn').onclick = loadFromCore;
$('#fileBtn').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  openPicker({ x: r.left, y: r.bottom + 4, title: 'File', search: false, items: [
    { label: 'New design', sub: 'start empty', value: newDesign },
    { label: 'Open design file…', key: '⌘O', sub: 'from this computer', value: openDesignFile },
    { label: 'Save design file', key: '⌘S', sub: 'download a copy', value: saveDesignFile },
    { label: 'Load from Core & Connect…', key: 'F8', sub: 'open the running design', value: loadFromCore },
    { label: 'Save to Core & Run', key: 'F5', sub: 'run your design', value: deploy },
    { label: 'Check design', key: '⇧F6', value: () => $('#checkBtn').click() },
  ], onPick: it => it.value() });
};
// Q-SYS Designer's keys: F5 Save to Core & Run, F8 Load from Core, Shift+F6 Check Design,
// Ctrl/⌘+S save the design file, Ctrl/⌘+O open one.
addEventListener('keydown', e => {
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'F5' && !mod) { e.preventDefault(); deploy(); }
  else if (e.key === 'F8') { e.preventDefault(); loadFromCore(); }
  else if (e.key === 'F6' && e.shiftKey) { e.preventDefault(); $('#checkBtn').click(); }
  else if (mod && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveDesignFile(); }
  else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); openDesignFile(); }
});
// Unsaved edits are kept in this browser (see saveDraft), so closing the tab loses nothing.
// Write a pending draft at once when the page is closed or reloaded.
addEventListener('pagehide', () => { if (draftTimer && dirty) writeDraft(); });

loadAll();
