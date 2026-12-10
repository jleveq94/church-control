# Builds designs/CAB Master 12-10-2026.json (the CAB starting design). Run: python3 scripts/make-cab-master.py
import json, os
GREEN, RED, GOLD, BLUE = '#1f9d55', '#d64545', '#c9a227', '#3b82f6'
def relay(label, seq): return {'label': label, 'sequence': seq, 'pulseMs': 500}
components = [
  {'id': 'FOH_Power', 'type': 'globalcache', 'label': 'FOH booth power (Global Caché)', 'access': 'external',
   'config': {'host': '10.10.10.32', 'port': 4998, 'model': 'itach-ip2cc', 'pollSeconds': 5, 'sequenceStep': 3, 'restoreOnReconnect': True,
              'relays': [relay('Audio console (Lowell relay)', True), relay('FOH booth', True), relay('Spare', False)], 'irCommands': [], 'serialCommands': []}},
  {'id': 'Stage_Power', 'type': 'globalcache', 'label': 'Stage rack power (Global Caché)', 'access': 'external',
   'config': {'host': '10.10.10.33', 'port': 4998, 'model': 'itach-ip2cc', 'pollSeconds': 5, 'sequenceStep': 3, 'restoreOnReconnect': True,
              'relays': [relay('Stage rack (not EN4 or DMX splitters)', True), relay('Spare', False), relay('Spare', False)], 'irCommands': [], 'serialCommands': []}},
  {'id': 'Lights', 'type': 'block:obsidian-netron-en4', 'label': 'Lighting: Obsidian EN4 (sACN)', 'access': 'external',
   'config': {'host': '', 'port': 5568, 'nicAddress': '10.20.20.31', 'firstUniverse': 1, 'universes': 2, 'channels': 48, 'scenes': 12, 'priority': 50, 'fps': 30, 'sourceName': 'Church Control CAB'}},
  {'id': 'System', 'type': 'custom', 'label': 'Whole-system power buttons', 'access': 'external',
   'config': {'controls': [{'name': 'power_on', 'type': 'trigger'}, {'name': 'power_off', 'type': 'trigger'}]}},
]
wires = [
  {'from': 'System.power_on', 'to': 'FOH_Power.sequence.on'}, {'from': 'System.power_on', 'to': 'Stage_Power.sequence.on'},
  {'from': 'System.power_off', 'to': 'FOH_Power.sequence.off'}, {'from': 'System.power_off', 'to': 'Stage_Power.sequence.off'},
]
uid = iter(range(1, 10000))
def e(type, x, y, w, h, **kw): return {'id': f'e{next(uid)}', 'type': type, 'x': x, 'y': y, 'w': w, 'h': h, 'style': kw.pop('style', {}), **kw}
def header(title):
  out = [e('label', 40, 24, 560, 56, label=title, style={'fontSize': 34, 'align': 'left'})]
  for i, p in enumerate(['Home', 'Lights', 'Power']): out.append(e('nav', 840 + i * 136, 24, 124, 56, label=p, page=p))
  return out
# Home: scene buttons
home = header('CAB')
for i in range(12):
  n = i + 1; col, row = i % 4, i // 4
  x, y = 40 + col * 304, 120 + row * 150
  home.append(e('button', x, y, 280, 120, label=f'Scene {n}', mode='trigger', bind=f'Lights.scene.{n}.go', style={'onColor': GOLD, 'fontSize': 22}))
  home.append(e('led', x + 244, y + 10, 24, 24, bind=f'Lights.scene.{n}.active', style={'onColor': GREEN}))
home += [e('value', 40, 580, 560, 56, label='Lights:', bind='Lights.current_scene'),
         e('button', 640, 580, 280, 90, label='Lights off', mode='trigger', bind='Lights.all_off', style={'onColor': RED, 'fontSize': 20}),
         e('value', 40, 650, 560, 50, label='Console:', bind='Lights.console_name'),
         e('led', 944, 600, 32, 32, bind='Lights.sending', style={'onColor': GREEN}), e('label', 984, 596, 260, 40, label='App is running the lights', style={'fontSize': 16, 'align': 'left'})]
# Lights: master, fade, hand-over, channel faders, record
lights = header('Lights')
lights += [e('label', 40, 100, 200, 36, label='Master', style={'fontSize': 18, 'align': 'left'}),
           e('fader', 40, 136, 520, 64, bind='Lights.master', orientation='horizontal', style={'onColor': GOLD}),
           e('value', 580, 140, 200, 56, label='', bind='Lights.master'),
           e('button', 800, 120, 200, 90, label='Blackout', mode='toggle', bind='Lights.blackout', style={'onColor': RED, 'fontSize': 20}),
           e('button', 1020, 120, 220, 90, label='Hand over to Lightkey', mode='toggle', bind='Lights.hand_over', style={'onColor': BLUE, 'fontSize': 16}),
           e('button', 1020, 220, 220, 60, label='Auto hand over', mode='toggle', bind='Lights.auto_hand_over', style={'onColor': BLUE, 'fontSize': 14}),
           e('value', 580, 220, 420, 56, label='Fade:', bind='Lights.fade')]
for c in range(16):
  x = 40 + c * 76
  lights.append(e('fader', x, 320, 56, 300, bind=f'Lights.ch.1.{c+1}', orientation='vertical', style={'onColor': GOLD}))
  lights.append(e('label', x, 624, 56, 28, label=str(c + 1), style={'fontSize': 14}))
lights.append(e('label', 40, 290, 400, 28, label='Universe 1, channels 1–16', style={'fontSize': 14, 'align': 'left'}))
lights.append(e('label', 40, 660, 900, 30, label='Record: set the faders, then press a scene to save the look into it (scenes hold both universes).', style={'fontSize': 14, 'align': 'left'}))
for i in range(12):
  lights.append(e('button', 40 + i * 100, 700, 88, 64, label=f'Rec {i+1}', mode='trigger', bind=f'Lights.scene.{i+1}.record', style={'onColor': RED, 'fontSize': 14}))
# Power
power = header('Power')
power += [e('button', 40, 110, 280, 120, label='System ON', mode='trigger', bind='System.power_on', style={'onColor': GREEN, 'fontSize': 24}),
          e('button', 340, 110, 280, 120, label='System OFF', mode='trigger', bind='System.power_off', style={'onColor': RED, 'fontSize': 24}),
          e('label', 40, 260, 600, 40, label='FOH booth', style={'fontSize': 20, 'align': 'left'}),
          e('button', 40, 304, 280, 100, label='Audio console', mode='toggle', bind='FOH_Power.relay.1', style={'onColor': GOLD, 'fontSize': 20}),
          e('button', 340, 304, 280, 100, label='FOH booth', mode='toggle', bind='FOH_Power.relay.2', style={'onColor': GOLD, 'fontSize': 20}),
          e('value', 640, 304, 600, 50, label='State:', bind='FOH_Power.sequence.state'),
          e('led', 640, 364, 28, 28, bind='FOH_Power.connected', style={'onColor': GREEN}), e('label', 676, 360, 400, 36, label='FOH Global Caché online', style={'fontSize': 14, 'align': 'left'}),
          e('label', 40, 440, 600, 40, label='Stage', style={'fontSize': 20, 'align': 'left'}),
          e('button', 40, 484, 280, 100, label='Stage rack', mode='toggle', bind='Stage_Power.relay.1', style={'onColor': GOLD, 'fontSize': 20}),
          e('value', 640, 484, 600, 50, label='State:', bind='Stage_Power.sequence.state'),
          e('led', 640, 544, 28, 28, bind='Stage_Power.connected', style={'onColor': GREEN}), e('label', 676, 540, 400, 36, label='Stage Global Caché online', style={'fontSize': 14, 'align': 'left'}),
          e('label', 40, 620, 1200, 60, label='The EN4 lighting node and DMX splitters are not on a relay, so lights work all week.', style={'fontSize': 14, 'align': 'left'})]
design = {
  'name': 'CAB Master 12-10-2026', 'version': 1, 'components': components, 'audioWires': [], 'values': {}, 'wires': wires,
  'panels': [{'id': 'cab', 'name': 'CAB', 'width': 1280, 'height': 800, 'background': '#0d0f13',
              'pages': [{'id': 'home', 'name': 'Home', 'elements': home}, {'id': 'lights', 'name': 'Lights', 'elements': lights}, {'id': 'power', 'name': 'Power', 'elements': power}]}],
  'stations': [{'id': 'Booth', 'name': 'CAB booth iPad', 'panelId': 'cab', 'pin': '', 'idleSeconds': 0, 'idlePage': ''}],
}
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.makedirs(os.path.join(root, 'designs'), exist_ok=True)
with open(os.path.join(root, 'designs', 'CAB Master 12-10-2026.json'), 'w') as f: json.dump(design, f, indent=2)
print('wrote designs/CAB Master 12-10-2026.json')
