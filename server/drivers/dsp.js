// Audio (DSP) blocks. Each block is a normal component with controls; the audio itself runs in
// the engine process. Changing a control here sends it to the engine; meters come back as updates.
import { DSP_KINDS, dspControls, engineValue, gainRange, rampSteps } from '../../web/shared/dsp-schema.js';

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
      const ramp = specs.has('increase') ? gainRamp(engine, comp.id, config) : null;
      return {
        audio: true,
        kind,
        specs,
        onSet(name, value) {
          const spec = specs.get(name);
          if (spec?.local) return ramp ? ramp.onSet(name, value) : true;
          if (spec && spec.mode !== 'r') ctx.audio?.set(comp.id, name, engineValue(spec, value));
          if (ramp && name === 'gain') ramp.track(value);
          return true;
        },
        status() {
          const a = ctx.audio?.status();
          return { online: !!a && a.state === 'running', text: a ? (a.state === 'running' ? 'Running in the audio engine' : a.text) : 'No audio engine' };
        },
        start() { ramp?.track(engine.getMeta(`${comp.id}.gain`)?.value); },
        stop() { ramp?.stop(); },
      };
    },
  };
}

// Increase / Decrease ramp for the Gain block, like Q-SYS: a click moves one step (1 dB when
// continuous); holding for longer than Hold Off ramps, taking Time seconds from Min to Max Gain.
export function gainRamp(engine, id, config) {
  const { lo, hi } = gainRange(config);
  const steps = rampSteps(config);
  const val = n => Number(engine.getMeta(`${id}.${n}`)?.value);
  const gain = () => { const g = val('gain'); return Number.isFinite(g) ? g : 0; };
  const pos = g => ((g - lo) / (hi - lo)) * steps; // 0..steps
  const stepOf = g => Math.round(pos(g));
  const atStep = k => lo + ((hi - lo) * Math.max(0, Math.min(steps, k))) / steps;
  let hold = 0, tick = 0;
  const stop = () => { clearTimeout(hold); clearInterval(tick); hold = tick = 0; };
  const setGain = g => engine.set(`${id}.gain`, Math.max(lo, Math.min(hi, g)), { source: 'ramp' });
  const nudge = dir => {
    // the next step above (or below) the gain, even when it sits between steps
    if (steps) setGain(atStep(dir > 0 ? Math.floor(pos(gain()) + 1e-6) + 1 : Math.ceil(pos(gain()) - 1e-6) - 1));
    else setGain(gain() + dir);
  };
  const press = dir => {
    stop();
    nudge(dir);
    hold = setTimeout(() => {
      const time = Math.max(0.05, val('time') || 0);
      if (steps) tick = setInterval(() => nudge(dir), Math.max(20, (time * 1000) / steps));
      else { const ms = 50, per = ((hi - lo) * ms) / (time * 1000); tick = setInterval(() => setGain(gain() + dir * per), ms); }
    }, Math.max(0, val('holdoff') || 0) * 1000);
  };
  return {
    stop,
    onSet(name, v) {
      if (name === 'increase' || name === 'decrease') {
        if (v) press(name === 'increase' ? 1 : -1);
        else stop();
      }
      return true;
    },
    track(g) { if (steps) engine.update(`${id}.step`, stepOf(Number(g)), { internal: true }); },
  };
}

export const DSP_DRIVERS = Object.fromEntries(Object.keys(DSP_KINDS).map(kind => [`dsp-${kind}`, makeDspDriver(kind)]));
