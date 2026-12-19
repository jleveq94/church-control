# Crestron TSW touch panels

## What's new

### Crestron TSW panels
- A Crestron TSW panel (TSW-760, 770, 1060, 1070 and similar) can now show a station. On the **Stations** tab, click **Crestron…** next to a station.
- **Send to panel**: type the panel's IP address, user and password. The Core uploads a small CH5 project to the panel over SSH and loads it. The password isn't saved.
- **Download .ch5z** if you'd rather load it with Crestron Toolbox.
- The project shows the station full screen. It reconnects by itself when the Core restarts or the network drops. Panel changes don't need a new project: deploy, and the panel updates.
- First time: finish the panel's setup screen (create the admin user), give it a fixed IP and make sure SSH is on.

### Older panel browsers
- The touch panel page now runs on older browsers (Chrome 61 and later), so it works on panel firmware that isn't the newest.

## Notes
- Not yet tried on real Crestron hardware. If a panel shows "This panel's browser is too old", update its firmware.
