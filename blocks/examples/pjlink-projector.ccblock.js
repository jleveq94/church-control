// PJLink Class 1 projector or display (Epson, Panasonic, NEC, Sony, Optoma, Christie…). TCP port 4352.
// A code block, because PJLink password mode needs an MD5 digest of the projector's random number + password.
// Protocol summary: on connect the projector says "PJLINK 0" (no password) or "PJLINK 1 <random>".
// Each command is "%1CMD param\r"; with a password the first command carries md5(random + password) in front.
// Replies: "%1POWR=OK", "%1POWR=1", or "%1POWR=ERR1..ERR4"; "PJLINK ERRA" = wrong password.
// This block opens a connection per command (most projectors drop idle connections after ~30 s).

export const block = {
  format: 'church-control-block',
  formatVersion: 1,
  id: 'pjlink-projector',
  name: 'PJLink projector / display',
  manufacturer: 'PJLink (JBMIA standard)',
  category: 'Video',
  version: '1.0.0',
  prefix: 'Projector',
  description: 'Power, input, AV mute, lamp hours and error status for any PJLink Class 1 projector or display.',
  notes: 'Turn on PJLink in the projector\'s network menu. If it has a PJLink password, enter it here. Input codes: 11–19 RGB, 21–29 video, 31–39 digital (HDMI is usually 31 or 32), 41–49 storage, 51–59 network.',
  settings: [
    { key: 'password', label: 'PJLink password', type: 'password', default: '' },
    { key: 'pollSeconds', label: 'Check status every (s)', type: 'int', default: 10, min: 3, max: 120 },
  ],
  connection: { type: 'tcp', port: 4352 },
};

const ERR = { ERR1: 'Command not supported', ERR2: 'Value out of range', ERR3: 'Busy (warming up or cooling down?)', ERR4: 'Projector failure' };
const POWER = ['Off', 'On', 'Cooling', 'Warming up'];

export function create(api) {
  api.define('power', { type: 'bool', label: 'Power', onText: 'On', offText: 'Off' });
  api.define('power_state', { type: 'enum', mode: 'r', choices: POWER, label: 'Power state' });
  api.define('input', { type: 'string', label: 'Input code (e.g. 31)' });
  api.define('av_mute', { type: 'bool', label: 'Picture + sound mute', onText: 'Muted', offText: 'Live' });
  api.define('lamp_hours', { type: 'int', mode: 'r', min: 0, max: 100000, units: 'h' });
  api.define('error_status', { type: 'string', mode: 'r', label: 'Error status (fan lamp temp cover filter other)' });
  api.define('name', { type: 'string', mode: 'r' });

  const queue = [];
  let busy = false;

  // Send one command on its own connection and resolve with the reply text after "=".
  function run(cmd) {
    return new Promise(resolve => {
      let greeted = false, done = false;
      const finish = (val, conn) => { if (done) return; done = true; conn?.close(); resolve(val); };
      const conn = api.tcp({
        keep: false, delimiter: '\r',
        onLine(line, c) {
          if (!greeted) {
            greeted = true;
            if (line === 'PJLINK ERRA') { api.error('PJLink password refused'); api.status('Password refused', false); return finish(null, c); }
            const m = /^PJLINK (0|1)(?: (\S+))?/.exec(line);
            if (!m) { api.error(`Not a PJLink device? Got "${line}"`); return finish(null, c); }
            const digest = m[1] === '1' ? api.md5(m[2] + (api.settings.password || '')) : '';
            c.send(`${digest}%1${cmd}\r`);
            return;
          }
          if (line === 'PJLINK ERRA') { api.error('PJLink password refused'); api.status('Password refused', false); return finish(null, c); }
          const r = /^%1(\w{4})=(.*)$/.exec(line);
          if (r) {
            api.status(`PJLink at ${api.settings.host}`, true);
            if (ERR[r[2]]) { api.error(`${cmd.split(' ')[0]}: ${ERR[r[2]]}`); return finish(null, c); }
            finish(r[2], c);
          }
        },
        onClose() { if (!done) { api.status(`No answer from ${api.settings.host}:${api.settings.port}`, false); finish(null); } },
      });
      api.after(5, () => finish(null, conn));
    });
  }
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) { const [cmd, cb] = queue.shift(); const r = await run(cmd); try { cb?.(r); } catch (e) { api.error(e.message); } }
    busy = false;
  }
  const send = (cmd, cb) => { queue.push([cmd, cb]); pump(); };

  function poll() {
    send('POWR ?', r => { if (r != null && /^[0-3]$/.test(r)) { api.update('power_state', POWER[Number(r)]); api.update('power', r === '1' || r === '3'); } });
    send('INPT ?', r => { if (r != null) api.update('input', r); });
    send('AVMT ?', r => { if (r != null) api.update('av_mute', r === '31' || r === '11' || r === '21'); });
    send('LAMP ?', r => { if (r != null) api.update('lamp_hours', Number(r.split(' ')[0]) || 0); });
    send('ERST ?', r => { if (r != null) api.update('error_status', r); });
  }

  return {
    start() {
      if (!api.settings.host) return api.status('No IP address set', false);
      send('NAME ?', r => { if (r != null) api.update('name', r); });
      poll();
      api.every(Number(api.settings.pollSeconds) || 10, poll);
    },
    onSet(name, value) {
      if (name === 'power') send(`POWR ${value ? 1 : 0}`, () => api.after(2, poll));
      if (name === 'input') send(`INPT ${String(value).trim()}`, () => api.after(1, poll));
      if (name === 'av_mute') send(`AVMT ${value ? 31 : 30}`);
    },
  };
}
