// The Block Builder: a guided wizard, reached from the Blocks tab, that walks you through
// describing a product and writes a .ccblock profile for you — no file editing, no code.
// It covers the device identity, how to reach it, its controls (buttons, toggles, numbers,
// lists), and optionally how to read its replies. A manual PDF can be dropped in; its text is
// pulled out (best effort) and shown beside the control editor so you can copy command strings.
//
// All the real JSON work lives in block-gen.js (which the server tests also import). This file
// is only the UI: it edits a `draft` object, shows a live preview, checks it against the server,
// and on finish posts the generated profile to /api/blocks/import like any other block file.

import {
  blankDraft, blankControl, blankSetting, blankFeedback, draftToProfile, draftToJson, effectiveId,
  quickIssues, deriveId, CATEGORIES, CONTROL_TYPES, CONNECTION_TYPES, DELIMITERS, SEND_CHIPS,
} from './block-gen.js';

const STEPS = [
  ['device', 'Device'],
  ['manual', 'Manual'],
  ['connection', 'Connection'],
  ['controls', 'Controls'],
  ['replies', 'Replies'],
  ['review', 'Review'],
];

const DRAFT_KEY = 'cc-block-builder-draft';
const MANUAL_KEY = 'cc-block-builder-manualtext';

let draft = loadDraft();
let step = 0;
let manualText = '';
try { manualText = localStorage.getItem(MANUAL_KEY) || ''; } catch {}
let manualFilter = '';

function loadDraft() {
  try { const d = JSON.parse(localStorage.getItem(DRAFT_KEY)); if (d && typeof d === 'object' && Array.isArray(d.controls)) return d; } catch {}
  return blankDraft();
}
function persist() { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch {} }
function setManualText(t) { manualText = t || ''; try { manualText ? localStorage.setItem(MANUAL_KEY, manualText.slice(0, 300000)) : localStorage.removeItem(MANUAL_KEY); } catch {} }

// ---------- entry ----------
export function renderBuilder(main, api) {
  const { h } = api;
  const root = h('div', { class: 'bb-root' });
  main.append(root);

  let validateTimer = 0;
  const state = { errors: null, checking: false };

  const refresh = () => { persist(); scheduleValidate(); };
  function scheduleValidate() {
    clearTimeout(validateTimer);
    state.checking = true; updateStatus();
    validateTimer = setTimeout(async () => {
      try {
        const r = await fetch('/api/blocks/validate', { method: 'POST', body: draftToJson(draft) }).then(x => x.json());
        state.errors = r.errors || []; state.checking = false; updateStatus();
      } catch { state.checking = false; state.errors = null; updateStatus(); }
    }, 500);
  }

  // Small, design-safe inputs (they never touch the schematic's dirty flag).
  const inp = (obj, key, attrs = {}) => { const { _after, ...rest } = attrs; return h('input', { value: obj[key] ?? '', autocomplete: 'off', spellcheck: false, ...rest, oninput: e => { obj[key] = e.target.value; _after ? _after(e) : refresh(); } }); };
  const ta = (obj, key, attrs = {}) => h('textarea', { ...attrs, oninput: e => { obj[key] = e.target.value; refresh(); } }, obj[key] ?? '');
  const sel = (obj, key, opts, after) => { const s = h('select', { onchange: e => { obj[key] = e.target.value; after ? after(e) : refresh(); } }); for (const o of opts) { const [v, l] = Array.isArray(o) ? o : [o, o]; s.append(h('option', { value: v, selected: String(obj[key] ?? '') === String(v) }, l)); } return s; };
  const chk = (obj, key, after) => h('input', { type: 'checkbox', checked: !!obj[key], onchange: e => { obj[key] = e.target.checked; after ? after(e) : refresh(); } });
  const field = (label, input, hint) => h('label', { class: 'bb-f' }, h('span', { class: 'bb-flabel' }, label), input, hint ? h('div', { class: 'bb-hint' }, hint) : null);

  // ---------- step bodies ----------
  function stepDevice() {
    const wrap = h('div', { class: 'bb-grid' });
    const catList = h('datalist', { id: 'bb-cats' }, CATEGORIES.map(c => h('option', { value: c })));
    const idInput = inp(draft, 'id', { placeholder: deriveId(draft.manufacturer, draft.name) || 'maker-product', _after: () => { draft.idEdited = true; refresh(); updateIdHint(); } });
    const idHint = h('div', { class: 'bb-hint' });
    const updateIdHint = () => {
      const id = effectiveId(draft);
      idHint.textContent = draft.idEdited ? `Used in the block file and to update it later.` : `Auto: "${id || '—'}". It stays fixed across versions.`;
      if (!draft.idEdited) idInput.value = '';
      idInput.placeholder = deriveId(draft.manufacturer, draft.name) || 'maker-product';
    };
    wrap.append(
      field('Device name *', inp(draft, 'name', { placeholder: 'e.g. WattBox 800', _after: () => { refresh(); updateIdHint(); } }), 'Shown in the component library.'),
      field('Manufacturer', inp(draft, 'manufacturer', { placeholder: 'e.g. SnapAV', _after: () => { refresh(); updateIdHint(); } })),
      field('Category', h('span', {}, inp(draft, 'category', { placeholder: 'Power', list: 'bb-cats' }), catList), 'Groups it in the library (Power, Video, Audio, Lighting…).'),
      field('Block id', h('span', {}, idInput, idHint)),
      field('Code-name prefix', inp(draft, 'prefix', { placeholder: 'auto from the name' }), 'Start of the placed block\u2019s name (WattBox1, WattBox2…).'),
    );
    updateIdHint();
    const desc = h('div', { class: 'bb-f bb-wide' }, h('span', { class: 'bb-flabel' }, 'Description'), ta(draft, 'description', { rows: 2, placeholder: 'One or two sentences shown in the library and setup panel.' }));
    return h('div', {}, intro('What is this device?', 'Name it and say what kind of product it is. Everything here is just labelling — you can change it any time by importing a new version.'), wrap, desc);
  }

  function stepManual() {
    const box = h('div', {});
    box.append(intro('Links & manual (optional)', 'Paste links to the control/integration guide, and/or upload the manual as a PDF. An uploaded PDF is kept with the block, and its text is pulled out (best effort) so you can read the command list beside the Controls step.'));
    // URLs
    const urls = h('div', { class: 'bb-urls' });
    const paintUrls = () => {
      urls.innerHTML = '';
      draft.manualUrls = draft.manualUrls.length ? draft.manualUrls : [''];
      draft.manualUrls.forEach((u, i) => {
        urls.append(h('div', { class: 'bb-urlrow' },
          inp(draft.manualUrls, i, { placeholder: 'https://…  (protocol / integration guide)', style: { flex: '1' } }),
          h('button', { class: 'bb-x', title: 'Remove', onclick: () => { draft.manualUrls.splice(i, 1); if (!draft.manualUrls.length) draft.manualUrls = ['']; refresh(); paintUrls(); } }, '×')));
      });
      urls.append(h('button', { class: 'bb-add', onclick: () => { draft.manualUrls.push(''); refresh(); paintUrls(); } }, '+ Add link'));
    };
    paintUrls();
    box.append(h('div', { class: 'bb-flabel' }, 'Manual links'), urls);
    // PDF upload
    const status = h('div', { class: 'bb-manual-status' });
    const paintStatus = () => {
      status.innerHTML = '';
      if (draft.manual?.file) {
        status.append(
          h('span', { class: 'bb-pill ok' }, '📄 ' + (draft.manual.name || draft.manual.file)),
          draft.manual.chars ? h('span', { class: 'bb-hint' }, `${draft.manual.chars.toLocaleString()} characters extracted · ${draft.manual.pages || '?'} page(s)`)
            : h('span', { class: 'bb-hint warn' }, 'No text could be extracted (a scanned PDF?). You can still open it to read.'),
          h('a', { class: 'bb-link', href: `/api/blocks/manuals/${encodeURIComponent(draft.manual.file)}`, target: '_blank' }, 'Open'),
          h('button', { class: 'bb-x', title: 'Remove', onclick: () => { draft.manual = null; setManualText(''); refresh(); paintStatus(); } }, '×'));
      } else status.append(h('span', { class: 'bb-hint' }, 'No PDF uploaded.'));
    };
    paintStatus();
    const fileBtn = h('button', { class: 'bb-add', onclick: () => pickPdf() }, '⬆ Upload manual PDF…');
    const busy = h('span', { class: 'bb-hint' });
    const pickPdf = () => {
      const f = document.createElement('input'); f.type = 'file'; f.accept = '.pdf,application/pdf';
      f.onchange = async () => {
        const file = f.files[0]; if (!file) return;
        if (file.size > 25e6) { api.toast('That PDF is over 25 MB.', true); return; }
        busy.textContent = 'Uploading and reading…';
        try {
          const r = await fetch(`/api/blocks/manual?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file }).then(x => x.json());
          if (!r.ok) { api.toast((r.errors || ['Upload failed'])[0], true); busy.textContent = ''; return; }
          draft.manual = { file: r.file, name: r.name, pages: r.pages, chars: r.chars };
          setManualText(r.text || '');
          refresh(); paintStatus();
          busy.textContent = '';
          api.toast(r.chars ? `Read ${r.chars.toLocaleString()} characters from the manual` : 'Stored the PDF (no text could be extracted)');
        } catch (e) { api.toast('Upload failed: ' + e.message, true); busy.textContent = ''; }
      };
      f.click();
    };
    box.append(h('div', { class: 'bb-flabel', style: { marginTop: '14px' } }, 'Manual PDF'), h('div', { class: 'bb-row' }, fileBtn, busy), status);
    return box;
  }

  function stepConnection() {
    const c = draft.connection;
    const box = h('div', {});
    box.append(intro('How do we reach it?', 'Pick how the Core talks to the device. Most IP gear is TCP/telnet; REST gear is HTTP. The port shown here is the default — whoever places the block can change the IP and port.'));
    const body = h('div', {});
    const paint = () => {
      body.innerHTML = '';
      const isHttp = c.type === 'http' || c.type === 'https';
      const grid = h('div', { class: 'bb-grid' });
      grid.append(field('Connection type', sel(c, 'type', CONNECTION_TYPES, () => { refresh(); paint(); })));
      if (c.type === 'none') { body.append(grid, h('div', { class: 'bb-note' }, 'No network connection: the controls just hold values the design can read and act on.')); return; }
      grid.append(field('Default port', inp(c, 'port', { type: 'number', placeholder: isHttp ? '80 / 443' : '23' })));
      if (!isHttp) {
        grid.append(field('Line ending', sel(c, 'delimiter', DELIMITERS, () => { refresh(); paint(); }), 'How replies are split into lines, and what ends each command.'));
        if (c.delimiter === 'custom') grid.append(field('Custom line ending', inp(c, 'customDelimiter', { placeholder: '\\r' })));
        grid.append(field('Send suffix', inp(c, 'sendSuffix', { placeholder: 'added after every command (optional)' })));
        grid.append(field('Pacing (ms)', inp(c, 'pacing', { type: 'number', placeholder: 'gap between commands (optional)' })));
      } else {
        grid.append(field('Authentication', sel(c.http, 'auth', [['none', 'None'], ['basic', 'Basic (username / password)'], ['apikey', 'API key header']], () => { refresh(); paint(); })));
        if (c.http.auth === 'apikey') grid.append(field('API key header', inp(c.http, 'apiKeyHeader', { placeholder: 'X-Api-Key' })));
      }
      body.append(grid);
      if (!isHttp) {
        const loginRow = h('label', { class: 'bb-check' }, chk(c, 'login', () => { refresh(); paint(); }), 'This device needs a telnet-style login');
        body.append(loginRow);
        if (c.login) {
          const lg = h('div', { class: 'bb-grid bb-sub' },
            field('Default username', inp(c, 'username', { placeholder: 'admin' })),
            field('Default password', inp(c, 'password', { type: 'text', placeholder: '' })),
            field('Username prompt matches', inp(c, 'loginUserExpect', { placeholder: 'login|user' }), 'A pattern the prompt contains.'),
            field('Password prompt matches', inp(c, 'loginPassExpect', { placeholder: 'password|pass' })));
          body.append(lg);
        }
        body.append(h('div', { class: 'bb-f bb-wide' }, h('span', { class: 'bb-flabel' }, 'On connect, send'), ta(c, 'onConnect', { rows: 2, placeholder: 'one command per line (optional) — e.g. ?Model' })));
      }
      if (isHttp && c.http?.auth === 'basic') body.append(h('div', { class: 'bb-note' }, 'A Username and Password field will be added to the block\u2019s setup.'));
      if (isHttp && c.http?.auth === 'apikey') body.append(h('div', { class: 'bb-note' }, 'An API key field will be added to the block\u2019s setup.'));
      if (!isHttp && c.login) body.append(h('div', { class: 'bb-note' }, 'A Username and Password field will be added to the block\u2019s setup. Use {username} / {password} in commands if needed.'));
    };
    paint();
    box.append(body);
    return box;
  }

  function stepControls() {
    const box = h('div', {});
    box.append(intro('What can it do?', 'Add one control per thing the device exposes: a Power toggle, an Input picker, a Volume number, a Reboot button. The command is the text sent when it changes — use the chips to drop in the new value. Open the manual pane (right) to copy command strings.'));
    const list = h('div', { class: 'bb-controls' });
    const paint = () => {
      list.innerHTML = '';
      draft.controls.forEach((k, i) => list.append(controlCard(k, i, paint)));
      list.append(h('button', { class: 'bb-add', onclick: () => { draft.controls.push(blankControl()); refresh(); paint(); } }, '+ Add control'));
    };
    paint();
    box.append(list);
    return box;
  }

  function controlCard(k, i, repaint) {
    const isHttp = draft.connection.type === 'http' || draft.connection.type === 'https';
    const head = h('div', { class: 'bb-card-head' },
      h('span', { class: 'bb-card-n' }, `#${i + 1}`),
      inp(k, 'name', { placeholder: 'name  (e.g. power, input, volume)', class: 'bb-ctrl-name' }),
      sel(k, 'type', CONTROL_TYPES, () => { refresh(); repaint(); }),
      h('div', { class: 'bb-card-tools' },
        h('label', { class: 'bb-check sm', title: 'Set only by the device\u2019s replies' }, h('input', { type: 'checkbox', checked: k.mode === 'r', onchange: e => { k.mode = e.target.checked ? 'r' : 'rw'; refresh(); repaint(); } }), 'Read-only'),
        h('button', { class: 'bb-x', title: 'Remove control', onclick: () => { draft.controls.splice(i, 1); if (!draft.controls.length) draft.controls.push(blankControl()); refresh(); repaint(); } }, '×')));
    const detail = h('div', { class: 'bb-card-body' });
    detail.append(field('Label', inp(k, 'label', { placeholder: k.name || 'Shown on the control' })));
    if (k.type === 'bool') { detail.append(field('On text', inp(k, 'onText', { placeholder: 'On' })), field('Off text', inp(k, 'offText', { placeholder: 'Off' }))); }
    if (k.type === 'int' || k.type === 'float') { detail.append(field('Min', inp(k, 'min', { type: 'number', placeholder: 'optional' })), field('Max', inp(k, 'max', { type: 'number', placeholder: 'optional' })), field('Units', inp(k, 'units', { placeholder: 'e.g. dB, %' })), k.type === 'float' ? field('Decimals', inp(k, 'decimals', { type: 'number', placeholder: '1' })) : null); }
    if (k.type === 'enum') detail.append(h('div', { class: 'bb-f bb-wide' }, h('span', { class: 'bb-flabel' }, 'Choices'), inp(k, 'choices', { placeholder: 'comma-separated, e.g. HDMI 1, HDMI 2, VGA' })));
    const grid = h('div', { class: 'bb-grid bb-card-grid' }, detail);
    const card = h('div', { class: 'bb-card' }, head, grid);
    // command / send
    if (k.mode !== 'r') {
      const sendArea = ta(k, 'send', { rows: 1, placeholder: isHttp ? 'for HTTP, describe the request in the manual pane — or use send text' : 'command to send, e.g. PWR {value|ON:OFF}\\r' });
      const chips = h('div', { class: 'bb-chips' }, SEND_CHIPS.map(([t, why]) => h('button', { class: 'bb-chip', title: why, onclick: () => { k.send = (k.send || '') + t; sendArea.value = k.send; refresh(); } }, t)));
      card.append(h('div', { class: 'bb-send' }, h('span', { class: 'bb-flabel' }, isHttp ? 'Command (or leave blank for HTTP)' : 'Command to send'), sendArea, chips));
    }
    // repeat
    const repWrap = h('div', { class: 'bb-repeat' });
    const repToggle = h('label', { class: 'bb-check sm' }, chk(k, 'repeat', () => { refresh(); repaint(); }), 'Many of these (one per number)');
    repWrap.append(repToggle);
    if (k.repeat) repWrap.append(h('div', { class: 'bb-grid bb-sub' },
      field('Number name', inp(k, 'repeatVar', { placeholder: 'n' }), 'Use {n} in the name and command.'),
      field('From', inp(k, 'repeatFrom', { type: 'number', placeholder: '1' })),
      field('To', inp(k, 'repeatTo', { placeholder: '8 or {outlets}' }))));
    card.append(repWrap);
    return card;
  }

  function stepReplies() {
    const box = h('div', {});
    box.append(intro('Reading replies (optional)', 'If the device reports its state, add rules so the controls follow it. A rule watches each reply line with a pattern and copies a captured group ($1) into a control. This is advanced — skip it and controls still send fine.'));
    const list = h('div', { class: 'bb-feedback' });
    const paint = () => {
      list.innerHTML = '';
      (draft.feedback || []).forEach((f, i) => {
        list.append(h('div', { class: 'bb-card' },
          h('div', { class: 'bb-grid bb-card-grid' },
            h('div', { class: 'bb-f bb-wide' }, h('span', { class: 'bb-flabel' }, 'When a reply matches (regular expression)'), inp(f, 'match', { placeholder: '^PWR=(\\d)$' })),
            field('Set control', inp(f, 'control', { placeholder: 'power' })),
            field('To value', inp(f, 'value', { placeholder: '$1' }), 'Use $1…$9 for the pattern groups.')),
          h('button', { class: 'bb-x bb-card-rm', title: 'Remove rule', onclick: () => { draft.feedback.splice(i, 1); refresh(); paint(); } }, '×')));
      });
      list.append(h('button', { class: 'bb-add', onclick: () => { (draft.feedback ||= []).push(blankFeedback()); refresh(); paint(); } }, '+ Add reply rule'));
    };
    paint();
    box.append(list);
    if (draft.connection.type !== 'http' && draft.connection.type !== 'https') {
      box.append(h('div', { class: 'bb-f bb-wide', style: { marginTop: '14px' } }, h('span', { class: 'bb-flabel' }, 'Ask the device on a timer (optional)'), ta(draft, 'poll', { rows: 2, placeholder: 'one query per line, sent every 5 s — e.g. ?OutletStatus' })));
    }
    return box;
  }

  function stepReview() {
    const box = h('div', {});
    box.append(intro('Review & create', 'Here is the block the wizard will create. Fix anything flagged, then Create it — it installs just like importing a file and shows up under Imported in the library.'));
    const issues = h('div', { class: 'bb-issues' });
    const paintIssues = () => {
      issues.innerHTML = '';
      const qs = quickIssues(draft);
      const sv = state.errors || [];
      const all = [...new Set([...qs, ...sv])];
      if (!all.length) issues.append(h('div', { class: 'bb-ok' }, '✓ Looks good — ready to create.'));
      else { issues.append(h('div', { class: 'bb-flabel warn' }, `${all.length} thing(s) to fix:`)); issues.append(h('ul', { class: 'bb-issue-list' }, all.map(e => h('li', {}, e)))); }
    };
    paintIssues();
    const code = h('pre', { class: 'bb-json big' }, draftToJson(draft));
    const actions = h('div', { class: 'bb-row', style: { marginTop: '12px', gap: '8px' } },
      h('button', { class: 'bb-primary', onclick: () => createBlock() }, 'Create block'),
      h('button', { class: 'bb-add', onclick: () => { navigator.clipboard?.writeText(draftToJson(draft)); api.toast('Copied the block JSON'); } }, 'Copy JSON'),
      h('button', { class: 'bb-add', onclick: () => downloadJson() }, 'Download .ccblock'),
      h('button', { class: 'bb-add ghost', onclick: () => { if (confirm('Clear the builder and start a new block?')) { draft = blankDraft(); step = 0; setManualText(''); persist(); paintAll(); } } }, 'Start over'));
    box.append(issues, h('div', { class: 'bb-flabel', style: { marginTop: '10px' } }, 'Generated block file'), code, actions);
    return box;
  }

  async function createBlock() {
    const qs = quickIssues(draft);
    if (qs.length && !confirm(`There are ${qs.length} unresolved item(s):\n\n• ${qs.join('\n• ')}\n\nCreate the block anyway?`)) return;
    const id = effectiveId(draft) || 'new-block';
    try {
      const r = await fetch(`/api/blocks/import?name=${encodeURIComponent(id)}.ccblock`, { method: 'POST', body: draftToJson(draft) }).then(x => x.json());
      if (!r.ok) { api.toast((r.errors || ['Could not create the block'])[0], true, 9000); return; }
      await api.reloadDrivers();
      api.toast(`${r.previous ? 'Updated' : 'Created'} ${r.name} ${r.version}${r.redeployed ? ' · design redeployed' : ''}`);
      // Fresh draft, and hand the user back to the imported list where their new block now sits.
      draft = blankDraft(); step = 0; setManualText(''); persist();
      api.backToImported?.();
    } catch (e) { api.toast('Create failed: ' + e.message, true); }
  }
  function downloadJson() {
    const id = effectiveId(draft) || 'new-block';
    const blob = new Blob([draftToJson(draft)], { type: 'application/octet-stream' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${id}.ccblock`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const BODIES = { device: stepDevice, manual: stepManual, connection: stepConnection, controls: stepControls, replies: stepReplies, review: stepReview };

  // ---------- shell ----------
  function intro(title, text) { return h('div', { class: 'bb-intro' }, h('div', { class: 'bb-intro-t' }, title), h('div', { class: 'bb-intro-x' }, text)); }

  let statusEl, jsonEl;
  function updateStatus() {
    if (!statusEl) return;
    statusEl.className = 'bb-status';
    if (state.checking) { statusEl.classList.add('checking'); statusEl.textContent = 'Checking…'; }
    else if (state.errors == null) { statusEl.textContent = 'Preview'; }
    else if (state.errors.length === 0) { statusEl.classList.add('ok'); statusEl.textContent = '✓ Valid block'; }
    else { statusEl.classList.add('bad'); statusEl.textContent = `${state.errors.length} issue(s)`; }
    if (jsonEl) jsonEl.textContent = draftToJson(draft);
  }

  function sidebar() {
    const col = h('div', { class: 'bb-side' });
    // manual reference pane
    if (manualText) {
      const search = h('input', { class: 'bb-manual-search', placeholder: 'Search the manual…', value: manualFilter, oninput: e => { manualFilter = e.target.value; paintManual(); } });
      const pre = h('pre', { class: 'bb-manual-text' });
      const paintManual = () => {
        const q = manualFilter.trim().toLowerCase();
        if (!q) { pre.textContent = manualText; return; }
        const lines = manualText.split('\n').filter(l => l.toLowerCase().includes(q));
        pre.textContent = lines.length ? lines.join('\n') : '(no lines match)';
      };
      paintManual();
      col.append(h('details', { class: 'bb-pane', open: step >= 3 ? true : null },
        h('summary', {}, '📄 Manual reference', h('span', { class: 'bb-hint' }, draft.manual?.name || '')),
        search, pre));
    }
    // live preview
    statusEl = h('div', { class: 'bb-status' });
    jsonEl = h('pre', { class: 'bb-json' }, draftToJson(draft));
    col.append(h('details', { class: 'bb-pane', open: true }, h('summary', {}, 'Block preview', statusEl), jsonEl));
    updateStatus();
    return col;
  }

  function nav() {
    const bar = h('div', { class: 'bb-stepbar' });
    STEPS.forEach(([k, label], i) => bar.append(h('button', { class: `bb-stepbtn${i === step ? ' active' : ''}${i < step ? ' done' : ''}`, onclick: () => { step = i; paintAll(); } }, h('span', { class: 'bb-stepno' }, i < step ? '✓' : String(i + 1)), label)));
    return bar;
  }

  function footer() {
    const row = h('div', { class: 'bb-footer' });
    row.append(h('button', { class: 'bb-add', disabled: step === 0 ? true : null, onclick: () => { if (step > 0) { step--; paintAll(); } } }, '← Back'));
    row.append(h('div', { class: 'bb-spacer' }));
    if (step < STEPS.length - 1) row.append(h('button', { class: 'bb-primary', onclick: () => { step++; paintAll(); } }, 'Next →'));
    else row.append(h('button', { class: 'bb-primary', onclick: () => createBlock() }, 'Create block'));
    return row;
  }

  function paintAll() {
    root.innerHTML = '';
    statusEl = null; jsonEl = null;
    const left = h('div', { class: 'bb-main' }, nav(), h('div', { class: 'bb-stepbody' }, BODIES[STEPS[step][0]]()), footer());
    root.append(h('div', { class: 'bb-layout' }, left, sidebar()));
    scheduleValidate();
  }

  paintAll();
}
