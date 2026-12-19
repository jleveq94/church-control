// Audio (DSP) block definitions, shared by the runtime and the designer.
// Control names here must match engine/src/dsp.c (block_parse).

const GAIN = { type: 'float', min: -60, max: 12, units: 'dB', def: 0, decimals: 1 };
const METER = { type: 'float', min: -60, max: 20, units: 'dB', mode: 'r', def: -60, decimals: 1 };
const BOOL = { type: 'bool', def: false };
const n = (v, d, lo, hi) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };

export const EQ_TYPES = ['Peak', 'Low shelf', 'High shelf', 'High pass', 'Low pass'];
export const SLOPES = ['12 dB/oct', '24 dB/oct'];
export const SIG_TYPES = ['Sine', 'White noise', 'Pink noise'];

// config fields: key, label, def, min, max, hint
export const DSP_KINDS = {
  input: {
    label: 'Dante inputs', prefix: 'DanteIn',
    description: 'Audio coming in from the Dante network through Dante Virtual Soundcard (NIC 2). Gain, mute and polarity per channel, with pre-gain meters.',
    config: [{ key: 'channels', label: 'Channels', def: 8, min: 1, max: 128 }, { key: 'first', label: 'First Dante channel', def: 1, min: 1, max: 128, hint: 'DVS receive channel this block starts at' }],
  },
  output: {
    label: 'Dante outputs', prefix: 'DanteOut',
    description: 'Audio going out to the Dante network through Dante Virtual Soundcard. Gain, mute and polarity per channel, with meters.',
    config: [{ key: 'channels', label: 'Channels', def: 8, min: 1, max: 128 }, { key: 'first', label: 'First Dante channel', def: 1, min: 1, max: 128, hint: 'DVS transmit channel this block starts at' }],
  },
  channel: {
    label: 'Channel strip', prefix: 'Ch',
    description: 'A console input channel, like a dLive: trim and polarity, high-pass and low-pass filters, gate, 6-band parametric EQ, compressor, delay, fader and mute, with input and output meters. Two channels = a linked stereo strip.',
    config: [{ key: 'channels', label: 'Channels', def: 1, min: 1, max: 2, hint: '1 = mono, 2 = stereo linked' }],
  },
  gain: { label: 'Gain', prefix: 'Gain', description: 'One fader, mute and polarity for every channel passing through.', config: [{ key: 'channels', label: 'Channels', def: 1, min: 1, max: 64 }] },
  mixer: {
    label: 'Matrix mixer', prefix: 'Mixer',
    description: 'Any input to any output. Each crosspoint has an on switch and a gain; inputs and outputs have their own gain and mute.',
    config: [{ key: 'channels', label: 'Inputs', def: 8, min: 1, max: 128 }, { key: 'outputs', label: 'Outputs', def: 2, min: 1, max: 128 }],
  },
  router: { label: 'Router', prefix: 'Router', description: 'Each output picks one input (0 = none).', config: [{ key: 'channels', label: 'Inputs', def: 4, min: 1, max: 128 }, { key: 'outputs', label: 'Outputs', def: 1, min: 1, max: 128 }] },
  peq: {
    label: 'Parametric EQ', prefix: 'EQ',
    description: 'Peak, shelf, high-pass and low-pass bands (RBJ biquads). The same EQ applies to every channel in the block.',
    config: [{ key: 'channels', label: 'Channels', def: 1, min: 1, max: 64 }, { key: 'bands', label: 'Bands', def: 6, min: 1, max: 16 }],
  },
  comp: { label: 'Compressor', prefix: 'Comp', description: 'Soft-knee compressor. With more than one channel the detector is linked (stereo-safe).', config: [{ key: 'channels', label: 'Channels', def: 1, min: 1, max: 64 }] },
  gate: { label: 'Gate', prefix: 'Gate', description: 'Noise gate with hold. Closes by "range" dB below threshold.', config: [{ key: 'channels', label: 'Channels', def: 1, min: 1, max: 64 }] },
  limiter: { label: 'Limiter', prefix: 'Limiter', description: 'Peak limiter for outputs and speakers.', config: [{ key: 'channels', label: 'Channels', def: 2, min: 1, max: 64 }] },
  delay: { label: 'Delay', prefix: 'Delay', description: 'Delay for aligning fills and delay speakers.', config: [{ key: 'channels', label: 'Channels', def: 1, min: 1, max: 64 }, { key: 'maxDelay', label: 'Longest delay (ms)', def: 500, min: 1, max: 10000 }] },
  meter: { label: 'Meter', prefix: 'Meter', description: 'RMS and peak meters to put on panels.', config: [{ key: 'channels', label: 'Channels', def: 2, min: 1, max: 64 }] },
  siggen: { label: 'Signal generator', prefix: 'Tone', description: 'Sine, white or pink noise for checking lines and tuning. Starts muted.', config: [] },
  vad: {
    label: 'Voice detector', prefix: 'Voice',
    description: 'Tells speech from music, noise and tones. Its Voice output turns on while someone is talking: wire it to ducking, a "speaking" lamp, camera presets or logic. Can also pass the audio through only while there is speech.',
    config: [{ key: 'voiceOutput', label: 'Voice output', def: 0, min: 0, max: 1, hint: '1 = add an audio output that passes the input only while there is speech' }],
  },
  automix: {
    label: 'Gain-sharing automixer', prefix: 'Automix',
    description: 'For pulpit, lectern and panel mics: the mic being spoken into stays up, the others come down, and the total stays constant. Outputs 1–N are direct outs, the last output is the mix.',
    config: [{ key: 'channels', label: 'Mics', def: 4, min: 1, max: 32 }],
  },
};

// Kinds with gain faders: their Min Gain / Max Gain properties set the fader range (like Q-SYS).
export const GAIN_RANGE_KINDS = ['input', 'output', 'gain', 'mixer', 'automix', 'channel'];
export function gainRange(cfg = {}) {
  const num = (v, d) => (v === '' || v == null || !Number.isFinite(Number(v)) ? d : Math.min(20, Math.max(-100, Number(v))));
  let lo = num(cfg.minGain, -60), hi = num(cfg.maxGain, 12);
  if (lo >= hi) [lo, hi] = hi > -100 ? [hi - 1, hi] : [-100, -99];
  return { lo, hi };
}
// Gain block ramp controls: rampControls on; rampMode 'discrete' with rampSteps steps (0 = continuous).
export const rampOn = cfg => cfg?.rampControls === true || cfg?.rampControls === 'yes';
export function rampSteps(cfg) {
  if (!rampOn(cfg) || cfg.rampMode !== 'discrete') return 0;
  return Math.max(1, Math.min(100, Math.round(Number(cfg.rampSteps) || 10)));
}
// Channel names: the Input / Output Labels properties name pins and console strips.
export function pinLabel(cfg, side, i, fallback) {
  const l = (side === 'in' ? cfg?.inLabels : cfg?.outLabels)?.[i - 1];
  return l && String(l).trim() ? String(l).trim() : fallback;
}

export function dspConfig(kind, cfg = {}) {
  const out = {};
  for (const f of DSP_KINDS[kind]?.config || []) out[f.key] = n(cfg[f.key], f.def, f.min, f.max);
  return out;
}

export function dspPins(kind, cfg = {}) {
  const p = basePins(kind, cfg);
  return { ins: p.ins.map((n, i) => pinLabel(cfg, 'in', i + 1, n)), outs: p.outs.map((n, i) => pinLabel(cfg, 'out', i + 1, n)) };
}
function basePins(kind, cfg = {}) {
  const c = dspConfig(kind, cfg), ch = c.channels || 1;
  const list = (k, p) => Array.from({ length: k }, (_, i) => `${p} ${i + 1}`);
  switch (kind) {
    case 'input': return { ins: [], outs: list(ch, 'Dante in').map((_, i) => `Dante in ${c.first + i}`) };
    case 'output': return { ins: list(ch, 'Dante out').map((_, i) => `Dante out ${c.first + i}`), outs: [] };
    case 'mixer': case 'router': return { ins: list(ch, 'In'), outs: list(c.outputs, 'Out') };
    case 'meter': return { ins: list(ch, 'In'), outs: [] };
    case 'siggen': return { ins: [], outs: ['Out'] };
    case 'automix': return { ins: list(ch, 'Mic'), outs: [...list(ch, 'Direct'), 'Mix'] };
    case 'vad': return { ins: ['In'], outs: c.voiceOutput ? ['Voice'] : [] };
    default: return { ins: list(ch, 'In'), outs: list(ch, 'Out') };
  }
}

// What the engine needs to build the block.
export function dspGraphBlock(id, kind, cfg = {}) {
  const c = dspConfig(kind, cfg);
  const extra = kind === 'mixer' || kind === 'router' ? c.outputs : kind === 'peq' ? c.bands : kind === 'delay' ? c.maxDelay : kind === 'vad' ? c.voiceOutput : 0;
  return { id, kind, channels: c.channels || 1, extra, first: c.first || 1 };
}

// Controls: [name, spec]. spec.enumIndex = send the choice's index to the engine.
export function dspControls(kind, cfg = {}) {
  const c = dspConfig(kind, cfg), ch = c.channels || 1, out = [];
  const add = (name, spec, extra = {}) => out.push([name, { ...spec, ...extra }]);
  const { lo, hi } = gainRange(cfg);
  const FADER = GAIN_RANGE_KINDS.includes(kind) ? { ...GAIN, min: lo, max: hi, def: Math.min(hi, Math.max(lo, 0)) } : GAIN;
  const each = (k, fn) => { for (let i = 1; i <= k; i++) fn(i); };
  switch (kind) {
    case 'input': case 'output':
      each(ch, i => { add(`gain.${i}`, FADER); add(`mute.${i}`, BOOL); add(`invert.${i}`, BOOL); add(`meter.${i}`, METER); });
      break;
    case 'gain':
      add('gain', FADER); add('mute', BOOL); add('invert', BOOL);
      // Q-SYS "Enable Ramp Controls": Increase / Decrease buttons that ramp the gain while held.
      // These run in the Core (local), not in the audio engine.
      if (rampOn(cfg)) {
        add('increase', { type: 'bool', def: false, local: true, label: 'Increase (hold to ramp)' });
        add('decrease', { type: 'bool', def: false, local: true, label: 'Decrease (hold to ramp)' });
        add('holdoff', { type: 'float', min: 0, max: 60, units: 's', def: 0.5, decimals: 2, local: true, label: 'Hold Off' });
        add('time', { type: 'float', min: 0, max: 60, units: 's', def: 5, decimals: 2, local: true, label: 'Ramp Time' });
        if (rampSteps(cfg)) add('step', { type: 'int', min: 0, max: rampSteps(cfg), def: 0, mode: 'r', local: true, label: 'Step' });
      }
      break;
    case 'mixer':
      each(ch, i => { add(`input.${i}.gain`, FADER); add(`input.${i}.mute`, BOOL); });
      each(c.outputs, o => { add(`output.${o}.gain`, FADER); add(`output.${o}.mute`, BOOL); add(`output.${o}.level`, METER); });
      each(ch, i => each(c.outputs, o => { add(`crosspoint.${i}.${o}.on`, BOOL); add(`crosspoint.${i}.${o}.gain`, GAIN); }));
      break;
    case 'router': each(c.outputs, o => add(`select.${o}`, { type: 'int', min: 0, max: ch, def: 0, label: `Output ${o} source` })); break;
    case 'peq': {
      add('bypass', BOOL);
      const freqs = [100, 250, 1000, 4000, 8000, 12000];
      each(c.bands, b => {
        const edge = c.bands >= 3 && (b === 1 || b === c.bands);
        add(`band.${b}.type`, { type: 'enum', choices: EQ_TYPES, def: edge ? (b === 1 ? 'Low shelf' : 'High shelf') : 'Peak', enumIndex: true });
        add(`band.${b}.frequency`, { type: 'float', min: 20, max: 20000, units: 'Hz', def: freqs[(b - 1) % 6], decimals: 0, taper: 'log' });
        add(`band.${b}.gain`, { type: 'float', min: -18, max: 18, units: 'dB', def: 0, decimals: 1 });
        add(`band.${b}.q`, { type: 'float', min: 0.1, max: 20, def: 1, decimals: 2, taper: 'log' });
        add(`band.${b}.bypass`, BOOL);
      });
      break;
    }
    case 'channel': {
      const sw = (name, def) => add(name, { type: 'bool', def });
      add('trim', { type: 'float', min: -24, max: 24, units: 'dB', def: 0, decimals: 1 });
      sw('polarity', false);
      sw('hpf.bypass', true); add('hpf.frequency', { type: 'float', min: 20, max: 2000, units: 'Hz', def: 80, decimals: 0, taper: 'log' });
      add('hpf.slope', { type: 'enum', choices: SLOPES, def: '12 dB/oct', enumIndex: true });
      sw('lpf.bypass', true); add('lpf.frequency', { type: 'float', min: 1000, max: 20000, units: 'Hz', def: 18000, decimals: 0, taper: 'log' });
      add('lpf.slope', { type: 'enum', choices: SLOPES, def: '12 dB/oct', enumIndex: true });
      sw('gate.bypass', true);
      add('gate.threshold', { type: 'float', min: -80, max: 0, units: 'dB', def: -50, decimals: 1 });
      add('gate.range', { type: 'float', min: 0, max: 80, units: 'dB', def: 60, decimals: 0 });
      add('gate.attack', { type: 'float', min: 0.1, max: 100, units: 'ms', def: 1, decimals: 1, taper: 'log' });
      add('gate.hold', { type: 'float', min: 0, max: 2000, units: 'ms', def: 50, decimals: 0 });
      add('gate.release', { type: 'float', min: 5, max: 4000, units: 'ms', def: 150, decimals: 0, taper: 'log' });
      add('gate.open', { type: 'bool', mode: 'r', def: false, onText: 'Open', offText: 'Closed' });
      sw('eq.bypass', false);
      const types = ['Low shelf', 'Peak', 'Peak', 'Peak', 'Peak', 'High shelf'], freqs = [100, 250, 800, 2500, 6000, 12000];
      each(6, b => {
        add(`band.${b}.type`, { type: 'enum', choices: EQ_TYPES, def: types[b - 1], enumIndex: true });
        add(`band.${b}.frequency`, { type: 'float', min: 20, max: 20000, units: 'Hz', def: freqs[b - 1], decimals: 0, taper: 'log' });
        add(`band.${b}.gain`, { type: 'float', min: -18, max: 18, units: 'dB', def: 0, decimals: 1 });
        add(`band.${b}.q`, { type: 'float', min: 0.1, max: 20, def: 0.9, decimals: 2, taper: 'log' });
        add(`band.${b}.bypass`, BOOL);
      });
      sw('comp.bypass', true);
      add('comp.threshold', { type: 'float', min: -60, max: 0, units: 'dB', def: -20, decimals: 1 });
      add('comp.ratio', { type: 'float', min: 1, max: 20, units: ':1', def: 3, decimals: 1, taper: 'log' });
      add('comp.attack', { type: 'float', min: 0.1, max: 300, units: 'ms', def: 10, decimals: 1, taper: 'log' });
      add('comp.release', { type: 'float', min: 5, max: 2000, units: 'ms', def: 120, decimals: 0, taper: 'log' });
      add('comp.knee', { type: 'float', min: 0, max: 18, units: 'dB', def: 6, decimals: 1 });
      add('comp.makeup', { type: 'float', min: 0, max: 24, units: 'dB', def: 0, decimals: 1 });
      add('comp.gr', { type: 'float', min: 0, max: 30, units: 'dB', mode: 'r', def: 0, decimals: 1, label: 'Gain reduction' });
      sw('delay.bypass', true); add('delay.ms', { type: 'float', min: 0, max: 500, units: 'ms', def: 0, decimals: 2 });
      add('gain', FADER); sw('mute', false);
      add('meter.in', METER, { label: 'Input meter' }); add('meter.out', METER, { label: 'Output meter' });
      break;
    }
    case 'comp':
      add('threshold', { type: 'float', min: -60, max: 0, units: 'dB', def: -20, decimals: 1 });
      add('ratio', { type: 'float', min: 1, max: 20, units: ':1', def: 4, decimals: 1 });
      add('attack', { type: 'float', min: 0, max: 200, units: 'ms', def: 5, decimals: 1 });
      add('release', { type: 'float', min: 5, max: 2000, units: 'ms', def: 100, decimals: 0, taper: 'log' });
      add('knee', { type: 'float', min: 0, max: 18, units: 'dB', def: 6, decimals: 1 });
      add('makeup', { type: 'float', min: 0, max: 24, units: 'dB', def: 0, decimals: 1 });
      add('bypass', BOOL);
      add('gr', { type: 'float', min: 0, max: 30, units: 'dB', mode: 'r', def: 0, decimals: 1, label: 'Gain reduction' });
      break;
    case 'gate':
      add('threshold', { type: 'float', min: -80, max: 0, units: 'dB', def: -50, decimals: 1 });
      add('range', { type: 'float', min: 0, max: 80, units: 'dB', def: 60, decimals: 0 });
      add('attack', { type: 'float', min: 0, max: 100, units: 'ms', def: 1, decimals: 1 });
      add('hold', { type: 'float', min: 0, max: 2000, units: 'ms', def: 50, decimals: 0 });
      add('release', { type: 'float', min: 5, max: 4000, units: 'ms', def: 150, decimals: 0 });
      add('bypass', BOOL);
      add('open', { type: 'bool', mode: 'r', def: false, onText: 'Open', offText: 'Closed' });
      break;
    case 'limiter':
      add('threshold', { type: 'float', min: -30, max: 0, units: 'dB', def: -1, decimals: 1 });
      add('release', { type: 'float', min: 5, max: 2000, units: 'ms', def: 50, decimals: 0 });
      add('bypass', BOOL);
      add('gr', { type: 'float', min: 0, max: 30, units: 'dB', mode: 'r', def: 0, decimals: 1, label: 'Gain reduction' });
      break;
    case 'delay':
      add('delay', { type: 'float', min: 0, max: c.maxDelay, units: 'ms', def: 0, decimals: 2 });
      add('bypass', BOOL);
      break;
    case 'meter': each(ch, i => { add(`meter.${i}`, METER, { label: `RMS ${i}` }); add(`peak.${i}`, METER, { label: `Peak ${i}` }); }); break;
    case 'siggen':
      add('type', { type: 'enum', choices: SIG_TYPES, def: 'Sine', enumIndex: true });
      add('frequency', { type: 'float', min: 20, max: 20000, units: 'Hz', def: 1000, decimals: 0, taper: 'log' });
      add('level', { type: 'float', min: -60, max: 0, units: 'dB', def: -20, decimals: 1 });
      add('mute', { type: 'bool', def: true });
      break;
    case 'vad':
      add('threshold', { type: 'float', min: 0, max: 100, units: '%', def: 50, decimals: 0, label: 'Threshold' });
      add('hold', { type: 'float', min: 0, max: 5000, units: 'ms', def: 400, decimals: 0, label: 'Hold' });
      add('min_level', { type: 'float', min: -100, max: 0, units: 'dB', def: -60, decimals: 1, label: 'Minimum level' });
      if (c.voiceOutput) add('lookahead', { type: 'float', min: 0, max: 500, units: 'ms', def: 50, decimals: 0, label: 'Look-ahead' });
      add('voice', { type: 'bool', mode: 'r', def: false, onText: 'Speech', offText: 'Quiet', label: 'Voice' });
      add('confidence', { type: 'float', min: 0, max: 100, units: '%', mode: 'r', def: 0, decimals: 0, label: 'Confidence' });
      add('noise_floor', { type: 'float', min: -100, max: 0, units: 'dB', mode: 'r', def: -100, decimals: 1, label: 'Noise floor' });
      break;
    case 'automix':
      each(ch, i => { add(`channel.${i}.gain`, FADER); add(`channel.${i}.mute`, BOOL); add(`channel.${i}.gr`, { type: 'float', min: 0, max: 60, units: 'dB', mode: 'r', def: 0, decimals: 1, label: `Mic ${i} reduction` }); });
      add('gain', FADER); add('mute', BOOL);
      break;
  }
  return out;
}

// Value the engine expects for a control.
export function engineValue(spec, value) {
  if (spec.type === 'bool' || spec.type === 'trigger') return value ? 1 : 0;
  if (spec.enumIndex) { const i = (spec.choices || []).indexOf(value); return i < 0 ? 0 : i; }
  return Number(value) || 0;
}
