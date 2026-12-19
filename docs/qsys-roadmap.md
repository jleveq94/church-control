# What to add next: Q-SYS features, made simpler

This list comes from two sources, compared with Church Control as of v1.3.2:
- the Q-SYS Designer 9.10.2 offline help (594 pages)
- the current online help at help.qsys.com for **Q-SYS 10.5.2**: every subpage of *Planning* (114), *Design* (585) and *Local Management* (53), 559 distinct pages in all

Section 8 lists what's new or different in the 10.5 online help. The goal is to do what Q-SYS does for a church, with fewer steps and plain words.

**Left out on purpose:**
- QSC hardware: I/O frames, amplifiers, NV video endpoints, touch screens, cameras, Flex and GPIO cards.
- Cinema, softphone/SIP, AVB, CobraNet, redundant Cores, licensing, vCore and Reflect cloud management.

These either need QSC hardware or don't fit a church running Dante on a Mac mini.

**Priority:**
- ★★★ means it would help most churches on day one.
- ★★ means it's useful.
- ★ means it's nice to have.

---

## 1. Running the system day to day (operator side)

| # | Q-SYS feature | What to build in Church Control | Why | Priority |
|---|---|---|---|---|
| 1.1 | **Command Scheduler** (Administrator: day, week and month calendar; repeating events) | A **Schedule** tab with a week calendar. Each event does one thing: load a snapshot, press a button, or set a control. Examples: "Sunday 7:30 AM: *Service* scene + power on", "Sunday 1:00 PM: *All off*". Events repeat weekly, monthly or on specific dates, and holidays can be skipped. A "next up" list sits on the Core page. | Q-SYS hides this in a separate Administrator app and needs Named Controls first; here any control can be picked straight from the design. Most church systems run on a weekly rhythm. | ★★★ |
| 1.2 | **Astronomical Clock** (sunrise / sunset) | Schedule events can be set "at sunset ± minutes" (parking lot and sign lights). The church's location is set once in Settings. | Lighting and signage | ★★ |
| 1.3 | **Event Log** (Core Manager: severity, filters, 5,000 events) + **Event Logger** component | An **Event log** page that records deploys, devices going offline and coming back, snapshot loads, schedule runs, panel logins, audio dropouts and errors. Filter by Normal, Warning or Error, and search. An *Event Logger* block lets your own logic add entries. | "What happened Sunday at 10:14?" Today that's only in the raw log file. | ★★★ |
| 1.4 | **E-mailer** | An **Email / notify** block, plus a Settings → Notifications page: "email me when a device has been offline for more than 5 minutes" or when the Core restarts. The block can also be wired from logic. | Volunteers aren't watching the Core | ★★ |
| 1.5 | **Status Combiner** + device Status pins | Every device already has `online`. Add a **System health** block that combines them all into one OK / Warning / Fault value and a list of what's wrong. Put it on the panel's System page and use it for notifications. | One lamp for "is everything OK" | ★★ |
| 1.6 | **System Mute** (panic button) | A built-in **System mute** control on the Core that mutes every Dante output. It's available to panels, schedules and the API, and shows a big red banner in the designer while it's on. | Feedback emergencies, and safely bringing up a new design | ★★★ ✅ done |
| 1.7 | **Global Snapshot** (saves every control) | A built-in **Global snapshots** bank, made automatically, that captures every read/write control and auto-saves the loaded snapshot ~30 s after a change. Useful for "before Easter" / "after Easter" backups and quick restores. | Today every bank has to be built by hand | ★★ ✅ done |
| 1.8 | **UCI PIN protection** (Core Manager: up to 100 PINs, assign per UCI) and **PIN Pad** | Today each station has one PIN. Add **users with PINs** (for example "Tech team" or "Worship leader") and choose which panels or **pages** each user can open. The PIN pad appears only on protected pages, so the Tech page is locked and the Main page is open. | Keeps volunteers out of the EQ page | ★★ |
| 1.9 | **UCI Viewer / Control App** (panels discovered on the network) | On the panel home page (`/`), show QR codes for every station so a tablet can be set up by scanning. Add a "Add to Home Screen" prompt (PWA) so panels run full screen. | Setting up an iPad becomes one scan | ★★ |

## 2. Audio processing blocks worth adding

These are the components a church actually uses, listed in the order that matters most. Each needs DSP in `engine/`, a schema in `web/shared/dsp-schema.js`, a panel in `dsp-editors.js`, and tests.

| # | Q-SYS component | Notes | Priority |
|---|---|---|---|
| 2.1 | **Priority Ducker** | Lowers the music or a pre-service loop when the pastor's mic or the paging mic speaks. Settings: threshold, depth, attack and release. | ★★★ |
| 2.2 | **Notch Feedback Controller** (automatic feedback suppression) | Automatic notch filters on lapel and pulpit mics. It needs careful DSP (it detects feedback and places narrow notches); start with fixed notches set during a "ring out" with a step-by-step **Ring-out assistant**. | ★★★ |
| 2.3 | **Audio Player** / **Loop Player** / **Timeline** | Plays files from the Mac (walk-in music, announcement loops, bells). Controls: play, stop, loop, playlist, and a gain per output. It can be driven by schedules. The Core Manager *Files* page becomes a **Media** page for uploading files. | ★★★ |
| 2.4 | **Audio Recorder** | Records the sermon mix to a file (choose the prefix and the date and time in the name). Start and stop from a panel or a schedule, show the free disk space, and download files from the Media page. | ★★★ |
| 2.5 | **Graphic EQ** (6–61 bands) | Familiar to volunteers for room and monitor EQ | ★★ |
| 2.6 | **Crossover** (2–6 bands) and **Delay matrix** | For sub/top splits and delayed fills | ★★ |
| 2.7 | **Continuous / Gated Ambient Compensator** | Raises the foyer and overflow volume when the room gets noisy | ★ |
| 2.8 | **AGC** (automatic gain control) | Evens out livestream and hearing-loop feeds | ★★ |
| 2.9 | **Gating automixer** (relative threshold) | We have gain sharing; gating suits panel discussions and large choirs | ★ |
| 2.10 | **Signal Presence** | Shows "signal is present" on Dante inputs as a lamp and a logic pin, for "is the wireless mic on?" | ★★ |
| 2.11 | **SPL / Leq meter** and **True Peak / LKFS loudness meter** | Sanctuary SPL limits, and livestream loudness (-16 / -23 LUFS) | ★★ |
| 2.12 | **Room Combiner** | Combines the fellowship hall and overflow with the sanctuary: walls open and closed, each room's sources and outputs. A church favourite for multipurpose spaces. | ★★ |
| 2.13 | **Crossfader**, **Gain Ramp** (we have ramp controls), **Envelope** | Smooth source changes between walk-in music and the service | ★ |
| 2.14 | **Analysis tools: RTA, Responsalyzer, Signal Probe** | An RTA on any wire (right-click → *Probe*) to hear and see a signal anywhere in the design. Q-SYS calls listening this way *Listen* / *HoverMon*. | ★★ |
| 2.15 | **AEC** (echo cancellation) | Only needed for Zoom/Teams rooms; low priority unless a conference room is added | ★ |

## 3. Control and logic blocks

| # | Q-SYS component | What it does here | Priority |
|---|---|---|---|
| 3.1 | **Selector** | One button per choice sends a value or text to a control, for "Source: Pastor / Video / Music" | ★★★ |
| 3.2 | **Control Router** | Picks which control input goes to the output | ★★ |
| 3.3 | **Value Stepper** | +/- steps for any value (dB, %, or integer) | ★★ |
| 3.4 | **Press and Hold** | Separate outputs for a short tap and a hold, for "Tap = next slide, hold 2 s = all off" | ★★ |
| 3.5 | **Control Function** (math: scale, min, max, compare, expressions) | One block with a typed formula, such as `a * 0.5 + 10` or `a > -20`, and up to 8 inputs | ★★ |
| 3.6 | **Command Buttons** (up to 64 strings via TCP, UDP or serial) | Our TCP device already does this; add a **serial and Global Caché IR "buttons" mode** with a quick paste of a code list | ★ |
| 3.7 | **Ping** and **SNMP Query** | A **Ping** block that shows online and the response time for anything with an IP (switches, projectors, the stream PC). SNMP later. | ★★ |
| 3.8 | **Date/Time** | Date and time text for panels (a clock on the lobby screen) and as logic outputs (day of week, hour) | ★★ |
| 3.9 | **Text Controller / Block Controller / Control Script** (Lua scripting with a visual block editor) | Code blocks (`.ccblock.js`) already exist. The simple version of Q-SYS's *Block Controller* is a **visual "When … then …" rule editor**: *When* `Lights.service` turns on *then* load *Service* and wait 2 s, *then* press `Projector.on`. No code needed. | ★★★ |
| 3.10 | **Control Link** (link controls between Cores) | Link two Church Control Macs (for example the main campus and a chapel). Later. | ★ |
| 3.11 | **Plugins** (third-party device drivers) | We have importable blocks. Next: an **online block library** in the app (Shure, Sennheiser, Behringer/Midas, Allen & Heath, Blackmagic ATEM, ProPresenter, Epson and Panasonic projectors, Samsung and LG displays, ETC lighting via sACN/Art-Net). | ★★★ |

## 4. Designer (schematic) features

| # | Q-SYS feature | What to build | Priority |
|---|---|---|---|
| 4.1 | **Inspector** (always-on checks: orphaned controls, signal names with no match, scripts with errors and their CPU load) | A small **⚠ badge** in the toolbar that updates as you edit, opening a list where each problem jumps to the block. Today Check Design has to be clicked. | ★★★ |
| 4.2 | **User Components** (save a configured block, or a group, to your own library) | Right-click a selection → **Save to My blocks…**. Saved blocks appear in a *My blocks* library folder and can be exported and imported between Macs. For example, a "Pastor mic chain" of strip → ducker → automix. | ★★★ |
| 4.3 | **Search and Replace** (Ctrl+H: block names, labels, code names, pin names, UCI text, with regex) | ⌘F finds anything in the design and jumps to it. ⌘H renames many things at once, such as "Wireless 1–8" → "RF 1–8", with a preview, and with optional *numbered* matches like Q-SYS's `(\d)` → `$1`. | ★★ |
| 4.4 | **Container** (collapse a group of blocks into one box) and **Channel Group** (copy a chain N times) | Select blocks → **Group into box** to make a collapsible container with only the outside pins showing. *Repeat ×N* copies a chain for 8 wireless mics in one step. | ★★ |
| 4.5 | **Signal Snakes** (bundle many wires into one) | Our Shift-drag already wires 8 channels at once. A **multi-channel flag** ("Band 1–16") would cover most of what snakes do. | ★ |
| 4.6 | **Graphic tools**: Group Box, Header, Text Block, Polygon, images | Add **text notes, frames (group boxes) and images** on the schematic for labels like "Stage left rack" | ★★ |
| 4.7 | **Script Programmer Mode** (shows each block's script access on the canvas) | A view toggle that shows each block's **code name and API access** as tags | ★ |
| 4.8 | **Emulate mode** (F6: test logic and panels without hardware) | We already have the emulator. Make the switch one click in the toolbar ("Emulate ⇄ Live"), and in emulation let you **set device inputs by hand**, such as "pretend the projector reports *on*". | ★★ |
| 4.9 | **HoverMon** (hover a pin to hear it) | Hover a pin to see its live level on a tooltip meter, and Alt-click to listen on a chosen headphone output | ★★ |
| 4.10 | **Design Properties / Design Resources** | One dialog: design name, notes, version history and **change notes when deploying** (Q-SYS keeps no history; we can) | ★★ |
| 4.11 | **Deploy history and roll back** | Every Save to Core keeps a numbered copy; **Roll back** reruns an older one. Not in Q-SYS, but a big safety net for volunteers. | ★★★ |
| 4.12 | **Templates / wizards** (Q-SYS ships example designs) | **New design from template**: "Small church (8 mics, 2 outs)", "Sanctuary + lobby + nursery feeds", "Livestream mix". The template asks how many mics and builds the chain. | ★★★ |

## 5. Touch panels (UCIs)

| # | Q-SYS feature | What to build | Priority |
|---|---|---|---|
| 5.1 | **UCI Styles / CSS + Style Controller** (switch themes at run time) | Panel **themes** (Light, Dark, High contrast, Church colours) picked per panel, plus a *style* control so logic can switch to night mode. | ★★ |
| 5.2 | **Layers + Layer Controller** (show or hide groups of elements) | Element **groups that logic can show or hide**, such as "show the Advanced controls when the Tech PIN is entered" | ★★ |
| 5.3 | **Popup button** (popup window of controls) | A button that opens a **popup** page, such as "Mic EQ" over the Main page | ★★ |
| 5.4 | **Media Display** (camera preview, URL images) | An **image / web view** element showing a camera stream (MJPEG or HLS URL) or a picture, such as the livestream preview | ★ |
| 5.5 | **Import / export UCIs, Remap / Relink controls** | Export a panel to a file and import it into another design; **Remap**: swap `Mic1` → `Mic2` across a whole page | ★★ |
| 5.6 | **UCI Controller** (build panels from a list of controls instead of a canvas) | **Auto-panel**: pick blocks and get a phone-friendly panel generated automatically, laid out by the app | ★★ |
| 5.7 | **Color Picker** | For LED wall and uplight colours (sACN) | ★ |

## 6. Core management (Core Manager)

| # | Q-SYS page | What to build | Priority |
|---|---|---|---|
| 6.1 | **Status** (every device and its state, system name) | A **Status** tab listing every device, its online/offline state, address, last seen and last error, with buttons to reconnect or open its panel. A **Rename system** field such as "Faith Church Sanctuary". | ★★★ |
| 6.2 | **Files** (audio files on the Core) | A **Media** page that goes with the Audio Player and Recorder (§2.3–2.4) | ★★★ |
| 6.3 | **Date & Time** | Show the Mac's time and time zone; warn if it's wrong (schedules depend on it) | ★★ |
| 6.4 | **Users / Roles / Access Control** | A **designer password** and roles: *Admin* (designs and deploys), *Operator* (panels and snapshots only), *Viewer*. Today anyone on the network can open `/designer/`. | ★★★ |
| 6.5 | **Backup / Utilities** (download logs, reboot) | **Backup everything** (design, state, blocks and media) to one file, and **Restore** from it. It can be done automatically each week to a folder. | ★★★ |
| 6.6 | **Network > Services, Certificates** | Show which ports are open (HTTP, QRC on 1710) with on/off switches, and HTTPS for panels with one click (the `make-certs` script already exists) | ★ |
| 6.7 | **Management APIs** (media, playlists) and **ECP** (old text protocol on port 1702) | ECP is easy to add next to QRC, for older control systems and Companion/Stream Deck plugins that speak ECP | ★ |

## 7. Making it simpler than Q-SYS

These aren't Q-SYS features. They're the places where Q-SYS is hard and Church Control can be easier.

1. **Plain-language names everywhere.** Q-SYS uses *Named Controls*, *Code Name*, *Script Access*, *Signal Names*, *Inventory* and *UCI*. Keep the Q-SYS word in a tooltip, but lead with "API name", "Flag", "Devices", "Touch panel". ★★★
2. **One app.** Q-SYS splits the work across Designer, Core Manager, Administrator, the UCI Viewer and Reflect. Church Control should keep it all in one window: Design · Panels · Schedule · Status · Media · Log · Settings. ★★★
3. **Setup checklist** on first launch: (1) name the church and room, (2) Dante Virtual Soundcard found? (3) add your mics from a template, (4) add your devices by scanning the network (PJLink, Shelly and Global Caché beacons), (5) make a panel automatically, (6) open it on an iPad with a QR code. ★★★
4. **Undo after deploy.** "Roll back to what ran last Sunday" (see 4.11). ★★★
5. **Explain instead of fail.** Every Check Design / Inspector warning gets a one-line fix button, like "Wire it", "Remove the flag" or "Name it". ★★
6. **Safe volunteer mode.** Panels never expose settings that can break the system. The designer can be locked with a PIN while the panels stay open (see 6.4). ★★

## 8. From the Q-SYS 10.5 online help (Planning, Design, Local Management)

Q-SYS 10.5 added **Convert to Signal Names**: right-click a wire to replace it with matching flags. Church Control already does this (right-click a wire → *Replace with flags*). The rest of this section is what's still missing.

### Design

| # | Q-SYS 10.5 feature | What to build in Church Control | Priority |
|---|---|---|---|
| 8.1 | **Signal Wire Tracing** (new in 10.5): click a wire or signal name to highlight the whole path upstream to the source and downstream to every destination, across pages; trace can be locked | Click a wire or flag in a new **Trace** mode (toolbar toggle or `T`) to light up the full path through blocks, flags and pages. Each page tab with part of the path gets a dot, and **Lock trace** keeps it on while you edit. Most useful for "why is there no sound in the lobby?" | ★★★ ✅ done |
| 8.2 | **Sequencer** component: N steps, each with delay, length and on/off, Start / Stop, loop, Running LED | A **Sequencer** logic block: steps 1–32, each with *wait* and *hold* times, wired to any control. It covers power-on and power-off sequences for amps, projectors and lights from any device, not just Global Caché relays. It can be started from a panel button, a schedule or *Startup*. | ★★★ ✅ done |
| 8.3 | **When** component: days of the week, start time (24 h), duration, enable, Active LED | A **When** block on the schematic: tick days, set a time and a duration, and its *active* output can be wired to anything. It's the quick version of the Schedule tab (1.1), which can come later. | ★★★ ✅ done |
| 8.4 | **Voice Activity Detector**: tells speech from noise, with Voice and Confidence outputs, an optional gated audio output and look-ahead | A **Voice detector** audio block. Its *voice* output can drive ducking, auto camera presets ("point at whoever is talking"), or a "pastor is speaking" lamp. | ★★ ✅ done |
| 8.5 | **Status scale** used by every device: OK, Compromised, Fault, Not Present, Unknown, Missing, Initializing (0–5), with colour and text; *Verbose* status now on by default | Use the same **status scale** for every device and block, not just online/offline: *compromised* (for example a projector lamp warning) and *initializing*, with colour and text everywhere. It feeds the Status page (6.1) and System health (1.5). | ★★ |
| 8.6 | **Properties Panel: Location** ("Rack 1") on every component | A **Location** field on every block, such as "Booth rack" or "Stage left". Group by location on the Status page and in search. | ★ |
| 8.7 | **Preferences: Light / Dark theme** | A dark theme for the designer and panels, for dim booths during services | ★★ |
| 8.8 | **Named hard links** to Cores (Core discovery) | In *Load from Core & Connect*, save Cores by name ("Sanctuary", "Chapel"), not just by address | ★ |

### Touch panels (UCIs)

| # | Q-SYS 10.5 feature | What to build | Priority |
|---|---|---|---|
| 8.9 | **PIN Pad** with up to 16 PINs, each unlocking a different **layer** | The way to do 1.8 and 5.2 together: a PIN element on a panel, where each PIN shows a group of hidden elements ("Tech" PIN shows the EQ controls) | ★★ |
| 8.10 | **UCI Variables** (string, number, yes/no, colour), shared across panels | **Panel variables** such as *Room name*, *Accent colour* and *Service title*, set once and used by labels and colours on every panel, and changeable from logic | ★★ |
| 8.11 | **Flexbox** layout (row or column, wrap, justify, align, gap) | **Auto-layout groups** on panels: buttons that rearrange to fit the screen and close up when some are hidden. It makes one panel work on a phone and an iPad. | ★★ |
| 8.12 | **CSS styles** (supported properties list, class reference) | Same as 5.1: themes, plus a small style editor (colours, corner radius, font) rather than raw CSS | ★ |

### Local management (Core Manager)

| # | Q-SYS 10.5 feature | What to build | Priority |
|---|---|---|---|
| 8.13 | **System Backup and Restore**: encrypted, passphrase-protected; full or selective; restore to the same or a replacement unit | Builds on 6.5. **Backup** makes one file with a passphrase holding the design, saved values, snapshots, blocks, media, settings and users, and **Restore** lets you choose what to restore. Also **Move to a new Mac mini**: restore the backup on a replacement in one step. | ★★★ |
| 8.14 | **Core Provisioning Mode**: the first start forces creating an admin login before anything else | On first launch, ask for an **admin password** for the designer. Panels stay open unless you add PINs. Part of the setup checklist (§7.3). | ★★ |
| 8.15 | **Access Management**: users, roles (Viewer can't change anything), sign-in policies, **idle session timeout 1–120 min** | Roles from 6.4, plus a read-only *Viewer* role that can see the Status page and log but can't edit or deploy, and auto sign-out after N minutes idle | ★★ |
| 8.16 | **Access Tokens** for external apps (QRWC, WebSocket control): named, show the last 4 characters only, revocable, max 100 | **API keys** for the QRC port and a new **WebSocket API**: make one per app (Companion/Stream Deck, ProPresenter scripts, a custom web page), see when it was last used, revoke it | ★★ |
| 8.17 | **Event Log records the user** for remote-control logins | The Event log (1.3) records *who*: which user deployed, which API key changed a control, which station changed a page | ★★ |
| 8.18 | **Network > Date & Time, Services, Certificates, Secure Communication** | Covered by 6.3 and 6.6. Add a switch for **HTTPS for panels** and a list of open ports with on/off switches. | ★ |
| 8.19 | **Management APIs** (bearer token; media files and playlists over HTTP) | HTTP endpoints for the Media page (2.3/6.2), so files can be uploaded from scripts | ★ |
| 8.20 | **Utilities** (download logs, reboot) and **Licensing** | Covered by *Show Log* and *Restart Server*. Add **Download diagnostics** (log, design and versions in one zip) for asking for help. No licensing. | ★ |

### Planning

| # | Q-SYS topic | What to build | Priority |
|---|---|---|---|
| 8.21 | **Network Setup Checklist** and **Dante Audio** requirements: 1 Gbps ports, QoS/DSCP (Audinate preset), PTP clock leader, receive latency, mDNS, IGMP | A **Network & Dante check** page that reports: whether Dante Virtual Soundcard is running and at what channel count and latency, the network link speed (warn under 1 Gbps or on Wi-Fi), whether this Mac is the clock leader, dropout and late-packet counts, and a short checklist with fixes ("use a wired port", "set QoS on the switch to the Audinate preset"). | ★★ |
| 8.22 | **Compatibility, upgrade and downgrade notices** | **Check for updates** in the app, comparing with the latest GitHub release and showing its notes. Warn before opening a design saved by a newer version. | ★★ |
| 8.23 | **Redundancy** (backup Core takes over) | A **standby Mac mini** that mirrors the design and takes over if the main one stops answering. Later, and only if a church asks. | ★ |
| 8.24 | **Security**: hardening steps (close unused services, change default passwords, certificates) | A short **Security check** in Check Design: designer without a password, panels without PINs, API open to everyone, HTTP only | ★ |

---

## Suggested order

1. **Safety and visibility:** System mute (1.6), Status page with the full status scale (6.1, 8.5), Event log (1.3), always-on Inspector (4.1), **signal tracing (8.1)**, deploy history and roll back (4.11), backup/restore (6.5, 8.13).
2. **Weekly automation:** **When block (8.3) and Sequencer (8.2)** first, then the Schedule tab (1.1), the "When … then …" rules editor (3.9), Selector, Value Stepper and Press and Hold (3.1–3.4), Date/Time (3.8).
3. **Audio for services:** Priority Ducker (2.1), Audio Player and Recorder with a Media page (2.3, 2.4, 6.2), feedback ring-out (2.2), Signal Presence (2.10), Graphic EQ (2.5).
4. **Faster designing:** My blocks / user components (4.2), templates (4.12), Search and Replace (4.3), groups and containers (4.4), schematic notes (4.6).
5. **Panels:** popups, layers, themes, PIN users per page (5.1–5.3, 1.8), QR setup (1.9).
6. **Access control** (6.4, 8.14–8.17), notifications (1.4), network & Dante check (8.21), update check (8.22), Room Combiner (2.12), and the online block library (3.11).
