// Custom Controls: user-defined controls with no device behind them.
// Use them for panel-only state, virtual test devices, or glue between wires.
export const info = {
  type: 'custom',
  label: 'Custom Controls',
  description: 'Your own knobs, buttons and text fields. Also used as a virtual test device.',
};

export function create(engine, comp, config) {
  for (const c of config.controls || []) {
    if (!c?.name) continue;
    engine.defineControl(comp.id, c.name, c);
  }
  return {
    start() {},
    stop() {},
    status() { return { online: true, text: 'Virtual' }; },
  };
}
