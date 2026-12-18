// Per-face lightmap extents (GoldSrc CalcSurfaceExtents) and packing of every face's lightmap into
// a few RGBA atlas pages with a 1-texel border, already put through the game's light curve.
import type { BspFile } from '../../formats/bsp.ts';
import type { GammaTables } from './gamma.ts';

export interface FaceSurfaces {
  /** Texture-space position of lightmap sample (0, 0) (multiple of 16). */
  texMinS: Int32Array;
  texMinT: Int32Array;
  /** Lightmap size in samples (extent / 16 + 1). 0 when the face has no lightmap. */
  lmW: Int32Array;
  lmH: Int32Array;
  /** Number of light styles with data (0..4). */
  numStyles: Uint8Array;
  /** How bright each of the 256 light styles is (1 = normal, 0 = switched off). */
  styleScale: Float32Array;
  /** Atlas page of the face's lightmap, -1 none. */
  lmPage: Int16Array;
  /** Atlas texel of sample (0, 0) (inside the border). */
  lmX: Int32Array;
  lmY: Int32Array;
}

export interface LightmapPage { width: number; height: number; data: Uint8Array }

export interface LightmapAtlas {
  surf: FaceSurfaces;
  pages: LightmapPage[];
  /** Atlas texel centre of a constant black / white patch on page 0 (for faces without samples). */
  black: { x: number; y: number };
  white: { x: number; y: number };
  /** Faces whose lightmap data runs past the end of the lighting lump (drawn black). */
  badFaces: number;
}

/**
 * Brightness of a light style from its pattern, 1 = normal. The engine takes one letter of the
 * pattern every tenth of a second: "a" is 0, "m" is 264 and normal, "z" is 550; no pattern is 256.
 * A pattern that changes (a flickering light) is taken at its mean, so such a light is steady here.
 */
export function lightStyleScale(pattern: string): number {
  if (!pattern.length) return 256 / 264;
  let sum = 0;
  for (let i = 0; i < pattern.length; i++) sum += (pattern.charCodeAt(i) - 97) * 22;
  return Math.max(0, sum / pattern.length / 264);
}

/** Texture-space extents of every face, as the engine computes them (doubles, floor/ceil of value / 16). */
export function computeSurfaces(bsp: BspFile): FaceSurfaces {
  const n = bsp.faceTexinfo.length;
  const texMinS = new Int32Array(n), texMinT = new Int32Array(n);
  const lmW = new Int32Array(n), lmH = new Int32Array(n);
  const numStyles = new Uint8Array(n);
  const v = bsp.vertices, tv = bsp.texinfoVecs;
  for (let f = 0; f < n; f++) {
    const ti = bsp.faceTexinfo[f];
    const o = ti * 8;
    let minS = Infinity, maxS = -Infinity, minT = Infinity, maxT = -Infinity;
    const first = bsp.faceFirstEdge[f], count = bsp.faceNumEdges[f];
    for (let i = 0; i < count; i++) {
      const se = bsp.surfEdges[first + i];
      const vi = (se >= 0 ? bsp.edges[se * 2] : bsp.edges[-se * 2 + 1]) * 3;
      const x = v[vi], y = v[vi + 1], z = v[vi + 2];
      // Extended precision, then stored to a float, as the engine's x87 code does. Plain doubles
      // give one extra lightmap row/column on 1-15% of faces (checked with tools/map-lmcheck.ts:
      // with this rounding every face's data size matches the BSP's light offsets on 9 maps).
      const s = Math.fround(x * tv[o] + y * tv[o + 1] + z * tv[o + 2] + tv[o + 3]);
      const t = Math.fround(x * tv[o + 4] + y * tv[o + 5] + z * tv[o + 6] + tv[o + 7]);
      if (s < minS) minS = s; if (s > maxS) maxS = s;
      if (t < minT) minT = t; if (t > maxT) maxT = t;
    }
    const bminS = Math.floor(minS / 16), bmaxS = Math.ceil(maxS / 16);
    const bminT = Math.floor(minT / 16), bmaxT = Math.ceil(maxT / 16);
    texMinS[f] = bminS * 16;
    texMinT[f] = bminT * 16;
    lmW[f] = bmaxS - bminS + 1;
    lmH[f] = bmaxT - bminT + 1;
    let ns = 0;
    while (ns < 4 && bsp.faceStyles[f * 4 + ns] !== 255) ns++;
    numStyles[f] = ns;
  }
  return {
    texMinS, texMinT, lmW, lmH, numStyles, styleScale: new Float32Array(256).fill(1),
    lmPage: new Int16Array(n).fill(-1), lmX: new Int32Array(n), lmY: new Int32Array(n),
  };
}

/**
 * Pack the lightmaps of `faces` into atlas pages. Each face gets (w + 2) x (h + 2) texels, the outer
 * ring repeating the edge samples so bilinear filtering never reads a neighbour.
 */
export function buildLightmapAtlas(bsp: BspFile, surf: FaceSurfaces, faces: number[], tables: GammaTables, pageWidth = 1024, maxPageHeight = 2048): LightmapAtlas {
  // order: tallest first, then widest (shelf packing)
  const order = faces.slice().sort((a, b) => (surf.lmH[b] - surf.lmH[a]) || (surf.lmW[b] - surf.lmW[a]));
  interface Shelf { y: number; h: number; x: number }
  interface PageBuild { shelves: Shelf[]; used: number; placements: { face: number; x: number; y: number }[] }
  const pages: PageBuild[] = [];
  const newPage = (): PageBuild => {
    // first 8x4 texels of page 0 hold the constant black and white patches
    const p: PageBuild = { shelves: [{ y: 0, h: 4, x: pages.length === 0 ? 8 : 0 }], used: 4, placements: [] };
    pages.push(p);
    return p;
  };
  let page = newPage();
  for (const f of order) {
    const bw = surf.lmW[f] + 2, bh = surf.lmH[f] + 2;
    if (bw > pageWidth) continue; // cannot happen with sane maps; face stays without lightmap
    let placed = false;
    for (let attempt = 0; attempt < 2 && !placed; attempt++) {
      for (const s of page.shelves) {
        if (bh <= s.h && s.x + bw <= pageWidth) {
          page.placements.push({ face: f, x: s.x, y: s.y });
          s.x += bw;
          placed = true;
          break;
        }
      }
      if (!placed) {
        if (page.used + bh <= maxPageHeight) {
          const s: Shelf = { y: page.used, h: bh, x: bw };
          page.shelves.push(s);
          page.used += bh;
          page.placements.push({ face: f, x: 0, y: s.y });
          placed = true;
        } else {
          page = newPage();
        }
      }
    }
  }

  const out: LightmapPage[] = [];
  for (let pi = 0; pi < pages.length; pi++) {
    const p = pages[pi];
    const width = pageWidth;
    const height = Math.max(4, p.used);
    out.push({ width, height, data: new Uint8Array(width * height * 4) });
    for (const { face: f, x: bx, y: by } of p.placements) {
      surf.lmPage[f] = pi;
      surf.lmX[f] = bx + 1;
      surf.lmY[f] = by + 1;
    }
  }
  const atlas: LightmapAtlas = { surf, pages: out, black: { x: 2, y: 2 }, white: { x: 6, y: 2 }, badFaces: 0 };
  fillLightmapAtlas(bsp, atlas, tables);
  return atlas;
}

/**
 * (Re)compute every texel of the atlas pages from the raw samples with the given light curve:
 * light[sum over styles of the raw sample], as the engine does, with a replicated 1-texel border.
 */
export function fillLightmapAtlas(bsp: BspFile, atlas: LightmapAtlas, tables: GammaTables): void {
  const { surf, pages } = atlas;
  const light = tables.light;
  const top = light.length - 1;
  const hasLighting = bsp.lighting.length > 0;
  for (let pi = 0; pi < pages.length; pi++) {
    const { data, width } = pages[pi];
    data.fill(0);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    if (pi === 0) {
      // white 4x4 patch at x 4..7 (black patch at x 0..3)
      for (let y = 0; y < 4; y++) for (let x = 4; x < 8; x++) {
        const d = (y * width + x) * 4;
        data[d] = data[d + 1] = data[d + 2] = 255;
      }
    }
  }
  let badFaces = 0;
  let acc = new Float32Array(64 * 64 * 3);
  for (let f = 0; f < surf.lmPage.length; f++) {
    const pi = surf.lmPage[f];
    if (pi < 0) continue;
    const { data, width } = pages[pi];
    const w = surf.lmW[f], h = surf.lmH[f];
    const size = w * h;
    const ns = surf.numStyles[f];
    const ofs = bsp.faceLightOfs[f];
    if (acc.length < size * 3) acc = new Float32Array(size * 3);
    acc.fill(0, 0, size * 3);
    if (!hasLighting) {
      acc.fill(255, 0, size * 3);
    } else if (ofs >= 0 && ns > 0) {
      if (ofs + size * 3 * ns > bsp.lighting.length) {
        badFaces++;
      } else {
        for (let s = 0; s < ns; s++) {
          const base = ofs + s * size * 3;
          const scale = surf.styleScale[bsp.faceStyles[f * 4 + s]];
          if (scale === 0) continue;   // a light that is switched off
          for (let i = 0; i < size * 3; i++) acc[i] += bsp.lighting[base + i] * scale;
        }
        for (let i = 0; i < size * 3; i++) acc[i] = light[Math.min(top, Math.round(acc[i]))];
      }
    }
    const bx = surf.lmX[f], by = surf.lmY[f];
    for (let y = -1; y <= h; y++) {
      const sy = y < 0 ? 0 : y >= h ? h - 1 : y;
      for (let x = -1; x <= w; x++) {
        const sx = x < 0 ? 0 : x >= w ? w - 1 : x;
        const si = (sy * w + sx) * 3;
        const d = ((by + y) * width + (bx + x)) * 4;
        data[d] = acc[si];
        data[d + 1] = acc[si + 1];
        data[d + 2] = acc[si + 2];
      }
    }
  }
  atlas.badFaces = badFaces;
}

/**
 * Light of a face at texture-space position (s, t), bilinear between samples, after the light curve
 * and style sum (0..255 per channel, same numbers as the atlas). null if the face has no samples.
 */
/**
 * The raw light of one luxel (RecursiveLightPoint: no filtering, every style times its value),
 * 0..255 per channel and more: what the engine's model lighting starts from.
 */
export function sampleFaceRaw(bsp: BspFile, surf: FaceSurfaces, f: number, s: number, t: number, out: [number, number, number]): boolean {
  const ofs = bsp.faceLightOfs[f];
  const ns = surf.numStyles[f];
  const w = surf.lmW[f], h = surf.lmH[f];
  if (bsp.lighting.length === 0) { out[0] = out[1] = out[2] = 255; return true; }
  if (ofs < 0 || ns === 0 || w <= 0) { out[0] = out[1] = out[2] = 0; return true; }
  const size = w * h;
  if (ofs + size * 3 * ns > bsp.lighting.length) return false;
  const x = Math.min(w - 1, Math.max(0, Math.floor((s - surf.texMinS[f]) / 16)));
  const y = Math.min(h - 1, Math.max(0, Math.floor((t - surf.texMinT[f]) / 16)));
  const L = bsp.lighting;
  for (let c = 0; c < 3; c++) {
    let v = 0;
    for (let st = 0; st < ns; st++) v += L[ofs + st * size * 3 + (y * w + x) * 3 + c] * surf.styleScale[bsp.faceStyles[f * 4 + st]];
    out[c] = Math.floor(v);
  }
  if (out[0] === 0) out[0] = 1;
  return true;
}

export function sampleFaceLight(bsp: BspFile, surf: FaceSurfaces, tables: GammaTables, f: number, s: number, t: number, out: [number, number, number]): boolean {
  const ofs = bsp.faceLightOfs[f];
  const ns = surf.numStyles[f];
  const w = surf.lmW[f], h = surf.lmH[f];
  if (bsp.lighting.length === 0) { out[0] = out[1] = out[2] = 255; return true; }
  if (ofs < 0 || ns === 0 || w <= 0) { out[0] = out[1] = out[2] = 0; return true; }
  const size = w * h;
  if (ofs + size * 3 * ns > bsp.lighting.length) return false;
  let fs = (s - surf.texMinS[f]) / 16, ft = (t - surf.texMinT[f]) / 16;
  fs = Math.min(Math.max(fs, 0), w - 1);
  ft = Math.min(Math.max(ft, 0), h - 1);
  const x0 = Math.floor(fs), y0 = Math.floor(ft);
  const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const ax = fs - x0, ay = ft - y0;
  const light = tables.light, L = bsp.lighting, last = light.length - 1;
  for (let c = 0; c < 3; c++) {
    const texel = (x: number, y: number) => {
      let v = 0;
      for (let st = 0; st < ns; st++) v += L[ofs + st * size * 3 + (y * w + x) * 3 + c] * surf.styleScale[bsp.faceStyles[f * 4 + st]];
      return light[Math.min(last, Math.round(v))];
    };
    const top = texel(x0, y0) * (1 - ax) + texel(x1, y0) * ax;
    const bot = texel(x0, y1) * (1 - ax) + texel(x1, y1) * ax;
    out[c] = top * (1 - ay) + bot * ay;
  }
  return true;
}
