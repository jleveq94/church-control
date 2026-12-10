// Global Caché iTach / iTach Flex / Global Connect / GC-100 driver.
// Unified TCP API, port 4998, commands and replies end in a carriage return.
//   setstate,<module>:<port>,<0|1>   -> state,<module>:<port>,<0|1>
//   getstate,<module>:<port>         -> state,<module>:<port>,<0|1>      (relays and contact-closure sensors)
//   sendir,<module>:<port>,<id>,<freq>,<repeat>,<offset>,<on>,<off>…  -> completeir,<module>:<port>,<id>
//   getdevices -> device,… lines, endlistdevices      getversion -> version string
// Errors: iTach "ERR_1:1,014", Flex/Global Connect "ERR RO002", GC-100 "unknowncommand 21".
// Serial (IP2SL, Flex, Global Connect, GC-100) is a raw TCP bridge on port 4999 (GC-100 second port: 5000).
//
// Built for installs: name each relay, pulse relays, switch all, and power-sequence relays on in order
// and off in reverse (amps last on, first off). Relay states are restored if the unit reboots.
import net from 'node:net';
import { unescapeString, escapeForDisplay, Backoff } from '../util.js';

export const MODELS = {
  'itach-ip2cc': { label: 'iTach IP2CC / WF2CC — 3 relays', relays: ['1:1', '1:2', '1:3'] },
  'flex-relay': { label: 'iTach Flex + Relay/Sensor cable — 4 relays, 4 sensors', relays: ['1:1', '1:2', '1:3', '1:4'], sensors: ['2:1', '2:2', '2:3', '2:4'] },
  'gconnect-relay': { label: 'Global Connect Relay — 6 relays', relays: ['1:1', '1:2', '1:3', '1:4', '1:5', '1:6'] },
  'gc-100-12': { label: 'GC-100-12 — 3 relays, 6 IR, 2 serial', relays: ['3:1', '3:2', '3:3'], ir: ['4:1', '4:2', '4:3', '5:1', '5:2', '5:3'], serial: [4999, 5000] },
  'gc-100-06': { label: 'GC-100-06 — 3 IR, 1 serial', ir: ['2:1', '2:2', '2:3'], serial: [4999] },
  'itach-ip2ir': { label: 'iTach IP2IR / WF2IR — 3 IR', ir: ['1:1', '1:2', '1:3'] },
  'itach-ip2sl': { label: 'iTach IP2SL / WF2SL — RS-232', serial: [4999] },
  'flex-ir': { label: 'iTach Flex + IR cable — 1 IR', ir: ['1:1'] },
  'flex-serial': { label: 'iTach Flex + Serial cable — RS-232', serial: [4999] },
  'gconnect-ir': { label: 'Global Connect IR — 3 IR', ir: ['1:1', '1:2', '1:3'] },
  'gconnect-serial': { label: 'Global Connect Serial — RS-232/485', serial: [4999] },
};

export const info = {
  type: 'globalcache',
  label: 'Global Caché (iTach / Flex / Global Connect)',
  description: 'Relays for power strips, screens, lifts and amp triggers; contact-closure sensors; IR; RS-232. Includes power sequencing.',
  models: Object.fromEntries(Object.entries(MODELS).map(([k, m]) => [k, m.label])),
};

const ERRORS = {
  '001': 'Unknown command', '002': 'Invalid syntax', '003': 'Invalid module address', '004': 'Invalid connector address',
  '005': 'Not supported', '014': 'Wrong connector type (relay?)', '016': 'No carriage return',
  RO001: 'Invalid relay type', RO002: 'Invalid relay state', RO003: 'Relay type not supported', RO004: 'Relay disabled or unavailable',
  SI001: 'Sensor not available', IR001: 'Invalid IR ID', IR002: 'Invalid IR frequency', IR003: 'Invalid IR repeat', IR008: 'IR port busy',
  SL001: 'Invalid baud rate', SL002: 'Invalid flow control', SL003: 'Invalid parity',
};

// Pronto hex ("0000 006D 0022 0002 …") -> Global Caché sendir timing ("38029,1,1,on,off,…")
export function prontoToGc(pronto) {
  const w = pronto.trim().split(/\s+/).map(x => parseInt(x, 16));
  if (w.length < 6 || w[0] !== 0 || w.some(Number.isNaN)) return null;
  const freq = Math.round(1000000 / (w[1] * 0.241246));
  const once = w[2], rep = w[3], pairs = w.slice(4, 4 + 2 * (once + rep));
  if (pairs.length < 2) return null;
  const offset = once && rep ? 2 * once + 1 : 1;
  return `${freq},1,${offset},${pairs.join(',')}`;
}

export function create(engine, comp, config, ctx) {
  const id = comp.id;
  const model = MODELS[config.model] || MODELS['itach-ip2cc'];
  const port = Number(config.port) || 4998;
  const relayAddr = model.relays || [];
  const relays = relayAddr.map((addr, i) => ({ addr, n: i + 1, ...(config.relays?.[i] || {}) }));
  const sensors = (model.sensors || []).map((addr, i) => ({ addr, n: i + 1, ...(config.sensors?.[i] || {}) }));
  const irPorts = model.ir || [];
  const irCmds = (config.irCommands || []).filter(c => c?.name && c?.code);
  const serialPorts = model.serial || [];
  const serialCmds = (config.serialCommands || []).filter(c => c?.name && c?.string);
  const pollMs = Math.max(1, Number(config.pollSeconds) || 5) * 1000;
  const restore = config.restoreOnReconnect !== false;
  const saved = ctx.state; saved.relays ||= {};           // last commanded state per address, kept across restarts
  let sock = null, ser = null, stopped = false, timer = null, serTimer = null, pollTimer = null, rx = '', serRx = '';
  let online = false, serOnline = false, lastError = '', version = '', devices = [], listing = false, irId = 1;
  let seqTimers = [];
  const backoff = new Backoff(), serBackoff = new Backoff();
  const pulseTimers = new Map();

  // ---------- controls ----------
  const def = (n, spec) => engine.defineControl(id, n, spec);
  def('connected', { type: 'bool', mode: 'r', onText: 'Connected', offText: 'Offline' });
  def('status', { type: 'string', mode: 'r' });
  def('version', { type: 'string', mode: 'r', label: 'Firmware' });
  def('last_error', { type: 'string', mode: 'r' });
  for (const r of relays) {
    def(`relay.${r.n}`, { type: 'bool', label: r.label || `Relay ${r.n}`, onText: 'On', offText: 'Off', value: !!saved.relays[r.addr] });
    def(`relay.${r.n}.pulse`, { type: 'trigger', label: `Pulse ${r.label || `relay ${r.n}`}` });
  }
  if (relays.length) {
    def('all.on', { type: 'trigger', label: 'All relays on' });
    def('all.off', { type: 'trigger', label: 'All relays off' });
    def('sequence.on', { type: 'trigger', label: 'Power up (in order)' });
    def('sequence.off', { type: 'trigger', label: 'Power down (reverse order)' });
    def('sequence.step', { type: 'float', min: 0, max: 30, units: 's', decimals: 1, value: Number(config.sequenceStep ?? 2), label: 'Seconds between steps' });
    def('sequence.running', { type: 'bool', mode: 'r', onText: 'Sequencing', offText: 'Idle' });
    def('sequence.state', { type: 'string', mode: 'r', label: 'Power state' });
  }
  for (const s of sensors) def(`sensor.${s.n}`, { type: 'bool', mode: 'r', label: s.label || `Sensor ${s.n}`, onText: 'Closed', offText: 'Open' });
  for (const c of irCmds) def(`ir.${c.name}`, { type: 'trigger', label: c.label || c.name });
  if (serialPorts.length) {
    def('serial.connected', { type: 'bool', mode: 'r', onText: 'Connected', offText: 'Offline' });
    def('serial.tx', { type: 'string', label: 'Send to RS-232' });
    def('serial.rx', { type: 'string', mode: 'r', label: 'Received from RS-232' });
    for (const c of serialCmds) def(`serial.${c.name}`, { type: 'trigger', label: c.label || c.name });
  }

  const up = (n, v) => engine.update(`${id}.${n}`, v, { internal: true });
  const statusText = () => (!config.host ? 'No IP address set' : online ? `${model.label.split(' — ')[0]} at ${config.host}${version ? ` · fw ${version}` : ''}` : (lastError || `Connecting to ${config.host}:${port}…`));
  const setOnline = (v, err) => { online = v; if (err !== undefined) lastError = err; up('connected', v); up('status', statusText()); };

  // ---------- main API socket ----------
  function send(cmd) {
    if (!sock || !online) return false;
    ctx.log(`${id} -> ${cmd}`);
    sock.write(cmd + '\r');
    return true;
  }
  function onLine(line) {
    ctx.log(`${id} <- ${line}`);
    let m;
    if ((m = /^state,(\d+:\d+),(\d)/.exec(line))) {
      const v = Number(m[2]);
      const r = relays.find(x => x.addr === m[1]);
      if (r) { up(`relay.${r.n}`, v !== 0); if (!pulseTimers.has(r.n)) saved.relays[r.addr] = v; return; }
      const s = sensors.find(x => x.addr === m[1]);
      if (s) up(`sensor.${s.n}`, v !== 0);
      return;
    }
    if (line.startsWith('device,')) { devices.push(line.slice(7)); return; }
    if (line === 'endlistdevices') { listing = false; ctx.log(`${id}: modules ${devices.join(' | ')}`); return; }
    if ((m = /^ERR_(\d+:\d+),(\d+)/.exec(line)) || (m = /^ERR\s+(\S+)/.exec(line)) || (m = /^unknowncommand\s*(\d*)/.exec(line))) {
      const code = m[2] || m[1] || '';
      const text = `${ERRORS[code] || 'Error'} (${line})`;
      lastError = text; up('last_error', text); ctx.log(`${id}: ${text}`);
      return;
    }
    if (line.startsWith('completeir') || line.startsWith('stopir')) return;
    if (line === 'busyir') { up('last_error', 'IR port busy'); return; }
    if ((m = /^version,\d+,(.+)$/.exec(line)) || (!version && /^[0-9A-Za-z][0-9A-Za-z.\-]{2,}$/.test(line) && !line.includes(','))) {
      version = (m ? m[1] : line); up('version', version); up('status', statusText());
    }
  }
  function poll() {
    for (const r of relays) send(`getstate,${r.addr}`);
    for (const s of sensors) send(`getstate,${s.addr}`);
  }
  function connect() {
    if (stopped || !config.host) { up('status', statusText()); return; }
    sock = net.createConnection({ host: config.host, port, localAddress: ctx.localAddress || undefined });
    sock.setKeepAlive(true, 10000);
    sock.setNoDelay(true);
    sock.on('connect', () => {
      backoff.reset(); setOnline(true, '');
      ctx.log(`${id} connected to ${config.host}:${port}`);
      send('getversion'); devices = []; listing = true; send('getdevices');
      if (config.serialBaud && serialPorts.length) send(`set_SERIAL,1:1,${config.serialBaud},${config.serialFlow || 'FLOW_NONE'},${config.serialParity || 'PARITY_NO'}`);
      // The unit forgets relay states when it reboots. Put back what we last set (or just read them).
      if (restore) for (const r of relays) if (r.addr in saved.relays) send(`setstate,${r.addr},${saved.relays[r.addr] ? 1 : 0}`);
      poll();
      clearInterval(pollTimer);
      pollTimer = setInterval(poll, sensors.length ? Math.min(pollMs, 1000) : pollMs);
    });
    sock.on('data', d => {
      rx += d.toString('latin1');
      let i;
      while ((i = rx.search(/[\r\n]/)) >= 0) { const line = rx.slice(0, i).trim(); rx = rx.slice(i + 1); if (line) onLine(line); }
      if (rx.length > 65536) rx = '';
    });
    sock.on('error', e => { lastError = e.code === 'ECONNREFUSED' ? `Refused by ${config.host}:${port}` : e.message; });
    sock.on('close', () => {
      clearInterval(pollTimer); sock = null; setOnline(false);
      if (!stopped) timer = setTimeout(connect, backoff.next());
    });
  }

  // ---------- serial bridge ----------
  const serDelim = unescapeString(config.serialDelimiter ?? '\\r');
  function connectSerial() {
    if (stopped || !config.host || !serialPorts.length) return;
    ser = net.createConnection({ host: config.host, port: Number(config.serialTcpPort) || serialPorts[Number(config.serialIndex) || 0] || 4999, localAddress: ctx.localAddress || undefined });
    ser.on('connect', () => { serBackoff.reset(); serOnline = true; up('serial.connected', true); });
    ser.on('data', d => {
      serRx += d.toString('latin1');
      if (!serDelim) { up('serial.rx', escapeForDisplay(serRx)); serRx = ''; return; }
      let i;
      while ((i = serRx.indexOf(serDelim)) >= 0) { const msg = serRx.slice(0, i); serRx = serRx.slice(i + serDelim.length); if (msg) up('serial.rx', escapeForDisplay(msg)); }
    });
    ser.on('error', () => {});
    ser.on('close', () => { serOnline = false; up('serial.connected', false); ser = null; if (!stopped) serTimer = setTimeout(connectSerial, serBackoff.next()); });
  }
  const serialSend = text => { if (ser && serOnline) { ser.write(Buffer.from(unescapeString(text), 'latin1')); ctx.log(`${id} serial -> ${text}`); } };

  // ---------- relays ----------
  function setRelay(r, on) {
    saved.relays[r.addr] = on ? 1 : 0; ctx.persist();
    up(`relay.${r.n}`, on); // optimistic; the device's reply confirms
    send(`setstate,${r.addr},${on ? 1 : 0}`);
  }
  function pulse(r) {
    const ms = Math.max(50, Number(r.pulseMs) || 500);
    clearTimeout(pulseTimers.get(r.n));
    send(`setstate,${r.addr},1`); up(`relay.${r.n}`, true);
    pulseTimers.set(r.n, setTimeout(() => { pulseTimers.delete(r.n); send(`setstate,${r.addr},${saved.relays[r.addr] ? 1 : 0}`); up(`relay.${r.n}`, !!saved.relays[r.addr]); }, ms));
  }
  function sequence(on) {
    for (const t of seqTimers) clearTimeout(t);
    seqTimers = [];
    const list = relays.filter(r => r.sequence !== false);
    const order = on ? list : [...list].reverse();
    const step = Math.max(0, Number(engine.getMeta(`${id}.sequence.step`)?.value ?? 2)) * 1000;
    up('sequence.running', true); up('sequence.state', on ? 'Powering up…' : 'Powering down…');
    order.forEach((r, i) => seqTimers.push(setTimeout(() => setRelay(r, on), i * step)));
    seqTimers.push(setTimeout(() => { up('sequence.running', false); up('sequence.state', on ? 'On' : 'Off'); }, Math.max(0, order.length - 1) * step + 50));
  }

  // ---------- IR ----------
  function sendIr(c) {
    let code = String(c.code).trim();
    if (/^sendir,/i.test(code)) { send(code.replace(/^sendir,/i, 'sendir,')); return; }
    if (/^0000\s/.test(code)) code = prontoToGc(code) || '';
    if (!code) { up('last_error', `IR code for ${c.name} isn't valid (use Global Caché sendir timing or Pronto hex)`); return; }
    const parts = code.split(',');
    if (c.repeat) parts[1] = String(Math.max(1, Number(c.repeat)));
    const addr = c.port || irPorts[0] || '1:1';
    irId = irId % 65535 + 1;
    send(`sendir,${addr},${irId},${parts.join(',')}`);
  }

  return {
    start() {
      up('status', statusText());
      if (relays.length) up('sequence.state', relays.some(r => saved.relays[r.addr]) ? 'On' : 'Off');
      connect(); connectSerial();
    },
    stop() {
      stopped = true;
      clearTimeout(timer); clearTimeout(serTimer); clearInterval(pollTimer);
      for (const t of seqTimers) clearTimeout(t);
      for (const t of pulseTimers.values()) clearTimeout(t);
      sock?.destroy(); ser?.destroy();
    },
    onSet(name, value) {
      let m;
      if ((m = /^relay\.(\d+)$/.exec(name))) { const r = relays[Number(m[1]) - 1]; if (r) setRelay(r, !!value); return true; }
      if ((m = /^relay\.(\d+)\.pulse$/.exec(name))) { const r = relays[Number(m[1]) - 1]; if (r) pulse(r); return true; }
      if (name === 'all.on' || name === 'all.off') { for (const r of relays) setRelay(r, name === 'all.on'); up('sequence.state', name === 'all.on' ? 'On' : 'Off'); return true; }
      if (name === 'sequence.on') { sequence(true); return true; }
      if (name === 'sequence.off') { sequence(false); return true; }
      if (name.startsWith('ir.')) { const c = irCmds.find(x => `ir.${x.name}` === name); if (c) sendIr(c); return true; }
      if (name === 'serial.tx') { serialSend(String(value)); return true; }
      if (name.startsWith('serial.')) { const c = serialCmds.find(x => `serial.${x.name}` === name); if (c) serialSend(c.string); return true; }
      return true;
    },
    status() { return { online, text: statusText() }; },
  };
}
