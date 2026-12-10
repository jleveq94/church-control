// Obsidian Control Systems NETRON EN4: a 4-port Ethernet-to-DMX node. It has no control API of its own:
// you light the rig by streaming sACN (ANSI E1.31) to it, one universe per DMX port.
// This block is a small lighting playback: channel levels, recorded scenes with fade times, a master and a
// blackout, streamed to the EN4 at a low sACN priority.
//
// Sharing the rig with a lighting console (e.g. Lightkey on Sundays):
//   - Set the console's sACN priority higher than this block's (Lightkey/most consoles default to 100; this
//     block defaults to 50). A node that follows sACN priority takes the console while it is sending and
//     comes back to this block about 2.5 s after the console stops (the E1.31 data-loss timeout).
//   - "Hand over" stops this block sending (it tells the node the stream has ended), for nodes or
//     firmware that merge HTP instead of following priority.
//   - "Auto hand over" does that by itself whenever another sACN source is seen on the same universes,
//     and starts again once it has gone. That needs the console to send multicast (the sACN default);
//     a console sending unicast straight to the EN4 can't be seen here.
//
// E1.31 data packet: root layer (ACN id, CID), framing layer (source name, priority, sequence, options,
// universe), DMP layer (start code + up to 512 slots). UDP port 5568; multicast 239.255.<uni hi>.<uni lo>.

export const block = {
  format: 'church-control-block',
  formatVersion: 1,
  id: 'obsidian-netron-en4',
  name: 'Obsidian NETRON EN4 (sACN lighting)',
  manufacturer: 'Obsidian Control Systems',
  category: 'Lighting',
  version: '1.1.0',
  prefix: 'Lights',
  description: 'Lighting levels and scenes sent over sACN to an Obsidian NETRON EN4 (or any sACN node). Low priority, so Lightkey or a console takes over when it runs.',
  notes: 'In the EN4 web page (or NETRON Manager), set each DMX port to sACN and to the universe numbers below, and set merge to sACN priority. Set "Lighting NIC address" to this Mac\'s address on the lighting VLAN. Leave the IP address blank to send multicast (best when Lightkey also sends multicast), or enter the EN4 address to send to it directly. Set Lightkey\'s sACN output priority above this block\'s priority (Lightkey uses 100). Channels are 0–100 %.',
  settings: [
    { key: 'nicAddress', label: 'Lighting NIC address (this Mac)', type: 'string', default: '', hint: 'The Mac mini\'s own address on the lighting VLAN, e.g. 10.20.20.31. sACN is sent and listened for on that port. Blank = the control port.' },
    { key: 'firstUniverse', label: 'First universe', type: 'int', default: 1, min: 1, max: 63999 },
    { key: 'universes', label: 'Universes (EN4 ports used)', type: 'int', default: 1, min: 1, max: 4 },
    { key: 'channels', label: 'Channels per universe on panels', type: 'int', default: 48, min: 1, max: 512, hint: 'How many channel faders to make. Scenes still store all 512.' },
    { key: 'scenes', label: 'Scenes', type: 'int', default: 12, min: 1, max: 64 },
    { key: 'priority', label: 'sACN priority', type: 'int', default: 50, min: 1, max: 200, hint: 'Keep it below Lightkey\'s (100) so Lightkey wins while it runs.' },
    { key: 'fps', label: 'Frames per second', type: 'int', default: 30, min: 1, max: 44 },
    { key: 'sourceName', label: 'sACN source name', type: 'string', default: 'Church Control' },
  ],
  connection: { type: 'udp', port: 5568 },
};

const SACN_PORT = 5568;
const LOSS_MS = 2500;   // E1.31 network data loss timeout

export function packet({ cid, name, priority, seq, universe, data, terminated = false }) {
  const b = Buffer.alloc(638);
  b.writeUInt16BE(0x0010, 0); b.writeUInt16BE(0, 2);
  b.write('ASC-E1.17', 4, 'ascii');                  // 12 bytes, null padded
  b.writeUInt16BE(0x7000 | (638 - 16), 16);
  b.writeUInt32BE(0x00000004, 18);
  cid.copy(b, 22);
  b.writeUInt16BE(0x7000 | (638 - 38), 38);
  b.writeUInt32BE(0x00000002, 40);
  b.write(String(name).slice(0, 63), 44, 'utf8');
  b[108] = priority;
  b.writeUInt16BE(0, 109);
  b[111] = seq & 0xff;
  b[112] = terminated ? 0x40 : 0;
  b.writeUInt16BE(universe, 113);
  b.writeUInt16BE(0x7000 | (638 - 115), 115);
  b[117] = 0x02; b[118] = 0xa1;
  b.writeUInt16BE(0, 119); b.writeUInt16BE(1, 121); b.writeUInt16BE(513, 123);
  b[125] = 0;
  data.copy(b, 126, 0, 512);
  return b;
}

export function parse(m) {
  if (m.length < 126 || m.toString('ascii', 4, 13) !== 'ASC-E1.17' || m.readUInt32BE(18) !== 4 || m.readUInt32BE(40) !== 2) return null;
  return {
    cid: m.toString('hex', 22, 38),
    name: m.toString('utf8', 44, 108).replace(/\0.*$/s, ''),
    priority: m[108],
    terminated: !!(m[112] & 0x40),
    universe: m.readUInt16BE(113),
    data: m.subarray(126, 126 + Math.max(0, m.readUInt16BE(123) - 1)),
  };
}
export const multicastFor = u => `239.255.${(u >> 8) & 0xff}.${u & 0xff}`;

export function create(api) {
  const s = api.settings;
  const first = Math.max(1, Number(s.firstUniverse) || 1);
  const nUni = Math.max(1, Math.min(4, Number(s.universes) || 1));
  const nCh = Math.max(1, Math.min(512, Number(s.channels) || 48));
  const nScenes = Math.max(1, Math.min(64, Number(s.scenes) || 12));
  const priority = Math.max(1, Math.min(200, Number(s.priority) || 50));
  const fps = Math.max(1, Math.min(44, Number(s.fps) || 30));
  const unis = Array.from({ length: nUni }, (_, i) => first + i);
  const port = Number(s.port) || SACN_PORT;

  // ---------- saved state (survives restarts) ----------
  const st = api.store;
  st.cid ||= Buffer.from(Array.from({ length: 16 }, () => Math.floor(Math.random() * 256))).toString('hex');
  st.levels ||= {};          // universe -> 512 levels 0..255 (the live look)
  st.scenes ||= {};          // n -> { name, fade, data: { universe: base64 } }
  st.fade ??= 3;
  st.master ??= 100;
  st.autoYield ??= true;
  const cid = Buffer.from(st.cid, 'hex');
  const live = {}, target = {};
  for (const u of unis) { live[u] = Buffer.alloc(512); if (st.levels[u]) Buffer.from(st.levels[u], 'base64').copy(live[u]); target[u] = null; }
  const saveLevels = () => { for (const u of unis) st.levels[u] = live[u].toString('base64'); api.save(); };

  // ---------- controls ----------
  const pct = v => Math.round(v * 100 / 255);
  for (const u of unis) for (let c = 1; c <= nCh; c++) {
    api.define(nUni > 1 ? `ch.${u}.${c}` : `ch.${c}`, { type: 'float', min: 0, max: 100, units: '%', decimals: 0, label: nUni > 1 ? `U${u} ch ${c}` : `Channel ${c}`, value: pct(live[u][c - 1]) });
  }
  api.define('master', { type: 'float', min: 0, max: 100, units: '%', decimals: 0, label: 'Master', value: st.master });
  api.define('blackout', { type: 'bool', label: 'Blackout', onText: 'Blackout', offText: 'Live', value: false });
  api.define('fade', { type: 'float', min: 0, max: 60, units: 's', decimals: 1, label: 'Fade time for new scenes', value: st.fade });
  api.define('all_off', { type: 'trigger', label: 'All channels off (fade)' });
  for (let n = 1; n <= nScenes; n++) {
    const sc = st.scenes[n];
    api.define(`scene.${n}.go`, { type: 'trigger', label: `Go: ${sc?.name || `Scene ${n}`}` });
    api.define(`scene.${n}.record`, { type: 'trigger', label: `Record scene ${n}` });
    api.define(`scene.${n}.name`, { type: 'string', label: `Scene ${n} name`, value: sc?.name || `Scene ${n}` });
    api.define(`scene.${n}.fade`, { type: 'float', min: 0, max: 60, units: 's', decimals: 1, label: `Scene ${n} fade`, value: sc?.fade ?? st.fade });
    api.define(`scene.${n}.recorded`, { type: 'bool', mode: 'r', onText: 'Recorded', offText: 'Empty', value: !!sc?.data });
    api.define(`scene.${n}.active`, { type: 'bool', mode: 'r', onText: 'Active', offText: '', value: st.current === n });
  }
  api.define('current_scene', { type: 'string', mode: 'r', label: 'Current scene', value: st.current ? (st.scenes[st.current]?.name || `Scene ${st.current}`) : '' });
  api.define('fading', { type: 'bool', mode: 'r', onText: 'Fading', offText: '' });
  api.define('hand_over', { type: 'bool', label: 'Hand over to console (stop sending)', onText: 'Console has it', offText: 'App has it', value: !!st.handOver });
  api.define('auto_hand_over', { type: 'bool', label: 'Hand over automatically when a console is seen', value: st.autoYield });
  api.define('console_active', { type: 'bool', mode: 'r', onText: 'Console sending', offText: 'No console' });
  api.define('console_name', { type: 'string', mode: 'r', label: 'Other sACN source' });
  api.define('sending', { type: 'bool', mode: 'r', onText: 'Sending', offText: 'Stopped' });

  const chName = (u, c) => nUni > 1 ? `ch.${u}.${c}` : `ch.${c}`;

  // ---------- fades ----------
  let fade = null;   // { from, to, start, ms }
  function startFade(to, sec) {
    const from = {}; for (const u of unis) from[u] = Buffer.from(live[u]);
    fade = { from, to, start: Date.now(), ms: Math.max(0, sec * 1000) };
    api.update('fading', fade.ms > 0);
    if (!fade.ms) stepFade();
  }
  function stepFade() {
    if (!fade) return;
    const t = fade.ms ? Math.min(1, (Date.now() - fade.start) / fade.ms) : 1;
    for (const u of unis) {
      const a = fade.from[u], b = fade.to[u]; if (!b) continue;
      for (let i = 0; i < 512; i++) live[u][i] = Math.round(a[i] + (b[i] - a[i]) * t);
      for (let c = 1; c <= nCh; c++) api.update(chName(u, c), pct(live[u][c - 1]));
    }
    if (t >= 1) { fade = null; api.update('fading', false); saveLevels(); }
  }

  // ---------- other sACN sources (Lightkey etc.) ----------
  const others = new Map();   // cid -> { name, priority, seen, universe }
  function othersActive() {
    const now = Date.now();
    for (const [k, o] of others) if (now - o.seen > LOSS_MS) others.delete(k);
    return [...others.values()];
  }
  function refreshConsole() {
    const list = othersActive();
    api.update('console_active', list.length > 0);
    api.update('console_name', list.map(o => `${o.name || 'unnamed'} (priority ${o.priority})`).join(', '));
    return list.length > 0;
  }

  // ---------- output ----------
  const dest = u => (s.host ? s.host : multicastFor(u));
  let sock = null, seq = {}, wasSending = false;
  for (const u of unis) seq[u] = 0;
  const shouldSend = () => !api.get('hand_over') && !(api.get('auto_hand_over') && refreshConsole());
  function frame(u, terminated) {
    const m = api.get('blackout') ? 0 : (api.get('master') ?? 100) / 100;
    const data = Buffer.alloc(512);
    for (let i = 0; i < 512; i++) data[i] = Math.round(live[u][i] * m);
    seq[u] = (seq[u] + 1) & 0xff;
    return packet({ cid, name: s.sourceName || 'Church Control', priority, seq: seq[u], universe: u, data, terminated });
  }
  function terminate() { for (let k = 0; k < 3; k++) for (const u of unis) sock?.send(frame(u, true), port, dest(u)); }
  function tick() {
    stepFade();
    refreshConsole();
    const go = shouldSend();
    if (go) for (const u of unis) sock?.send(frame(u, false), port, dest(u));
    else if (wasSending) terminate();
    if (go !== wasSending) {
      wasSending = go;
      api.update('sending', go);
      api.status(go ? `Sending universe ${unis.join(', ')} to ${s.host || 'multicast'}${s.nicAddress ? ` from ${s.nicAddress}` : ''} at priority ${priority}` : (api.get('hand_over') ? 'Handed over: not sending' : 'Console is sending: handed over'), true);
    }
  }

  function record(n) {
    const data = {}; for (const u of unis) data[u] = live[u].toString('base64');
    st.scenes[n] = { name: api.get(`scene.${n}.name`) || `Scene ${n}`, fade: api.get(`scene.${n}.fade`) ?? st.fade, data };
    api.save();
    api.update(`scene.${n}.recorded`, true);
    api.log(`recorded scene ${n} "${st.scenes[n].name}"`);
  }
  function recall(n) {
    const sc = st.scenes[n];
    if (!sc?.data) return api.error(`Scene ${n} is empty. Set the levels, then record it.`);
    const to = {}; for (const u of unis) { to[u] = Buffer.alloc(512); if (sc.data[u]) Buffer.from(sc.data[u], 'base64').copy(to[u]); }
    startFade(to, api.get(`scene.${n}.fade`) ?? sc.fade ?? st.fade);
    st.current = n; api.save();
    for (let k = 1; k <= nScenes; k++) api.update(`scene.${k}.active`, k === n);
    api.update('current_scene', sc.name || `Scene ${n}`);
  }
  function clearCurrent() {
    if (!st.current) return;
    st.current = 0; api.save();
    for (let k = 1; k <= nScenes; k++) api.update(`scene.${k}.active`, false);
    api.update('current_scene', '');
  }

  return {
    start() {
      sock = api.udp({
        bind: SACN_PORT, multicast: unis.map(multicastFor), iface: s.nicAddress || undefined,
        onMessage(m) {
          const p = parse(m);
          if (!p || p.cid === st.cid || !unis.includes(p.universe)) return;
          if (p.terminated) others.delete(p.cid); else others.set(p.cid, { name: p.name, priority: p.priority, seen: Date.now(), universe: p.universe });
        },
      });
      api.status(`Starting: universe ${unis.join(', ')}`, true);
      tick();
      api.every(1 / fps, tick);
    },
    stop() { if (wasSending) terminate(); },
    onSet(name, value) {
      let m;
      if ((m = /^ch\.(?:(\d+)\.)?(\d+)$/.exec(name))) {
        const u = m[1] ? Number(m[1]) : first, c = Number(m[2]);
        if (!live[u] || c < 1 || c > 512) return;
        fade = null; api.update('fading', false);
        live[u][c - 1] = Math.round(Math.max(0, Math.min(100, Number(value))) * 255 / 100);
        clearCurrent(); saveLevels();
      } else if ((m = /^scene\.(\d+)\.(go|record|name|fade)$/.exec(name))) {
        const n = Number(m[1]);
        if (m[2] === 'go') recall(n);
        else if (m[2] === 'record') record(n);
        else if (m[2] === 'name') { if (st.scenes[n]) { st.scenes[n].name = value; api.save(); } if (st.current === n) api.update('current_scene', value); }
        else if (m[2] === 'fade') { if (st.scenes[n]) { st.scenes[n].fade = Number(value); api.save(); } }
      } else if (name === 'all_off') {
        const to = {}; for (const u of unis) to[u] = Buffer.alloc(512);
        startFade(to, api.get('fade') ?? st.fade); clearCurrent();
      } else if (name === 'fade') { st.fade = Number(value); api.save(); }
      else if (name === 'master') { st.master = Number(value); api.save(); }
      else if (name === 'hand_over') { st.handOver = !!value; api.save(); }
      else if (name === 'auto_hand_over') { st.autoYield = !!value; api.save(); }
    },
  };
}
