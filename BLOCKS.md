# Block files: adding products without updating the app

A **block** is one file that teaches Church Control a new product. Import it in the designer (**Blocks** tab, the **+ Import** button on the schematic library, or drag the file onto either), and it appears in the component library under **Imported · <category>**. Drag it into the schematic, set its IP address, and deploy. No new version of the app is needed.

There are two kinds:

| | Profile (`.ccblock`) | Code block (`.ccblock.js`) |
|---|---|---|
| What it is | JSON: the product's commands, replies and polling | JavaScript with a small API |
| Use for | Almost everything: telnet/TCP, UDP and HTTP/JSON gear | Protocols needing logic: password hashing, checksums, binary framing, multi-step handshakes |
| Safety | Can't run code. Safe to import from anywhere | Runs inside the app. Off until **Blocks → Allow code blocks** is ticked |

**Updating:** import a file with the same `id` and a new `version`. The old file is kept in `data/blocks/.previous/`, and any running design that uses the block is redeployed automatically.
**Sharing:** **Blocks → Export** gives you the file back.
**Where files live:** `data/blocks/` on the Mac mini.

**Building one in the app (no file editing):** open **Blocks → Build a block**. The wizard walks you through the device's name, how to reach it (TCP/telnet, UDP or HTTP), its controls, and optionally how to read its replies, then writes and installs a `.ccblock` for you. You can paste links to the control guide and upload the manual as a PDF — the app pulls the text out (best effort) and shows it beside the control editor so you can copy command strings across. It generates profiles only; for protocols that need code, ask Claude or write a `.ccblock.js` by hand.

**Asking Claude for a block:** say *"make a Church Control block for <product>"* and attach or link the product's control protocol document (the "API", "integration protocol", "RS-232 / IP control" or "SIS" document). You'll get a `.ccblock` file (or `.ccblock.js` if the protocol needs code) to import.

---

## Profile format (`.ccblock`)

```json
{
  "format": "church-control-block",
  "formatVersion": 1,
  "id": "maker-product",            // lowercase-and-dashes, unique, never changes between versions
  "name": "Product name shown in the library",
  "manufacturer": "Maker",
  "category": "Power",              // groups it in the library: Power, Video, Audio, Lighting, Cameras…
  "version": "1.0.0",               // bump when you change the file
  "prefix": "WattBox",              // optional: starting code name for new blocks (WattBox1, WattBox2…)
  "description": "One or two sentences shown in the library and setup panel.",
  "notes": "Setup tips shown in the block's properties (where to enable the API, quirks).",
  "settings": [ … ],                // fields the installer fills in (host and port are always there)
  "connection": { … },
  "controls": [ … ],
  "poll": [ … ],                    // optional: questions to ask on a timer
  "feedback": [ … ]                 // optional: how to read the device's replies
}
```

### settings

Each setting shows as a field in the block's properties, and can be used in any template as `{key}`.

```json
{ "key": "password", "label": "Password", "type": "password", "default": "", "hint": "shown under the field" }
```
Types: `string`, `password`, `int`, `float`, `bool`, `enum` (with `"choices": [...]`). `{host}` and `{port}` are always available.

### connection

```json
"connection": {
  "type": "tcp",                       // tcp | udp | http | https | none
  "port": 23,                          // default port (the installer can change it)
  "delimiter": "\\r\\n",               // how replies are split into lines (default "\\r")
  "sendSuffix": "\\n",                 // added to the end of every command (optional)
  "pacing": 100,                       // ms between commands (some devices drop fast commands)
  "login": [                           // optional telnet-style login
    { "expect": "user", "send": "{username}" },   // expect = regular expression, case-insensitive
    { "expect": "pass", "send": "{password}" }
  ],
  "loginSuccess": "logged in",         // optional: wait for this before carrying on
  "loginTimeout": 3000,                // optional: if no prompt arrives in this many ms, skip the login
  "onConnect": ["?Model", "?Firmware"],  // sent after connecting (and logging in)
  "keepAlive": { "every": 30, "send": "?Firmware" },
  "auth": { "type": "basic", "user": "{username}", "pass": "{password}" },  // http/https only
  "headers": { "X-Api-Key": "{apikey}" }                                   // http/https only
}
```
Escapes in strings: `\r` `\n` `\t` `\xNN` (in JSON, write a backslash as `\\`, e.g. `"\\r"`). Connections reconnect automatically, back off when the device is unreachable, and bind to the control-LAN port (NIC 1).

### controls

```json
{ "name": "power", "type": "bool", "label": "Power", "onText": "On", "offText": "Off",
  "send": "PWR {value|ON:OFF}\\r" }
```
- `type`: `bool`, `trigger` (a button), `int`, `float` (with `min`, `max`, `units`, `decimals`), `string`, `enum` (with `choices`).
- `send`: the string sent when the control changes. It can be an array to send several.
- `request` (HTTP instead of `send`): `{ "method": "GET", "path": "/api/power?on={value|true:false}", "body": {…} }`.
- `"mode": "r"` = read-only (set only by feedback). Controls with `send`/`request` are read-write.
- `repeat` makes one control per number: `"name": "outlet.{n}", "repeat": { "n": [1, "{outlets}"] }` makes outlet.1…outlet.N. The range can use settings.
- Built in to every block: `connected`, `status`, `last_error`.

### templates

Anything in `{…}` is filled in when sending.

| Template | Gives |
|---|---|
| `{host}` `{port}` `{password}` | a setting |
| `{n}` `{n-1}` `{n+1}` | the repeat number, optionally shifted (0-based APIs) |
| `{value}` | the control's new value |
| `{value|ON:OFF}` | ON when true, OFF when false (any two words) |
| `{value|int}` `{value|fixed1}` | rounded number / 1 decimal place |
| `{value|index}` `{value|index+1}` | position of an enum choice (0-based / 1-based) |
| `{value|hex2}` | two-digit hex (for binary protocols) |
| `{value|url}` `{value|lower}` `{value|upper}` | URL-encoded / lower case / upper case |

### poll

```json
"poll": [
  { "every": 5, "send": "?OutletStatus" },
  { "every": 2, "repeat": { "n": [1, "{channels}"] },
    "request": { "method": "GET", "path": "/rpc/Switch.GetStatus?id={n-1}" },
    "feedback": [ { "json": "output", "set": { "relay.{n}": "$1" } } ] }
]
```
`every` is in seconds. An HTTP poll can carry its own `feedback`, which sees the poll's `{n}`.

### feedback

A rule fires when a reply line matches its regular expression, or (for HTTP JSON) when its path exists.
```json
{ "match": "^PWR=(\\d)$", "set": { "power": "$1" } }
{ "match": "^Out(\\d+) In(\\d+) All", "set": { "output.$1.source": "$2" } }        // groups work in control names too
{ "match": "^\\?OutletStatus=(.*)$", "list": { "from": "$1", "split": ",", "control": "outlet.{i}", "map": { "1": true, "0": false } } }
{ "json": "status.volume", "set": { "volume": "$1" } }                             // dot path into a JSON reply; [n] for arrays
{ "match": "^ERR", "set": { "last_error": "Device reported an error" } }
```
- `$1`…`$9` are the regular-expression groups. For `json` rules `$1` is the value found.
- Values are converted to the control's type: bool accepts 1/0, true/false, on/off and yes/no; numbers are parsed. `map` converts the device's words into values first.
- `list` splits one reply across numbered controls; `{i}` counts from 1 (or from `"start"`).

---

## Code blocks (`.ccblock.js`)

```js
export const block = {
  format: 'church-control-block', formatVersion: 1,
  id: 'maker-product', name: 'Product', manufacturer: 'Maker', category: 'Video', version: '1.0.0',
  description: '…', notes: '…',
  settings: [ { key: 'password', label: 'Password', type: 'password', default: '' } ],
  connection: { type: 'tcp', port: 4352 },   // sets the default port shown in setup
};

export function create(api) {
  api.define('power', { type: 'bool', label: 'Power' });
  const conn = api.tcp({ delimiter: '\r', onConnect: c => c.send('HELLO\r'), onLine: (line, c) => { /* parse */ api.update('power', true); } });
  return {
    start() { /* after deploy */ },
    onSet(name, value) { if (name === 'power') conn.send(`PWR ${value ? 1 : 0}\r`); },
    stop() { /* optional cleanup */ },
  };
}
```

| api | |
|---|---|
| `api.settings` | `{ host, port, …settings }` |
| `api.define(name, spec)` | make a control (same spec as profiles; `mode: 'r'` for read-only) |
| `api.update(name, value)` / `api.get(name)` | set (feedback) / read a control |
| `api.status(text, online)` / `api.error(msg)` / `api.log(…)` | status line, connected flag, last_error, log |
| `api.tcp({ host, port, delimiter, keep, onConnect, onLine, onData, onClose })` | TCP connection: `.send(text|Buffer)`, `.close()`, `.connected`; `keep: true` reconnects |
| `api.http({ method, path, body, headers, secure })` | resolves `{ status, body, json }` |
| `api.udp({ bind, multicast, onMessage })` | UDP socket: `.send(buf, port?, host?)`, `.close()`; `bind` = local port to listen on, `multicast` = groups to join |
| `api.store` / `api.save()` | an object that survives redeploys and restarts (e.g. recorded scenes); call `save()` after changing it |
| `api.every(sec, fn)` / `api.after(sec, fn)` | timers, cleaned up automatically |
| `api.md5(s)` / `api.sha256(s)` / `api.unescape(s)` | helpers |

Everything a block opens is closed when the design is redeployed.

---

## Checklist for a new block

1. Find the product's control document. Note the port, line ending, login, command and reply formats, and any connection limits or idle timeouts.
2. Write a profile if every command is "send this text, read a line back". Write a code block only when the protocol needs logic.
3. Name controls the Q-SYS way: lowercase with dots (`power`, `input`, `output.2.source`, `outlet.3`). Use `trigger` for buttons, `bool` for on/off, and `"mode": "r"` for status.
4. Bump `version` every time you change the file.
5. Import it, drag it in, deploy, then watch `status`, `last_error` and the log while you test each control on the real unit.

## Included examples (`blocks/examples/`)

- `snapav-wattbox-ip.ccblock`: telnet with login, outlets with list feedback, power readings.
- `extron-sis-switcher.ccblock`: SIS ties, an optional password with a timeout, and reply groups in control names.
- `shelly-gen2-relay.ccblock`: HTTP + JSON, with per-channel repeated polls.
- `pjlink-projector.ccblock.js`: a code block with MD5 password digests and a connection per command.
- `obsidian-netron-en4.ccblock.js`: a code block that streams sACN (E1.31) lighting levels and scenes, with priority and hand-over to a lighting console.
