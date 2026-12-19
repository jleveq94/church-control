// The "Core" status component: the Mac mini itself, shown and controllable like a Q-SYS Core's Status component.
// Always present, code name "Core" (reserved).
import os from 'node:os';

export const CORE_ID = 'Core';

function hasAddress(addr) {
  if (!addr || addr === '0.0.0.0') return false;
  return Object.values(os.networkInterfaces()).flat().some(a => a && a.address === addr);
}
function ifaceName(addr) {
  for (const [name, list] of Object.entries(os.networkInterfaces())) if ((list || []).some(a => a.address === addr)) return name;
  return '';
}
function fmtUptime(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return `${d ? d + 'd ' : ''}${h}h ${m}m`;
}

export function attachCoreStatus(runtime) {
  const { engine, config } = runtime;
  const comp = engine.addComponent({ id: CORE_ID, type: 'core', label: 'This Mac mini (core)', access: config.core?.access || 'external' });
  const def = (n, spec) => engine.defineControl(CORE_ID, n, { mode: 'r', ...spec });
  def('name', { type: 'string', label: 'Core name' });
  def('status', { type: 'string', label: 'Status' });
  def('ok', { type: 'bool', onText: 'OK', offText: 'Fault' });
  def('design', { type: 'string', label: 'Running design' });
  def('version', { type: 'int', min: 0, max: 1e9 });
  def('uptime', { type: 'string' });
  def('cpu', { type: 'float', min: 0, max: 100, units: '%', decimals: 0 });
  def('memory', { type: 'float', min: 0, max: 100, units: '%', decimals: 0 });
  def('panels', { type: 'int', min: 0, max: 999, label: 'Connected panels' });
  def('devices_online', { type: 'int', min: 0, max: 9999 });
  def('devices_offline', { type: 'int', min: 0, max: 9999 });
  def('nic1', { type: 'string', label: 'Control port (NIC 1)' });
  def('nic2', { type: 'string', label: 'Dante port (NIC 2)' });
  def('audio', { type: 'string', label: 'Audio engine' });
  def('audio_ok', { type: 'bool', onText: 'Running', offText: 'Not running' });
  def('dsp_load', { type: 'float', min: 0, max: 100, units: '%', decimals: 0, label: 'DSP load' });
  def('audio_dropouts', { type: 'int', min: 0, max: 1e9, label: 'Audio dropouts' });
  def('reboot_runtime', { type: 'trigger', mode: 'rw', label: 'Restart runtime' });
  // System mute (like Q-SYS's): silences every Dante output at once, in the audio engine. Kept over restarts.
  def('system_mute', { type: 'bool', mode: 'rw', label: 'System mute', onText: 'Muted', offText: 'Live' });

  let lastCpu = os.cpus();
  const set = (n, v) => engine.update(`${CORE_ID}.${n}`, v, { internal: true });
  const tick = () => {
    const now = os.cpus();
    let idle = 0, total = 0;
    now.forEach((c, i) => {
      const p = lastCpu[i]?.times || c.times;
      const t = c.times;
      const tt = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.irq - p.irq) + (t.idle - p.idle);
      total += tt; idle += t.idle - p.idle;
    });
    lastCpu = now;
    if (total > 0) set('cpu', Math.round(100 * (1 - idle / total)));
    set('memory', Math.round(100 * (1 - os.freemem() / os.totalmem())));
    set('uptime', fmtUptime(process.uptime()));
    set('panels', runtime.panelClients || 0);
    let on = 0, off = 0;
    for (const c of engine.components.values()) {
      if (['custom', 'logic', 'snapshot-bank', 'core', 'station'].includes(c.type) || String(c.type).startsWith('dsp-')) continue;
      c.driver?.status?.().online ? on++ : off++;
    }
    set('devices_online', on); set('devices_offline', off);
    const b = config.control?.bindAddress, d = config.dante?.interfaceAddress;
    const nic1 = !b || b === '0.0.0.0' ? 'All ports (testing)' : hasAddress(b) ? `${ifaceName(b)} ${b} · up` : `${b} · NOT FOUND`;
    const nic2 = !d ? 'Not set' : hasAddress(d) ? `${ifaceName(d)} ${d} · up` : `${d} · NOT FOUND`;
    set('nic1', nic1); set('nic2', nic2);
    const a = runtime.audio?.status();
    const audioUsed = (runtime.design.components || []).some(c => String(c.type).startsWith('dsp-'));
    if (a) {
      set('audio', a.text); set('audio_ok', a.state === 'running'); set('dsp_load', Math.round(a.cpu)); set('audio_dropouts', a.xruns);
    }
    const problems = [];
    if (a && audioUsed && a.state !== 'running' && a.state !== 'off') problems.push('audio engine not running');
    if (nic1.includes('NOT FOUND')) problems.push('control port missing');
    if (nic2.includes('NOT FOUND')) problems.push('Dante port missing');
    if (off) problems.push(`${off} device(s) offline`);
    set('ok', problems.length === 0);
    set('status', problems.length ? problems.join(', ') : 'OK');
  };
  set('name', config.core?.name || os.hostname().replace(/\.local$/, ''));
  set('design', runtime.design.name || '');
  set('version', Number(runtime.design.version) || 0);
  comp.driver = {
    onSet(name, value) {
      if (name === 'reboot_runtime') setTimeout(() => process.exit(0), 300); // launchd / KeepAlive restarts it
      if (name === 'system_mute') runtime.audio?.setSystemMute?.(!!value);
      return true;
    },
    start() { runtime.audio?.setSystemMute?.(!!engine.getMeta(`${CORE_ID}.system_mute`)?.value); },
    status: () => ({ online: true, text: engine.getMeta(`${CORE_ID}.status`)?.value || 'OK' }),
    stop() { clearInterval(timer); },
  };
  tick();
  const timer = setInterval(tick, 2000);
  return comp.driver;
}
