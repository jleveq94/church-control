// Code blocks (.ccblock.js): for protocols a profile can't describe (hashing, checksums, binary framing).
// A code block exports `block` (metadata, same fields as a profile minus controls/feedback) and
// `create(api)`, returning { onSet(name, value), stop() }. See BLOCKS.md for the api.
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { unescapeString, escapeForDisplay, Backoff } from '../util.js';
import { FORMAT } from './profile.js';

const ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

export function validateCodeMeta(b, mod) {
  const errs = [];
  if (!b || typeof b !== 'object') return ['A code block must export `block` (its name, id, version…).'];
  if (b.format !== FORMAT) errs.push(`block.format must be "${FORMAT}".`);
  if (b.formatVersion !== 1) errs.push('block.formatVersion must be 1.');
  if (!ID_RE.test(b.id || '')) errs.push('block.id must be lowercase letters, numbers and dashes.');
  if (!b.name) errs.push('block.name is required.');
  if (!/^\d+\.\d+(\.\d+)?$/.test(b.version || '')) errs.push('block.version must look like "1.0.0".');
  if (typeof mod.create !== 'function') errs.push('A code block must export a create(api) function.');
  return errs;
}

export function codeDriver(mod, origin) {
  const b = mod.block;
  return {
    info: {
      type: `block:${b.id}`, label: b.name, group: 'imported', category: b.category || 'Imported', manufacturer: b.manufacturer || '',
      version: b.version, description: b.description || '', notes: b.notes || '', origin, kind: 'code', prefix: b.prefix,
      settings: b.settings || [], connection: { type: b.connection?.type || 'tcp', port: b.connection?.port },
    },
    create(engine, comp, config, ctx) {
      const id = comp.id, timers = [], sockets = new Set();
      let stopped = false, onlineNow = false;
      const settings = { host: config.host || '', port: Number(config.port) || Number(b.connection?.port) || 0 };
      for (const s of b.settings || []) settings[s.key] = config[s.key] ?? s.default ?? '';
      engine.defineControl(id, 'connected', { type: 'bool', mode: 'r', onText: 'Connected', offText: 'Offline' });
      engine.defineControl(id, 'status', { type: 'string', mode: 'r' });
      engine.defineControl(id, 'last_error', { type: 'string', mode: 'r' });
      let statusText = settings.host ? 'Starting…' : 'No IP address set';
      const api = {
        id, settings,
        define(name, spec) { engine.defineControl(id, name, { mode: 'rw', ...spec }); },
        update(name, value) { engine.update(`${id}.${name}`, value, { internal: true }); },
        get(name) { return engine.getMeta(`${id}.${name}`)?.value; },
        log(...a) { ctx.log(`${id}: ${a.join(' ')}`); },
        status(text, online) { statusText = text; if (online !== undefined) { onlineNow = !!online; api.update('connected', onlineNow); } api.update('status', text); },
        error(msg) { api.update('last_error', String(msg)); ctx.log(`${id}: ${msg}`); },
        every(sec, fn) { const t = setInterval(() => { try { fn(); } catch (e) { api.error(e.message); } }, Math.max(100, sec * 1000)); timers.push(t); return t; },
        after(sec, fn) { const t = setTimeout(() => { try { fn(); } catch (e) { api.error(e.message); } }, Math.max(0, sec * 1000)); timers.push(t); return t; },
        md5: s => crypto.createHash('md5').update(String(s)).digest('hex'),
        sha256: s => crypto.createHash('sha256').update(String(s)).digest('hex'),
        unescape: unescapeString,
        // Survives redeploys and restarts (kept in state.json). Call save() after changing it.
        store: ctx.state || {},
        save() { ctx.persist?.(); },
        // A UDP socket. bind: local port to listen on (0 = any); multicast: groups to join; iface: the local
        // address (NIC) to send multicast from and join groups on, e.g. a lighting-VLAN port; onMessage(buf, rinfo).
        udp({ bind = 0, multicast = [], reuse = true, iface, onMessage } = {}) {
          const nic = iface || ctx.localAddress || undefined;
          const s = dgram.createSocket({ type: 'udp4', reuseAddr: reuse });
          let closed = false;
          const conn = {
            send(data, port = settings.port, host = settings.host) { if (closed || !host || !port) return false; s.send(Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'latin1'), port, host); return true; },
            close() { if (closed) return; closed = true; try { s.close(); } catch {} sockets.delete(conn); },
          };
          s.on('error', e => api.update('last_error', `UDP: ${e.message}`));
          if (onMessage) s.on('message', (m, r) => { try { onMessage(m, r); } catch (e) { api.error(e.message); } });
          s.bind({ port: bind, address: bind ? undefined : nic }, () => {
            try { s.setMulticastTTL(8); if (nic) s.setMulticastInterface(nic); } catch (e) { api.log(`multicast interface ${nic}: ${e.message}`); }
            for (const g of multicast) { try { s.addMembership(g, nic); } catch (e) { api.log(`could not join ${g}: ${e.message}`); } }
          });
          sockets.add(conn);
          return conn;
        },
        // A TCP connection. keep: reconnect automatically when it drops (default true).
        tcp({ host = settings.host, port = settings.port, delimiter = '\r', keep = true, onConnect, onLine, onData, onClose } = {}) {
          const backoff = new Backoff(); let sock = null, buf = '', timer = null, closed = false;
          const conn = {
            get connected() { return !!sock && !sock.connecting && !sock.destroyed; },
            send(data) { if (!conn.connected) return false; const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'latin1'); ctx.log(`${id} -> ${escapeForDisplay(bytes.toString('latin1'))}`); sock.write(bytes); return true; },
            close() { closed = true; clearTimeout(timer); sock?.destroy(); sockets.delete(conn); },
          };
          const open = () => {
            if (stopped || closed || !host || !port) return;
            sock = net.createConnection({ host, port, localAddress: ctx.localAddress || undefined });
            sock.setNoDelay(true);
            sock.on('connect', () => { backoff.reset(); try { onConnect?.(conn); } catch (e) { api.error(e.message); } });
            sock.on('data', d => {
              try {
                onData?.(d, conn);
                if (onLine) {
                  buf += d.toString('latin1');
                  let i;
                  while ((i = buf.indexOf(delimiter)) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + delimiter.length); ctx.log(`${id} <- ${escapeForDisplay(line)}`); onLine(line, conn); }
                }
              } catch (e) { api.error(e.message); }
            });
            sock.on('error', e => { api.update('last_error', e.code === 'ECONNREFUSED' ? `Refused by ${host}:${port}` : e.message); });
            sock.on('close', () => { sock = null; buf = ''; try { onClose?.(conn); } catch {} if (keep && !stopped && !closed) timer = setTimeout(open, backoff.next()); else sockets.delete(conn); });
          };
          sockets.add(conn); open();
          return conn;
        },
        // HTTP(S) request → { status, body, json }
        http({ method = 'GET', path = '/', body, headers = {}, secure = false, host = settings.host, port = settings.port, timeout = 5000 } = {}) {
          return new Promise((resolve, reject) => {
            const mod2 = secure ? https : http;
            const data = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body);
            if (data) { headers['Content-Length'] = Buffer.byteLength(data); headers['Content-Type'] ||= 'application/json'; }
            const r = mod2.request({ host, port: port || (secure ? 443 : 80), method, path, headers, timeout, localAddress: ctx.localAddress || undefined, rejectUnauthorized: false }, res => {
              let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; }); res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch {} resolve({ status: res.statusCode, body: s, json }); });
            });
            r.on('timeout', () => r.destroy(new Error('timed out'))); r.on('error', reject);
            if (data) r.write(data); r.end();
          });
        },
      };
      let inst = {};
      try { inst = mod.create(api) || {}; } catch (e) { api.error(`Block failed to start: ${e.message}`); }
      return {
        start() { api.update('status', statusText); try { inst.start?.(); } catch (e) { api.error(e.message); } },
        stop() { try { inst.stop?.(); } catch {} stopped = true; for (const t of timers) { clearInterval(t); clearTimeout(t); } for (const c of [...sockets]) c.close(); },
        onSet(name, value) { try { inst.onSet?.(name, value); } catch (e) { api.error(e.message); } return true; },
        status() { return { online: onlineNow, text: statusText }; },
      };
    },
  };
}
