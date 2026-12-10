// Imported blocks: products added as files, no rebuild needed.
//   .ccblock      JSON profile (no code; safe to import from anywhere)
//   .ccblock.js   code block (only when Settings → Blocks → "Allow code blocks" is on)
// Files live in data/blocks/. Importing a newer version replaces the old one (kept in data/blocks/.previous/).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateProfile, profileDriver } from './profile.js';
import { validateCodeMeta, codeDriver } from './code.js';
import { makeLogger } from '../util.js';

const log = makeLogger('blocks');
const isCode = f => /\.ccblock\.(m?js)$/i.test(f);
const isProfile = f => /\.ccblock(\.json)?$/i.test(f) && !isCode(f);
const cmpVer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };

export class BlockRegistry {
  constructor({ dir, examplesDir, drivers, allowCode }) {
    this.dir = dir; this.examplesDir = examplesDir; this.drivers = drivers; this.allowCode = allowCode;
    this.blocks = new Map();   // id -> { id, file, kind, info, errors }
    this.problems = [];        // files that failed to load
    fs.mkdirSync(dir, { recursive: true });
  }

  async loadAll() {
    this.problems = [];
    for (const f of fs.readdirSync(this.dir)) {
      const file = path.join(this.dir, f);
      if (!fs.statSync(file).isFile() || !(isCode(f) || isProfile(f))) continue;
      const r = await this._load(file);
      if (!r.ok) this.problems.push({ file: f, errors: r.errors });
    }
    log(`${this.blocks.size} imported block(s) loaded${this.problems.length ? `, ${this.problems.length} with problems` : ''}`);
  }

  async _parse(file, text) {
    if (isCode(file)) {
      if (!this.allowCode()) return { ok: false, errors: ['Code blocks are turned off. Turn on Settings → Blocks → "Allow code blocks" to use this one (only for files you trust).'] };
      let mod;
      try { mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`); } catch (e) { return { ok: false, errors: [`The code didn't load: ${e.message}`] }; }
      const errors = validateCodeMeta(mod.block, mod);
      if (errors.length) return { ok: false, errors };
      return { ok: true, id: mod.block.id, version: mod.block.version, name: mod.block.name, driver: codeDriver(mod, path.basename(file)), kind: 'code' };
    }
    let p;
    try { p = JSON.parse(text ?? fs.readFileSync(file, 'utf8')); } catch (e) { return { ok: false, errors: [`Not valid JSON: ${e.message}`] }; }
    const errors = validateProfile(p);
    if (errors.length) return { ok: false, errors };
    return { ok: true, id: p.id, version: p.version, name: p.name, driver: profileDriver(p, path.basename(file)), kind: 'profile', profile: p };
  }

  async _load(file) {
    const r = await this._parse(file);
    if (!r.ok) return r;
    const type = `block:${r.id}`;
    this.drivers[type] = r.driver;
    this.blocks.set(r.id, { id: r.id, file, kind: r.kind, info: r.driver.info });
    return r;
  }

  list() {
    return {
      blocks: [...this.blocks.values()].map(b => ({ ...b.info, id: b.id, file: path.basename(b.file) })),
      problems: this.problems,
    };
  }

  // Import from a file's text. Returns { ok, id, name, version, previous, errors }.
  async importText(filename, text) {
    filename = path.basename(String(filename || 'block.ccblock'));
    if (!isCode(filename) && !isProfile(filename)) {
      // guess from content
      filename = /^\s*\{/.test(text) ? 'import.ccblock' : 'import.ccblock.js';
    }
    if (isCode(filename) && !this.allowCode()) return { ok: false, errors: ['Code blocks are turned off. Turn on Settings → Blocks → "Allow code blocks" to import this file (only for files you trust).'] };
    if (Buffer.byteLength(text) > 2_000_000) return { ok: false, errors: ['That file is too big for a block (2 MB max).'] };
    // stage it, check it, then move it into place
    const ext = isCode(filename) ? '.ccblock.mjs' : '.ccblock';
    const staging = path.join(this.dir, `.staging-${Date.now()}${ext}`);
    fs.writeFileSync(staging, text);
    const r = await this._parse(staging, isCode(filename) ? undefined : text);
    if (!r.ok) { fs.rmSync(staging, { force: true }); return r; }
    const prev = this.blocks.get(r.id);
    let previous = null;
    if (prev) {
      previous = prev.info.version;
      fs.mkdirSync(path.join(this.dir, '.previous'), { recursive: true });
      try { fs.renameSync(prev.file, path.join(this.dir, '.previous', `${r.id}@${prev.info.version}${path.extname(prev.file) === '.mjs' ? '.ccblock.mjs' : '.ccblock'}`)); } catch {}
    }
    const final = path.join(this.dir, `${r.id}${ext}`);
    fs.renameSync(staging, final);
    const loaded = await this._load(final);
    if (!loaded.ok) return loaded;
    log(`imported ${r.name} ${r.version}${previous ? ` (was ${previous})` : ''}`);
    return { ok: true, id: r.id, type: `block:${r.id}`, name: r.name, version: r.version, previous, kind: r.kind, downgrade: previous ? cmpVer(r.version, previous) < 0 : false };
  }

  remove(id) {
    const b = this.blocks.get(id);
    if (!b) return false;
    fs.rmSync(b.file, { force: true });
    this.blocks.delete(id);
    delete this.drivers[`block:${id}`];
    return true;
  }

  exportFile(id) {
    const b = this.blocks.get(id);
    if (!b) return null;
    const ext = b.kind === 'code' ? '.ccblock.js' : '.ccblock';
    return { filename: `${id}${ext}`, text: fs.readFileSync(b.file, 'utf8') };
  }

  examples() {
    if (!this.examplesDir || !fs.existsSync(this.examplesDir)) return [];
    return fs.readdirSync(this.examplesDir).filter(f => isCode(f) || isProfile(f)).map(f => {
      const text = fs.readFileSync(path.join(this.examplesDir, f), 'utf8');
      let meta = {};
      if (isProfile(f)) { try { const p = JSON.parse(text); meta = { id: p.id, name: p.name, manufacturer: p.manufacturer, version: p.version, description: p.description, category: p.category }; } catch {} }
      else {
        const grab = k => (new RegExp(`${k}:\\s*'([^']*)'`).exec(text) || [])[1];
        meta = { id: grab('id'), name: grab('name'), manufacturer: grab('manufacturer'), version: grab('version'), description: grab('description'), category: grab('category') };
      }
      return { file: f, kind: isCode(f) ? 'code' : 'profile', installed: this.blocks.get(meta.id)?.info.version || null, ...meta };
    });
  }
  exampleText(file) {
    const f = path.basename(file);
    const full = path.join(this.examplesDir, f);
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
  }
}
