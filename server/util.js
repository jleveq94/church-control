// Shared helpers.

// Turn "Power On\r\n" / "\x02PWR\x03" style text into real bytes. One escape syntax everywhere.
export function unescapeString(s) {
  if (s == null) return '';
  return String(s).replace(/\\(x[0-9a-fA-F]{2}|r|n|t|0|\\)/g, (_, e) => {
    if (e === 'r') return '\r';
    if (e === 'n') return '\n';
    if (e === 't') return '\t';
    if (e === '0') return '\0';
    if (e === '\\') return '\\';
    return String.fromCharCode(parseInt(e.slice(1), 16));
  });
}

// Show raw bytes readably in the console / rx control.
export function escapeForDisplay(s) {
  return String(s).replace(/[\x00-\x1f\x7f-\xff]/g, ch => {
    if (ch === '\r') return '\\r';
    if (ch === '\n') return '\\n';
    if (ch === '\t') return '\\t';
    return '\\x' + ch.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase();
  });
}

export function makeLogger(prefix) {
  return (...a) => console.log(new Date().toISOString().slice(11, 19), `[${prefix}]`, ...a);
}

export function slug(s) {
  return String(s || '').trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'item';
}

// Reconnecting timer helper with backoff (1s .. 15s).
export class Backoff {
  constructor() { this.n = 0; }
  next() { const d = Math.min(15000, 1000 * 2 ** this.n); this.n = Math.min(this.n + 1, 4); return d; }
  reset() { this.n = 0; }
}
