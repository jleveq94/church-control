// Emulate mode: run a design on any computer, no Mac mini, Dante or devices needed (like Q-SYS Designer's Emulate).
// For each device in the design:
//   - products with a built-in simulator (Global Caché, WattBox, Extron SIS, Shelly, PJLink, sACN node) get a simulated
//     unit on this computer and the real driver talks to it, so sequencing, feedback and errors behave for real;
//   - anything else is "held": its controls work and keep their values, but nothing answers.
// Audio: the engine plays simulated sources into the Dante inputs and can play Dante out 1–2 on this
// computer's speakers (muted until you turn it up on the Emulator tab).
import { fakeGlobalCache } from './emulators/globalcache.js';
import { fakeWattBox, fakeExtron, fakeShelly, fakePjlink, fakeSacnNode } from './emulators/devices.js';
import { makeLogger } from './util.js';

const log = makeLogger('emulate');

// Which simulator serves which component type. key = the unit's "shape": a simulator is reused across
// deploys (so relays stay where they were) unless its shape changes.
const SIMS = {
  globalcache: {
    key: c => `gc:${c.config?.model}`,
    start: async c => { const f = fakeGlobalCache({ model: c.config?.model || 'itach-ip2cc' }); const p = await f.listen(); return { fake: f, conn: { host: '127.0.0.1', port: p.port, serialTcpPort: p.serialPort } }; },
  },
  'block:snapav-wattbox-ip': {
    key: c => `wb:${c.config?.outlets}`,
    start: async c => { const f = await fakeWattBox({ outlets: Number(c.config?.outlets) || 8, anyLogin: true }); return { fake: f, conn: { host: '127.0.0.1', port: f.port } }; },
  },
  'block:extron-sis-switcher': {
    key: () => 'extron',
    start: async () => { const f = await fakeExtron(); return { fake: f, conn: { host: '127.0.0.1', port: f.port, password: '' } }; },
  },
  'block:shelly-gen2-relay': {
    key: c => `shelly:${c.config?.channels}`,
    start: async c => { const f = await fakeShelly({ channels: Number(c.config?.channels) || 1 }); return { fake: f, conn: { host: '127.0.0.1', port: f.port } }; },
  },
  // sACN goes to a simulated node on this computer instead of the network, so emulating never lights a real rig.
  'block:obsidian-netron-en4': {
    key: () => 'sacn',
    start: async () => { const f = await fakeSacnNode(); return { fake: f, conn: { host: '127.0.0.1', port: f.port, nicAddress: '' } }; },
  },
  // The built-in sACN block: when sending, stream to a simulated node on this computer (never the real rig);
  // when receiving, synthesise a gentle test chase so the designer shows live movement without a console.
  sacn: {
    key: c => `sacn:${c.config?.direction === 'send' ? 'send' : 'receive'}`,
    start: async c => {
      if (c.config?.direction === 'send') { const f = await fakeSacnNode(); return { fake: f, conn: { host: '127.0.0.1', port: f.port, nicAddress: '' } }; }
      return { fake: { close() {} }, conn: { emulateReceive: true, nicAddress: '' } };
    },
  },
  'block:pjlink-projector': {
    key: c => `pj:${c.config?.password || ''}`,
    start: async c => { const f = await fakePjlink({ password: c.config?.password || '' }); return { fake: f, conn: { host: '127.0.0.1', port: f.port } }; },
  },
};

const VIRTUAL = t => ['custom', 'logic', 'snapshot-bank', 'core', 'station'].includes(t) || String(t).startsWith('dsp-');

export class Emulator {
  constructor() { this.running = new Map(); /* component id -> { key, fake, config } */ this.summary = []; }

  hasSimulator(type) { return !!SIMS[type]; }

  // Called for each component before its driver is created. Returns { config, mode }.
  async prepare(c) {
    if (VIRTUAL(c.type)) return { config: c.config || {}, mode: 'virtual' };
    const sim = SIMS[c.type];
    if (!sim) return { config: { ...(c.config || {}), host: '' }, mode: 'held' };
    const key = sim.key(c), prev = this.running.get(c.id);
    if (prev && prev.type === c.type && prev.key === key) return { config: { ...c.config, ...prev.conn }, mode: 'simulated' };
    prev?.fake.close?.();
    try {
      const r = await sim.start(c);
      this.running.set(c.id, { ...r, key, type: c.type });
      log(`${c.id}: simulated unit on 127.0.0.1:${r.conn.port}`);
      return { config: { ...c.config, ...r.conn }, mode: 'simulated' };
    } catch (e) {
      log(`simulator for ${c.id} failed: ${e.message}`);
      this.running.delete(c.id);
      return { config: { ...(c.config || {}), host: '' }, mode: 'held' };
    }
  }

  // Stop simulators for components that are no longer in the design.
  prune(ids) {
    for (const [id, r] of this.running) if (!ids.has(id)) { r.fake.close?.(); this.running.delete(id); }
  }

  stopAll() { for (const r of this.running.values()) r.fake.close?.(); this.running.clear(); }
}

// Wrap a "held" device: no network, controls keep whatever they're set to, status says so.
export function holdDriver(engine, compId, real) {
  if (!engine.getMeta(`${compId}.status`)) engine.defineControl(compId, 'status', { type: 'string', mode: 'r' });
  if (!engine.getMeta(`${compId}.connected`)) engine.defineControl(compId, 'connected', { type: 'bool', mode: 'r', onText: 'Connected', offText: 'Offline' });
  const say = () => {
    if (engine.getMeta(`${compId}.connected`)) engine.update(`${compId}.connected`, true, { internal: true });
    if (engine.getMeta(`${compId}.status`)) engine.update(`${compId}.status`, 'Emulated (no simulator for this product: controls hold their values)', { internal: true });
  };
  return {
    ...real,
    start() { try { real.start?.(); } catch {} say(); setTimeout(say, 50); },
    stop() { try { real.stop?.(); } catch {} },
    onSet(name, value) { try { real.onSet?.(name, value); } catch {} return true; },
    status: () => ({ online: true, text: 'Emulated (held)' }),
    emulated: 'held',
  };
}

// Default simulated sources for the Dante inputs: a sensible church service.
export const DEFAULT_SOURCES = [
  { ch: 1, type: 1, level: -16 }, { ch: 2, type: 2, level: -18 }, { ch: 3, type: 3, level: -18 }, { ch: 4, type: 2, level: -22 },
  { ch: 5, type: 3, level: -24 }, { ch: 6, type: 9, level: -18 }, { ch: 7, type: 4, level: -18 }, { ch: 8, type: 5, level: -18 },
];
export const SOURCE_NAMES = ['Silence', 'Talker 1', 'Talker 2', 'Talker 3', 'Music L', 'Music R', 'Pink noise', 'Tone 1 kHz', 'Kick drum', 'Bass guitar'];
