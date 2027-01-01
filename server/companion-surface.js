// Turns a Crestron TSW touch panel into a Bitfocus Companion surface, like a Stream Deck on the wall.
// The project runs on the panel itself and talks straight to Companion (its Satellite protocol, over
// WebSocket, port 16623: Companion 3.5 and later), so Church Control doesn't need to be running.
// Companion lists the panel under Surfaces as soon as it connects.
import crypto from 'node:crypto';
import { packCh5z, escHtml } from './crestron.js';

export const COMPANION_WS_PORT = 16623;

const clampInt = (v, d, lo, hi) => { const n = Math.round(Number(v)); return v !== '' && v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/** What a build needs, cleaned up. The id comes from the name: same name = same surface in Companion. */
export function companionOptions({ name, host, cols, rows } = {}) {
  const label = String(name || '').replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Crestron panel';
  const h = String(host || '').trim();
  return {
    name: label,
    host: /^[A-Za-z0-9.-]{1,253}$/.test(h) ? h : '',
    cols: clampInt(cols, 8, 1, 12),
    rows: clampInt(rows, 4, 1, 8),
    id: `crestron-${crypto.createHash('sha256').update(label.toLowerCase()).digest('hex').slice(0, 10)}`,
  };
}

/** The page on the panel. Plain ES5 and old-browser CSS, because panel firmware can be years old. */
export function companionHtml(options) {
  const o = companionOptions(options);
  const cfg = JSON.stringify({ ...o, port: COMPANION_WS_PORT }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>${escHtml(o.name)} - Companion</title>
<style>${CSS}</style></head>
<body>
<div id="deck"></div>
<div id="bar"><span id="dot"></span><span id="status"></span><button id="gear">Hold for setup</button></div>
<div id="dim"></div>
<div id="lock" class="full"><div class="box"><div class="h">Locked</div><div id="stars"></div><div id="pins" class="keys"></div></div></div>
<div id="wait" class="full"><div class="spin"></div><div class="h" id="wt"></div><div class="p" id="ws"></div><button id="wsetup" class="btn">Setup</button></div>
<div id="setup" class="full"><div class="cols">
  <div class="left"><div class="h">Companion's address</div><div id="addr"></div><div id="pad" class="keys"></div></div>
  <div class="right"><div class="p">Type the IP address of the computer that runs Companion, or type the first three numbers (like 192.168.1) and search.</div>
    <button id="go" class="btn main">Connect</button><button id="find" class="btn">Search the network</button><button id="cancel" class="btn">Cancel</button>
    <div id="found"></div></div>
</div></div>
<script>
var CFG = ${cfg};
(${clientMain.toString()})(CFG);
</script>
</body></html>
`;
}

export function buildCompanionCh5z(options, when = new Date()) {
  const o = companionOptions(options);
  const name = `Companion-${o.name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'Panel'}`;
  return { ...packCh5z(name, companionHtml(o), when), options: o };
}

const CSS = `
html, body { margin: 0; height: 100%; background: #000; overflow: hidden; color: #f2f4f8; font-family: "Helvetica Neue", Roboto, Arial, sans-serif;
  -webkit-user-select: none; user-select: none; -webkit-tap-highlight-color: transparent; -ms-touch-action: none; touch-action: none; }
#deck { position: absolute; top: 0; left: 0; }
.key { position: absolute; background: #000; border-radius: 10px; overflow: hidden; }
.key:after { content: ''; position: absolute; top: 0; left: 0; right: 0; bottom: 0; border: 1px solid #262a31; border-radius: 10px; }
.key canvas { display: block; width: 100%; height: 100%; }
.key.down { -webkit-transform: scale(.95); transform: scale(.95); }
#bar { position: absolute; left: 0; right: 0; bottom: 0; height: 30px; line-height: 30px; padding: 0 12px; font-size: 13px; color: #6e7681; }
#dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #d64545; margin-right: 8px; }
#dot.on { background: #3fb950; }
#gear { position: absolute; right: 6px; top: 0; height: 30px; padding: 0 14px; border: 0; background: none; color: #6e7681; font-size: 13px; }
#dim { position: absolute; top: 0; left: 0; right: 0; bottom: 0; background: #000; opacity: 0; pointer-events: none; }
.full { position: absolute; top: 0; left: 0; right: 0; bottom: 0; background: #0d0f13; display: none; text-align: center; }
.h { font-size: 28px; font-weight: 600; } .p { font-size: 17px; line-height: 1.45; color: #aab2bd; margin: 12px auto 20px; max-width: 760px; }
#wait { padding-top: 24%; padding-top: 24vh; }
.spin { width: 34px; height: 34px; margin: 0 auto 22px; border: 4px solid #2a2f3a; border-top-color: #f5a623; border-radius: 50%; -webkit-animation: r 1s linear infinite; animation: r 1s linear infinite; }
@-webkit-keyframes r { to { -webkit-transform: rotate(360deg); } } @keyframes r { to { transform: rotate(360deg); } }
.btn { display: inline-block; min-width: 220px; height: 58px; margin: 6px; padding: 0 22px; border: 1px solid #3a414c; border-radius: 10px; background: #23272f; color: #f2f4f8; font-size: 19px; }
.btn.main { background: #1f6feb; border-color: #1f6feb; }
.cols { max-width: 1000px; margin: 0 auto; padding-top: 50px; } .left, .right { float: left; width: 50%; -webkit-box-sizing: border-box; box-sizing: border-box; padding: 0 20px; }
.right .btn { width: 100%; margin: 6px 0; } .right .p { text-align: left; margin-top: 0; }
#addr { height: 58px; line-height: 58px; margin: 16px 0; border: 2px solid #3a414c; border-radius: 10px; font-size: 30px; background: #000; }
.keys button { width: 31%; height: 74px; margin: 1%; border: 1px solid #3a414c; border-radius: 10px; background: #23272f; color: #f2f4f8; font-size: 26px; }
#lock .box { width: 380px; margin: 0 auto; padding-top: 90px; } #stars { height: 44px; line-height: 50px; font-size: 34px; letter-spacing: 8px; }
#found { font-size: 17px; color: #aab2bd; padding-top: 10px; }
`;

// Runs on the panel. Its source is copied into the page, so it can't use anything from this file.
/* eslint-disable no-var */
function clientMain(CFG) {
  'use strict';
  function $(id) { return document.getElementById(id); }
  // An address typed on the panel lasts until a project with a different built-in address is sent.
  var KEY = 'cc-companion-host:' + CFG.host, saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) { /* storage off: the built-in address still works */ }
  var host = saved || CFG.host || '';
  var total = CFG.cols * CFG.rows, keys = [], touches = {}, size = 72;
  var ws = null, added = false, everUp = false, last = 0, buf = '', caps = {}, addTimer = 0, retryTimer = 0, run = 0, locked = false, apiError = '', stuck = {};

  // ---------- layout: square keys, as big as fit ----------
  function build() {
    var W = window.innerWidth, H = window.innerHeight - 30, gap = Math.max(4, Math.round(W / 130));
    var k = Math.floor(Math.min((W - gap * (CFG.cols + 1)) / CFG.cols, (H - gap * (CFG.rows + 1)) / CFG.rows));
    var x0 = Math.floor((W - k * CFG.cols - gap * (CFG.cols - 1)) / 2), y0 = Math.floor((H - k * CFG.rows - gap * (CFG.rows - 1)) / 2);
    var px = Math.max(48, Math.min(240, Math.round(k * (window.devicePixelRatio || 1))));
    var deck = $('deck'), changed = px !== size || !keys.length;
    size = px; deck.innerHTML = ''; var old = keys; keys = [];
    for (var i = 0; i < total; i++) {
      var d = document.createElement('div'), c = old[i] && !changed ? old[i].c : document.createElement('canvas');
      if (changed) { c.width = c.height = px; }
      d.className = 'key'; d.setAttribute('data-k', i);
      d.style.width = d.style.height = k + 'px';
      d.style.left = x0 + (i % CFG.cols) * (k + gap) + 'px'; d.style.top = y0 + Math.floor(i / CFG.cols) * (k + gap) + 'px';
      d.appendChild(c); deck.appendChild(d);
      keys.push({ el: d, c: c, seq: 0, down: 0 });
    }
    return changed;
  }
  function blank(i) { var k = keys[i], g = k.c.getContext('2d'); k.seq++; g.fillStyle = '#000'; g.fillRect(0, 0, k.c.width, k.c.height); }
  function blankAll() { for (var i = 0; i < keys.length; i++) blank(i); }
  function paint(i, data) {
    var k = keys[i], seq = ++k.seq, g = k.c.getContext('2d');
    if (data.indexOf('data:') === 0) {
      var img = new Image();
      // Images decode at their own pace: only ever draw the newest one.
      img.onload = function () { if (k.seq !== seq) return; g.clearRect(0, 0, k.c.width, k.c.height); g.drawImage(img, 0, 0, k.c.width, k.c.height); };
      img.src = data; return;
    }
    var raw = atob(data), n = Math.round(Math.sqrt(raw.length / 3)); // plain RGB, from older Companions
    if (!n) return;
    var t = document.createElement('canvas'); t.width = t.height = n;
    var tg = t.getContext('2d'), im = tg.createImageData(n, n);
    for (var p = 0, q = 0; p + 2 < raw.length; p += 3, q += 4) { im.data[q] = raw.charCodeAt(p); im.data[q + 1] = raw.charCodeAt(p + 1); im.data[q + 2] = raw.charCodeAt(p + 2); im.data[q + 3] = 255; }
    tg.putImageData(im, 0, 0); g.drawImage(t, 0, 0, k.c.width, k.c.height);
  }

  // ---------- what's on screen ----------
  function show(id, on) { $(id).style.display = on ? 'block' : 'none'; }
  function setup() { return $('setup').style.display === 'block'; }
  function status() {
    $('dot').className = added ? 'on' : '';
    $('status').textContent = CFG.name + (added ? ' \u00b7 connected to Companion at ' + host : ' \u00b7 not connected');
    show('wait', !added); show('lock', added && locked);
    if (added) return;
    $('wt').textContent = !host ? 'Companion\u2019s address isn\u2019t set' : apiError ? 'Companion refused this panel' : everUp ? 'Reconnecting to Companion\u2026' : 'Connecting to Companion\u2026';
    $('ws').textContent = !host ? 'Tap Setup and type the address of the computer that runs Companion.'
      : apiError || 'Looking for Companion at ' + host + ', port ' + CFG.port + '. Check that it is running, and that this panel is on the same network.';
  }

  // ---------- Companion ----------
  function send(s) { if (ws && ws.readyState === 1) ws.send(s + '\n'); }
  function parse(line) {
    var sp = line.indexOf(' '), m = { cmd: sp < 0 ? line : line.slice(0, sp), ok: false, error: false, p: {} };
    var re = /([A-Za-z_]+)(?:=(?:"([^"]*)"|(\S*)))?/g, r, body = sp < 0 ? '' : line.slice(sp + 1);
    while ((r = re.exec(body))) {
      if (r[2] === undefined && r[3] === undefined) { if (r[1] === 'OK') m.ok = true; else if (r[1] === 'ERROR') m.error = true; }
      m.p[r[1]] = r[2] !== undefined ? r[2] : r[3] !== undefined ? r[3] : true;
    }
    return m;
  }
  function yes(v) { return v === true || v === '1' || v === 'true'; }
  function addDevice() {
    clearTimeout(addTimer);
    send('ADD-DEVICE DEVICEID="' + CFG.id + '" PRODUCT_NAME="Crestron ' + CFG.cols + 'x' + CFG.rows + ': ' + CFG.name + '" KEYS_TOTAL=' + total + ' KEYS_PER_ROW=' + CFG.cols +
      ' BITMAPS=' + size + ' BRIGHTNESS=1 PINCODE_LOCK=FULL' + (/(^|,)png(,|$)/.test(caps.BITMAP_FORMATS || '') ? ' BITMAP_FORMAT=png' : ''));
    // After a dropped connection Companion can hold on to the old one for a few seconds, and then it
    // doesn't answer the new one. Ask again until it does.
    addTimer = setTimeout(function () { if (!added) addDevice(); }, 3000);
  }
  function onLine(line) {
    var m = parse(line), i;
    if (m.cmd === 'CAPS') { caps = m.p; return; }
    if (m.cmd === 'BEGIN') { setTimeout(function () { if (!added) addDevice(); }, 50); return; } // CAPS follows at once
    if (m.cmd === 'ADD-DEVICE') {
      if (m.ok) {
        clearTimeout(addTimer); added = everUp = true; apiError = ''; status();
        // A key held when the connection broke is still held as far as Companion knows. Let go of it now.
        for (i in stuck) if (stuck.hasOwnProperty(i)) send('KEY-PRESS DEVICEID="' + CFG.id + '" KEY=' + i + ' PRESSED=0');
        stuck = {};
      }
      else if (m.error && !added) { apiError = String(m.p.MESSAGE || 'Unknown reason'); status(); }
      return;
    }
    if (m.p.DEVICEID && m.p.DEVICEID !== CFG.id) return;
    if (m.cmd === 'KEY-STATE') {
      i = String(m.p.KEY).indexOf('/') > 0 ? Number(m.p.KEY.split('/')[0]) * CFG.cols + Number(m.p.KEY.split('/')[1]) : Number(m.p.KEY);
      if (keys[i] && typeof m.p.BITMAP === 'string') paint(i, m.p.BITMAP);
    } else if (m.cmd === 'KEYS-CLEAR') blankAll();
    else if (m.cmd === 'BRIGHTNESS') { $('dim').style.opacity = String(Math.max(0, Math.min(1, 1 - Number(m.p.VALUE) / 100))); }
    else if (m.cmd === 'LOCKED-STATE') {
      locked = yes(m.p.LOCKED); if (locked) releaseAll();
      $('stars').textContent = new Array((Number(m.p.CHARACTER_COUNT) || 0) + 1).join('\u2022'); status();
    }
  }
  function drop() {
    run++; clearTimeout(addTimer); clearTimeout(retryTimer);
    if (ws) { try { ws.close(); } catch (e) { /* already closed */ } }
    ws = null; added = false; locked = false; buf = ''; caps = {}; touches = {};
    for (var i = 0; i < keys.length; i++) { if (keys[i].down) stuck[i] = 1; keys[i].down = 0; keys[i].el.className = 'key'; }
  }
  function connect() {
    drop(); status();
    if (!host) return;
    var me = run, s;
    function again() { if (me !== run) return; drop(); status(); retryTimer = setTimeout(connect, 2000); }
    try { s = new WebSocket('ws://' + host + ':' + CFG.port); } catch (e) {
      apiError = 'This panel\u2019s browser blocked the connection (' + e.message + ').'; again(); return;
    }
    ws = s; last = Date.now();
    s.onmessage = function (e) {
      if (me !== run) return;
      last = Date.now(); buf += e.data;
      var n; while ((n = buf.indexOf('\n')) >= 0) { var l = buf.slice(0, n).replace(/\s+$/, ''); buf = buf.slice(n + 1); if (l) onLine(l); }
    };
    s.onclose = again; s.onerror = function () { /* onclose follows */ };
  }
  // Companion drops a surface it hasn't heard from in 5 seconds; we do the same the other way round.
  setInterval(function () {
    if (!ws) return;
    send('PING cc');
    if (Date.now() - last > 9000) connect();
  }, 2000);

  // ---------- pressing keys ----------
  function keyAt(el) { while (el && el !== document) { if (el.getAttribute && el.getAttribute('data-k') !== null) return Number(el.getAttribute('data-k')); el = el.parentNode; } return -1; }
  function press(id, el) {
    var i = keyAt(el); if (i < 0 || !added || locked || touches[id] !== undefined) return;
    touches[id] = i;
    if (keys[i].down++ === 0) { keys[i].el.className = 'key down'; send('KEY-PRESS DEVICEID="' + CFG.id + '" KEY=' + i + ' PRESSED=1'); }
  }
  function release(id) {
    var i = touches[id]; if (i === undefined) return;
    delete touches[id];
    if (keys[i] && keys[i].down > 0 && --keys[i].down === 0) { keys[i].el.className = 'key'; send('KEY-PRESS DEVICEID="' + CFG.id + '" KEY=' + i + ' PRESSED=0'); }
  }
  function releaseAll() { for (var id in touches) if (touches.hasOwnProperty(id)) release(id); }
  var deck = $('deck'), lastTouch = 0;
  deck.addEventListener('touchstart', function (e) { e.preventDefault(); lastTouch = Date.now(); for (var i = 0; i < e.changedTouches.length; i++) press('t' + e.changedTouches[i].identifier, e.changedTouches[i].target); }, { passive: false });
  function touchUp(e) { lastTouch = Date.now(); for (var i = 0; i < e.changedTouches.length; i++) release('t' + e.changedTouches[i].identifier); }
  deck.addEventListener('touchend', touchUp); deck.addEventListener('touchcancel', touchUp);
  deck.addEventListener('mousedown', function (e) { if (Date.now() - lastTouch > 800) press('mouse', e.target); });
  window.addEventListener('mouseup', function () { release('mouse'); });
  // Never leave a key held: the page going away or to sleep counts as letting go.
  window.addEventListener('blur', releaseAll); window.addEventListener('pagehide', releaseAll);
  document.addEventListener('visibilitychange', function () { if (document.hidden) releaseAll(); });
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // ---------- pin pad and setup ----------
  function pad(box, labels, fn) { labels.forEach(function (t) { var b = document.createElement('button'); b.textContent = t || '\u00a0'; if (!t) b.style.visibility = 'hidden'; b.addEventListener('click', function () { fn(t); }); box.appendChild(b); }); }
  pad($('pins'), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', ''], function (t) { send('PINCODE-KEY DEVICEID="' + CFG.id + '" KEY=' + t); });
  var typed = '', search = 0;
  function draw() { $('addr').textContent = typed || '\u00a0'; }
  pad($('pad'), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '\u232b'], function (t) { typed = t === '\u232b' ? typed.slice(0, -1) : (typed + t).slice(0, 15); draw(); });
  function openSetup() { releaseAll(); typed = host; draw(); $('found').textContent = ''; show('setup', true); show('cancel', true); }
  function closeSetup() { search++; show('setup', false); }
  function use(h) { host = h; apiError = ''; try { localStorage.setItem(KEY, h); } catch (e) { /* lasts until the panel restarts */ } closeSetup(); connect(); }
  function valid(h) { var p = h.split('.'); return p.length === 4 && p.every(function (x) { return /^\d{1,3}$/.test(x) && Number(x) < 256; }); }
  $('go').addEventListener('click', function () { if (valid(typed) || (typed && typed === host)) use(typed); else $('found').textContent = 'That isn\u2019t a complete address. It needs four numbers, like 192.168.1.20.'; });
  $('cancel').addEventListener('click', closeSetup);
  $('wsetup').addEventListener('click', openSetup);
  var hold = 0;
  function holdStart() { clearTimeout(hold); hold = setTimeout(openSetup, 1500); } function holdEnd() { clearTimeout(hold); }
  ['touchstart', 'mousedown'].forEach(function (t) { $('gear').addEventListener(t, holdStart); });
  ['touchend', 'touchcancel', 'mouseup', 'mouseleave'].forEach(function (t) { $('gear').addEventListener(t, holdEnd); });
  // Try every address on the network the panel is on, a few at a time. Companion introduces itself.
  $('find').addEventListener('click', function () {
    var p = typed.split('.').slice(0, 3), box = $('found'), me = ++search, next = 1, live = 0, hits = 0;
    if (p.length < 3 || !p.every(function (x) { return /^\d{1,3}$/.test(x) && Number(x) < 256; })) { box.textContent = 'Type the first three numbers of your network first, like 192.168.1'; return; }
    var base = p.join('.') + '.', note = document.createElement('div'); box.innerHTML = ''; box.appendChild(note);
    function found(addr, version) {
      hits++; var b = document.createElement('button'); b.className = 'btn'; b.textContent = addr + (version ? ' \u00b7 Companion ' + version : '');
      b.addEventListener('click', function () { use(addr); }); box.appendChild(b);
    }
    function probe(addr) {
      live++; var s, over = false, timer;
      function end() { if (over) return; over = true; clearTimeout(timer); live--; try { s.close(); } catch (e) { /* never opened */ } pump(); }
      timer = setTimeout(end, 1500);
      try { s = new WebSocket('ws://' + addr + ':' + CFG.port); } catch (e) { end(); return; }
      s.onmessage = function (e) { var m = parse(String(e.data).split('\n')[0]); if (!over && me === search && m.cmd === 'BEGIN') found(addr, String(m.p.CompanionVersion || '').split(/[+-]/)[0]); end(); };
      s.onerror = s.onclose = end;
    }
    function pump() {
      if (me !== search) return;
      while (live < 24 && next < 255) probe(base + next++);
      note.textContent = next < 255 || live ? 'Searching ' + base + '1 to 254\u2026' : hits ? 'Tap the one to use:' : 'No Companion found on ' + base + 'x. Check that it is running.';
    }
    pump();
  });

  var resizeTimer = 0;
  window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(function () { releaseAll(); if (build()) { blankAll(); if (ws) connect(); } }, 300); });
  build(); blankAll(); connect();
  if (!host) openSetup();
}
