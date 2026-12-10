// Generic TCP / UDP device: command buttons, a raw send field, received text and simple feedback rules.
import net from 'node:net';
import dgram from 'node:dgram';
import { unescapeString, escapeForDisplay, Backoff } from '../util.js';

export const info = {
  type: 'tcp-device',
  label: 'TCP / UDP Device',
  description: 'Send command strings to any device over TCP or UDP and parse its replies.',
};

const DELIMS = { cr: '\r', lf: '\n', crlf: '\r\n', none: '' };

export function create(engine, comp, config, ctx) {
  const id = comp.id;
  const protocol = config.protocol === 'udp' ? 'udp' : 'tcp';
  const delim = config.delimiter in DELIMS ? DELIMS[config.delimiter] : unescapeString(config.delimiter ?? '\r');
  const commands = (config.commands || []).filter(c => c?.name);
  const rules = (config.feedback || []).filter(r => r?.match && r?.control);
  let sock = null, udp = null, stopped = false, timer = null, rxBuf = '', online = false, lastError = '';
  const backoff = new Backoff();

  engine.defineControl(id, 'connected', { type: 'bool', mode: 'r', onText: 'Connected', offText: 'Offline' });
  engine.defineControl(id, 'rx', { type: 'string', mode: 'r', label: 'Last received' });
  engine.defineControl(id, 'tx', { type: 'string', label: 'Send string' });
  for (const c of commands) engine.defineControl(id, c.name, { type: 'trigger', label: c.label || c.name });
  for (const c of config.controls || []) if (c?.name) engine.defineControl(id, c.name, c);

  const setOnline = (v, err = '') => {
    online = v; lastError = err;
    engine.update(`${id}.connected`, v, { internal: true });
  };

  function handleMessage(msg) {
    engine.update(`${id}.rx`, escapeForDisplay(msg), { internal: true });
    ctx.log(`${id} <- ${escapeForDisplay(msg)}`);
    for (const r of rules) {
      let m;
      try { m = new RegExp(r.match).exec(msg); } catch { continue; }
      if (!m) continue;
      const raw = r.value == null || r.value === '' ? (m[1] ?? m[0]) : String(r.value).replace(/\$(\d)/g, (_, n) => m[n] ?? '');
      engine.update(`${id}.${r.control}`, raw, { internal: true });
    }
  }

  function onData(chunk) {
    rxBuf += chunk.toString('latin1');
    if (!delim) { handleMessage(rxBuf); rxBuf = ''; return; }
    let i;
    while ((i = rxBuf.indexOf(delim)) >= 0) {
      const msg = rxBuf.slice(0, i);
      rxBuf = rxBuf.slice(i + delim.length);
      if (msg.length) handleMessage(msg);
    }
    if (rxBuf.length > 65536) rxBuf = '';
  }

  function send(text) {
    const bytes = Buffer.from(unescapeString(text), 'latin1');
    ctx.log(`${id} -> ${escapeForDisplay(bytes.toString('latin1'))}`);
    if (protocol === 'udp') {
      if (!udp) return false;
      udp.send(bytes, Number(config.port), config.host);
      return true;
    }
    if (!sock || !online) return false;
    sock.write(bytes);
    return true;
  }

  function connectTcp() {
    if (stopped || !config.host || !config.port) return;
    sock = net.createConnection({ host: config.host, port: Number(config.port), localAddress: ctx.localAddress || undefined });
    sock.setKeepAlive(true, 10000);
    sock.on('connect', () => { backoff.reset(); setOnline(true); ctx.log(`${id} connected to ${config.host}:${config.port}`); });
    sock.on('data', onData);
    sock.on('error', e => { lastError = e.message; });
    sock.on('close', () => {
      setOnline(false, lastError);
      sock = null;
      if (!stopped) timer = setTimeout(connectTcp, backoff.next());
    });
  }

  return {
    start() {
      if (protocol === 'udp') {
        udp = dgram.createSocket('udp4');
        udp.on('message', onData);
        udp.on('error', e => setOnline(false, e.message));
        udp.bind({ address: ctx.localAddress || undefined, port: Number(config.localPort) || 0 }, () => setOnline(true));
      } else connectTcp();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      sock?.destroy(); udp?.close();
    },
    onSet(name, value) {
      if (name === 'tx') { send(value); return true; }
      const cmd = commands.find(c => c.name === name);
      if (cmd) { send(cmd.string); return true; }
      return true;
    },
    status() {
      return { online, text: online ? `${protocol.toUpperCase()} ${config.host}:${config.port}` : (lastError || 'Connecting…') };
    },
  };
}
