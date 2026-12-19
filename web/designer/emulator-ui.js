// Emulator tab (Emulate mode only): what each simulated Dante input plays, listening on this computer,
// simulated devices, and how to open the panels from an iPad. Also: export/import a design file.

export async function renderEmulator(main, api) {
  const { h } = api;
  const pad = h('div', { class: 'pad', style: { maxWidth: '1100px' } });
  main.append(h('div', { class: 'col fill', style: { overflow: 'auto' } }, pad));
  const add = (...k) => pad.append(...k.filter(x => x != null && x !== false));
  const [st, ifs] = await Promise.all([fetch('/api/emulator').then(r => r.json()), fetch('/api/interfaces').then(r => r.json()).catch(() => [])]);
  const put = body => fetch('/api/emulator', { method: 'PUT', body: JSON.stringify(body) });

  add(h('div', { class: 'emu-hero' },
    h('div', {}, h('h2', { style: { margin: 0 } }, 'Emulate mode'),
      h('div', { class: 'muted' }, 'This design is running on this computer, not a Mac mini. Dante inputs play simulated sources, and devices are simulated units that answer like the real thing. Change anything and press Save to Core & Run, the same as on the real system.'))));

  // ---- listen ----
  const lvl = h('input', { type: 'range', min: -60, max: 0, step: 1, value: st.monitor <= -99 ? -20 : st.monitor, style: { width: '260px' } });
  const lvlText = h('span', { class: 'muted', style: { minWidth: '60px' } });
  let on = st.monitor > -99;
  const btn = h('button', { class: on ? 'primary' : '' });
  const paint = () => { btn.textContent = on ? '🔊 Listening: click to mute' : '🔇 Muted: click to listen'; btn.className = on ? 'primary' : ''; lvlText.textContent = `${lvl.value} dB`; };
  btn.onclick = () => { on = !on; put({ monitor: on ? Number(lvl.value) : -100 }); paint(); };
  lvl.oninput = () => { paint(); if (on) put({ monitor: Number(lvl.value) }); };
  paint();
  add(h('h3', {}, 'Listen on this computer'),
    st.audio?.silent
      ? h('div', { class: 'note' }, 'No speaker output was found on this computer, so the audio is processed silently. Meters, EQ, compressors and the automixer all still work.')
      : h('div', {}, h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center' } }, btn, lvl, lvlText),
        h('div', { class: 'muted', style: { marginTop: '6px', fontSize: '13px' } }, 'Plays Dante out 1 and 2 (the main left/right in the demo) through this computer\'s speakers or headphones. It always starts muted.')),
    st.audio?.state !== 'running' ? h('div', { class: 'note', style: { marginTop: '8px' } }, `Audio engine: ${st.audio?.text || 'not running'}. ${st.audio?.state === 'not-built' ? 'On a Mac: run  xcode-select --install  once, then  npm run build-audio , then restart the emulator.' : ''}`) : null);

  // ---- simulated Dante inputs ----
  // which panel meter shows each Dante input (from the Dante input blocks in the design)
  const meterFor = ch => {
    for (const c of api.design().components) if (c.type === 'dsp-input') { const f = Number(c.config?.first) || 1, n = Number(c.config?.channels) || 0; if (ch >= f && ch < f + n) return { addr: `${c.id}.meter.${ch - f + 1}`, block: c.id }; }
    return null;
  };
  const shown = Math.min(st.inputs || 64, 16);
  const t = h('table', { class: 't' }, h('tr', {}, h('th', { style: { width: '70px' } }, 'Dante in'), h('th', {}, 'Plays'), h('th', { style: { width: '220px' } }, 'Level'), h('th', { style: { width: '170px' } }, 'Meter'), h('th', {}, 'Feeds')));
  for (let ch = 1; ch <= shown; ch++) {
    const cur = st.sources.find(s => s.ch === ch) || { ch, type: 0, level: -18 };
    const sel = h('select', { onchange: () => put({ sources: [{ ch, type: Number(sel.value), level: Number(lv.value) }] }) }, st.names.map((n, i) => h('option', { value: i, selected: i === cur.type }, n)));
    const lvText = h('span', { class: 'muted', style: { marginLeft: '6px' } }, `${cur.level} dB`);
    const lv = h('input', { type: 'range', min: -50, max: 0, value: cur.level, style: { width: '140px' }, oninput: () => { lvText.textContent = `${lv.value} dB`; }, onchange: () => put({ sources: [{ ch, type: Number(sel.value), level: Number(lv.value) }] }) });
    const m = meterFor(ch);
    const fill = h('div', { class: 'emu-mfill' });
    const bar = h('div', { class: 'emu-meter' }, fill);
    if (m) { bar.dataset.livein = m.addr; bar.cc_set = pl => { fill.style.width = `${Math.max(0, Math.min(1, (Number(pl.v) + 60) / 80)) * 100}%`; }; }
    const feeds = api.design().audioWires.filter(w => m && w.from === m.block && Number(w.fromPin) === ch - ((api.design().components.find(c => c.id === m.block)?.config?.first) || 1) + 1).map(w => w.to);
    t.append(h('tr', {}, h('td', {}, String(ch)), h('td', {}, sel), h('td', {}, lv, lvText), h('td', {}, m ? bar : h('span', { class: 'muted' }, 'not in design')), h('td', { class: 'muted' }, feeds.join(', ') || '—')));
  }
  add(h('h3', {}, 'Simulated Dante inputs'),
    h('div', { class: 'muted', style: { marginBottom: '6px', fontSize: '13px' } }, 'Talkers 1–3 take turns like a service (one speaks at a time, so the automixer has something to do). Music is a looping worship progression; kick and bass follow it. Mic channels carry quiet room noise so gates have something to close on.'),
    t, (st.inputs || 64) > 16 ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } }, `Inputs 17–${st.inputs} are silent.`) : null);

  // ---- devices ----
  add(h('h3', {}, 'Simulated devices'));
  if (!st.devices.length) pad.append(h('div', { class: 'muted' }, 'No network devices in this design.'));
  else {
    const dt = h('table', { class: 't' }, h('tr', {}, h('th', {}, 'Device'), h('th', {}, 'How it\'s emulated'), h('th', {}, 'Status')));
    for (const d of st.devices) dt.append(h('tr', {}, h('td', {}, h('strong', {}, d.id), d.label ? h('span', { class: 'muted' }, ` · ${d.label}`) : null),
      h('td', {}, d.mode === 'simulated' ? 'Simulated unit: answers like the real product' : 'Held: controls keep their values, nothing answers'),
      h('td', { class: 'muted' }, d.status?.text || '')));
    add(dt, h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } }, 'Built-in simulators: Global Caché (all models), WattBox, Extron SIS, Shelly and PJLink. Other products are held.'));
  }

  // ---- panels from an iPad ----
  const port = location.port ? `:${location.port}` : '';
  const urls = (ifs || []).filter(i => i.address && !i.address.startsWith('169.254')).map(i => `http://${i.address}${port}/p/Booth`);
  add(h('h3', {}, 'Try the touch panel'),
    h('div', {}, 'On this computer: ', h('a', { href: '/p/Booth', target: '_blank' }, `${location.origin}/p/Booth`)),
    urls.length ? h('div', { style: { marginTop: '4px' } }, 'From an iPad or phone on the same Wi-Fi: ', ...urls.map(u => h('div', {}, h('code', {}, u)))) : null,
    h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } }, 'If the iPad can\'t connect, allow incoming connections for Node in the Mac\'s firewall (System Settings → Network → Firewall).'));

  add(h('h3', {}, 'Moving a design to the Mac mini'), designFileButtons(api),
    h('div', { class: 'muted', style: { fontSize: '13px', marginTop: '6px' } }, 'Export the design here, then Import it in the designer on the Mac mini (Settings tab). Device IP addresses come along with it, so set them for the real gear before deploying there.'));
}

// Export / import a whole design as a file (used here and on the Settings tab).
export function designFileButtons(api) {
  const { h } = api;
  const exp = h('button', { onclick: async () => {
    const d = await fetch('/api/design').then(r => r.json());
    const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(d.name || 'design').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'design'}.ccdesign.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  } }, 'Export design file');
  const imp = h('button', { onclick: () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,.ccdesign';
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      let d; try { d = JSON.parse(await f.text()); } catch { api.toast('That file isn\'t a design (not JSON).', true); return; }
      if (!Array.isArray(d.components) || !Array.isArray(d.panels)) { api.toast('That file isn\'t a Church Control design.', true); return; }
      if (!confirm(`Replace the running design with "${d.name || f.name}" and deploy it now?`)) return;
      const r = await fetch('/api/design', { method: 'PUT', body: JSON.stringify(d) }).then(x => x.json());
      if (!r.ok) { api.toast(`Not deployed: ${(r.errors || ['error'])[0]}`, true, 9000); return; }
      api.toast(`Deployed ${d.name || f.name}`); await api.reload();
    };
    inp.click();
  } }, 'Import design file…');
  return h('div', { style: { display: 'flex', gap: '8px' } }, exp, imp);
}
