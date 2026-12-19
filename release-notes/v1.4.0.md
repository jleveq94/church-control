# Edit from any Mac, signal tracing, voice detector, Sequencer and When

## What's new

### One Core, edit from any Mac
- The Mac mini is the **Core**: it runs the design and does all the processing.
- Install the app on any other Mac and choose **Connect to a Core…** (⌘K). It finds the Cores on your network, or you can type an address. The designer opens with the Core's design; **Load from Core** and **Save to Core & Run** work over the network. Nothing runs on that Mac.
- The first time the app opens, it asks whether this Mac is the Core or should connect to one. A Mac that already has a design keeps being the Core.
- Name your Core in **Settings → This Core** (that page also shows its addresses).
- The header shows which Core you're editing and **who else has the designer open**. If someone saved after you loaded the design, saving tells you who and when, and asks before replacing their version.


### Signal tracing
- Press **T** (or click **Trace** under the schematic) and select a wire, pin, flag or block. Its whole signal path lights up, upstream to the source and downstream to every destination. Everything else dims.
- The trace follows audio through blocks (channel by channel through EQs, gains and delays; through every input on mixers) and control through logic blocks. It also follows flags onto other pages: a dot on a page tab means the signal goes on there.
- **Lock** (⇧T) keeps the path lit while you select and edit other things.

### Voice detector
- A new audio block (under *Delay & utilities*) that tells speech from music, noise and tones.
- Its **Voice** output turns on while someone is talking. Use it for ducking, a "pastor is speaking" lamp or camera presets.
- Settings: threshold, hold time and minimum level. It also shows a confidence bar and the noise floor.
- Optional audio output that only passes sound while there is speech, with look-ahead so the first syllable isn't cut.

### Sequencer and When logic blocks
- **Sequencer:** up to 32 steps that turn on one after another, each with its own delay and on-time (0 = stays on). **Off** runs them in reverse. Has loop and stop. Use it for amp racks, projector power or anything that must come on in order.
- **When:** a weekly schedule. Tick the days and set the start time and how long it lasts. **Active** is on during the window; **Start** and **End** pulse at the edges. Wire it to a Sequencer, a snapshot or a mute.
- Both have their own control panels (double-click the block).

### System mute
- **Core → System mute** silences every Dante output at once, with a short fade. It stays on through restarts.
- While it's on, the designer shows a red **SYSTEM MUTE** badge; click it to unmute. Put it on a touch panel like any other control.


### A real Mac app window
- The designer opens in the app's **own window** instead of your web browser.
- The app has a normal Mac menu bar:
  - **File:** Designer (⌘1), Touch Panels (⌘2), Open in Browser (⇧⌘B), Show Data Folder, Show Log, Restart Server.
  - **Edit:** undo, cut, copy and paste in text fields.
  - **View:** reload, zoom in and out, full screen.
  - **Window:** minimize and bring all to front.
- Questions like "Delete page?" and renaming use normal Mac dialogs. Open design and Save design to file use the standard Mac file pickers.
- Links to touch panels and stations open in their own app windows. Links to other websites open in your browser.

### Keeps running when you close the window
- **Closing the window doesn't stop anything.** Touch panels, devices and audio keep running from the menu bar icon (three faders). Click the icon or the app to open the designer again.
- **Quit (⌘Q)** stops the whole control system, so it asks first. Logging out or shutting down doesn't ask.
- Changes you haven't saved to the Core are kept as a draft when you close the designer, and they come back next time.
- **Start at Login** starts Church Control in the background with no window open.

## Download
- **Church-Control-<version>-mac.dmg**: open it and drag Church Control into Applications.
- **Church-Control-<version>-mac.zip**: the same app as a zip.

Both run on Apple Silicon and Intel Macs.

The first time you open the app, macOS says it can't check it for malicious software, because the app isn't notarized yet. Click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway**.
