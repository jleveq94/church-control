// Logic blocks: flip-flop, delay, the gate functions (AND, OR, NAND, NOR, XOR, NOT XOR, 1 of N), NOT, startup trigger.
export const info = {
  type: 'logic',
  label: 'Logic Block',
  description: 'Flip-flop, delay, logic gates (AND, OR, NAND, NOR, XOR, NOT XOR, 1 of N, NOT), and a startup trigger. Wire controls into and out of it.',
  kinds: ['flipflop', 'delay', 'and', 'or', 'nand', 'nor', 'xor', 'xnor', 'oneofn', 'not', 'startup'],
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
  }

  function evalGate() {
    const comp = engine.components.get(id);
    const ins = [...comp.controls.values()].filter(m => m.name.startsWith('in.')).map(m => m.value);
    out(GATES[kind](ins));
  }

  return {
    start() {
      if (kind === 'startup') {
        timers.push(setTimeout(() => engine.set(`${id}.out`, true, { internal: true, source: 'startup' }), (val('delay') || 0) * 1000));
      }
      if (GATES[kind]) evalGate();
    },
    stop() { timers.forEach(clearTimeout); timers = []; },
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
      }
      return true;
    },
    status() { return { online: true, text: kind }; },
  };
}
