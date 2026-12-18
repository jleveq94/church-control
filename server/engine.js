// Control engine: owns every control in the running design.
// A control is addressed as "<componentId>.<controlName>" (split on the FIRST dot only).
import { EventEmitter } from 'node:events';

export const TYPES = ['float', 'int', 'bool', 'trigger', 'string', 'enum'];

export function splitAddress(addr) {
  const i = addr.indexOf('.');
  if (i < 1) return [addr, ''];
  return [addr.slice(0, i), addr.slice(i + 1)];
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

export function coerce(meta, value) {
  switch (meta.type) {
    case 'float': {
      let n = Number(value);
      if (!Number.isFinite(n)) n = meta.value ?? 0;
      return clamp(n, meta.min ?? -Infinity, meta.max ?? Infinity);
    }
    case 'int': {
      let n = Math.round(Number(value));
      if (!Number.isFinite(n)) n = meta.value ?? 0;
      return clamp(n, meta.min ?? -Infinity, meta.max ?? Infinity);
    }
    case 'bool':
    case 'trigger':
      // Accept true/false, 1/0, "1"/"0", "true"/"false", "on"/"off" (Extron-style strings)
      if (typeof value === 'string') return ['1', 'true', 'on', 'yes'].includes(value.trim().toLowerCase());
      return Boolean(Number(value)) || value === true;
    case 'enum': {
      const s = String(value);
      if (meta.choices && meta.choices.length && !meta.choices.includes(s)) {
        const idx = Number(value);
        if (Number.isInteger(idx) && meta.choices[idx] !== undefined) return meta.choices[idx];
        return meta.value ?? meta.choices[0];
      }
      return s;
    }
    default:
      return value == null ? '' : String(value);
  }
}

// Position (0–1) <-> value. Frequency-style controls use a log taper, like Q-SYS.
export function valueAt(meta, pos) {
  const p = Math.max(0, Math.min(1, Number(pos) || 0));
  if (meta.taper === 'log' && meta.min > 0) return meta.min * Math.pow(meta.max / meta.min, p);
  return meta.min + p * (meta.max - meta.min);
}

export function positionOf(meta) {
  const v = meta.value;
  if (meta.type === 'bool' || meta.type === 'trigger') return v ? 1 : 0;
  if (meta.type === 'enum' && meta.choices?.length > 1) return Math.max(0, meta.choices.indexOf(v)) / (meta.choices.length - 1);
  if ((meta.type === 'float' || meta.type === 'int') && Number.isFinite(meta.min) && Number.isFinite(meta.max) && meta.max > meta.min) {
    if (meta.taper === 'log' && meta.min > 0) return Math.log(Math.max(v, meta.min) / meta.min) / Math.log(meta.max / meta.min);
    return (v - meta.min) / (meta.max - meta.min);
  }
  return 0;
}

export function stringOf(meta) {
  if (meta.stringOverride != null) return meta.stringOverride;
  const v = meta.value;
  if (meta.type === 'bool') return v ? (meta.onText || 'On') : (meta.offText || 'Off');
  if (meta.type === 'trigger') return '';
  if (meta.type === 'float') {
    const digits = meta.decimals ?? (Math.abs(meta.max - meta.min) <= 10 ? 2 : 1);
    return `${Number(v).toFixed(digits)}${meta.units ? ' ' + meta.units : ''}`;
  }
  if (meta.type === 'int') return `${v}${meta.units ? ' ' + meta.units : ''}`;
  return String(v ?? '');
}

export class Engine extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.components = new Map(); // id -> { id, type, label, access, controls: Map(name -> meta), driver }
    this.wires = [];             // { from, to }
    this.ramps = new Map();      // address -> timer
    this._wireDepth = 0;
  }

  addComponent({ id, type, label, access = 'none', driver = null }) {
    if (this.components.has(id)) throw new Error(`Duplicate component code name: ${id}`);
    const comp = { id, type, label: label || id, access, driver, controls: new Map() };
    this.components.set(id, comp);
    return comp;
  }

  removeAll() {
    for (const t of this.ramps.values()) clearInterval(t);
    this.ramps.clear();
    this.components.clear();
    this.wires = [];
  }

  // Define (or redefine) a control. Keeps the current value if the control already exists.
  defineControl(compId, name, spec) {
    const comp = this.components.get(compId);
    if (!comp) throw new Error(`No component ${compId}`);
    const existing = comp.controls.get(name);
    const meta = {
      name,
      type: TYPES.includes(spec.type) ? spec.type : 'float',
      mode: spec.mode || 'rw',
      min: spec.min, max: spec.max, units: spec.units || '',
      choices: spec.choices, decimals: spec.decimals,
      onText: spec.onText, offText: spec.offText, taper: spec.taper,
      label: spec.label || name,
      value: undefined,
    };
    if (meta.type === 'float' || meta.type === 'int') {
      if (!Number.isFinite(meta.min)) meta.min = meta.type === 'float' ? 0 : 0;
      if (!Number.isFinite(meta.max)) meta.max = meta.type === 'float' ? 1 : 100;
    }
    const initial = existing ? existing.value : (spec.value ?? spec.default ?? (meta.type === 'string' ? '' : meta.type === 'enum' ? (meta.choices?.[0] ?? '') : (meta.type === 'bool' || meta.type === 'trigger') ? false : meta.min ?? 0));
    meta.value = coerce(meta, initial);
    if (spec.stringOverride != null) meta.stringOverride = spec.stringOverride;
    comp.controls.set(name, meta);
    this.emit('meta', `${compId}.${name}`, meta);
    return meta;
  }

  getMeta(addr) {
    const [c, n] = splitAddress(addr);
    return this.components.get(c)?.controls.get(n);
  }

  describe(addr) {
    const m = this.getMeta(addr);
    if (!m) return null;
    return { value: m.value, string: stringOf(m), position: positionOf(m) };
  }

  // Called by panels / API / wires / snapshots. Routes to the driver if one handles it.
  set(addr, value, opts = {}) {
    const [cid, name] = splitAddress(addr);
    const comp = this.components.get(cid);
    const meta = comp?.controls.get(name);
    if (!meta) return { ok: false, error: `Unknown control ${addr}` };
    if (meta.mode === 'r' && !opts.internal) return { ok: false, error: `${addr} is read-only` };

    if (opts.ramp > 0 && (meta.type === 'float' || meta.type === 'int')) {
      this._ramp(addr, meta, coerce(meta, value), opts.ramp, opts);
      return { ok: true };
    }
    this._cancelRamp(addr);
    const v = coerce(meta, value);
    if (meta.type === 'trigger') {
      comp.driver?.onSet?.(name, true, opts);
      this.emit('trigger', addr, opts);
      this._propagate(addr, true, opts);
      return { ok: true };
    }
    // Driver may veto or take over (e.g. Q-SYS echoes the real value back later).
    const handled = comp.driver?.onSet?.(name, v, opts);
    if (handled === false) return { ok: false, error: 'Rejected by device' };
    this.update(addr, v, opts);
    return { ok: true };
  }

  // Changes a value without calling the driver (drivers use this for feedback).
  update(addr, value, opts = {}) {
    const meta = this.getMeta(addr);
    if (!meta) return;
    const v = coerce(meta, value);
    const changed = meta.value !== v || opts.stringOverride !== undefined;
    if (opts.stringOverride !== undefined) meta.stringOverride = opts.stringOverride;
    meta.value = v;
    if (changed) {
      this.emit('change', addr, meta, opts);
      this._propagate(addr, v, opts);
    }
  }

  // Wires: when "from" changes, set "to". Guard against loops.
  _propagate(addr, value, opts) {
    if (this._wireDepth > 16) return;
    const targets = this.wires.filter(w => w.from === addr);
    if (!targets.length) return;
    this._wireDepth++;
    try {
      for (const w of targets) {
        let v = value;
        if (w.invert) v = typeof v === 'boolean' ? !v : v;
        this.set(w.to, v, { ...opts, source: 'wire', internal: true, ramp: 0 });
      }
    } finally { this._wireDepth--; }
  }

  _cancelRamp(addr) {
    const t = this.ramps.get(addr);
    if (t) { clearInterval(t); this.ramps.delete(addr); }
  }

  _ramp(addr, meta, target, seconds, opts) {
    this._cancelRamp(addr);
    const start = meta.value;
    const t0 = Date.now();
    const total = seconds * 1000;
    const [cid, name] = splitAddress(addr);
    const driver = this.components.get(cid)?.driver;
    const step = () => {
      const k = Math.min(1, (Date.now() - t0) / total);
      const v = start + (target - start) * k;
      const val = meta.type === 'int' ? Math.round(v) : v;
      driver?.onSet?.(name, val, { ...opts, ramping: true });
      this.update(addr, val, opts);
      if (k >= 1) this._cancelRamp(addr);
    };
    this.ramps.set(addr, setInterval(step, 50));
    step();
  }

  allAddresses() {
    const out = [];
    for (const c of this.components.values()) for (const n of c.controls.keys()) out.push(`${c.id}.${n}`);
    return out;
  }

  // Full description used by the designer and the external API.
  snapshotMeta() {
    const comps = [];
    for (const c of this.components.values()) {
      const controls = [];
      for (const m of c.controls.values()) {
        controls.push({
          name: m.name, label: m.label, type: m.type, mode: m.mode,
          min: m.min, max: m.max, units: m.units, choices: m.choices,
          decimals: m.decimals, onText: m.onText, offText: m.offText, taper: m.taper,
          value: m.value, string: stringOf(m), position: positionOf(m),
        });
      }
      comps.push({ id: c.id, type: c.type, label: c.label, access: c.access, status: c.driver?.status?.() ?? null, controls });
    }
    return comps;
  }
}
