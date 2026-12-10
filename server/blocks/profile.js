// Profile blocks: a product described in JSON (no code). Turns a .ccblock file into a driver.
// Format reference: BLOCKS.md.
import net from 'node:net';
import dgram from 'node:dgram';
import http from 'node:http';
import https from 'node:https';
import { unescapeString, escapeForDisplay, Backoff } from '../util.js';

export const FORMAT = 'church-control-block';
const ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_.{}+\-]*$/;
const TYPES = ['bool', 'trigger', 'int', 'float', 'string', 'enum'];
const SETTING_TYPES = ['string', 'password', 'int', 'float', 'bool', 'enum'];

// ---------- templates ----------
// {key}  {n-1}  {value|ON:OFF}  {value|fixed1}  {value|int}  {value|index}  {value|index+1}  {value|hex2}  {value|url}
export function fill(tpl, vars) {
  return String(tpl).replace(/\{([A-Za-z_][\w.]*)([+-]\d+)?(?:\|([^}]*))?\}/g, (all, key, delta, fmt) => {
    if (!(key in vars)) return all;
    let v = vars[key];
    if (delta) v = Number(v) + Number(delta);
    if (fmt == null) return typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
    if (fmt.includes(':') && !fmt.startsWith('index')) { const [a, b] = fmt.split(':'); return truthy(v) ? a : b; }
    let m;
    if ((m = /^fixed(\d)$/.exec(fmt))) return Number(v).toFixed(Number(m[1]));
    if (fmt === 'int') return String(Math.round(Number(v)));
    if ((m = /^index([+-]\d+)?$/.exec(fmt))) return String((vars.__choices || []).indexOf(v) + Number(m[1] || 0));
    if ((m = /^hex(\d)?$/.exec(fmt))) return Math.round(Number(v)).toString(16).toUpperCase().padStart(Number(m[1] || 2), '0');
    if (fmt === 'url') return encodeURIComponent(String(v));
    if (fmt === 'lower') return String(v).toLowerCase();
    if (fmt === 'upper') return String(v).toUpperCase();
    return String(v);
  });
}
const truthy = v => v === true || v === 1 || /^(1|true|on|yes)$/i.test(String(v).trim());

// Expand "repeat": {"n": [1, "{outlets}"]} into concrete items.
function expand(items, settings) {
  const out = [];
  for (const it of items || []) {
    if (!it.repeat) { out.push({ ...it, __vars: {} }); continue; }
    const [k, range] = Object.entries(it.repeat)[0];
    const lo = Number(fill(range[0], settings)), hi = Number(fill(range[1], settings));
    for (let i = lo; i <= Math.min(hi, lo + 511); i++) out.push({ ...it, __vars: { [k]: i } });
  }
  return out;
}

// ---------- validation ----------
export function validateProfile(p) {
  const errs = [];
  const need = (cond, msg) => { if (!cond) errs.push(msg); };
  need(p && typeof p === 'object', 'The file is not a JSON object.');
  if (errs.length) return errs;
  need(p.format === FORMAT, `"format" must be "${FORMAT}".`);
  need(p.formatVersion === 1, '"formatVersion" must be 1.');
  need(typeof p.id === 'string' && ID_RE.test(p.id), '"id" must be lowercase letters, numbers and dashes, like "snapav-wattbox-ip".');
  need(typeof p.name === 'string' && p.name.trim(), '"name" is required.');
  need(typeof p.version === 'string' && /^\d+\.\d+(\.\d+)?$/.test(p.version), '"version" must look like "1.0.0".');
  const settingKeys = new Set(['host', 'port']);
  for (const [i, s] of (p.settings || []).entries()) {
    need(s && /^[a-z][A-Za-z0-9_]*$/.test(s.key || ''), `settings[${i}]: "key" must be a simple name like "username".`);
    need(SETTING_TYPES.includes(s?.type || 'string'), `settings[${i}]: type must be one of ${SETTING_TYPES.join(', ')}.`);
    if (s?.key) settingKeys.add(s.key);
  }
  const c = p.connection || {};
  need(['tcp', 'udp', 'http', 'https', 'none'].includes(c.type || ''), '"connection.type" must be tcp, udp, http, https or none.');
  if (c.port != null) need(Number.isInteger(Number(c.port)) && c.port > 0 && c.port < 65536, '"connection.port" must be a port number.');
  need(Array.isArray(p.controls) && p.controls.length > 0, '"controls" must list at least one control.');
  const names = new Set();
  for (const [i, k] of (p.controls || []).entries()) {
    const where = `controls[${i}]${k?.name ? ` (${k.name})` : ''}`;
    need(k && NAME_RE.test(k.name || ''), `${where}: "name" is required, e.g. "power" or "outlet.{n}".`);
    need(TYPES.includes(k?.type), `${where}: "type" must be one of ${TYPES.join(', ')}.`);
    if (k?.type === 'enum') need(Array.isArray(k.choices) && k.choices.length, `${where}: enum controls need "choices".`);
    if (k?.type === 'trigger') need(k.send != null || k.request, `${where}: a trigger needs "send" (or "request" for HTTP).`);
    if (['connected', 'status', 'last_error'].includes(k?.name)) errs.push(`${where}: "${k.name}" is built in; pick another name.`);
    if (k?.repeat) need(typeof k.repeat === 'object' && Object.keys(k.repeat).length === 1 && Array.isArray(Object.values(k.repeat)[0]), `${where}: "repeat" looks like {"n": [1, 8]}.`);
    if (k?.name && !k.repeat) { need(!names.has(k.name), `${where}: duplicate control name.`); names.add(k.name); }
  }
  for (const [i, f] of (p.feedback || []).entries()) {
    if (f.match != null) { try { new RegExp(f.match); } catch (e) { errs.push(`feedback[${i}]: "match" is not a valid regular expression (${e.message}).`); } }
    need(f.match != null || f.json != null, `feedback[${i}]: needs "match" (a regular expression) or "json" (a path into a JSON reply).`);
    need(f.set || f.list, `feedback[${i}]: needs "set" or "list".`);
  }
  for (const [i, q] of (p.poll || []).entries()) need(Number(q.every) >= 0.2 && (q.send != null || q.request), `poll[${i}]: needs "every" (seconds, ≥ 0.2) and "send" or "request".`);
  for (const [i, l] of ((c.login) || []).entries()) {
    need(l && l.expect != null && l.send != null, `connection.login[${i}]: needs "expect" and "send".`);
    try { new RegExp(l.expect, 'i'); } catch { errs.push(`connection.login[${i}]: "expect" is not a valid regular expression.`); }
  }
  // settings referenced by templates must exist
  const used = JSON.stringify([p.controls, p.poll, p.feedback, p.connection]).match(/\{([a-z][A-Za-z0-9_]*)[^}]*\}/g) || [];
  const loopVars = new Set(['value', 'i', 'n', 'x', 'id', ...(p.controls || []).flatMap(k => Object.keys(k?.repeat || {})), ...(p.feedback || []).flatMap(f => Object.keys(f?.repeat || {}))]);
  for (const u of new Set(used.map(x => /\{([a-z][A-Za-z0-9_]*)/.exec(x)[1]))) if (!settingKeys.has(u) && !loopVars.has(u)) errs.push(`A template uses {${u}}, but there is no setting with key "${u}".`);
  return errs;
}

// ---------- runtime ----------
export function profileDriver(p, origin) {
  return {
    info: {
      type: `block:${p.id}`, label: p.name, group: 'imported', category: p.category || 'Imported', manufacturer: p.manufacturer || '',
      version: p.version, description: p.description || '', notes: p.notes || '', origin, kind: 'profile', prefix: p.prefix,
      settings: p.settings || [], connection: { type: p.connection?.type, port: p.connection?.port },
    },
    create: (engine, comp, config, ctx) => runProfile(p, engine, comp, config, ctx),
  };
}

function runProfile(p, engine, comp, config, ctx) {
  const id = comp.id, conn = p.connection || {};
  const settings = { host: config.host || '', port: Number(config.port) || Number(conn.port) || 0 };
  for (const s of p.settings || []) settings[s.key] = config[s.key] ?? s.default ?? (s.type === 'bool' ? false : '');
  const isHttp = conn.type === 'http' || conn.type === 'https';
  const delim = unescapeString(conn.delimiter ?? '\\r');
  const suffix = unescapeString(conn.sendSuffix ?? '');
  const pacing = Math.max(0, Number(conn.pacing) || 0);
  const controls = expand(p.controls, settings).map(k => ({ ...k, name: fill(k.name, { ...settings, ...k.__vars }) }));
  const feedback = expand(p.feedback, settings);
  let sock = null, udp = null, stopped = false, online = false, loggedIn = !(conn.login || []).length, loginStep = 0, rx = '', lastError = '';
  const timers = [], queue = [];
  let sending = false, reconnectTimer = null;
  const backoff = new Backoff();

  const def = (n, spec) => engine.defineControl(id, n, spec);
  def('connected', { type: 'bool', mode: 'r', onText: 'Connected', offText: 'Offline' });
  def('status', { type: 'string', mode: 'r' });
  def('last_error', { type: 'string', mode: 'r' });
  const byName = new Map();
  for (const k of controls) {
    byName.set(k.name, k);
    def(k.name, {
      type: k.type, mode: k.mode || (k.send != null || k.request ? 'rw' : 'r'), label: fill(k.label || k.name, { ...settings, ...k.__vars }),
      min: k.min, max: k.max, units: k.units, choices: k.choices, decimals: k.decimals, onText: k.onText, offText: k.offText, taper: k.taper,
      value: k.default,
    });
  }
  const up = (n, v) => { if (byName.has(n) || ['connected', 'status', 'last_error'].includes(n)) engine.update(`${id}.${n}`, v, { internal: true }); };
  const statusText = () => (!settings.host && conn.type !== 'none' ? 'No IP address set' : online ? (loggedIn ? `Connected to ${settings.host}${settings.port ? ':' + settings.port : ''}` : 'Logging in…') : (lastError || `Connecting to ${settings.host}:${settings.port}…`));
  const setOnline = v => { online = v; up('connected', v && loggedIn); up('status', statusText()); };
  const error = msg => { lastError = msg; up('last_error', msg); ctx.log(`${id}: ${msg}`); };

  // coerce text from a device into a control's value
  function coerceIn(k, raw, map) {
    if (map && Object.prototype.hasOwnProperty.call(map, raw)) return map[raw];
    if (!k) return raw;
    if (k.type === 'bool') return truthy(raw);
    if (k.type === 'int' || k.type === 'float') { const n = parseFloat(raw); return Number.isFinite(n) ? n : undefined; }
    if (k.type === 'enum' && !(k.choices || []).includes(raw) && k.indexBase != null && /^\d+$/.test(String(raw))) return k.choices[Number(raw) - k.indexBase] ?? raw;
    return String(raw);
  }
  const groups = (m, s) => String(s).replace(/\$(\d)/g, (_, g) => m[g] ?? '');

  function applyRule(f, m, text, extra = {}) {
    const vars = { ...settings, ...extra, ...f.__vars };
    if (f.set) for (const [nameT, valT] of Object.entries(f.set)) {
      const name = fill(groups(m, nameT), vars), k = byName.get(name);
      const raw = typeof valT === 'string' ? groups(m, valT) : valT;
      const v = typeof valT === 'string' ? coerceIn(k, raw, f.map) : valT;
      if (v !== undefined) up(name, v);
    }
    if (f.list) {
      const L = f.list, src = groups(m, L.from ?? '$1');
      const parts = Array.isArray(src) ? src : String(src).split(L.split ?? ',');
      parts.forEach((raw, i) => {
        const name = fill(L.control, { ...vars, i: i + (L.start ?? 1) });
        const k = byName.get(name);
        if (k) { const v = coerceIn(k, String(raw).trim(), L.map || f.map); if (v !== undefined) up(name, v); }
      });
    }
    void text;
  }
  function onText(text, rules = feedback, extra = {}) {
    ctx.log(`${id} <- ${escapeForDisplay(text)}`);
    for (const f of rules) {
      if (f.match == null) continue;
      let re; try { re = new RegExp(fill(f.match, { ...settings, ...extra, ...f.__vars }), f.flags || ''); } catch { continue; }
      const m = re.exec(text);
      if (m) applyRule(f, m, text, extra);
    }
  }
  function onJson(body, rules, extra = {}) {
    let data; try { data = JSON.parse(body); } catch { onText(body, rules, extra); return; }
    for (const f of rules) {
      if (f.json == null) continue;
      const path = fill(f.json, { ...settings, ...extra, ...f.__vars });
      const v = path === '' ? data : path.split(/\.|\[(\d+)\]/).filter(Boolean).reduce((o, k) => (o == null ? o : o[k]), data);
      if (v === undefined) continue;
      if (f.list && Array.isArray(v)) {
        v.forEach((raw, i) => {
          const name = fill(f.list.control, { ...settings, ...extra, ...f.__vars, i: i + (f.list.start ?? 1) }), k = byName.get(name);
          if (k) { const val = coerceIn(k, typeof raw === 'object' ? JSON.stringify(raw) : String(raw), f.list.map || f.map); if (val !== undefined) up(name, val); }
        });
        continue;
      }
      else applyRule({ ...f, list: null }, ['', typeof v === 'object' ? JSON.stringify(v) : String(v)], body, extra);
    }
  }

  // ---------- stream transports (tcp/udp) ----------
  function pump() {
    if (sending || !queue.length) return;
    if (!online || !loggedIn) return;
    sending = true;
    const bytes = queue.shift();
    ctx.log(`${id} -> ${escapeForDisplay(bytes.toString('latin1'))}`);
    if (udp) udp.send(bytes, settings.port, settings.host); else sock?.write(bytes);
    setTimeout(() => { sending = false; pump(); }, pacing);
  }
  function sendRaw(tpl, vars) {
    const text = unescapeString(fill(tpl, vars)) + suffix;
    queue.push(Buffer.from(text, 'latin1'));
    if (queue.length > 500) queue.splice(0, queue.length - 500);
    pump();
  }
  function onStream(chunk) {
    rx += chunk.toString('latin1');
    // login prompts often arrive without a line ending ("Username: "), so check before splitting
    if (!loggedIn) {
      const step = conn.login[loginStep];
      if (step && new RegExp(step.expect, 'i').test(rx)) {
        rx = '';
        const text = unescapeString(fill(step.send, settings)) + suffix;
        ctx.log(`${id} -> (login step ${loginStep + 1})`);
        sock?.write(Buffer.from(text, 'latin1'));
        loginStep++;
        if (loginStep >= conn.login.length && !conn.loginSuccess) finishLogin();
      } else if (conn.loginSuccess && loginStep >= conn.login.length && new RegExp(conn.loginSuccess, 'i').test(rx)) { rx = ''; finishLogin(); }
      else if (loginStep > 0 && conn.login[0] && new RegExp(conn.login[0].expect, 'i').test(rx) && loginStep >= conn.login.length) { error('Login refused: check the username and password.'); rx = ''; loginStep = 0; }
      return;
    }
    if (!delim) { onText(rx); rx = ''; return; }
    let i;
    while ((i = rx.indexOf(delim)) >= 0) { const line = rx.slice(0, i); rx = rx.slice(i + delim.length); if (line.trim()) onText(line.replace(/^\r|\r$/g, '')); }
    if (rx.length > 65536) rx = '';
  }
  function finishLogin() {
    loggedIn = true; setOnline(true);
    afterConnect();
    pump();
  }
  function afterConnect() {
    for (const s of conn.onConnect || []) sendRaw(s, settings);
  }
  function connectTcp() {
    if (stopped || !settings.host || !settings.port) { up('status', statusText()); return; }
    loggedIn = !(conn.login || []).length; loginStep = 0; rx = ''; queue.length = 0;
    sock = net.createConnection({ host: settings.host, port: settings.port, localAddress: ctx.localAddress || undefined });
    sock.setKeepAlive(true, 10000); sock.setNoDelay(true);
    sock.on('connect', () => {
      backoff.reset(); lastError = ''; setOnline(true);
      if (loggedIn) afterConnect();
      else if (conn.loginTimeout) setTimeout(() => { if (!loggedIn && loginStep === 0 && sock) { ctx.log(`${id}: no login prompt, carrying on`); finishLogin(); } }, Number(conn.loginTimeout));
    });
    sock.on('data', onStream);
    sock.on('error', e => { lastError = e.code === 'ECONNREFUSED' ? `Refused by ${settings.host}:${settings.port}` : e.message; });
    sock.on('close', () => { sock = null; setOnline(false); if (!stopped) reconnectTimer = setTimeout(connectTcp, backoff.next()); });
  }

  // ---------- http ----------
  function request(req, vars, rules) {
    if (!settings.host) return;
    const mod = conn.type === 'https' ? https : http;
    const method = (req.method || 'GET').toUpperCase();
    const path = fill(req.path || '/', vars);
    const body = req.body != null ? fill(typeof req.body === 'string' ? req.body : JSON.stringify(req.body), vars) : null;
    const headers = { ...(conn.headers || {}), ...(req.headers || {}) };
    for (const k of Object.keys(headers)) headers[k] = fill(headers[k], settings);
    if (conn.auth?.type === 'basic') headers.Authorization = 'Basic ' + Buffer.from(`${fill(conn.auth.user, settings)}:${fill(conn.auth.pass, settings)}`).toString('base64');
    if (body) { headers['Content-Length'] = Buffer.byteLength(body); headers['Content-Type'] ||= req.contentType || 'application/json'; }
    ctx.log(`${id} -> ${method} ${path}`);
    const r = mod.request({ host: settings.host, port: settings.port || (conn.type === 'https' ? 443 : 80), method, path, headers, timeout: 5000, localAddress: ctx.localAddress || undefined, rejectUnauthorized: conn.verifyTls === true }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', d => { data += d; if (data.length > 1e6) r.destroy(); });
      res.on('end', () => {
        if (!online) { backoff.reset(); lastError = ''; setOnline(true); }
        if (res.statusCode >= 400) { error(`HTTP ${res.statusCode} for ${method} ${path}`); return; }
        const list = rules || feedback;
        if (list.some(f => f.json != null)) onJson(data, list, vars);
        for (const line of data.split(/\r?\n/)) if (line.trim() && list.some(f => f.match != null)) onText(line, list, vars);
      });
    });
    r.on('timeout', () => r.destroy(new Error('timed out')));
    r.on('error', e => { if (online || !lastError) { lastError = `${settings.host}: ${e.message}`; setOnline(false); } });
    if (body) r.write(body);
    r.end();
  }

  // ---------- sending a control ----------
  function sendFor(k, value) {
    const vars = { ...settings, ...k.__vars, value, __choices: k.choices };
    if (isHttp && k.request) request(k.request, vars, k.feedback ? expand(k.feedback, settings) : null);
    else if (k.send != null) {
      if (Array.isArray(k.send)) for (const s of k.send) sendRaw(s, vars); else sendRaw(k.send, vars);
    }
  }

  return {
    start() {
      up('status', statusText());
      if (conn.type === 'tcp') connectTcp();
      else if (conn.type === 'udp' && settings.host && settings.port) {
        udp = dgram.createSocket('udp4');
        udp.on('message', onStream);
        udp.on('error', e => error(e.message));
        udp.bind({ address: ctx.localAddress || undefined, port: Number(conn.localPort) || 0 }, () => { setOnline(true); afterConnect(); });
      } else if (isHttp) {
        up('status', statusText());
        for (const q of conn.onConnect || []) if (q.request) request(q.request, settings);
      } else if (conn.type === 'none') { online = true; up('connected', true); up('status', 'Ready'); }
      for (const q of expand(p.poll, settings)) {
        const ms = Math.max(200, Number(q.every) * 1000), vars = { ...settings, ...q.__vars };
        const run = () => {
          if (isHttp && q.request) request(q.request, vars, q.feedback ? expand(q.feedback, settings) : null);
          else if (q.send != null) for (const s of [].concat(q.send)) sendRaw(s, vars);
        };
        timers.push(setInterval(run, ms));
        if (isHttp) setTimeout(run, 50);
      }
      if (conn.keepAlive?.send && !isHttp) timers.push(setInterval(() => sendRaw(conn.keepAlive.send, settings), Math.max(1000, Number(conn.keepAlive.every || 30) * 1000)));
    },
    stop() {
      stopped = true;
      for (const t of timers) clearInterval(t);
      clearTimeout(reconnectTimer);
      sock?.destroy(); try { udp?.close(); } catch {}
    },
    onSet(name, value) {
      const k = byName.get(name);
      if (!k) return true;
      sendFor(k, value);
      if (isHttp && !online && settings.host) lastError ||= 'Waiting for the device';
      return true;
    },
    status() { return { online: online && loggedIn, text: statusText() }; },
  };
}
