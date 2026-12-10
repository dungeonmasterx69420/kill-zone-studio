// GoldSrc sprite (.spr, "IDSP" version 2) reader.
//
// Header (40 bytes): "IDSP", int32 version (2), int32 type, int32 texFormat, float bounding radius,
// int32 max width, int32 max height, int32 frame count, float beam length, int32 sync type.
// Then int16 palette size and that many RGB entries, then the frames:
//   int32 frame type (0 single, 1 group)
//   single: int32 origin x, int32 origin y, int32 width, int32 height, width*height palette indices
//   group:  int32 count, count * float interval, then count single frames (without the type word)
//
// Colours are resolved by texFormat the way the engine uploads them:
//   0 normal      palette colour, opaque
//   1 additive    palette colour, opaque (draw with additive blending: black adds nothing)
//   2 indexalpha  colour = palette entry 255, alpha = the palette index (decals, smoke puffs)
//   3 alphatest   palette index 255 is transparent (alpha 0, black), the rest opaque
// Group frames are flattened into `frames` in file order.
import type { Sprite, SpriteFrame } from '../contract/modules.ts';

export const SPR_NORMAL = 0;
export const SPR_ADDITIVE = 1;
export const SPR_INDEXALPHA = 2;
export const SPR_ALPHATEST = 3;

export function parseSprite(bytes: Uint8Array): Sprite {
  if (bytes.length < 44) throw new Error('Sprite file is too short');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'IDSP') throw new Error(`Not a sprite (magic "${magic}")`);
  const version = dv.getInt32(4, true);
  if (version !== 2) throw new Error(`Sprite version ${version} is not supported (Half-Life sprites are version 2)`);
  const type = dv.getInt32(8, true);
  const texFormat = dv.getInt32(12, true);
  const maxWidth = dv.getInt32(20, true);
  const maxHeight = dv.getInt32(24, true);
  const numFrames = dv.getInt32(28, true);
  let p = 40;
  const palCount = dv.getInt16(p, true);
  p += 2;
  if (palCount < 0 || palCount > 256 || p + palCount * 3 > bytes.length) throw new Error(`Sprite palette size ${palCount} is invalid`);
  const pal = new Uint8Array(768);
  pal.set(bytes.subarray(p, p + palCount * 3));
  p += palCount * 3;

  const frames: SpriteFrame[] = [];
  const readSingle = () => {
    if (p + 16 > bytes.length) throw new Error('Sprite frame header is cut short');
    const originX = dv.getInt32(p, true);
    const originY = dv.getInt32(p + 4, true);
    const width = dv.getInt32(p + 8, true);
    const height = dv.getInt32(p + 12, true);
    p += 16;
    if (width <= 0 || height <= 0 || width > 4096 || height > 4096) throw new Error(`Sprite frame has a bad size ${width}x${height}`);
    const n = width * height;
    if (p + n > bytes.length) throw new Error('Sprite frame pixels are cut short');
    const rgba = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const idx = bytes[p + i];
      const d = i * 4;
      if (texFormat === SPR_INDEXALPHA) {
        rgba[d] = pal[765]; rgba[d + 1] = pal[766]; rgba[d + 2] = pal[767]; rgba[d + 3] = idx;
      } else if (texFormat === SPR_ALPHATEST && idx === 255) {
        rgba[d] = 0; rgba[d + 1] = 0; rgba[d + 2] = 0; rgba[d + 3] = 0;
      } else {
        rgba[d] = pal[idx * 3]; rgba[d + 1] = pal[idx * 3 + 1]; rgba[d + 2] = pal[idx * 3 + 2]; rgba[d + 3] = 255;
      }
    }
    p += n;
    frames.push({ width, height, originX, originY, rgba });
  };

  for (let f = 0; f < numFrames; f++) {
    if (p + 4 > bytes.length) break;
    const ftype = dv.getInt32(p, true);
    p += 4;
    if (ftype === 0) {
      readSingle();
    } else {
      const count = dv.getInt32(p, true);
      p += 4 + count * 4; // intervals
      for (let k = 0; k < count; k++) readSingle();
    }
  }
  return { type, texFormat, maxWidth, maxHeight, frames };
}
