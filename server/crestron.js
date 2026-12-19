// Crestron TSW touch panels (TSW-x60, TSW/TS-x70): a small CH5 "shell" project that shows one panel
// station full screen. The Core builds it per station, with its own address inside, as a .ch5z file:
//   <name>.ch5z  = zip of { <name>.ch5, <name>_manifest.json }
//   <name>.ch5   = zip of the project: index.html + appui/manifest ("apptype:ch5")
//   manifest     = { projectname: "<name>.ch5", modifiedtime, "sha-256": sha256 of <name>.ch5 }
// That's the layout Crestron's own ch5-cli makes. Loading it: SFTP to the panel's display/ folder, then
// the panel console command `projectload` (what `ch5-cli deploy -t touchscreen` does), or Crestron
// Toolbox. The shell page is plain ES5 so it runs on old panel firmware; it frames the station page
// and reloads it whenever the Core goes quiet.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

// ---------- zip (deflate, no extra packages) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
/** entries: [{ name, data: Buffer|string }] → zip file as a Buffer */
export function zip(entries, when = new Date()) {
  const { time, date } = dosTime(when);
  const local = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const packed = zlib.deflateRawSync(raw, { level: 9 });
    const stored = packed.length >= raw.length; // tiny files: store as-is
    const body = stored ? raw : packed, method = stored ? 0 : 8, crc = crc32(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(method, 8);
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(body.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(e.name.endsWith('/') ? 0x10 : 0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

// ---------- the shell project ----------
/** A file-name-safe project name for a station: "ChurchControl-Booth" */
export function projectName(stationId) {
  return `ChurchControl-${String(stationId).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'Panel'}`;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** A short random id for a panel's bootstrap project: 16 hex chars. */
export function newToken() {
  return crypto.randomBytes(8).toString('hex');
}

/**
 * The on-panel shell's index.html (plain ES5, for old panel firmware). It frames a page the Core
 * serves (a station, or the enrollment page) and keeps it there: if the page goes quiet — the Core
 * is off, restarting or off-network — it shows why and reloads. `url` is absolute (on coreUrl).
 */
function frameShell({ coreUrl, url, title, subject, connectingMsg }) {
  const core = String(coreUrl).replace(/\/+$/, '');
  const cfg = JSON.stringify({ core, url, subject, connecting: connectingMsg }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>${esc(title)}</title>
<style>
html, body { margin: 0; height: 100%; background: #0d0f13; overflow: hidden; color: #f2f4f8; font-family: "Helvetica Neue", Roboto, Arial, sans-serif; }
#f { position: absolute; top: 0; left: 0; width: 100%; height: 100%; border: 0; background: #0d0f13; }
#msg { position: absolute; top: 0; right: 0; bottom: 0; left: 0; display: -webkit-box; display: -webkit-flex; display: flex;
  -webkit-box-orient: vertical; -webkit-flex-direction: column; flex-direction: column; -webkit-box-pack: center; -webkit-justify-content: center; justify-content: center;
  -webkit-box-align: center; -webkit-align-items: center; align-items: center; text-align: center; padding: 24px; background: #0d0f13; font-size: 30px; font-weight: 600; }
#msg small { display: block; margin-top: 16px; max-width: 760px; font-size: 18px; font-weight: 400; opacity: .7; line-height: 1.4; }
#msg .dot { width: 34px; height: 34px; margin-bottom: 22px; border: 4px solid #2a2f3a; border-top-color: #f5a623; border-radius: 50%; -webkit-animation: r 1s linear infinite; animation: r 1s linear infinite; }
</style></head>
<body>
<iframe id="f" allow="autoplay; fullscreen"></iframe>
<div id="msg"><div class="dot"></div><div id="t">${esc(connectingMsg)}</div><small id="s"></small></div>
<script>
(function () {
  var CFG = ${cfg};
  var f = document.getElementById('f'), msg = document.getElementById('msg'), t = document.getElementById('t'), s = document.getElementById('s');
  var origin = CFG.core.replace(/^(https?:\\/\\/[^\\/]+).*$/, '$1');
  var lastSeen = 0, started = 0, up = false;
  function show(title, sub) { t.textContent = title; s.textContent = sub || ''; msg.style.display = ''; }
  function hide() { msg.style.display = 'none'; }
  // The Core's pages need a browser from about 2017 on (Chrome 61: JavaScript modules).
  if (!('noModule' in document.createElement('script'))) {
    show('This panel\\'s web browser is too old for Church Control', 'Update the panel firmware (Crestron Toolbox or the panel\\'s web page), then reload the project. ' + CFG.subject);
    return;
  }
  function load() { started = Date.now(); lastSeen = 0; f.src = CFG.url + (CFG.url.indexOf('?') < 0 ? '?' : '&') + 't=' + started; }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.cc !== 'panel' || (e.origin && e.origin !== origin)) return;
    lastSeen = Date.now();
    if (d.state === 'alive') { up = true; hide(); }
  });
  // No word from the framed page: the Core is off, restarting or unreachable. Show why, and retry.
  setInterval(function () {
    var now = Date.now();
    var silent = lastSeen ? now - lastSeen > 35000 : now - started > 15000;
    if (!silent) return;
    show(up ? 'Reconnecting to Church Control…' : CFG.connecting,
      'Looking for the Core at ' + CFG.core + '. Check the panel is on the control network and Church Control is running on the Mac mini. ' + CFG.subject);
    up = false;
    load();
  }, 5000);
  load();
})();
</script>
</body></html>
`;
}

/** The shell for a station (the station is baked in): frames coreUrl/p/<station>. */
export function shellHtml({ coreUrl, station, stationName }) {
  return frameShell({
    coreUrl,
    url: `${String(coreUrl).replace(/\/+$/, '')}/p/${encodeURIComponent(station)}?shell=ch5`,
    title: `${stationName || station} · Church Control`,
    subject: `Station: ${stationName || station}.`,
    connectingMsg: 'Connecting to Church Control…',
  });
}

/** The bootstrap shell (no station baked in): frames the Core's enrollment page for this token. */
export function enrollShellHtml({ coreUrl, token }) {
  return frameShell({
    coreUrl,
    url: `${String(coreUrl).replace(/\/+$/, '')}/enroll?token=${encodeURIComponent(token)}`,
    title: 'Church Control panel',
    subject: 'Set this panel up in Church Control → Stations.',
    connectingMsg: 'Connecting to Church Control…',
  });
}

/** Builds the .ch5z for a station. Returns { name, file: "<name>.ch5z", data: Buffer }. */
export function buildCh5z({ coreUrl, station, stationName, when = new Date() }) {
  const name = projectName(station);
  const inner = zip([
    { name: 'index.html', data: shellHtml({ coreUrl, station, stationName }) },
    { name: 'appui/', data: Buffer.alloc(0) },
    { name: 'appui/manifest', data: 'apptype:ch5' },
  ], when);
  const manifest = { projectname: `${name}.ch5`, modifiedtime: when.toISOString(), 'sha-256': crypto.createHash('sha256').update(inner).digest('hex') };
  const outer = zip([
    { name: `${name}.ch5`, data: inner },
    { name: `${name}_manifest.json`, data: JSON.stringify(manifest) },
  ], when);
  return { name, file: `${name}.ch5z`, data: outer };
}

/**
 * Builds the bootstrap .ch5z for a panel: no station baked in. The panel frames the Core's /enroll
 * page for this token, so the Core can see the panel the moment it powers on and you assign it to a
 * station from Church Control — no re-push to change what it shows. Returns { name, file, data }.
 */
export function buildBootstrapCh5z({ coreUrl, token, when = new Date() }) {
  const name = `ChurchControl-Panel-${String(token).replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 16) || 'x'}`;
  const inner = zip([
    { name: 'index.html', data: enrollShellHtml({ coreUrl, token }) },
    { name: 'appui/', data: Buffer.alloc(0) },
    { name: 'appui/manifest', data: 'apptype:ch5' },
  ], when);
  const manifest = { projectname: `${name}.ch5`, modifiedtime: when.toISOString(), 'sha-256': crypto.createHash('sha256').update(inner).digest('hex') };
  const outer = zip([
    { name: `${name}.ch5`, data: inner },
    { name: `${name}_manifest.json`, data: JSON.stringify(manifest) },
  ], when);
  return { name, file: `${name}.ch5z`, data: outer };
}

// ---------- loading it onto a panel ----------
/**
 * Upload the project to a TSW over SFTP (into display/) and tell it to load it (`projectload`), as
 * Crestron's ch5-cli does. The panel needs SSH on and an admin user (set up on the panel's first boot).
 * Resolves with a log of what happened; rejects with a readable error.
 */
export async function sendToPanel({ host, port = 22, username, password, file, data, timeoutMs = 20000, probe = false }) {
  const { Client } = await import('ssh2');
  const log = [];
  const conn = new Client();
  const connect = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`No answer from ${host}:${port} (is it a TSW on this network, with SSH on?)`)); try { conn.end(); } catch {} }, timeoutMs);
    conn.once('ready', () => { clearTimeout(timer); resolve(); });
    conn.once('error', e => {
      clearTimeout(timer);
      const m = /authentication/i.test(e.message) ? `The panel refused user "${username}" and that password` : e.code === 'ECONNREFUSED' ? `${host} refused the connection on port ${port}: turn SSH on in the panel's settings` : e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN' ? `Can't find ${host} on the network` : e.message;
      reject(new Error(m));
    });
    // Crestron panels may ask for the password as "keyboard-interactive"
    conn.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => password)));
    conn.connect({ host, port, username, password, tryKeyboard: true, readyTimeout: timeoutMs });
  });
  const sftp = () => new Promise((resolve, reject) => conn.sftp((e, s) => (e ? reject(e) : resolve(s))));
  const exec = cmd => new Promise((resolve, reject) => {
    conn.exec(cmd, (e, stream) => {
      if (e) return reject(e);
      let out = '';
      stream.on('data', d => { out += d; }).stderr.on('data', d => { out += d; });
      stream.on('close', () => resolve(out.trim()));
    });
  });
  try {
    await connect();
    log.push(`Connected to ${host} as ${username}.`);
    const s = await sftp();
    await new Promise(resolve => s.mkdir('display', () => resolve())); // fine if it's already there
    await new Promise((resolve, reject) => s.writeFile(`display/${file}`, data, e => (e ? reject(new Error(`Couldn't upload to the panel: ${e.message}`)) : resolve())));
    log.push(`Uploaded display/${file} (${data.length} bytes).`);
    s.end?.();
    const out = await exec('projectload');
    log.push(`projectload${out ? `: ${out}` : ''}`);
    log.push('The panel is loading the project; it shows the station in a few seconds.');
    // Best-effort: note the panel's own host name so Church Control can label it. Not all firmware
    // answers `hostname`, so never let this fail the send.
    const host2 = probe ? await exec('hostname').then(h => h.split(/\s+/).pop()).catch(() => '') : '';
    return { ok: true, log, host: host2 };
  } finally {
    try { conn.end(); } catch {}
  }
}
