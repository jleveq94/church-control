// Imported blocks in the designer: the Blocks tab (import, update, export, remove, examples),
// importing by drag-and-drop or file picker, and the setup fields for an imported block.
// The tab has two modes: the imported-blocks list, and the Block Builder wizard.
import { renderBuilder } from './block-builder.js';

let blocksMode = 'imported';   // 'imported' | 'build'

export async function importFiles(files, api) {
  const results = [];
  for (const f of files) {
    const text = await f.text();
    const r = await fetch(`/api/blocks/import?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: text }).then(x => x.json()).catch(e => ({ ok: false, errors: [e.message] }));
    results.push({ file: f.name, ...r });
  }
  await api.reloadDrivers();
  for (const r of results) {
    if (r.ok) api.toast(`${r.previous ? 'Updated' : 'Imported'} ${r.name} ${r.version}${r.previous ? ` (was ${r.previous})` : ''}${r.redeployed ? ' · design redeployed' : ''}`);
    else api.toast(`${r.file}: ${(r.errors || ['import failed'])[0]}`, true, 9000);
  }
  return results;
}

export function pickAndImport(api) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.multiple = true; inp.accept = '.ccblock,.js,.json,.mjs';
  inp.onchange = () => { if (inp.files.length) importFiles([...inp.files], api).then(() => api.render()); };
  inp.click();
}

// Let a panel accept dropped block files.
export function dropTarget(el, api) {
  el.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); el.classList.add('dropping'); } });
  el.addEventListener('dragleave', () => el.classList.remove('dropping'));
  el.addEventListener('drop', e => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault(); el.classList.remove('dropping');
    importFiles([...e.dataTransfer.files], api).then(() => api.render());
  });
}

export function renderBlocks(main, api) {
  const { h } = api;
  const subBtn = (key, label) => h('button', { class: `blocks-subbtn${blocksMode === key ? ' active' : ''}`, onclick: () => { blocksMode = key; api.render(); } }, label);
  const body = h('div', { class: 'col fill', style: { overflow: 'hidden', display: 'flex', flexDirection: 'column' } });
  main.append(h('div', { style: { flex: '1', minWidth: '0', display: 'flex', flexDirection: 'column', minHeight: '0' } },
    h('div', { class: 'blocks-subnav' }, subBtn('imported', 'Imported blocks'), subBtn('build', 'Build a block')),
    body));
  if (blocksMode === 'build') renderBuilder(body, { ...api, backToImported: () => { blocksMode = 'imported'; api.render(); } });
  else renderImported(body, api);
}

async function renderImported(main, api) {
  const { h } = api;
  const pad = h('div', { class: 'pad', style: { maxWidth: '1100px' } });
  main.append(h('div', { class: 'col fill', style: { overflow: 'auto' } }, pad));
  dropTarget(pad, api);
  pad.append(h('h2', {}, 'Blocks'),
    h('div', { class: 'muted', style: { marginBottom: '12px' } }, 'Add new products without updating the app. A block is one file describing a product: its connection, controls and replies. Import it here (or drop it on this page or the schematic library), then drag it into the schematic like any other component. Importing a newer version of a block replaces the old one and redeploys any design that uses it.'),
    h('div', { style: { display: 'flex', gap: '8px', marginBottom: '16px' } },
      h('button', { class: 'primary', onclick: () => pickAndImport(api) }, 'Import block file…'),
      h('button', { class: 'ghost', onclick: () => { blocksMode = 'build'; api.render(); } }, 'Build a block…'),
      h('a', { class: 'ghost small', href: '/api/docs/blocks', target: '_blank', style: { alignSelf: 'center' } }, 'Block file format')));
  const data = await fetch('/api/blocks').then(r => r.json());
  // installed
  pad.append(h('h3', {}, `Imported blocks (${data.blocks.length})`));
  if (!data.blocks.length) pad.append(h('div', { class: 'muted' }, 'None yet. Build one with the Block Builder, or try an example below.'));
  else {
    const used = id => api.design().components.filter(c => c.type === `block:${id}`).map(c => c.id);
    const t = h('table', { class: 't' }, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Maker'), h('th', {}, 'Version'), h('th', {}, 'Type'), h('th', {}, 'Used by'), h('th', {})));
    for (const b of data.blocks.sort((a, z) => a.label.localeCompare(z.label))) {
      const u = used(b.id);
      t.append(h('tr', {},
        h('td', {}, h('strong', {}, b.label), h('div', { class: 'muted', style: { fontSize: '12px' } }, b.description || '')),
        h('td', {}, b.manufacturer || '—'), h('td', {}, b.version),
        h('td', {}, b.kind === 'code' ? 'Code' : 'Profile'),
        h('td', {}, u.length ? u.join(', ') : h('span', { class: 'muted' }, '—')),
        h('td', { style: { whiteSpace: 'nowrap' } },
          h('a', { class: 'ghost small', href: `/api/blocks/${b.id}/export`, download: '' }, 'Export'), ' ',
          h('button', { class: 'ghost small danger', disabled: u.length ? true : null, title: u.length ? 'Remove it from the design first' : 'Remove this block', onclick: async () => {
            if (!confirm(`Remove ${b.label}?`)) return;
            const r = await fetch(`/api/blocks/${b.id}`, { method: 'DELETE' }).then(x => x.json());
            if (!r.ok) api.toast((r.errors || ['Could not remove'])[0], true);
            await api.reloadDrivers(); api.render();
          } }, 'Remove'))));
    }
    pad.append(t);
  }
  if (data.problems.length) {
    pad.append(h('h3', {}, 'Files that did not load'));
    for (const p of data.problems) pad.append(h('div', { class: 'note', style: { borderColor: '#f5c2c0', background: '#fff5f5' } }, h('strong', {}, p.file), h('ul', {}, p.errors.map(e => h('li', {}, e)))));
  }
  // examples
  if (data.examples.length) {
    pad.append(h('h3', {}, 'Example blocks'), h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'Included to show the format and to use as starting points. Check each one against your unit before relying on it.'));
    const t = h('table', { class: 't' }, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Type'), h('th', {}, 'Version'), h('th', {})));
    for (const ex of data.examples) {
      const needsCode = ex.kind === 'code' && !data.allowCode;
      t.append(h('tr', {},
        h('td', {}, h('strong', {}, ex.name || ex.file), h('div', { class: 'muted', style: { fontSize: '12px' } }, ex.description || '')),
        h('td', {}, ex.kind === 'code' ? 'Code' : 'Profile'), h('td', {}, ex.version || ''),
        h('td', { style: { whiteSpace: 'nowrap' } }, h('button', { class: 'ghost small', disabled: needsCode ? true : null, title: needsCode ? 'Turn on "Allow code blocks" below first' : '', onclick: async () => {
          const r = await fetch(`/api/blocks/examples/${encodeURIComponent(ex.file)}/install`, { method: 'POST' }).then(x => x.json());
          await api.reloadDrivers();
          if (r.ok) api.toast(`${r.previous ? 'Updated' : 'Installed'} ${r.name} ${r.version}`); else api.toast((r.errors || ['Install failed'])[0], true, 9000);
          api.render();
        } }, ex.installed ? (ex.installed === ex.version ? 'Reinstall' : `Update (${ex.installed} → ${ex.version})`) : 'Install'))));
    }
    pad.append(t);
  }
  // code blocks switch
  const cfg = await fetch('/api/config').then(r => r.json());
  const box = h('input', { type: 'checkbox', checked: data.allowCode, onchange: async e => {
    if (e.target.checked && !confirm('Code blocks run program code inside the control app with full access to this Mac mini. Only import code blocks you wrote or trust (for example ones Claude made for you). Allow them?')) { e.target.checked = false; return; }
    await fetch('/api/config', { method: 'PUT', body: JSON.stringify({ ...cfg, blocks: { ...cfg.blocks, allowCode: e.target.checked } }) });
    await api.reloadDrivers(); api.render();
  } });
  pad.append(h('h3', {}, 'Code blocks'),
    h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, box, 'Allow code blocks (.ccblock.js)'),
    h('div', { class: 'muted', style: { marginTop: '6px', fontSize: '13px' } }, 'Most products only need a profile (.ccblock): a JSON description with no code in it, which is always safe to import. Code blocks are for protocols that need logic, like PJLink password hashing or checksums. They stay off until you allow them.'));
}

// Setup fields for an imported block: address, port and the block's own settings.
export function blockConfigEditor(c, box, api) {
  const { h, field, text, select, check } = api;
  const info = api.drivers().find(d => d.type === c.type);
  if (!info) { box.append(h('div', { class: 'note' }, `This design uses ${c.type.replace('block:', '')}, which isn't imported on this Mac mini. Import its block file on the Blocks tab.`)); return; }
  const cfg = c.config;
  if (info.description) box.append(h('div', { class: 'muted', style: { marginBottom: '8px' } }, info.description));
  if (info.connection?.type && info.connection.type !== 'none') {
    if (cfg.port == null && info.connection.port) cfg.port = info.connection.port;
    box.append(h('div', { class: 'row' },
      field('IP address (control LAN)', text(cfg, 'host', { placeholder: '192.168.51.x' })),
      field('Port', text(cfg, 'port', { type: 'number' }), info.connection.port ? `Default ${info.connection.port}` : '')));
  }
  const fields = (info.settings || []).map(s => {
    if (cfg[s.key] == null && s.default != null) cfg[s.key] = s.default;
    let inp;
    if (s.type === 'bool') inp = check(cfg, s.key);
    else if (s.type === 'enum') inp = select(cfg, s.key, (s.choices || []).map(x => [x, x]));
    else inp = text(cfg, s.key, { type: s.type === 'password' ? 'password' : (s.type === 'int' || s.type === 'float') ? 'number' : 'text', placeholder: s.placeholder || '' });
    return field(s.label || s.key, inp, s.hint || '');
  });
  if (fields.length) box.append(h('div', { class: 'row', style: { flexWrap: 'wrap' } }, fields));
  if (info.notes) box.append(h('div', { class: 'note' }, info.notes));
  box.append(h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } }, `${info.label} · ${info.manufacturer || ''} · block version ${info.version} (${info.kind === 'code' ? 'code' : 'profile'}). Changes to settings apply when you deploy.`));
}
