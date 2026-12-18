// What every shot of a demo did, worked out once per shot and shared by the picture and the sound:
// where its bullets went (bullets.ts through the map, the solid brush entities and the other
// players at that moment) and how its shell flew.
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
export const SHELL_LIFE = 2;

/**
 * How each weapon throws its shell, read from the game's own client code (the weapon event
 * functions and EV_GetDefaultShellInfo in client.dll):
 *  - side: the shell flies to the left of the shooter (-1) or to the right (1). The game throws it
 *    away from the side its "right" number points to, except for the four weapons it flags.
 *  - scale, lift: what the shooter's own game does to the speed afterwards (times scale, then lift
 *    added to the upward part). Other players' shells are left as they come out.
 *  - spin: times the usual turning speed.
 *  - port: the view model attachment the shooter's own shell leaves from.
 */
interface ShellThrow { side: -1 | 1; scale: number; lift: number; spin: number; port: number }
const T = (side: -1 | 1, scale: number, lift: number, spin: number, port = 1): ShellThrow => ({ side, scale, lift, spin, port });
const SHELL_THROW: Record<string, ShellThrow> = {
  ak47: T(-1, 1, -75, 9), galil: T(-1, 1, -75, 9), m4a1: T(-1, 1, -45, 10), sg552: T(-1, 1.65, -120, 15),
  aug: T(1, 1.25, -122, 8), famas: T(1, 1.25, -122, 8), m249: T(1, 1.2, -75, 10), p90: T(1, 1.25, -50, 10),
  g3sg1: T(-1, 1.5, -50, 17), sg550: T(-1, 1.5, -50, 17),
  deagle: T(-1, 0.75, 25, 5), usp: T(-1, 0.5, 45, 5), glock18: T(-1, 0.65, 25, 4), p228: T(-1, 0.75, 35, 4), fiveseven: T(-1, 0.75, 35, 4),
  elite: T(-1, 0.75, 25, 5, 3),
  mp5navy: T(-1, 1, -50, 13), ump45: T(-1, 1, -50, 13), mac10: T(-1, 0.75, -65, 7), tmp: T(-1, 1.2, -50, 8),
  xm1014: T(-1, 1.25, -50, 3),
};
/** The left Elite: thrown the other way, from its own attachment. */
const ELITE_LEFT: ShellThrow = T(1, 0.75, 25, 5, 2);

/** How a shot's shell is thrown, or null for weapons that throw none with the shot. */
export function shellThrow(s: ShotEvent): ShellThrow | null {
  return s.weapon === 'elite' && s.leftHand ? ELITE_LEFT : SHELL_THROW[s.weapon] ?? null;
}
/** Bounce sound of a thrown shell (the engine's TE_BOUNCE_SHELL / TE_BOUNCE_SHOTSHELL). */
export const BOUNCE_SHELL = 1;
export const BOUNCE_SHOTSHELL = 2;

/** What one shot's bullets did. */
export interface ShotFx {
  paths: BulletPath[];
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
  private shotFx = new Map<number, ShotFx>();
  private shells = new Map<number, ShellFlight | null>();
  /** Shells of shots seen through the shooter's own eyes (they leave from the weapon in hand). */
  private ownShells = new Map<number, ShellFlight>();
  private brassShells = new Map<number, ShellFlight>();

  constructor(tl: DemoTimeline, map: MapModel | null, texTypes: TextureTypes) {
    this.tl = tl;
    this.map = map;
    this.texTypes = texTypes;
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
    f = { paths };
    this.shotFx.set(i, f);
    return f;
  }

  /** The shooter's eye at a shot: the height the camera gives him then (a crouch in progress counts), over the event's origin. */
  shotEye(s: ShotEvent, shooter: PlayerState | null): Vec3 {
    if (shooter && shooter.present) return [s.origin[0], s.origin[1], derivedEyeZ(this.tl, shooter, s.time)];
    return eyeOrigin(s.origin, shooter?.ducking ?? false);
  }

  /**
   * The shell of a shot (EV_GetDefaultShellInfo and EV_EjectBrass of the game's client): thrown
   * sideways at 50 to 90, up at 75 to 175 and forward at 25 to 150 units a second, on top of half
   * the shooter's own speed. Seen by others it starts beside the gun (28 units above the player's
   * origin, 12 when crouched, then 20 forward, 12 down, 4 right). Through the shooter's own eyes it
   * leaves from the weapon in hand (`port`, the view model's attachment at the shot) and the game
   * changes its speed per weapon.
   */
  shell(i: number, port: Vec3 | null = null): ShellFlight | null {
    if (port) {
      const own = this.ownShells.get(i);
      if (own) return own;
    } else {
      const hit = this.shells.get(i);
      if (hit !== undefined) return hit;
    }
    const tl = this.tl;
    const s = tl.shots[i];
    const w = WEAPON_SHOTS[s.weapon];
    const th = shellThrow(s);
    let flight: ShellFlight | null = null;
    if (w && th && !w.lateShell) {
      const ps = tl.playerAt(s.slot, s.time);
      const { forward, right, up } = angleVectors([s.angles[0], s.angles[1], 0]);
      const side = (50 + rand(i, 80) * 40) * (port ? th.side : -1);
      const fu = 75 + rand(i, 81) * 100, ff = 25 + rand(i, 82) * 125;
      // the recorder's own event carries the velocity his game threw the shell with
      const pv = (port && s.velocity) || ps?.velocity || [0, 0, 0];
      const origin: Vec3 = [0, 0, 0], vel: Vec3 = [0, 0, 0];
      const viewHeight = ps?.ducking ? 12 : 28;
      for (let k = 0; k < 3; k++) {
        vel[k] = pv[k] * 0.5 + right[k] * side + up[k] * fu + forward[k] * ff;
        origin[k] = port ? port[k] : s.origin[k] + pv[k] * 0.1 - up[k] * 12 + forward[k] * 20 + right[k] * 4;
      }
      if (port) {
        for (let k = 0; k < 3; k++) vel[k] *= th.scale;
        vel[2] += th.lift;
      } else {
        origin[2] += viewHeight;
      }
      flight = flyShell(this.map, SHELL_MODELS[w.shell], origin, vel, s.angles[1], SHELL_LIFE, i, { spin: th.spin });
    }
    if (port && flight) this.ownShells.set(i, flight);
    else if (!port) this.shells.set(i, flight);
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
      // The game's Brass handler: 120 units a second to the left of the angle sent, starting 9 units
      // to its right, then thrown like any other shell (life 2 s, plain turning speed).
      const a = ((Number(d.yaw) || 0) * Math.PI) / 180, sn = Math.sin(a), c = Math.cos(a);
      const origin: Vec3 = [e.origin[0] + 9 * sn, e.origin[1] - 9 * c, e.origin[2]];
      const vel: Vec3 = [(Number(d.vx) || 0) - 120 * sn, (Number(d.vy) || 0) + 120 * c, Number(d.vz) || 0];
      f = flyShell(this.map, model, origin, vel, a, SHELL_LIFE, i + 7919);
      this.brassShells.set(i, f);
    }
    return f;
  }
}
