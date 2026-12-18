// Line traces through the world's drawing hull (hull 0: BSP nodes + leaf contents) and R_LightPoint.
import type { Vec3 } from '../../contract/types.ts';
import { CONTENTS_SKY, CONTENTS_SOLID, type BspFile } from '../../formats/bsp.ts';
import type { GammaTables } from './gamma.ts';
import { sampleFaceLight, sampleFaceRaw, type FaceSurfaces } from './lightmap.ts';

const DIST_EPSILON = 0.03125;

export interface TraceResult { fraction: number; endPos: Vec3; normal: Vec3 | null }

function isSolid(contents: number): boolean {
  return contents === CONTENTS_SOLID || contents === CONTENTS_SKY;
}

export class WorldTracer {
  private bsp: BspFile;
  private head: number;
  // trace state (one trace at a time; traces are synchronous)
  private allSolid = true;
  private startSolid = false;
  private fraction = 1;
  private end: Vec3 = [0, 0, 0];
  private normal: Vec3 | null = null;
  private curHead = 0;

  constructor(bsp: BspFile) {
    this.bsp = bsp;
    this.head = bsp.models[0].headNode[0];
  }

  /** Contents of the leaf containing p (CONTENTS_*). */
  pointContents(p: Vec3, node = this.head): number {
    const { nodePlane, nodeChildren, planes, leafContents } = this.bsp;
    while (node >= 0) {
      const pl = nodePlane[node] * 4;
      const d = p[0] * planes[pl] + p[1] * planes[pl + 1] + p[2] * planes[pl + 2] - planes[pl + 3];
      node = nodeChildren[node * 2 + (d >= 0 ? 0 : 1)];
    }
    return leafContents[-(node + 1)];
  }

  /** Leaf index containing p. */
  pointLeaf(p: Vec3): number {
    const { nodePlane, nodeChildren, planes } = this.bsp;
    let node = this.head;
    while (node >= 0) {
      const pl = nodePlane[node] * 4;
      const d = p[0] * planes[pl] + p[1] * planes[pl + 1] + p[2] * planes[pl + 2] - planes[pl + 3];
      node = nodeChildren[node * 2 + (d >= 0 ? 0 : 1)];
    }
    return -(node + 1);
  }

  /** Head node of brush model `model` (hull 0), -1 when there is no such model. */
  modelHead(model: number): number {
    const m = this.bsp.models[model];
    return m ? m.headNode[0] : -1;
  }

  trace(start: Vec3, end: Vec3, head = this.head): TraceResult {
    this.curHead = head;
    this.allSolid = true;
    this.startSolid = false;
    this.fraction = 1;
    this.end = [end[0], end[1], end[2]];
    this.normal = null;
    this.check(head, 0, 1, [start[0], start[1], start[2]], [end[0], end[1], end[2]]);
    if (this.allSolid) return { fraction: 0, endPos: [start[0], start[1], start[2]], normal: null };
    if (this.fraction >= 1) return { fraction: 1, endPos: [end[0], end[1], end[2]], normal: null };
    return { fraction: this.fraction, endPos: this.end, normal: this.normal };
  }

  /** SV_RecursiveHullCheck on hull 0. Returns false when the trace was stopped. */
  private check(num: number, p1f: number, p2f: number, p1: Vec3, p2: Vec3): boolean {
    const { nodePlane, nodeChildren, planes, planeTypes, leafContents } = this.bsp;
    if (num < 0) {
      const contents = leafContents[-(num + 1)];
      if (!isSolid(contents)) this.allSolid = false;
      else this.startSolid = true;
      return true;
    }
    const pi = nodePlane[num];
    const pl = pi * 4;
    const nx = planes[pl], ny = planes[pl + 1], nz = planes[pl + 2], dist = planes[pl + 3];
    const type = planeTypes[pi];
    let t1: number, t2: number;
    if (type < 3) {
      t1 = p1[type] - dist;
      t2 = p2[type] - dist;
    } else {
      t1 = nx * p1[0] + ny * p1[1] + nz * p1[2] - dist;
      t2 = nx * p2[0] + ny * p2[1] + nz * p2[2] - dist;
    }
    if (t1 >= 0 && t2 >= 0) return this.check(nodeChildren[num * 2], p1f, p2f, p1, p2);
    if (t1 < 0 && t2 < 0) return this.check(nodeChildren[num * 2 + 1], p1f, p2f, p1, p2);

    // put the crosspoint DIST_EPSILON units on the near side
    let frac = t1 < 0 ? (t1 + DIST_EPSILON) / (t1 - t2) : (t1 - DIST_EPSILON) / (t1 - t2);
    if (frac < 0) frac = 0;
    if (frac > 1) frac = 1;
    let midf = p1f + (p2f - p1f) * frac;
    let mid: Vec3 = [p1[0] + frac * (p2[0] - p1[0]), p1[1] + frac * (p2[1] - p1[1]), p1[2] + frac * (p2[2] - p1[2])];
    const side = t1 < 0 ? 1 : 0;

    // move up to the node
    if (!this.check(nodeChildren[num * 2 + side], p1f, midf, p1, mid)) return false;

    if (!isSolid(this.pointContents(mid, nodeChildren[num * 2 + (side ^ 1)]))) {
      // go past the node
      return this.check(nodeChildren[num * 2 + (side ^ 1)], midf, p2f, mid, p2);
    }
    if (this.allSolid) return false; // never got out of the solid area

    // the other side of the node is solid: this is the impact point
    this.normal = side === 0 ? [nx, ny, nz] : [-nx, -ny, -nz];
    // back off until the point is outside solid
    while (isSolid(this.pointContents(mid, this.curHead))) {
      frac -= 0.1;
      if (frac < 0) {
        this.fraction = midf;
        this.end = mid;
        return false;
      }
      midf = p1f + (p2f - p1f) * frac;
      mid = [p1[0] + frac * (p2[0] - p1[0]), p1[1] + frac * (p2[1] - p1[1]), p1[2] + frac * (p2[2] - p1[2])];
    }
    this.fraction = midf;
    this.end = mid;
    return false;
  }
}

/**
 * R_LightPoint: follow a line from `p` 2048 units down through the nodes, take the first world face
 * it crosses that has a lightmap, and sample that lightmap (bilinear) with the world's light curve.
 * Returns 0..1 per channel; [0, 0, 0] when nothing is below the point.
 */
export class LightProbe {
  private bsp: BspFile;
  private surf: FaceSurfaces;
  private tables: GammaTables;
  private faceLit: Uint8Array;
  private tmp: [number, number, number] = [0, 0, 0];

  /** faceLit[f] = 1 for faces that carry a lightmap (not sky / water / tool faces). */
  constructor(bsp: BspFile, surf: FaceSurfaces, tables: GammaTables, faceLit: Uint8Array) {
    this.bsp = bsp;
    this.surf = surf;
    this.tables = tables;
    this.faceLit = faceLit;
  }

  setTables(tables: GammaTables): void {
    this.tables = tables;
  }

  lightAt(p: Vec3): [number, number, number] {
    const end: Vec3 = [p[0], p[1], p[2] - 2048];
    const r = this.recurse(this.bsp.models[0].headNode[0], p, end);
    if (!r) return [0, 0, 0];
    return [this.tmp[0] / 255, this.tmp[1] / 255, this.tmp[2] / 255];
  }

  private raw = false;

  /** The raw light of the floor below `p` (one luxel, before any curve), as models are lit by it. */
  lightRawAt(p: Vec3): [number, number, number] {
    const end: Vec3 = [p[0], p[1], p[2] - 2048];
    this.raw = true;
    try {
      if (!this.recurse(this.bsp.models[0].headNode[0], p, end)) return [0, 0, 0];
    } finally {
      this.raw = false;
    }
    return [this.tmp[0], this.tmp[1], this.tmp[2]];
  }

  /** Light (as drawn, 0..1) of the first lit face of a model that the line start -> end crosses, null when none. */
  lightOnLine(model: number, start: Vec3, end: Vec3): [number, number, number] | null {
    const m = this.bsp.models[model];
    if (!m || !this.recurse(m.headNode[0], start, end)) return null;
    return [this.tmp[0] / 255, this.tmp[1] / 255, this.tmp[2] / 255];
  }

  private recurse(node: number, start: Vec3, end: Vec3): boolean {
    const b = this.bsp;
    if (node < 0) return false;
    const pl = b.nodePlane[node] * 4;
    const nx = b.planes[pl], ny = b.planes[pl + 1], nz = b.planes[pl + 2], d = b.planes[pl + 3];
    const front = start[0] * nx + start[1] * ny + start[2] * nz - d;
    const back = end[0] * nx + end[1] * ny + end[2] * nz - d;
    const side = front < 0 ? 1 : 0;
    if ((back < 0 ? 1 : 0) === side) return this.recurse(b.nodeChildren[node * 2 + side], start, end);
    const frac = front / (front - back);
    const mid: Vec3 = [start[0] + (end[0] - start[0]) * frac, start[1] + (end[1] - start[1]) * frac, start[2] + (end[2] - start[2]) * frac];
    // front side first
    if (this.recurse(b.nodeChildren[node * 2 + side], start, mid)) return true;
    // impact on this node's faces
    const first = b.nodeFirstFace[node], count = b.nodeNumFaces[node];
    const tv = b.texinfoVecs;
    for (let i = 0; i < count; i++) {
      const f = first + i;
      if (!this.faceLit[f]) continue;
      const o = b.faceTexinfo[f] * 8;
      const s = mid[0] * tv[o] + mid[1] * tv[o + 1] + mid[2] * tv[o + 2] + tv[o + 3];
      const t = mid[0] * tv[o + 4] + mid[1] * tv[o + 5] + mid[2] * tv[o + 6] + tv[o + 7];
      const ds = s - this.surf.texMinS[f], dt = t - this.surf.texMinT[f];
      if (ds < 0 || dt < 0) continue;
      if (ds > (this.surf.lmW[f] - 1) * 16 || dt > (this.surf.lmH[f] - 1) * 16) continue;
      return this.raw ? sampleFaceRaw(b, this.surf, f, s, t, this.tmp) : sampleFaceLight(b, this.surf, this.tables, f, s, t, this.tmp);
    }
    // back side
    return this.recurse(b.nodeChildren[node * 2 + (side ^ 1)], mid, end);
  }
}
