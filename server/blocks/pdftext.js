// Best-effort PDF text extraction with no external dependencies — just node:zlib.
//
// It is used by the Block Builder so that someone pasting in a device manual can read the
// command tables next to the control editor and copy strings across. It is NOT a full PDF
// parser: it inflates FlateDecode content streams and pulls the operands of the text-showing
// operators (Tj, TJ, ' and "). PDFs that store text as CID/Type0 fonts with custom encodings,
// or as scanned images, will come back thin or empty. The UI says as much.

import zlib from 'node:zlib';

const STREAM = Buffer.from('stream');
const ENDSTREAM = Buffer.from('endstream');

// Decode one PDF literal string "( ... )" starting at s[i] === '(' ; returns { value, end }.
function readLiteral(s, i) {
  let depth = 1, j = i + 1, out = '';
  const n = s.length;
  while (j < n && depth > 0) {
    const c = s[j];
    if (c === '\\') {
      const nx = s[j + 1];
      if (nx === 'n') { out += '\n'; j += 2; }
      else if (nx === 'r') { out += '\r'; j += 2; }
      else if (nx === 't') { out += '\t'; j += 2; }
      else if (nx === 'b') { out += '\b'; j += 2; }
      else if (nx === 'f') { out += '\f'; j += 2; }
      else if (nx === '(' || nx === ')' || nx === '\\') { out += nx; j += 2; }
      else if (nx >= '0' && nx <= '7') {
        let oct = nx, k = j + 2;
        while (k < n && oct.length < 3 && s[k] >= '0' && s[k] <= '7') { oct += s[k]; k++; }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff); j = k;
      }
      else if (nx === '\n') { j += 2; }                 // line continuation
      else if (nx === '\r') { j += (s[j + 2] === '\n' ? 3 : 2); }
      else { out += nx; j += 2; }
    } else if (c === '(') { depth++; out += c; j++; }
    else if (c === ')') { depth--; if (depth > 0) out += c; j++; }
    else { out += c; j++; }
  }
  return { value: out, end: j };
}

// Decode a hex string "< ... >" starting at s[i] === '<' ; returns { value, end }.
function readHex(s, i) {
  let j = i + 1, hex = '';
  const n = s.length;
  while (j < n && s[j] !== '>') { if (/[0-9a-fA-F]/.test(s[j])) hex += s[j]; j++; }
  if (hex.length % 2) hex += '0';
  let out = '';
  for (let k = 0; k + 1 < hex.length; k += 2) out += String.fromCharCode(parseInt(hex.substr(k, 2), 16) & 0xff);
  return { value: out, end: j + 1 };
}

// Pull readable text out of one decoded content stream.
function textFromContent(s) {
  let out = '';
  let i = 0, inArray = false;
  const n = s.length;
  while (i < n) {
    const ch = s[i];
    if (ch === '(') { const r = readLiteral(s, i); out += r.value; i = r.end; }
    else if (ch === '<' && s[i + 1] === '<') { i += 2; }                 // dict open: ignore
    else if (ch === '>' && s[i + 1] === '>') { i += 2; }
    else if (ch === '<') { const r = readHex(s, i); out += r.value; i = r.end; }
    else if (ch === '[') { inArray = true; i++; }
    else if (ch === ']') { inArray = false; i++; }
    else if (ch === '-' || ch === '+' || ch === '.' || (ch >= '0' && ch <= '9')) {
      let j = i, numStr = '';
      while (j < n && /[0-9+\-.eE]/.test(s[j])) { numStr += s[j]; j++; }
      // Inside a TJ array a big negative kern means a word gap.
      if (inArray && parseFloat(numStr) <= -120) out += ' ';
      i = j;
    }
    else if (/[A-Za-z'"*]/.test(ch)) {
      let j = i, op = '';
      while (j < n && /[A-Za-z0-9*'"]/.test(s[j])) { op += s[j]; j++; }
      if (op === 'Td' || op === 'TD' || op === 'T*' || op === 'ET' || op === 'BT') out += '\n';
      i = j;
    }
    else i++;
  }
  return out;
}

function looksLikeImageOrMeta(dict) {
  return /\/Subtype\s*\/Image/.test(dict) || /\/Image\b/.test(dict)
    || /\/Type\s*\/Metadata/.test(dict) || /\/Type\s*\/XRef/.test(dict)
    || /\/Subtype\s*\/(Type1C|CIDFontType0C|OpenType)/.test(dict);
}

// Decode a single stream's bytes given its preceding dictionary text.
function decodeStream(raw, dict) {
  if (!/FlateDecode/.test(dict)) {
    // Only trust raw text when there is no filter at all (plain content stream).
    if (/\/Filter\b/.test(dict)) return null;
    return raw;
  }
  try { return zlib.inflateSync(raw); }
  catch { try { return zlib.inflateRawSync(raw); } catch { return null; } }
}

export function extractPdfText(input, { maxChars = 400000 } = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const latin = buf.toString('latin1');
  const looksPdf = latin.startsWith('%PDF-');
  let pages = (latin.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;

  const parts = [];
  let total = 0, pos = 0;
  while (total < maxChars) {
    const s = buf.indexOf(STREAM, pos);
    if (s < 0) break;
    const e = buf.indexOf(ENDSTREAM, s + STREAM.length);
    if (e < 0) break;
    const dictStart = latin.lastIndexOf('<<', s);
    const dict = dictStart >= 0 ? latin.slice(dictStart, s) : '';
    pos = e + ENDSTREAM.length;
    if (looksLikeImageOrMeta(dict)) continue;
    // Content begins right after "stream" + its EOL (CRLF or LF).
    let c = s + STREAM.length;
    if (buf[c] === 0x0d) c++;
    if (buf[c] === 0x0a) c++;
    const decoded = decodeStream(buf.slice(c, e), dict);
    if (!decoded) continue;
    const body = decoded.toString('latin1');
    // Only mine streams that actually contain text operators, to avoid font/image noise.
    if (!/\bTj\b|\bTJ\b|\bBT\b/.test(body)) continue;
    const t = textFromContent(body);
    if (t && t.replace(/\s/g, '').length) { parts.push(t); total += t.length; }
  }

  let text = parts.join('\n')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length > maxChars) text = text.slice(0, maxChars);
  if (!pages) pages = text ? 1 : 0;
  return { text, pages, chars: text.length, looksPdf };
}
