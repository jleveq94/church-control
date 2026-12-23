# Next release

## What's new

### Build a snapshot bank by dragging controls into a list

Double-click a snapshot bank to open its control panel and you now get a **live list of the controls it saves and recalls**, right under the Load/Save buttons. Open any device (double-click it) and **drag one of its controls — or the whole block by its panel title — straight into the list**. Each entry shows up immediately, whole blocks are tagged, and every row has a ✕ to remove it. The drop area highlights as you drag over it.

This is the easy way to build a scene or write-protect bank: no typing control names, no dropping onto a small block icon on the canvas. (Dropping onto the bank on the schematic still works, and the built-in Global bank still holds everything automatically.)

### Snapshot buttons (and any control) as live readouts on the schematic

Dragging a control out of a block's control panel onto the canvas has always made a live, operable readout. Now **snapshot Load/Save and Prev/Next buttons can be dragged out the same way** — they land on the schematic as live, clickable buttons, and a Load button keeps its Q-SYS match-state colour (bright green while the controls still match what was saved, dim once they've changed). Put the Load buttons for your scenes right on the canvas next to the gear they control, like Q-SYS when you're connected to the Core.

### Label boxes: organise the schematic with colour

A new **▭ Label box** button on the schematic toolbar drops a coloured, labelled rectangle **behind** your blocks — group a rack, a room or a signal chain under a clear heading, Q-SYS-graphics style. Drag it to move, drag its corner to resize, double-click to rename, and pick a colour (preset or custom) and text shade in Properties. Delete removes it. Boxes live on a page and are saved with the design.

### sACN (E1.31): send and receive lighting over the network

A new built-in **sACN** block brings streaming DMX-over-IP into the design, both directions — the way Q-SYS does it when it's connected to the Core.

- **Receive** a lighting console or node: pick a universe (or several) and every DMX channel shows up as a **live, read-only value**. Wire a channel into logic, a gain, an automix duck, a camera preset or a panel, or read it over the QRC API. It follows sACN **priority** (the highest source wins, HTP merge of equals) and names the source it's listening to, dropping it after the 2.5-second data-loss timeout.
- **Send** the design out to fixtures or a node (Obsidian NETRON, Pathway, ETC, a dimmer): wire or set the **Channel** pins and stream them as sACN, with a **Master** and a **Blackout** over the whole rig and a priority you choose.

Set the **direction**, the **first universe** and how many, **channels per universe** (1–512 — the first 8 appear as pins, the rest via *+ control pins* or the block's panel), values as **0–100 %** or **raw DMX 0–255**, the lighting-VLAN NIC, and for sending the priority, frame rate, multicast-or-unicast destination and source name. In **Emulate** mode a Send block streams to a simulated node (never a real rig) and a Receive block shows a gentle test chase, so you can wire and watch it before you're on site. (The scene-playback **Obsidian NETRON EN4** example block, with recorded looks and fades, is still there.)

_Add notes here as features land. On release, this file is renamed to `release-notes/<tag>.md` (its first `# Title` line becomes the release title)._
