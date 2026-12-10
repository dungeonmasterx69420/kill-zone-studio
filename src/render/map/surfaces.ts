// Face lookups on the BSP tree for bullets and decals, after the engine:
//  - faceAt: the first face a line crosses (SurfaceAtPoint, used by EV_TraceTexture);
//  - decalPolys: the faces a decal lands on and the part of each it covers (R_DecalNode,
//    R_DecalNodeSurfaces and the clip of R_DecalVertsClip).
import type { Vec3 } from '../../contract/types.ts';
import type { BspFile } from '../../formats/bsp.ts';

/** A decal sticks to faces whose plane is at most this far from its position. */
const DECAL_DISTANCE = 4;

export type FaceUse = 'solid' | 'sky' | 'none';

export class SurfaceQueries {
  private bsp: BspFile;
  private use: (face: number) => FaceUse;
  private hit: Vec3 = [0, 0, 0];

  /** `use`: 'solid' for drawn wall faces, 'sky' for sky faces, 'none' for water and tool faces. */
  constructor(bsp: BspFile, use: (face: number) => FaceUse) {
    this.bsp = bsp;
    this.use = use;
  }

  /** Texture name of a face, lower case. */
  textureName(face: number): string {
    const b = this.bsp;
    return b.textures[b.texinfoMiptex[b.faceTexinfo[face]]]?.name ?? '';
  }

  /** The first face of the model's tree that the line start -> end crosses, -1 when none. */
  faceAt(model: number, start: Vec3, end: Vec3): number {
    const m = this.bsp.models[model];
    if (!m) return -1;
    return this.recurse(m.headNode[0], start, end);
  }

  private recurse(node: number, start: Vec3, end: Vec3): number {
    const b = this.bsp;
    if (node < 0) return -1;
    const pl = b.nodePlane[node] * 4;
    const nx = b.planes[pl], ny = b.planes[pl + 1], nz = b.planes[pl + 2], d = b.planes[pl + 3];
    const front = start[0] * nx + start[1] * ny + start[2] * nz - d;
    const back = end[0] * nx + end[1] * ny + end[2] * nz - d;
    const side = front < 0 ? 1 : 0;
    if ((back < 0 ? 1 : 0) === side) return this.recurse(b.nodeChildren[node * 2 + side], start, end);
    const frac = front / (front - back);
    const mid: Vec3 = [start[0] + (end[0] - start[0]) * frac, start[1] + (end[1] - start[1]) * frac, start[2] + (end[2] - start[2]) * frac];
    const near = this.recurse(b.nodeChildren[node * 2 + side], start, mid);
    if (near >= 0) return near;
    const first = b.nodeFirstFace[node], count = b.nodeNumFaces[node];
    for (let i = 0; i < count; i++) {
      const f = first + i;
      if (this.use(f) === 'none') continue;
      if (this.inFace(f, mid, nx, ny, nz)) return f;
    }
    return this.recurse(b.nodeChildren[node * 2 + (side ^ 1)], mid, end);
  }

  /** Whether a point on the face's plane lies inside the (convex) face polygon, half a unit of slack. */
  private inFace(face: number, p: Vec3, nx: number, ny: number, nz: number): boolean {
    const b = this.bsp;
    const v = b.vertices;
    const first = b.faceFirstEdge[face], count = b.faceNumEdges[face];
    if (count < 3) return false;
    let pos = false, neg = false;
    const vert = (i: number): number => {
      const se = b.surfEdges[first + i];
      return (se >= 0 ? b.edges[se * 2] : b.edges[-se * 2 + 1]) * 3;
    };
    let a = vert(count - 1);
    for (let i = 0; i < count; i++) {
      const c = vert(i);
      const ex = v[c] - v[a], ey = v[c + 1] - v[a + 1], ez = v[c + 2] - v[a + 2];
      const px = p[0] - v[a], py = p[1] - v[a + 1], pz = p[2] - v[a + 2];
      const len = Math.hypot(ex, ey, ez);
      if (len > 1e-6) {
        // signed distance of p from the edge line, in the face plane
        const dist = ((ey * pz - ez * py) * nx + (ez * px - ex * pz) * ny + (ex * py - ey * px) * nz) / len;
        if (dist > 0.5) pos = true;
        else if (dist < -0.5) neg = true;
        if (pos && neg) return false;
      }
      a = c;
    }
    return true;
  }

  /**
   * The polygons a decal of w x h texels at `pos` makes on the model's faces: the decal is laid out
   * along each face's own texture axes, centred on pos, one decal texel per world unit (the engine
   * divides by the length of the face's S axis, for both directions), and cut to the face.
   * `normal`: only faces looking that way get it. Each polygon is x, y, z, u, v per corner.
   */
  decalPolys(model: number, pos: Vec3, w: number, h: number, normal: Vec3 | null): Float32Array[] {
    const out: Float32Array[] = [];
    const m = this.bsp.models[model];
    if (!m || w <= 0 || h <= 0) return out;
    this.hit = pos;
    this.walk(m.headNode[0], Math.max(w, h) / 2, w, h, normal, out);
    return out;
  }

  private walk(node: number, radius: number, w: number, h: number, normal: Vec3 | null, out: Float32Array[]): void {
    const b = this.bsp;
    if (node < 0) return;
    const pl = b.nodePlane[node] * 4;
    const p = this.hit;
    const dist = p[0] * b.planes[pl] + p[1] * b.planes[pl + 1] + p[2] * b.planes[pl + 2] - b.planes[pl + 3];
    if (dist > radius) { this.walk(b.nodeChildren[node * 2], radius, w, h, normal, out); return; }
    if (dist < -radius) { this.walk(b.nodeChildren[node * 2 + 1], radius, w, h, normal, out); return; }
    if (dist < DECAL_DISTANCE && dist > -DECAL_DISTANCE) this.nodeFaces(node, w, h, normal, out);
    this.walk(b.nodeChildren[node * 2], radius, w, h, normal, out);
    this.walk(b.nodeChildren[node * 2 + 1], radius, w, h, normal, out);
  }

  private nodeFaces(node: number, w: number, h: number, normal: Vec3 | null, out: Float32Array[]): void {
    const b = this.bsp;
    const v = b.vertices, tv = b.texinfoVecs;
    const p = this.hit;
    const pl = b.nodePlane[node] * 4;
    const first = b.nodeFirstFace[node], count = b.nodeNumFaces[node];
    for (let i = 0; i < count; i++) {
      const f = first + i;
      if (this.use(f) !== 'solid') continue;
      if (normal) {
        const sign = b.faceSide[f] ? -1 : 1;
        const dot = (b.planes[pl] * normal[0] + b.planes[pl + 1] * normal[1] + b.planes[pl + 2] * normal[2]) * sign;
        if (dot < 0.1) continue;
      }
      const o = b.faceTexinfo[f] * 8;
      const axis = Math.hypot(tv[o], tv[o + 1], tv[o + 2]);
      if (!(axis > 0)) continue;
      const scale = 1 / axis;
      const s0 = p[0] * tv[o] + p[1] * tv[o + 1] + p[2] * tv[o + 2] + tv[o + 3];
      const t0 = p[0] * tv[o + 4] + p[1] * tv[o + 5] + p[2] * tv[o + 6] + tv[o + 7];
      const e0 = b.faceFirstEdge[f], n = b.faceNumEdges[f];
      if (n < 3) continue;
      let poly: number[] = [];
      for (let k = 0; k < n; k++) {
        const se = b.surfEdges[e0 + k];
        const vi = (se >= 0 ? b.edges[se * 2] : b.edges[-se * 2 + 1]) * 3;
        const x = v[vi], y = v[vi + 1], z = v[vi + 2];
        const s = x * tv[o] + y * tv[o + 1] + z * tv[o + 2] + tv[o + 3];
        const t = x * tv[o + 4] + y * tv[o + 5] + z * tv[o + 6] + tv[o + 7];
        poly.push(x, y, z, ((s - s0) * scale) / w + 0.5, ((t - t0) * scale) / h + 0.5);
      }
      poly = clip(poly, 3, 0, 1);
      poly = clip(poly, 3, 1, -1);
      poly = clip(poly, 4, 0, 1);
      poly = clip(poly, 4, 1, -1);
      if (poly.length >= 15) out.push(Float32Array.from(poly));
    }
  }
}

/** Keep the part of a polygon (5 floats per corner) where sign * (value[axis] - edge) >= 0. */
function clip(poly: number[], axis: number, edge: number, sign: number): number[] {
  const n = poly.length / 5;
  if (n < 3) return [];
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = i * 5, c = ((i + 1) % n) * 5;
    const da = sign * (poly[a + axis] - edge), dc = sign * (poly[c + axis] - edge);
    if (da >= 0) out.push(poly[a], poly[a + 1], poly[a + 2], poly[a + 3], poly[a + 4]);
    if ((da >= 0) !== (dc >= 0)) {
      const t = da / (da - dc);
      for (let k = 0; k < 5; k++) out.push(poly[a + k] + (poly[c + k] - poly[a + k]) * t);
    }
  }
  return out;
}
