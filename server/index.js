// Church Control runtime: serves the designer and the touch panels, runs devices and logic.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Runtime, DRIVERS } from './runtime.js';
import { stringOf, positionOf, valueAt } from './engine.js';
import { startQrcServer } from './qrc-server.js';
import { makeLogger } from './util.js';
import { AudioHost } from './audio-host.js';
import { BlockRegistry } from './blocks/registry.js';
import { validateProfile } from './blocks/profile.js';
import { extractPdfText } from './blocks/pdftext.js';
import { Emulator, DEFAULT_SOURCES, SOURCE_NAMES } from './emulator.js';
import { advertise, localHostName, ipv4Addresses } from './discovery.js';
import { buildCh5z, buildBootstrapCh5z, sendToPanel, newToken } from './crestron.js';
import { buildCompanionCh5z } from './companion-surface.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Emulate mode (npm run emulate): no Mac mini, Dante or devices needed. Uses its own data folder.
const EMULATE = process.argv.includes('--emulate') || process.env.CC_EMULATE === '1';
const DATA = path.resolve(process.env.CC_DATA || path.join(ROOT, EMULATE ? 'data-emulator' : 'data'));
const WEB = path.join(ROOT, 'web');
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const log = makeLogger('server');
fs.mkdirSync(DATA, { recursive: true });

const DEFAULT_CONFIG = {
  control: { bindAddress: '0.0.0.0', httpPort: 8080, httpsPort: 8443, certFile: '', keyFile: '', hostname: '' },
  dante: { interfaceAddress: '' },
  api: { enabled: true, qrcPort: 1710 },
  blocks: { allowCode: false },
  audio: { enabled: true, device: 'Dante Virtual Soundcard', rate: 48000, block: 64, inputs: 64, outputs: 64, backend: 'default', port: 1720 },
};
if (EMULATE) {
  // separate ports, so the emulator can run next to a real install on the same computer
  DEFAULT_CONFIG.control.httpPort = 8088; DEFAULT_CONFIG.api.qrcPort = 1711; DEFAULT_CONFIG.audio.port = 1721;
}
const configFile = path.join(DATA, 'config.json');
function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch {}
  const merged = { control: { ...DEFAULT_CONFIG.control, ...c.control }, dante: { ...DEFAULT_CONFIG.dante, ...c.dante }, api: { ...DEFAULT_CONFIG.api, ...c.api }, audio: { ...DEFAULT_CONFIG.audio, ...c.audio }, blocks: { ...DEFAULT_CONFIG.blocks, ...c.blocks } };
  if (!fs.existsSync(configFile)) fs.writeFileSync(configFile, JSON.stringify(merged, null, 2));
  if (process.env.CC_HTTP_PORT) merged.control.httpPort = Number(process.env.CC_HTTP_PORT);
  if (process.env.CC_QRC_PORT) merged.api.qrcPort = Number(process.env.CC_QRC_PORT);
  if (process.env.CC_AUDIO_PORT) merged.audio.port = Number(process.env.CC_AUDIO_PORT);
  if (process.env.CC_AUDIO_BACKEND) merged.audio.backend = process.env.CC_AUDIO_BACKEND; // "null" = no hardware (testing)
  if (process.env.CC_AUDIO_CHANNELS) merged.audio.inputs = merged.audio.outputs = Number(process.env.CC_AUDIO_CHANNELS);
  return merged;
}
const config = loadConfig();
// Relative paths in settings: "data/..." means the data folder (which the Mac app keeps in Application Support).
const rel = f => (path.isAbsolute(f) ? f : /^data[\\/]/.test(f) ? path.join(DATA, f.slice(5)) : path.join(ROOT, f));
if (EMULATE) {
  config.emulate = true;
  config.audio.emulate = true;
  config.core = { ...(config.core || {}), name: `Emulator on ${os.hostname().replace(/\.local$/, '')}` };
}
const runtime = new Runtime({ dataDir: DATA, config });
const emulator = EMULATE ? new Emulator() : null;
runtime.emulator = emulator;
const engine = runtime.engine;
const audio = new AudioHost({ root: ROOT, config: config.audio });
const blocks = new BlockRegistry({ dir: path.join(DATA, 'blocks'), examplesDir: path.join(ROOT, 'blocks', 'examples'), drivers: DRIVERS, allowCode: () => !!config.blocks.allowCode });
if (EMULATE && !fs.existsSync(path.join(DATA, 'blocks', '.examples-installed'))) {
  // First emulator run: the emulator is a sandbox on your own computer, so install the example blocks
  // (including the PJLink code block) so the demo's WattBox, switcher and projector work straight away.
  config.blocks.allowCode = true;
  fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, 'utf8')), blocks: { allowCode: true } }, null, 2));
  for (const ex of blocks.examples()) { const r = await blocks.importText(ex.file, blocks.exampleText(ex.file)); if (!r.ok) log(`example ${ex.file}: ${r.errors[0]}`); }
  fs.writeFileSync(path.join(DATA, 'blocks', '.examples-installed'), new Date().toISOString());
}
await blocks.loadAll();
runtime.attachAudio(audio);
// Emulate: what each simulated Dante input plays, and the speaker level (saved between runs)
const emuFile = path.join(DATA, 'emulator.json');
const emuState = EMULATE ? (() => { try { return JSON.parse(fs.readFileSync(emuFile, 'utf8')); } catch { return { sources: DEFAULT_SOURCES, monitor: -100 }; } })() : null;
if (EMULATE) { emuState.monitor = -100; audio.setSim(emuState); } // always start with the speakers muted
audio.start();

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.crt': 'application/x-x509-ca-cert' };

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function sendFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 20e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
  });
}
// The caller's IPv4, for labelling an enrolled panel. Strips the IPv6-mapped prefix node uses.
function clientIp(req) { return String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''); }

function interfaces() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address, netmask: a.netmask, mac: a.mac });
  }
  return out;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  try {
    if (p === '/') { res.writeHead(302, { Location: '/designer/' }); return res.end(); }
    if (p.startsWith('/api/')) return await api(req, res, p, url);
    if (/^\/(p|uci)\/[^/]+\/?$/.test(p)) return sendFile(res, path.join(WEB, 'panel', 'index.html'));
    if (p === '/enroll' || p === '/enroll/') return sendFile(res, path.join(WEB, 'panel', 'enroll.html'));
    if (p === '/ca.crt' && config.control.caFile) return sendFile(res, rel(config.control.caFile));
    const safe = path.normalize(p).replace(/^(\.\.[/\\])+/, '');
    let file = path.join(WEB, safe);
    if (!file.startsWith(WEB)) { res.writeHead(403); return res.end(); }
    if (p.endsWith('/')) file = path.join(file, 'index.html');
    return sendFile(res, file);
  } catch (e) {
    log('request error', e.message);
    sendJson(res, 500, { error: e.message });
  }
}

function readText(req) {
  return new Promise((resolve, reject) => { let s = ''; req.setEncoding('utf8'); req.on('data', d => { s += d; if (s.length > 3_000_000) req.destroy(); }); req.on('end', () => resolve(s)); req.on('error', reject); });
}
function readRaw(req, limit = 25_000_000) {
  return new Promise((resolve, reject) => { const chunks = []; let n = 0; req.on('data', d => { n += d.length; if (n > limit) { req.destroy(); reject(new Error('too large')); } else chunks.push(d); }); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); });
}
// After a block is imported: tell designers, and redeploy if the running design uses it.
async function afterImport(r) {
  if (!r.ok) return r;
  broadcastAll({ t: 'drivers' });
  if ((runtime.design.components || []).some(c => c.type === r.type)) {
    const d = await runtime.deploy(runtime.design);
    r.redeployed = d.ok;
    if (d.ok) broadcastAll({ t: 'reload', rev: runtime.rev }); else r.warnings = d.errors;
  }
  return r;
}

async function api(req, res, p, url) {
  const m = req.method;
  if (p === '/api/info') return sendJson(res, 200, {
    emulate: EMULATE, version: APP_VERSION, data: DATA,
    // Which Core this is, and how other computers reach it (for "Connect to a Core" and the designer header)
    name: coreName(), host: localHostName(), port: config.control.httpPort, addresses: ipv4Addresses().map(a => a.address),
    designVersion: runtime.design.version ?? null, designers: designerList(),
  });
  if (p === '/api/emulator' && EMULATE) {
    if (m === 'PUT') {
      const body = await readBody(req);
      if (Array.isArray(body.sources)) for (const src of body.sources) { const i = emuState.sources.findIndex(x => x.ch === src.ch); const v = { ch: Number(src.ch), type: Number(src.type), level: Number(src.level) }; if (i >= 0) emuState.sources[i] = v; else emuState.sources.push(v); }
      if (body.monitor != null) emuState.monitor = Number(body.monitor);
      audio.setSim({ sources: body.sources?.map(x => ({ ch: Number(x.ch), type: Number(x.type), level: Number(x.level) })), monitor: body.monitor });
      fs.writeFileSync(emuFile, JSON.stringify({ sources: emuState.sources }, null, 2));
    }
    const devices = [...runtime.engine.components.values()].filter(c => c.emulated && c.emulated !== 'virtual').map(c => ({ id: c.id, type: c.type, label: c.label, mode: c.emulated, status: c.driver?.status?.() }));
    return sendJson(res, 200, { emulate: true, sources: emuState.sources, names: SOURCE_NAMES, monitor: emuState.monitor, inputs: config.audio.inputs, audio: audio.status(), devices });
  }
  if (p === '/api/docs/blocks') { res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' }); return res.end(fs.readFileSync(path.join(ROOT, 'BLOCKS.md'))); }
  if (p === '/api/design' && m === 'GET') return sendJson(res, 200, runtime.design);
  if (p === '/api/design' && m === 'PUT') {
    // Several computers can edit the same Core. A save says which version it started from (?base=N);
    // if someone else saved since, it's refused with 409 unless the editor chose to replace it (&force=1).
    const base = url.searchParams.get('base'), force = url.searchParams.get('force') === '1';
    const cur = runtime.design.version ?? null;
    if (base != null && base !== '' && !force && cur != null && String(cur) !== base) {
      return sendJson(res, 409, { ok: false, conflict: true, version: cur, deployedAt: runtime.design.deployedAt || null, deployedBy: runtime.design.deployedBy || null,
        errors: [`The Core's design changed since you loaded it: it now runs version ${cur}${runtime.design.deployedBy ? `, saved from ${runtime.design.deployedBy}` : ''}.`] });
    }
    const body = await readBody(req);
    const who = String(req.headers['x-cc-client'] || '').slice(0, 80);
    if (body && typeof body === 'object') { if (who) body.deployedBy = who; else delete body.deployedBy; }
    const r = await runtime.deploy(body);
    if (r.ok) broadcastAll({ t: 'reload', rev: runtime.rev });
    return sendJson(res, r.ok ? 200 : 400, r);
  }
  if (p === '/api/check' && m === 'GET') return sendJson(res, 200, { warnings: runtime.checkDesign() });
  if (p === '/api/drivers') return sendJson(res, 200, Object.values(DRIVERS).map(d => d.info).filter(i => !i.hidden));
  if (p === '/api/live') return sendJson(res, 200, engine.snapshotMeta());
  if (p === '/api/audio') return sendJson(res, 200, { ...audio.status(), config: config.audio, built: fs.existsSync(audio.bin) });
  if (p === '/api/interfaces') return sendJson(res, 200, interfaces());
  if (p === '/api/config' && m === 'GET') return sendJson(res, 200, config);
  if (p === '/api/config' && m === 'PUT') {
    const body = await readBody(req);
    const next = { control: { ...config.control, ...body.control }, dante: { ...config.dante, ...body.dante }, api: { ...config.api, ...body.api }, audio: { ...config.audio, ...body.audio }, blocks: { ...config.blocks, ...body.blocks } };
    fs.writeFileSync(configFile, JSON.stringify(next, null, 2));
    if (body.blocks) { Object.assign(config.blocks, next.blocks); if (config.blocks.allowCode) { await blocks.loadAll(); broadcastAll({ t: 'drivers' }); } }
    return sendJson(res, 200, { ok: true, note: 'Saved. Restart the runtime for network changes to take effect.' });
  }
  // ---- imported blocks ----
  if (p === '/api/blocks' && m === 'GET') return sendJson(res, 200, { ...blocks.list(), allowCode: !!config.blocks.allowCode, examples: blocks.examples() });
  if (p === '/api/blocks/import' && m === 'POST') {
    const text = await readText(req);
    return sendJson(res, 200, await afterImport(await blocks.importText(url.searchParams.get('name') || '', text)));
  }
  // Dry run for the Block Builder: check a profile without installing it.
  if (p === '/api/blocks/validate' && m === 'POST') {
    const text = await readText(req);
    let profile;
    try { profile = JSON.parse(text); } catch (e) { return sendJson(res, 200, { ok: false, errors: [`Not valid JSON: ${e.message}`] }); }
    const errors = validateProfile(profile);
    return sendJson(res, 200, { ok: errors.length === 0, errors });
  }
  // Manual upload for the Block Builder: store the PDF and return best-effort extracted text.
  if (p === '/api/blocks/manual' && m === 'POST') {
    let raw; try { raw = await readRaw(req); } catch { return sendJson(res, 413, { ok: false, errors: ['That file is too big (25 MB max).'] }); }
    if (!raw.length) return sendJson(res, 200, { ok: false, errors: ['The upload was empty.'] });
    const manualsDir = path.join(DATA, 'blocks', 'manuals');
    fs.mkdirSync(manualsDir, { recursive: true });
    const safe = path.basename(String(url.searchParams.get('name') || 'manual.pdf')).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(-80) || 'manual.pdf';
    const stored = `${Date.now().toString(36)}-${safe.replace(/\.pdf$/i, '')}.pdf`;
    fs.writeFileSync(path.join(manualsDir, stored), raw);
    let extracted = { text: '', pages: 0, chars: 0, looksPdf: false };
    try { extracted = extractPdfText(raw); } catch (e) { log('pdf extract failed', e.message); }
    return sendJson(res, 200, { ok: true, file: stored, name: safe, bytes: raw.length, pages: extracted.pages, chars: extracted.chars, looksPdf: extracted.looksPdf, text: extracted.text });
  }
  const manualMatch = /^\/api\/blocks\/manuals\/([A-Za-z0-9._-]+\.pdf)$/.exec(p);
  if (manualMatch && m === 'GET') {
    const f = path.join(DATA, 'blocks', 'manuals', path.basename(manualMatch[1]));
    if (!fs.existsSync(f)) return sendJson(res, 404, { error: 'No such manual' });
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${path.basename(f)}"` });
    return res.end(fs.readFileSync(f));
  }
  let bm;
  if ((bm = /^\/api\/blocks\/examples\/([^/]+)\/install$/.exec(p)) && m === 'POST') {
    const f = decodeURIComponent(bm[1]), text = blocks.exampleText(f);
    if (text == null) return sendJson(res, 404, { ok: false, errors: ['No such example'] });
    return sendJson(res, 200, await afterImport(await blocks.importText(f, text)));
  }
  if ((bm = /^\/api\/blocks\/([a-z0-9-]+)\/export$/.exec(p))) {
    const f = blocks.exportFile(bm[1]);
    if (!f) return sendJson(res, 404, { error: 'No such block' });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${f.filename}"` });
    return res.end(f.text);
  }
  if ((bm = /^\/api\/blocks\/([a-z0-9-]+)$/.exec(p)) && m === 'DELETE') {
    const users = (runtime.design.components || []).filter(c => c.type === `block:${bm[1]}`).map(c => c.id);
    if (users.length) return sendJson(res, 409, { ok: false, errors: [`Still used by ${users.join(', ')}. Delete those from the design and deploy first.`] });
    const ok = blocks.remove(bm[1]);
    broadcastAll({ t: 'drivers' });
    return sendJson(res, ok ? 200 : 404, { ok });
  }
  if (p === '/api/panel') {
    const station = url.searchParams.get('station');
    const panelId = url.searchParams.get('panel');
    const st = station ? (runtime.design.stations || []).find(s => s.id === station) : null;
    const panel = (runtime.design.panels || []).find(x => x.id === (st ? st.panelId : panelId));
    if (!panel) return sendJson(res, 404, { error: station ? `Station "${station}" has no panel` : 'Panel not found' });
    return sendJson(res, 200, { rev: runtime.rev, station: st ? { id: st.id, name: st.name, pin: st.pin ? true : false, idleSeconds: st.idleSeconds || 0, idlePage: st.idlePage || '' } : null, panel });
  }
  // Crestron TSW panels: a CH5 shell project per station (download it, or send it to the panel).
  if (p === '/api/crestron/addresses') return sendJson(res, 200, { addresses: coreAddresses(), suggested: coreAddresses()[0] });
  if (p === '/api/crestron/ch5z' && m === 'GET') {
    const st = (runtime.design.stations || []).find(x => x.id === url.searchParams.get('station'));
    if (!st) return sendJson(res, 404, { error: 'No such station (save to the Core first?)' });
    const core = cleanCoreUrl(url.searchParams.get('core')) || coreAddresses()[0];
    const pkg = buildCh5z({ coreUrl: core, station: st.id, stationName: st.name });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${pkg.file}"`, 'Content-Length': pkg.data.length });
    return res.end(pkg.data);
  }
  if (p === '/api/crestron/send' && m === 'POST') {
    const body = await readBody(req);
    const st = (runtime.design.stations || []).find(x => x.id === body.station);
    if (!st) return sendJson(res, 404, { ok: false, error: 'No such station (save to the Core first?)' });
    const host = String(body.host || '').trim();
    if (!/^[A-Za-z0-9.:-]+$/.test(host)) return sendJson(res, 400, { ok: false, error: 'Type the panel\'s IP address or host name.' });
    const core = cleanCoreUrl(body.core) || coreAddresses()[0];
    const pkg = buildCh5z({ coreUrl: core, station: st.id, stationName: st.name });
    try {
      const r = await sendToPanel({ host, port: Number(body.port) || 22, username: String(body.username || 'admin'), password: String(body.password || ''), file: pkg.file, data: pkg.data });
      log(`Crestron: sent ${pkg.file} to ${host} (station ${st.id}, Core ${core})`);
      return sendJson(res, 200, { ...r, file: pkg.file, core });
    } catch (e) {
      log(`Crestron: sending to ${host} failed: ${e.message}`);
      return sendJson(res, 200, { ok: false, error: e.message });
    }
  }
  // A Crestron panel as a Bitfocus Companion surface: it talks to Companion itself, not to this Core.
  if (p === '/api/crestron/companion' && m === 'GET') {
    const q = url.searchParams;
    const pkg = buildCompanionCh5z({ name: q.get('name'), host: q.get('companion'), cols: q.get('cols'), rows: q.get('rows') });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${pkg.file}"`, 'Content-Length': pkg.data.length });
    return res.end(pkg.data);
  }
  if (p === '/api/crestron/companion' && m === 'POST') {
    const body = await readBody(req);
    const host = String(body.host || '').trim();
    if (!/^[A-Za-z0-9.:-]+$/.test(host)) return sendJson(res, 400, { ok: false, error: 'Type the panel\'s IP address or host name.' });
    const pkg = buildCompanionCh5z({ name: body.name, host: body.companion, cols: body.cols, rows: body.rows });
    if (body.companion && !pkg.options.host) return sendJson(res, 400, { ok: false, error: 'That isn\'t a valid address for Companion. Type an IP address, like 192.168.1.20.' });
    try {
      const r = await sendToPanel({ host, port: Number(body.port) || 22, username: String(body.username || 'admin'), password: String(body.password || ''), file: pkg.file, data: pkg.data });
      log(`Crestron: sent ${pkg.file} to ${host} (Companion surface "${pkg.options.name}", Companion at ${pkg.options.host || 'set on the panel'})`);
      return sendJson(res, 200, { ...r, file: pkg.file });
    } catch (e) {
      log(`Crestron: sending to ${host} failed: ${e.message}`);
      return sendJson(res, 200, { ok: false, error: e.message });
    }
  }
  // Crestron auto-enroll: a panel loads a generic bootstrap project once, then shows up here by itself.
  // The bootstrap frames /enroll, which calls this on a heartbeat to say "I'm alive" and ask what to show.
  if (p === '/api/crestron/enroll' && m === 'GET') {
    const token = String(url.searchParams.get('token') || '');
    const rec = runtime.crestronSeen(token, clientIp(req));
    if (!rec) return sendJson(res, 200, { ok: true, known: false, station: '', coreName: coreName() });
    const station = runtime.crestronStationFor(token);
    const st = station ? (runtime.design.stations || []).find(s => s.id === station) : null;
    return sendJson(res, 200, { ok: true, known: true, label: rec.label, coreName: coreName(), station, stationName: st ? st.name : '' });
  }
  if (p === '/api/crestron/panels' && m === 'GET') return sendJson(res, 200, { panels: runtime.crestronListForUi() });
  if (p === '/api/crestron/bootstrap' && m === 'GET') {
    const token = String(url.searchParams.get('token') || '');
    if (!runtime.crestron[token]) return sendJson(res, 404, { error: 'Unknown panel (add it first).' });
    const core = cleanCoreUrl(url.searchParams.get('core')) || coreAddresses()[0];
    const pkg = buildBootstrapCh5z({ coreUrl: core, token });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${pkg.file}"`, 'Content-Length': pkg.data.length });
    return res.end(pkg.data);
  }
  if (p === '/api/crestron/panels/add' && m === 'POST') {
    const body = await readBody(req);
    const host = String(body.host || '').trim();
    if (host && !/^[A-Za-z0-9.:-]+$/.test(host)) return sendJson(res, 400, { ok: false, error: 'Type the panel\'s IP address or host name.' });
    const token = newToken();
    const core = cleanCoreUrl(body.core) || coreAddresses()[0];
    runtime.crestronAdd(token, { label: String(body.label || '').slice(0, 60) });
    const download = `/api/crestron/bootstrap?token=${token}&core=${encodeURIComponent(core)}`;
    if (!host) return sendJson(res, 200, { ok: true, token, download, core }); // download / Toolbox path
    const pkg = buildBootstrapCh5z({ coreUrl: core, token });
    try {
      const r = await sendToPanel({ host, port: Number(body.port) || 22, username: String(body.username || 'admin'), password: String(body.password || ''), file: pkg.file, data: pkg.data, probe: true });
      if (r.host) { runtime.crestron[token].host = r.host; runtime._crestronSave(); }
      log(`Crestron: enrolled panel ${token} via ${host} (Core ${core})`);
      return sendJson(res, 200, { ok: true, token, download, core, file: pkg.file, log: r.log });
    } catch (e) {
      log(`Crestron: enrolling ${host} failed: ${e.message}`);
      return sendJson(res, 200, { ok: false, token, download, core, error: e.message });
    }
  }
  if (p === '/api/crestron/panels/assign' && m === 'POST') {
    const body = await readBody(req);
    if (body.station && !(runtime.design.stations || []).some(s => s.id === body.station)) return sendJson(res, 400, { ok: false, error: 'No such station.' });
    const ok = runtime.crestronAssign(String(body.token || ''), String(body.station || ''));
    return sendJson(res, ok ? 200 : 404, { ok });
  }
  if (p === '/api/crestron/panels/label' && m === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, { ok: runtime.crestronLabel(String(body.token || ''), body.label) });
  }
  if (p === '/api/crestron/panels/forget' && m === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, { ok: runtime.crestronForget(String(body.token || '')) });
  }
  if (p === '/api/station-pin' && m === 'POST') {
    const body = await readBody(req);
    const st = (runtime.design.stations || []).find(s => s.id === body.station);
    return sendJson(res, 200, { ok: !!st && (!st.pin || String(st.pin) === String(body.pin)) });
  }
  sendJson(res, 404, { error: 'Unknown API' });
}

// How a panel on the control network reaches this Core: the host name from Settings, the control port
// (NIC 1) address, then this Mac's other addresses and its .local name.
function coreAddresses() {
  const port = config.control.httpPort, b = config.control.bindAddress;
  const hosts = [config.control.hostname, b && !['0.0.0.0', '::', '127.0.0.1'].includes(b) ? b : null, ...ipv4Addresses().map(a => a.address).filter(a => !a.startsWith('169.254.')), localHostName()];
  return [...new Set(hosts.filter(Boolean))].map(h => `http://${h}:${port}`);
}
function cleanCoreUrl(u) {
  u = String(u || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  if (!/^https?:\/\//.test(u)) u = `http://${u}`;
  try { const x = new URL(u); if (!x.port && x.protocol === 'http:') x.port = String(config.control.httpPort); return `${x.protocol}//${x.host}`; } catch { return ''; }
}

function coreName() { return config.core?.name || localHostName().replace(/\.local$/, '').replace(/-/g, ' '); }

const bind = config.control.bindAddress || '0.0.0.0';
const servers = [];
const httpServer = http.createServer(handle);
servers.push(httpServer);
httpServer.listen(config.control.httpPort, bind, () => log(`Designer: http://${bind === '0.0.0.0' ? 'localhost' : bind}:${config.control.httpPort}/designer/`));
// Bound to one network port (NIC 1): also answer on this Mac itself, so the app on the Core still opens.
if (!['0.0.0.0', '::', '127.0.0.1', 'localhost'].includes(bind)) {
  const loop = http.createServer(handle);
  loop.on('error', e => log(`localhost listener: ${e.message}`));
  loop.listen(config.control.httpPort, '127.0.0.1');
  servers.push(loop);
}
if (config.control.certFile && config.control.keyFile) {
  try {
    const httpsServer = https.createServer({ cert: fs.readFileSync(rel(config.control.certFile)), key: fs.readFileSync(rel(config.control.keyFile)) }, handle);
    httpsServer.listen(config.control.httpsPort, bind, () => log(`HTTPS on ${bind}:${config.control.httpsPort}`));
    servers.push(httpsServer);
  } catch (e) { log(`HTTPS disabled: ${e.message}`); }
}

// ---------- WebSocket (designer + panels) ----------
const clients = new Set();
const stationClients = new Map(); // stationId -> count
// Designers open on this Core (this Mac or others on the network), so each can see who else is editing.
function designerList() {
  return [...clients].filter(c => c.designer && c.readyState === 1).map(c => ({ id: c.designer.id, name: c.designer.name, ip: c.ip, since: c.designer.since, local: /^(::1|127\.|::ffff:127\.)/.test(c.ip || '') }));
}
function announceDesigners() { broadcastAll({ t: 'designers', list: designerList() }); }

function payload(addr) {
  const meta = engine.getMeta(addr);
  if (!meta) return null;
  return { v: meta.value, s: stringOf(meta), p: positionOf(meta) };
}
function broadcastAll(msg) { const s = JSON.stringify(msg); for (const c of clients) if (c.readyState === 1) c.send(s); }

function setStationCount(id, delta) {
  if (!id || !engine.getMeta(`${id}.clients`)) return;
  const n = Math.max(0, (stationClients.get(id) || 0) + delta);
  stationClients.set(id, n);
  engine.update(`${id}.clients`, n, { internal: true });
  engine.update(`${id}.online`, n > 0, { internal: true });
}

function attachWs(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    runtime.panelClients = clients.size + 1;
    ws.subs = new Set(); ws.all = false; ws.pending = new Map(); ws.station = null;
    ws.ip = req.socket.remoteAddress;
    clients.add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.t === 'hello') {
        if (m.station && ws.station !== m.station) { setStationCount(ws.station, -1); ws.station = m.station; setStationCount(m.station, +1); }
        if (m.role === 'designer') { ws.designer = { id: String(m.id || Math.random().toString(36).slice(2)).slice(0, 40), name: String(m.client || 'A web browser').slice(0, 80), since: Date.now() }; setTimeout(announceDesigners, 0); }
        ws.send(JSON.stringify({ t: 'hello', rev: runtime.rev, design: runtime.design.name }));
      } else if (m.t === 'sub') {
        if (m.all) ws.all = true;
        const vals = {};
        for (const a of m.addrs || []) { ws.subs.add(a); const pl = payload(a); if (pl) vals[a] = pl; }
        if (m.all) for (const a of engine.allAddresses()) vals[a] = payload(a);
        ws.send(JSON.stringify({ t: 'vals', vals }));
      } else if (m.t === 'unsub') {
        for (const a of m.addrs || []) ws.subs.delete(a);
      } else if (m.t === 'set') {
        const r = engine.set(m.addr, m.value, { ramp: Number(m.ramp) || 0, source: 'panel' });
        if (!r.ok) ws.send(JSON.stringify({ t: 'error', addr: m.addr, error: r.error }));
      } else if (m.t === 'setpos') {
        const meta = engine.getMeta(m.addr);
        if (meta && Number.isFinite(meta.min) && Number.isFinite(meta.max)) {
          engine.set(m.addr, valueAt(meta, m.pos), { source: 'panel' });
        }
      } else if (m.t === 'step') {
        const meta = engine.getMeta(m.addr);
        if (meta && (meta.type === 'float' || meta.type === 'int')) engine.set(m.addr, meta.value + Number(m.by || 0), { source: 'panel' });
      } else if (m.t === 'touch' && ws.station) {
        engine.update(`${ws.station}.touch`, !!m.active, { internal: true });
      }
    });
    ws.on('close', () => { clients.delete(ws); runtime.panelClients = clients.size; setStationCount(ws.station, -1); if (ws.designer) announceDesigners(); });
  });
  return wss;
}
for (const s of servers) attachWs(s);

engine.on('change', addr => {
  for (const ws of clients) if (ws.all || ws.subs.has(addr)) ws.pending.set(addr, true);
});
engine.on('structure', () => broadcastAll({ t: 'structure' }));
setInterval(() => {
  for (const ws of clients) {
    if (!ws.pending.size || ws.readyState !== 1) continue;
    const vals = {};
    for (const a of ws.pending.keys()) { const pl = payload(a); if (pl) vals[a] = pl; }
    ws.pending.clear();
    ws.send(JSON.stringify({ t: 'vals', vals }));
  }
}, 30);
setInterval(() => {
  for (const ws of clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 10000);

// ---------- External API ----------
if (config.api.enabled) startQrcServer({ runtime, port: config.api.qrcPort, host: bind });

await runtime.deploy();
log(`Data folder: ${DATA}`);
log(`Network ports seen: ${interfaces().map(i => `${i.name} ${i.address}`).join(', ') || 'none'}`);

// Let the Church Control app on other Macs find this Core (File → Connect to a Core). Not the emulator:
// that's a private test copy on one computer.
const discovery = EMULATE || process.env.CC_NO_DISCOVERY === '1' ? null : advertise({ name: coreName(), port: config.control.httpPort, version: APP_VERSION, log });

const shutdown = () => { log('Shutting down'); discovery?.stop(); emulator?.stopAll(); audio.stop(); runtime.shutdown(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Started by the Mac app: if the app goes away without stopping us (crash, force quit), stop too.
if (process.env.CC_APP === '1') { const parent = process.ppid; setInterval(() => { if (process.ppid !== parent) shutdown(); }, 2000).unref(); }
