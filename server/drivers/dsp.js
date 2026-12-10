// Audio (DSP) blocks. Each block is a normal component with controls; the audio itself runs in
// the engine process. Changing a control here sends it to the engine; meters come back as updates.
import { DSP_KINDS, dspControls, engineValue } from '../../web/shared/dsp-schema.js';

export function makeDspDriver(kind) {
  const k = DSP_KINDS[kind];
  return {
    info: { type: `dsp-${kind}`, label: `Audio · ${k.label}`, group: 'audio', description: k.description, prefix: k.prefix },
    create(engine, comp, config, ctx) {
      const specs = new Map();
      for (const [name, spec] of dspControls(kind, config)) {
        specs.set(name, spec);
        engine.defineControl(comp.id, name, { ...spec, default: spec.def });
      }
      return {
        audio: true,
        kind,
        specs,
        onSet(name, value) {
          const spec = specs.get(name);
          if (spec && spec.mode !== 'r') ctx.audio?.set(comp.id, name, engineValue(spec, value));
          return true;
        },
        status() {
          const a = ctx.audio?.status();
          return { online: !!a && a.state === 'running', text: a ? (a.state === 'running' ? 'Running in the audio engine' : a.text) : 'No audio engine' };
        },
        stop() {},
      };
    },
  };
}

export const DSP_DRIVERS = Object.fromEntries(Object.keys(DSP_KINDS).map(kind => [`dsp-${kind}`, makeDspDriver(kind)]));
