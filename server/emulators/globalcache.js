// A simulated Global Caché unit (used by the tests and by Emulate mode): answers the Unified TCP API
// like the real hardware for every model the driver knows (relays, sensors, IR, serial on a second port).
import net from 'node:net';
import { MODELS } from '../drivers/globalcache.js';

export function fakeGlobalCache({ model = 'itach-ip2cc' } = {}) {
  const M = MODELS[model] || MODELS['itach-ip2cc'];
  const relays = M.relays || [], sensors = M.sensors || [];
  const st = Object.fromEntries([...relays, ...sensors].map(a => [a, 0]));
  const log = [];            // every command received, in order, with a timestamp
  const clients = new Set();
  const serialRx = [];
  const server = net.createServer(sock => {
    clients.add(sock);
    let buf = '';
    sock.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r')) >= 0) {
        const cmd = buf.slice(0, i); buf = buf.slice(i + 1);
        log.push({ t: Date.now(), cmd });
        const reply = s => sock.write(s + '\r');
        let m;
        if (cmd === 'getversion') reply(model === 'flex-relay' ? '710-3000-21' : '710-1005-05');
        else if (cmd === 'getdevices') { reply('device,0,0 ETHERNET'); if (relays.length) reply(`device,1,${relays.length} RELAY`); if (sensors.length) reply(`device,2,${sensors.length} SENSOR`); if (M.ir) reply(`device,1,${M.ir.length} IR`); reply('endlistdevices'); }
        else if ((m = /^setstate,(\d+:\d+),(\d)$/.exec(cmd))) {
          if (!relays.includes(m[1])) reply(model === 'flex-relay' ? 'ERR RO004' : `ERR_${m[1]},014`);
          else { st[m[1]] = Number(m[2]); reply(`state,${m[1]},${m[2]}`); }
        } else if ((m = /^getstate,(\d+:\d+)$/.exec(cmd))) {
          if (m[1] in st) reply(`state,${m[1]},${st[m[1]]}`); else reply(`ERR_${m[1]},014`);
        } else if ((m = /^sendir,(\d+:\d+),(\d+),/.exec(cmd))) reply(`completeir,${m[1]},${m[2]}`);
        else if (cmd.startsWith('set_SERIAL,')) reply(cmd.slice(4));
        else if (cmd.startsWith('stopir,')) reply(cmd);
        else reply(model === 'flex-relay' ? 'ERR 001' : 'ERR_0:0,001');
      }
    });
    sock.on('close', () => clients.delete(sock));
    sock.on('error', () => {});
  });
  const serial = net.createServer(sock => { sock.on('data', d => { serialRx.push(d.toString('latin1')); sock.write('OK\r'); }); sock.on('error', () => {}); });
  return {
    state: st, log, serialRx,
    async listen() {
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      await new Promise(r => serial.listen(0, '127.0.0.1', r));
      return { port: server.address().port, serialPort: serial.address().port };
    },
    setSensor(addr, v) { st[addr] = v ? 1 : 0; },
    // Simulate a power cycle: relays drop out and every connection is cut.
    reboot() { for (const a of relays) st[a] = 0; for (const c of clients) c.destroy(); },
    close() { for (const c of clients) c.destroy(); server.close(); serial.close(); },
  };
}
