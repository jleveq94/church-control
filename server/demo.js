// Starter design loaded on first run so there is something to test with no hardware attached.
const W = (from, fromPin, to, toPin) => ({ from, fromPin, to, toPin });
// A typical speech/vocal channel: high-pass in, gentle compression in, gate out.
function strip(id, extra) {
  const v = { 'hpf.bypass': false, 'hpf.frequency': 80, 'comp.bypass': false, 'comp.threshold': -18, 'comp.ratio': 3, 'comp.attack': 8, 'comp.release': 150, ...extra };
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [`${id}.${k}`, x]));
}
// Mains get everything but the stereo playback goes L/R; the lobby gets speech only; the stream gets everything.
function xpoints() {
  const v = {};
  for (let i = 1; i <= 8; i++) {
    const left = i !== 7, right = i !== 6;
    if (left) v[`Main.crosspoint.${i}.1.on`] = true;
    if (right) v[`Main.crosspoint.${i}.2.on`] = true;
    v[`Main.crosspoint.${i}.4.on`] = true;
  }
  v['Main.crosspoint.1.3.on'] = true;
  return v;
}

export function demoDesign({ emulate = false } = {}) {
  const mixer = [];
  for (let i = 1; i <= 8; i++) mixer.push({ name: `gain.${i}`, type: 'float', min: -60, max: 12, units: 'dB', default: 0 }, { name: `mute.${i}`, type: 'bool' });
  mixer.push({ name: 'master', type: 'float', min: -60, max: 12, units: 'dB', default: -10 }, { name: 'master_mute', type: 'bool' });

  // Real audio: Dante in -> speech chain (automixer, EQ, compressor) + band/playback -> matrix -> mains processing -> Dante out
  const strips = [
    ['Speech', 1, 'DanteIn.meter.1'], ['Wireless 1', 2, 'DanteIn.meter.3'], ['Wireless 2', 3, 'DanteIn.meter.4'],
    ['Wireless 3', 4, 'DanteIn.meter.5'], ['Wireless 4', 5, 'DanteIn.meter.6'], ['Playback', 6, 'DanteIn.meter.7'],
  ];
  const audio = [];
  strips.forEach(([n, ch, meter], i) => {
    const x = 40 + i * 150;
    audio.push(
      { id: `lbl${i}`, type: 'label', x, y: 96, w: 136, h: 40, label: n, style: { fontSize: 18 } },
      { id: `fd${i}`, type: 'fader', x: x + 16, y: 144, w: 72, h: 440, bind: `Main.input.${ch}.gain`, style: {} },
      { id: `mt${i}`, type: 'meter', x: x + 100, y: 144, w: 20, h: 440, bind: meter, style: {} },
      { id: `mu${i}`, type: 'button', x, y: 600, w: 136, h: 72, label: 'Mute', mode: 'toggle', bind: `Main.input.${ch}.mute`, style: { onColor: '#d64545' } },
    );
  });
  audio.push(
    { id: 'lblM', type: 'label', x: 952, y: 96, w: 136, h: 40, label: 'Main', style: { fontSize: 18 } },
    { id: 'fdM', type: 'fader', x: 968, y: 144, w: 72, h: 440, bind: 'MainLevel.gain', style: { onColor: '#e0b040' } },
    { id: 'mtL', type: 'meter', x: 1048, y: 144, w: 16, h: 440, bind: 'DanteOut.meter.1', style: {} },
    { id: 'mtR', type: 'meter', x: 1068, y: 144, w: 16, h: 440, bind: 'DanteOut.meter.2', style: {} },
    { id: 'muM', type: 'button', x: 952, y: 600, w: 136, h: 72, label: 'Mute', mode: 'toggle', bind: 'MainLevel.mute', style: { onColor: '#d64545' } },
    { id: 'lblT', type: 'label', x: 1104, y: 96, w: 136, h: 40, label: 'Tone', style: { fontSize: 18 } },
    { id: 'tone', type: 'button', x: 1104, y: 144, w: 136, h: 96, label: 'Pink noise', mode: 'toggle', bind: 'Tone.mute', invert: true, style: { onColor: '#e0b040' } },
    { id: 'lblG', type: 'label', x: 1104, y: 264, w: 136, h: 32, label: 'Speech comp', style: { fontSize: 14 } },
    { id: 'gr', type: 'meter', x: 1160, y: 304, w: 24, h: 280, bind: 'SpeechComp.gr', style: { onColor: '#e0b040' } },
  );
  // nav buttons along the top right; Emulate mode adds a Power page
  const navPages = emulate ? ['Home', 'Audio', 'Power', 'System'] : ['Home', 'Audio', 'System'];
  const nw = emulate ? 100 : 136, ns = emulate ? 108 : 152;
  const nav = (y) => navPages.map((pg, i) => ({ id: `n${pg[0].toLowerCase()}${pg[1]}${y}`, type: 'nav', x: 40 + i * ns + (emulate ? 16 : 0), y, w: nw, h: 56, label: pg, page: pg, style: {} }));

  const design = {
    name: 'Faith Church (demo)',
    version: 1,
    components: [
      { id: 'Stage', type: 'custom', label: 'Test mixer (virtual)', access: 'external', config: { controls: mixer } },
      { id: 'Lights', type: 'custom', label: 'Room lights (virtual)', access: 'external', config: { controls: [
        { name: 'house', type: 'float', min: 0, max: 100, units: '%', default: 100 },
        { name: 'stage', type: 'float', min: 0, max: 100, units: '%', default: 0 },
        { name: 'service_start', type: 'trigger' },
      ] } },
      { id: 'Scenes', type: 'snapshot-bank', label: 'Service scenes', access: 'external', config: { count: 4, ramp: 2, mode: 'normal', members: ['Stage', 'Lights.house', 'Lights.stage', 'MainLevel.gain', 'Speech'] } },
      { id: 'Latch', type: 'logic', label: 'Projector latch', config: { kind: 'flipflop' } },
      { id: 'DanteIn', type: 'dsp-input', label: 'From Dante (DVS rx 1-8)', access: 'external', config: { channels: 8, first: 1 } },
      { id: 'Pulpit', type: 'dsp-channel', label: 'Pulpit mic', access: 'external', config: { channels: 1 } },
      { id: 'Lectern', type: 'dsp-channel', label: 'Lectern mic', access: 'external', config: { channels: 1 } },
      { id: 'Wireless1', type: 'dsp-channel', label: 'Handheld 1', access: 'external', config: { channels: 1 } },
      { id: 'Wireless2', type: 'dsp-channel', label: 'Handheld 2', access: 'external', config: { channels: 1 } },
      { id: 'Wireless3', type: 'dsp-channel', label: 'Headset 1', access: 'external', config: { channels: 1 } },
      { id: 'Wireless4', type: 'dsp-channel', label: 'Headset 2', access: 'external', config: { channels: 1 } },
      { id: 'Speech', type: 'dsp-automix', label: 'Pulpit + lectern automixer', access: 'external', config: { channels: 2 } },
      { id: 'SpeechEQ', type: 'dsp-peq', label: 'Speech EQ', access: 'external', config: { channels: 1, bands: 4 } },
      { id: 'SpeechComp', type: 'dsp-comp', label: 'Speech compressor', access: 'external', config: { channels: 1 } },
      { id: 'Tone', type: 'dsp-siggen', label: 'Test tone', access: 'external', config: {} },
      { id: 'Main', type: 'dsp-mixer', label: 'Main matrix', access: 'external', config: { channels: 8, outputs: 4 } },
      { id: 'MainLevel', type: 'dsp-gain', label: 'Main level', access: 'external', config: { channels: 2 } },
      { id: 'MainEQ', type: 'dsp-peq', label: 'Main speaker EQ', access: 'external', config: { channels: 2, bands: 6 } },
      { id: 'MainLimit', type: 'dsp-limiter', label: 'Main limiter', access: 'external', config: { channels: 2 } },
      { id: 'LobbyDelay', type: 'dsp-delay', label: 'Lobby delay', access: 'external', config: { channels: 1, maxDelay: 500 } },
      { id: 'DanteOut', type: 'dsp-output', label: 'To Dante (DVS tx 1-4)', access: 'external', config: { channels: 4, first: 1 } },
    ],
    audioWires: [
      W('DanteIn', 1, 'Pulpit', 1), W('DanteIn', 2, 'Lectern', 1), W('Pulpit', 1, 'Speech', 1), W('Lectern', 1, 'Speech', 2),
      W('Speech', 3, 'SpeechEQ', 1), W('SpeechEQ', 1, 'SpeechComp', 1), W('SpeechComp', 1, 'Main', 1),
      W('DanteIn', 3, 'Wireless1', 1), W('DanteIn', 4, 'Wireless2', 1), W('DanteIn', 5, 'Wireless3', 1), W('DanteIn', 6, 'Wireless4', 1),
      W('Wireless1', 1, 'Main', 2), W('Wireless2', 1, 'Main', 3), W('Wireless3', 1, 'Main', 4), W('Wireless4', 1, 'Main', 5), W('DanteIn', 7, 'Main', 6), W('DanteIn', 8, 'Main', 7), W('Tone', 1, 'Main', 8),
      W('Main', 1, 'MainLevel', 1), W('Main', 2, 'MainLevel', 2), W('MainLevel', 1, 'MainEQ', 1), W('MainLevel', 2, 'MainEQ', 2),
      W('MainEQ', 1, 'MainLimit', 1), W('MainEQ', 2, 'MainLimit', 2), W('MainLimit', 1, 'DanteOut', 1), W('MainLimit', 2, 'DanteOut', 2),
      W('Main', 3, 'LobbyDelay', 1), W('LobbyDelay', 1, 'DanteOut', 3), W('Main', 4, 'DanteOut', 4),
    ],
    // Starting values (used until someone changes them; live values win after that).
    values: {
      'SpeechEQ.band.1.type': 'High pass', 'SpeechEQ.band.1.frequency': 100, 'SpeechEQ.band.1.q': 0.707,
      'SpeechEQ.band.3.frequency': 3000, 'SpeechEQ.band.3.gain': 2, 'SpeechEQ.band.3.q': 1.2,
      'SpeechComp.threshold': -24, 'SpeechComp.ratio': 3,
      'MainEQ.band.1.type': 'High pass', 'MainEQ.band.1.frequency': 40, 'MainEQ.band.1.q': 0.707,
      'MainLevel.gain': -10, 'LobbyDelay.delay': 18, 'Tone.type': 'Pink noise', 'Tone.level': -30,
      ...strip('Pulpit', { 'hpf.frequency': 100, 'hpf.slope': '24 dB/oct', 'band.2.gain': -2, 'band.2.frequency': 300, 'band.4.gain': 2.5, 'band.4.frequency': 3200, 'band.4.q': 1.2 }),
      ...strip('Lectern', { 'hpf.frequency': 100, 'hpf.slope': '24 dB/oct', 'band.4.gain': 2, 'band.4.frequency': 3000 }),
      ...strip('Wireless1', {}), ...strip('Wireless2', {}), ...strip('Wireless3', { 'hpf.frequency': 120 }), ...strip('Wireless4', { 'hpf.frequency': 120 }),
      ...xpoints(),
    },
    wires: [
      { from: 'Lights.service_start', to: 'Scenes.load.2' },
    ],
    panels: [{
      id: 'sanctuary', name: 'Sanctuary booth', width: 1280, height: 800, background: '#0d0f13',
      pages: [
        { id: 'home', name: 'Home', elements: [
          { id: 't1', type: 'label', x: 40, y: 24, w: 600, h: 56, label: 'Sanctuary', style: { fontSize: 34, align: 'left' } },
          ...nav(24).map(e => ({ ...e, x: e.x + 784 })),
          { id: 's1', type: 'snapshot', x: 40, y: 120, w: 280, h: 120, label: 'Walk-in', bank: 'Scenes', index: 1, allowSave: true, style: { fontSize: 24 } },
          { id: 's2', type: 'snapshot', x: 344, y: 120, w: 280, h: 120, label: 'Service', bank: 'Scenes', index: 2, allowSave: true, style: { fontSize: 24 } },
          { id: 's3', type: 'snapshot', x: 648, y: 120, w: 280, h: 120, label: 'Message', bank: 'Scenes', index: 3, allowSave: true, style: { fontSize: 24 } },
          { id: 's4', type: 'snapshot', x: 952, y: 120, w: 280, h: 120, label: 'Post-service', bank: 'Scenes', index: 4, allowSave: true, style: { fontSize: 24 } },
          { id: 'l1', type: 'label', x: 40, y: 280, w: 280, h: 40, label: 'House lights', style: { align: 'left' } },
          { id: 'f1', type: 'fader', x: 40, y: 328, w: 600, h: 80, bind: 'Lights.house', orientation: 'horizontal', style: { onColor: '#e0b040' } },
          { id: 'l2', type: 'label', x: 40, y: 432, w: 280, h: 40, label: 'Stage wash', style: { align: 'left' } },
          { id: 'f2', type: 'fader', x: 40, y: 480, w: 600, h: 80, bind: 'Lights.stage', orientation: 'horizontal', style: { onColor: '#e0b040' } },
          { id: 'l3', type: 'label', x: 696, y: 280, w: 280, h: 40, label: 'Main level', style: { align: 'left' } },
          { id: 'f3', type: 'fader', x: 696, y: 328, w: 536, h: 80, bind: 'MainLevel.gain', orientation: 'horizontal', style: {} },
          { id: 'b1', type: 'button', x: 696, y: 432, w: 260, h: 128, label: 'Mute all', mode: 'toggle', bind: 'MainLevel.mute', style: { onColor: '#d64545', fontSize: 24 } },
          { id: 'b2', type: 'button', x: 972, y: 432, w: 260, h: 128, label: 'Projector', mode: 'trigger', bind: 'Latch.toggle', style: { fontSize: 24 } },
          { id: 'led', type: 'led', x: 1188, y: 444, w: 32, h: 32, bind: 'Latch.out', style: { onColor: '#1f9d55' } },
          { id: 'v1', type: 'value', x: 696, y: 600, w: 536, h: 56, label: 'Main:', bind: 'MainLevel.gain', style: {} },
          { id: 'go', type: 'button', x: 40, y: 600, w: 600, h: 80, label: 'Start service', mode: 'trigger', bind: 'Lights.service_start', style: { fontSize: 24, onColor: '#1f9d55' } },
        ] },
        { id: 'audio', name: 'Audio', elements: [
          { id: 't2', type: 'label', x: 40, y: 24, w: 600, h: 56, label: 'Audio', style: { fontSize: 34, align: 'left' } },
          ...nav(24).map(e => ({ ...e, x: e.x + 784, id: e.id + 'a' })),
          ...audio,
        ] },
        { id: 'system', name: 'System', elements: [
          { id: 't3', type: 'label', x: 40, y: 24, w: 600, h: 56, label: 'System', style: { fontSize: 34, align: 'left' } },
          { id: 'okled', type: 'led', x: 240, y: 36, w: 32, h: 32, bind: 'Core.ok', style: { onColor: '#1f9d55', offColor: '#d64545' } },
          ...nav(24).map(e => ({ ...e, x: e.x + 784, id: e.id + 's' })),
          { id: 'sy0', type: 'value', x: 40, y: 120, w: 560, h: 72, label: 'Status:', bind: 'Core.status', style: {} },
          { id: 'sy1', type: 'value', x: 40, y: 216, w: 560, h: 72, label: 'Core name:', bind: 'Core.name', style: {} },
          { id: 'sy2', type: 'value', x: 40, y: 312, w: 560, h: 72, label: 'Running design:', bind: 'Core.design', style: {} },
          { id: 'sy3', type: 'value', x: 40, y: 408, w: 560, h: 72, label: 'Uptime:', bind: 'Core.uptime', style: {} },
          { id: 'sy4', type: 'value', x: 40, y: 504, w: 560, h: 72, label: 'CPU:', bind: 'Core.cpu', style: {} },
          { id: 'sy5', type: 'value', x: 640, y: 120, w: 560, h: 72, label: 'Memory:', bind: 'Core.memory', style: {} },
          { id: 'sy6', type: 'value', x: 640, y: 216, w: 560, h: 72, label: 'Control port (NIC 1):', bind: 'Core.nic1', style: {} },
          { id: 'sy7', type: 'value', x: 640, y: 312, w: 560, h: 72, label: 'Dante port (NIC 2):', bind: 'Core.nic2', style: {} },
          { id: 'sy8', type: 'value', x: 640, y: 408, w: 560, h: 72, label: 'Panels connected:', bind: 'Core.panels', style: {} },
          { id: 'sy9', type: 'value', x: 640, y: 504, w: 560, h: 72, label: 'Devices offline:', bind: 'Core.devices_offline', style: {} },
        ] },
      ],
    }],
    stations: [{ id: 'Booth', name: 'Booth iPad', panelId: 'sanctuary', pin: '', idleSeconds: 0, idlePage: '' }],
  };
  if (emulate) addEmulateExtras(design, nav);
  return design;
}

// Emulate mode: devices with simulators, so there is something real-feeling to switch and sequence.
function addEmulateExtras(d, nav) {
  d.name = 'Faith Church (emulator demo)';
  d.components.push(
    { id: 'Power', type: 'globalcache', label: 'Stage + amp power', access: 'external', config: { host: '192.168.51.60', port: 4998, model: 'itach-ip2cc', pollSeconds: 5, sequenceStep: 2, restoreOnReconnect: true,
      relays: [{ label: 'Stage power strip', sequence: true, pulseMs: 500 }, { label: 'Amp rack', sequence: true, pulseMs: 500 }, { label: 'Projector screen', sequence: false, pulseMs: 400 }], irCommands: [], serialCommands: [] } },
    { id: 'Rack', type: 'block:snapav-wattbox-ip', label: 'Booth rack WattBox', access: 'external', config: { host: '192.168.51.61', port: 23, username: 'wattbox', password: 'wattbox', outlets: 8, resetDelay: 5 } },
    { id: 'Switcher', type: 'block:extron-sis-switcher', label: 'Video matrix', access: 'external', config: { host: '192.168.51.62', port: 23, inputs: 8, outputs: 4, password: '' } },
    { id: 'Projector', type: 'block:pjlink-projector', label: 'Sanctuary projector', access: 'external', config: { host: '192.168.51.63', port: 4352, password: '', pollSeconds: 5 } },
  );
  const big = (id, x, y, label, bind, extra = {}) => ({ id, type: 'button', x, y, w: 260, h: 120, label, mode: 'trigger', bind, style: { fontSize: 24, ...extra.style }, ...extra });
  const tile = (id, x, y, label, bind) => ({ id, type: 'button', x, y, w: 200, h: 90, label, mode: 'toggle', bind, style: { onColor: '#c9a227', fontSize: 18 } });
  const vlabel = (id, x, y, w, label, bind) => ({ id, type: 'value', x, y, w, h: 56, label, bind, style: {} });
  d.panels[0].pages.splice(2, 0, { id: 'power', name: 'Power', elements: [
    { id: 'pt', type: 'label', x: 40, y: 24, w: 400, h: 56, label: 'Power', style: { fontSize: 34, align: 'left' } },
    ...nav(24).map(e => ({ ...e, x: e.x + 784, id: e.id + 'p' })),
    big('pon', 40, 110, 'System ON', 'Power.sequence.on', { style: { onColor: '#1f9d55' } }),
    big('poff', 320, 110, 'System OFF', 'Power.sequence.off', { style: { onColor: '#d64545' } }),
    vlabel('pst', 600, 110, 400, 'State:', 'Power.sequence.state'),
    tile('r1', 40, 260, 'Stage power', 'Power.relay.1'), tile('r2', 256, 260, 'Amp rack', 'Power.relay.2'), tile('r3', 472, 260, 'Screen', 'Power.relay.3'),
    { id: 'wbl', type: 'label', x: 40, y: 380, w: 600, h: 40, label: 'Booth rack (WattBox)', style: { fontSize: 18, align: 'left' } },
    ...Array.from({ length: 8 }, (_, i) => ({ id: `o${i + 1}`, type: 'button', x: 40 + i * 150, y: 428, w: 136, h: 80, label: `Outlet ${i + 1}`, mode: 'toggle', bind: `Rack.outlet.${i + 1}`, style: { onColor: '#c9a227' } })),
    vlabel('wbv', 40, 528, 360, 'Rack load:', 'Rack.watts'),
    { id: 'pjl', type: 'label', x: 40, y: 612, w: 600, h: 40, label: 'Projector', style: { fontSize: 18, align: 'left' } },
    { id: 'pjp', type: 'button', x: 40, y: 660, w: 200, h: 90, label: 'Projector power', mode: 'toggle', bind: 'Projector.power', style: { onColor: '#1f9d55' } },
    { id: 'pjm', type: 'button', x: 256, y: 660, w: 200, h: 90, label: 'Blank screen', mode: 'toggle', bind: 'Projector.av_mute', style: { onColor: '#d64545' } },
    vlabel('pjs', 472, 676, 360, 'State:', 'Projector.power_state'),
  ] });
}
