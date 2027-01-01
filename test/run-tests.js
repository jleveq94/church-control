// End-to-end tests: starts the runtime on test ports and drives it like panels, Companion and devices would.
// Run with: npm test
import { spawn, spawnSync } from 'node:child_process';
import { fakeGlobalCache } from '../server/emulators/globalcache.js';
import { fakeWattBox, fakeExtron, fakeShelly, fakePjlink, fakeSacnNode } from '../server/emulators/devices.js';
import { prontoToGc } from '../server/drivers/globalcache.js';
import * as snapshotDriver from '../server/drivers/snapshot.js';
import * as sacnDriver from '../server/drivers/sacn.js';
import { packet as sacnPacket, parse as sacnParse, multicastFor } from '../server/drivers/e131.js';
import { Engine } from '../server/engine.js';
import net from 'node:net';
import dgram from 'node:dgram';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { extractPdfText } from '../server/blocks/pdftext.js';
import { companionHtml, companionOptions } from '../server/companion-surface.js';
import { styleChoices, resolveStyle, placeGroup, enrolPlan, minSize } from '../web/designer/readout-model.js';
import { blankDraft, draftToProfile, draftToJson } from '../web/designer/block-gen.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
const HTTP = 18000 + Math.floor(Math.random() * 1000);
const QRC = HTTP + 1000;
const DEVICE = HTTP + 2000;
const base = `http://127.0.0.1:${HTTP}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0, failed = 0;
function ok(cond, name) { if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}`); } }

async function waitFor(fn, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); }
  return null;
}

// ---- build the audio engine if needed ----
const AUDIO = HTTP + 3000;
if (!fs.existsSync(path.join(ROOT, 'engine', 'build', 'ccaudio'))) {
  console.log('Building the audio engine (make)…');
  const mk = spawnSync('make', ['-C', path.join(ROOT, 'engine')], { stdio: 'inherit' });
  if (mk.status !== 0) { console.log('Audio engine build failed; audio tests will fail.'); }
}

// ---- start runtime (audio on a simulated device: no hardware needed) ----
const proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, CC_DATA: DATA, CC_HTTP_PORT: HTTP, CC_QRC_PORT: QRC, CC_AUDIO_PORT: AUDIO, CC_AUDIO_BACKEND: 'null', CC_AUDIO_CHANNELS: 8, CC_NO_DISCOVERY: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
proc.stdout.on('data', d => { serverLog += d; });
proc.stderr.on('data', d => { serverLog += d; });
await waitFor(() => serverLog.includes('Deployed'), 8000);

// ---- WebSocket client (acts like a touch panel) ----
const vals = {};
const ws = new WebSocket(`ws://127.0.0.1:${HTTP}/ws`);
await new Promise(r => ws.on('open', r));
ws.on('message', raw => { const m = JSON.parse(raw); if (m.t === 'vals') Object.assign(vals, m.vals); });
const wsSend = m => ws.send(JSON.stringify(m));
wsSend({ t: 'hello', station: 'Booth' });
wsSend({ t: 'sub', all: true });
const val = a => vals[a]?.v;

console.log('Demo design + panels');
const design = await fetch(`${base}/api/design`).then(r => r.json());
ok(design.components.some(c => c.id === 'Stage'), 'demo design loads on first run');
ok((await fetch(`${base}/p/Booth`)).status === 200, 'station URL /p/Booth serves the panel page');
const pd = await fetch(`${base}/api/panel?station=Booth`).then(r => r.json());
ok(pd.panel?.pages?.length === 3, 'station resolves to its panel with 3 pages');
ok((await fetch(`${base}/designer/`)).status === 200, 'designer page loads');
ok(await waitFor(() => val('Booth.online') === true), 'station shows online when a panel connects');

console.log('Controls');
wsSend({ t: 'set', addr: 'Stage.gain.1', value: -12.5 });
ok(await waitFor(() => val('Stage.gain.1') === -12.5), 'set a float from a panel');
ok(vals['Stage.gain.1'].s === '-12.5 dB', `string shows units (${vals['Stage.gain.1'].s})`);
wsSend({ t: 'setpos', addr: 'Stage.gain.2', pos: 1 });
ok(await waitFor(() => val('Stage.gain.2') === 12), 'fader position 1.0 = max (12 dB)');
wsSend({ t: 'set', addr: 'Stage.gain.3', value: 99 });
ok(await waitFor(() => val('Stage.gain.3') === 12), 'values clamp to the control range');
wsSend({ t: 'set', addr: 'Stage.mute.1', value: '1' });
ok(await waitFor(() => val('Stage.mute.1') === true), 'string "1" turns a bool on (Extron-style)');
wsSend({ t: 'step', addr: 'Stage.gain.1', by: 1 });
ok(await waitFor(() => val('Stage.gain.1') === -11.5), 'step button adds 1 dB');

console.log('Logic');
wsSend({ t: 'set', addr: 'Latch.toggle', value: true });
ok(await waitFor(() => val('Latch.out') === true), 'flip-flop toggles on');
wsSend({ t: 'set', addr: 'Latch.toggle', value: true });
ok(await waitFor(() => val('Latch.out') === false), 'flip-flop toggles off');

console.log('Snapshots');
wsSend({ t: 'set', addr: 'Scenes.ramp', value: 0 });
wsSend({ t: 'set', addr: 'Stage.gain.4', value: -20 });
await waitFor(() => val('Stage.gain.4') === -20);
wsSend({ t: 'set', addr: 'Scenes.save.1', value: true });
ok(await waitFor(() => val('Scenes.state.1') === 2), 'save snapshot 1 → state "loaded"');
wsSend({ t: 'set', addr: 'Stage.gain.4', value: 0 });
ok(await waitFor(() => val('Scenes.state.1') === 3), 'changing a member marks it "changed since load"');
wsSend({ t: 'set', addr: 'Scenes.load.1', value: true });
ok(await waitFor(() => val('Stage.gain.4') === -20), 'load snapshot 1 restores the value');
ok(await waitFor(() => val('Scenes.state.1') === 2), 'state returns to "loaded"');
wsSend({ t: 'set', addr: 'Stage.gain.4', value: 6 });
await waitFor(() => val('Stage.gain.4') === 6);
wsSend({ t: 'set', addr: 'Scenes.save.2', value: true });
await waitFor(() => val('Scenes.state.2') === 2);
wsSend({ t: 'set', addr: 'Scenes.load.1', value: true });
await waitFor(() => val('Stage.gain.4') === -20);
wsSend({ t: 'set', addr: 'Lights.service_start', value: true });
ok(await waitFor(() => val('Stage.gain.4') === 6), 'wire: Lights.service_start fires Scenes.load.2');
wsSend({ t: 'set', addr: 'Scenes.ramp', value: 1 });
wsSend({ t: 'set', addr: 'Scenes.load.1', value: true });
await sleep(400);
const mid = val('Stage.gain.4');
ok(mid < 6 && mid > -20, `ramped recall passes through in-between values (${mid?.toFixed?.(1)} dB at 0.4 s)`);
ok(await waitFor(() => val('Stage.gain.4') === -20, 3000), 'ramp lands on the saved value');
wsSend({ t: 'set', addr: 'Scenes.ramp', value: 0 });

console.log('Snapshots: Load next / previous');
wsSend({ t: 'set', addr: 'Scenes.load.1', value: true });
await waitFor(() => val('Stage.gain.4') === -20);
wsSend({ t: 'set', addr: 'Scenes.load_next', value: true });
ok(await waitFor(() => val('Stage.gain.4') === 6), 'Load next recalls the following snapshot');
wsSend({ t: 'set', addr: 'Scenes.load_previous', value: true });
ok(await waitFor(() => val('Stage.gain.4') === -20), 'Load previous recalls the one before');
wsSend({ t: 'set', addr: 'Scenes.load_previous', value: true });
await sleep(150);
ok(val('Stage.gain.4') === -20, 'Load previous stops at the first snapshot (no wrap)');

console.log('Global snapshot bank (built in, like Q-SYS)');
const liveMeta = await fetch(`${base}/api/live`).then(r => r.json());
const gmeta = (Array.isArray(liveMeta) ? liveMeta : []).find(c => c.id === 'Global');
const gnames = gmeta ? gmeta.controls.map(c => c.name) : [];
ok(!!gmeta, 'Global component is injected into the running design');
ok(gnames.includes('load_next') && gnames.includes('load_previous') && gnames.includes('save.1'), 'Global has Load next / previous and save slots');
ok(!gnames.includes('ramp'), 'Global has no ramp control (captures instantly, like Q-SYS)');
wsSend({ t: 'set', addr: 'Stage.gain.5', value: -5 });
await waitFor(() => val('Stage.gain.5') === -5);
wsSend({ t: 'set', addr: 'Global.save.1', value: true });
ok(await waitFor(() => val('Global.state.1') === 2), 'Global save captures the whole design');
wsSend({ t: 'set', addr: 'Stage.gain.5', value: 3 });
await waitFor(() => val('Stage.gain.5') === 3);
ok(await waitFor(() => val('Global.state.1') === 3), 'a changed control marks the Global snapshot "changed"');
wsSend({ t: 'set', addr: 'Global.load.1', value: true });
ok(await waitFor(() => val('Stage.gain.5') === -5), 'Global load restores a control in another component');

console.log('QRC-compatible API (what Companion / Crestron would use)');
const qrc = await qrcClient(QRC);
ok(qrc.first?.method === 'EngineStatus', 'sends EngineStatus on connect');
const comps = await qrc.call('Component.GetComponents', {});
ok(comps.result.some(c => c.Name === 'Stage') && !comps.result.some(c => c.Name === 'Latch'), 'lists only components with external access');
const ctrls = await qrc.call('Component.GetControls', { Name: 'Stage' });
ok(ctrls.result.Controls.some(c => c.Name === 'gain.5' && c.Type === 'Float' && c.ValueMin === -60), 'GetControls returns control types and ranges');
await qrc.call('Component.Set', { Name: 'Stage', Controls: [{ Name: 'gain.5', Value: -7 }] });
ok(await waitFor(() => val('Stage.gain.5') === -7), 'Component.Set changes the value seen by panels');
await qrc.call('ChangeGroup.AddComponentControl', { Id: 'cg1', Component: { Name: 'Stage', Controls: [{ Name: 'gain.6' }] } });
const first = await qrc.call('ChangeGroup.Poll', { Id: 'cg1' });
ok(first.result.Changes.length === 1, 'first poll returns every control in the group');
await qrc.call('ChangeGroup.AutoPoll', { Id: 'cg1', Rate: 0.1 });
wsSend({ t: 'set', addr: 'Stage.gain.6', value: -3 });
ok(await waitFor(() => qrc.pushes.some(p => p.params?.Changes?.some(c => c.Name === 'gain.6' && c.Value === -3))), 'AutoPoll pushes only what changed');
const bad = await qrc.call('Component.Get', { Name: 'Latch', Controls: [{ Name: 'out' }] });
ok(bad.error?.code === 7, 'hidden components are refused (error 7)');
const st = await qrc.call('StatusGet', {});
ok(String(st.result?.Platform).includes('Mac mini'), `StatusGet reports the Mac mini core (${st.result?.Platform})`);
const coreCtl = await qrc.call('Component.Get', { Name: 'Core', Controls: [{ Name: 'status' }, { Name: 'memory' }] });
ok(coreCtl.result?.Controls?.length === 2, 'QRC clients can read the Core status component');
qrc.close();

console.log('Mac mini core status');
ok(await waitFor(() => typeof val('Core.memory') === 'number' && val('Core.memory') > 0), `Core.memory reports usage (${val('Core.memory')}%)`);
ok(await waitFor(() => typeof val('Core.status') === 'string' && val('Core.status').length > 0), `Core.status reads "${val('Core.status')}"`);
ok(await waitFor(() => val('Core.panels') >= 1, 4000), 'Core.panels counts connected panels');
const drv = await fetch(`${base}/api/drivers`).then(r => r.json());
ok(!drv.some(d => d.type === 'qsys-core'), 'designer no longer offers a Q-SYS Core');
const reserved = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify({ ...design, components: [...design.components, { id: 'core', type: 'custom' }] }) }).then(r => r.json());
ok(!reserved.ok && reserved.errors.some(e => e.includes('reserved')), 'the code name "Core" is reserved for the Mac mini');

console.log('Q-SYS style properties: logic functions, gain ramp controls, fader range');
const d1 = structuredClone(design);
d1.components.push(
  { id: 'X3', type: 'logic', config: { kind: 'xor', inputs: 3 } },
  { id: 'Nand', type: 'logic', config: { kind: 'nand', inputs: 2 } },
  { id: 'One', type: 'logic', config: { kind: 'oneofn', inputs: 3 } },
  { id: 'Vol', type: 'dsp-gain', config: { channels: 2, minGain: -40, maxGain: 0, rampControls: true, rampMode: 'discrete', rampSteps: 4 } },
  { id: 'Fine', type: 'dsp-gain', config: { channels: 1, rampControls: true } });
ok((await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(d1) }).then(r => r.json())).ok, 'deploy a design with new logic functions and ramped gains');
const liveVal = async a => { const [c, ...n] = a.split('.'); return (await fetch(`${base}/api/live`).then(r => r.json())).find(x => x.id === c)?.controls.find(k => k.name === n.join('.'))?.value; };
ok(await waitFor(async () => (await liveVal('Nand.out')) === true && (await liveVal('X3.out')) === false && (await liveVal('One.out')) === false), 'NAND starts on; XOR and 1 of N start off');
wsSend({ t: 'set', addr: 'X3.in.1', value: true }); wsSend({ t: 'set', addr: 'One.in.1', value: true });
ok(await waitFor(() => val('X3.out') === true && val('One.out') === true), 'one input on: XOR and 1 of N turn on');
wsSend({ t: 'set', addr: 'X3.in.2', value: true }); wsSend({ t: 'set', addr: 'One.in.2', value: true });
ok(await waitFor(() => val('X3.out') === false && val('One.out') === false), 'two inputs on: XOR and 1 of N turn off');
wsSend({ t: 'set', addr: 'Nand.in.1', value: true }); wsSend({ t: 'set', addr: 'Nand.in.2', value: true });
ok(await waitFor(() => val('Nand.out') === false), 'NAND turns off when every input is on');
const volMeta = (await fetch(`${base}/api/live`).then(r => r.json())).find(c => c.id === 'Vol').controls.find(k => k.name === 'gain');
ok(volMeta.min === -40 && volMeta.max === 0, 'Min / Max Gain set the gain control\'s range');
wsSend({ t: 'set', addr: 'Vol.gain', value: -25 });
await waitFor(() => val('Vol.gain') === -25);
wsSend({ t: 'set', addr: 'Vol.increase', value: true }); wsSend({ t: 'set', addr: 'Vol.increase', value: false });
ok(await waitFor(() => val('Vol.gain') === -20 && val('Vol.step') === 2), 'discrete Increase moves to the next step up (−25 → −20 dB, step 2 of 4)');
wsSend({ t: 'set', addr: 'Vol.decrease', value: true }); wsSend({ t: 'set', addr: 'Vol.decrease', value: false });
ok(await waitFor(() => val('Vol.gain') === -30), 'discrete Decrease moves one step down');
wsSend({ t: 'set', addr: 'Fine.holdoff', value: 0.1 }); wsSend({ t: 'set', addr: 'Fine.time', value: 1 }); wsSend({ t: 'set', addr: 'Fine.gain', value: -30 });
await waitFor(() => val('Fine.gain') === -30);
wsSend({ t: 'set', addr: 'Fine.increase', value: true });
await new Promise(r => setTimeout(r, 500));
wsSend({ t: 'set', addr: 'Fine.increase', value: false });
const held = val('Fine.gain');
ok(held > -20 && held < 12, `holding continuous Increase ramps the gain (−30 → ${held?.toFixed?.(1)} dB in 0.5 s)`);
await new Promise(r => setTimeout(r, 300));
ok(val('Fine.gain') === held, 'letting go stops the ramp');

console.log('Editing the Core from other computers');
{
  const inf = await fetch(`${base}/api/info`).then(r => r.json());
  ok(inf.name && inf.host && inf.port === HTTP && Array.isArray(inf.addresses), `the Core says who it is and how to reach it ("${inf.name}" at ${inf.host}:${inf.port})`);
  const a = new WebSocket(`ws://127.0.0.1:${HTTP}/ws`), b = new WebSocket(`ws://127.0.0.1:${HTTP}/ws`);
  const seen = { a: [], b: [] };
  a.on('message', d => { const m = JSON.parse(d); if (m.t === 'designers') seen.a = m.list; });
  b.on('message', d => { const m = JSON.parse(d); if (m.t === 'designers') seen.b = m.list; });
  await Promise.all([new Promise(r => a.on('open', r)), new Promise(r => b.on('open', r))]);
  a.send(JSON.stringify({ t: 'hello', role: 'designer', client: "Jo's MacBook Air", id: 'aaa' }));
  b.send(JSON.stringify({ t: 'hello', role: 'designer', client: 'Booth iMac', id: 'bbb' }));
  ok(await waitFor(() => seen.a.length === 2 && seen.a.some(d => d.name === 'Booth iMac') && seen.b.some(d => d.name === "Jo's MacBook Air")), 'each designer sees which other computers have the design open');
  b.close();
  ok(await waitFor(() => seen.a.length === 1 && seen.a[0].id === 'aaa'), 'closing a designer takes it off the list');
  a.close();
  const cur = await fetch(`${base}/api/design`).then(r => r.json());
  const v0 = cur.version;
  const save = (q, d, who) => fetch(`${base}/api/design${q}`, { method: 'PUT', headers: who ? { 'X-CC-Client': who } : {}, body: JSON.stringify(d) });
  const r1 = await save(`?base=${v0}`, cur, "Jo's MacBook Air");
  const j1 = await r1.json();
  ok(r1.status === 200 && j1.version === v0 + 1, 'saving from the version the Core runs works');
  const stale = await save(`?base=${v0}`, cur, 'Booth iMac');
  const js = await stale.json();
  ok(stale.status === 409 && js.conflict && js.version === v0 + 1 && js.deployedBy === "Jo's MacBook Air", `a save started from an older version is refused, naming who saved last ("${js.errors?.[0]}")`);
  ok((await fetch(`${base}/api/design`).then(r => r.json())).version === v0 + 1, 'and the Core keeps running the newer design');
  const forced = await save(`?base=${v0}&force=1`, cur, 'Booth iMac');
  ok(forced.status === 200 && (await fetch(`${base}/api/design`).then(r => r.json())).deployedBy === 'Booth iMac', 'replacing it on purpose (force) works and records who saved');
  ok((await save('', cur)).status === 200, 'a save without a base version (scripts, older designers) still works');
}

console.log('Crestron TSW panels (CH5 shell)');
{
  const ssh2mod = await import('ssh2'); const { Server: SshServer, utils: sshUtils } = ssh2mod.default || ssh2mod;
  const cryptoMod = await import('node:crypto');
  const zlibMod = await import('node:zlib');
  // read a zip: name -> Buffer
  const unzip = buf => {
    const out = {}; let e = buf.length - 22;
    while (buf.readUInt32LE(e) !== 0x06054b50) e--;
    let off = buf.readUInt32LE(e + 16);
    for (let i = 0; i < buf.readUInt16LE(e + 10); i++) {
      const method = buf.readUInt16LE(off + 10), csize = buf.readUInt32LE(off + 20), nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32), loc = buf.readUInt32LE(off + 42);
      const name = buf.toString('utf8', off + 46, off + 46 + nlen);
      const start = loc + 30 + buf.readUInt16LE(loc + 26) + buf.readUInt16LE(loc + 28);
      const body = buf.subarray(start, start + csize);
      out[name] = method === 8 ? zlibMod.inflateRawSync(body) : Buffer.from(body);
      off += 46 + nlen + xlen + clen;
    }
    return out;
  };
  const dz = structuredClone(design);
  dz.stations = [{ id: 'Booth', name: 'Sound booth', panelId: dz.panels[0].id }];
  ok((await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(dz) }).then(r => r.json())).ok, 'deploy a design with a Booth station');
  const addrs = await fetch(`${base}/api/crestron/addresses`).then(r => r.json());
  ok(addrs.addresses.length > 0 && addrs.addresses.every(a => /^http:\/\/[^/]+:\d+$/.test(a)), `the Core suggests addresses panels can reach it on (${addrs.addresses.join(', ')})`);
  const r = await fetch(`${base}/api/crestron/ch5z?station=Booth&core=192.168.51.20`);
  const buf = Buffer.from(await r.arrayBuffer());
  ok(r.status === 200 && /filename="ChurchControl-Booth\.ch5z"/.test(r.headers.get('content-disposition')), 'download ChurchControl-Booth.ch5z for the station');
  const outer = unzip(buf), inner = outer['ChurchControl-Booth.ch5'] && unzip(outer['ChurchControl-Booth.ch5']);
  const man = outer['ChurchControl-Booth_manifest.json'] && JSON.parse(outer['ChurchControl-Booth_manifest.json']);
  ok(inner && man && man.projectname === 'ChurchControl-Booth.ch5' && man['sha-256'] === cryptoMod.createHash('sha256').update(outer['ChurchControl-Booth.ch5']).digest('hex'), 'the .ch5z holds the project (.ch5) and a manifest with its SHA-256, as Crestron\'s ch5-cli makes them');
  ok(inner && String(inner['appui/manifest']) === 'apptype:ch5' && String(inner['index.html']).includes('"url":"http://192.168.51.20:' + HTTP + '/p/Booth?shell=ch5"'), 'the project is a CH5 app whose page frames this Core\'s Booth station');
  ok(!/=>|\bconst\b|\blet\b|`/.test(String(inner['index.html']).split('<script>')[1]), 'the shell\'s script is plain ES5, for old panel firmware');
  // a fake TSW: SSH + SFTP, user admin / secret
  const hostKey = cryptoMod.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey;
  const panel = { files: {}, commands: [], dirs: [] };
  const STATUS = sshUtils.sftp.STATUS_CODE;
  const tsw = new SshServer({ hostKeys: [hostKey] }, client => {
    client.on('authentication', ctx => (ctx.method === 'password' && ctx.username === 'admin' && ctx.password === 'secret' ? ctx.accept() : ctx.reject(['password'])));
    client.on('session', accept => {
      const session = accept();
      session.on('exec', (acc, _rej, info) => { const st = acc(); panel.commands.push(info.command); st.write('Project load started\r\n'); st.exit(0); st.end(); });
      session.on('sftp', acc => {
        const sftp = acc(); const open = new Map(); let next = 0;
        sftp.on('MKDIR', (id, path) => { panel.dirs.push(path); sftp.status(id, STATUS.OK); });
        sftp.on('OPEN', (id, path) => { const h = Buffer.alloc(4); h.writeUInt32BE(next, 0); open.set(next++, { path, chunks: [] }); sftp.handle(id, h); });
        sftp.on('WRITE', (id, handle, offset, data) => { open.get(handle.readUInt32BE(0)).chunks.push(Buffer.from(data)); sftp.status(id, STATUS.OK); });
        sftp.on('FSTAT', (id) => sftp.attrs(id, { mode: 0o100644, size: 0, uid: 0, gid: 0, atime: 0, mtime: 0 }));
        sftp.on('CLOSE', (id, handle) => { const f = open.get(handle.readUInt32BE(0)); if (f) panel.files[f.path] = Buffer.concat(f.chunks); sftp.status(id, STATUS.OK); });
      });
    });
  });
  await new Promise(res => tsw.listen(0, '127.0.0.1', res));
  const tswPort = tsw.address().port;
  const send = body => fetch(`${base}/api/crestron/send`, { method: 'POST', body: JSON.stringify({ station: 'Booth', host: '127.0.0.1', port: tswPort, core: 'http://192.168.51.20', ...body }) }).then(x => x.json());
  const bad = await send({ username: 'admin', password: 'wrong' });
  ok(!bad.ok && /refused user "admin"/.test(bad.error), `a wrong panel password is reported plainly ("${bad.error}")`);
  const sent = await send({ username: 'admin', password: 'secret' });
  const up = panel.files['display/ChurchControl-Booth.ch5z'];
  ok(sent.ok && up && up.length > 500 && unzip(up)['ChurchControl-Booth_manifest.json'], `Send to panel uploads the project to the panel's display folder (${up ? up.length : 0} bytes)`);
  ok(panel.commands.includes('projectload') && sent.log.some(l => l.includes('Project load started')), 'then tells the panel to load it (projectload)');
  // a panel as a Companion surface: its own project, which talks to Companion rather than to this Core
  const cz = await fetch(`${base}/api/crestron/companion?name=Booth%20left&companion=192.168.1.20&cols=8&rows=4`);
  const czOuter = unzip(Buffer.from(await cz.arrayBuffer())), czIn = czOuter['Companion-Booth-left.ch5'] && unzip(czOuter['Companion-Booth-left.ch5']), page = String(czIn?.['index.html'] || '');
  ok(/filename="Companion-Booth-left\.ch5z"/.test(cz.headers.get('content-disposition')) && /"host":"192\.168\.1\.20","cols":8,"rows":4/.test(page) && String(czIn['appui/manifest']) === 'apptype:ch5', 'the Companion surface project downloads with Companion\'s address and an 8x4 grid');
  const script = page.split('<script>')[1].split('</script>')[0].replace(/(^|\s)\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/=>|\bconst\b|\blet\b|`|\bclass\s+\w+\s*\{/.test(script) && (() => { try { new Function(script); return true; } catch { return false; } })(), 'its script is plain ES5 and parses');
  const ca = companionOptions({ name: 'Booth left' }), cb = companionOptions({ name: 'Booth right' });
  ok(ca.id === companionOptions({ name: ' booth  LEFT ', host: '10.0.0.9' }).id && ca.id !== cb.id, 'the same panel name keeps its identity in Companion; another name is another surface');
  const odd = companionHtml({ name: '"</script><b>\n', host: 'x" onload=', cols: 999, rows: -4 });
  ok(odd.split('</script>').length === 2 && /"host":"","cols":12,"rows":1/.test(odd) && !odd.includes('onload='), 'odd names, addresses and sizes are cleaned up');
  const csend = b => fetch(`${base}/api/crestron/companion`, { method: 'POST', body: JSON.stringify({ name: 'Booth left', companion: '192.168.1.20', cols: 8, rows: 4, host: '127.0.0.1', port: tswPort, username: 'admin', password: 'secret', ...b }) }).then(x => x.json());
  panel.commands.length = 0;
  ok((await csend({})).ok && panel.files['display/Companion-Booth-left.ch5z']?.length > 1000 && panel.commands.includes('projectload'), 'Send to panel loads the Companion surface project');
  ok(/valid address for Companion/.test((await csend({ companion: 'not an address' })).error), 'a bad Companion address is caught before sending');
  const off = await fetch(`${base}/api/crestron/send`, { method: 'POST', body: JSON.stringify({ station: 'Booth', host: '127.0.0.1', port: 1, username: 'admin', password: 'x' }) }).then(x => x.json());
  ok(!off.ok && /SSH|refused|No answer/i.test(off.error), `a panel that isn't answering is reported plainly ("${off.error}")`);
  tsw.close();
}

console.log('Crestron panels (auto-enroll)');
{
  const cryptoMod = await import('node:crypto');
  const zlibMod = await import('node:zlib');
  const unzip = buf => {
    const out = {}; let e = buf.length - 22;
    while (buf.readUInt32LE(e) !== 0x06054b50) e--;
    let off = buf.readUInt32LE(e + 16);
    for (let i = 0; i < buf.readUInt16LE(e + 10); i++) {
      const method = buf.readUInt16LE(off + 10), csize = buf.readUInt32LE(off + 20), nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32), loc = buf.readUInt32LE(off + 42);
      const name = buf.toString('utf8', off + 46, off + 46 + nlen);
      const start = loc + 30 + buf.readUInt16LE(loc + 26) + buf.readUInt16LE(loc + 28);
      out[name] = method === 8 ? zlibMod.inflateRawSync(buf.subarray(start, start + csize)) : Buffer.from(buf.subarray(start, start + csize));
      off += 46 + nlen + xlen + clen;
    }
    return out;
  };
  const listPanels = () => fetch(`${base}/api/crestron/panels`).then(r => r.json()).then(j => j.panels);
  const enroll = token => fetch(`${base}/api/crestron/enroll?token=${token}`).then(r => r.json());

  // Add a panel the "download / load by hand" way (no SSH): the Core mints a token for it.
  const added = await fetch(`${base}/api/crestron/panels/add`, { method: 'POST', body: JSON.stringify({ label: 'Lobby TSW', core: 'http://192.168.51.20' }) }).then(r => r.json());
  ok(added.ok && /^[0-9a-f]{16}$/.test(added.token) && added.download.includes(added.token), 'adding a panel mints a token and a bootstrap download link');
  const token = added.token;
  ok((await listPanels()).some(p => p.token === token && p.label === 'Lobby TSW' && !p.online && !p.station), 'the new panel is listed, offline and unassigned');

  const bz = await fetch(`${base}/api/crestron/bootstrap?token=${token}&core=192.168.51.20`);
  const boot = Buffer.from(await bz.arrayBuffer());
  const bInner = unzip(boot)[`ChurchControl-Panel-${token}.ch5`];
  ok(bz.status === 200 && /filename="ChurchControl-Panel-/.test(bz.headers.get('content-disposition')) && bInner, 'the bootstrap .ch5z downloads as a CH5 project');
  ok(String(unzip(bInner)['index.html']).includes(`/enroll?token=${token}`), 'the bootstrap frames the Core\'s enrollment page for this panel (no station baked in)');

  ok((await enroll('deadbeefdeadbeef')).known === false, 'a panel the Core doesn\'t know enrolls as unknown (set it up first)');
  const h1 = await enroll(token);
  ok(h1.known && h1.station === '' && h1.label === 'Lobby TSW', 'our panel\'s heartbeat says it\'s known but not yet assigned to a station');
  ok((await listPanels()).find(p => p.token === token).online, 'after a heartbeat the panel shows online');

  const badAssign = await fetch(`${base}/api/crestron/panels/assign`, { method: 'POST', body: JSON.stringify({ token, station: 'Nope' }) }).then(r => r.json());
  ok(!badAssign.ok, 'you can\'t assign a panel to a station that doesn\'t exist');
  ok((await fetch(`${base}/api/crestron/panels/assign`, { method: 'POST', body: JSON.stringify({ token, station: 'Booth' }) }).then(r => r.json())).ok, 'assign the panel to the Booth station');
  const h2 = await enroll(token);
  ok(h2.station === 'Booth' && h2.stationName === 'Sound booth', 'now the panel\'s heartbeat tells it to show the Booth station (switched live, no re-load)');

  ok((await fetch(`${base}/api/crestron/panels/label`, { method: 'POST', body: JSON.stringify({ token, label: 'Narthex' }) }).then(r => r.json())).ok && (await enroll(token)).label === 'Narthex', 'renaming the panel sticks');

  ok((await fetch(`${base}/api/crestron/panels/forget`, { method: 'POST', body: JSON.stringify({ token }) }).then(r => r.json())).ok, 'forget the panel');
  ok((await enroll(token)).known === false && !(await listPanels()).some(p => p.token === token), 'a forgotten panel is gone and enrolls as unknown again');

  // Add a panel over the network (SSH): a fake TSW that also answers `hostname`.
  const hostKey = cryptoMod.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey;
  const ssh2mod = await import('ssh2'); const { Server: SshServer, utils: sshUtils } = ssh2mod.default || ssh2mod;
  const STATUS = sshUtils.sftp.STATUS_CODE;
  const panel = { files: {} };
  const tsw = new SshServer({ hostKeys: [hostKey] }, client => {
    client.on('authentication', ctx => (ctx.method === 'password' && ctx.username === 'admin' && ctx.password === 'secret' ? ctx.accept() : ctx.reject(['password'])));
    client.on('session', accept => {
      const session = accept();
      session.on('exec', (acc, _r, info) => { const st = acc(); st.write(/hostname/.test(info.command) ? 'tsw-lobby\r\n' : 'Project load started\r\n'); st.exit(0); st.end(); });
      session.on('sftp', acc => {
        const sftp = acc(); const open = new Map(); let next = 0;
        sftp.on('MKDIR', id => sftp.status(id, STATUS.OK));
        sftp.on('OPEN', (id, path) => { const h = Buffer.alloc(4); h.writeUInt32BE(next, 0); open.set(next++, { path, chunks: [] }); sftp.handle(id, h); });
        sftp.on('WRITE', (id, handle, _o, data) => { open.get(handle.readUInt32BE(0)).chunks.push(Buffer.from(data)); sftp.status(id, STATUS.OK); });
        sftp.on('FSTAT', id => sftp.attrs(id, { mode: 0o100644, size: 0, uid: 0, gid: 0, atime: 0, mtime: 0 }));
        sftp.on('CLOSE', (id, handle) => { const f = open.get(handle.readUInt32BE(0)); if (f) panel.files[f.path] = Buffer.concat(f.chunks); sftp.status(id, STATUS.OK); });
      });
    });
  });
  await new Promise(res => tsw.listen(0, '127.0.0.1', res));
  const net = await fetch(`${base}/api/crestron/panels/add`, { method: 'POST', body: JSON.stringify({ label: 'over the wire', host: '127.0.0.1', port: tsw.address().port, username: 'admin', password: 'secret', core: 'http://192.168.51.20' }) }).then(r => r.json());
  const upKey = Object.keys(panel.files).find(k => k.startsWith('display/ChurchControl-Panel-'));
  ok(net.ok && upKey && unzip(panel.files[upKey])[`ChurchControl-Panel-${net.token}.ch5`], 'Add over the network sends the bootstrap to the panel over SSH');
  ok((await listPanels()).find(p => p.token === net.token).host === 'tsw-lobby', 'the Core reads the panel\'s host name while it\'s connected, to label it');
  tsw.close();
  await fetch(`${base}/api/crestron/panels/forget`, { method: 'POST', body: JSON.stringify({ token: net.token }) });
}

console.log('System mute');
{
  const meta = (await fetch(`${base}/api/live`).then(r => r.json())).find(c => c.id === 'Core').controls.find(k => k.name === 'system_mute');
  ok(meta && meta.type === 'bool' && meta.mode === 'rw' && meta.value === false, 'the Core has a System mute control, off to start');
  wsSend({ t: 'set', addr: 'Core.system_mute', value: true });
  ok(await waitFor(async () => (await fetch(`${base}/api/audio`).then(r => r.json())).systemMute === true, 6000), 'turning it on mutes every Dante output in the audio engine');
  wsSend({ t: 'set', addr: 'Core.system_mute', value: false });
  ok(await waitFor(async () => (await fetch(`${base}/api/audio`).then(r => r.json())).systemMute === false, 6000), 'and turning it off unmutes them');
}

console.log('Sequencer and When blocks');
{
  const { whenWindows } = await import('../server/drivers/logic.js');
  const sun9 = new Date(2026, 11, 20, 9, 30); // a Sunday, 09:30
  const w = whenWindows(sun9, { days: [true, false, false, false, false, false, false], hour: 9, minute: 0, duration: 60 });
  ok(w.some(x => x.start <= sun9 && sun9 < x.end) && w.every(x => x.start.getDay() === 0), 'When windows: Sunday 09:00 for an hour covers 09:30, and only Sundays are listed');
  const late = whenWindows(new Date(2026, 11, 21, 0, 30), { days: [true, false, false, false, false, false, false], hour: 23, minute: 0, duration: 120 });
  ok(late.some(x => x.start <= new Date(2026, 11, 21, 0, 30) && new Date(2026, 11, 21, 0, 30) < x.end), 'a window that runs past midnight is still active the next morning');
  const now = new Date();
  const d3 = structuredClone(design);
  d3.components.push(
    { id: 'Seq', type: 'logic', config: { kind: 'sequencer', steps: 3, stepDelay: 0.3 } },
    { id: 'Sched', type: 'logic', config: { kind: 'when', hour: now.getHours(), minute: now.getMinutes(), duration: 5 } },
    { id: 'Never', type: 'logic', config: { kind: 'when', days: [], hour: 3, minute: 0, duration: 5 } });
  ok((await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(d3) }).then(r => r.json())).ok, 'deploy a design with a sequencer and two When blocks');
  const seqMeta = (await fetch(`${base}/api/live`).then(r => r.json())).find(c => c.id === 'Seq').controls.map(k => k.name);
  ok(['start', 'off', 'stop', 'loop', 'out.1', 'out.3', 'delay.2', 'length.3', 'enable.2', 'running', 'done'].every(n => seqMeta.includes(n)), 'the sequencer has start / off / stop, loop and per-step outputs, delays, lengths and enables');
  wsSend({ t: 'set', addr: 'Seq.start', value: true });
  ok(await waitFor(() => val('Seq.out.1') === true && val('Seq.out.3') !== true, 1000), 'Start turns step 1 on first');
  ok(await waitFor(() => val('Seq.out.2') === true && val('Seq.out.3') === true && val('Seq.out.1') === true, 3000), 'then steps 2 and 3 follow, each after its delay');
  ok(await waitFor(() => val('Seq.running') === false, 2000), 'running goes off at the end');
  wsSend({ t: 'set', addr: 'Seq.off', value: true });
  ok(await waitFor(() => val('Seq.out.3') === false && val('Seq.out.1') === true, 1000), 'Off turns the last step off first');
  ok(await waitFor(() => val('Seq.out.1') === false && val('Seq.out.2') === false, 3000), 'and step 1 last');
  wsSend({ t: 'set', addr: 'Seq.enable.2', value: false });
  wsSend({ t: 'set', addr: 'Seq.start', value: true });
  ok(await waitFor(() => val('Seq.out.3') === true, 3000) && val('Seq.out.2') !== true, 'a step that is not enabled is skipped');
  ok(await waitFor(() => val('Sched.active') === true, 3000), `When is active inside its window (next: ${val('Sched.next')})`);
  ok(val('Never.active') !== true && /Never/.test(val('Never.next') || ''), `When with no days ticked never runs ("${val('Never.next')}")`);
  wsSend({ t: 'set', addr: 'Sched.enable', value: false });
  ok(await waitFor(() => val('Sched.active') === false && val('Sched.next') === 'Off', 3000), 'turning When off ends the window and shows "Off"');
}

console.log('Q-SYS bridge driver (pointed at this core\'s own QRC API) + TCP device driver');
const device = await fakeDevice(DEVICE);
const d2 = structuredClone(design);
d2.components.push({ id: 'Bridge', type: 'qsys-core', config: { host: '127.0.0.1', port: QRC, components: 'Stage' } });
d2.components.push({ id: 'Projector', type: 'tcp-device', config: { protocol: 'tcp', host: '127.0.0.1', port: DEVICE, delimiter: 'cr', commands: [{ name: 'power_on', string: 'PWR ON\\r' }, { name: 'power_off', string: 'PWR OFF\\r' }], controls: [{ name: 'power', type: 'bool' }], feedback: [{ match: 'PWR=(\\d)', control: 'power', value: '$1' }] } });
const dep = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(d2) }).then(r => r.json());
ok(dep.ok, 'deploy a design with a Q-SYS bridge and a TCP device');
ok(await waitFor(() => val('Bridge.connected') === true, 8000), 'Q-SYS driver connects and imports components');
ok(await waitFor(() => val('Bridge.Stage:gain.5') === -7), 'imported control carries the live value');
wsSend({ t: 'set', addr: 'Bridge.Stage:gain.7', value: -30 });
ok(await waitFor(() => val('Stage.gain.7') === -30), 'setting through the driver changes the other system');
wsSend({ t: 'set', addr: 'Stage.gain.8', value: -9 });
ok(await waitFor(() => val('Bridge.Stage:gain.8') === -9), 'changes on the other system flow back through the change group');
ok(await waitFor(() => val('Projector.connected') === true), 'TCP device connects');
wsSend({ t: 'set', addr: 'Projector.power_on', value: true });
ok(await waitFor(() => device.received.includes('PWR ON\r')), 'command button sends "PWR ON\\r"');
ok(await waitFor(() => val('Projector.power') === true), 'feedback rule PWR=(\\d) sets the power control');
ok(await waitFor(() => val('Stage.gain.4') === -20), 'live values survive a redeploy');

console.log('Audio: the Mac mini as the DSP');
const audio = await waitFor(async () => { const a = await fetch(`${base}/api/audio`).then(r => r.json()); return a.state === 'running' && a; }, 8000);
ok(!!audio, `audio engine runs (${audio?.text})`);
ok(await waitFor(() => val('Core.audio_ok') === true, 4000), 'Core.audio_ok shows the engine running');
await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(design) }); // back to the demo design (with audio)
ok(await waitFor(() => val('SpeechEQ.band.1.type') === 'High pass'), 'starting values from the design apply (speech EQ high-pass)');
ok(await waitFor(() => typeof val('DanteOut.meter.1') === 'number' && val('DanteOut.meter.1') <= -59), 'output meters read silence before the tone is on');
wsSend({ t: 'set', addr: 'Tone.mute', value: false });
ok(await waitFor(() => val('DanteOut.meter.1') > -50, 5000), `test tone flows Tone → Main mixer → level → EQ → limiter → Dante out 1 (${val('DanteOut.meter.1')} dB)`);
ok(await waitFor(() => val('DanteOut.meter.3') <= -59), 'lobby output stays quiet: the tone isn\'t routed there');
// Flags (Q-SYS signal names) across schematic pages: replace the Tone → Main wire with a pair of flags.
const df = structuredClone(design);
df.schematicPages = [{ id: 'p1', name: 'Audio' }, { id: 'p2', name: 'Test gear' }];
df.audioWires = df.audioWires.filter(w => !(w.from === 'Tone' && w.to === 'Main'));
const toneComp = df.components.find(c => c.id === 'Tone'), mainComp = df.components.find(c => c.id === 'Main');
toneComp.ui = { ...(toneComp.ui || {}), page: 'p2', flags: { 'a:out:0': 'Test Tone' } };
mainComp.ui = { ...(mainComp.ui || {}), flags: { 'a:in:7': 'test tone' } };
const latchComp = df.components.find(c => c.id === 'Latch'), stageComp = df.components.find(c => c.id === 'Stage');
latchComp.ui = { ...(latchComp.ui || {}), page: 'p2', flags: { 'c:out:out': 'Stage mute' } };
stageComp.ui = { ...(stageComp.ui || {}), flags: { 'c:in:mute.2': 'Stage Mute' } };
ok((await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(df) }).then(r => r.json())).ok, 'deploy a design whose tone reaches the mixer by flag, from another page');
const dfLive = await fetch(`${base}/api/design`).then(r => r.json());
ok(dfLive.audioWires.some(w => w.flag && w.from === 'Tone' && w.fromPin === 1 && w.to === 'Main' && w.toPin === 8), 'the Core turns the flag pair into an audio wire (names are not case sensitive)');
ok(await waitFor(() => val('DanteOut.meter.1') > -50, 5000), 'the tone still reaches Dante out 1 through the flag');
const latchWant = !val('Latch.out');
wsSend({ t: 'set', addr: 'Latch.toggle', value: true });
ok(await waitFor(() => !!val('Latch.out') === latchWant && !!val('Stage.mute.2') === latchWant), 'a control flag links Latch.out to Stage.mute.2 across pages');
wsSend({ t: 'set', addr: 'Latch.toggle', value: true });
const dup = structuredClone(df);
dup.components.find(c => c.id === 'SpeechEQ').ui = { ...(dup.components.find(c => c.id === 'SpeechEQ').ui || {}), flags: { 'a:out:0': 'TEST TONE' } };
await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(dup) });
const dupLive = await fetch(`${base}/api/design`).then(r => r.json());
ok(!dupLive.audioWires.some(w => w.flag && w.to === 'Main' && w.toPin === 8), 'two outputs with the same flag name connect nothing');
const flagChk = await fetch(`${base}/api/check`).then(r => r.json());
ok(flagChk.warnings.some(x => x.includes('Flag "TEST TONE"') && x.includes('unique')), 'Check Design reports the duplicate output flag');
await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(design) }); // back to the demo
ok(await waitFor(() => val('DanteOut.meter.1') > -50, 5000), 'back on the demo design, the tone flows by wire again');
wsSend({ t: 'set', addr: 'MainLevel.mute', value: true });
ok(await waitFor(() => val('DanteOut.meter.1') <= -59, 4000), 'muting the main level silences Dante out 1');
wsSend({ t: 'set', addr: 'MainLevel.mute', value: false });
ok(await waitFor(() => val('DanteOut.meter.1') > -50, 4000), 'unmute brings it back');
const before = val('DanteOut.meter.1');
wsSend({ t: 'set', addr: 'MainLevel.gain', value: -30 });
ok(await waitFor(() => val('DanteOut.meter.1') < before - 12, 4000), `turning the main fader down 20 dB lowers the meter (${before} → ${val('DanteOut.meter.1')} dB)`);
const q2 = await qrcClient(QRC);
await q2.call('Component.Set', { Name: 'Main', Controls: [{ Name: 'crosspoint.8.1.on', Value: 0 }] });
ok(await waitFor(() => val('DanteOut.meter.1') <= -59, 4000), 'Companion/Crestron over QRC can switch a mixer crosspoint off');
q2.close();
wsSend({ t: 'set', addr: 'Main.crosspoint.8.1.on', value: true }); wsSend({ t: 'set', addr: 'MainLevel.gain', value: -10 });
const twoSrc = structuredClone(design); twoSrc.audioWires.push({ from: 'DanteIn', fromPin: 8, to: 'Main', toPin: 1 });
const r2 = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(twoSrc) }).then(r => r.json());
ok(!r2.ok && r2.errors.some(e => e.includes('two sources')), 'deploy refuses two audio sources on one input');
const loopD = structuredClone(design);
loopD.audioWires = loopD.audioWires.filter(w => !(w.to === 'Speech' && w.toPin === 1));
loopD.audioWires.push({ from: 'MainLimit', fromPin: 1, to: 'Speech', toPin: 1 });
const r3 = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(loopD) }).then(r => r.json());
ok(!r3.ok && r3.errors.some(e => e.includes('feedback loop')), `deploy refuses an audio feedback loop`);
ok(await waitFor(() => val('DanteOut.meter.1') > -50, 4000), 'audio keeps running after a refused deploy');
wsSend({ t: 'set', addr: 'Tone.mute', value: true });
wsSend({ t: 'setpos', addr: 'SpeechEQ.band.2.frequency', pos: 0.5 });
ok(await waitFor(() => Math.abs(val('SpeechEQ.band.2.frequency') - 632.5) < 1), `EQ frequency faders use a log taper (half way = ${Math.round(val('SpeechEQ.band.2.frequency'))} Hz)`);

wsSend({ t: 'set', addr: 'Pulpit.band.4.gain', value: 4 });
ok(await waitFor(() => val('Pulpit.band.4.gain') === 4 && val('Pulpit.hpf.bypass') === false && val('Pulpit.hpf.slope') === '24 dB/oct'), 'channel strips load their starting values and take changes');

console.log('Global Caché relays, sensors, IR and RS-232 (against a simulated unit)');
const gc1 = fakeGlobalCache({ model: 'itach-ip2cc' }), gc2 = fakeGlobalCache({ model: 'flex-relay' });
const p1 = await gc1.listen(), p2 = await gc2.listen();
const gcDesign = structuredClone(design);
gcDesign.components.push(
  { id: 'Power', type: 'globalcache', label: 'Stage power', access: 'external', config: { host: '127.0.0.1', port: p1.port, model: 'itach-ip2cc', pollSeconds: 1, sequenceStep: 0.3, restoreOnReconnect: true,
    relays: [{ label: 'Stage power strip', sequence: true, pulseMs: 300 }, { label: 'Amp rack', sequence: true }, { label: 'Screen down', sequence: false, pulseMs: 250 }] } },
  { id: 'Flex', type: 'globalcache', config: { host: '127.0.0.1', port: p2.port, model: 'flex-relay', pollSeconds: 1, sensors: [{ label: 'Door' }] } },
  { id: 'Proj', type: 'globalcache', config: { host: '127.0.0.1', port: p2.port, serialTcpPort: p1.serialPort, model: 'itach-ip2sl', serialBaud: '9600', serialFlow: 'FLOW_NONE', serialParity: 'PARITY_NO',
    serialCommands: [{ name: 'power_on', string: 'PWR ON\\r' }] } });
let gr = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(gcDesign) }).then(r => r.json());
ok(gr.ok, 'design with two Global Caché units deploys');
ok(await waitFor(() => val('Power.connected') === true && val('Power.version') === '710-1005-05', 4000), `connects and reads firmware (${val('Power.version')})`);
ok(String(val('Power.status')).includes('iTach IP2CC'), `status names the model: "${val('Power.status')}"`);
wsSend({ t: 'set', addr: 'Power.relay.2', value: true });
ok(await waitFor(() => gc1.state['1:2'] === 1), 'relay.2 on → setstate,1:2,1 closes relay 2 on the unit');
wsSend({ t: 'set', addr: 'Power.relay.2', value: false });
ok(await waitFor(() => gc1.state['1:2'] === 0), 'relay.2 off opens it again');
gc1.log.length = 0;
wsSend({ t: 'set', addr: 'Power.relay.3.pulse', value: true });
ok(await waitFor(() => gc1.log.some(l => l.cmd === 'setstate,1:3,1')) && await waitFor(() => gc1.log.some(l => l.cmd === 'setstate,1:3,0'), 2000), 'relay.3.pulse closes the relay, then opens it');
const on = gc1.log.find(l => l.cmd === 'setstate,1:3,1'), offC = gc1.log.find(l => l.cmd === 'setstate,1:3,0');
ok(offC.t - on.t >= 230 && offC.t - on.t < 600, `pulse length follows the setting (${offC.t - on.t} ms for 250 ms)`);
gc1.log.length = 0;
wsSend({ t: 'set', addr: 'Power.sequence.on', value: true });
ok(await waitFor(() => gc1.state['1:1'] === 1 && gc1.state['1:2'] === 1 && val('Power.sequence.state') === 'On', 3000), 'sequence.on powers up the sequenced relays');
const seqOn = gc1.log.filter(l => /^setstate,1:[12],1$/.test(l.cmd));
ok(seqOn[0].cmd === 'setstate,1:1,1' && seqOn[1].cmd === 'setstate,1:2,1' && seqOn[1].t - seqOn[0].t >= 250, `in order, a step apart (${seqOn[1].t - seqOn[0].t} ms), and "Screen down" (not in sequence) is left alone: ${gc1.state['1:3'] === 0}`);
gc1.log.length = 0;
wsSend({ t: 'set', addr: 'Power.sequence.off', value: true });
ok(await waitFor(() => gc1.state['1:1'] === 0 && gc1.state['1:2'] === 0, 3000), 'sequence.off powers down');
const seqOff = gc1.log.filter(l => /^setstate,1:[12],0$/.test(l.cmd));
ok(seqOff[0].cmd === 'setstate,1:2,0' && seqOff[1].cmd === 'setstate,1:1,0', 'in reverse order (amps first, then the stage power)');
wsSend({ t: 'set', addr: 'Power.relay.1', value: true });
await waitFor(() => gc1.state['1:1'] === 1);
gc1.reboot();
ok(gc1.state['1:1'] === 0, 'simulated power cut: the unit forgets its relay');
ok(await waitFor(() => gc1.state['1:1'] === 1 && val('Power.connected') === true, 6000), 'after it comes back, the app reconnects and switches relay 1 back on');
ok(await waitFor(() => val('Flex.connected') === true && !val('Flex.sensor.1'), 4000), 'Flex unit connects; door sensor reads open');
gc2.setSensor('2:1', 1);
ok(await waitFor(() => val('Flex.sensor.1') === true, 3000), 'closing the contact on sensor 1 shows up within the poll time');
wsSend({ t: 'set', addr: 'Flex.relay.4', value: true });
ok(await waitFor(() => gc2.state['1:4'] === 1), 'Flex relay 4 switches (setstate,1:4,1)');
ok(await waitFor(() => gc2.log.some(l => l.cmd === 'set_SERIAL,1:1,9600,FLOW_NONE,PARITY_NO')), 'IP2SL: serial settings are sent on connect (set_SERIAL,1:1,9600,…)');
wsSend({ t: 'set', addr: 'Proj.serial.power_on', value: true });
ok(await waitFor(() => gc1.serialRx.join('').includes('PWR ON\r')) && await waitFor(() => val('Proj.serial.rx') === 'OK'), 'RS-232 command button sends "PWR ON" + CR through port 4999 and shows the reply');
ok(prontoToGc('0000 006D 0002 0000 0157 00AC 0015 0016') === '38029,1,1,343,172,21,22', `Pronto hex converts to Global Caché timing (${prontoToGc('0000 006D 0002 0000 0157 00AC 0015 0016')})`);
const qg = await qrcClient(QRC);
await qg.call('Component.Set', { Name: 'Power', Controls: [{ Name: 'relay.2', Value: 1 }] });
ok(await waitFor(() => gc1.state['1:2'] === 1), 'Companion/Crestron can switch a relay over QRC (Power.relay.2)');
qg.close();
await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(design) });
gc1.close(); gc2.close();

console.log('Imported blocks (new products as files, no rebuild)');
const bl = await fetch(`${base}/api/blocks`).then(r => r.json());
ok(bl.blocks.length === 0 && bl.examples.length === 5 && !bl.allowCode, `starts with no imported blocks, ${bl.examples.length} examples, code blocks off`);
const imp = (name, text) => fetch(`${base}/api/blocks/import?name=${encodeURIComponent(name)}`, { method: 'POST', body: text }).then(r => r.json());
let r1 = await imp('broken.ccblock', '{ "format": "church-control-block", "formatVersion": 1, "name": "x" }');
ok(!r1.ok && r1.errors.some(e => e.includes('"id"')) && r1.errors.some(e => e.includes('controls')), `a broken file is refused with clear reasons (${r1.errors.length} problems listed)`);
r1 = await imp('regex.ccblock', JSON.stringify({ format: 'church-control-block', formatVersion: 1, id: 'bad-regex', name: 'Bad', version: '1.0.0', connection: { type: 'tcp', port: 23 }, controls: [{ name: 'x', type: 'string', mode: 'r' }], feedback: [{ match: '(unclosed', set: { x: '$1' } }] }));
ok(!r1.ok && r1.errors[0].includes('regular expression'), `a bad pattern is caught: "${r1.errors[0].slice(0, 70)}…"`);
r1 = await imp('notjson.ccblock', 'hello');
ok(!r1.ok && r1.errors[0].startsWith('Not valid JSON'), 'not-JSON is refused');
const pjText = fs.readFileSync(path.join(ROOT, 'blocks/examples/pjlink-projector.ccblock.js'), 'utf8');
r1 = await imp('pjlink-projector.ccblock.js', pjText);
ok(!r1.ok && r1.errors[0].includes('Code blocks are turned off'), 'a code block is refused while code blocks are off');
const inst = f => fetch(`${base}/api/blocks/examples/${f}/install`, { method: 'POST' }).then(r => r.json());
const w1 = await inst('snapav-wattbox-ip.ccblock'), s1 = await inst('shelly-gen2-relay.ccblock');
const e1 = await imp('extron-sis-switcher.ccblock', fs.readFileSync(path.join(ROOT, 'blocks/examples/extron-sis-switcher.ccblock'), 'utf8'));
ok(w1.ok && s1.ok && e1.ok, 'WattBox and Shelly examples install; the Extron file imports by upload');
const drv3 = await fetch(`${base}/api/drivers`).then(r => r.json());
ok(['block:snapav-wattbox-ip', 'block:shelly-gen2-relay', 'block:extron-sis-switcher'].every(t => drv3.some(d => d.type === t && d.group === "imported")), 'they show up as components right away, without a restart');
await fetch(`${base}/api/config`, { method: 'PUT', body: JSON.stringify({ blocks: { allowCode: true } }) });
const pjImp = await imp('pjlink-projector.ccblock.js', pjText);
ok(pjImp.ok && pjImp.kind === 'code', 'with code blocks allowed, the PJLink code block imports');
const wb = await fakeWattBox({ outlets: 4 }), ex = await fakeExtron(), sh = await fakeShelly({ channels: 2 }), pj = await fakePjlink({ password: 'church' });
const bd = structuredClone(design);
bd.components.push(
  { id: 'Rack', type: 'block:snapav-wattbox-ip', access: 'external', config: { host: '127.0.0.1', port: wb.port, username: 'wattbox', password: 'secret', outlets: 4, resetDelay: 5 } },
  { id: 'Matrix', type: 'block:extron-sis-switcher', config: { host: '127.0.0.1', port: ex.port, inputs: 8, outputs: 4, password: '' } },
  { id: 'Lobby', type: 'block:shelly-gen2-relay', config: { host: '127.0.0.1', port: sh.port, channels: 2 } },
  { id: 'Proj', type: 'block:pjlink-projector', config: { host: '127.0.0.1', port: pj.port, password: 'church', pollSeconds: 3 } });
const bdr = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(bd) }).then(r => r.json());
ok(bdr.ok, 'a design using all four imported blocks deploys');
ok(await waitFor(() => val('Rack.connected') === true && val('Rack.model') === 'WB-800-IPVM-6', 5000), `WattBox: logs in over telnet and reads the model (${val('Rack.model')})`);
ok(await waitFor(() => val('Rack.volts') === 119.8 && val('Rack.watts') === 248), 'WattBox: power status parsed (119.8 V, 248 W)');
wsSend({ t: 'set', addr: 'Rack.outlet.2', value: true });
ok(await waitFor(() => wb.state[1] === 1) && wb.log.includes('!OutletSet=2,ON'), 'WattBox: outlet.2 on sends !OutletSet=2,ON');
wsSend({ t: 'set', addr: 'Rack.outlet.3.reset', value: true });
ok(await waitFor(() => wb.log.includes('!OutletSet=3,RESET,5')), 'WattBox: outlet.3.reset sends !OutletSet=3,RESET,5');
ok(await waitFor(() => val('Matrix.connected') === true && val('Matrix.firmware') === '1.05', 5000), 'Extron: no password prompt, carries on after 3 s, reads firmware 1.05');
wsSend({ t: 'set', addr: 'Matrix.output.2.source', value: 3 });
ok(await waitFor(() => ex.ties['2'] === 3 && ex.log.includes('3*2!')), 'Extron: output.2.source = 3 sends 3*2!');
ok(await waitFor(() => val('Matrix.output.2.source') === 3), 'Extron: the "Out2 In3 All" reply updates output 2');
wsSend({ t: 'set', addr: 'Lobby.relay.2', value: true });
ok(await waitFor(() => sh.out[1] === true && sh.log.includes('/rpc/Switch.Set?id=1&on=true')), 'Shelly: relay.2 on → GET /rpc/Switch.Set?id=1&on=true');
ok(await waitFor(() => val('Lobby.relay.2.watts') === 42.5 && val('Lobby.relay.2') === true, 4000), 'Shelly: polling reads relay 2 state and 42.5 W from JSON');
ok(await waitFor(() => val('Proj.name') === 'Sanctuary Projector' && val('Proj.lamp_hours') === 1234, 5000), 'PJLink: password digest accepted; name and lamp hours read');
wsSend({ t: 'set', addr: 'Proj.power', value: true });
ok(await waitFor(() => pj.state.power === 1 && val('Proj.power_state') === 'On', 6000), 'PJLink: power on → %1POWR 1, state reads On');
wsSend({ t: 'set', addr: 'Proj.input', value: '32' });
ok(await waitFor(() => pj.state.input === '32'), 'PJLink: input 32 selected');
const qb = await qrcClient(QRC);
await qb.call('Component.Set', { Name: 'Rack', Controls: [{ Name: 'outlet.4', Value: 1 }] });
ok(await waitFor(() => wb.state[3] === 1), 'Companion/Crestron can switch an imported block over QRC (Rack.outlet.4)');
qb.close();
const wbText = fs.readFileSync(path.join(ROOT, 'blocks/examples/snapav-wattbox-ip.ccblock'), 'utf8').replace('"version": "1.0.0"', '"version": "1.1.0"');
const up = await imp('snapav-wattbox-ip.ccblock', wbText);
ok(up.ok && up.previous === '1.0.0' && up.version === '1.1.0' && up.redeployed, 'importing v1.1.0 replaces v1.0.0 and redeploys the design that uses it');
ok(await waitFor(() => val('Rack.connected') === true, 5000), 'the WattBox reconnects on the new version');
const exp = await fetch(`${base}/api/blocks/snapav-wattbox-ip/export`).then(r => r.text());
ok(JSON.parse(exp).version === '1.1.0', 'export gives back the block file');
const del = await fetch(`${base}/api/blocks/snapav-wattbox-ip`, { method: 'DELETE' });
ok(del.status === 409, 'a block in use can\'t be removed');
ok(fs.existsSync(path.join(DATA, 'blocks', 'snapav-wattbox-ip.ccblock')) && fs.existsSync(path.join(DATA, 'blocks', '.previous', 'snapav-wattbox-ip@1.0.0.ccblock')), 'blocks are stored in data/blocks (previous version kept)');
await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(design) });
wb.close(); ex.close(); sh.close(); pj.close();

console.log('Block Builder (in-app wizard)');
// A tiny valid PDF carrying a known command, with its content stream FlateDecode-compressed.
function makePdf(content, { flate = true } = {}) {
  const raw = Buffer.from(content, 'latin1');
  const bytes = flate ? zlib.deflateSync(raw) : raw;
  const dict = `<< /Length ${bytes.length}${flate ? ' /Filter /FlateDecode' : ''} >>`;
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj ' + dict + '\nstream\n', 'latin1'),
    bytes, Buffer.from('\nendstream endobj\n', 'latin1')]);
}
const pdfBytes = makePdf('BT /F1 12 Tf 72 720 Td (Power on command: PWR ON) Tj 0 -16 Td (Power off command: PWR OFF) Tj ET');
const extracted = extractPdfText(pdfBytes);
ok(extracted.text.includes('PWR ON') && extracted.text.includes('PWR OFF') && extracted.pages === 1, `pdf text extractor reads commands out of a compressed PDF (${extracted.chars} chars)`);
ok(extractPdfText(makePdf('BT (Uncompressed INP1) Tj ET', { flate: false })).text.includes('INP1'), 'pdf text extractor also handles an uncompressed content stream');

// The builder's draft -> profile generator should pass validation and import like a real file.
const bbDraft = blankDraft();
bbDraft.name = 'Power Strip'; bbDraft.manufacturer = 'Acme'; bbDraft.category = 'Power';
bbDraft.connection = { ...bbDraft.connection, type: 'tcp', port: 4000, delimiter: 'cr' };
bbDraft.manualUrls = ['https://example.com/acme.pdf'];
bbDraft.controls = [{ _id: 'a', name: 'power', type: 'bool', label: 'Power', mode: 'rw', send: 'PWR {value|ON:OFF}\\r', onText: 'On', offText: 'Off', choices: '', repeat: false, repeatVar: 'n', repeatFrom: '1', repeatTo: '8' }];
bbDraft.feedback = [{ _id: 'f', match: '^PWR=(\\d)$', control: 'power', value: '$1' }];
const bbProfile = draftToProfile(bbDraft);
ok(bbProfile.id === 'acme-power-strip' && bbProfile.notes.includes('example.com/acme.pdf'), 'generator derives the id and keeps the manual link in notes');
const vr = await fetch(`${base}/api/blocks/validate`, { method: 'POST', body: draftToJson(bbDraft) }).then(r => r.json());
ok(vr.ok && vr.errors.length === 0, 'the validate endpoint accepts the generated block');
const vbad = await fetch(`${base}/api/blocks/validate`, { method: 'POST', body: JSON.stringify({ format: 'church-control-block', formatVersion: 1, name: 'x' }) }).then(r => r.json());
ok(!vbad.ok && vbad.errors.length, 'the validate endpoint reports problems without installing');
const bbImp = await imp('acme-power-strip.ccblock', draftToJson(bbDraft));
ok(bbImp.ok && bbImp.type === 'block:acme-power-strip', 'the built block imports');
const dev = await fakeDevice(4000);
const bbd = structuredClone(design);
bbd.components.push({ id: 'Strip', type: 'block:acme-power-strip', access: 'external', config: { host: '127.0.0.1', port: 4000 } });
const bbdr = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(bbd) }).then(r => r.json());
ok(bbdr.ok, 'a design using the built block deploys');
wsSend({ t: 'set', addr: 'Strip.power', value: true });
ok(await waitFor(() => dev.received.includes('PWR ON'), 4000), 'built block: power on sends PWR ON');
ok(await waitFor(() => val('Strip.power') === true, 4000), 'built block: the PWR=1 reply updates the control (feedback rule)');
// manual upload endpoint stores the PDF and returns extracted text
const man = await fetch(`${base}/api/blocks/manual?name=acme-manual.pdf`, { method: 'POST', body: pdfBytes }).then(r => r.json());
ok(man.ok && man.text.includes('PWR ON') && /\.pdf$/.test(man.file), 'manual upload stores the PDF and returns extracted text');
ok((await fetch(`${base}/api/blocks/manuals/${man.file}`)).headers.get('content-type') === 'application/pdf', 'the stored manual can be fetched back');
await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(design) });
dev.close();
await fetch(`${base}/api/blocks/acme-power-strip`, { method: 'DELETE' });

console.log('Obsidian NETRON EN4 lighting block (sACN)');
const enImp = await imp('obsidian-netron-en4.ccblock.js', fs.readFileSync(path.join(ROOT, 'blocks/examples/obsidian-netron-en4.ccblock.js'), 'utf8'));
ok(enImp.ok && enImp.kind === 'code', 'the EN4 code block imports');
const node = await fakeSacnNode();
const ld = structuredClone(design);
ld.components.push({ id: 'EN4', type: 'block:obsidian-netron-en4', config: { host: '127.0.0.1', port: node.port, firstUniverse: 1, universes: 1, channels: 8, scenes: 4, priority: 50, fps: 30 } });
const ldr = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(ld) }).then(r => r.json());
ok(ldr.ok, `a design with the EN4 block deploys${ldr.ok ? '' : ': ' + (ldr.errors || []).join('; ')}`);
ok(await waitFor(() => val('EN4.sending') === true && node.out[1], 4000), 'it streams sACN universe 1 to the node');
ok(node.log.some(l => l.priority === 50), 'at priority 50');
wsSend({ t: 'set', addr: 'EN4.ch.1', value: 100 });
wsSend({ t: 'set', addr: 'EN4.ch.2', value: 50 });
ok(await waitFor(() => node.out[1][0] === 255 && node.out[1][1] === 128), 'channel 1 at 100 % and channel 2 at 50 % reach the node (255, 128)');
wsSend({ t: 'set', addr: 'EN4.scene.1.fade', value: 0 });
wsSend({ t: 'set', addr: 'EN4.scene.1.name', value: 'Walk-in' });
wsSend({ t: 'set', addr: 'EN4.scene.1.record', value: true });
ok(await waitFor(() => val('EN4.scene.1.recorded') === true), 'scene 1 records');
wsSend({ t: 'set', addr: 'EN4.all_off', value: true });
ok(await waitFor(() => node.out[1][0] === 0, 6000), 'all off fades the rig out');
wsSend({ t: 'set', addr: 'EN4.scene.1.go', value: true });
ok(await waitFor(() => node.out[1][0] === 255 && node.out[1][1] === 128 && val('EN4.current_scene') === 'Walk-in'), 'scene 1 ("Walk-in") recalls the recorded look');
wsSend({ t: 'set', addr: 'EN4.master', value: 50 });
ok(await waitFor(() => node.out[1][0] === 128), 'the master scales the output');
wsSend({ t: 'set', addr: 'EN4.master', value: 100 });
// A console (Lightkey) at priority 100 sending multicast (the sACN default; every listener on 5568 gets it): the block hands over, then comes back.
const { packet } = await import(path.join(ROOT, 'blocks/examples/obsidian-netron-en4.ccblock.js'));
const lk = dgram.createSocket('udp4'), lkData = Buffer.alloc(512, 0); lkData[0] = 10;
let lkSeq = 0;
const lkSend = (term = false) => { const p = packet({ cid: Buffer.alloc(16, 7), name: 'Lightkey', priority: 100, seq: lkSeq++, universe: 1, data: lkData, terminated: term }); lk.send(p, 5568, '239.255.0.1'); lk.send(p, node.port, '127.0.0.1'); };
const lkTimer = setInterval(lkSend, 100);
ok(await waitFor(() => val('EN4.console_active') === true && String(val('EN4.console_name')).includes('Lightkey'), 3000), 'a console sending sACN is seen ("Lightkey (priority 100)")');
ok(await waitFor(() => val('EN4.sending') === false && node.out[1][0] === 10, 3000), 'auto hand over: the block stops sending and the console has the rig');
clearInterval(lkTimer); lkSend(true); lkSend(true);
ok(await waitFor(() => val('EN4.sending') === true && node.out[1][0] === 255, 5000), 'when the console stops, the block takes the rig back with its last look');
lk.close();
wsSend({ t: 'set', addr: 'EN4.hand_over', value: true });
ok(await waitFor(() => val('EN4.sending') === false), 'hand over by hand stops sending');
wsSend({ t: 'set', addr: 'EN4.hand_over', value: false });
await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(design) });
node.close();

console.log('Design check + persistence');
const chk = await fetch(`${base}/api/check`).then(r => r.json());
ok(chk.warnings.some(w => w.includes('all network ports')), 'design check warns when listening on all ports');
const badDeploy = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify({ ...d2, components: [...d2.components, { id: 'Stage', type: 'custom' }] }) }).then(r => r.json());
ok(!badDeploy.ok && badDeploy.errors[0].includes('used twice'), 'duplicate code names are rejected');
await sleep(2300);
const state = JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8'));
ok(state.values['Stage.gain.4'] === -20 && state.drivers.Scenes.snapshots['1'], 'live values and snapshots are saved to disk');
ok(state.values['MainLevel.gain'] === -10 && !('DanteOut.meter.1' in state.values), 'audio settings are saved; meters are not');

// ---- schematic label boxes and live control readouts survive save/load ----
{
  const cur = await fetch(`${base}/api/design`).then(r => r.json());
  const dd = { ...cur,
    shapes: [{ id: 's1', x: 40, y: 60, w: 300, h: 180, fill: '#238636', text: 'Sanctuary rack', textColor: 'auto', page: 'main' }],
    monitors: [...(cur.monitors || []), { id: 'mSnap', bind: 'Scenes.load.1', label: 'Load 1', kind: 'snap-load', ui: { x: 20, y: 20, page: 'main' } },
      { id: 'mStyled', bind: 'Core.cpu', label: 'Load', look: 'plain', style: 'meter', color: '#58a6ff', textSize: 16, hideLabel: true, ui: { x: 40, y: 80, w: 200, h: 40, page: 'main' } }] };
  const dep = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(dd) }).then(r => r.json());
  ok(dep.ok, 'deploy a design carrying a label-box shape and a snapshot-button readout');
  const back = await fetch(`${base}/api/design`).then(r => r.json());
  const s = (back.shapes || []).find(x => x.id === 's1');
  ok(s && s.text === 'Sanctuary rack' && s.fill === '#238636' && s.w === 300, 'the label box survives save/load with its text, colour and size');
  const mon = (back.monitors || []).find(x => x.id === 'mSnap');
  ok(mon && mon.kind === 'snap-load' && mon.bind === 'Scenes.load.1', 'the snapshot-button readout survives save/load with its kind and binding');
  const sent = dd.monitors.find(x => x.id === 'mStyled'), st = (back.monitors || []).find(x => x.id === 'mStyled');
  ok(st && Object.keys(sent).every(k => JSON.stringify(st[k]) === JSON.stringify(sent[k])), 'a restyled readout survives save/load with its look, style, colour and size');
}

// ---- readouts: styles, group layout and what a snapshot bank accepts ----
{
  const gain = { type: 'float', min: -60, max: 12, units: 'dB', mode: 'rw' }, meter = { type: 'float', units: 'dB', mode: 'r' };
  const mute = { type: 'bool', mode: 'rw' }, lamp = { type: 'bool', mode: 'r' }, fire = { type: 'trigger', mode: 'rw' };
  const vals = (m, n) => styleChoices(m, n).map(c => c[0]);
  ok(vals(gain, 'gain')[0] === 'fader' && vals(meter, 'meter.out')[0] === 'meter' && vals(lamp, 'ok')[0] === 'led' && vals(fire, 'load') .join() === 'button', 'each kind of control gets the style that suits it');
  ok(!['fader', 'knob', 'button', 'momentary', 'auto'].some(s => vals(meter, 'meter.out').includes(s) || vals(lamp, 'ok').includes(s)), 'a read-only control is never offered a style you can operate');
  ok(vals(mute, 'increase')[0] === 'momentary' && resolveStyle({}, mute, 'increase') === 'momentary', 'a ramp button is momentary, so a click can\'t leave it running');
  ok(resolveStyle({ style: 'knob' }, lamp, 'ok') === 'auto' && resolveStyle({ look: 'plain', ui: {} }, gain, 'gain') === 'fader' && resolveStyle({ ui: {} }, gain, 'gain') === 'auto', 'a style that no longer fits the control falls back to a usual one');

  const at = placeGroup([{ x: 0, y: 0, w: 60, h: 40 }, { x: 100, y: 0, w: 60, h: 40 }, { x: 0, y: 60, w: 60, h: 40 }]);
  ok(JSON.stringify(at) === JSON.stringify([{ x: 0, y: 0, w: 60, h: 40 }, { x: 100, y: 0, w: 60, h: 40 }, { x: 0, y: 60, w: 60, h: 40 }]), 'a group keeps the layout it had in the control panel');
  const min = minSize('meter'), tight = placeGroup(Array.from({ length: 30 }, (_, i) => ({ x: (i % 10) * 14, y: Math.floor(i / 10) * 20, sw: 12, w: min.w, h: min.h })));
  ok(tight.every((a, i) => tight.every((b, j) => i >= j || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)), 'controls that had to grow never overlap');

  const spec = { 'A.gain': gain, 'A.meter': meter, 'A.go': fire, 'B.ok': lamp }, of = id => Object.keys(spec).filter(k => k.startsWith(id + '.')).map(k => spec[k]);
  const plan = enrolPlan(['C.x'], ['A.gain', 'A.meter', 'A.go', 'B', 'C.x'], b => spec[b], of);
  ok(plan.add.join() === 'A.gain' && plan.members.join() === 'C.x,A.gain' && plan.readOnly.join() === 'A.meter,A.go,B' && plan.already.join() === 'C.x', 'a snapshot bank takes settings, and refuses statuses, meters, triggers and blocks with nothing to save');
  ok(enrolPlan(['A.gain', 'C.x'], ['A'], b => spec[b], of).members.join() === 'C.x,A' && enrolPlan(['A'], ['A.gain'], b => spec[b], of).add.length === 0, 'a whole block in a bank covers its single controls');
  ok(enrolPlan([], ['New.gain'], () => undefined, () => []).add.length === 1, 'a control from a block that isn\'t running yet can still be added');
}

// ---- an sACN block deploys and exposes its channel controls ----
{
  const cur = await fetch(`${base}/api/design`).then(r => r.json());
  const dd = { ...cur, components: [...cur.components,
    { id: 'DmxIn', type: 'sacn', access: 'external', config: { direction: 'receive', universe: 5, universes: 1, channels: 12 } }] };
  const dep = await fetch(`${base}/api/design`, { method: 'PUT', body: JSON.stringify(dd) }).then(r => r.json());
  ok(dep.ok, `deploy a design with an sACN receive block${dep.ok ? '' : ': ' + JSON.stringify(dep.errors)}`);
  wsSend({ t: 'sub', all: true });
  ok(await waitFor(() => 'DmxIn.ch.1' in vals && 'DmxIn.active' in vals, 3000), 'its DMX channels show up as live controls on the Core (DmxIn.ch.1)');
  const back = await fetch(`${base}/api/design`).then(r => r.json());
  const comp = (back.components || []).find(c => c.id === 'DmxIn');
  ok(comp && comp.type === 'sacn' && comp.config.channels === 12 && comp.config.direction === 'receive', 'the sACN block and its settings survive save/load');
}

// ---- done with the main server ----
ws.close(); device.close();
await new Promise(r => { proc.once('exit', r); proc.kill('SIGTERM'); setTimeout(r, 3000); });

console.log('Emulate mode (no Mac mini, Dante or devices)');
{
  const EDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-emu-'));
  const EH = HTTP + 7, eb = `http://127.0.0.1:${EH}`;
  let elog = '';
  const ep = spawn(process.execPath, ['server/index.js', '--emulate'], { cwd: ROOT, env: { ...process.env, CC_DATA: EDATA, CC_HTTP_PORT: EH, CC_QRC_PORT: QRC + 7, CC_AUDIO_PORT: AUDIO + 7, CC_AUDIO_BACKEND: 'null', CC_AUDIO_CHANNELS: 16 }, stdio: ['ignore', 'pipe', 'pipe'] });
  ep.stdout.on('data', d => { elog += d; }); ep.stderr.on('data', d => { elog += d; });
  const info = await waitFor(async () => { try { return await fetch(`${eb}/api/info`).then(r => r.json()); } catch { return null; } }, 10000);
  ok(info?.emulate === true && info.data === EDATA, 'starts in Emulate mode with its own data folder');
  const ev = {};
  const ews = new WebSocket(`ws://127.0.0.1:${EH}/ws`);
  await new Promise(r => ews.on('open', r));
  ews.on('message', d => { const m = JSON.parse(d); if (m.t === 'vals') for (const [a, pl] of Object.entries(m.vals)) ev[a] = pl.v; });
  ews.send(JSON.stringify({ t: 'sub', all: true }));
  const eset = (addr, value) => ews.send(JSON.stringify({ t: 'set', addr, value }));
  const bl2 = await fetch(`${eb}/api/blocks`).then(r => r.json());
  ok(bl2.blocks.length === 5 && bl2.allowCode, 'the example blocks are installed for the emulator demo');
  const des = await fetch(`${eb}/api/design`).then(r => r.json());
  ok(des.panels[0].pages.some(pg => pg.name === 'Power') && des.components.some(c => c.id === 'Power'), 'the emulator demo adds a Power page and simulated power gear');
  const est = await waitFor(async () => { const x = await fetch(`${eb}/api/emulator`).then(r => r.json()); return x.devices.length === 4 && x.devices.every(d => d.status?.online) && x; }, 8000);
  ok(!!est && est.devices.every(d => d.mode === 'simulated'), `Global Caché, WattBox, Extron and projector each get a simulated unit that answers (${est ? est.devices.map(d => d.id).join(', ') : 'none'})`);
  ok(await waitFor(() => ev['Core.status'] === 'OK' && String(ev['Core.name']).startsWith('Emulator'), 5000), `Core reports OK as "${ev['Core.name']}"`);
  ok(await waitFor(() => ev['DanteIn.meter.7'] > -40, 5000), `simulated music plays into Dante in 7 (${ev['DanteIn.meter.7']} dB)`);
  let talk = { a: -100, b: -100 }, sharing = false;
  for (let i = 0; i < 60 && !sharing; i++) { await sleep(200); talk.a = Math.max(talk.a, ev['DanteIn.meter.1'] ?? -100); talk.b = Math.max(talk.b, ev['DanteIn.meter.2'] ?? -100); if ((ev['Speech.channel.1.gr'] > 20 || ev['Speech.channel.2.gr'] > 20)) sharing = true; }
  ok(Math.max(talk.a, talk.b) > -30, `simulated talkers speak into the pulpit/lectern mics (peaks ${talk.a.toFixed(1)} / ${talk.b.toFixed(1)} dB)`);
  ok(sharing, 'the automixer turns the mic that isn\'t talking down by more than 20 dB');
  await fetch(`${eb}/api/emulator`, { method: 'PUT', body: JSON.stringify({ sources: [{ ch: 8, type: 7, level: -12 }] }) });
  ok(await waitFor(() => Math.abs(ev['DanteIn.meter.8'] + 12) < 0.6, 4000), `switching Dante in 8 to a -12 dB tone shows on its meter (${ev['DanteIn.meter.8']} dB)`);
  const est2 = await fetch(`${eb}/api/emulator`).then(r => r.json());
  ok(est2.sources.find(x => x.ch === 8).type === 7 && JSON.parse(fs.readFileSync(path.join(EDATA, 'emulator.json'), 'utf8')).sources.some(x => x.ch === 8 && x.type === 7), 'the choice is saved for next time');
  const withVad = structuredClone(des);
  withVad.components.push({ id: 'Voice', type: 'dsp-vad', config: {} }, { id: 'VoiceNoise', type: 'dsp-vad', config: { voiceOutput: 1 } });
  withVad.audioWires.push({ from: 'DanteIn', fromPin: 6, to: 'Voice', toPin: 1 }, { from: 'DanteIn', fromPin: 5, to: 'VoiceNoise', toPin: 1 });
  const vr = await fetch(`${eb}/api/design`, { method: 'PUT', body: JSON.stringify(withVad) }).then(r => r.json());
  ok(vr.ok, `deploy a voice detector on Dante in 6 and one on Dante in 5${vr.ok ? '' : ': ' + JSON.stringify(vr.errors)}`);
  await fetch(`${eb}/api/emulator`, { method: 'PUT', body: JSON.stringify({ sources: [{ ch: 6, type: 2, level: -18 }, { ch: 5, type: 6, level: -18 }] }) });
  ok(await waitFor(() => ev['Voice.voice'] === true, 10000), `the voice detector hears a talker (confidence ${ev['Voice.confidence']?.toFixed?.(0)} %)`);
  await waitFor(() => ev['VoiceNoise.voice'] === false, 6000); // it may have heard Talker 3, there before the pink noise
  let noiseVoice = false;
  for (let i = 0; i < 25; i++) { await sleep(200); if (ev['VoiceNoise.voice'] === true) noiseVoice = true; }
  ok(!noiseVoice, `pink noise is not taken for speech (confidence ${ev['VoiceNoise.confidence']?.toFixed?.(0)} %, floor ${ev['VoiceNoise.noise_floor']?.toFixed?.(0)} dB)`);
  eset('Power.sequence.on', true);
  ok(await waitFor(() => ev['Power.relay.1'] === true && ev['Power.relay.2'] === true && ev['Power.sequence.state'] === 'On', 6000), 'System ON sequences the simulated Global Caché relays');
  eset('Rack.outlet.5', true);
  ok(await waitFor(() => ev['Rack.outlet.5'] === true, 4000), 'a simulated WattBox outlet switches and reports back');
  const withHeld = structuredClone(des);
  withHeld.components.push({ id: 'Proj2', type: 'tcp-device', config: { host: '10.9.9.9', port: 23, protocol: 'tcp', delimiter: 'cr', commands: [{ name: 'on', string: 'PWR ON\\r' }], feedback: [] } });
  const dr = await fetch(`${eb}/api/design`, { method: 'PUT', body: JSON.stringify(withHeld) }).then(r => r.json());
  ok(dr.ok && await waitFor(() => ev['Proj2.connected'] === true && String(ev['Proj2.status']).startsWith('Emulated'), 4000), 'a device without a simulator is held: it shows connected, and its controls just keep their values');
  ok(ev['Power.relay.1'] === true, 'redeploying keeps the simulated relays where they were');
  ews.close();
  await new Promise(r => { ep.once('exit', r); ep.kill('SIGTERM'); setTimeout(r, 3000); });
  if (failed) console.log(elog.split('\n').slice(-15).join('\n'));
  try { fs.rmSync(EDATA, { recursive: true, force: true }); } catch {}
}
// ---- snapshot driver, in process: write-protect, scene mode, Global auto-save ----
// A tiny fake engine, so the fast corner cases don't need a whole running Core.
console.log('Snapshot driver: write-protect, scene mode, auto-save');
{
  const mkEngine = () => {
    const comps = new Map();
    const emitter = {};
    const listeners = [];
    const eng = {
      components: comps,
      defineControl(id, name, spec) { const c = comps.get(id) || comps.set(id, { id, type: 'custom', controls: new Map() }).get(id); c.controls.set(name, { name, value: spec.value ?? (spec.type === 'bool' ? false : spec.type === 'string' ? '' : 0), mode: spec.mode || 'rw', type: spec.type, ...spec }); },
      addComp(id, type, controls) { const c = { id, type, controls: new Map() }; for (const [n, s] of Object.entries(controls)) c.controls.set(n, { name: n, value: s.value ?? 0, mode: s.mode || 'rw', type: s.type || 'float', ...s }); comps.set(id, c); },
      getMeta(a) { const [id, ...r] = a.split('.'); return comps.get(id)?.controls.get(r.join('.')); },
      update(a, v) { const m = eng.getMeta(a); if (m) m.value = v; },
      set(a, v) { const m = eng.getMeta(a); if (!m) return; m.value = v; for (const fn of listeners) fn(a); },
      on(_e, fn) { listeners.push(fn); },
      off(_e, fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
    };
    return eng;
  };
  const mkBank = (cfg, members) => {
    const eng = mkEngine();
    eng.addComp('A', 'custom', { gain: { type: 'float', value: 0, min: -60, max: 12 }, mute: { type: 'bool', value: false }, go: { type: 'trigger' }, level: { type: 'float', mode: 'r', value: 7 } });
    const comp = { id: 'Bank', type: 'snapshot-bank' };
    const store = {};
    const drv = snapshotDriver.create(eng, comp, { count: 4, ramp: 0, members, ...cfg }, { state: store, persist() {}, log() {} });
    drv.start();
    return { eng, drv, store };
  };

  // Write-protect: Save is blocked until you unlock it.
  {
    const { eng, drv } = mkBank({ mode: 'write-protect' }, ['A.gain']);
    ok(eng.getMeta('Bank.write_protect')?.value === true, 'a write-protect bank starts protected');
    eng.set('A.gain', -10);
    drv.onSet('save.1');
    ok(eng.getMeta('Bank.state.1').value === 0, 'Save does nothing while protected');
    eng.getMeta('Bank.write_protect').value = false; // unlock
    drv.onSet('save.1');
    ok(eng.getMeta('Bank.state.1').value === 2, 'Save stores once unlocked');
    eng.set('A.gain', 3); drv.onSet('load.1');
    ok(eng.getMeta('A.gain').value === -10, 'Load recalls the saved value');
  }

  // Scene mode: loading a different scene saves the one showing first.
  {
    const { eng, drv } = mkBank({ mode: 'scene' }, ['A.gain']);
    eng.getMeta('Bank.write_protect').value = false;
    eng.set('A.gain', -10); drv.onSet('save.1');       // scene 1 = -10
    eng.set('A.gain', 4); drv.onSet('save.2');         // scene 2 = 4 (and now showing scene 2)
    drv.onSet('load.1');                               // scene mode re-saves scene 2 (= 4), loads scene 1
    ok(eng.getMeta('A.gain').value === -10, 'loading scene 1 recalls its value');
    eng.set('A.gain', -2);                             // nudge scene 1 live
    drv.onSet('load.2');                               // scene mode saves scene 1 (= -2) before loading 2
    ok(eng.getMeta('A.gain').value === 4, 'loading scene 2 recalls its value');
    drv.onSet('load.1');
    ok(eng.getMeta('A.gain').value === -2, 'scene mode saved the live change into scene 1 before leaving it');
  }

  // Trigger controls are never captured.
  {
    const { eng, drv, store } = mkBank({}, ['A']);
    eng.set('A.gain', 5); drv.onSet('save.1');
    ok(!('A.go' in store.snapshots[1]) && 'A.gain' in store.snapshots[1] && !('A.level' in store.snapshots[1]), 'a snapshot captures read/write controls only (no triggers, no read-only)');
  }

  // Global bank: captures everything and auto-saves the loaded snapshot after a change.
  await (async () => {
    const eng = mkEngine();
    eng.addComp('A', 'custom', { gain: { type: 'float', value: 0 }, mute: { type: 'bool', value: false } });
    eng.addComp('B', 'custom', { level: { type: 'float', value: 1 } });
    const store = {};
    const drv = snapshotDriver.create(eng, { id: 'G', type: 'snapshot-bank' }, { global: true, autosave: true, autosaveMs: 40, count: 4 }, { state: store, persist() {}, log() {} });
    drv.start();
    ok(eng.getMeta('G.ramp') === undefined && eng.getMeta('G.load_next') !== undefined, 'the Global bank has no ramp but does have Load next');
    eng.set('A.gain', 2); eng.set('B.level', 9);
    drv.onSet('save.1');
    ok(store.snapshots[1]['A.gain'] === 2 && store.snapshots[1]['B.level'] === 9, 'Global captures controls across every component');
    eng.set('A.gain', 8);                 // change a member: should auto-save ~40 ms later
    await sleep(120);
    ok(store.snapshots[1]['A.gain'] === 8, 'the loaded Global snapshot auto-saves after a change');
    drv.stop();
  })();
}

console.log('sACN (E1.31) block: send and receive DMX over IP');
{
  // Wire format round-trips.
  const d512 = Buffer.alloc(512); d512[0] = 255; d512[41] = 128;
  const p = sacnParse(sacnPacket({ cid: '00112233445566778899aabbccddeeff', name: 'Desk', priority: 170, universe: 258, data: d512 }));
  ok(p && p.universe === 258 && p.priority === 170 && p.name === 'Desk', 'an sACN packet round-trips its universe, priority and source name');
  ok(p && p.data[0] === 255 && p.data[41] === 128 && p.startCode === 0, 'the DMX slots and start code survive the round-trip');
  ok(multicastFor(1) === '239.255.0.1' && multicastFor(258) === '239.255.1.2', 'a universe maps to its E1.31 multicast group');

  // Two live blocks over loopback: a Send block streams, a Receive block reads it back.
  await (async () => {
    const eng = new Engine();
    const rx = eng.addComponent({ id: 'DmxIn', type: 'sacn', access: 'external' });
    const tx = eng.addComponent({ id: 'DmxOut', type: 'sacn', access: 'external' });
    rx.driver = sacnDriver.create(eng, rx, { direction: 'receive', universe: 30, channels: 6 }, { log() {}, state: {}, persist() {} });
    tx.driver = sacnDriver.create(eng, tx, { direction: 'send', universe: 30, channels: 6, priority: 150, host: '127.0.0.1' }, { log() {}, state: {}, persist() {} });
    rx.driver.start();
    await sleep(80);
    tx.driver.start();
    ok(eng.getMeta('DmxIn.ch.1').mode === 'r' && eng.getMeta('DmxOut.ch.1').mode === 'rw', 'Receive channels are read-only; Send channels are writable');
    eng.set('DmxOut.ch.1', 100);           // full
    eng.set('DmxOut.ch.4', 25);            // quarter
    await sleep(350);
    ok(eng.getMeta('DmxIn.active').value === true && eng.getMeta('DmxIn.source').value === 'Church Control', 'the Receive block sees the stream and names the source');
    ok(eng.getMeta('DmxIn.priority').value === 150, 'the received source keeps its sACN priority (not clamped to 100)');
    ok(eng.getMeta('DmxIn.ch.1').value === 100 && eng.getMeta('DmxIn.ch.4').value === 25 && eng.getMeta('DmxIn.ch.2').value === 0, 'channel levels arrive on the matching Receive pins');
    eng.set('DmxOut.master', 50);
    await sleep(250);
    ok(eng.getMeta('DmxIn.ch.1').value === 50, 'the Send master scales the whole stream');
    eng.set('DmxOut.blackout', true);
    await sleep(250);
    ok(eng.getMeta('DmxIn.ch.1').value === 0, 'Blackout zeroes the stream');
    tx.driver.stop();
    await sleep(350);
    ok(eng.getMeta('DmxIn.active').value === false, 'when the sender stops, the receiver drops the source');
    rx.driver.stop();
  })();
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.log('\nServer log:\n' + serverLog.split('\n').slice(-30).join('\n')); }
try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
process.exit(failed ? 1 : 0);

// ---- helpers ----
function qrcClient(port) {
  return new Promise(resolve => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    let buf = '', id = 1; const waiting = new Map(); const pushes = []; let firstMsg = null;
    const api = {
      pushes, get first() { return firstMsg; },
      call(method, params) { const i = id++; s.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\0'); return new Promise(r => waiting.set(i, r)); },
      close() { s.destroy(); },
    };
    s.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\0')) >= 0) {
        const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (!firstMsg) { firstMsg = m; resolve(api); }
        if (m.id != null && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } else pushes.push(m);
      }
    });
  });
}
function fakeDevice(port) {
  return new Promise(resolve => {
    const api = { received: '', close: () => srv.close() };
    const srv = net.createServer(sock => {
      sock.on('data', d => {
        api.received += d.toString();
        if (d.toString().includes('PWR ON')) sock.write('PWR=1\r');
        if (d.toString().includes('PWR OFF')) sock.write('PWR=0\r');
      });
    });
    srv.listen(port, '127.0.0.1', () => resolve(api));
  });
}
