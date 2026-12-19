// Panel element renderer, shared by the touch-panel page and the designer's panel builder.
// Each element becomes a DOM node with .cc_update(addr, payload) to reflect live values.

export const ELEMENT_TYPES = {
  button:   { label: 'Button',        w: 160, h: 72, defaults: { label: 'Button', mode: 'toggle' } },
  fader:    { label: 'Fader',         w: 80,  h: 300, defaults: { label: '', orientation: 'vertical' } },
  meter:    { label: 'Meter',         w: 24,  h: 300, defaults: { orientation: 'vertical' } },
  value:    { label: 'Value display', w: 160, h: 48, defaults: {} },
  led:      { label: 'Indicator',     w: 32,  h: 32, defaults: {} },
  label:    { label: 'Label',         w: 240, h: 48, defaults: { label: 'Label' } },
  nav:      { label: 'Page button',   w: 160, h: 64, defaults: { label: 'Page', page: '' } },
  snapshot: { label: 'Snapshot',      w: 160, h: 72, defaults: { label: 'Scene', bank: '', index: 1, allowSave: false } },
};

const PALETTE = { on: '#2f7df6', off: '#2a2f3a', text: '#f2f4f8', accent: '#2f7df6' };

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// Which control addresses an element needs live values for.
export function addressesFor(el) {
  if (el.type === 'snapshot' && el.bank) return [`${el.bank}.state.${el.index || 1}`];
  if (el.type === 'label' || el.type === 'nav') return [];
  const out = el.bind ? [el.bind] : [];
  if (el.feedback) out.push(el.feedback);
  return out;
}

// ctx: { interactive, send(msg), navigate(pageName), currentPage() }
export function renderElement(el, ctx) {
  const node = h('div', `cc-el cc-${el.type}`);
  Object.assign(node.style, { left: `${el.x}px`, top: `${el.y}px`, width: `${el.w}px`, height: `${el.h}px` });
  node.dataset.id = el.id;
  const st = el.style || {};
  const fontSize = st.fontSize || (el.type === 'label' ? 22 : 18);
  node.style.fontSize = `${fontSize}px`;
  if (st.radius != null) node.style.borderRadius = `${st.radius}px`;
  const onColor = st.onColor || PALETTE.on;
  const offColor = st.offColor || PALETTE.off;
  const textColor = st.textColor || PALETTE.text;
  node.style.color = textColor;
  let state = { v: undefined, s: '', p: 0 };
  let update = () => {};
  const interactive = !!ctx.interactive;
  const send = msg => interactive && ctx.send(msg);

  const press = (down, up) => {
    node.addEventListener('pointerdown', e => {
      if (!interactive) return;
      e.preventDefault();
      if (node.setPointerCapture) node.setPointerCapture(e.pointerId);
      node.classList.add('pressed');
      if (down) down(e);
    });
    const end = e => {
      if (!node.classList.contains('pressed')) return;
      node.classList.remove('pressed');
      if (up) up(e);
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  };

  switch (el.type) {
    case 'button': {
      node.textContent = el.label || '';
      node.style.background = offColor;
      const mode = el.mode || 'toggle';
      const isOn = () => {
        if (mode === 'set') return String(state.v) === String(el.value);
        return !!state.v && state.v !== 0 && state.v !== '0';
      };
      update = () => {
        const on = mode === 'trigger' || mode === 'step' ? false : (mode === 'toggle' && el.invert ? !isOn() : isOn());
        node.style.background = on ? onColor : offColor;
        node.classList.toggle('on', on);
        if (el.showValue) node.textContent = `${el.label || ''}${el.label ? ' ' : ''}${state.s}`;
      };
      if (mode === 'toggle') press(() => send({ t: 'set', addr: el.bind, value: !isOn() }));
      else if (mode === 'momentary') press(() => send({ t: 'set', addr: el.bind, value: true }), () => send({ t: 'set', addr: el.bind, value: false }));
      else if (mode === 'trigger') press(() => { send({ t: 'set', addr: el.bind, value: true }); node.style.background = onColor; }, () => { node.style.background = offColor; });
      else if (mode === 'set') press(() => send({ t: 'set', addr: el.bind, value: el.value }));
      else if (mode === 'step') press(() => send({ t: 'step', addr: el.bind, by: Number(el.step) || 1 }));
      break;
    }
    case 'fader': {
      const vertical = (el.orientation || 'vertical') === 'vertical';
      node.classList.add(vertical ? 'vertical' : 'horizontal');
      const track = h('div', 'cc-track');
      const fill = h('div', 'cc-fill');
      const thumb = h('div', 'cc-thumb');
      const readout = h('div', 'cc-readout');
      fill.style.background = onColor;
      track.append(fill, thumb);
      node.append(track, readout);
      if (el.label) node.append(h('div', 'cc-caption', el.label));
      let dragging = false, lastSent = 0, queued = null;
      const draw = p => {
        p = Math.max(0, Math.min(1, p));
        if (vertical) { fill.style.height = `${p * 100}%`; thumb.style.bottom = `calc(${p * 100}% - 14px)`; }
        else { fill.style.width = `${p * 100}%`; thumb.style.left = `calc(${p * 100}% - 14px)`; }
      };
      update = () => { if (!dragging) draw(state.p || 0); readout.textContent = state.s; };
      const posFrom = e => {
        const r = track.getBoundingClientRect();
        return vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
      };
      const sendPos = p => {
        const now = Date.now();
        queued = p;
        if (now - lastSent > 40) { send({ t: 'setpos', addr: el.bind, pos: queued }); lastSent = now; queued = null; }
      };
      track.addEventListener('pointerdown', e => {
        if (!interactive) return;
        e.preventDefault(); dragging = true; track.setPointerCapture(e.pointerId);
        const p = posFrom(e); draw(p); sendPos(p);
      });
      track.addEventListener('pointermove', e => { if (!dragging) return; const p = posFrom(e); draw(p); sendPos(p); });
      const stop = e => { if (!dragging) return; dragging = false; const p = Math.max(0, Math.min(1, posFrom(e))); send({ t: 'setpos', addr: el.bind, pos: p }); };
      track.addEventListener('pointerup', stop);
      track.addEventListener('pointercancel', stop);
      break;
    }
    case 'meter': {
      const vertical = (el.orientation || 'vertical') === 'vertical';
      node.classList.add(vertical ? 'vertical' : 'horizontal');
      const fill = h('div', 'cc-fill');
      fill.style.background = onColor;
      node.append(fill);
      update = () => { const p = Math.max(0, Math.min(1, state.p || 0)); fill.style[vertical ? 'height' : 'width'] = `${p * 100}%`; };
      break;
    }
    case 'value': {
      if (st.background) node.style.background = st.background;
      update = () => { node.textContent = `${el.label ? el.label + ' ' : ''}${state.s == null ? '' : state.s}`; };
      break;
    }
    case 'led': {
      update = () => { node.style.background = state.v ? onColor : offColor; };
      node.style.background = offColor;
      break;
    }
    case 'label': {
      node.textContent = el.label || '';
      if (st.background) node.style.background = st.background;
      node.style.justifyContent = st.align === 'left' ? 'flex-start' : st.align === 'right' ? 'flex-end' : 'center';
      break;
    }
    case 'nav': {
      node.textContent = el.label || el.page || 'Page';
      node.style.background = offColor;
      const refresh = () => { const on = (ctx.currentPage ? ctx.currentPage() : undefined) === el.page; node.style.background = on ? onColor : offColor; };
      node.cc_refreshNav = refresh;
      press(() => { if (el.page && ctx.navigate) ctx.navigate(el.page); });
      refresh();
      break;
    }
    case 'snapshot': {
      node.textContent = el.label || `Snapshot ${el.index}`;
      const colors = [offColor, st.savedColor || '#3a4458', onColor, st.changedColor || '#c98a1b'];
      update = () => { node.style.background = colors[Number(state.v) || 0]; };
      node.style.background = offColor;
      let holdTimer = null, saved = false;
      press(() => {
        saved = false;
        if (el.allowSave) holdTimer = setTimeout(() => { saved = true; send({ t: 'set', addr: `${el.bank}.save.${el.index}`, value: true }); node.classList.add('flash'); setTimeout(() => node.classList.remove('flash'), 600); }, 2000);
      }, () => {
        clearTimeout(holdTimer);
        if (!saved) send({ t: 'set', addr: `${el.bank}.load.${el.index}`, value: true });
      });
      break;
    }
    default:
      node.textContent = `Unknown: ${el.type}`;
  }

  node.cc_update = (addr, pl) => {
    if (!pl) return;
    if (el.type === 'snapshot' || addr === el.bind) state = pl;
    update();
  };
  update();
  return node;
}
