// A small searchable popup list, opened at the pointer: quick-add, control pickers and right-click menus.
//
// openPicker({ x, y, title, placeholder, items, onPick, keepOpen, search, hint })
//   items: array, or a function returning one (re-read after each pick when keepOpen is set).
//   item: { label, sub, color, group, checked, disabled, glyph, value }
//   onPick(item, event) -> return false to keep the picker open.
let current = null;

export function closePicker() { current?.close(); }

export function openPicker(opts) {
  closePicker();
  const { x, y, title, placeholder = 'Search…', onPick, keepOpen = false, search = true, hint, emptyText = 'Nothing matches.' } = opts;
  const getItems = typeof opts.items === 'function' ? opts.items : () => opts.items;
  const box = document.createElement('div');
  box.className = 'picker';
  const head = title ? Object.assign(document.createElement('div'), { className: 'picker-title', textContent: title }) : null;
  const input = Object.assign(document.createElement('input'), { className: 'picker-search', placeholder, autocomplete: 'off', spellcheck: false });
  const list = Object.assign(document.createElement('div'), { className: 'picker-list' });
  const foot = hint ? Object.assign(document.createElement('div'), { className: 'picker-hint', textContent: hint }) : null;
  if (head) box.append(head);
  if (search) box.append(input);
  box.append(list);
  if (foot) box.append(foot);
  document.body.append(box);

  let shown = [], active = 0;
  const paint = () => {
    const q = input.value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const all = getItems();
    shown = all.filter(it => !words.length || words.every(w => `${it.label} ${it.sub || ''} ${it.group || ''}`.toLowerCase().includes(w)));
    if (q) shown.sort((a, b) => (b.label.toLowerCase().startsWith(q) ? 1 : 0) - (a.label.toLowerCase().startsWith(q) ? 1 : 0));
    active = Math.min(active, Math.max(0, shown.length - 1));
    while (shown[active]?.disabled && active < shown.length - 1) active++;
    list.innerHTML = '';
    let group = null;
    shown.forEach((it, i) => {
      if (!q && it.group && it.group !== group) { group = it.group; list.append(Object.assign(document.createElement('div'), { className: 'picker-group', textContent: group })); }
      const row = document.createElement('div');
      row.className = `picker-item${i === active ? ' active' : ''}${it.disabled ? ' disabled' : ''}`;
      if (it.checked != null) row.append(Object.assign(document.createElement('span'), { className: 'picker-check', textContent: it.checked ? '✓' : '' }));
      if (it.color) { const sw = document.createElement('span'); sw.className = 'picker-swatch'; sw.style.background = it.color; row.append(sw); }
      if (it.glyph) row.append(Object.assign(document.createElement('span'), { className: 'picker-glyph', textContent: it.glyph }));
      const txt = document.createElement('span'); txt.className = 'picker-text';
      txt.append(Object.assign(document.createElement('span'), { className: 'picker-label', textContent: it.label }));
      if (it.sub) txt.append(Object.assign(document.createElement('span'), { className: 'picker-sub', textContent: it.sub }));
      row.append(txt);
      if (it.key) row.append(Object.assign(document.createElement('span'), { className: 'picker-key', textContent: it.key }));
      row.addEventListener('pointerenter', () => { if (!it.disabled) { active = i; list.querySelectorAll('.picker-item').forEach((r, j) => r.classList.toggle('active', j === i)); } });
      row.addEventListener('pointerdown', e => { e.preventDefault(); if (!it.disabled) pick(it, e); });
      list.append(row);
    });
    if (!shown.length) list.append(Object.assign(document.createElement('div'), { className: 'picker-empty', textContent: emptyText }));
    list.querySelector('.picker-item.active')?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (it, e) => {
    const keep = onPick?.(it, e) === false || keepOpen;
    if (keep) paint(); else close();
  };
  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      let n = active;
      for (let k = 0; k < shown.length; k++) { n = (n + dir + shown.length) % shown.length; if (!shown[n].disabled) break; }
      active = n; paint(); return;
    }
    if (e.key === 'Enter') { e.preventDefault(); const it = shown[active]; if (it && !it.disabled) pick(it, e); }
    e.stopPropagation();
  };
  const onOutside = e => { if (!box.contains(e.target)) close(); };
  input.addEventListener('input', () => { active = 0; paint(); });
  box.addEventListener('keydown', onKey);
  setTimeout(() => document.addEventListener('pointerdown', onOutside, true), 0);
  const close = () => {
    if (current?.box !== box) return;
    document.removeEventListener('pointerdown', onOutside, true);
    box.remove(); current = null; opts.onClose?.();
  };
  current = { box, close };
  paint();
  // place it at the pointer, inside the window
  const r = box.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  box.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  if (search) input.focus(); else { box.tabIndex = -1; box.focus(); }
  return current;
}
