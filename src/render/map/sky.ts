// Sky box pictures gfx/env/<name>{rt,bk,lf,ft,up,dn}.tga -> one texture array (6 layers).
import * as THREE from 'three';
import type { GameFS } from '../../core/gamefs.ts';
import { decodeTga } from '../../formats/tga.ts';
import { SKY_LAYER_SUFFIXES } from './materials.ts';

export interface SkyTextures {
  name: string;
  size: number;
  texture: THREE.DataArrayTexture;
  /** Suffixes that were not found (their layer stays black). */
  missing: string[];
  /** Rebuild the texture data with another colour table (null = the pictures as stored). */
  applyColorMap(colorMap: Uint8Array | null): void;
}

/** Box-filter / nearest resize of an RGBA picture to size x size. */
function resize(src: Uint8ClampedArray, w: number, h: number, size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / size));
    for (let x = 0; x < size; x++) {
      const sx = Math.min(w - 1, Math.floor(((x + 0.5) * w) / size));
      const s = (sy * w + sx) * 4, d = (y * size + x) * 4;
      out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2]; out[d + 3] = 255;
    }
  }
  return out;
}

/**
 * Load the six pictures. `colorMap` (the texture gamma table) is applied like the game does for
 * every texture it uploads. Returns null when none of the six files exist.
 */
export async function loadSky(fs: GameFS, name: string, colorMap: Uint8Array | null): Promise<SkyTextures | null> {
  if (!name) return null;
  const files = await Promise.all(SKY_LAYER_SUFFIXES.map((s) => fs.read(`gfx/env/${name}${s}.tga`)));
  const images: ({ width: number; height: number; rgba: Uint8ClampedArray } | null)[] = files.map((b, i) => {
    if (!b) return null;
    try { return decodeTga(b); } catch (e) { console.warn(`[map] sky ${name}${SKY_LAYER_SUFFIXES[i]}.tga: ${(e as Error).message}`); return null; }
  });
  if (images.every((im) => !im)) return null;
  const size = Math.max(...images.map((im) => (im ? Math.max(im.width, im.height) : 0)));
  const data = new Uint8Array(size * size * 4 * 6);
  const missing: string[] = [];
  const layers = images.map((im, layer) => {
    if (!im) { missing.push(SKY_LAYER_SUFFIXES[layer]); return null; }
    return im.width === size && im.height === size ? new Uint8Array(im.rgba.buffer, im.rgba.byteOffset, im.rgba.byteLength) : resize(im.rgba, im.width, im.height, size);
  });
  const fill = (map: Uint8Array | null) => {
    layers.forEach((px, layer) => {
      const base = layer * size * size * 4;
      for (let i = 0; i < size * size * 4; i += 4) {
        data[base + i] = px ? (map ? map[px[i]] : px[i]) : 0;
        data[base + i + 1] = px ? (map ? map[px[i + 1]] : px[i + 1]) : 0;
        data[base + i + 2] = px ? (map ? map[px[i + 2]] : px[i + 2]) : 0;
        data[base + i + 3] = 255;
      }
    });
  };
  fill(colorMap);
  if (missing.length) console.warn(`[map] sky ${name}: missing ${missing.join(', ')}`);
  const tex = new THREE.DataArrayTexture(data, size, size, 6);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return {
    name, size, texture: tex, missing,
    applyColorMap(map: Uint8Array | null) { fill(map); tex.needsUpdate = true; },
  };
}
