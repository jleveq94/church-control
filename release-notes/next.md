# Next release

## What's new

### Block Builder — add a device without touching a file

A new **Build a block** mode on the **Blocks** tab walks you through creating a block for a device, no JSON or code required:

- **Guided steps** — device identity, how to reach it (TCP/telnet, UDP or HTTP, with optional login or API-key auth), its controls (toggles, buttons, numbers, text, pick-lists, and repeated sets like `outlet.1…8`), and optional reply rules so controls follow the device's state.
- **Manuals to hand** — paste links to the control guide and/or upload the manual as a PDF. The PDF is kept with the block and its text is pulled out (best effort, no external services) and shown in a searchable pane beside the control editor, so you can copy command strings as you go.
- **Live preview & check** — the generated `.ccblock` is shown as you build, validated against the Core, with any problems listed before you commit. **Create block** installs it just like importing a file; it appears under **Imported** in the component library, ready to drag onto the schematic.

The builder writes profile blocks (`.ccblock`), which cover telnet/TCP, UDP and HTTP/JSON gear. Protocols that need real logic (checksums, password hashing) still want a code block — ask Claude or write a `.ccblock.js`.

_Add notes here as features land. On release, this file is renamed to `release-notes/<tag>.md` (its first `# Title` line becomes the release title)._
