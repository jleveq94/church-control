// QRC-compatible external API (JSON-RPC 2.0, null-terminated, TCP) so Companion, Crestron or Extron
// modules written for Q-SYS can drive this system. Only components with access "external" or "all" are visible.
import net from 'node:net';
import { stringOf, positionOf, valueAt } from './engine.js';
import { makeLogger } from './util.js';

const log = makeLogger('qrc');

export function startQrcServer({ runtime, port, host }) {
  const engine = runtime.engine;
  const visible = id => {
    const c = engine.components.get(id);
    return c && (c.access === 'external' || c.access === 'all');
  };
  const ctrlJson = (meta, withMeta = false) => {
    const o = { Name: meta.name, Value: meta.type === 'bool' || meta.type === 'trigger' ? (meta.value ? 1 : 0) : meta.value, String: stringOf(meta), Position: positionOf(meta) };
    if (withMeta) Object.assign(o, {
      Type: { float: 'Float', int: 'Integer', bool: 'Boolean', trigger: 'Trigger', string: 'Text', enum: 'Text' }[meta.type],
      Direction: meta.mode === 'r' ? 'Read Only' : 'Read/Write',
      ValueMin: meta.min ?? 0, ValueMax: meta.max ?? 1,
    });
    return o;
  };

  const server = net.createServer(sock => {
    let buf = '';
    const groups = new Map(); // id -> { addrs:Set, changed:Set, timer }
    const peer = `${sock.remoteAddress}:${sock.remotePort}`;
    log(`client ${peer} connected`);
    const send = obj => sock.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\0');
    const status = () => ({ Platform: 'Church Control Core (Mac mini)', State: 'Active', DesignName: runtime.design.name, DesignCode: String(runtime.design.version), IsRedundant: false, IsEmulator: false, Status: { Code: 0, String: 'OK' } });
    send({ method: 'EngineStatus', params: status() });

    const onChange = addr => { for (const g of groups.values()) if (g.addrs.has(addr)) g.changed.add(addr); };
    engine.on('change', onChange);
    let idle = setTimeout(() => sock.destroy(), 60000);

    const pollGroup = (id) => {
      const g = groups.get(id);
      if (!g) return null;
      const list = g.first ? [...g.addrs] : [...g.changed];
      g.first = false; g.changed.clear();
      return {
        Id: id,
        Changes: list.map(a => {
          const meta = engine.getMeta(a);
          if (!meta) return null;
          const [cid] = [a.slice(0, a.indexOf('.'))];
          return { Component: cid, ...ctrlJson(meta) };
        }).filter(Boolean),
      };
    };

    const handle = (m) => {
      const p = m.params || {};
      const reply = result => m.id != null && send({ id: m.id, result });
      const fail = (code, message) => m.id != null && send({ id: m.id, error: { code, message } });
      const getGroup = id => { if (!groups.has(id)) { if (groups.size >= 4) return null; groups.set(id, { addrs: new Set(), changed: new Set(), first: true }); } return groups.get(id); };
      switch (m.method) {
        case 'Logon': return reply(true);
        case 'NoOp': return reply(true);
        case 'StatusGet': return reply(status());
        case 'Component.GetComponents':
          return reply([...engine.components.values()].filter(c => visible(c.id)).map(c => ({ Name: c.id, Type: c.type, Properties: [] })));
        case 'Component.GetControls': {
          if (!visible(p.Name)) return fail(7, 'Unknown component name');
          return reply({ Name: p.Name, Controls: [...engine.components.get(p.Name).controls.values()].map(c => ctrlJson(c, true)) });
        }
        case 'Component.Get': {
          if (!visible(p.Name)) return fail(7, 'Unknown component name');
          const comp = engine.components.get(p.Name);
          return reply({ Name: p.Name, Controls: (p.Controls || []).map(c => comp.controls.get(c.Name)).filter(Boolean).map(c => ctrlJson(c)) });
        }
        case 'Component.Set': {
          if (!visible(p.Name)) return fail(7, 'Unknown component name');
          for (const c of p.Controls || []) {
            const addr = `${p.Name}.${c.Name}`;
            const meta = engine.getMeta(addr);
            if (!meta) return fail(8, `Unknown control ${c.Name}`);
            let v = c.Value;
            if (v === undefined && c.Position !== undefined && meta.max > meta.min) v = valueAt(meta, c.Position);
            const r = engine.set(addr, v, { ramp: Number(c.Ramp) || 0, source: 'qrc' });
            if (!r.ok) return fail(8, r.error);
          }
          return reply(true);
        }
        case 'Control.Get':
          return reply((Array.isArray(p) ? p : []).map(a => {
            const meta = visible(a.split('.')[0]) && engine.getMeta(a);
            return meta ? { ...ctrlJson(meta), Name: a } : null;
          }).filter(Boolean));
        case 'Control.Set': {
          if (!visible(String(p.Name).split('.')[0])) return fail(8, 'Unknown control');
          const r = engine.set(p.Name, p.Value, { ramp: Number(p.Ramp) || 0, source: 'qrc' });
          return r.ok ? reply(true) : fail(8, r.error);
        }
        case 'ChangeGroup.AddControl': {
          const g = getGroup(p.Id); if (!g) return fail(5, 'No change groups left');
          for (const a of p.Controls || []) if (visible(a.split('.')[0]) && engine.getMeta(a)) g.addrs.add(a);
          return reply(true);
        }
        case 'ChangeGroup.AddComponentControl': {
          const g = getGroup(p.Id); if (!g) return fail(5, 'No change groups left');
          const name = p.Component?.Name;
          if (!visible(name)) return fail(7, 'Unknown component name');
          for (const c of p.Component.Controls || []) if (engine.getMeta(`${name}.${c.Name}`)) g.addrs.add(`${name}.${c.Name}`);
          return reply(true);
        }
        case 'ChangeGroup.Remove': {
          const g = groups.get(p.Id); if (!g) return fail(6, 'Unknown change group');
          for (const a of p.Controls || []) g.addrs.delete(a);
          return reply(true);
        }
        case 'ChangeGroup.Poll': {
          const r = pollGroup(p.Id); return r ? reply(r) : fail(6, 'Unknown change group');
        }
        case 'ChangeGroup.AutoPoll': {
          const g = groups.get(p.Id); if (!g) return fail(6, 'Unknown change group');
          clearInterval(g.timer);
          const ms = Math.max(30, (Number(p.Rate) || 1) * 1000);
          g.timer = setInterval(() => { const r = pollGroup(p.Id); if (r && r.Changes.length) send({ method: 'ChangeGroup.Poll', params: r }); }, ms);
          return reply(true);
        }
        case 'ChangeGroup.Invalidate': { const g = groups.get(p.Id); if (g) g.first = true; return reply(true); }
        case 'ChangeGroup.Clear': { const g = groups.get(p.Id); if (g) { g.addrs.clear(); g.changed.clear(); } return reply(true); }
        case 'ChangeGroup.Destroy': { const g = groups.get(p.Id); if (g) clearInterval(g.timer); groups.delete(p.Id); return reply(true); }
        case 'Snapshot.Load': {
          if (!visible(p.Name)) return fail(7, 'Unknown snapshot bank');
          const r = engine.set(`${p.Name}.load.${p.Bank}`, true, { source: 'qrc' });
          return r.ok ? reply(true) : fail(8, r.error);
        }
        case 'Snapshot.Save': {
          if (!visible(p.Name)) return fail(7, 'Unknown snapshot bank');
          const r = engine.set(`${p.Name}.save.${p.Bank}`, true, { source: 'qrc' });
          return r.ok ? reply(true) : fail(8, r.error);
        }
        default: return fail(-32601, `Method not found: ${m.method}`);
      }
    };

    sock.on('data', chunk => {
      clearTimeout(idle); idle = setTimeout(() => sock.destroy(), 60000);
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\0')) >= 0) {
        const raw = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!raw.trim()) continue;
        let m;
        try { m = JSON.parse(raw); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
        try { handle(m); } catch (e) { send({ id: m.id ?? null, error: { code: -32603, message: e.message } }); }
      }
    });
    const cleanup = () => {
      clearTimeout(idle);
      engine.off('change', onChange);
      for (const g of groups.values()) clearInterval(g.timer);
      groups.clear();
    };
    sock.on('close', () => { cleanup(); log(`client ${peer} closed`); });
    sock.on('error', () => {});
  });
  server.listen(port, host, () => log(`QRC-compatible API listening on ${host}:${port}`));
  server.on('error', e => log(`could not start on ${host}:${port}: ${e.message}`));
  return server;
}
