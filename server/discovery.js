// Announces this Core on the local network (Bonjour / mDNS), so the Church Control app on other Macs
// can find it under File → Connect to a Core. Uses the system's own tools, no extra packages:
// dns-sd on macOS, avahi-publish on Linux. Silently does nothing where neither exists.
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';

export const SERVICE_TYPE = '_church-control._tcp';

// The name other computers see, and the host name they connect to (Name.local).
export function localHostName() {
  if (process.platform === 'darwin') {
    const r = spawnSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return `${r.stdout.trim()}.local`;
  }
  const h = os.hostname();
  return h.endsWith('.local') || h.includes('.') ? h : `${h}.local`;
}

export function ipv4Addresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}

export function advertise({ name, port, version, log = () => {} }) {
  const host = localHostName();
  const txt = { host, port: String(port), version: String(version || ''), path: '/designer/' };
  const txtArgs = Object.entries(txt).map(([k, v]) => `${k}=${v}`);
  let cmd = null, args = null;
  if (process.platform === 'darwin') { cmd = '/usr/bin/dns-sd'; args = ['-R', name, SERVICE_TYPE, 'local', String(port), ...txtArgs]; }
  else if (spawnSync('which', ['avahi-publish']).status === 0) { cmd = 'avahi-publish'; args = ['-s', name, SERVICE_TYPE, String(port), ...txtArgs]; }
  if (!cmd) { log('Network discovery: not available on this computer (other Macs can still connect by address)'); return { stop() {}, host }; }
  let child = null, stopped = false, restarts = 0;
  const run = () => {
    try { child = spawn(cmd, args, { stdio: 'ignore' }); } catch (e) { log(`Network discovery: ${e.message}`); return; }
    child.on('error', e => log(`Network discovery: ${e.message}`));
    child.on('exit', () => { child = null; if (!stopped && ++restarts < 20) setTimeout(run, 5000).unref(); });
  };
  run();
  log(`Network discovery: announcing "${name}" as ${host}:${port}`);
  return { host, stop() { stopped = true; try { child?.kill(); } catch {} } };
}
