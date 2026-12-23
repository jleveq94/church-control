// sACN (ANSI E1.31) block: streaming DMX-over-IP into and out of the design.
//
//   Direction "Receive"  - listen to one or more sACN universes on the network and bring each DMX channel
//                          into the design as a live, read-only value, so logic, snapshots, audio or panels
//                          can follow a lighting console. Follows sACN priority (highest wins, HTP merge of
//                          equals), the way a real node does, and drops a source after the 2.5 s data-loss
//                          timeout.
//   Direction "Send"     - stream the channel values in the design out as sACN, so the Core drives sACN
//                          fixtures or a node (an Obsidian NETRON, a Pathway, a dimmer) directly. Wire or
//                          set the channels, add a master and a blackout.
//
// Channels are 0-100 % by default (so they wire straight into gains and faders) or raw DMX 0-255. UDP 5568;
// multicast 239.255.<uni hi>.<uni lo>, or unicast to a node's address.
import dgram from 'node:dgram';
import { SACN_PORT, LOSS_MS, multicastFor, packet, parse, randomCid } from './e131.js';

export const info = {
  type: 'sacn',
  label: 'sACN (E1.31) lighting',
  description: 'Send and receive sACN (streaming DMX over IP). Receive a console into the design, or stream the design out to fixtures and nodes.',
};

const clampInt = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };

export function create(engine, comp, config, ctx) {
  const id = comp.id;
  const send = config.direction === 'send';
  const first = clampInt(config.universe, 1, 63999, 1);
  const nUni = clampInt(config.universes, 1, 8, 1);
  const nCh = clampInt(config.channels, 1, 512, 24);
  const raw = !!config.raw;
  const priority = clampInt(config.priority, 1, 200, 100);
  const fps = clampInt(config.fps, 1, 44, 30);
  const port = clampInt(config.port, 1, 65535, SACN_PORT);
  const unis = Array.from({ length: nUni }, (_, i) => first + i);
  const multi = nUni > 1;
  const log = ctx.log || (() => {});

  // channel control name, universe omitted when there's only one
  const chName = (u, c) => multi ? `ch.${u}.${c}` : `ch.${c}`;
  const chLabel = (u, c) => multi ? `U${u} ch ${c}` : `Channel ${c}`;
  const toCtrl = v => raw ? v : Math.round(v * 100 / 255);        // DMX 0..255 -> control units
  const toDmx = v => raw ? Math.max(0, Math.min(255, Math.round(Number(v) || 0)))
    : Math.max(0, Math.min(255, Math.round((Number(v) || 0) * 255 / 100)));
  const unit = raw ? '' : '%';
  const ctrlMax = raw ? 255 : 100;

  // ---------- persisted state ----------
  const st = ctx.state || {};
  st.cid ||= randomCid();
  const cid = Buffer.from(st.cid, 'hex');

  // live DMX per universe (0..255). For "send", the look we're streaming; for "receive", the winning input.
  const live = {};
  for (const u of unis) {
    live[u] = Buffer.alloc(512);
    if (send && st.levels?.[u]) Buffer.from(st.levels[u], 'base64').copy(live[u]);
  }

  // ---------- controls ----------
  for (const u of unis) for (let c = 1; c <= nCh; c++) {
    engine.defineControl(id, chName(u, c), {
      type: 'float', mode: send ? 'rw' : 'r', min: 0, max: ctrlMax, units: unit, decimals: 0,
      label: chLabel(u, c), value: toCtrl(live[u][c - 1]),
    });
  }
  engine.defineControl(id, 'active', { type: 'bool', mode: 'r', onText: send ? 'Sending' : 'Receiving', offText: send ? 'Stopped' : 'No source' });
  if (send) {
    st.master ??= 100;
    engine.defineControl(id, 'master', { type: 'float', mode: 'rw', min: 0, max: 100, units: '%', decimals: 0, label: 'Master', value: st.master });
    engine.defineControl(id, 'blackout', { type: 'bool', mode: 'rw', onText: 'Blackout', offText: 'Live', value: false });
  } else {
    engine.defineControl(id, 'source', { type: 'string', mode: 'r', label: 'sACN source' });
    engine.defineControl(id, 'priority', { type: 'int', mode: 'r', min: 0, max: 200, label: 'Source priority' });
  }

  const up = (name, value) => engine.update(`${id}.${name}`, value, { internal: true });

  // ---------- shared timing ----------
  let sock = null, stopped = false, timer = null, statusText = send ? 'Starting…' : 'Listening…';
  let onlineFlag = false, wasActive = null;
  const shown = {};   // last control value pushed per universe, to avoid redundant updates
  for (const u of unis) shown[u] = new Int16Array(512).fill(-1);

  function pushChannels(u) {
    for (let c = 1; c <= nCh; c++) {
      const v = toCtrl(live[u][c - 1]);
      if (shown[u][c - 1] === v) continue;
      shown[u][c - 1] = v;
      up(chName(u, c), v);
    }
  }

  // =====================================================================================
  // RECEIVE
  // =====================================================================================
  const sources = new Map();   // `${cid}:${universe}` -> { priority, universe, data, seen, name }
  function winnerFor(u) {
    const now = Date.now();
    const liveSrc = [];
    for (const [k, s] of sources) { if (now - s.seen > LOSS_MS) sources.delete(k); else if (s.universe === u) liveSrc.push(s); }
    if (!liveSrc.length) return null;
    const top = Math.max(...liveSrc.map(s => s.priority));
    const win = liveSrc.filter(s => s.priority === top);
    const d = Buffer.alloc(512);
    for (const s of win) for (let i = 0; i < 512; i++) if (s.data[i] > d[i]) d[i] = s.data[i];   // HTP merge
    return { data: d, priority: top, name: win.map(s => s.name || 'unnamed').join(' + ') };
  }
  function refreshReceive() {
    let any = null;
    for (const u of unis) {
      const w = winnerFor(u);
      if (w) { any = any || w; w.data.copy(live[u]); } else live[u].fill(0);
      pushChannels(u);
    }
    setActive(!!any);
    up('source', any ? any.name : '');
    up('priority', any ? any.priority : 0);
    statusText = any ? `Receiving universe ${unis.join(', ')} from ${any.name} (priority ${any.priority})` : `Listening on universe ${unis.join(', ')} — no source`;
  }

  // Emulate mode: no real network, so synthesise a gentle chase on the first universe.
  let emuPhase = 0;
  function emulateTick() {
    emuPhase += 0.08;
    const u = unis[0];
    for (let c = 1; c <= nCh; c++) live[u][c - 1] = Math.round(127 + 127 * Math.sin(emuPhase + c * 0.5));
    pushChannels(u);
    setActive(true);
    up('source', 'Emulated console');
    up('priority', 100);
    statusText = `Emulated: a test chase on universe ${u}`;
  }

  // =====================================================================================
  // SEND
  // =====================================================================================
  const seq = {}; for (const u of unis) seq[u] = 0;
  const dest = u => config.host ? config.host : multicastFor(u);
  let saveTimer = null;
  function saveLevels() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; st.levels = {}; for (const u of unis) st.levels[u] = live[u].toString('base64'); ctx.persist?.(); }, 400);
  }
  const ctrlVal = name => engine.getMeta(`${id}.${name}`)?.value;
  function frame(u, terminated) {
    const m = ctrlVal('blackout') ? 0 : (Number(ctrlVal('master')) || 0) / 100;
    const data = Buffer.alloc(512);
    if (!terminated) for (let i = 0; i < 512; i++) data[i] = Math.round(live[u][i] * m);
    seq[u] = (seq[u] + 1) & 0xff;
    return packet({ cid, name: config.sourceName || 'Church Control', priority, seq: seq[u], universe: u, data, terminated });
  }
  function sendTick() {
    if (!sock) return;
    for (const u of unis) sock.send(frame(u, false), port, dest(u), e => { if (e) log(`${id} send error: ${e.message}`); });
    setActive(true);
    statusText = `Sending universe ${unis.join(', ')} to ${config.host || 'multicast'}${config.nicAddress ? ` from ${config.nicAddress}` : ''} at priority ${priority}`;
  }
  function terminate() { for (let k = 0; k < 3; k++) for (const u of unis) sock?.send(frame(u, true), port, dest(u), () => {}); }

  function setActive(v) {
    onlineFlag = v;
    if (v !== wasActive) { wasActive = v; up('active', v); }
  }

  return {
    start() {
      if (config.emulateReceive && !send) {            // emulator: fake an incoming console
        up('active', false);
        timer = setInterval(emulateTick, 1000 / Math.min(fps, 20));
        return;
      }
      if (send) {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('error', e => { log(`${id} socket error: ${e.message}`); statusText = e.message; });
        sock.bind({ address: config.nicAddress || undefined, port: 0 }, () => {
          try { if (!config.host) sock.setMulticastInterface(config.nicAddress || '0.0.0.0'); } catch (e) { log(`${id} multicast iface: ${e.message}`); }
          try { sock.setMulticastTTL(16); } catch {}
          sendTick();
          timer = setInterval(sendTick, 1000 / fps);
        });
      } else {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('error', e => { log(`${id} socket error: ${e.message}`); statusText = e.message; });
        sock.on('message', m => {
          const p = parse(m);
          if (!p || p.startCode !== 0 || !unis.includes(p.universe)) return;
          const key = `${p.cid}:${p.universe}`;
          if (p.terminated) sources.delete(key);
          else sources.set(key, { priority: p.priority, universe: p.universe, data: Buffer.from(p.data), seen: Date.now(), name: p.name });
        });
        sock.bind({ address: config.nicAddress || undefined, port, exclusive: false }, () => {
          for (const u of unis) { try { sock.addMembership(multicastFor(u), config.nicAddress || undefined); } catch (e) { log(`${id} join ${multicastFor(u)}: ${e.message}`); } }
          refreshReceive();
        });
        timer = setInterval(refreshReceive, 1000 / Math.min(fps, 20));
      }
    },
    stop() {
      stopped = true;
      clearInterval(timer); timer = null;
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      if (send) { st.levels = {}; for (const u of unis) st.levels[u] = live[u].toString('base64'); ctx.persist?.(); }
      if (send && sock) {
        try { terminate(); } catch {}         // tell receivers the stream ended, then let the packets flush
        const s = sock; sock = null;
        setTimeout(() => { try { s.close(); } catch {} }, 80);
        return;
      }
      try { sock?.close(); } catch {}
      sock = null;
    },
    onSet(name, value) {
      let m;
      if ((m = /^ch\.(?:(\d+)\.)?(\d+)$/.exec(name))) {
        if (!send) return true;                        // receive channels are read-only
        const u = m[1] ? Number(m[1]) : first, c = Number(m[2]);
        if (!live[u] || c < 1 || c > 512) return true;
        live[u][c - 1] = toDmx(value);
        saveLevels();
      } else if (name === 'master') { st.master = Math.max(0, Math.min(100, Number(value) || 0)); ctx.persist?.(); }
      // blackout is a plain rw control; the engine stores it and frame() reads it live.
      return true;
    },
    status() { return { online: onlineFlag, text: statusText }; },
  };
}
