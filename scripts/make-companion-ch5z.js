// Builds a CH5 project that turns a Crestron TSW panel into a Bitfocus Companion emulator.
//   node scripts/make-companion-ch5z.js <companion-ip> [columns] [rows] [outdir]
//
// Companion 5's own emulator page needs Chrome 111 or newer and shows a blank screen on a TSW-1060
// (Chromium 87 to 95). So this doesn't frame it: the project draws the buttons itself, over Companion's
// Satellite WebSocket API (port 16623, Companion 3.5 and newer). The panel shows up under Surfaces.
// The page is plain ES5. It asks for raw RGB images because every Companion version can send them and
// old WebViews leak decoded <img> bitmaps.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { zip } from '../server/crestron.js';

const SATELLITE_WS_PORT = 16623;

export function companionHtml({ host, columns = 8, rows = 4, port = SATELLITE_WS_PORT, deviceId = 'tsw1060' }) {
  const cfg = JSON.stringify({ host, port, columns, rows, deviceId }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>Companion</title>
<style>
html, body { margin: 0; height: 100%; background: #000; overflow: hidden; color: #f2f4f8; font-family: "Helvetica Neue", Roboto, Arial, sans-serif;
  -webkit-user-select: none; user-select: none; -webkit-tap-highlight-color: transparent; touch-action: none; }
canvas { position: absolute; border-radius: 12px; background: #111; }
canvas.down { opacity: .6; }
#msg { position: absolute; top: 0; right: 0; bottom: 0; left: 0; display: flex; flex-direction: column; justify-content: center; align-items: center;
  text-align: center; padding: 24px; background: #0d0f13; font-size: 30px; font-weight: 600; }
#msg small { display: block; margin-top: 16px; max-width: 760px; font-size: 18px; font-weight: 400; opacity: .7; line-height: 1.4; }
</style></head>
<body><div id="keys"></div><div id="msg"><div id="t">Connecting to Companion…</div><small id="s"></small></div>
<script>
(function () {
  var C = ${cfg}, GAP = 6, total = C.columns * C.rows;
  var box = document.getElementById('keys'), msg = document.getElementById('msg'), t = document.getElementById('t'), s = document.getElementById('s');
  var ws = null, lastHeard = 0, opened = 0, delay = 1000, retry = null, ready = false, everUp = false, buf = '';
  var keys = [], touches = {}, size = 0;

  function show(title, sub) { t.textContent = title; s.textContent = sub || ''; msg.style.display = 'flex'; }
  function build() {
    var cell = Math.floor(Math.min(window.innerWidth / C.columns, window.innerHeight / C.rows));
    var x0 = (window.innerWidth - cell * C.columns) / 2, y0 = (window.innerHeight - cell * C.rows) / 2;
    size = cell - GAP;
    for (var i = 0; i < total; i++) {
      var c = document.createElement('canvas');
      c.width = c.height = size;
      c.style.left = (x0 + (i % C.columns) * cell + GAP / 2) + 'px';
      c.style.top = (y0 + Math.floor(i / C.columns) * cell + GAP / 2) + 'px';
      box.appendChild(c); keys.push(c);
    }
  }
  function clearKeys() { for (var i = 0; i < total; i++) keys[i].getContext('2d').clearRect(0, 0, size, size); }
  function draw(i, b64) {
    var bin = atob(b64), n = Math.round(Math.sqrt(bin.length / 3));
    if (n !== size) return;
    var g = keys[i].getContext('2d'), im = g.createImageData(n, n), d = im.data;
    for (var p = 0, q = 0; q < d.length; p += 3, q += 4) { d[q] = bin.charCodeAt(p); d[q + 1] = bin.charCodeAt(p + 1); d[q + 2] = bin.charCodeAt(p + 2); d[q + 3] = 255; }
    g.putImageData(im, 0, 0);
  }

  function send(line) { if (ws && ws.readyState === 1) ws.send(line + '\\n'); }
  function args(line) { // NAME KEY=value KEY="quoted value"
    var out = {}, re = /([A-Z_a-z-]+)=("(?:[^"\\\\]|\\\\.)*"|\\S*)/g, m;
    while ((m = re.exec(line))) out[m[1]] = m[2].charAt(0) === '"' ? m[2].slice(1, -1).replace(/\\\\(.)/g, '$1') : m[2];
    return out;
  }
  function keyIndex(k) { // "9", or "1/1" (row/column) from newer versions
    var p = String(k).split('/');
    return p.length === 2 ? Number(p[0]) * C.columns + Number(p[1]) : Number(k);
  }
  function onLine(line) {
    var name = line.split(' ')[0], a;
    if (name === 'KEY-STATE') {
      a = args(line); var i = keyIndex(a.KEY);
      if (keys[i] && a.BITMAP) draw(i, a.BITMAP);
    } else if (name === 'KEYS-CLEAR') clearKeys();
    else if (name === 'BEGIN') {
      send('ADD-DEVICE DEVICEID="' + C.deviceId + '" PRODUCT_NAME="Crestron TSW panel" KEYS_TOTAL=' + total + ' KEYS_PER_ROW=' + C.columns + ' BITMAPS=' + size + ' COLORS=0 TEXT=0 BRIGHTNESS=0');
    } else if (name === 'ADD-DEVICE') {
      if (/^ADD-DEVICE OK/.test(line)) { ready = everUp = true; delay = 1000; msg.style.display = 'none'; }
      else if (!ready) { show('Companion refused this panel', (args(line).MESSAGE || line) + '. Trying again…'); drop(); }
      // Refused while we're up: another panel tried to use our id (Companion tells us, not them). Ignore it.
    } else if (name === 'PING') send('PONG' + line.slice(4));
  }
  function drop() {
    var old = ws; ws = null; ready = false; touches = {}; buf = '';
    for (var i = 0; i < total; i++) keys[i].className = '';
    if (old) { old.onopen = old.onmessage = old.onclose = old.onerror = null; try { old.close(); } catch (e) {} }
    clearTimeout(retry); retry = setTimeout(connect, delay); delay = Math.min(5000, delay * 2);
  }
  function lost() {
    show(everUp ? 'Reconnecting to Companion…' : 'Connecting to Companion…', 'Looking for Companion at ' + C.host + ', port ' + C.port + '. This screen will recover on its own.');
    drop();
  }
  function connect() {
    opened = lastHeard = Date.now();
    try { ws = new WebSocket('ws://' + C.host + ':' + C.port); } catch (e) { lost(); return; }
    ws.onmessage = function (e) {
      lastHeard = Date.now();
      buf += e.data;
      var lines = buf.split('\\n'); buf = lines.pop();
      for (var i = 0; i < lines.length && ws; i++) onLine(lines[i].replace(/\\r$/, ''));
    };
    ws.onclose = lost;
  }
  // Companion drops a client it hasn't heard from in 5 s; we drop Companion after 8 s of silence.
  setInterval(function () {
    if (!ws) return;
    send('PING panel');
    // Not accepted after 6 s: right after a reboot our old link still holds the id, and Companion doesn't say so. Try again.
    if (Date.now() - lastHeard > 8000 || (!ready && Date.now() - opened > 6000)) lost();
  }, 2000);

  function press(i, down) { keys[i].className = down ? 'down' : ''; send('KEY-PRESS DEVICEID="' + C.deviceId + '" KEY=' + i + ' PRESSED=' + (down ? 1 : 0)); }
  document.addEventListener('pointerdown', function (e) {
    var i = keys.indexOf(e.target);
    if (!ready || i < 0) return;
    e.preventDefault(); touches[e.pointerId] = i; press(i, true);
  });
  function up(e) { var i = touches[e.pointerId]; if (i === undefined) return; delete touches[e.pointerId]; press(i, false); }
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  build(); connect();
})();
</script>
</body></html>
`;
}

export function buildCompanionCh5z({ when = new Date(), ...opts }) {
  const name = 'Companion-Emulator';
  const inner = zip([
    { name: 'index.html', data: companionHtml(opts) },
    { name: 'appui/', data: Buffer.alloc(0) },
    { name: 'appui/manifest', data: 'apptype:ch5' },
  ], when);
  const manifest = { projectname: `${name}.ch5`, modifiedtime: when.toISOString(), 'sha-256': crypto.createHash('sha256').update(inner).digest('hex') };
  return { file: `${name}.ch5z`, data: zip([{ name: `${name}.ch5`, data: inner }, { name: `${name}_manifest.json`, data: JSON.stringify(manifest) }], when) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [host, columns = '8', rows = '4', outdir = '.'] = process.argv.slice(2);
  if (!host) { console.error('Usage: node scripts/make-companion-ch5z.js <companion-ip> [columns] [rows] [outdir]'); process.exit(1); }
  const pkg = buildCompanionCh5z({ host, columns: Number(columns), rows: Number(rows) });
  fs.writeFileSync(path.join(outdir, pkg.file), pkg.data);
  console.log(`${path.join(outdir, pkg.file)} (${pkg.data.length} bytes): ${columns} x ${rows}, Companion at ${host}`);
}
