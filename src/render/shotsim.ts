// What every shot of a demo did, worked out once per shot and shared by the picture and the sound:
// where its bullets went (bullets.ts through the map, the solid brush entities and the other
// players at that moment) and how its shell flew.
import type { DemoTimeline, EffectEvent, PlayerState, ShotEvent, Snapshot, Vec3 } from '../contract/types.ts';
import type { MapModel } from '../contract/modules.ts';
import { angleVectors, eyeOrigin } from '../core/goldsrc.ts';
import { fireBullets, hashRand as rand, WEAPON_SHOTS } from './bullets.ts';
import type { BulletPath, BulletWorld, TextureTypes } from './bullets.ts';
import { flyShell, SHELL_MODELS } from './shells.ts';
import type { ShellFlight } from './shells.ts';
import { bulletWorld } from './bulletworld.ts';
// The world's helpers moved to ./bulletworld.ts; kept here for the modules that import them from this file.
export { add3, brushShown, toLocal, toWorld } from './bulletworld.ts';
import { derivedEyeZ } from './camera.ts';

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
    return bulletWorld(this.map, snap, skip, (name) => this.texTypes.type(name));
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
