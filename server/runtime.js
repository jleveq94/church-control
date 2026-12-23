// Runtime: loads the design, builds components from drivers, persists live values, runs design checks.
import fs from 'node:fs';
import path from 'node:path';
import { Engine, coerce } from './engine.js';
import { makeLogger } from './util.js';
import * as custom from './drivers/custom.js';
import * as tcp from './drivers/tcp.js';
import * as qsys from './drivers/qsys.js';
import * as snapshot from './drivers/snapshot.js';
import * as logic from './drivers/logic.js';
import { demoDesign } from './demo.js';
import { attachCoreStatus, CORE_ID } from './core-status.js';
import { DSP_DRIVERS } from './drivers/dsp.js';
import { holdDriver } from './emulator.js';
import * as globalcache from './drivers/globalcache.js';
import * as sacn from './drivers/sacn.js';
import { dspPins, dspGraphBlock, engineValue } from '../web/shared/dsp-schema.js';
import { syncFlags, flagReport } from '../web/shared/flags.js';

export const DRIVERS = { custom, 'tcp-device': tcp, globalcache, 'snapshot-bank': snapshot, logic, sacn, ...DSP_DRIVERS, 'qsys-core': qsys };
const PERSIST = new Set(['custom', 'logic', 'snapshot-bank']);
const isPersist = t => PERSIST.has(t) || String(t).startsWith('dsp-');
const isDsp = t => String(t).startsWith('dsp-');
const CODE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

export const EMPTY_DESIGN = { name: 'New design', version: 1, components: [], wires: [], panels: [], stations: [] };
export const GLOBAL_ID = 'Global'; // the built-in Global snapshot bank's reserved code name

export class Runtime {
  constructor({ dataDir, config }) {
    this.dataDir = dataDir;
    this.config = config;
    this.log = makeLogger('runtime');
    this.engine = new Engine();
    this.designFile = path.join(dataDir, 'design.json');
    this.stateFile = path.join(dataDir, 'state.json');
    this.crestronFile = path.join(dataDir, 'crestron.json');
    this.design = this._readJson(this.designFile, null) || (process.env.CC_EMPTY ? structuredClone(EMPTY_DESIGN) : demoDesign({ emulate: !!config?.emulate }));
    this.state = this._readJson(this.stateFile, { values: {}, drivers: {} });
    // Enrolled Crestron panels. Durable fields (token, label, host, station, firstSeen) live in
    // crestron.json; live fields (ip, lastSeen) are rebuilt as panels phone home, so they're kept
    // only in memory and not saved with the design (no save-conflict with designers).
    this.crestron = this._readJson(this.crestronFile, {}) || {};
    this.crestronLive = new Map();
    this.drivers = [];
    this.rev = 0;
    this.warnings = [];
    this._dirty = false;
    this.engine.on('change', (addr, meta) => {
      const comp = this.engine.components.get(addr.split('.')[0]);
      if (comp && isPersist(comp.type) && !(meta?.mode === 'r')) this._dirty = true;
    });
    this._persistTimer = setInterval(() => this.persistIfDirty(), 2000);
  }

  attachAudio(audio) {
    this.audio = audio;
    audio.on('meters', rows => {
      for (const [b, n, v] of rows) this.engine.update(`${b}.${n}`, v, { internal: true, source: 'meter' });
    });
  }

  // Everything the audio engine needs to rebuild its graph, from the design.
  audioGraph() {
    const blocks = (this.design.components || []).filter(c => isDsp(c.type)).map(c => dspGraphBlock(c.id, c.type.slice(4), c.config));
    const wires = (this.design.audioWires || []).filter(w => w.from && w.to).map(w => ({ from: w.from, fromPin: Number(w.fromPin), to: w.to, toPin: Number(w.toPin) }));
    return { blocks, wires };
  }
  audioValues() {
    const items = [];
    for (const comp of this.engine.components.values()) {
      if (!comp.driver?.audio) continue;
      for (const [name, spec] of comp.driver.specs) {
        if (spec.mode === 'r' || spec.local) continue;
        const m = comp.controls.get(name);
        if (m) items.push([comp.id, name, engineValue(spec, m.value)]);
      }
    }
    return items;
  }

  // Q-SYS-style audio wiring rules: pins exist, one source per input, no feedback loops.
  validateAudio(design) {
    const errors = [];
    const comps = new Map((design.components || []).filter(c => isDsp(c.type)).map(c => [c.id, c]));
    const pins = id => { const c = comps.get(id); return c ? dspPins(c.type.slice(4), c.config) : null; };
    const fed = new Map(), edges = [];
    for (const w of design.audioWires || []) {
      if (!w.from || !w.to) continue;
      const pf = pins(w.from), pt = pins(w.to);
      if (!pf) { errors.push(`Audio wire starts at "${w.from}", which isn't an audio block.`); continue; }
      if (!pt) { errors.push(`Audio wire ends at "${w.to}", which isn't an audio block.`); continue; }
      if (!(w.fromPin >= 1 && w.fromPin <= pf.outs.length)) { errors.push(`${w.from} has no output ${w.fromPin}.`); continue; }
      if (!(w.toPin >= 1 && w.toPin <= pt.ins.length)) { errors.push(`${w.to} has no input ${w.toPin}.`); continue; }
      const key = `${w.to}:${w.toPin}`;
      if (fed.has(key)) { errors.push(`${w.to} ${pt.ins[w.toPin - 1]} has two sources (${fed.get(key)} and ${w.from}). An input takes one wire.`); continue; }
      fed.set(key, w.from);
      edges.push([w.from, w.to]);
    }
    // loop check (depth-first)
    const adj = new Map(); for (const [a, b] of edges) { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b); }
    const color = new Map(); let loop = null;
    const visit = (v, trail) => {
      color.set(v, 1);
      for (const nb of adj.get(v) || []) {
        if (loop) return;
        if (color.get(nb) === 1) { loop = [...trail.slice(trail.indexOf(nb)), nb]; return; }
        if (!color.get(nb)) visit(nb, [...trail, nb]);
      }
      color.set(v, 2);
    };
    for (const v of adj.keys()) if (!color.get(v) && !loop) visit(v, [v]);
    if (loop) errors.push(`Audio feedback loop: ${loop.join(' → ')}. Remove one of those wires.`);
    return errors;
  }

  _readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
  }
  _writeJson(file, data) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }

  persistIfDirty(force = false) {
    if (!this._dirty && !force) return;
    this._dirty = false;
    const values = this.state.values = {};
    for (const comp of this.engine.components.values()) {
      if (!isPersist(comp.type)) continue;
      for (const m of comp.controls.values()) {
        if (m.mode === 'rw' && m.type !== 'trigger') values[`${comp.id}.${m.name}`] = m.value;
      }
    }
    this._writeJson(this.stateFile, this.state);
  }

  // ---------- enrolled Crestron panels ----------
  _crestronSave() { try { this._writeJson(this.crestronFile, this.crestron); } catch (e) { this.log('crestron save error', e.message); } }

  /** Register a panel (new token) with a label and optional host. Returns the record. */
  crestronAdd(token, { label, host } = {}) {
    this.crestron[token] = { token, label: label || 'New panel', host: host || '', station: '', firstSeen: Date.now() };
    this._crestronSave();
    return this.crestron[token];
  }
  /** A panel phoned home: note its IP and that it's alive now. Returns the record, or null if unknown. */
  crestronSeen(token, ip) {
    if (!this.crestron[token]) return null;
    this.crestronLive.set(token, { ip: ip || '', lastSeen: Date.now() });
    return this.crestron[token];
  }
  crestronAssign(token, station) {
    if (!this.crestron[token]) return false;
    this.crestron[token].station = station || '';
    this._crestronSave();
    return true;
  }
  crestronLabel(token, label) {
    if (!this.crestron[token]) return false;
    this.crestron[token].label = String(label || '').slice(0, 60) || 'Panel';
    this._crestronSave();
    return true;
  }
  crestronForget(token) {
    if (!this.crestron[token]) return false;
    delete this.crestron[token];
    this.crestronLive.delete(token);
    this._crestronSave();
    return true;
  }
  /** The station a panel should show now, or '' — only if that station still exists in the design. */
  crestronStationFor(token) {
    const rec = this.crestron[token];
    if (!rec || !rec.station) return '';
    return (this.design.stations || []).some(s => s.id === rec.station) ? rec.station : '';
  }
  /** All enrolled panels for the designer, newest first, with live online/ip merged in. */
  crestronListForUi() {
    const now = Date.now();
    return Object.values(this.crestron).map(r => {
      const live = this.crestronLive.get(r.token) || {};
      const st = (this.design.stations || []).find(s => s.id === r.station);
      return { token: r.token, label: r.label, host: r.host || '', station: st ? r.station : '', stationName: st ? st.name : '',
        ip: live.ip || '', lastSeen: live.lastSeen || 0, online: !!(live.lastSeen && now - live.lastSeen < 15000) };
    }).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  }

  validate(design) {
    const errors = [];
    const ids = new Set();
    for (const c of design.components || []) {
      if (!CODE_NAME.test(c.id || '')) errors.push(`"${c.id}" is not a valid code name (letters, numbers, - or _, starting with a letter).`);
      if (ids.has(c.id)) errors.push(`Code name "${c.id}" is used twice.`);
      ids.add(c.id);
      if (String(c.id).toLowerCase() === CORE_ID.toLowerCase()) errors.push(`"${c.id}" is reserved for the Mac mini core itself. Pick another code name.`);
      if (String(c.id).toLowerCase() === GLOBAL_ID.toLowerCase()) errors.push(`"${c.id}" is reserved for the Global snapshot bank. Pick another code name.`);
      if (!DRIVERS[c.type]) errors.push(`${c.id}: unknown component type "${c.type}".`);
    }
    for (const s of design.stations || []) {
      if (String(s.id).toLowerCase() === CORE_ID.toLowerCase()) errors.push(`Station "${s.id}" uses the reserved name Core.`);
      if (!CODE_NAME.test(s.id || '')) errors.push(`Station "${s.id}" is not a valid code name.`);
      if (ids.has(s.id)) errors.push(`Station "${s.id}" uses a code name that is already taken.`);
      ids.add(s.id);
    }
    errors.push(...this.validateAudio(design));
    return errors;
  }

  // Q-SYS-style "Check Design": warnings that don't stop a deploy.
  checkDesign() {
    const w = [];
    const has = a => !!this.engine.getMeta(a);
    const devicePending = a => {
      const comp = this.engine.components.get(a.split('.')[0]);
      return comp?.driver?.dynamic && !comp.driver?.status?.().online; // device whose controls appear once it connects
    };
    for (const r of flagReport(this.design).values()) {
      if (r.error) w.push(`Flag "${r.flag.name}" on ${r.flag.id} (${r.flag.side === 'out' ? 'output' : 'input'} ${r.flag.kind === 'audio' ? Number(r.flag.key) + 1 : r.flag.key}): ${r.error}`);
    }
    for (const wire of this.design.wires || []) {
      if (!has(wire.from) && !devicePending(wire.from)) w.push(`Wire source not found: ${wire.from}`);
      if (!has(wire.to) && !devicePending(wire.to)) w.push(`Wire destination not found: ${wire.to}`);
    }
    for (const p of this.design.panels || []) {
      for (const pg of p.pages || []) {
        for (const el of pg.elements || []) {
          if (['label', 'nav'].includes(el.type)) continue;
          if (el.type === 'snapshot') {
            if (!el.bank) w.push(`Panel "${p.name}" › ${pg.name}: snapshot button "${el.label}" has no snapshot bank.`);
            else if (!has(`${el.bank}.load.${el.index || 1}`)) w.push(`Panel "${p.name}" › ${pg.name}: snapshot button "${el.label}" points at ${el.bank} #${el.index}, which doesn't exist.`);
            continue;
          }
          if (!el.bind) w.push(`Panel "${p.name}" › ${pg.name}: "${el.label || el.type}" is not bound to a control.`);
          else if (!has(el.bind) && !devicePending(el.bind)) w.push(`Panel "${p.name}" › ${pg.name}: "${el.label || el.type}" is bound to a missing control (${el.bind}).`);
        }
      }
    }
    for (const s of this.design.stations || []) {
      if (!(this.design.panels || []).some(p => p.id === s.panelId)) w.push(`Station "${s.id}" has no panel assigned.`);
    }
    for (const c of this.design.components || []) {
      if (c.type === 'snapshot-bank' && !(c.config?.members || []).length) w.push(`Snapshot bank "${c.id}" has no controls in it.`);
    }
    const bind = this.config.control?.bindAddress;
    if (!bind || bind === '0.0.0.0') w.push('Panel/API server listens on all network ports. Set the control port address in Settings before going live.');
    return w;
  }

  async deploy(newDesign) {
    if (newDesign) {
      // Flags (signal names) become wires here too, so a design sent by any client connects the same way.
      newDesign.audioWires ||= []; newDesign.wires ||= [];
      syncFlags(newDesign);
      const errors = this.validate(newDesign);
      if (errors.length) return { ok: false, errors };
      this.persistIfDirty(true);
      this.design = newDesign;
      this.design.version = (Number(this.design.version) || 0) + 1;
      this.design.deployedAt = new Date().toISOString();
      this._writeJson(this.designFile, this.design);
    }
    for (const d of this.drivers) { try { d.stop(); } catch (e) { this.log('stop error', e.message); } }
    this.drivers = [];
    this.engine.removeAll();
    // The Mac mini itself is the core: a built-in "Core" status component, always present.
    try { this.drivers.push(attachCoreStatus(this)); } catch (e) { this.log('core status error', e.message); }

    const localAddress = !this.emulator && this.config.control?.bindAddress && this.config.control.bindAddress !== '0.0.0.0' ? this.config.control.bindAddress : undefined;
    this.emulator?.prune(new Set((this.design.components || []).map(c => c.id)));
    for (const c of this.design.components || []) {
      const mod = DRIVERS[c.type];
      if (!mod) continue;
      // Emulate mode: point devices at simulated units on this computer, or hold them.
      let cfg = c.config || {}, emu = null;
      if (this.emulator) { const prep = await this.emulator.prepare(c); cfg = prep.config; emu = prep.mode; }
      const comp = this.engine.addComponent({ id: c.id, type: c.type, label: c.label, access: c.access || 'none' });
      this.state.drivers[c.id] ||= {};
      const ctx = {
        localAddress,
        audio: this.audio,
        log: makeLogger(c.id),
        state: this.state.drivers[c.id],
        persist: () => { this._dirty = true; this.persistIfDirty(true); },
      };
      try {
        comp.driver = mod.create(this.engine, comp, cfg, ctx);
        if (emu === 'held') comp.driver = holdDriver(this.engine, c.id, comp.driver);
        comp.emulated = emu;
        this.drivers.push(comp.driver);
      } catch (e) {
        this.log(`Failed to create ${c.id}: ${e.message}`);
      }
    }
    // The Global snapshot bank (like Q-SYS): a built-in bank that captures every read/write control
    // in the design and auto-saves. Created after all components exist, so it can see their controls.
    try {
      const gid = GLOBAL_ID;
      const gcomp = this.engine.addComponent({ id: gid, type: 'snapshot-bank', label: 'Global snapshots', access: this.config.core?.access || 'external' });
      this.state.drivers[gid] ||= {};
      const gcfg = { global: true, autosave: this.design.globalSnapshots?.autosave !== false, count: Math.max(1, Math.min(24, Number(this.design.globalSnapshots?.count) || 8)), ramp: 0, mode: 'normal' };
      gcomp.driver = snapshot.create(this.engine, gcomp, gcfg, { log: makeLogger(gid), state: this.state.drivers[gid], persist: () => { this._dirty = true; this.persistIfDirty(true); } });
      this.drivers.push(gcomp.driver);
    } catch (e) { this.log('global snapshots error', e.message); }

    // Panel stations are components too, so logic can read them and change their page.
    for (const s of this.design.stations || []) {
      const comp = this.engine.addComponent({ id: s.id, type: 'station', label: s.name || s.id, access: s.access || 'none' });
      const panel = (this.design.panels || []).find(p => p.id === s.panelId);
      this.engine.defineControl(s.id, 'online', { type: 'bool', mode: 'r', onText: 'Online', offText: 'Offline' });
      this.engine.defineControl(s.id, 'clients', { type: 'int', mode: 'r', min: 0, max: 99 });
      this.engine.defineControl(s.id, 'touch', { type: 'bool', mode: 'r', label: 'Touch activity' });
      this.engine.defineControl(s.id, 'page', { type: 'enum', choices: (panel?.pages || []).map(p => p.name), label: 'Current page' });
      comp.driver = { status: () => ({ online: !!this.engine.getMeta(`${s.id}.online`)?.value, text: panel ? `Shows ${panel.name}` : 'No panel' }) };
    }
    this.engine.wires = (this.design.wires || []).filter(w => w.from && w.to).map(w => ({ from: w.from, to: w.to, invert: !!w.invert }));

    // Starting values stored in the design apply until a live value exists for that control.
    for (const [addr, v] of Object.entries(this.design.values || {})) {
      if (addr in (this.state.values || {})) continue;
      const m = this.engine.getMeta(addr);
      if (m && m.mode === 'rw') m.value = coerce(m, v);
    }
    // Restore last live values (deploy keeps live values by default).
    for (const [addr, v] of Object.entries(this.state.values || {})) {
      const m = this.engine.getMeta(addr);
      if (m && m.mode === 'rw') m.value = v;
    }
    for (const d of this.drivers) { try { d.start?.(); } catch (e) { this.log('start error', e.message); } }
    this.rev++;
    this.warnings = this.checkDesign();
    // Audio: hand the engine its new graph, then every current control value.
    if (this.audio) {
      const graph = this.audioGraph();
      try {
        const r = await this.audio.load(graph, () => this.audioValues());
        if (r && r.ok === false) this.warnings.push(...(r.errors || ['The audio engine refused the audio design.']).map(e => `Audio: ${e}`));
      } catch (e) {
        if (graph.blocks.length) this.warnings.push(`Audio engine: ${e.message}. Audio will load when it starts.`);
      }
      if (graph.blocks.length && this.audio.state !== 'running' && this.audio.state !== 'off') this.warnings.push(`Audio engine isn't running: ${this.audio.text}`);
    }
    this.engine.emit('deployed', this.rev);
    this.log(`Deployed "${this.design.name}" v${this.design.version}: ${this.design.components?.length || 0} components, ${this.design.stations?.length || 0} stations`);
    return { ok: true, version: this.design.version, warnings: this.warnings };
  }

  shutdown() {
    clearInterval(this._persistTimer);
    this.persistIfDirty(true);
    for (const d of this.drivers) { try { d.stop(); } catch {} }
  }
}
