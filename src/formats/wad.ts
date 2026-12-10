// WAD3 texture archives and the 8-bit "miptex" picture format shared with the BSP textures lump.
//
// WAD3: "WAD3", int32 lump count, int32 directory offset. Directory entries are 32 bytes:
// int32 file offset, int32 disk size, int32 size, int8 type, int8 compression, int16 pad,
// char name[16]. Type 0x43 is a miptex (world texture), 0x40 a decal, 0x42 a qpic, 0x46 a font.
//
// miptex: char name[16], uint32 width, uint32 height, uint32 mip offsets[4] (relative to the record),
// the 4 mip levels (w*h, w*h/4, w*h/16, w*h/64 palette indices), int16 palette size (256),
// 256 RGB palette entries.
import { cString } from '../core/gamefs.ts';

export const WAD_TYPE_DECAL = 0x40;
export const WAD_TYPE_QPIC = 0x42;
export const WAD_TYPE_MIPTEX = 0x43;
export const WAD_TYPE_FONT = 0x46;

export interface WadLump {
  name: string;             // lower case
  type: number;
  offset: number;
  diskSize: number;
  size: number;
  compression: number;
}

export interface Wad {
  readonly lumps: Map<string, WadLump>;
  /** The raw record of a lump (null when missing or compressed). */
  lump(name: string): Uint8Array | null;
  /** The miptex record of a world texture, null when the WAD does not have it. */
  miptex(name: string): Uint8Array | null;
}

export function parseWad(bytes: Uint8Array): Wad {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'WAD3' && magic !== 'WAD2') throw new Error(`Not a WAD3 file (magic "${magic}")`);
  const count = dv.getInt32(4, true);
  const dirOfs = dv.getInt32(8, true);
  if (count < 0 || dirOfs < 0 || dirOfs + count * 32 > bytes.length) throw new Error('WAD directory is outside the file');
  const lumps = new Map<string, WadLump>();
  for (let i = 0; i < count; i++) {
    const o = dirOfs + i * 32;
    const lump: WadLump = {
      offset: dv.getInt32(o, true),
      diskSize: dv.getInt32(o + 4, true),
      size: dv.getInt32(o + 8, true),
      type: bytes[o + 12],
      compression: bytes[o + 13],
      name: cString(bytes, o + 16, 16).toLowerCase(),
    };
    if (lump.offset < 0 || lump.offset + lump.diskSize > bytes.length) continue;
    // The first lump of a name wins, as in the engine's linear search.
    if (!lumps.has(lump.name)) lumps.set(lump.name, lump);
  }
  const lump = (name: string): Uint8Array | null => {
    const l = lumps.get(name.toLowerCase());
    if (!l || l.compression !== 0) return null;
    return bytes.subarray(l.offset, l.offset + l.diskSize);
  };
  return {
    lumps,
    lump,
    miptex(name: string): Uint8Array | null {
      const l = lumps.get(name.toLowerCase());
      if (!l || l.type !== WAD_TYPE_MIPTEX || l.compression !== 0) return null;
      return lump(name);
    },
  };
}

export interface MiptexImage {
  name: string;
  width: number;
  height: number;
  /** RGBA, top row first. */
  rgba: Uint8Array;
  /** True for "{" textures: palette index 255 is see-through (alpha 0). */
  alphaTest: boolean;
}

/**
 * Decode mip level 0 of a miptex record into RGBA.
 * `colorMap` (256 entries) is applied to every colour channel (used for the game's texture gamma).
 * For "{" textures palette index 255 gets alpha 0 and the colour of its opaque neighbours, so
 * mipmaps and bilinear filtering do not bleed the key colour (blue) into the edges.
 */
export function decodeMiptex(rec: Uint8Array, colorMap?: Uint8Array | null): MiptexImage {
  const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const name = cString(rec, 0, 16).toLowerCase();
  const width = dv.getUint32(16, true);
  const height = dv.getUint32(20, true);
  const ofs0 = dv.getUint32(24, true);
  const ofs3 = dv.getUint32(36, true);
  const pixels = width * height;
  if (!width || !height || width > 8192 || height > 8192) throw new Error(`miptex "${name}" has a bad size ${width}x${height}`);
  if (ofs0 === 0 || ofs0 + pixels > rec.length) throw new Error(`miptex "${name}" has no pixel data`);
  // The palette follows the smallest mip: int16 count, then count * RGB.
  let palOfs = ofs3 + (width >> 3) * (height >> 3);
  if (ofs3 === 0 || palOfs + 2 + 768 > rec.length) palOfs = ofs0 + pixels + (pixels >> 2) + (pixels >> 4) + (pixels >> 6);
  if (palOfs + 2 > rec.length) throw new Error(`miptex "${name}" has no palette`);
  const palCount = Math.min(256, dv.getUint16(palOfs, true) || 256);
  const pal = new Uint8Array(768);
  const palData = palOfs + 2;
  for (let i = 0; i < palCount * 3 && palData + i < rec.length; i++) pal[i] = rec[palData + i];
  if (colorMap) for (let i = 0; i < 768; i++) pal[i] = colorMap[pal[i]];

  const alphaTest = name.startsWith('{');
  const rgba = new Uint8Array(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    const p = rec[ofs0 + i];
    rgba[i * 4] = pal[p * 3];
    rgba[i * 4 + 1] = pal[p * 3 + 1];
    rgba[i * 4 + 2] = pal[p * 3 + 2];
    rgba[i * 4 + 3] = alphaTest && p === 255 ? 0 : 255;
  }
  if (alphaTest) bleedTransparent(rgba, width, height);
  return { name, width, height, rgba, alphaTest };
}

/** Give fully transparent texels the average colour of their opaque neighbours (a few passes). */
export function bleedTransparent(rgba: Uint8Array, w: number, h: number): void {
  const n = w * h;
  let todo: number[] = [];
  let sr = 0, sg = 0, sb = 0, so = 0;
  for (let i = 0; i < n; i++) {
    if (rgba[i * 4 + 3] === 0) todo.push(i);
    else { sr += rgba[i * 4]; sg += rgba[i * 4 + 1]; sb += rgba[i * 4 + 2]; so++; }
  }
  if (!todo.length) return;
  const known = new Uint8Array(n);
  for (let i = 0; i < n; i++) known[i] = rgba[i * 4 + 3] === 0 ? 0 : 1;
  for (let pass = 0; pass < 4 && todo.length; pass++) {
    const next: number[] = [];
    const filled: number[] = [];
    for (const i of todo) {
      const x = i % w, y = (i / w) | 0;
      let r = 0, g = 0, b = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = (x + dx + w) % w, yy = (y + dy + h) % h; // textures tile
          const j = yy * w + xx;
          if (!known[j]) continue;
          r += rgba[j * 4]; g += rgba[j * 4 + 1]; b += rgba[j * 4 + 2]; c++;
        }
      }
      if (c) {
        rgba[i * 4] = r / c; rgba[i * 4 + 1] = g / c; rgba[i * 4 + 2] = b / c;
        filled.push(i);
      } else next.push(i);
    }
    for (const i of filled) known[i] = 1;
    todo = next;
  }
  if (so) {
    for (const i of todo) { rgba[i * 4] = sr / so; rgba[i * 4 + 1] = sg / so; rgba[i * 4 + 2] = sb / so; }
  }
}
