// Half-Life BSP version 30 reader.
//
// Layout (all little endian): int32 version, then 15 lumps of (int32 offset, int32 length) in this
// order: entities, planes, textures, vertices, visibility, nodes, texinfo, faces, lighting,
// clipnodes, leaves, marksurfaces, edges, surfedges, models.
// Everything is copied into typed arrays so the renderer and the trace code can index it fast.
import { cString, latin1 } from '../core/gamefs.ts';

export const BSP_VERSION = 30;

export const LUMP_ENTITIES = 0;
export const LUMP_PLANES = 1;
export const LUMP_TEXTURES = 2;
export const LUMP_VERTICES = 3;
export const LUMP_VISIBILITY = 4;
export const LUMP_NODES = 5;
export const LUMP_TEXINFO = 6;
export const LUMP_FACES = 7;
export const LUMP_LIGHTING = 8;
export const LUMP_CLIPNODES = 9;
export const LUMP_LEAVES = 10;
export const LUMP_MARKSURFACES = 11;
export const LUMP_EDGES = 12;
export const LUMP_SURFEDGES = 13;
export const LUMP_MODELS = 14;
const LUMP_COUNT = 15;

// Leaf contents (bspfile.h).
export const CONTENTS_EMPTY = -1;
export const CONTENTS_SOLID = -2;
export const CONTENTS_WATER = -3;
export const CONTENTS_SLIME = -4;
export const CONTENTS_LAVA = -5;
export const CONTENTS_SKY = -6;

/** texinfo flag: sky / water / other surfaces drawn without a lightmap. */
export const TEX_SPECIAL = 1;

export interface BspMiptex {
  index: number;
  name: string;             // lower case, as stored in the BSP ("{fence", "!water", "+0light", "sky")
  width: number;
  height: number;
  /** The whole miptex record (header + 4 mips + palette) when the BSP embeds the pixels; null when it lives in a WAD. */
  embedded: Uint8Array | null;
}

export interface BspModel {
  mins: [number, number, number];
  maxs: [number, number, number];
  origin: [number, number, number];
  headNode: [number, number, number, number];
  visLeafs: number;
  firstFace: number;
  numFaces: number;
}

export interface BspFile {
  version: number;
  entityText: string;
  entities: Record<string, string>[];
  /** 4 floats per plane: normal x, y, z, dist. */
  planes: Float32Array;
  planeTypes: Int32Array;
  textures: BspMiptex[];
  /** 3 floats per vertex. */
  vertices: Float32Array;
  visibility: Uint8Array;
  nodePlane: Int32Array;
  /** 2 per node; >= 0 node index, < 0 leaf index = -(child + 1). */
  nodeChildren: Int32Array;
  nodeMins: Int16Array;
  nodeMaxs: Int16Array;
  nodeFirstFace: Uint16Array;
  nodeNumFaces: Uint16Array;
  /** 8 floats per texinfo: s.xyz, s offset, t.xyz, t offset. */
  texinfoVecs: Float32Array;
  texinfoMiptex: Int32Array;
  texinfoFlags: Int32Array;
  facePlane: Uint16Array;
  faceSide: Int16Array;
  faceFirstEdge: Int32Array;
  faceNumEdges: Int16Array;
  faceTexinfo: Int16Array;
  /** 4 per face, 255 = unused slot. */
  faceStyles: Uint8Array;
  faceLightOfs: Int32Array;
  lighting: Uint8Array;
  /** 1 int32 plane + 2 children per clipnode (children < 0 are contents). */
  clipnodePlane: Int32Array;
  clipnodeChildren: Int32Array;
  leafContents: Int32Array;
  leafVisOfs: Int32Array;
  leafMins: Int16Array;
  leafMaxs: Int16Array;
  leafFirstMarkSurface: Uint16Array;
  leafNumMarkSurfaces: Uint16Array;
  markSurfaces: Uint16Array;
  /** 2 vertex indices per edge. */
  edges: Uint16Array;
  surfEdges: Int32Array;
  models: BspModel[];
}

interface Lump { ofs: number; len: number }

function lumpTable(dv: DataView, size: number): Lump[] {
  const out: Lump[] = [];
  for (let i = 0; i < LUMP_COUNT; i++) {
    const ofs = dv.getInt32(4 + i * 8, true);
    const len = dv.getInt32(8 + i * 8, true);
    if (ofs < 0 || len < 0 || ofs + len > size) throw new Error(`BSP lump ${i} is outside the file (offset ${ofs}, length ${len}, file ${size})`);
    out.push({ ofs, len });
  }
  return out;
}

function looksLikeEntityText(b: Uint8Array, l: Lump): boolean {
  let i = l.ofs;
  const end = l.ofs + Math.min(l.len, 64);
  while (i < end && (b[i] === 32 || b[i] === 9 || b[i] === 10 || b[i] === 13)) i++;
  return i < end && b[i] === 0x7b; // '{'
}

export function parseBsp(bytes: Uint8Array): BspFile {
  if (bytes.length < 4 + LUMP_COUNT * 8) throw new Error('BSP file is too short');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getInt32(0, true);
  if (version !== BSP_VERSION) throw new Error(`Not a Half-Life BSP (version ${version}, expected 30)`);
  const lumps = lumpTable(dv, bytes.length);
  // Blue Shift maps swap the entity and plane lumps; detect it by content.
  if (!looksLikeEntityText(bytes, lumps[LUMP_ENTITIES]) && looksLikeEntityText(bytes, lumps[LUMP_PLANES])) {
    const t = lumps[LUMP_ENTITIES];
    lumps[LUMP_ENTITIES] = lumps[LUMP_PLANES];
    lumps[LUMP_PLANES] = t;
  }

  // ---- entities
  const el = lumps[LUMP_ENTITIES];
  let entEnd = el.ofs + el.len;
  while (entEnd > el.ofs && bytes[entEnd - 1] === 0) entEnd--;
  const entityText = latin1(bytes, el.ofs, entEnd);
  const entities = parseEntities(entityText);

  // ---- planes (20 bytes)
  const pl = lumps[LUMP_PLANES];
  const nPlanes = Math.floor(pl.len / 20);
  const planes = new Float32Array(nPlanes * 4);
  const planeTypes = new Int32Array(nPlanes);
  for (let i = 0, o = pl.ofs; i < nPlanes; i++, o += 20) {
    planes[i * 4] = dv.getFloat32(o, true);
    planes[i * 4 + 1] = dv.getFloat32(o + 4, true);
    planes[i * 4 + 2] = dv.getFloat32(o + 8, true);
    planes[i * 4 + 3] = dv.getFloat32(o + 12, true);
    planeTypes[i] = dv.getInt32(o + 16, true);
  }

  // ---- textures
  const tl = lumps[LUMP_TEXTURES];
  const textures: BspMiptex[] = [];
  if (tl.len >= 4) {
    const n = dv.getInt32(tl.ofs, true);
    for (let i = 0; i < n; i++) {
      const rel = dv.getInt32(tl.ofs + 4 + i * 4, true);
      if (rel < 0 || rel + 40 > tl.len) { textures.push({ index: i, name: '', width: 0, height: 0, embedded: null }); continue; }
      const o = tl.ofs + rel;
      const name = cString(bytes, o, 16).toLowerCase();
      const width = dv.getUint32(o + 16, true);
      const height = dv.getUint32(o + 20, true);
      const mip0 = dv.getUint32(o + 24, true);
      let embedded: Uint8Array | null = null;
      if (mip0 !== 0 && width > 0 && height > 0) {
        // 4 mips + 2-byte palette count + 768-byte palette
        const pixels = width * height;
        const size = 40 + pixels + (pixels >> 2) + (pixels >> 4) + (pixels >> 6) + 2 + 768;
        const end = Math.min(o + Math.max(size, mip0 + pixels), tl.ofs + tl.len);
        embedded = bytes.subarray(o, end);
      }
      textures.push({ index: i, name, width, height, embedded });
    }
  }

  // ---- vertices (12 bytes)
  const vl = lumps[LUMP_VERTICES];
  const nVerts = Math.floor(vl.len / 12);
  const vertices = new Float32Array(nVerts * 3);
  for (let i = 0, o = vl.ofs; i < nVerts * 3; i++, o += 4) vertices[i] = dv.getFloat32(o, true);

  // ---- visibility (raw run-length compressed PVS)
  const visl = lumps[LUMP_VISIBILITY];
  const visibility = bytes.slice(visl.ofs, visl.ofs + visl.len);

  // ---- nodes (24 bytes)
  const nl = lumps[LUMP_NODES];
  const nNodes = Math.floor(nl.len / 24);
  const nodePlane = new Int32Array(nNodes);
  const nodeChildren = new Int32Array(nNodes * 2);
  const nodeMins = new Int16Array(nNodes * 3);
  const nodeMaxs = new Int16Array(nNodes * 3);
  const nodeFirstFace = new Uint16Array(nNodes);
  const nodeNumFaces = new Uint16Array(nNodes);
  for (let i = 0, o = nl.ofs; i < nNodes; i++, o += 24) {
    nodePlane[i] = dv.getInt32(o, true);
    nodeChildren[i * 2] = dv.getInt16(o + 4, true);
    nodeChildren[i * 2 + 1] = dv.getInt16(o + 6, true);
    for (let k = 0; k < 3; k++) {
      nodeMins[i * 3 + k] = dv.getInt16(o + 8 + k * 2, true);
      nodeMaxs[i * 3 + k] = dv.getInt16(o + 14 + k * 2, true);
    }
    nodeFirstFace[i] = dv.getUint16(o + 20, true);
    nodeNumFaces[i] = dv.getUint16(o + 22, true);
  }

  // ---- texinfo (40 bytes)
  const til = lumps[LUMP_TEXINFO];
  const nTexinfo = Math.floor(til.len / 40);
  const texinfoVecs = new Float32Array(nTexinfo * 8);
  const texinfoMiptex = new Int32Array(nTexinfo);
  const texinfoFlags = new Int32Array(nTexinfo);
  for (let i = 0, o = til.ofs; i < nTexinfo; i++, o += 40) {
    for (let k = 0; k < 8; k++) texinfoVecs[i * 8 + k] = dv.getFloat32(o + k * 4, true);
    texinfoMiptex[i] = dv.getInt32(o + 32, true);
    texinfoFlags[i] = dv.getInt32(o + 36, true);
  }

  // ---- faces (20 bytes)
  const fl = lumps[LUMP_FACES];
  const nFaces = Math.floor(fl.len / 20);
  const facePlane = new Uint16Array(nFaces);
  const faceSide = new Int16Array(nFaces);
  const faceFirstEdge = new Int32Array(nFaces);
  const faceNumEdges = new Int16Array(nFaces);
  const faceTexinfo = new Int16Array(nFaces);
  const faceStyles = new Uint8Array(nFaces * 4);
  const faceLightOfs = new Int32Array(nFaces);
  for (let i = 0, o = fl.ofs; i < nFaces; i++, o += 20) {
    facePlane[i] = dv.getUint16(o, true);
    faceSide[i] = dv.getInt16(o + 2, true);
    faceFirstEdge[i] = dv.getInt32(o + 4, true);
    faceNumEdges[i] = dv.getInt16(o + 8, true);
    faceTexinfo[i] = dv.getInt16(o + 10, true);
    faceStyles[i * 4] = bytes[o + 12];
    faceStyles[i * 4 + 1] = bytes[o + 13];
    faceStyles[i * 4 + 2] = bytes[o + 14];
    faceStyles[i * 4 + 3] = bytes[o + 15];
    faceLightOfs[i] = dv.getInt32(o + 16, true);
  }

  // ---- lighting (RGB samples)
  const ll = lumps[LUMP_LIGHTING];
  const lighting = bytes.slice(ll.ofs, ll.ofs + ll.len);

  // ---- clipnodes (8 bytes)
  const cl = lumps[LUMP_CLIPNODES];
  const nClip = Math.floor(cl.len / 8);
  const clipnodePlane = new Int32Array(nClip);
  const clipnodeChildren = new Int32Array(nClip * 2);
  for (let i = 0, o = cl.ofs; i < nClip; i++, o += 8) {
    clipnodePlane[i] = dv.getInt32(o, true);
    clipnodeChildren[i * 2] = dv.getInt16(o + 4, true);
    clipnodeChildren[i * 2 + 1] = dv.getInt16(o + 6, true);
  }

  // ---- leaves (28 bytes)
  const lfl = lumps[LUMP_LEAVES];
  const nLeaves = Math.floor(lfl.len / 28);
  const leafContents = new Int32Array(nLeaves);
  const leafVisOfs = new Int32Array(nLeaves);
  const leafMins = new Int16Array(nLeaves * 3);
  const leafMaxs = new Int16Array(nLeaves * 3);
  const leafFirstMarkSurface = new Uint16Array(nLeaves);
  const leafNumMarkSurfaces = new Uint16Array(nLeaves);
  for (let i = 0, o = lfl.ofs; i < nLeaves; i++, o += 28) {
    leafContents[i] = dv.getInt32(o, true);
    leafVisOfs[i] = dv.getInt32(o + 4, true);
    for (let k = 0; k < 3; k++) {
      leafMins[i * 3 + k] = dv.getInt16(o + 8 + k * 2, true);
      leafMaxs[i * 3 + k] = dv.getInt16(o + 14 + k * 2, true);
    }
    leafFirstMarkSurface[i] = dv.getUint16(o + 20, true);
    leafNumMarkSurfaces[i] = dv.getUint16(o + 22, true);
  }

  // ---- marksurfaces (uint16)
  const ml = lumps[LUMP_MARKSURFACES];
  const nMark = Math.floor(ml.len / 2);
  const markSurfaces = new Uint16Array(nMark);
  for (let i = 0, o = ml.ofs; i < nMark; i++, o += 2) markSurfaces[i] = dv.getUint16(o, true);

  // ---- edges (2 x uint16)
  const edl = lumps[LUMP_EDGES];
  const nEdges = Math.floor(edl.len / 4);
  const edges = new Uint16Array(nEdges * 2);
  for (let i = 0, o = edl.ofs; i < nEdges * 2; i++, o += 2) edges[i] = dv.getUint16(o, true);

  // ---- surfedges (int32)
  const sel = lumps[LUMP_SURFEDGES];
  const nSurfEdges = Math.floor(sel.len / 4);
  const surfEdges = new Int32Array(nSurfEdges);
  for (let i = 0, o = sel.ofs; i < nSurfEdges; i++, o += 4) surfEdges[i] = dv.getInt32(o, true);

  // ---- models (64 bytes)
  const mdl = lumps[LUMP_MODELS];
  const nModels = Math.floor(mdl.len / 64);
  const models: BspModel[] = [];
  for (let i = 0, o = mdl.ofs; i < nModels; i++, o += 64) {
    const f = (k: number) => dv.getFloat32(o + k * 4, true);
    models.push({
      mins: [f(0), f(1), f(2)],
      maxs: [f(3), f(4), f(5)],
      origin: [f(6), f(7), f(8)],
      headNode: [dv.getInt32(o + 36, true), dv.getInt32(o + 40, true), dv.getInt32(o + 44, true), dv.getInt32(o + 48, true)],
      visLeafs: dv.getInt32(o + 52, true),
      firstFace: dv.getInt32(o + 56, true),
      numFaces: dv.getInt32(o + 60, true),
    });
  }
  if (models.length === 0) throw new Error('BSP has no models');

  return {
    version, entityText, entities, planes, planeTypes, textures, vertices, visibility,
    nodePlane, nodeChildren, nodeMins, nodeMaxs, nodeFirstFace, nodeNumFaces,
    texinfoVecs, texinfoMiptex, texinfoFlags,
    facePlane, faceSide, faceFirstEdge, faceNumEdges, faceTexinfo, faceStyles, faceLightOfs,
    lighting, clipnodePlane, clipnodeChildren,
    leafContents, leafVisOfs, leafMins, leafMaxs, leafFirstMarkSurface, leafNumMarkSurfaces,
    markSurfaces, edges, surfEdges, models,
  };
}

/**
 * The entity lump: a list of { "key" "value" ... } blocks. Keys keep their case (they are lower case
 * in practice); a repeated key keeps its last value, as the game does.
 */
export function parseEntities(text: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  let i = 0;
  const n = text.length;
  let cur: Record<string, string> | null = null;
  let key: string | null = null;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0x7b) { // {
      cur = {};
      key = null;
      i++;
    } else if (c === 0x7d) { // }
      if (cur) out.push(cur);
      cur = null;
      key = null;
      i++;
    } else if (c === 0x22) { // "
      const end = text.indexOf('"', i + 1);
      const s = text.substring(i + 1, end < 0 ? n : end);
      i = end < 0 ? n : end + 1;
      if (!cur) continue;
      if (key === null) key = s;
      else { cur[key] = s; key = null; }
    } else if (c === 0x2f && text.charCodeAt(i + 1) === 0x2f) { // // comment
      const e = text.indexOf('\n', i);
      i = e < 0 ? n : e + 1;
    } else {
      i++;
    }
  }
  return out;
}

/** Vertex indices of a face in winding order. */
export function faceVertexIndices(bsp: BspFile, face: number): number[] {
  const first = bsp.faceFirstEdge[face];
  const count = bsp.faceNumEdges[face];
  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const se = bsp.surfEdges[first + i];
    out[i] = se >= 0 ? bsp.edges[se * 2] : bsp.edges[-se * 2 + 1];
  }
  return out;
}

/**
 * Decompress the PVS row of a leaf (run-length encoded zeros). Returns one bit per leaf 1..numLeafs-1
 * (bit i = leaf i + 1). null = no vis data (everything visible).
 */
export function decompressVis(bsp: BspFile, leaf: number): Uint8Array | null {
  const ofs = bsp.leafVisOfs[leaf];
  const visLeafs = bsp.models[0].visLeafs;
  const rowBytes = (visLeafs + 7) >> 3;
  if (ofs < 0 || bsp.visibility.length === 0) return null;
  const out = new Uint8Array(rowBytes);
  const v = bsp.visibility;
  let i = ofs;
  let o = 0;
  while (o < rowBytes && i < v.length) {
    if (v[i]) { out[o++] = v[i++]; continue; }
    let run = v[i + 1];
    i += 2;
    while (run-- > 0 && o < rowBytes) out[o++] = 0;
  }
  return out;
}
