# Church Control (v1.0)

## Mac app (Apple silicon and Intel)

Download **Church-Control-<version>-mac.dmg** from the [Releases page](https://github.com/jleveq94/church-control/releases), open it and drag **Church Control** to Applications. Nothing else to install: Node.js and the audio engine are inside the app.

- The first time, macOS says it can't check the app for malicious software (it isn't notarized with an Apple Developer ID yet). Click **Done**, then open **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.
- The designer opens in the app's **own window** (no browser needed), with a normal Mac menu bar: **File → Designer (⌘1) / Touch Panels (⌘2)**, Open in Browser (⇧⌘B), Show Data Folder, Show Log, Restart Server; **Edit** (undo, copy, paste); **View** (reload, zoom, full screen); **Window**. Links to panels open in their own windows. Open and save dialogs are the normal Mac ones.
- **Closing the window keeps Church Control running** in the menu bar (three faders icon), so touch panels, devices, schedules and audio keep working; click the icon or the app again to reopen the designer. **Quit** (⌘Q) stops the whole control system, so it asks first. The menu bar icon also has **Emulator Mode** (no devices needed) and **Start at Login** (starts in the background without a window).
- Unsaved changes are kept as a draft when you close the designer, and come back next time.
- Your designs and settings are kept in `~/Library/Application Support/Church Control/` (`data` for the live system, `data-emulator` for Emulator Mode); the log is in `~/Library/Logs/Church Control/runtime.log`. Updating the app keeps them.
- Allow the microphone when macOS asks: that's how the audio engine reads Dante Virtual Soundcard and other inputs.
- Use the app *or* the LaunchAgent from `scripts/install-macos-service.sh` on the Mac mini, not both: they use the same ports.

### One Core, edit from any Mac

The **Mac mini is the Core**: it runs the design and does all the processing (audio, devices, logic, panels), and keeps doing so with no window open. Install the same app on any other Mac on the network to edit the design from there:

1. **On the Mac mini:** open Church Control and choose **This Mac Is the Core** (the first time it asks; a Mac that already has a design stays the Core). Optionally give it a name in the designer's **Settings → This Core** (e.g. *Sanctuary*); that page also lists its addresses. Turn on **Start at Login**.
2. **On your laptop or another Mac:** open Church Control and choose **Connect to a Core…** (⌘K, also in the menu bar icon). It lists the Cores it finds on the network (Bonjour), or type an address (`church-mini.local` or `192.168.1.20`). Allow *Local Network* access when macOS asks.
3. The designer opens with the Core's design, and its header shows **⇄ Sanctuary**. **Load from Core** brings in the design it's running; **Save to Core & Run** sends your changes back and runs them. Nothing runs on the laptop, and closing its window quits the app.

- Several people can have the designer open at once. The header shows **👥 Booth iMac also editing**. If someone saved to the Core after you loaded it, Save to Core & Run says who saved and when, and asks before replacing their version. Unsaved changes are kept as a draft on each Mac.
- Any browser works too: `http://<core-address>:8080/designer/`.
- **This Mac Is the Core** switches a Mac back to running its own Core. **Emulator Mode** still runs a private test copy on the Mac you're using.
- Anyone on the control network can open the designer, so keep the control network private (no guest Wi-Fi).

To build the app yourself on a Mac: `npm ci && mac/build-app.sh` (needs Xcode or the command-line tools); the .dmg and .zip land in `dist/`. Publishing a GitHub release builds them and attaches them to the release automatically (the **Mac app** workflow); you can also run that workflow by hand for an existing tag.

**Release notes:** the same workflow fills in an empty release description from `release-notes/<tag>.md` (for example `release-notes/v1.3.3.md`), or from `release-notes/next.md` when there's no file for that tag. A first line `# Title` becomes the release title. The notes are read from `main`, and a description you wrote yourself is never replaced.

## Try it without a Mac mini: Emulate mode

Double-click **Start Emulator.command** (Mac) or **Start Emulator (Windows).bat**. The first time, macOS may say it can't verify the developer: right-click the file → **Open** → **Open**. It checks for Node.js (and opens the download page if it's missing), sets itself up, and opens the designer in your browser. Close the Terminal window to stop it. You can also run `npm run emulate` from Terminal.

- Runs a design on your own computer, like Q-SYS Designer's Emulate. It has its own data folder (`data-emulator/`) and its own ports (designer on **8088**, QRC on **1711**), so it never touches the Mac mini's design and can run next to a real install.
- **Dante inputs play simulated sources:** three talkers who take turns (so the automixer works), a looping worship song (music L/R, kick, bass), pink noise and a tone. Choose what each input plays on the **Emulator** tab.
- **Audio is processed for real** by the same audio engine, so meters, EQ, gates, compressors, limiters and the automixer behave as they will live. Tick **Listen** to hear Dante out 1–2 on your speakers or headphones (always starts muted). With no speakers, it processes silently.
- **Devices are simulated:** Global Caché (all models), WattBox, Extron SIS, Shelly and PJLink get a simulated unit on your computer that answers like the real product, so sequencing, feedback and reconnects all work. Other products are "held": their controls work and keep their values.
- The emulator demo adds a **Power** page to the touch panel (System ON/OFF, relays, WattBox outlets, projector). Open the panel at `http://localhost:8088/p/Booth`, or from an iPad on the same Wi-Fi with the address shown on the Emulator tab. Panels show an **EMULATOR** tag.
- **Moving a design:** **Emulator** tab or **Settings → Export design file**, then **Import design file…** on the Mac mini.
- On Windows the audio engine isn't built, so audio blocks show "not built"; everything else works.


A simple Q-SYS-style control system for Faith Church. **The Mac mini is the core.** There is no Q-SYS Core: the Mac mini runs the design, **does all the audio processing** (like a Q-SYS Core's DSP), controls every device on the control port, carries Dante on its second port, and serves the panels. It has four parts:

- a browser-based **designer**, for devices, audio, wiring, snapshots, panels and stations
- an **audio engine** (`engine/`, written in C) that processes Dante audio in real time through Dante Virtual Soundcard
- **touch panels**, served by URL to iPads, browsers and Crestron TSW panels
- a **Q-SYS-compatible external API**, so Companion, Crestron and Extron can control it

## Run it

1. Install **Node.js 20 or newer** on the Mac: https://nodejs.org (LTS installer), or `brew install node`.
2. Install Apple's command-line build tools once (needed to compile the audio engine): `xcode-select --install`
3. Open Terminal in this folder:
   ```
   npm install
   npm start
   ```
   `npm install` also builds the audio engine. If that step printed a message instead, run `npm run build-audio` after step 2.
4. Open **http://localhost:8080/designer/**. It opens on the **Schematic**, with a demo design already loaded, including a full audio path.
5. Open **http://localhost:8080/p/Booth** to see the demo touch panel. On an iPad, use `http://<mac-ip>:8080/p/Booth`.

To run the tests: `npm test` (123 end-to-end checks, including Emulate mode, including test tone → mixer → EQ → limiter → Dante out on a simulated audio device). `npm run test:dsp` (needs Python + numpy) checks the DSP math against theory: 38 checks, EQ curves within 0.001 dB of the RBJ reference.

Without Dante Virtual Soundcard the audio engine reports "device not found" and keeps retrying; everything else works. To try the audio without DVS, set **Settings → Audio device name contains** to your Mac's speakers (e.g. `MacBook Pro Speakers`, or run `engine/build/ccaudio --list` to see names) and restart.

## What's in this build

| Area | Works now |
| --- | --- |
| Schematic | Q-SYS-style design canvas. **Add blocks fast:** drag from the library, or double-click the canvas (or press `/` or Tab, or right-click) and type what you want; a *Recent* folder keeps your usual blocks at the top. **Wire fast:** drag pin to pin and the wire snaps to the nearest compatible pin, with a label showing where it will land; drop it anywhere on a block to take its next free input; hold **Shift** as you let go to wire every channel at once (Dante in 1–8 → mixer in 1–8); let go on empty space to add a block that arrives already wired; drop a library block on an audio wire to insert it in the middle. Round pins carry audio (one wire per input; an output can feed many). Square pins are controls: click **+ control pins** on any block to choose which controls show (works before deploying for audio blocks, custom controls, logic and snapshot banks), or drop a control wire on a block and pick the control. Wire one control to another and the second follows the first (invert per wire). Right-click a block, wire or the canvas for more. **Double-click any block for its control panel, Q-SYS style** (it opens even before you deploy, greyed out, so you can see what the block will have). The **matrix mixer** opens as a mixing console: a strip per input with a send to every output (click = on/off, drag sideways = level, double-click = 0 dB), mute and fader, then output masters with meters; switch to **Crosspoints** for the full grid (the default for mixers with more than 8 outputs). The **Snapshot Bank** shows Load and Save buttons for every snapshot (Load lights bright green while the controls still match what was saved, dim green once they change), **Load previous / next**, the ramp time, the last snapshot loaded and a **live, editable list of the controls it saves and recalls — drag any control, or a whole block by its panel title, straight into the list** (each row has ✕ to remove), plus a live **Write protect** toggle on write-protect and scene banks. The built-in **Global snapshots** bank (always present, like Q-SYS) captures every read/write control and auto-saves the loaded snapshot a few seconds after a change. **Drag controls and statuses out of any block's control panel onto the schematic** for live, operable readouts pinned there: a status from the Mac mini Core, a meter, a working fader, toggle or button. Drag a control by its ⠿ grip (audio panels show it when you point at a control). **To take several at once**, ⌘-click them (Ctrl-click on Windows and Linux), draw a box around them on the panel's background, or press ⌘A, then drag any one: they land together, laid out as they were in the panel (*Add to schematic* does the same without dragging). **Snapshot Load/Save and Prev/Next buttons** come out the same way and stay live and clickable (a Load button keeps its bright/dim match-state colour). **Click a readout to restyle it in Properties:** label, card or compact look, style (fader, knob, meter, button, momentary button, LED, text, drop-down: whichever suit the control), size, colour and text size; drag its corner to resize (a fader or meter wider than it is tall lies on its side). ⌘-click or box-select readouts to change or move several together. Delete removes them. **Group and label gear with coloured boxes:** click **▭ Label box** to drop a labelled, coloured rectangle behind the blocks (drag to move, drag its corner to resize, double-click to rename, recolour it in Properties) — like Q-SYS's background graphics. Drag controls — or a **whole block** by its control-panel title — onto a **snapshot bank** instead and they're added to that bank's Contents (the bank highlights as you hover; whole-block membership supersedes its single controls; the Global bank already holds everything). Snapshots hold settings you can change, so read-only statuses, meters and triggers are refused, by name. **Logic blocks** show their gate (AND, OR, NOT, flip-flop, delay, startup) with input buttons and an output lamp. **Devices, block files, custom controls and the Core** get a laid-out panel: status lamps and readouts, buttons, knobs and faders, text to send, and numbered controls grouped into tiles (WattBox outlets with on/off and reset, switcher outputs with source buttons; gain 1–8 and mute 1–8 become channel strips). Other audio blocks open a **console-style editor** like a dLive processing screen: an EQ graph with draggable band handles (drag = frequency and gain, scroll = Q, double-click = flat) plus HPF/LPF handles, gate and compressor transfer curves (drag to set threshold) with gain-reduction meters, knobs (drag up/down, Shift = fine, double-click = default, click the value to type it), faders with meters, a matrix crosspoint grid (click = on/off, drag = level), and automixer strips. "Control list" switches to the raw list. Box-select, Shift-click, drag to move (snaps to grid), ⌘C/⌘V/⌘D copy-paste-duplicate with the wires between, ⌘Z/⇧⌘Z undo/redo, Delete, arrow-key nudge, F to fit, scroll to pan, ⌘-scroll or pinch to zoom. Renaming a block updates wires, panel buttons, snapshots and starting values. **Put on a panel…** (block properties or right-click) makes touch-panel controls for it. |
| Properties | Click a block and the right side shows a **property grid laid out like Q-SYS Designer's**: the block's own *Properties* (channel and band counts, **Max / Min Gain** for its faders, logic Function and Input Count, Snapshot Count and Mode Normal / Scene / WriteProtect, router Selection Controls, **sACN direction, universe(s), channels, priority and destination**, IP address, port and driver settings), **Channels** (Type: Mono / Stereo / Multi-Channel and Count), channel names that show on the pins and strips, **Graphic Properties** (Label, Position, Fill, Notes) and **Script Access Properties** (Code Name, Script Access None / Script / External / All). Hover a row to read what it does; search the grid. Select several blocks of one kind to change them together ("(mixed)" where they differ); select different kinds and you get the properties they share. The **Gain** block has Q-SYS's **Enable Ramp Controls**: Increase / Decrease buttons (a click moves one step, holding ramps over *Time* after *Hold Off*), Continuous or Discrete with a Number of Steps; on a panel they become momentary *Volume up / down* buttons. **Logic** has AND, OR, NAND, NOR, XOR, NOT XOR, 1 of N (2–64 inputs), NOT, flip-flop, delay and startup. |
| Pages & flags | Split the schematic into **pages**, like Q-SYS Designer: Audio on one, Video on another, Control (power, relays) on a third. Click **+** to add a page; double-click a tab to rename it; drag tabs to reorder; right-click a tab to delete it (its blocks move to the next page). Move blocks by dragging them onto a tab or with right-click → *Move to page…*. Each page keeps its own zoom and scroll. **Signal tracing:** press **T** (or the *Trace* button) and select a wire, pin, flag or block: its whole path lights up upstream and downstream, through blocks, flags and other pages (a dot on a page tab means the signal goes on there); everything else dims. **Flags** (Q-SYS *signal names*) connect pins without a wire, on the same page or across pages: click a pin and start typing, Enter to apply. An output flag feeds every input flag with the same name (not case sensitive; an output name can be used once). Shift-click several pins and type "Lobby" to name them Lobby 1, Lobby 2…; works for audio pins and control pins. Double-click a flag, or right-click → *Go to*, to jump to the other end. Moving a block to another page turns its wires to that page into flags, and right-click a wire → *Replace with flags* does the same by hand. A flag that matches nothing, or a duplicate output name, is drawn red and listed by Check Design. |
| Load / Save to Core | Like Q-SYS: **Load from Core & Connect (F8)** lists the Core with its status, running design, version and when it was saved, and loads it; **Save to Core & Run (F5)** sends your edits and runs them. The header says "Unsaved changes" or "In sync with Core · vN". Unsaved edits are kept in the browser, so a reload or a closed tab loses nothing. If someone else saves to the Core while you edit, you're told, and Save asks before replacing their version. **File ▾** also has New design, Open design file… (⌘O) and Save design file (⌘S, `.ccdesign.json`); Shift+F6 checks the design. |
| Core | Built-in **Core** component, always present (the code name is reserved): `Core.status`, `Core.ok`, `Core.cpu`, `Core.memory`, `Core.uptime`, `Core.panels`, `Core.devices_online/offline`, `Core.nic1`, `Core.nic2`, `Core.design`, `Core.audio`, `Core.audio_ok`, `Core.dsp_load`, `Core.audio_dropouts`, and `Core.reboot_runtime` (restarts the service). The demo panel has a **System** page showing them. |
| Audio processing | Runs on this Mac mini, in and out through **Dante Virtual Soundcard** (64×64 standard, 128×128 Pro), 48 kHz, 64-sample blocks (1.3 ms). Blocks: **channel strip** (console-style: trim, polarity, HPF and LPF at 12 or 24 dB/oct, gate, 6-band parametric EQ, compressor, delay, fader, mute, input/output meters) · **Dante inputs / outputs** (gain, mute, polarity, meters per channel) · **matrix mixer** (crosspoint on/gain, input and output gain/mute, output meters) · **router** · **parametric EQ** (up to 16 bands: peak, shelves, high/low pass) · **compressor** (soft knee, linked) · **gate** (with hold and range) · **limiter** · **delay** (up to 10 s) · **meter** (RMS + peak) · **signal generator** (sine, white, pink) · **gain-sharing automixer** (pulpit/lectern) · **gain** · **voice detector** (tells speech from music, noise and tones: a *Voice* output for ducking, a "speaking" lamp or camera presets, with threshold, hold and minimum level, and an optional audio output that only passes while someone talks). Every audio control is a normal control: panels, snapshots, wires and the QRC API all reach it. Wiring follows Q-SYS rules: one source per input, no feedback loops. A church-sized design (64 in/64 out, 32 strips with gate + 6-band EQ + compressor, 48×24 mixer, automixer, 24 delays and limiters) used 13% of one core on the build server. |
| Global Caché | **iTach IP2CC/WF2CC, iTach Flex (relay/sensor, IR, serial), Global Connect (relay, IR, serial), GC-100, IP2IR, IP2SL.** Unified TCP API on port 4998. Relays: `relay.N` on/off, `relay.N.pulse` (ms per relay), `all.on`/`all.off`, and **power sequencing**: `sequence.on` switches the ticked relays on in order and `sequence.off` switches them off in reverse, `sequence.step` seconds apart (amps last on, first off). Contact-closure sensors (`sensor.N`) on Flex. IR commands from Global Caché codes or Pronto hex (`ir.<name>`). RS-232 pass-through on port 4999 with command buttons and baud/parity set on connect. If the unit loses power it forgets its relays, so the app puts them back when it reconnects. Double-click it on the schematic for a power control screen. Wire relays to a power strip's remote/trigger input or a contactor coil, never mains directly. |
| Lighting (sACN) | **Send and receive sACN (streaming DMX over IP, ANSI E1.31)** as a built-in block — the design talks to a lighting console or node the way Q-SYS does. **Receive:** listen to one or more universes and each DMX channel arrives as a live, read-only value you can wire into logic, a gain, an automix duck or a panel, or read over QRC — follows sACN **priority** (highest source wins, HTP merge of equals) and drops a source after the 2.5 s data-loss timeout, showing the winning **source** name and priority. **Send:** stream the design's channels out to fixtures or a node (Obsidian NETRON, Pathway, ETC, a dimmer) — wire or set the **Channel** pins, with a **Master** and a **Blackout** over the whole rig, at a priority you choose. Pick the **direction**, the **first universe** and how many, **channels per universe** (1–512; the first 8 show as pins, the rest via *+ control pins* or the block's panel), **0–100 %** or **raw DMX 0–255**, the lighting-VLAN **NIC**, and for sending the priority, frame rate, multicast-or-unicast destination and source name. Multicast `239.255.<hi>.<lo>` on UDP 5568. Emulate mode streams to a simulated node (never a real rig) and feeds a test chase into a receiver so you can see it move. (For scene playback with recorded looks and fades, the **Obsidian NETRON EN4** example block is still there.) |
| Imported blocks | **Add new products without updating the app.** A block is one file: a `.ccblock` profile (JSON: connection, controls, replies, polling; no code, safe to import) or a `.ccblock.js` code block (for protocols that need logic; off until you allow it). Import on the **Blocks** tab, with **+ Import** on the schematic library, or by dropping the file on either. It appears in the library under *Imported · category* straight away. Importing a newer version replaces the old one (kept in `data/blocks/.previous/`) and redeploys any design using it. Examples included: WattBox (telnet), Extron SIS, Shelly (HTTP/JSON) and PJLink (code). Format guide: **BLOCKS.md**. |
| Devices | **TCP/UDP device** (command buttons, raw send, reply parsing with regex rules, `\r \n \xNN` escapes, Shure-style `>` delimiter) · **Custom Controls** (virtual devices and panel-only state) |
| Logic | Flip-flop, delay, AND, OR, NAND, NOR, XOR, NOT XOR, 1 of N, NOT, startup trigger, **Sequencer** (up to 32 steps that turn on one after another, each with its own delay and on-time; Off runs them in reverse, with loop and stop: amp racks, projector power) and **When** (a weekly schedule: tick the days, set the time and how long it lasts; *Active* is on during it, *Start* and *End* pulse at the edges), plus **wires** between any two controls |
| System mute | **Core → System mute** silences every Dante output at once, in the audio engine, with a 50 ms fade. It stays on through restarts; while it's on the designer shows a red **SYSTEM MUTE** badge (click to unmute). Put it on a panel like any control. |
| Snapshots | A built-in **Global** bank that captures every read/write control in the design and auto-saves the loaded snapshot ~30 s after a change (like Q-SYS), plus your own banks that hold only the controls you add (**drag a control or a whole block into the bank's panel list** — open the bank by double-clicking it — or onto the bank on the schematic, type them in its Contents, or wire control pins in) · 1–24 snapshots · **Load next / previous** (no wrap) · ramp 0–60 s with on/off switching at 50% (the Global bank captures instantly, no ramp) · states: empty / saved / loaded / changed, with Q-SYS Load-button colours (bright = matches, dim = changed) · normal, write-protect and scene modes, with a live **Write protect** toggle on the panel |
| Panels | **Build pages by dragging from the design.** The Panels tab lists every block and its controls (*From the design*). Drag one control and it becomes the element that suits it: dB levels → vertical faders, other levels → horizontal faders with a caption, on/off → toggle buttons (mutes light red, bypasses amber), triggers → buttons, choices → a row of radio buttons, read-only levels → meters, status → indicator + label. Drag a whole block for a ready-made group: channel strips (name, fader, meter, mute), one strip per channel for Dante I/O, automixers and matrix mixers (sized to fit the screen), snapshot banks as scene buttons, devices as their buttons, levels and status. Drop a control on an element to rebind it, or double-click an element to choose its control. Elements: buttons (toggle, momentary, trigger, set value / radio, step), faders, meters, value displays, indicators, labels, page buttons and snapshot buttons (tap = load, hold 2 s = save). Box-select and Shift-click, drag with snapping guides to other elements (⌥ to place freely), resize, align / space evenly / match size, ⌘C/⌘V copy-paste (across pages and panels), ⌘D, ⌘Z undo, arrow nudge, right-click for more. Page tabs: click to open, drag to reorder, double-click to rename (page buttons follow). Live test mode in the designer |
| Stations | One permanent URL per screen (`/p/<station>`) · change which panel it shows, then deploy, and screens reload themselves · PIN · idle return-to-page · each station is a component (online, clients, touch, page) so logic can change its page |
| External API | QRC-compatible JSON-RPC on TCP 1710: Logon, NoOp, StatusGet, Component.GetComponents / GetControls / Get / Set, Control.Get / Set, ChangeGroup.* (including AutoPoll), Snapshot.Load / Save. Only components set to "External API" or "All" are visible |
| Safety | Deploy keeps live values · values and snapshots are saved to `data/state.json` · duplicate code names are rejected · "Check design" lists unbound buttons, missing controls, empty snapshot banks, and a server listening on every port |

## Testing with real gear

- **Core health:** open Devices → Core in the designer, or the System page on the demo panel. On the Mac mini, set the two port addresses in Settings; `Core.nic1` and `Core.nic2` turn to NOT FOUND (and `Core.ok` goes off) if a cable or address is lost.
- **A Crestron panel as a Companion surface:** Stations → **Companion surface…** turns a TSW panel into a Stream Deck on the wall (8 × 4 like an XL, or other sizes). The project runs on the panel and talks to Companion itself (Satellite protocol, WebSocket port 16623, Companion 3.5 or later), so it doesn't need Church Control running. The panel can use DHCP; Companion needs a fixed address. It appears in Companion under **Surfaces** once it connects, with live button images, hold and multi-touch, pages, brightness and PIN lock. To change Companion's address, or search the network for it, hold **Hold for setup** in the panel's bottom corner. Tested against Companion 5.1.5, not yet on a real panel.
- **Projector or anything with a TCP protocol:** Devices → Add → TCP/UDP Device. Add command buttons such as `PWR ON\r`. Use the `tx` control in "Live controls" to send any string by hand and watch `rx` for replies.
- **Companion:** use Companion's Q-SYS module pointed at the Mac mini's control IP, port 1710. Companion sees the Mac mini as a Q-SYS Core. Set the components you want visible to "External API" access. The `Core` status component is visible by default.

## Going live on the Mac mini (two network ports)

0. **Dante Virtual Soundcard:** install and license DVS. In DVS settings choose the **Dante port (NIC 2, the built-in Ethernet)**, 48 kHz, and the channel count (64×64), then start it. In Dante Controller, route sources to the Mac mini's DVS receive channels and its transmit channels to your amps and recorders. The first time the app runs from Terminal, macOS asks whether Terminal may use the microphone. **Allow it**, because macOS treats DVS inputs as a microphone. If audio inputs are silent later when running as a service, open System Settings → Privacy & Security → Microphone and turn on node and Terminal.

1. **Settings → Control port address (NIC 1):** pick the Prod-Control address. **Dante port (NIC 2):** pick the Dante address. This server never listens on the Dante port. Restart afterward.
2. HTTPS with the church's own certificate authority:
   ```
   npm run make-certs -- control.faithchurch.internal 192.168.51.20
   ```
   In Settings, set the certificate file, key file and root CA paths. Then restart. On each iPad, open `http://<ip>:8080/ca.crt`, install the profile, then turn on full trust under Settings → General → About → Certificate Trust Settings.
3. To start automatically: turn on **Start at Login** in the app (or use `bash scripts/install-macos-service.sh` instead of the app). Turn on automatic login for the Mac user so it comes back after a power cut.
4. Edit from your own Mac: install the app there and choose **Connect to a Core…** (see *One Core, edit from any Mac* above). Choosing a Control port address (step 1) still lets the app on the Mac mini itself open the designer.

### Crestron TSW touch panels

A Crestron TSW panel (TSW-760, 770, 1060, 1070 and similar) shows a station through a small CH5 project that the Core builds for it. The project frames the station page full screen and reconnects by itself when the Core restarts. You never rebuild it for panel changes: deploy, and the panel updates like an iPad does.

First get into the panel. On the panel's setup screen, finish first-boot (new firmware makes you create an admin user), give it a fixed IP, and make sure SSH is on. If the panel is locked by a previous system and the setup screen won't open, connect Crestron Toolbox over USB-C and run `restore` in its Text Console — that bypasses the locked UI.

There are two ways to load it, both on the **Stations** tab:

**A panel that shows one fixed station** — click **Crestron…** on that station's row. Pick the address the panel reaches the Core on (the control port, NIC 1), type the panel's IP, user and password, and click **Send to panel**. The Core uploads the project over SFTP and runs `projectload`. Or **Download .ch5z** and load it with Crestron Toolbox. The password is not saved.

**A panel you set up from the app (auto-enroll)** — under **Crestron panels**, click **Add a Crestron panel** and send (or download) a one-time *bootstrap* project. From then on, whenever that panel powers on it reports to the Core and appears in the **Crestron panels** list; pick which station it shows from the dropdown there. Changing the station switches the panel live — you never load anything onto it again. This is the "plug it in and set it up in Church Control" flow.

None of this has been tried on real Crestron hardware yet. If a panel shows "This panel's browser is too old", update its firmware.

## Not in this build yet (next)

- **Dante routing control** (making Dante Controller subscriptions from the app) on NIC 2. Audio in and out works now through DVS.
- Audio file player and multitrack recorder; acoustic echo cancellation; feedback suppression
- A drag-and-drop audio schematic (the Audio tab is a source-picker list for now)
- Drag-and-drop schematic canvas (devices and wiring are lists for now), shared layers and pop-ups, a block-based driver builder
- Designer login (keep the designer on the control LAN only for now)

## Folder map

```
server/            runtime (Node.js)
  index.js         HTTP/HTTPS, WebSocket, startup
  engine.js        control model: values, ranges, wires, ramps
  runtime.js       deploy, design check, persistence, stations
  qrc-server.js    Q-SYS-compatible external API
  core-status.js   the built-in Core component (this Mac mini's health)
  audio-host.js    starts and supervises the audio engine, sends it the design and controls
  drivers/dsp.js   audio blocks as components
  drivers/         custom, tcp, snapshot, logic (qsys.js is a hidden legacy bridge)
web/designer/      designer app
  schematic.js     the schematic canvas (blocks, wiring, quick add)
  panel-editor.js  the panel (UCI) builder
  uci-build.js     turns controls and blocks into panel elements and groups
  properties.js    the Q-SYS-style property grid shown when a block is selected
  block-panels.js  the double-click control panels for snapshots, logic, devices and custom controls
  dsp-editors.js   the double-click console screens for audio blocks and Global Caché
  catalog.js       categories and each block's controls (shared by the two above)
  picker.js        the searchable popup (quick add, control pickers, right-click menus)
web/panel/         touch panel page
web/shared/        panel renderer + live connection, flags (signal names) (shared)
data/              design.json, state.json, config.json, certs/ (created on first run)
scripts/           make-certs.sh, install-macos-service.sh
mac/               the Mac app: menu-bar launcher (Launcher.swift), Info.plist, icon, build-app.sh
.github/workflows/mac-app.yml  builds the Mac app and attaches it to releases
test/run-tests.js  end-to-end tests
test/dsp_check.py  DSP math checks (offline renders)
server/emulator.js   Emulate mode (simulated devices, held devices, input sources)
server/emulators/    simulated Global Caché, WattBox, Extron, Shelly and PJLink units (also used by the tests)
engine/src/sim.c     simulated Dante input sources
blocks/examples/  example block files
BLOCKS.md         how to write a block file
test/fake-globalcache.js  simulated Global Caché unit used by the tests
```
