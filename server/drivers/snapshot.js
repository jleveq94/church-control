// Snapshot bank (like Q-SYS): save and recall the values of the controls you add to it.
//  - A user bank holds ONLY the controls (or whole components) you add to it.
//  - The Global bank (config.global) holds EVERY read/write control in the design and, like Q-SYS,
//    auto-saves the loaded snapshot a short time after any control changes.
// Controls per snapshot N: load.N, save.N (triggers), state.N (0 empty, 1 saved, 2 loaded, 3 loaded
// but changed since). Plus: ramp, last, load_next, load_previous, and (banks that can be locked)
// write_protect.
export const info = {
  type: 'snapshot-bank',
  label: 'Snapshot Bank',
  description: 'Save and recall the values of the controls you add to it, with an optional ramp.',
};

const AUTOSAVE_DEFAULT_MS = 30000; // Q-SYS auto-saves the Global snapshot ~30 s after a change.

export function create(engine, comp, config, ctx) {
  const id = comp.id;
  const count = Math.max(1, Math.min(24, Number(config.count) || 8));
  const mode = config.mode || 'normal'; // normal | write-protect | scene (user banks only)
  const global = !!config.global;
  const lockable = !global && (mode === 'write-protect' || mode === 'scene');
  const autosaveMs = Number(config.autosaveMs) || AUTOSAVE_DEFAULT_MS;
  const store = ctx.state; // persisted: { snapshots: { "1": { addr: value } }, loaded: n }
  store.snapshots ||= {};
  let loaded = Number(store.loaded) || 0;
  let applying = false;
  let autoTimer = null;

  if (!global) engine.defineControl(id, 'ramp', { type: 'float', min: 0, max: 60, units: 's', value: Number(config.ramp) || 0, decimals: 1 });
  engine.defineControl(id, 'last', { type: 'int', mode: 'r', min: 0, max: count, label: 'Last loaded' });
  engine.defineControl(id, 'load_next', { type: 'trigger', label: 'Load next' });
  engine.defineControl(id, 'load_previous', { type: 'trigger', label: 'Load previous' });
  if (lockable) engine.defineControl(id, 'write_protect', { type: 'bool', mode: 'rw', value: mode === 'write-protect', onText: 'Protected', offText: 'Unlocked', label: 'Write protect' });
  for (let n = 1; n <= count; n++) {
    engine.defineControl(id, `load.${n}`, { type: 'trigger', label: `Load ${n}` });
    engine.defineControl(id, `save.${n}`, { type: 'trigger', label: `Save ${n}` });
    engine.defineControl(id, `state.${n}`, { type: 'int', mode: 'r', min: 0, max: 3, label: `State ${n}` });
  }

  const protectedNow = () => lockable && !!engine.getMeta(`${id}.write_protect`)?.value;

  function members() {
    if (global) {
      // Every read/write, non-trigger control in the design — except this bank and other snapshot banks.
      const out = [];
      for (const c of engine.components.values()) {
        if (c.id === id || c.type === 'snapshot-bank') continue;
        for (const meta of c.controls.values()) if (meta.mode === 'rw' && meta.type !== 'trigger') out.push(`${c.id}.${meta.name}`);
      }
      return out;
    }
    const out = [];
    for (const m of config.members || []) {
      if (!m) continue;
      if (m.includes('.')) { out.push(m); continue; }
      const c = engine.components.get(m);
      if (!c) continue;
      for (const meta of c.controls.values()) if (meta.mode === 'rw' && meta.type !== 'trigger') out.push(`${m}.${meta.name}`);
    }
    return out.filter(a => {
      const meta = engine.getMeta(a);
      return meta && meta.mode === 'rw' && meta.type !== 'trigger';
    });
  }

  function refreshStates() {
    for (let n = 1; n <= count; n++) {
      const saved = store.snapshots[n];
      let s = saved ? 1 : 0;
      if (saved && n === loaded) s = matches(saved) ? 2 : 3;
      engine.update(`${id}.state.${n}`, s, { internal: true });
    }
    engine.update(`${id}.last`, loaded, { internal: true });
  }

  function matches(saved) {
    for (const [a, v] of Object.entries(saved)) {
      const meta = engine.getMeta(a);
      if (!meta) continue;
      if (typeof v === 'number' ? Math.abs(meta.value - v) > 1e-6 : meta.value !== v) return false;
    }
    return true;
  }

  function save(n, { auto = false } = {}) {
    if (protectedNow()) return;
    const data = {};
    for (const a of members()) data[a] = engine.getMeta(a).value;
    store.snapshots[n] = data;
    loaded = n; store.loaded = n;
    ctx.persist();
    if (!auto) ctx.log(`${id}: saved snapshot ${n} (${Object.keys(data).length} controls)`);
    refreshStates();
  }

  function load(n) {
    const saved = store.snapshots[n];
    if (!saved) return;
    if (mode === 'scene' && loaded && loaded !== n && !protectedNow()) save(loaded);
    const ramp = global ? 0 : (engine.getMeta(`${id}.ramp`).value || 0);
    applying = true;
    for (const [a, v] of Object.entries(saved)) {
      const meta = engine.getMeta(a);
      if (!meta) continue;
      if (ramp > 0 && (meta.type === 'bool' || meta.type === 'enum' || meta.type === 'string')) {
        // On/off and text controls switch halfway through the ramp, like Q-SYS.
        setTimeout(() => engine.set(a, v, { internal: true, source: 'snapshot' }), (ramp * 1000) / 2);
      } else engine.set(a, v, { internal: true, ramp, source: 'snapshot' });
    }
    applying = false;
    loaded = n; store.loaded = n;
    ctx.persist();
    setTimeout(refreshStates, ramp * 1000 + 100);
    refreshStates();
  }

  // Load the snapshot next to the one showing now. No wrap: stops at the ends, like Q-SYS Prev/Next.
  function loadAdjacent(dir) {
    const n = (loaded || (dir > 0 ? 0 : count + 1)) + dir;
    if (n < 1 || n > count) return;
    load(n);
  }

  function scheduleAuto() {
    if (!global || !config.autosave || !loaded || applying) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => { if (loaded && !protectedNow()) save(loaded, { auto: true }); }, autosaveMs);
  }

  const onChange = (addr) => {
    if (applying || addr.startsWith(`${id}.`)) return;
    if (global) scheduleAuto();
    if (!loaded) return;
    const saved = store.snapshots[loaded];
    if (saved && addr in saved) refreshStates();
  };

  return {
    start() { engine.on('change', onChange); refreshStates(); },
    stop() { engine.off('change', onChange); clearTimeout(autoTimer); },
    onSet(name) {
      if (name === 'load_next') { loadAdjacent(+1); return true; }
      if (name === 'load_previous') { loadAdjacent(-1); return true; }
      const [verb, num] = name.split('.');
      const n = Number(num);
      if (verb === 'load' && n) load(n);
      if (verb === 'save' && n) save(n);
      return true;
    },
    status() {
      const m = global ? 'every control' : `${members().length} controls`;
      return { online: true, text: `${m} · ${Object.keys(store.snapshots).length} saved` };
    },
  };
}
