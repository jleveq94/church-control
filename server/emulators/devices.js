// Simulated devices (used by the tests and by Emulate mode): WattBox telnet, Extron SIS, Shelly Gen2 HTTP, PJLink.
// anyLogin / any password: in Emulate mode the simulators accept whatever credentials the block is set up with.
import dgram from 'node:dgram';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';

const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

export async function fakeWattBox({ user = 'wattbox', pass = 'secret', outlets = 4, anyLogin = false } = {}) {
  const st = Array(outlets).fill(0), log = [];
  const srv = net.createServer(s => {
    let stage = 'user', buf = '';
    s.write('Please Login to Continue\nUsername: ');
    let u = '';
    s.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        log.push(line);
        if (stage === 'user') { u = line; stage = 'pass'; s.write('Password: '); continue; }
        if (stage === 'pass') { if (anyLogin || (u === user && line === pass)) { stage = 'in'; s.write('Successfully Logged In!\n'); } else { stage = 'user'; s.write('Invalid Login\nUsername: '); } continue; }
        let m;
        if (line === '?Model') s.write('?Model=WB-800-IPVM-6\n');
        else if (line === '?Firmware') s.write('?Firmware=2.4.0.1\n');
        else if (line === '?OutletStatus') s.write(`?OutletStatus=${st.join(',')}\n`);
        else if (line === '?PowerStatus') s.write('?PowerStatus=2.15,248.00,119.80,1\n');
        else if ((m = /^!OutletSet=(\d+),(ON|OFF|TOGGLE|RESET)(?:,(\d+))?$/.exec(line))) {
          const n = Number(m[1]);
          if (n > outlets) { s.write('#Error\n'); continue; }
          if (m[2] === 'ON') st[n - 1] = 1; else if (m[2] === 'OFF') st[n - 1] = 0; else if (m[2] === 'TOGGLE') st[n - 1] ^= 1;
          s.write('OK\n');
        } else s.write('#Error\n');
      }
    });
    s.on('error', () => {});
  });
  return { port: await listen(srv), state: st, log, close: () => srv.close() };
}

export async function fakeExtron() {
  const ties = {}, log = [];
  const srv = net.createServer(s => {
    s.write('(c) Copyright 2024, Extron Electronics, DXP 84 HD 4K PLUS, V1.05, 60-1494-01\r\n');
    let buf = '';
    s.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.search(/[!$Q]/)) >= 0) {
        const cmd = buf.slice(0, i + 1); buf = buf.slice(i + 1);
        log.push(cmd);
        let m;
        if (cmd === 'Q') s.write('1.05\r\n');
        else if ((m = /^(\d+)\*(\d+)([!$])$/.exec(cmd))) { ties[m[2]] = Number(m[1]); s.write(`Out${m[2]} In${m[1]} ${m[3] === '!' ? 'All' : 'Aud'}\r\n`); }
        else s.write('E10\r\n');
      }
    });
    s.on('error', () => {});
  });
  return { port: await listen(srv), ties, log, close: () => srv.close(), frontPanel(out, inp) { /* not used */ } };
}

export async function fakeShelly({ channels = 2 } = {}) {
  const out = Array(channels).fill(false), log = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); log.push(u.pathname + u.search);
    const id = Number(u.searchParams.get('id'));
    if (!(id >= 0 && id < channels)) { res.writeHead(400); return res.end('{"code":-105,"message":"Argument id invalid"}'); }
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/rpc/Switch.Set') { const was = out[id]; out[id] = u.searchParams.get('on') === 'true'; return res.end(JSON.stringify({ was_on: was })); }
    if (u.pathname === '/rpc/Switch.GetStatus') return res.end(JSON.stringify({ id, source: 'http', output: out[id], apower: out[id] ? 42.5 : 0, voltage: 120.1 }));
    res.writeHead(404); res.end('{}');
  });
  return { port: await listen(srv), out, log, close: () => srv.close() };
}

export async function fakePjlink({ password = 'church', anyPassword = false } = {}) {
  const st = { power: 0, input: '31', mute: '30' }, log = [];
  const srv = net.createServer(s => {
    const rnd = crypto.randomBytes(4).toString('hex');
    s.write(password ? `PJLINK 1 ${rnd}\r` : 'PJLINK 0\r');
    let buf = '';
    s.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r')) >= 0) {
        let line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (password) {
          const want = crypto.createHash('md5').update(rnd + password).digest('hex');
          if (!line.startsWith(want) && !(anyPassword && /^[0-9a-f]{32}%1/.test(line))) { s.write('PJLINK ERRA\r'); s.end(); return; }
          line = line.slice(32);
        }
        log.push(line);
        const m = /^%1(\w{4}) (.*)$/.exec(line);
        if (!m) { s.write('%1ERR1\r'); continue; }
        const [, cmd, arg] = m;
        const reply = v => s.write(`%1${cmd}=${v}\r`);
        if (cmd === 'POWR') arg === '?' ? reply(st.power) : (st.power = Number(arg), reply('OK'));
        else if (cmd === 'INPT') arg === '?' ? reply(st.input) : (/^[1-5][1-9]$/.test(arg) ? (st.input = arg, reply('OK')) : reply('ERR2'));
        else if (cmd === 'AVMT') arg === '?' ? reply(st.mute) : (st.mute = arg, reply('OK'));
        else if (cmd === 'LAMP') reply('1234 1');
        else if (cmd === 'ERST') reply('000000');
        else if (cmd === 'NAME') reply('Sanctuary Projector');
        else reply('ERR1');
      }
    });
    s.on('error', () => {});
  });
  return { port: await listen(srv), state: st, log, close: () => srv.close() };
}

// A simulated sACN node (Obsidian NETRON EN4): receives E1.31 on a local UDP port and keeps the winning
// levels per universe the way a priority-following node does (highest priority wins, then HTP).
export function fakeSacnNode() {
  const sources = new Map(), out = {}, log = [];   // cid -> { priority, universe, data, seen }
  const sock = dgram.createSocket('udp4');
  sock.on('message', m => {
    if (m.length < 126 || m.toString('ascii', 4, 13) !== 'ASC-E1.17') return;
    const cid = m.toString('hex', 22, 38), u = m.readUInt16BE(113), terminated = !!(m[112] & 0x40);
    const key = `${cid}:${u}`;
    if (terminated) sources.delete(key); else sources.set(key, { priority: m[108], universe: u, data: Buffer.from(m.subarray(126, 638)), seen: Date.now(), name: m.toString('utf8', 44, 108).replace(/\0.*$/s, '') });
    log.push({ u, priority: m[108], terminated });
    if (log.length > 500) log.shift();
    const live = [...sources.values()].filter(s => s.universe === u && Date.now() - s.seen < 2500);
    if (!live.length) return;
    const top = Math.max(...live.map(s => s.priority));
    const win = live.filter(s => s.priority === top);
    const d = Buffer.alloc(512);
    for (const s of win) for (let i = 0; i < 512; i++) d[i] = Math.max(d[i], s.data[i] || 0);
    out[u] = d;
  });
  return new Promise(res => sock.bind(0, '127.0.0.1', () => res({ port: sock.address().port, out, log, sources, close: () => { try { sock.close(); } catch {} } })));
}
