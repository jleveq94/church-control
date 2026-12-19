# Crestron TSW touch panels, Q-SYS-style snapshots and schematic readouts

## What's new

### Snapshots, the Q-SYS way
- Every design now has a built-in **Global snapshots** bank, like Q-SYS: it captures **every read/write control** in the whole design, so you can save and recall the entire state without adding anything to it. It's always on the schematic and can't be renamed or deleted. Set how many snapshots it holds (1–24) in its properties.
- The Global bank **auto-saves** the loaded snapshot about 30 seconds after any control changes, so your current look is kept without pressing Save (turn it off in its properties). It captures instantly, with no ramp.
- Snapshot banks now have **Load next** and **Load previous** buttons (and controls, so you can wire them to a button or a Crestron key). They stop at the ends — no wrapping around.
- A **Write protect** switch on the control panel of a write-protect or scene bank: flip it to block Save while you recall looks, flip it back to store again — live, without redeploying.
- Load buttons match Q-SYS's colours: **bright** green while the controls still match what was saved, **dim** once they've changed, dark when the slot is empty.

### Live readouts on the schematic
- Open any block's control panel (double-click it) and **drag a control onto the schematic** to drop a live readout there — a quick status view without opening the block. For example, open the Mac mini Core and drag its status reader onto the canvas.
- Readouts are **live and operable**: a status or meter shows the current value; a fader, toggle or button you can actually use, right on the schematic. They track the blocks as you pan and zoom. Drag a readout's header to move it; **✕** or **Delete** removes it.

### Build a snapshot by dragging onto it
- Drag a control out of a block's control panel, or a **whole block** (by the title at the top of its control panel), and drop it **onto a snapshot bank** on the schematic to add it to that bank — no need to type names in its properties. The bank highlights as you hover.
- A whole block means all of its controls; adding it tidies away any single controls of that block you'd added before. The built-in Global bank already holds everything, so it declines.

### Crestron TSW panels
- A Crestron TSW panel (TSW-760, 770, 1060, 1070 and similar) can now show a station. On the **Stations** tab, click **Crestron…** next to a station.
- **Send to panel**: type the panel's IP address, user and password. The Core uploads a small CH5 project to the panel over SSH and loads it. The password isn't saved.
- **Download .ch5z** if you'd rather load it with Crestron Toolbox.
- The project shows the station full screen. It reconnects by itself when the Core restarts or the network drops. Panel changes don't need a new project: deploy, and the panel updates.
- First time: finish the panel's setup screen (create the admin user), give it a fixed IP and make sure SSH is on.

### Crestron panels that set themselves up (auto-enroll)
- New on the **Stations** tab: a **Crestron panels** section. Click **Add a Crestron panel** and load a one-time *bootstrap* project onto the panel (send it over the network, or download it for Crestron Toolbox).
- After that, whenever the panel powers on it reports to the Core and appears in the list — online, with its address. Pick which station it shows from the dropdown.
- Changing the station switches the panel **live**. You never load anything onto the panel again; one panel can be moved between stations from the app.
- Rename or forget a panel from the same list.

### Older panel browsers
- The touch panel page now runs on older browsers (Chrome 61 and later), so it works on panel firmware that isn't the newest.

## Notes
- Not yet tried on real Crestron hardware. If a panel shows "This panel's browser is too old", update its firmware.
