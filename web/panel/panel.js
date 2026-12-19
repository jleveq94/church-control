// Touch panel: /p/<station> (a Panel Station) or /uci/<panelId> (open a panel directly).
import { renderElement, addressesFor } from '/shared/render.js';
import { Live } from '/shared/live.js';

const [, kind, key] = location.pathname.split('/');
const stationId = kind === 'p' ? decodeURIComponent(key) : null;
const panelKey = kind === 'uci' ? decodeURIComponent(key) : null;
const stage = document.getElementById('stage');
const overlay = document.getElementById('overlay');
const ovtext = document.getElementById('ovtext');
const ovsub = document.getElementById('ovsub');

let panel = null, station = null, rev = null, pageName = null, unlocked = false;
const values = {};          // addr -> payload
let nodes = [];             // rendered element nodes on the current page
let idleTimer = null, touchTimer = null;

// Inside the Crestron CH5 shell (an iframe on a TSW panel): tell the shell this page is up and still
// connected, so it can show "Connecting…" or reload us if the Core went away while we weren't looking.
let connected = false;
function tellShell(state) { if (window.parent !== window) { try { window.parent.postMessage({ cc: 'panel', state, station: stationId }, '*'); } catch (e) {} } }
setInterval(() => tellShell(connected ? 'alive' : 'offline'), 10000);

function showOverlay(text, sub = '') { ovtext.textContent = text; ovsub.textContent = sub; overlay.style.display = 'flex'; }
function hideOverlay() { overlay.style.display = 'none'; }

const live = new Live({
  hello: { station: stationId },
  onStatus: ok => { connected = ok; tellShell(ok ? 'alive' : 'offline'); if (ok) { if (panel) hideOverlay(); } else showOverlay('Reconnecting…', 'Lost connection to the control system. This screen will recover on its own.'); },
  onVals: vals => {
    for (const [a, pl] of Object.entries(vals)) {
      values[a] = pl;
      if (stationId && a === `${stationId}.page` && pl.v && pl.v !== pageName && panel && panel.pages.some(p => p.name === pl.v)) showPage(pl.v, false);
    }
    for (const n of nodes) for (const a of n.cc_addrs) if (a in vals) n.cc_update(a, vals[a]);
  },
  onMessage: m => {
    if (m.t === 'hello' && rev !== null && m.rev !== rev) load();
    if (m.t === 'reload') load();
  },
});

async function load() {
  const q = stationId ? `station=${encodeURIComponent(stationId)}` : `panel=${encodeURIComponent(panelKey)}`;
  let data;
  try {
    const r = await fetch(`/api/panel?${q}`, { cache: 'no-store' });
    data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Panel not found');
  } catch (e) {
    showOverlay('No panel here yet', `${e.message}. Assign a panel to this station in the designer, then deploy.`);
    setTimeout(load, 5000);
    return;
  }
  panel = data.panel; station = data.station; rev = data.rev;
  document.title = (station && station.name) || panel.name;
  document.body.style.background = panel.background || '#0d0f13';
  stage.style.width = `${panel.width}px`;
  stage.style.height = `${panel.height}px`;
  stage.style.background = panel.background || '#0d0f13';
  fit();
  if (station && station.pin && !unlocked) return askPin();
  const start = panel.pages.find(p => p.name === pageName) ? pageName : (values[`${stationId}.page`] && values[`${stationId}.page`].v && panel.pages.some(p => p.name === values[`${stationId}.page`].v) ? values[`${stationId}.page`].v : (panel.pages[0] && panel.pages[0].name));
  showPage(start, true);
  hideOverlay();
}

function fit() {
  if (!panel) return;
  const s = Math.min(innerWidth / panel.width, innerHeight / panel.height);
  stage.style.transform = `scale(${s})`;
  stage.style.left = `${(innerWidth - panel.width * s) / 2}px`;
  stage.style.top = `${(innerHeight - panel.height * s) / 2}px`;
}
addEventListener('resize', fit);

function showPage(name, report) {
  const page = panel.pages.find(p => p.name === name) || panel.pages[0];
  if (!page) { showOverlay('This panel has no pages'); return; }
  pageName = page.name;
  stage.innerHTML = '';
  const pg = document.createElement('div');
  pg.className = 'cc-page';
  if (page.background) pg.style.background = page.background;
  stage.append(pg);
  const ctx = {
    interactive: true,
    send: msg => live.send(msg),
    navigate: n => showPage(n, true),
    currentPage: () => pageName,
  };
  nodes = [];
  const addrs = new Set();
  for (const el of page.elements || []) {
    const n = renderElement(el, ctx);
    n.cc_addrs = addressesFor(el);
    n.cc_addrs.forEach(a => addrs.add(a));
    for (const a of n.cc_addrs) if (values[a]) n.cc_update(a, values[a]);
    pg.append(n);
    nodes.push(n);
  }
  if (stationId) addrs.add(`${stationId}.page`);
  live.resetSubs([...addrs]);
  if (report && stationId) live.send({ t: 'set', addr: `${stationId}.page`, value: pageName });
}

// Touch activity + idle return-to-page.
function touched() {
  live.send({ t: 'touch', active: true });
  clearTimeout(touchTimer);
  touchTimer = setTimeout(() => live.send({ t: 'touch', active: false }), 2000);
  clearTimeout(idleTimer);
  if (station && station.idleSeconds > 0 && station.idlePage) {
    idleTimer = setTimeout(() => { if (pageName !== station.idlePage) showPage(station.idlePage, true); }, station.idleSeconds * 1000);
  }
}
addEventListener('pointerdown', touched, { capture: true });
addEventListener('contextmenu', e => e.preventDefault());
addEventListener('gesturestart', e => e.preventDefault());
document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

// Station PIN pad.
function askPin() {
  const pin = document.getElementById('pin');
  const box = pin.querySelector('.pinbox');
  const disp = document.getElementById('pindisp');
  box.querySelectorAll('button').forEach(b => b.remove());
  let entry = '';
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Enter'];
  for (const k of keys) {
    const b = document.createElement('button');
    b.textContent = k;
    b.onclick = async () => {
      if (k === 'Clear') entry = '';
      else if (k === 'Enter') {
        const r = await fetch('/api/station-pin', { method: 'POST', body: JSON.stringify({ station: stationId, pin: entry }) }).then(r => r.json());
        if (r.ok) { unlocked = true; pin.style.display = 'none'; load(); return; }
        entry = ''; disp.textContent = 'Wrong PIN'; setTimeout(() => { disp.textContent = ''; }, 1200); return;
      } else if (entry.length < 8) entry += k;
      disp.textContent = '•'.repeat(entry.length);
    };
    box.append(b);
  }
  pin.style.display = 'flex';
  hideOverlay();
}

showOverlay('Connecting…');
load();

// Emulate mode: a small tag so nobody mistakes a test panel for the live system.
fetch('/api/info').then(r => r.json()).then(i => {
  if (!i.emulate) return;
  const t = document.createElement('div');
  t.textContent = 'EMULATOR';
  t.title = 'This panel is connected to the emulator, not the live system.';
  Object.assign(t.style, { position: 'fixed', left: '8px', bottom: '8px', zIndex: 50, background: '#f5a623', color: '#1b1f27', font: '800 11px system-ui, sans-serif', letterSpacing: '.8px', padding: '4px 9px', borderRadius: '999px', opacity: '.9', pointerEvents: 'none' });
  document.body.append(t);
}).catch(() => {});
