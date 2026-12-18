// The world a line flies through at one moment: the map, the solid brush entities (doors, crates,
// glass) and the players as boxes. Bullets (src/render/shotsim.ts), flashbangs
// (src/render/flashblind.ts) and the Trainer's lines of sight (src/trainer/) all trace through it.
// Pure: no DOM, no Three.js, so it also runs in plain Node.
import type { EntityState, Snapshot, Vec3 } from '../contract/types.ts';
import type { MapModel } from '../contract/modules.ts';
import type { BulletTrace, BulletWorld } from './bullets.ts';
import { entityTransform } from './studio/bones.ts';

const EF_NODRAW = 128;
const CONTENTS_SOLID = -2;

/** What of a map the world needs. Only traceLine is required; without the others brush entities
 *  are not in the way, textures are unknown and nothing counts as solid. */
export type BulletMap = Pick<MapModel, 'traceLine'> & Partial<Pick<MapModel, 'traceModel' | 'brushInfo' | 'textureAt' | 'pointContents'>>;

export function add3(p: Vec3, d: Vec3, k: number): Vec3 {
  return [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k];
}

/** world = R * local + T for a 3x4 row-major matrix. */
export function toWorld(m: Float32Array, p: ArrayLike<number>, o = 0): Vec3 {
  const x = p[o], y = p[o + 1], z = p[o + 2];
  return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}
export function toLocal(m: Float32Array, p: Vec3): Vec3 {
  const x = p[0] - m[3], y = p[1] - m[7], z = p[2] - m[11];
  return [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
}
function rotWorld(m: Float32Array, d: Vec3): Vec3 {
  return [m[0] * d[0] + m[1] * d[1] + m[2] * d[2], m[4] * d[0] + m[5] * d[1] + m[6] * d[2], m[8] * d[0] + m[9] * d[1] + m[10] * d[2]];
}
function rotLocal(m: Float32Array, d: Vec3): Vec3 {
  return [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];
}

/** Where the segment a -> b enters the box (fraction 0..1 and the face normal), null when it misses. */
export function segmentBox(a: Vec3, b: Vec3, c: Vec3, hx: number, hy: number, hz: number): { t: number; normal: Vec3 } | null {
  let t0 = 0, t1 = 1, axis = -1, sign = 0;
  const h = [hx, hy, hz];
  for (let k = 0; k < 3; k++) {
    const d = b[k] - a[k];
    const lo = c[k] - h[k], hi = c[k] + h[k];
    if (Math.abs(d) < 1e-9) {
      if (a[k] < lo || a[k] > hi) return null;
      continue;
    }
    let ta = (lo - a[k]) / d, tb = (hi - a[k]) / d;
    let s = -1;
    if (ta > tb) { const x = ta; ta = tb; tb = x; s = 1; }
    if (ta > t0) { t0 = ta; axis = k; sign = s; }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  if (axis < 0) return null;   // starts inside
  const normal: Vec3 = [0, 0, 0];
  normal[axis] = sign;
  return { t: t0, normal };
}

/** Whether a brush entity is there to be hit or drawn on. */
export function brushShown(e: EntityState): boolean {
  return e.kind === 'brush' && !(e.effects & EF_NODRAW) && !(e.renderMode !== 0 && e.renderAmt === 0);
}

/**
 * The world at one moment: the map, the solid brush entities and the players (all but `skip`, as
 * boxes). `textureType` turns a texture name into the game's material letter (concrete without it).
 */
export function bulletWorld(map: BulletMap | null, snap: Snapshot, skip: number, textureType: (name: string) => string = () => 'C'): BulletWorld {
  const brushes: { e: EntityState; n: number; classname: string; m: Float32Array }[] = [];
  if (map?.traceModel && map.brushInfo) {
    for (const e of snap.entities) {
      if (!brushShown(e)) continue;
      const n = parseInt(e.model.slice(1), 10);
      const info = Number.isFinite(n) ? map.brushInfo(n) : null;
      if (!info || !info.solid) continue;
      brushes.push({ e, n, classname: info.classname, m: entityTransform(e.origin, e.angles, 1, new Float32Array(12)) });
    }
  }
  const players = snap.players.filter((p) => p.slot !== skip && p.present && p.alive);
  const trace = (a: Vec3, b: Vec3): BulletTrace | null => {
    let best: BulletTrace | null = null;
    let local: { m: Float32Array } | null = null;
    if (map) {
      const r = map.traceLine(a, b);
      if (r.fraction < 1) best = { fraction: r.fraction, endPos: r.endPos, normal: r.normal, kind: 'world', model: 0, ent: 0, texture: '', renderMode: 0, classname: 'worldspawn' };
      for (const br of brushes) {
        const r2 = map.traceModel!(br.n, toLocal(br.m, a), toLocal(br.m, b));
        if (r2.fraction >= (best ? best.fraction : 1)) continue;
        const f = r2.fraction;
        best = {
          fraction: f, endPos: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f],
          normal: r2.normal ? rotWorld(br.m, r2.normal) : null, kind: 'brush', model: br.n, ent: br.e.index, texture: '',
          renderMode: br.e.renderMode, classname: br.classname, localPos: r2.endPos, localNormal: r2.normal ?? undefined,
        };
        local = br;
      }
    }
    for (const p of players) {
      const hit = segmentBox(a, b, p.origin, 16, 16, p.ducking ? 18 : 36);
      if (!hit || hit.t >= (best ? best.fraction : 1)) continue;
      best = {
        fraction: hit.t, endPos: [a[0] + (b[0] - a[0]) * hit.t, a[1] + (b[1] - a[1]) * hit.t, a[2] + (b[2] - a[2]) * hit.t],
        normal: hit.normal, kind: 'player', model: 0, ent: p.slot, texture: '', renderMode: 0, classname: 'player',
      };
      local = null;
    }
    if (best && best.kind !== 'player' && map?.textureAt) {
      // the face at the hit: a short line through it, in the model's own space
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
      let d: Vec3 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len, (b[2] - a[2]) / len];
      let p = best.endPos;
      if (local && best.localPos) { d = rotLocal(local.m, d); p = best.localPos; }
      best.texture = map.textureAt(best.model, add3(p, d, -4), add3(p, d, 4));
    }
    return best;
  };
  return {
    trace,
    solid: (p) => (map?.pointContents ? map.pointContents(p) === CONTENTS_SOLID : false),
    textureType,
  };
}
