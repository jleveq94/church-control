#!/usr/bin/env python3
"""Draws the app icon (1024 px PNG): three faders on a rounded blue square. Usage: make-icon.py out.png"""
import sys
from PIL import Image, ImageDraw

S = 1024
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
m = 100  # macOS icon grid margin
top, bot = (40, 92, 170), (18, 40, 84)
for y in range(m, S - m):  # vertical gradient
    t = (y - m) / (S - 2 * m)
    c = tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3))
    d.line([(m, y), (S - m, y)], fill=c + (255,))
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([m, m, S - m, S - m], radius=185, fill=255)
bg = Image.new('RGBA', (S, S), (0, 0, 0, 0)); bg.paste(img, mask=mask)
d = ImageDraw.Draw(bg)
xs, knobs = [330, 512, 694], [560, 380, 640]
for x, k in zip(xs, knobs):
    d.rounded_rectangle([x - 14, 250, x + 14, 774], radius=14, fill=(8, 20, 44, 255))
    d.rounded_rectangle([x - 14, k, x + 14, 774], radius=14, fill=(90, 200, 250, 255))
    d.rounded_rectangle([x - 72, k - 38, x + 72, k + 38], radius=22, fill=(240, 244, 250, 255))
    d.line([(x - 50, k), (x + 50, k)], fill=(60, 80, 110, 255), width=8)
bg.save(sys.argv[1])
