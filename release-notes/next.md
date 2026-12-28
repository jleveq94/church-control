# Next release

## What's new

### Drag several controls onto the schematic at once

In a block's control panel, **⌘-click** controls to pick them, draw a box around them on the panel's background, or press **⌘A**. Drag any one and they all land on the schematic, laid out as they were in the panel. **Add to schematic** at the bottom of the panel does the same without dragging. A group dropped on a snapshot bank goes into the bank.

This works in **every** control panel now. Audio blocks, logic, the Sequencer, When and Global Caché had no way to drag a control out before.

### Change how a readout looks

Click a readout on the schematic and Properties shows its **label**, **look** (a card with a title bar, or compact), **style** (fader, knob, meter, button, momentary button, LED, text or drop-down, whichever suit the control), **width and height**, **colour** and **text size**. Drag its corner to resize it; a fader or meter wider than it is tall lies on its side. ⌘-click readouts, or draw a box around them, to change or move several together. Blocks and readouts selected together move together, and undo covers all of it.

### Snapshot banks refuse what they can't save

A snapshot holds settings you can change. Dropping a read-only status, a meter or a trigger on a bank used to list it there and never save it. Now the bank says why it can't take it, and in a mixed group adds the rest. Entries like that already in a bank are marked **not saved** in its panel, so you can remove them.

### Fixes

- A readout you had just dropped or selected stretched across the schematic. It keeps its size now.
- Scrolling with the pointer over a readout did nothing, or turned the knob under it. It now pans and zooms like the rest of the schematic, so scrolling past can't change a live level.
- Letting go of a control over a control panel no longer leaves a readout hidden underneath it.
- Label box titles were nearly invisible: *Auto* text colour was white on a pale tint. It's dark now.
