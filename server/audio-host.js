// Starts and supervises the audio engine (engine/build/ccaudio) and talks to it over 127.0.0.1.
// The engine does the real-time DSP on Dante Virtual Soundcard; this side sends it the audio design,
// control changes, and receives meters.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { makeLogger } from './util.js';

const EXIT_TEXT = {
  12: 'Audio device not found. Is Dante Virtual Soundcard running and set to NIC 2?',
  13: 'Could not open the audio device',
  14: 'Could not start the audio device',
  20: 'Audio engine control port is busy',
  30: 'Audio device stopped delivering audio (DVS restarted or the port went down)',
};

export class AudioHost extends EventEmitter {
  constructor({ root, config }) {
    super();
    this.cfg = config;
    this.bin = path.join(root, 'engine', 'build', 'ccaudio');
    this.log = makeLogger('audio');
    this.state = 'off'; this.text = 'Audio engine off';
    this.info = {}; this.sock = null; this.proc = null;
    this.pending = new Map(); this.nextId = 1;
    this.graph = null; this.values = () => [];
    this.stopped = false;
    this.sim = { sources: [], monitor: -100 };  // emulate mode: simulated input sources and listening level
  }

  // Emulate mode: what each Dante input plays, and how loud Dante out 1-2 is on this computer's speakers.
  setSim({ sources, monitor } = {}) {
    if (sources) for (const s of sources) { const i = this.sim.sources.findIndex(x => x.ch === s.ch); if (i >= 0) this.sim.sources[i] = s; else this.sim.sources.push(s); }
    if (monitor != null) this.sim.monitor = Number(monitor);
    this._sendSim(sources, monitor != null);
  }
  _sendSim(only, monitorChanged = true) {
    if (!this.sock) return;
    for (const s of only || this.sim.sources) this.send({ cmd: 'siminput', ch: s.ch, type: s.type, level: s.level });
    if (monitorChanged) this.send({ cmd: 'monitor', gain: this.sim.monitor });
  }

  // System mute: every Dante output silent. Sent again whenever the engine (re)connects.
  setSystemMute(on) {
    this.sysMute = !!on;
    if (this.sock) this.send({ cmd: 'sysmute', on: this.sysMute });
  }

  get enabled() { return this.cfg.enabled !== false; }

  start() {
    if (!this.enabled) { this._status('off', 'Audio engine turned off in Settings'); return; }
    if (!fs.existsSync(this.bin)) { this._status('not-built', 'Audio engine not built. In Terminal: cd engine && make'); return; }
    if (this.proc) return;
    const c = this.cfg;
    const args = ['--port', String(c.port), '--rate', String(c.rate), '--block', String(c.block), '--inputs', String(c.inputs), '--outputs', String(c.outputs)];
    const backend = this.forceNull ? 'null' : c.backend;
    if (backend && backend !== 'default') args.push('--backend', backend);
    if (c.emulate) {
      // Emulate mode: simulated Dante inputs; Dante out 1-2 to this computer's speakers (muted until asked)
      args.push('--sim-inputs', String(c.inputs), '--monitor', String(this.sim.monitor ?? -100));
      if (backend !== 'null') args.push('--playback-only');
      if (c.emulateDevice && backend !== 'null') args.push('--device', c.emulateDevice);
    } else if (c.device && backend !== 'null') args.push('--device', c.device);
    this._status('starting', 'Starting audio engine…');
    const p = this.proc = spawn(this.bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let lastErr = '';
    p.stderr.on('data', d => { const s = d.toString().trim(); if (s) { lastErr = s.split('\n').pop(); this.log(s); } });
    p.on('exit', code => {
      this.proc = null;
      this._closeSock();
      if (this.stopped) return;
      if (this.cfg.emulate && !this.forceNull && [12, 13, 14, 30].includes(code)) {
        // no usable speakers on this computer: keep emulating, just silently
        this.forceNull = true; this.log('No speaker output available; emulating audio without sound.');
        setTimeout(() => this.start(), 200); return;
      }
      const text = EXIT_TEXT[code] || `Audio engine stopped (${code ?? 'signal'}). ${lastErr}`;
      this._status(code === 12 ? 'no-device' : 'stopped', text);
      setTimeout(() => this.start(), code === 12 ? 10000 : 3000);
    });
    this._connect(Date.now());
  }

  _connect(t0) {
    if (!this.proc) return;
    const s = net.createConnection({ host: '127.0.0.1', port: this.cfg.port });
    let buf = '';
    s.on('connect', () => {
      this.sock = s;
      this._status('running', 'Running');
      if (this.cfg.emulate) this._sendSim();
      if (this.sysMute) this.send({ cmd: 'sysmute', on: true });
      if (this.graph) this._sendGraph().catch(() => {});
    });
    s.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        this._onMessage(m);
      }
    });
    s.on('error', () => {});
    s.on('close', () => {
      if (this.sock === s) { this._closeSock(); if (this.proc && !this.stopped) setTimeout(() => this._connect(Date.now()), 500); }
      else if (this.proc && Date.now() - t0 < 8000) setTimeout(() => this._connect(t0), 150);
    });
  }

  _closeSock() {
    if (this.sock) { this.sock.destroy(); this.sock = null; }
    for (const { reject } of this.pending.values()) reject(new Error('audio engine disconnected'));
    this.pending.clear();
  }

  _onMessage(m) {
    if (m.id != null && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); p.resolve(m); return; }
    if (m.type === 'meters') { this.emit('meters', m.v); return; }
    if (m.type === 'status' || m.type === 'hello') { this.info = m; this.emit('status'); return; }
    if (m.ok === false) this.log(`engine: ${m.error}`);
  }

  _status(state, text) { this.state = state; this.text = text; this.emit('status'); }

  request(obj, timeout = 4000) {
    if (!this.sock) return Promise.reject(new Error(this.text));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('audio engine did not answer')); }, timeout);
      this.pending.set(id, { resolve: m => { clearTimeout(t); resolve(m); }, reject: e => { clearTimeout(t); reject(e); } });
      this.sock.write(JSON.stringify({ ...obj, id }) + '\n');
    });
  }

  send(obj) { if (this.sock) this.sock.write(JSON.stringify(obj) + '\n'); }

  set(block, ctl, value) { this.send({ cmd: 'set', block, ctl, value }); }

  // Load an audio design. values() returns [[block, ctl, value], …] for every writable control.
  async load(graph, values) {
    this.graph = graph; this.values = values;
    if (!this.sock) return { ok: true, pending: true };
    return this._sendGraph();
  }

  async _sendGraph() {
    const r = await this.request({ cmd: 'load', graph: this.graph });
    if (!r.ok) { this.log(`Audio design refused: ${(r.errors || []).join('; ')}`); return r; }
    const items = this.values();
    for (let i = 0; i < items.length; i += 2000) this.send({ cmd: 'setmany', items: items.slice(i, i + 2000) });
    this.emit('loaded');
    return r;
  }

  status() {
    const i = this.info || {};
    return {
      state: this.state, ok: this.state === 'running' || this.state === 'off',
      text: this.state === 'running' ? `${i.device || 'audio device'} · ${i.inputs ?? '?'} in / ${i.outputs ?? '?'} out · ${i.rate ? i.rate / 1000 : '?'} kHz · block ${i.block ?? '?'}` : this.text,
      cpu: this.state === 'running' ? i.cpu ?? 0 : 0, xruns: i.xruns ?? 0, device: i.device || '', silent: !!this.forceNull, systemMute: !!i.sysMute,
    };
  }

  stop() {
    this.stopped = true;
    this._closeSock();
    if (this.proc) this.proc.kill();
  }
}
