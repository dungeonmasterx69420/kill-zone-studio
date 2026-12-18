// World textures of a map: embedded miptex first, then the WADs named in the worldspawn "wad" key
// (file names only), then a few stock WADs. Builds Three.js textures with the game's texture gamma,
// and the "+N" animation sequences.
import * as THREE from 'three';
import type { GameFS } from '../../core/gamefs.ts';
import type { BspFile } from '../../formats/bsp.ts';
import { decodeMiptex, parseWad, type Wad } from '../../formats/wad.ts';
import type { GammaTables } from './gamma.ts';

export type SurfaceKind = 'normal' | 'alpha' | 'water' | 'sky' | 'skip';

/** Tool textures the engine never draws (compilers usually strip them; triggers keep "aaatrigger"). */
const SKIP_NAMES = new Set(['aaatrigger', 'clip', 'null', 'origin', 'bevel', 'hint', 'skip', 'clipbevel', 'clipbevelbrush', 'noclip', 'solidhint', 'bevelbrush', 'contentempty', 'contentwater', 'boundingbox']);

export function surfaceKind(name: string): SurfaceKind {
  if (SKIP_NAMES.has(name)) return 'skip';
  if (name.startsWith('sky')) return 'sky';
  if (name.startsWith('!') || name.startsWith('*')) return 'water';
  if (name.startsWith('{')) return 'alpha';
  return 'normal';
}

/** Stock WADs tried when a texture is in none of the map's own WADs. */
export const FALLBACK_WADS = ['decals.wad', 'halflife.wad', 'cstrike.wad', 'liquids.wad', 'xeno.wad', 'cs_dust.wad', 'cs_bdog.wad', 'cstraining.wad', 'de_aztec.wad'];

export interface MapTexture {
  /** BSP miptex index. */
  index: number;
  name: string;
  width: number;
  height: number;
  kind: SurfaceKind;
  /** Where the pixels came from: "bsp", a WAD file name, or null when missing. */
  source: string | null;
  texture: THREE.DataTexture | null;
  /** Shared uniform holding the texture to draw (the current frame for animated textures). */
  uniform: { value: THREE.Texture | null };
  /** Animation sequence key ("~fifties_lgt2") when the name is "+N..." / "+a...", else null. */
  animKey: string | null;
}

export interface AnimSequence {
  key: string;
  frames: MapTexture[];       // "+0".."+9" in order
  altFrames: MapTexture[];    // "+a".."+j" in order
  /** Current frame of the "+0".."+9" set (faces using any of those textures draw it). */
  uniform: { value: THREE.Texture | null };
  /** Current frame of the "+a".."+j" set. */
  altUniform: { value: THREE.Texture | null };
}

export interface MapTextureSet {
  textures: MapTexture[];
  anims: Map<string, AnimSequence>;
  missing: string[];
  wadsUsed: string[];
  wadsMissing: string[];
  /** Advance animated textures: 10 frames per second of `time`, as R_TextureAnimation. */
  setTime(time: number): void;
  /** Re-decode every texture with another texture gamma table (same sizes, re-uploaded). */
  applyGamma(tables: GammaTables): void;
  dispose(): void;
}

export function wadFileNames(wadKey: string | undefined): string[] {
  if (!wadKey) return [];
  const out: string[] = [];
  for (const part of wadKey.split(';')) {
    const p = part.trim().replace(/\\/g, '/');
    if (!p) continue;
    const base = p.substring(p.lastIndexOf('/') + 1).toLowerCase();
    if (base && !out.includes(base)) out.push(base);
  }
  return out;
}

export interface TextureLoadOptions {
  anisotropy: number;
  onProgress?: (f: number) => void;
}

function makeTexture(rgba: Uint8Array, w: number, h: number, anisotropy: number): THREE.DataTexture {
  const t = new THREE.DataTexture(rgba, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy;
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** "-0name".."-9name": a random tiling texture, keyed by the rest of the name. */
export function tileKeyOf(name: string): string | null {
  return name.length > 2 && name[0] === '-' && name[1] >= '0' && name[1] <= '9' ? name.substring(2).toLowerCase() : null;
}

export async function loadMapTextures(fs: GameFS, bsp: BspFile, tables: GammaTables, opts: TextureLoadOptions): Promise<MapTextureSet> {
  // Which textures do faces use (any model), plus every frame of the animated ones.
  const used = new Set<number>();
  for (let f = 0; f < bsp.faceTexinfo.length; f++) {
    const mt = bsp.texinfoMiptex[bsp.faceTexinfo[f]];
    if (mt >= 0 && mt < bsp.textures.length) used.add(mt);
  }
  const animKeyOf = (name: string) => (name.length > 2 && name[0] === '+' ? name.substring(2) : null);
  const usedAnimKeys = new Set<string>();
  for (const i of used) { const k = animKeyOf(bsp.textures[i].name); if (k) usedAnimKeys.add(k); }
  for (const t of bsp.textures) { const k = animKeyOf(t.name); if (k && usedAnimKeys.has(k)) used.add(t.index); }
  // every variant of a random tiling texture ("-0name".."-9name"): the game picks one per face
  const usedTileKeys = new Set<string>();
  for (const i of used) { const k = tileKeyOf(bsp.textures[i].name); if (k) usedTileKeys.add(k); }
  for (const t of bsp.textures) { const k = tileKeyOf(t.name); if (k && usedTileKeys.has(k)) used.add(t.index); }

  const needWad = [...used].filter((i) => {
    const t = bsp.textures[i];
    return !t.embedded && surfaceKind(t.name) !== 'skip' && surfaceKind(t.name) !== 'sky';
  });

  // Load WADs only when some texture is not embedded.
  const wads: { name: string; wad: Wad }[] = [];
  const wadsMissing: string[] = [];
  if (needWad.length) {
    const listed = wadFileNames(bsp.entities[0]?.wad);
    const load = async (name: string) => {
      const b = await fs.read(name);
      if (!b) return null;
      try { return { name, wad: parseWad(b) }; } catch (e) { console.warn(`[map] ${name}: ${(e as Error).message}`); return null; }
    };
    const results = await Promise.all(listed.map(load));
    listed.forEach((n, i) => { if (!results[i]) wadsMissing.push(n); });
    for (const r of results) if (r) wads.push(r);
    const stillMissing = () => needWad.some((i) => !wads.some((w) => w.wad.miptex(bsp.textures[i].name)));
    if (stillMissing()) {
      const extra = FALLBACK_WADS.filter((n) => !listed.includes(n));
      const more = await Promise.all(extra.map(load));
      for (const r of more) if (r) wads.push(r);
    }
  }
  opts.onProgress?.(0.5);

  const textures: MapTexture[] = [];
  const records = new Map<number, Uint8Array>();
  const missing: string[] = [];
  const wadsUsed = new Set<string>();
  let done = 0;
  for (const bt of bsp.textures) {
    const kind = surfaceKind(bt.name);
    const mt: MapTexture = {
      index: bt.index, name: bt.name, width: bt.width, height: bt.height, kind,
      source: null, texture: null, uniform: { value: null }, animKey: animKeyOf(bt.name),
    };
    textures.push(mt);
    if (!used.has(bt.index) || kind === 'skip' || kind === 'sky') continue;
    let rec: Uint8Array | null = bt.embedded;
    let source: string | null = rec ? 'bsp' : null;
    if (!rec) {
      for (const w of wads) {
        rec = w.wad.miptex(bt.name);
        if (rec) { source = w.name; break; }
      }
    }
    if (!rec) { missing.push(bt.name); continue; }
    try {
      const img = decodeMiptex(rec, tables.tex);
      mt.width = img.width;
      mt.height = img.height;
      mt.texture = makeTexture(img.rgba, img.width, img.height, opts.anisotropy);
      mt.texture.name = bt.name;
      mt.uniform.value = mt.texture;
      mt.source = source;
      records.set(bt.index, rec);
      if (source && source !== 'bsp') wadsUsed.add(source);
    } catch (e) {
      console.warn(`[map] texture ${bt.name}: ${(e as Error).message}`);
      missing.push(bt.name);
    }
    if (++done % 16 === 0) opts.onProgress?.(0.5 + 0.5 * (done / Math.max(1, used.size)));
  }

  // Animation sequences: every face of a sequence draws the frame chosen by the time.
  const anims = new Map<string, AnimSequence>();
  for (const t of textures) {
    if (!t.animKey || !t.texture) continue;
    let seq = anims.get(t.animKey);
    if (!seq) { seq = { key: t.animKey, frames: [], altFrames: [], uniform: { value: null }, altUniform: { value: null } }; anims.set(t.animKey, seq); }
    const c = t.name[1].toLowerCase();
    if (c >= '0' && c <= '9') seq.frames[c.charCodeAt(0) - 48] = t;
    else if (c >= 'a' && c <= 'j') seq.altFrames[c.charCodeAt(0) - 97] = t;
  }
  for (const seq of anims.values()) {
    seq.frames = seq.frames.filter(Boolean);
    seq.altFrames = seq.altFrames.filter(Boolean);
    // A face whose texture is any frame of a set draws that set's current frame (R_TextureAnimation
    // with entity frame 0: the face's own set cycles; the other set is for toggled buttons).
    seq.uniform.value = seq.frames[0]?.texture ?? null;
    seq.altUniform.value = seq.altFrames[0]?.texture ?? null;
    for (const t of seq.frames) t.uniform = seq.uniform;
    for (const t of seq.altFrames) t.uniform = seq.altUniform;
  }

  if (missing.length) console.warn(`[map] ${missing.length} missing texture(s): ${missing.join(', ')}`);
  return {
    textures,
    anims,
    missing,
    wadsUsed: [...wadsUsed],
    wadsMissing,
    setTime(time: number) {
      const frame = Math.floor(time * 10);
      for (const seq of anims.values()) {
        if (seq.frames.length > 1) seq.uniform.value = seq.frames[((frame % seq.frames.length) + seq.frames.length) % seq.frames.length].texture;
        if (seq.altFrames.length > 1) seq.altUniform.value = seq.altFrames[((frame % seq.altFrames.length) + seq.altFrames.length) % seq.altFrames.length].texture;
      }
    },
    applyGamma(t: GammaTables) {
      for (const tex of textures) {
        const rec = records.get(tex.index);
        if (!rec || !tex.texture) continue;
        const img = decodeMiptex(rec, t.tex);
        (tex.texture.image.data as Uint8Array).set(img.rgba);
        tex.texture.needsUpdate = true;
      }
    },
    dispose() {
      for (const t of textures) t.texture?.dispose();
    },
  };
}
