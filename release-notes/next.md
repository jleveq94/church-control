# Crestron TSW touch panels

## What's new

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
