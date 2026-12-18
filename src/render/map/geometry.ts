// Faces of one BSP model -> a few merged BufferGeometries, one per (texture, lightmap page, kind).
import * as THREE from 'three';
import type { BspFile } from '../../formats/bsp.ts';
import type { LightmapAtlas } from './lightmap.ts';
import { tileKeyOf } from './textures.ts';
import type { MapTexture, MapTextureSet } from './textures.ts';

export interface SurfaceGroup {
  kind: 'normal' | 'alpha' | 'water' | 'sky';
  /** Texture drawn by this group (null for sky). */
  texture: MapTexture | null;
  /** Lightmap atlas page (-1 for sky / water). */
  lmPage: number;
  geometry: THREE.BufferGeometry;
  faces: number;
  triangles: number;
}

export interface ModelGeometry {
  groups: SurfaceGroup[];
  /** Faces skipped because their texture could not be found. */
  missingFaces: number;
}

interface Builder {
  kind: SurfaceGroup['kind'];
  texture: MapTexture | null;
  lmPage: number;
  pos: number[];
  uv: number[];
  lm: number[];
  idx: number[];
  faces: number;
}

/** Faces of a model, grouped. Faces with tool textures ("aaatrigger", "clip", ...) are left out. */
/**
 * The engine's table for random tiling textures: 20 x 20 numbers it draws with RandomLong(0, 0x7fff)
 * the first time it needs one. The game seeds its generator from the clock at start, so its own
 * draw differs from one game launch to the next; this one is fixed.
 */
const TILE_TABLE: Int32Array = (() => {
  const t = new Int32Array(400);
  let x = 0x2545f491;
  for (let i = 0; i < 400; i++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    t[i] = (x >>> 0) % 0x8000;
  }
  return t;
})();

/**
 * R_TextureAnimation for a random tiling texture ("-0name".."-9name"): the variant a face draws
 * comes from the table cell its texture position (texturemins over the texture size) falls in.
 */
function tileVariant(variants: MapTexture[], minS: number, minT: number, w: number, h: number): MapTexture {
  const tx = Math.floor((minS + w * 65536) / w) % 20;
  const ty = Math.floor((minT + h * 65536) / h) % 20;
  return variants[TILE_TABLE[tx * 20 + ty] % variants.length];
}

export function buildModelGeometry(bsp: BspFile, model: number, atlas: LightmapAtlas, texSet: MapTextureSet): ModelGeometry {
  const m = bsp.models[model];
  // random tiling sets, "-0".."-9" in order (the engine needs every number up to the last one)
  const tiles = new Map<string, MapTexture[]>();
  for (const t of texSet.textures) {
    const k = tileKeyOf(t.name);
    if (!k) continue;
    let list = tiles.get(k);
    if (!list) tiles.set(k, (list = []));
    list[Number(t.name[1])] = t;
  }
  const surf = atlas.surf;
  const builders = new Map<unknown, Map<number, Builder>>();
  let skyBuilder: Builder | null = null;
  let missingFaces = 0;
  const v = bsp.vertices, tv = bsp.texinfoVecs;
  const end = Math.min(m.firstFace + m.numFaces, bsp.faceTexinfo.length);
  for (let f = m.firstFace; f < end; f++) {
    const ti = bsp.faceTexinfo[f];
    const mt = bsp.texinfoMiptex[ti];
    let tex = texSet.textures[mt];
    if (!tex || tex.kind === 'skip') continue;
    const tileKey = tileKeyOf(tex.name);
    const variants = tileKey ? tiles.get(tileKey) : undefined;
    if (variants && variants.length > 1 && Array.from(variants).every((x) => !!x?.texture)) {
      tex = tileVariant(variants, surf.texMinS[f], surf.texMinT[f], tex.width || 64, tex.height || 64);
    }
    if (tex.kind === 'skip') continue;
    let b: Builder;
    if (tex.kind === 'sky') {
      if (!skyBuilder) skyBuilder = { kind: 'sky', texture: null, lmPage: -1, pos: [], uv: [], lm: [], idx: [], faces: 0 };
      b = skyBuilder;
    } else {
      if (!tex.texture) { missingFaces++; continue; }
      const page = tex.kind === 'water' ? -1 : Math.max(0, surf.lmPage[f]);
      let byPage = builders.get(tex.uniform);
      if (!byPage) { byPage = new Map(); builders.set(tex.uniform, byPage); }
      let bb = byPage.get(page);
      if (!bb) { bb = { kind: tex.kind, texture: tex, lmPage: page, pos: [], uv: [], lm: [], idx: [], faces: 0 }; byPage.set(page, bb); }
      b = bb;
    }
    const o = ti * 8;
    const first = bsp.faceFirstEdge[f], count = bsp.faceNumEdges[f];
    if (count < 3) continue;
    const base = b.pos.length / 3;
    const tw = tex.width || 64, th = tex.height || 64;
    const pageInfo = b.lmPage >= 0 ? atlas.pages[b.lmPage] : null;
    const placed = surf.lmPage[f] >= 0;
    for (let i = 0; i < count; i++) {
      const se = bsp.surfEdges[first + i];
      const vi = (se >= 0 ? bsp.edges[se * 2] : bsp.edges[-se * 2 + 1]) * 3;
      const x = v[vi], y = v[vi + 1], z = v[vi + 2];
      b.pos.push(x, y, z);
      if (b.kind === 'sky') continue;
      const s = x * tv[o] + y * tv[o + 1] + z * tv[o + 2] + tv[o + 3];
      const t = x * tv[o + 4] + y * tv[o + 5] + z * tv[o + 6] + tv[o + 7];
      b.uv.push(s / tw, t / th);
      if (pageInfo) {
        if (placed) {
          b.lm.push(
            (surf.lmX[f] + (s - surf.texMinS[f]) / 16 + 0.5) / pageInfo.width,
            (surf.lmY[f] + (t - surf.texMinT[f]) / 16 + 0.5) / pageInfo.height,
          );
        } else {
          b.lm.push((atlas.black.x + 0.5) / pageInfo.width, (atlas.black.y + 0.5) / pageInfo.height);
        }
      } else {
        b.lm.push(0, 0);
      }
    }
    // BSP polygons wind clockwise seen from the front; Three.js front faces are counter-clockwise.
    for (let i = 1; i < count - 1; i++) b.idx.push(base, base + i + 1, base + i);
    b.faces++;
  }

  const groups: SurfaceGroup[] = [];
  const finish = (b: Builder) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    if (b.kind !== 'sky') {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      g.setAttribute('lmuv', new THREE.Float32BufferAttribute(b.lm, 2));
    }
    const vertCount = b.pos.length / 3;
    g.setIndex(vertCount > 65535 ? new THREE.Uint32BufferAttribute(b.idx, 1) : new THREE.Uint16BufferAttribute(b.idx, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    groups.push({ kind: b.kind, texture: b.texture, lmPage: b.lmPage, geometry: g, faces: b.faces, triangles: b.idx.length / 3 });
  };
  for (const byPage of builders.values()) for (const b of byPage.values()) finish(b);
  if (skyBuilder) finish(skyBuilder);
  return { groups, missingFaces };
}
