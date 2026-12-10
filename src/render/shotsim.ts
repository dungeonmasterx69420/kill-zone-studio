// What every shot of a demo did, worked out once per shot and shared by the picture and the sound:
// where its bullets went (bullets.ts through the map, the solid brush entities and the other
// players at that moment), which bullets draw a tracer, and how its shell flew.
import type { DemoTimeline, EffectEvent, EntityState, PlayerState, ShotEvent, Snapshot, Vec3 } from '../contract/types.ts';
import type { MapModel } from '../contract/modules.ts';
import { angleVectors, eyeOrigin } from '../core/goldsrc.ts';
import { fireBullets, hashRand as rand, WEAPON_SHOTS } from './bullets.ts';
import type { BulletPath, BulletTrace, BulletWorld, TextureTypes } from './bullets.ts';
import { flyShell, SHELL_MODELS } from './shells.ts';
import type { ShellFlight } from './shells.ts';
import { entityTransform } from './studio/bones.ts';
import { derivedEyeZ } from './camera.ts';

const EF_NODRAW = 128;
const CONTENTS_SOLID = -2;
export const SHELL_LIFE = 2.5;
/** Bounce sound of a thrown shell (the engine's TE_BOUNCE_SHELL / TE_BOUNCE_SHOTSHELL). */
export const BOUNCE_SHELL = 1;
export const BOUNCE_SHOTSHELL = 2;

/** What one shot's bullets did. */
export interface ShotFx {
  paths: BulletPath[];
  /** Per path: where its tracer starts, null when this bullet has none. */
  tracers: (Vec3 | null)[];
}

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
function segmentBox(a: Vec3, b: Vec3, c: Vec3, hx: number, hy: number, hz: number): { t: number; normal: Vec3 } | null {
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

export class ShotSim {
  readonly tl: DemoTimeline;
  readonly map: MapModel | null;
  private texTypes: TextureTypes;
  /** Bullets a player fired before this shot (every other one draws a tracer). */
  private bulletOrdinal: Int32Array;
  private shotFx = new Map<number, ShotFx>();
  private shells = new Map<number, ShellFlight | null>();
  private brassShells = new Map<number, ShellFlight>();

  constructor(tl: DemoTimeline, map: MapModel | null, texTypes: TextureTypes) {
    this.tl = tl;
    this.map = map;
    this.texTypes = texTypes;
    const counts = new Map<number, number>();
    this.bulletOrdinal = Int32Array.from(tl.shots, (s) => {
      const c = counts.get(s.slot) ?? 0;
      counts.set(s.slot, c + (WEAPON_SHOTS[s.weapon]?.pellets ?? 0));
      return c;
    });
  }

  /**
   * The world a line flies through at one moment: the map, the solid brush entities and the players
   * (all but `skip`, as boxes).
   */
  world(snap: Snapshot, skip: number): BulletWorld {
    const map = this.map;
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
      textureType: (name) => this.texTypes.type(name),
    };
  }

  shot(i: number): ShotFx {
    let f = this.shotFx.get(i);
    if (f) return f;
    const tl = this.tl;
    const s = tl.shots[i];
    const snap = tl.sample(s.time);
    const shooter = snap.players.find((p) => p.slot === s.slot);
    const eye = this.shotEye(s, shooter ?? null);
    const paths = fireBullets(this.world(snap, s.slot), s.weapon, eye, s.angles, s.punch, s.spread, i);
    // EV_HLDM_CheckTracer: every second bullet of a player, from just below and right of the eye
    const { forward, right } = angleVectors([s.angles[0] + (s.punch?.[0] ?? 0), s.angles[1] + (s.punch?.[1] ?? 0), 0]);
    const from: Vec3 = [
      eye[0] + right[0] * 2 + forward[0] * 16, eye[1] + right[1] * 2 + forward[1] * 16, eye[2] - 4 + right[2] * 2 + forward[2] * 16,
    ];
    const tracers = paths.map((_p, k) => ((this.bulletOrdinal[i] + k) % 2 === 0 ? from : null));
    f = { paths, tracers };
    this.shotFx.set(i, f);
    return f;
  }

  /** The shooter's eye at a shot: the height the camera gives him then (a crouch in progress counts), over the event's origin. */
  shotEye(s: ShotEvent, shooter: PlayerState | null): Vec3 {
    if (shooter && shooter.present) return [s.origin[0], s.origin[1], derivedEyeZ(this.tl, shooter, s.time)];
    return eyeOrigin(s.origin, shooter?.ducking ?? false);
  }

  /** EV_EjectBrass for a shot: thrown right and up from beside the gun, on top of the shooter's own speed. */
  shell(i: number): ShellFlight | null {
    const hit = this.shells.get(i);
    if (hit !== undefined) return hit;
    const tl = this.tl;
    const s = tl.shots[i];
    const w = WEAPON_SHOTS[s.weapon];
    let flight: ShellFlight | null = null;
    if (w && !w.lateShell) {
      const ps = tl.playerAt(s.slot, s.time);
      const eye = this.shotEye(s, ps);
      const { forward, right, up } = angleVectors([s.angles[0], s.angles[1], 0]);
      const fr = 50 + rand(i, 80) * 20, fu = 100 + rand(i, 81) * 50;
      const pv = ps?.velocity ?? [0, 0, 0];
      const origin: Vec3 = [0, 0, 0], vel: Vec3 = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        origin[k] = eye[k] - up[k] * 12 + forward[k] * 20 + right[k] * 4;
        vel[k] = pv[k] + right[k] * fr + up[k] * fu + forward[k] * 25;
      }
      flight = flyShell(this.map, SHELL_MODELS[w.shell], origin, vel, s.angles[1], SHELL_LIFE, i);
    }
    this.shells.set(i, flight);
    return flight;
  }

  /** Bounce sound kind of a shot's own shell. */
  shellSound(i: number): number {
    return WEAPON_SHOTS[this.tl.shots[i].weapon]?.shell === 'shotgun' ? BOUNCE_SHOTSHELL : BOUNCE_SHELL;
  }

  /** The game's Brass message (effect number i): a shell thrown some time after the shot (AWP, Scout, pump shotgun). */
  brass(i: number): ShellFlight {
    let f = this.brassShells.get(i);
    if (!f) {
      const e: EffectEvent = this.tl.effects[i];
      const d = e.data ?? {};
      const model = String(d.model ?? '') || SHELL_MODELS.big;
      f = flyShell(this.map, model, e.origin, [Number(d.vx) || 0, Number(d.vy) || 0, Number(d.vz) || 0], Number(d.yaw) || 0, Number(d.life) || SHELL_LIFE, i + 7919);
      this.brassShells.set(i, f);
    }
    return f;
  }
}
