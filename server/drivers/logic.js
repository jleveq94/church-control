// Logic blocks: flip-flop, delay, the gate functions (AND, OR, NAND, NOR, XOR, NOT XOR, 1 of N), NOT, startup trigger,
// sequencer (steps in order, like Q-SYS's Sequencer) and When (days and a time, like Q-SYS's When).
export const info = {
  type: 'logic',
  label: 'Logic Block',
  description: 'Flip-flop, delay, logic gates (AND, OR, NAND, NOR, XOR, NOT XOR, 1 of N, NOT), a startup trigger, a sequencer and a When schedule. Wire controls into and out of it.',
  kinds: ['flipflop', 'delay', 'and', 'or', 'nand', 'nor', 'xor', 'xnor', 'oneofn', 'not', 'startup', 'sequencer', 'when'],
};

// Multi-input gates, as Q-SYS's Control Function "Logic" functions: inputs -> output.
export const GATES = {
  and: ins => ins.every(Boolean),
  or: ins => ins.some(Boolean),
  nand: ins => !ins.every(Boolean),
  nor: ins => !ins.some(Boolean),
  xor: ins => ins.filter(Boolean).length % 2 === 1,
  xnor: ins => ins.filter(Boolean).length % 2 === 0,
  oneofn: ins => ins.filter(Boolean).length === 1,
};

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad2 = n => String(n).padStart(2, '0');
export const seqSteps = config => Math.max(1, Math.min(32, Math.round(Number(config.steps)) || 4));

// When: is a time inside one of the windows? Windows start at hour:minute on the ticked days and last
// `duration` minutes (they can run past midnight). Returns { active, starts: [Date], ends: [Date] } near t.
export function whenWindows(t, { days, hour, minute, duration }) {
  const out = [];
  for (let d = -2; d <= 8; d++) {
    const start = new Date(t.getFullYear(), t.getMonth(), t.getDate() + d, hour, minute, 0, 0);
    if (!days[start.getDay()]) continue;
    out.push({ start, end: new Date(start.getTime() + Math.max(0, duration) * 60000) });
  }
  return out;
}

export function create(engine, comp, config) {
  const id = comp.id;
  const kind = config.kind || 'flipflop';
  const out = v => engine.update(`${id}.out`, v, { internal: true });
  const val = n => engine.getMeta(`${id}.${n}`)?.value;
  let timers = [];

  if (kind === 'flipflop') {
    engine.defineControl(id, 'toggle', { type: 'trigger' });
    engine.defineControl(id, 'set', { type: 'trigger' });
    engine.defineControl(id, 'reset', { type: 'trigger' });
    engine.defineControl(id, 'out', { type: 'bool', mode: 'r' });
  } else if (kind === 'delay') {
    engine.defineControl(id, 'in', { type: 'bool' });
    engine.defineControl(id, 'on_delay', { type: 'float', min: 0, max: 600, units: 's', value: Number(config.onDelay) || 1, decimals: 1 });
    engine.defineControl(id, 'off_delay', { type: 'float', min: 0, max: 600, units: 's', value: Number(config.offDelay) || 0, decimals: 1 });
    engine.defineControl(id, 'out', { type: 'bool', mode: 'r' });
  } else if (GATES[kind]) {
    const n = Math.max(2, Math.min(64, Number(config.inputs) || 2));
    for (let i = 1; i <= n; i++) engine.defineControl(id, `in.${i}`, { type: 'bool' });
    engine.defineControl(id, 'out', { type: 'bool', mode: 'r', value: GATES[kind](Array(n).fill(false)) });
  } else if (kind === 'not') {
    engine.defineControl(id, 'in', { type: 'bool' });
    engine.defineControl(id, 'out', { type: 'bool', mode: 'r', value: true });
  } else if (kind === 'startup') {
    engine.defineControl(id, 'delay', { type: 'float', min: 0, max: 600, units: 's', value: Number(config.delay) || 5, decimals: 1 });
    engine.defineControl(id, 'out', { type: 'trigger', mode: 'r', label: 'Fires once after boot' });
  } else if (kind === 'sequencer') {
    const n = seqSteps(config);
    engine.defineControl(id, 'start', { type: 'trigger', label: 'Start (outputs on in order)' });
    engine.defineControl(id, 'off', { type: 'trigger', label: 'Off (outputs off in reverse order)' });
    engine.defineControl(id, 'stop', { type: 'trigger', label: 'Stop where it is' });
    engine.defineControl(id, 'loop', { type: 'bool', value: config.loop === true || config.loop === 'yes', label: 'Loop' });
    engine.defineControl(id, 'running', { type: 'bool', mode: 'r', label: 'Running' });
    engine.defineControl(id, 'step', { type: 'int', min: 0, max: n, mode: 'r', label: 'Step' });
    engine.defineControl(id, 'done', { type: 'trigger', mode: 'r', label: 'Done' });
    for (let i = 1; i <= n; i++) {
      engine.defineControl(id, `delay.${i}`, { type: 'float', min: 0, max: 600, units: 's', value: i === 1 ? 0 : (Number(config.stepDelay) >= 0 && config.stepDelay !== '' && config.stepDelay != null ? Number(config.stepDelay) : 2), decimals: 1, label: `Step ${i} delay` });
      engine.defineControl(id, `length.${i}`, { type: 'float', min: 0, max: 3600, units: 's', value: 0, decimals: 1, label: `Step ${i} length (0 = stays on)` });
      engine.defineControl(id, `enable.${i}`, { type: 'bool', value: true, label: `Step ${i} enabled` });
      engine.defineControl(id, `out.${i}`, { type: 'bool', mode: 'r', label: `Step ${i} output` });
    }
  } else if (kind === 'when') {
    engine.defineControl(id, 'enable', { type: 'bool', value: config.enable !== false, label: 'Enabled' });
    DAYS.forEach((d, i) => engine.defineControl(id, `day.${d}`, { type: 'bool', value: Array.isArray(config.days) ? config.days.includes(d) : true, label: DAY_LABELS[i] }));
    engine.defineControl(id, 'hour', { type: 'int', min: 0, max: 23, value: Number.isFinite(Number(config.hour)) && config.hour !== '' ? Number(config.hour) : 9, label: 'Hour (0–23)' });
    engine.defineControl(id, 'minute', { type: 'int', min: 0, max: 59, value: Number(config.minute) || 0, label: 'Minute' });
    engine.defineControl(id, 'duration', { type: 'float', min: 0, max: 1440, units: 'min', value: config.duration != null && config.duration !== '' ? Number(config.duration) : 60, decimals: 0, label: 'Duration' });
    engine.defineControl(id, 'active', { type: 'bool', mode: 'r', label: 'Active' });
    engine.defineControl(id, 'start', { type: 'trigger', mode: 'r', label: 'Fires at the start time' });
    engine.defineControl(id, 'end', { type: 'trigger', mode: 'r', label: 'Fires at the end' });
    engine.defineControl(id, 'next', { type: 'string', mode: 'r', label: 'Next start' });
  }

  function evalGate() {
    const comp = engine.components.get(id);
    const ins = [...comp.controls.values()].filter(m => m.name.startsWith('in.')).map(m => m.value);
    out(GATES[kind](ins));
  }

  // ---- sequencer: steps run on a timeline; step i starts delay.i seconds after step i-1 ----
  const set = (n, v) => engine.update(`${id}.${n}`, v, { internal: true });
  const fire = n => engine.set(`${id}.${n}`, true, { internal: true, source: kind });
  const later = (s, fn) => timers.push(setTimeout(fn, Math.max(0, s) * 1000));
  function seqRun(dir) {
    timers.forEach(clearTimeout); timers = [];
    const n = seqSteps(config);
    set('running', true);
    let t = 0, end = 0;
    const order = dir > 0 ? Array.from({ length: n }, (_, i) => i + 1) : Array.from({ length: n }, (_, i) => n - i);
    order.forEach((i, k) => {
      // going off, the gaps are the same as going on, in reverse
      t += dir > 0 ? Number(val(`delay.${i}`)) || 0 : (k === 0 ? 0 : Number(val(`delay.${order[k - 1]}`)) || 0);
      const at = t;
      later(at, () => { set('step', i); if (val(`enable.${i}`)) set(`out.${i}`, dir > 0); });
      const len = Number(val(`length.${i}`)) || 0;
      if (dir > 0 && len > 0) later(at + len, () => set(`out.${i}`, false));
      end = Math.max(end, at + (dir > 0 ? len : 0));
    });
    later(end, () => {
      fire('done');
      if (dir > 0 && val('loop') && end > 0) { for (let i = 1; i <= n; i++) set(`out.${i}`, false); seqRun(1); }
      else { set('running', false); set('step', 0); }
    });
  }
  // ---- when: checked every second ----
  let lastTick = 0;
  function whenSpec() { return { days: DAYS.map(d => !!val(`day.${d}`)), hour: Number(val('hour')) || 0, minute: Number(val('minute')) || 0, duration: Number(val('duration')) || 0 }; }
  function whenTick() {
    const now = new Date(), spec = whenSpec(), on = !!val('enable');
    const wins = whenWindows(now, spec);
    const active = on && wins.some(w => now >= w.start && (now < w.end || (spec.duration === 0 && now - w.start < 1000)));
    if (lastTick && on) {
      if (wins.some(w => w.start > lastTick && w.start <= now)) fire('start');
      if (spec.duration > 0 && wins.some(w => w.end > lastTick && w.end <= now)) fire('end');
    }
    if (!!val('active') !== active) set('active', active);
    const next = on ? wins.find(w => w.start > now) : null;
    const text = !on ? 'Off' : next ? `${DAY_LABELS[next.start.getDay()]} ${pad2(next.start.getHours())}:${pad2(next.start.getMinutes())}` : 'Never (no days ticked)';
    if (val('next') !== text) set('next', text);
    lastTick = now;
  }

  return {
    start() {
      if (kind === 'when') { whenTick(); timers.push(setInterval(whenTick, 1000)); }
      if (kind === 'startup') {
        timers.push(setTimeout(() => engine.set(`${id}.out`, true, { internal: true, source: 'startup' }), (val('delay') || 0) * 1000));
      }
      if (GATES[kind]) evalGate();
    },
    stop() { timers.forEach(t => { clearTimeout(t); clearInterval(t); }); timers = []; },
    onSet(name, v) {
      if (kind === 'flipflop') {
        if (name === 'toggle') out(!val('out'));
        if (name === 'set') out(true);
        if (name === 'reset') out(false);
      } else if (kind === 'delay' && name === 'in') {
        timers.forEach(clearTimeout); timers = [];
        const d = v ? val('on_delay') : val('off_delay');
        timers.push(setTimeout(() => out(v), (d || 0) * 1000));
      } else if (GATES[kind] && name.startsWith('in.')) {
        setImmediate(evalGate);
      } else if (kind === 'not' && name === 'in') {
        out(!v);
      } else if (kind === 'sequencer') {
        if (name === 'start' && v) seqRun(1);
        if (name === 'off' && v) seqRun(-1);
        if (name === 'stop' && v) { timers.forEach(clearTimeout); timers = []; set('running', false); }
      } else if (kind === 'when') {
        // re-check straight away when the schedule changes (without firing start for a time already past)
        if (!['active', 'start', 'end', 'next'].includes(name)) setImmediate(whenTick);
      }
      return true;
    },
    status() { return { online: true, text: kind }; },
  };
}
