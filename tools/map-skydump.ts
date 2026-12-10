// Writes the six sky pictures of a sky name side by side as a PNG (rt bk lf ft up dn), for checking.
//   node tools/map-skydump.ts green out.png
import '../server/env.ts';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { decodeTga } from '../src/formats/tga.ts';

const GAME = process.env.CS16_DIR || 'C:/Program Files (x86)/Steam/steamapps/common/Half-Life';
const [name = 'green', out = 'sky.png'] = process.argv.slice(2);
const SUF = ['rt', 'bk', 'lf', 'ft', 'up', 'dn'];

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
export function encodePng(w: number, h: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const imgs = [];
for (const s of SUF) {
  let b: Buffer | null = null;
  for (const d of ['cstrike', 'cstrike_downloads', 'valve']) { try { b = await fsp.readFile(path.join(GAME, d, 'gfx', 'env', `${name}${s}.tga`)); break; } catch { /* next */ } }
  imgs.push(b ? decodeTga(new Uint8Array(b)) : null);
}
const size = Math.max(...imgs.map((i) => (i ? i.width : 0)));
const W = size * 6, H = size;
const px = new Uint8Array(W * H * 4);
imgs.forEach((im, k) => {
  if (!im) return;
  for (let y = 0; y < Math.min(H, im.height); y++) for (let x = 0; x < Math.min(size, im.width); x++) {
    const s = (y * im.width + x) * 4, d = (y * W + k * size + x) * 4;
    px[d] = im.rgba[s]; px[d + 1] = im.rgba[s + 1]; px[d + 2] = im.rgba[s + 2]; px[d + 3] = 255;
  }
});
await fsp.writeFile(out, encodePng(W, H, px));
console.log(`wrote ${out} ${W}x${H}`);
