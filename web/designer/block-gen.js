// Block Builder: the pure data model and JSON generator, with no DOM in sight so the
// server tests can import it too. The builder UI (block-builder.js) holds a `draft` in this
// shape, and draftToProfile() turns it into a .ccblock profile that validateProfile() accepts.
//
// A draft is deliberately looser than a profile: empty strings, blank rows and half-filled
// controls are fine while someone is still typing. draftToProfile() drops anything empty and
// only emits the keys the format wants, so the preview stays clean and importable.

export const CATEGORIES = ['Power', 'Video', 'Audio', 'Lighting', 'Cameras', 'Displays', 'Climate', 'Shades', 'Other'];
export const CONTROL_TYPES = [
  ['bool', 'On / off (toggle)'],
  ['trigger', 'Button (momentary)'],
  ['int', 'Whole number'],
  ['float', 'Decimal number'],
  ['string', 'Text'],
  ['enum', 'Pick from a list'],
];
export const CONNECTION_TYPES = [
  ['tcp', 'TCP / telnet (most IP gear)'],
  ['udp', 'UDP'],
  ['http', 'HTTP (REST / JSON)'],
  ['https', 'HTTPS (REST / JSON)'],
  ['none', 'No connection (local only)'],
];
export const DELIMITERS = [
  ['cr', 'Carriage return  \\r'],
  ['crlf', 'CR + LF  \\r\\n'],
  ['lf', 'Line feed  \\n'],
  ['none', 'None (no line ending)'],
  ['custom', 'Custom…'],
];
const DELIM_VALUE = { cr: '\\r', crlf: '\\r\\n', lf: '\\n', none: '' };

// Template chips offered while writing a "send" string.
export const SEND_CHIPS = [
  ['{value}', 'the new value'],
  ['{value|ON:OFF}', 'ON when on, OFF when off'],
  ['{value|int}', 'rounded to a whole number'],
  ['{value|index}', 'position in the list (0-based)'],
  ['{value|hex2}', 'two-digit hex'],
  ['{host}', 'the IP address'],
  ['{n}', 'the repeat number'],
  ['\\r', 'carriage return'],
  ['\\n', 'line feed'],
];

let seq = 0;
const uid = () => `r${Date.now().toString(36)}${(seq++).toString(36)}`;

export function blankControl(over = {}) {
  return { _id: uid(), name: '', type: 'bool', label: '', mode: 'rw', send: '', onText: 'On', offText: 'Off',
    min: '', max: '', units: '', decimals: '', choices: '', repeat: false, repeatVar: 'n', repeatFrom: '1', repeatTo: '8', ...over };
}
export function blankSetting(over = {}) {
  return { _id: uid(), key: '', label: '', type: 'string', default: '', hint: '', choices: '', ...over };
}
export function blankFeedback(over = {}) {
  return { _id: uid(), match: '', control: '', value: '$1', ...over };
}

export function blankDraft() {
  return {
    name: '', manufacturer: '', category: 'Other', idEdited: false, id: '', prefix: '', description: '', notes: '',
    manualUrls: [''], manual: null,                 // manual: { file, pages, chars } once a PDF is uploaded
    connection: { type: 'tcp', port: '', delimiter: 'cr', customDelimiter: '', sendSuffix: '',
      pacing: '', login: false, username: '', password: '', loginUserExpect: 'login|user', loginPassExpect: 'password|pass',
      http: { auth: 'none', apiKeyHeader: 'X-Api-Key' }, onConnect: '' },
    settings: [],
    controls: [blankControl({ name: 'power', label: 'Power', send: 'PWR {value|ON:OFF}\\r' })],
    feedback: [],
    poll: '',
  };
}

// maker + product -> "maker-product" (lowercase, dashes, unique-ish by content)
export function deriveId(manufacturer, name) {
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const a = slug(manufacturer), b = slug(name);
  let id = [a, b].filter(Boolean).join('-');
  id = id.replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  return /^[a-z0-9][a-z0-9-]{1,63}$/.test(id) ? id : '';
}

export function effectiveId(draft) {
  return (draft.idEdited && draft.id) ? draft.id : deriveId(draft.manufacturer, draft.name);
}

// Starting code name for placed blocks (WattBox1, WattBox2…): letters of the name, no spaces.
function derivePrefix(draft) {
  if (draft.prefix && draft.prefix.trim()) return draft.prefix.trim();
  const letters = (String(draft.name || '').match(/[A-Za-z0-9]+/g) || []).join('');
  return letters.slice(0, 14) || undefined;
}

const num = v => { const n = Number(v); return v === '' || v == null || Number.isNaN(n) ? undefined : n; };
const str = v => { const s = String(v ?? '').trim(); return s || undefined; };
const splitList = v => String(v || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean);

// Turn one draft control row into a profile control (or null if it is too empty to keep).
function controlToProfile(k) {
  if (!str(k.name)) return null;
  const out = { name: k.name.trim(), type: k.type || 'bool' };
  if (str(k.label) && k.label.trim() !== k.name.trim()) out.label = k.label.trim();
  const readOnly = k.mode === 'r';
  if (readOnly) out.mode = 'r';
  if (!readOnly && str(k.send)) out.send = k.send;
  if (out.type === 'bool') { if (str(k.onText) && k.onText !== 'On') out.onText = k.onText; if (str(k.offText) && k.offText !== 'Off') out.offText = k.offText; }
  if (out.type === 'int' || out.type === 'float') {
    if (num(k.min) !== undefined) out.min = num(k.min);
    if (num(k.max) !== undefined) out.max = num(k.max);
    if (str(k.units)) out.units = k.units.trim();
    if (num(k.decimals) !== undefined) out.decimals = num(k.decimals);
  }
  if (out.type === 'enum') { const ch = splitList(k.choices); if (ch.length) out.choices = ch; }
  if (k.repeat) {
    const v = str(k.repeatVar) || 'n';
    out.name = k.name.trim().includes(`{${v}}`) ? k.name.trim() : `${k.name.trim()}.{${v}}`;
    out.repeat = { [v]: [num(k.repeatFrom) ?? 1, k.repeatTo === '' ? 8 : (num(k.repeatTo) ?? k.repeatTo)] };
  }
  return out;
}

function connectionToProfile(draft) {
  const c = draft.connection || {};
  const type = c.type || 'tcp';
  const out = { type };
  if (type === 'none') return out;
  if (num(c.port) !== undefined) out.port = num(c.port);
  const isHttp = type === 'http' || type === 'https';
  if (!isHttp) {
    const d = c.delimiter === 'custom' ? str(c.customDelimiter) : DELIM_VALUE[c.delimiter];
    if (c.delimiter === 'custom') { if (d !== undefined) out.delimiter = d; }
    else if (c.delimiter && c.delimiter !== 'cr') out.delimiter = d; // cr is the default; only emit when different
    if (str(c.sendSuffix)) out.sendSuffix = c.sendSuffix;
    if (num(c.pacing) !== undefined) out.pacing = num(c.pacing);
    if (c.login) {
      out.login = [
        { expect: str(c.loginUserExpect) || 'login|user', send: '{username}' },
        { expect: str(c.loginPassExpect) || 'password|pass', send: '{password}' },
      ];
      out.loginTimeout = 3000;
    }
    const oc = splitList(c.onConnect);
    if (oc.length) out.onConnect = oc;
  } else {
    if (c.http?.auth === 'basic') out.auth = { type: 'basic', user: '{username}', pass: '{password}' };
    if (c.http?.auth === 'apikey') out.headers = { [str(c.http.apiKeyHeader) || 'X-Api-Key']: '{apikey}' };
  }
  return out;
}

// Settings the connection needs (username/password/apikey) plus the installer-defined ones,
// de-duplicated by key. Templates in controls can only reference settings that exist, so these
// have to be present for a login/auth block to validate.
function settingsFor(draft) {
  const c = draft.connection || {};
  const out = [];
  const add = s => { if (!out.some(x => x.key === s.key)) out.push(s); };
  const isHttp = c.type === 'http' || c.type === 'https';
  if (!isHttp && c.login) {
    add({ key: 'username', label: 'Username', type: 'string', default: str(c.username) || '' });
    add({ key: 'password', label: 'Password', type: 'password', default: str(c.password) || '' });
  }
  if (isHttp && c.http?.auth === 'basic') {
    add({ key: 'username', label: 'Username', type: 'string', default: '' });
    add({ key: 'password', label: 'Password', type: 'password', default: '' });
  }
  if (isHttp && c.http?.auth === 'apikey') add({ key: 'apikey', label: 'API key', type: 'password', default: '' });
  for (const s of draft.settings || []) {
    if (!str(s.key) || !/^[a-z][A-Za-z0-9_]*$/.test(s.key)) continue;
    const row = { key: s.key.trim(), label: str(s.label) || s.key.trim(), type: s.type || 'string' };
    if (str(s.default) !== undefined) row.default = s.type === 'bool' ? /^(1|true|on|yes)$/i.test(String(s.default)) : s.default;
    if (str(s.hint)) row.hint = s.hint.trim();
    if (s.type === 'enum') { const ch = splitList(s.choices); if (ch.length) row.choices = ch; }
    add(row);
  }
  return out;
}

function feedbackFor(draft) {
  const out = [];
  for (const f of draft.feedback || []) {
    if (!str(f.match) || !str(f.control)) continue;
    out.push({ match: f.match, set: { [f.control.trim()]: str(f.value) || '$1' } });
  }
  return out;
}

function manualNote(draft) {
  const urls = (draft.manualUrls || []).map(str).filter(Boolean);
  const bits = [];
  if (urls.length) bits.push(`Manual: ${urls.join(' , ')}`);
  if (draft.manual?.file) bits.push(`Manual file: ${draft.manual.file}`);
  return bits.join('\n');
}

// draft -> .ccblock profile object (the thing we JSON.stringify and import).
export function draftToProfile(draft) {
  const controls = (draft.controls || []).map(controlToProfile).filter(Boolean);
  const p = {
    format: 'church-control-block',
    formatVersion: 1,
    id: effectiveId(draft) || 'new-block',
    name: str(draft.name) || 'New block',
    version: '1.0.0',
  };
  if (str(draft.manufacturer)) p.manufacturer = draft.manufacturer.trim();
  if (str(draft.category)) p.category = draft.category.trim();
  const prefix = derivePrefix(draft);
  if (prefix) p.prefix = prefix;
  if (str(draft.description)) p.description = draft.description.trim();
  const notes = [str(draft.notes), manualNote(draft)].filter(Boolean).join('\n');
  if (notes) p.notes = notes;
  const settings = settingsFor(draft);
  if (settings.length) p.settings = settings;
  p.connection = connectionToProfile(draft);
  p.controls = controls.length ? controls : [{ name: 'power', type: 'bool' }];
  const poll = splitList(draft.poll);
  if (poll.length && p.connection.type !== 'http' && p.connection.type !== 'https') p.poll = poll.map(s => ({ every: 5, send: s }));
  const fb = feedbackFor(draft);
  if (fb.length) p.feedback = fb;
  return p;
}

export function draftToJson(draft) {
  return JSON.stringify(draftToProfile(draft), null, 2);
}

// Quick client-side sanity list so the UI can flag the obvious gaps before asking the server.
// (The server's validateProfile is the real gate; this is just for friendly inline hints.)
export function quickIssues(draft) {
  const out = [];
  if (!str(draft.name)) out.push('Give the device a name.');
  const id = effectiveId(draft);
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) out.push('The block id must be lowercase letters, numbers and dashes.');
  const named = (draft.controls || []).filter(k => str(k.name));
  if (!named.length) out.push('Add at least one control.');
  for (const k of named) {
    if (k.type === 'enum' && !splitList(k.choices).length) out.push(`Control "${k.name}" is a list but has no choices.`);
    if (k.type === 'trigger' && k.mode !== 'r' && !str(k.send)) out.push(`Button "${k.name}" needs a command to send.`);
  }
  const seen = new Set();
  for (const k of named) { const nm = k.name.trim(); if (seen.has(nm)) out.push(`Two controls are both named "${nm}".`); seen.add(nm); }
  return out;
}
