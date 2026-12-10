// Q-SYS Core driver over QRC (JSON-RPC 2.0, null-terminated, TCP 1710).
// Imports every component the Core exposes (Script Access = External or All), or only the
// code names you list, and keeps them live with a change group.
import net from 'node:net';
import { Backoff } from '../util.js';

export const info = {
  type: 'qsys-core',
  label: 'Q-SYS Core (legacy bridge)',
  hidden: true, // not offered in the designer: the Mac mini is the core
  description: 'Control a Q-SYS Core over QRC. Components need Script Access set to External or All in Q-SYS Designer.',
};

const MAX_CONTROLS = 3000;

function mapType(qc) {
  const t = String(qc.Type || '').toLowerCase();
  if (t.includes('bool')) return 'bool';
  if (t.includes('trigger')) return 'trigger';
  if (t.includes('int')) return 'int';
  if (t.includes('float') || t.includes('double')) return 'float';
  if (Number.isFinite(qc.ValueMin) && Number.isFinite(qc.ValueMax) && qc.ValueMax > qc.ValueMin) return 'float';
  if (typeof qc.Value === 'number') return 'float';
  return 'string';
}

export function create(engine, comp, config, ctx) {
  const id = comp.id;
  const port = Number(config.port) || 1710;
  const wanted = String(config.components || '').split(',').map(s => s.trim()).filter(Boolean);
  let sock = null, buf = '', nextId = 1, pending = new Map(), stopped = false, online = false;
  let timer = null, keepalive = null, lastError = '', designName = '';
  const backoff = new Backoff();
  const cg = `cc-${id}`;

  engine.defineControl(id, 'connected', { type: 'bool', mode: 'r', onText: 'Connected', offText: 'Offline' });
  engine.defineControl(id, 'design', { type: 'string', mode: 'r', label: 'Running design' });
  engine.defineControl(id, 'state', { type: 'string', mode: 'r', label: 'Core state' });

  function send(method, params) {
    if (!sock) return Promise.reject(new Error('not connected'));
    const msgId = nextId++;
    const msg = JSON.stringify({ jsonrpc: '2.0', id: msgId, method, params }) + '\0';
    sock.write(msg);
    return new Promise((resolve, reject) => {
      pending.set(msgId, { resolve, reject });
      setTimeout(() => { if (pending.delete(msgId)) reject(new Error(`${method} timed out`)); }, 10000);
    });
  }
  const notify = (method, params) => sock?.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\0');

  function onMessage(m) {
    if (m.id != null && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error))); else p.resolve(m.result);
      return;
    }
    if (m.method === 'EngineStatus') applyStatus(m.params);
    if (m.method === 'ChangeGroup.Poll') applyChanges(m.params?.Changes);
  }

  function applyStatus(s) {
    if (!s) return;
    designName = s.DesignName || designName;
    engine.update(`${id}.design`, designName, { internal: true });
    engine.update(`${id}.state`, s.State || '', { internal: true });
  }

  function applyChanges(changes) {
    for (const ch of changes || []) {
      if (!ch.Component) continue;
      const addr = `${id}.${ch.Component}:${ch.Name}`;
      const meta = engine.getMeta(addr);
      if (!meta) continue;
      engine.update(addr, meta.type === 'string' ? (ch.String ?? ch.Value) : ch.Value, { internal: true, source: 'device', stringOverride: ch.String });
    }
  }

  async function importComponents() {
    const list = await send('Component.GetComponents', {});
    const names = (list || []).map(c => c.Name).filter(n => !wanted.length || wanted.includes(n));
    let total = 0;
    for (const name of names) {
      const res = await send('Component.GetControls', { Name: name });
      const controls = (res?.Controls || []).slice(0, Math.max(0, MAX_CONTROLS - total));
      total += controls.length;
      for (const qc of controls) {
        const type = mapType(qc);
        engine.defineControl(id, `${name}:${qc.Name}`, {
          type,
          mode: /read only/i.test(qc.Direction || '') ? 'r' : 'rw',
          min: Number.isFinite(qc.ValueMin) ? qc.ValueMin : undefined,
          max: Number.isFinite(qc.ValueMax) ? qc.ValueMax : undefined,
          value: type === 'string' ? (qc.String ?? qc.Value) : qc.Value,
          stringOverride: qc.String,
          label: `${name} · ${qc.Name}`,
        });
      }
      if (controls.length) {
        await send('ChangeGroup.AddComponentControl', { Id: cg, Component: { Name: name, Controls: controls.map(c => ({ Name: c.Name })) } });
      }
      if (total >= MAX_CONTROLS) { ctx.log(`${id}: control limit (${MAX_CONTROLS}) reached; list component code names to narrow the import`); break; }
    }
    await send('ChangeGroup.AutoPoll', { Id: cg, Rate: 0.1 });
    engine.emit('structure');
    ctx.log(`${id}: imported ${names.length} components, ${total} controls`);
  }

  function connect() {
    if (stopped || !config.host) return;
    sock = net.createConnection({ host: config.host, port, localAddress: ctx.localAddress || undefined });
    sock.on('connect', async () => {
      backoff.reset();
      ctx.log(`${id} connected to Q-SYS Core ${config.host}:${port}`);
      try {
        if (config.user) await send('Logon', { User: config.user, Password: String(config.password ?? '') });
        applyStatus(await send('StatusGet', {}));
        await importComponents();
        online = true; lastError = '';
        engine.update(`${id}.connected`, true, { internal: true });
        keepalive = setInterval(() => notify('NoOp', {}), 20000);
      } catch (e) {
        lastError = e.message;
        ctx.log(`${id} setup failed: ${e.message}`);
        sock?.destroy();
      }
    });
    sock.on('data', chunk => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\0')) >= 0) {
        const raw = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!raw.trim()) continue;
        try { onMessage(JSON.parse(raw)); } catch (e) { ctx.log(`${id} bad message: ${e.message}`); }
      }
    });
    sock.on('error', e => { lastError = e.message; });
    sock.on('close', () => {
      online = false; buf = '';
      clearInterval(keepalive);
      for (const p of pending.values()) p.reject(new Error('connection closed'));
      pending.clear();
      engine.update(`${id}.connected`, false, { internal: true });
      sock = null;
      if (!stopped) timer = setTimeout(connect, backoff.next());
    });
  }

  return {
    start: connect,
    stop() { stopped = true; clearTimeout(timer); clearInterval(keepalive); sock?.destroy(); },
    onSet(name, value) {
      const i = name.indexOf(':');
      if (i < 0) return true;
      if (!online) return false;
      const meta = engine.getMeta(`${id}.${name}`);
      const v = meta?.type === 'bool' || meta?.type === 'trigger' ? (value ? 1 : 0) : value;
      send('Component.Set', { Name: name.slice(0, i), Controls: [{ Name: name.slice(i + 1), Value: v }] })
        .catch(e => ctx.log(`${id} set ${name} failed: ${e.message}`));
      return true; // optimistic; the change group confirms the real value
    },
    dynamic: true,
    status() {
      return { online, text: online ? `QRC ${config.host} · ${designName || 'design'}` : (lastError || (config.host ? 'Connecting…' : 'No IP set')) };
    },
  };
}
