#!/usr/bin/env python3
"""Offline DSP verification for the audio engine: renders test signals through each block
and compares the result with theory (RBJ filter math, compressor curves, delay, mixing).
Run: python3 test/dsp_check.py   (needs numpy; builds nothing, expects engine/build/ccaudio)"""
import json, math, os, socket, subprocess, sys, tempfile, time
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, 'engine', 'build', 'ccaudio')
RATE = 48000
PORT = 21000 + os.getpid() % 2000
passed = failed = 0

def ok(cond, msg):
    global passed, failed
    if cond: passed += 1; print('  ✓', msg)
    else: failed += 1; print('  ✗', msg)

class Eng:
    def __init__(self, ins=4, outs=4):
        self.p = subprocess.Popen([BIN, '--offline', '--inputs', str(ins), '--outputs', str(outs), '--port', str(PORT), '--block', '64'], stderr=subprocess.DEVNULL)
        for _ in range(100):
            try: self.s = socket.create_connection(('127.0.0.1', PORT)); break
            except OSError: time.sleep(0.05)
        self.f = self.s.makefile('r'); self.id = 0; self.outs = outs
        self.read()  # hello
    def read(self): return json.loads(self.f.readline())
    def call(self, **kw):
        self.id += 1; kw['id'] = self.id
        self.s.sendall((json.dumps(kw) + '\n').encode())
        while True:
            r = self.read()
            if r.get('id') == self.id: return r
    def load(self, blocks, wires): return self.call(cmd='load', graph={'blocks': blocks, 'wires': wires})
    def set(self, b, c, v): return self.call(cmd='set', block=b, ctl=c, value=v)
    def run(self, frames, inputs):
        path = tempfile.mktemp(suffix='.raw')
        r = self.call(cmd='run', frames=frames, input=inputs, capture=path)
        assert r['ok'], r
        a = np.fromfile(path, dtype=np.float32).reshape(-1, self.outs); os.unlink(path); return a
    def close(self): self.p.kill(); self.p.wait()

def w(f, fp, t, tp): return {'from': f, 'fromPin': fp, 'to': t, 'toPin': tp}
def db(x): return 20 * math.log10(max(abs(x), 1e-12))
def resp_db(ir, f):
    H = np.fft.rfft(ir); k = int(round(f * len(ir) / RATE)); return db(abs(H[k]))
def rbj(t, f0, g, q):  # reference implementation in Python
    A = 10 ** (g / 40); w0 = 2 * math.pi * f0 / RATE; cs, sn = math.cos(w0), math.sin(w0); al = sn / (2 * q); sa = 2 * math.sqrt(A) * al
    if t == 'peak': b = [1 + al * A, -2 * cs, 1 - al * A]; a = [1 + al / A, -2 * cs, 1 - al / A]
    elif t == 'lowshelf': b = [A * ((A + 1) - (A - 1) * cs + sa), 2 * A * ((A - 1) - (A + 1) * cs), A * ((A + 1) - (A - 1) * cs - sa)]; a = [(A + 1) + (A - 1) * cs + sa, -2 * ((A - 1) + (A + 1) * cs), (A + 1) + (A - 1) * cs - sa]
    elif t == 'highpass': b = [(1 + cs) / 2, -(1 + cs), (1 + cs) / 2]; a = [1 + al, -2 * cs, 1 - al]
    elif t == 'lowpass': b = [(1 - cs) / 2, 1 - cs, (1 - cs) / 2]; a = [1 + al, -2 * cs, 1 - al]
    elif t == 'highshelf': b = [A * ((A + 1) + (A - 1) * cs + sa), -2 * A * ((A - 1) + (A + 1) * cs), A * ((A + 1) + (A - 1) * cs - sa)]; a = [(A + 1) - (A - 1) * cs + sa, 2 * ((A - 1) - (A + 1) * cs), (A + 1) - (A - 1) * cs - sa]
    return b, a
def mag(b, a, f):
    z = np.exp(-1j * 2 * np.pi * f / RATE); return db(abs((b[0] + b[1] * z + b[2] * z * z) / (a[0] + a[1] * z + a[2] * z * z)))

e = Eng()
print('Gain staging')
e.load([{'id': 'In', 'kind': 'input', 'channels': 2, 'first': 1}, {'id': 'Out', 'kind': 'output', 'channels': 2, 'first': 1}], [w('In', 1, 'Out', 1), w('In', 2, 'Out', 2)])
y = e.run(4800, {'1': {'type': 'dc', 'level': 0}, '2': {'type': 'dc', 'level': -6.0206}})
ok(abs(y[-1, 0] - 1.0) < 1e-6 and abs(y[-1, 1] - 0.5) < 1e-5, 'input to output passes signal unchanged at 0 dB')
e.set('In', 'gain.1', -6.0206); e.set('Out', 'mute.2', 1)
y = e.run(4800, {'1': {'type': 'dc', 'level': 0}, '2': {'type': 'dc', 'level': 0}})
ok(abs(y[-1, 0] - 0.5) < 1e-4, f'input gain -6 dB halves the level ({y[-1, 0]:.4f})')
ok(y[-1, 1] == 0, 'output mute silences the channel')
ok(np.all(np.abs(np.diff(y[:200, 0])) < 0.02), 'gain change ramps instead of stepping (no click)')
e.set('Out', 'invert.1', 1); y = e.run(480, {'1': {'type': 'dc', 'level': 0}})
ok(y[-1, 0] < 0, 'polarity invert flips the sign')
print('Parametric EQ vs RBJ cookbook')
e.load([{'id': 'In', 'kind': 'input', 'channels': 1, 'first': 1}, {'id': 'EQ', 'kind': 'peq', 'channels': 1, 'extra': 3}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}], [w('In', 1, 'EQ', 1), w('EQ', 1, 'Out', 1)])
for k, v in {'band.1.type': 0, 'band.1.frequency': 1000, 'band.1.gain': 6, 'band.1.q': 1.4, 'band.2.type': 1, 'band.2.frequency': 120, 'band.2.gain': -4, 'band.2.q': 0.707, 'band.3.type': 3, 'band.3.frequency': 80, 'band.3.q': 0.707}.items(): e.set('EQ', k, v)
ir = e.run(RATE, {'1': {'type': 'impulse', 'level': 0}})[:, 0]
refs = [rbj('peak', 1000, 6, 1.4), rbj('lowshelf', 120, -4, 0.707), rbj('highpass', 80, 0, 0.707)]
worst = 0
for f in [30, 60, 80, 120, 250, 500, 1000, 2000, 5000, 10000]:
    expect = sum(mag(b, a, f) for b, a in refs); got = resp_db(ir, f); worst = max(worst, abs(expect - got))
ok(worst < 0.05, f'3-band response matches theory within {worst:.3f} dB at 10 frequencies')
ok(abs(resp_db(ir, 1000) - (6 + mag(*refs[1], 1000) + mag(*refs[2], 1000))) < 0.05, f'peak band gives +6 dB at 1 kHz ({resp_db(ir, 1000):.2f} dB)')
ok(resp_db(ir, 80) < -3.5, f'80 Hz high-pass is about -3 dB at its corner, plus the shelf ({resp_db(ir, 80):.2f} dB)')
e.set('EQ', 'bypass', 1); ir = e.run(RATE, {'1': {'type': 'impulse', 'level': 0}})[:, 0]
ok(abs(resp_db(ir, 1000)) < 0.01 and abs(resp_db(ir, 60)) < 0.01, 'bypass is flat')
print('Dynamics')
e.load([{'id': 'In', 'kind': 'input', 'channels': 1, 'first': 1}, {'id': 'C', 'kind': 'comp', 'channels': 1}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}], [w('In', 1, 'C', 1), w('C', 1, 'Out', 1)])
for k, v in {'threshold': -20, 'ratio': 4, 'knee': 0, 'attack': 1, 'release': 50, 'makeup': 0}.items(): e.set('C', k, v)
y = e.run(RATE, {'1': {'type': 'sine', 'freq': 1000, 'level': -8}})[:, 0]
pk = db(np.max(np.abs(y[-4800:])))
ok(abs(pk - (-17)) < 0.75, f'compressor 4:1 at -20: a -8 dB peak comes out near -17 dB ({pk:.2f})')
gr = e.call(cmd='meters')['v']; grv = [m[2] for m in gr if m[0] == 'C' and m[1] == 'gr'][0]
ok(8 < grv < 9.5, f'gain reduction meter reads about 9 dB ({grv})')
y = e.run(RATE // 2, {'1': {'type': 'sine', 'freq': 1000, 'level': -30}})[:, 0]
ok(abs(db(np.max(np.abs(y[-4800:]))) + 30) < 0.2, 'below threshold the compressor leaves the signal alone')
e.load([{'id': 'In', 'kind': 'input', 'channels': 1, 'first': 1}, {'id': 'L', 'kind': 'limiter', 'channels': 1}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}], [w('In', 1, 'L', 1), w('L', 1, 'Out', 1)])
e.set('L', 'threshold', -6)
y = e.run(RATE, {'1': {'type': 'sine', 'freq': 500, 'level': 0}})[:, 0]
pk = db(np.max(np.abs(y[-4800:])))
ok(pk <= -5.8, f'limiter holds a 0 dB sine to -6 dB ({pk:.2f})')
e.load([{'id': 'In', 'kind': 'input', 'channels': 1, 'first': 1}, {'id': 'G', 'kind': 'gate', 'channels': 1}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}], [w('In', 1, 'G', 1), w('G', 1, 'Out', 1)])
for k, v in {'threshold': -45, 'range': 40, 'release': 20, 'hold': 10}.items(): e.set('G', k, v)
y = e.run(RATE // 2, {'1': {'type': 'sine', 'freq': 300, 'level': -55}})[:, 0]
ok(abs(db(np.max(np.abs(y[-4800:]))) - (-95)) < 1, f'gate closes and pulls -55 dB down by its 40 dB range ({db(np.max(np.abs(y[-4800:]))):.1f})')
y = e.run(RATE // 2, {'1': {'type': 'sine', 'freq': 300, 'level': -20}})[:, 0]
ok(abs(db(np.max(np.abs(y[-4800:]))) + 20) < 0.1, 'gate opens for signal above threshold')
print('Delay, mixer, router, automixer, signal generator')
e.load([{'id': 'In', 'kind': 'input', 'channels': 1, 'first': 1}, {'id': 'D', 'kind': 'delay', 'channels': 1, 'extra': 500}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}], [w('In', 1, 'D', 1), w('D', 1, 'Out', 1)])
e.set('D', 'delay', 10)
y = e.run(2000, {'1': {'type': 'impulse', 'level': 0}})[:, 0]
ok(int(np.argmax(np.abs(y))) == 480, f'10 ms delay puts the impulse at sample 480 ({int(np.argmax(np.abs(y)))})')
e.load([{'id': 'In', 'kind': 'input', 'channels': 3, 'first': 1}, {'id': 'M', 'kind': 'mixer', 'channels': 3, 'extra': 2}, {'id': 'Out', 'kind': 'output', 'channels': 2, 'first': 1}],
       [w('In', 1, 'M', 1), w('In', 2, 'M', 2), w('In', 3, 'M', 3), w('M', 1, 'Out', 1), w('M', 2, 'Out', 2)])
for k, v in {'crosspoint.1.1.on': 1, 'crosspoint.2.1.on': 1, 'crosspoint.2.1.gain': -6.0206, 'crosspoint.3.2.on': 1, 'input.3.gain': 6.0206, 'output.2.gain': -6.0206}.items(): e.set('M', k, v)
y = e.run(4800, {'1': {'type': 'dc', 'level': -20}, '2': {'type': 'dc', 'level': -20}, '3': {'type': 'dc', 'level': -20}})
ok(abs(y[-1, 0] - 0.15) < 1e-4, f'mixer sums input 1 (0 dB) + input 2 (-6 dB) into output 1 ({y[-1, 0]:.4f})')
ok(abs(y[-1, 1] - 0.1) < 1e-4, f'input gain and output gain both apply ({y[-1, 1]:.4f})')
e.set('M', 'crosspoint.1.1.on', 0); y = e.run(4800, {'1': {'type': 'dc', 'level': -20}, '2': {'type': 'dc', 'level': -20}})
ok(abs(y[-1, 0] - 0.05) < 1e-4, 'turning a crosspoint off removes that input')
e.load([{'id': 'In', 'kind': 'input', 'channels': 3, 'first': 1}, {'id': 'R', 'kind': 'router', 'channels': 3, 'extra': 1}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}],
       [w('In', 1, 'R', 1), w('In', 2, 'R', 2), w('In', 3, 'R', 3), w('R', 1, 'Out', 1)])
e.set('R', 'select.1', 3); y = e.run(480, {'1': {'type': 'dc', 'level': 0}, '3': {'type': 'dc', 'level': -6.0206}})
ok(abs(y[-1, 0] - 0.5) < 1e-5, 'router output follows the selected input')
e.load([{'id': 'In', 'kind': 'input', 'channels': 2, 'first': 1}, {'id': 'A', 'kind': 'automix', 'channels': 2}, {'id': 'Out', 'kind': 'output', 'channels': 3, 'first': 1}],
       [w('In', 1, 'A', 1), w('In', 2, 'A', 2), w('A', 1, 'Out', 1), w('A', 2, 'Out', 2), w('A', 3, 'Out', 3)])
y = e.run(RATE, {'1': {'type': 'sine', 'freq': 400, 'level': -20}, '2': {'type': 'sine', 'freq': 700, 'level': -40}})
talk = db(np.max(np.abs(y[-4800:, 0]))); idle = db(np.max(np.abs(y[-4800:, 1])))
ok(abs(talk + 20) < 0.3, f'automixer keeps the talking mic near full level ({talk:.1f} dB)')
ok(idle < -75, f'automixer turns the quiet mic down by about 40 dB more ({idle:.1f} dB)')
mtr = e.call(cmd='meters')['v']; gr2 = [m[2] for m in mtr if m[1] == 'channel.2.gr'][0]
ok(gr2 > 35, f'channel 2 gain-reduction meter shows {gr2} dB')
e.load([{'id': 'S', 'kind': 'siggen'}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}], [w('S', 1, 'Out', 1)])
e.set('S', 'frequency', 1000); e.set('S', 'level', -12)
y = e.run(RATE, {})[:, 0]
ok(abs(db(np.max(np.abs(y))) + 12) < 0.05 and abs(np.argmax(np.abs(np.fft.rfft(y))) - 1000) <= 1, 'signal generator makes a 1 kHz sine at -12 dBFS')
e.set('S', 'type', 2); y = e.run(RATE, {})[:, 0]
spec = np.abs(np.fft.rfft(y)) ** 2; lo = spec[100:200].mean(); hi = spec[1000:2000].mean()
ok(8 < 10 * math.log10(lo / hi) < 12, f'pink noise falls about 10 dB per decade ({10 * math.log10(lo / hi):.1f} dB)')
print('Channel strip (console order: trim, HPF, LPF, gate, 6-band EQ, comp, delay, fader)')
e.load([{'id': 'In', 'kind': 'input', 'channels': 1, 'first': 1}, {'id': 'Ch', 'kind': 'channel', 'channels': 1}, {'id': 'Out', 'kind': 'output', 'channels': 1, 'first': 1}], [w('In', 1, 'Ch', 1), w('Ch', 1, 'Out', 1)])
ir = e.run(RATE, {'1': {'type': 'impulse', 'level': 0}})[:, 0]
ok(max(abs(resp_db(ir, f)) for f in [30, 100, 1000, 10000]) < 0.01, 'a fresh channel strip is flat (filters, gate and compressor out; EQ flat)')
for k, v in {'hpf.bypass': 0, 'hpf.frequency': 100, 'hpf.slope': 1, 'lpf.bypass': 0, 'lpf.frequency': 10000, 'lpf.slope': 0,
             'band.1.gain': -3, 'band.4.gain': 6, 'band.4.q': 2, 'band.6.gain': 2}.items(): e.set('Ch', k, v)
ir = e.run(RATE, {'1': {'type': 'impulse', 'level': 0}})[:, 0]
refs = [rbj('highpass', 100, 0, 0.5412), rbj('highpass', 100, 0, 1.3066), rbj('lowpass', 10000, 0, 0.7071), rbj('lowshelf', 100, -3, 0.9), rbj('peak', 2500, 6, 2), rbj('highshelf', 12000, 2, 0.9)]
worst = max(abs(sum(mag(b, a, f) for b, a in refs) - resp_db(ir, f)) for f in [25, 50, 100, 200, 500, 1000, 2500, 5000, 10000, 16000])
ok(worst < 0.05, f'HPF 24 dB/oct + LPF 12 dB/oct + 3 EQ bands match theory within {worst:.3f} dB')
ok(abs(sum(mag(b, a, 100) for b, a in refs[:2]) + 3.01) < 0.05, 'the 24 dB/oct high-pass is a Butterworth: -3 dB at its corner')
ok(resp_db(ir, 25) < -45, f'two octaves below an 100 Hz 24 dB/oct HPF is down about 48 dB ({resp_db(ir, 25):.1f})')
e.set('Ch', 'eq.bypass', 1); e.set('Ch', 'hpf.bypass', 1); e.set('Ch', 'lpf.bypass', 1)
e.set('Ch', 'trim', 6.0206); e.set('Ch', 'gain', -6.0206)
y = e.run(4800, {'1': {'type': 'dc', 'level': -20}})[:, 0]
ok(abs(y[-1] - 0.1) < 1e-4, 'trim +6 and fader -6 cancel out')
e.set('Ch', 'polarity', 1); y = e.run(2400, {'1': {'type': 'dc', 'level': -20}})[:, 0]
ok(y[-1] < 0, 'polarity flips the signal')
e.set('Ch', 'polarity', 0); e.set('Ch', 'trim', 0); e.set('Ch', 'gain', 0)
for k, v in {'comp.bypass': 0, 'comp.threshold': -20, 'comp.ratio': 4, 'comp.knee': 0, 'comp.attack': 1, 'comp.release': 50}.items(): e.set('Ch', k, v)
e.run(RATE // 2, {'1': {'type': 'sine', 'freq': 1000, 'level': -8}}); e.call(cmd='meters')  # settle, then reset peak-hold meters
y = e.run(RATE // 2, {'1': {'type': 'sine', 'freq': 1000, 'level': -8}})[:, 0]
pk = db(np.max(np.abs(y[-4800:])))
mt = {m[1]: m[2] for m in e.call(cmd='meters')['v'] if m[0] == 'Ch'}
ok(abs(pk + 17) < 0.75 and 8 < mt['comp.gr'] < 9.5, f'channel compressor: -8 dB in comes out near -17 dB, GR meter {mt["comp.gr"]} dB')
ok(abs(mt['meter.in'] + 8) < 0.3 and abs(mt['meter.out'] - pk) < 0.5, f'input meter {mt["meter.in"]} dB and output meter {mt["meter.out"]} dB read correctly')
e.set('Ch', 'comp.bypass', 1)
for k, v in {'gate.bypass': 0, 'gate.threshold': -45, 'gate.range': 40, 'gate.release': 50}.items(): e.set('Ch', k, v)
y = e.run(RATE // 2, {'1': {'type': 'sine', 'freq': 300, 'level': -55}})[:, 0]
ok(abs(db(np.max(np.abs(y[-4800:]))) + 95) < 1, f'channel gate closes below threshold by its range ({db(np.max(np.abs(y[-4800:]))):.1f} dB)')
e.set('Ch', 'gate.bypass', 1); e.set('Ch', 'delay.bypass', 0); e.set('Ch', 'delay.ms', 5)
y = e.run(2000, {'1': {'type': 'impulse', 'level': 0}})[:, 0]
ok(int(np.argmax(np.abs(y))) == 240, 'channel delay 5 ms = 240 samples')

print('Wiring rules')
r = e.load([{'id': 'A', 'kind': 'gain', 'channels': 1}, {'id': 'B', 'kind': 'gain', 'channels': 1}], [w('A', 1, 'B', 1), w('B', 1, 'A', 1)])
ok(not r['ok'] and 'loop' in ' '.join(r['errors']), 'a feedback loop is refused')
r = e.load([{'id': 'In', 'kind': 'input', 'channels': 2}, {'id': 'B', 'kind': 'gain', 'channels': 1}], [w('In', 1, 'B', 1), w('In', 2, 'B', 1)])
ok(not r['ok'] and 'two sources' in ' '.join(r['errors']), 'two wires into one input are refused')
r = e.set('Nope', 'gain', 0); ok(not r['ok'], 'unknown block is reported')
e.close()
print(f'\n{passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
