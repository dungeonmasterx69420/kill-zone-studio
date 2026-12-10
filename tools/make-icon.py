"""Builds every program icon from the two hand-editable SVGs in assets/icons:
  kz-camcorder.svg     the kill-zone.net favicon character shooting with a VHS camcorder (32 grid)
  kz-camcorder-16.svg  simplified variant for 16 px (16 grid)
Writes public/favicon.svg, public/favicon.ico (16/32/48), public/apple-touch-icon.png (180),
public/icon-192.png, public/icon-512.png, public/icon-maskable-512.png and build/icon.ico (program + installer).
The SVGs are pixel art made only of <rect> elements, so this script draws them itself (no browser needed)
and scales with nearest neighbour, which is what the browser does with shape-rendering="crispEdges".
Run: python tools/make-icon.py"""
import io
import shutil
import struct
import xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'assets' / 'icons'
PUBLIC = ROOT / 'public'
BUILD = ROOT / 'build'
MASKABLE_BG = (0x22, 0x23, 0x24, 255)  # the darkest grey of the camcorder body, from the icon's own palette


def draw(svg_path):
    """Draws an SVG made of <rect>s at its grid size (1 SVG unit = 1 pixel)."""
    root = ET.parse(svg_path).getroot()
    n = int(root.get('viewBox').split()[2])
    img = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    for el in root.iter('{http://www.w3.org/2000/svg}rect'):
        x, y, w, h = (int(float(el.get(k))) for k in ('x', 'y', 'width', 'height'))
        c = el.get('fill').lstrip('#')
        a = round(float(el.get('opacity', '1')) * 255)
        layer = Image.new('RGBA', (n, n), (0, 0, 0, 0))
        layer.paste((int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), a), (x, y, x + w, y + h))
        img = Image.alpha_composite(img, layer)
    return img


def png_bytes(img):
    buf = io.BytesIO()
    img.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


def write_ico(path, frames):
    """ICO with one PNG frame per size, so each size keeps exactly the pixels drawn for it."""
    blobs = [png_bytes(f) for f in frames]
    head = struct.pack('<HHH', 0, 1, len(frames))
    offset = 6 + 16 * len(frames)
    entries = b''
    for f, b in zip(frames, blobs):
        s = f.width % 256  # 256 is written as 0
        entries += struct.pack('<BBBBHHII', s, s, 0, 0, 1, 32, len(b), offset)
        offset += len(b)
    path.write_bytes(head + entries + b''.join(blobs))


big, small = draw(SRC / 'kz-camcorder.svg'), draw(SRC / 'kz-camcorder-16.svg')


def at(size):
    return small if size == 16 else big.resize((size, size), Image.NEAREST)


shutil.copyfile(SRC / 'kz-camcorder.svg', PUBLIC / 'favicon.svg')
write_ico(PUBLIC / 'favicon.ico', [at(s) for s in (16, 32, 48)])
at(180).save(PUBLIC / 'apple-touch-icon.png', optimize=True)
at(192).save(PUBLIC / 'icon-192.png', optimize=True)
at(512).save(PUBLIC / 'icon-512.png', optimize=True)
# maskable: the whole icon inside the 80% safe circle (384 of 512 px), on a solid background
mask = Image.new('RGBA', (512, 512), MASKABLE_BG)
mask.alpha_composite(big.resize((384, 384), Image.NEAREST), (64, 64))
mask.save(PUBLIC / 'icon-maskable-512.png', optimize=True)
write_ico(BUILD / 'icon.ico', [at(s) for s in (16, 24, 32, 48, 64, 128, 256)])
print('wrote public/favicon.*, apple-touch-icon.png, icon-192/512/maskable-512.png and build/icon.ico')
