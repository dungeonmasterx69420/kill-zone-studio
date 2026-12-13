// Spent shell casings and the pieces of broken crates, glass and grates: small studio models that
// fall, bounce off the world and vanish after their life (the engine's temp models with gravity,
// world collision and spin). The flight is worked out once per piece, in short steps, and then read
// back by time.
import * as THREE from 'three';
import type { MapModel } from '../contract/modules.ts';
import type { EffectEvent, Vec3 } from '../contract/types.ts';
import type { StudioCache } from './studio/cache.ts';
import { StudioInstance } from './studio/gpu.ts';
import { entityBones } from './studio/animate.ts';
import type { ModelLighting, StudioLight } from './light.ts';
import { newStudioLight } from './light.ts';
import { hashRand } from './bullets.ts';

export const SHELL_MODELS = {
  rifle: 'models/rshell.mdl',
  pistol: 'models/pshell.mdl',
  shotgun: 'models/shotgunshell.mdl',
  big: 'models/rshell_big.mdl',
} as const;

const GRAVITY = 800;
const STEP = 0.04;

export interface ShellFlight {
  model: string;
  life: number;
  /** t, x, y, z per step. */
  keys: Float32Array;
  /** Time the shell came to rest, Infinity if it never did. */
  rest: number;
  /** Spin in degrees per second around pitch, yaw, roll; yaw at the start. */
  spin: Vec3;
  yaw: number;
  /** Every bounce that kept some speed: when, where and how fast it was falling (for the bounce sound). */
  bounces: { t: number; pos: Vec3; zvel: number }[];
  /** Submodel shown (pieces of a broken thing pick one at random). */
  body: number;
  /** 0..1; below 1 the piece is drawn see-through (glass). */
  alpha: number;
  /** Fades out over two seconds after its life instead of vanishing (pieces do, shells do not). */
  fade: boolean;
}

export interface FlightOptions {
  /** Share of the normal gravity (pieces of broken things fall at half). */
  gravity?: number;
  body?: number;
  alpha?: number;
  fade?: boolean;
  /** Does not turn in the air. */
  noSpin?: boolean;
  /** Times the usual turning speed (the game gives every weapon's shell its own). */
  spin?: number;
}

/** Fly one shell: gravity, half the speed kept at every bounce, at rest once it meets the floor slowly. */
export function flyShell(map: MapModel | null, model: string, origin: Vec3, velocity: Vec3, yaw: number, life: number, seed: number, opts: FlightOptions = {}): ShellFlight {
  const keys: number[] = [0, origin[0], origin[1], origin[2]];
  let p: Vec3 = [origin[0], origin[1], origin[2]];
  const v: Vec3 = [velocity[0], velocity[1], velocity[2]];
  const bounces: ShellFlight['bounces'] = [];
  const fall = GRAVITY * (opts.gravity ?? 1);
  let rest = Infinity;
  const until = life + (opts.fade ? 2 : 0);
  for (let t = STEP; t < until + STEP && rest === Infinity; t += STEP) {
    v[2] -= fall * STEP;
    const np: Vec3 = [p[0] + v[0] * STEP, p[1] + v[1] * STEP, p[2] + v[2] * STEP];
    const tr = map ? map.traceLine(p, np) : null;
    if (tr && tr.fraction < 1) {
      p = tr.endPos;
      const n = tr.normal;
      if (!n) { rest = t; }
      else if (n[2] > 0.9 && v[2] <= 0 && v[2] >= -GRAVITY * STEP * 3) { rest = t; }
      else {
        bounces.push({ t, pos: p, zvel: Math.abs(v[2]) });
        const proj = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
        for (let k = 0; k < 3; k++) v[k] = (v[k] - 2 * proj * n[k]) * 0.5;
      }
    } else {
      p = np;
    }
    keys.push(t, p[0], p[1], p[2]);
  }
  const turn = 510 * (opts.spin ?? 1);
  const spin: Vec3 = opts.noSpin ? [0, 0, 0] : [(hashRand(seed, 71) - 0.5) * turn, (hashRand(seed, 72) - 0.5) * turn, (hashRand(seed, 73) - 0.5) * turn];
  return {
    model, life, keys: Float32Array.from(keys), rest, spin, yaw, bounces,
    body: opts.body ?? 0, alpha: opts.alpha ?? 1, fade: opts.fade ?? false,
  };
}

/** What a piece is made of (the flags of TE_BREAKMODEL); it decides the sound of its bounces. */
export const BREAK_GLASS = 0x01;
export const BREAK_METAL = 0x02;
export const BREAK_FLESH = 0x04;
export const BREAK_WOOD = 0x08;
export const BREAK_CONCRETE = 0x40;
const BREAK_TRANS = 0x20;
const BREAK_TYPEMASK = 0x4f;
/** The engine's piece size: one piece per 12 x 12 units of the broken thing's surface. */
const SHARD = 12;

export function breakMaterial(e: EffectEvent): number {
  return (Number(e.data?.flags) || 0) & BREAK_TYPEMASK;
}

/**
 * The pieces of one TE_BREAKMODEL (R_BreakModel): as many as the thing's surface gives (100 at
 * most) unless a count was sent, each from a random spot inside its box with the sent speed plus
 * or minus the random speed, a random submodel of the gib model, half gravity, and 0 to 1 s more
 * life than sent. Four in five spin. Glass is drawn half see-through.
 */
export function breakPieces(map: MapModel | null, e: EffectEvent, seed: number, bodies: number): ShellFlight[] {
  const d = e.data ?? {};
  const num = (k: string): number => Number(d[k]) || 0;
  const size: Vec3 = [num('sx'), num('sy'), num('sz')];
  const flags = num('flags');
  let count = num('count');
  if (!count) count = Math.floor((size[0] * size[1] + size[1] * size[2] + size[2] * size[0]) / (3 * SHARD * SHARD));
  count = Math.min(100, count);
  const glass = (flags & BREAK_TYPEMASK) === BREAK_GLASS || (flags & BREAK_TRANS) !== 0;
  const random = num('random');
  const out: ShellFlight[] = [];
  for (let i = 0; i < count; i++) {
    const s = seed * 131 + i;
    const r = (k: number): number => hashRand(s, k);
    const spot: Vec3 = [e.origin[0] + (r(1) - 0.5) * size[0], e.origin[1] + (r(2) - 0.5) * size[1], e.origin[2] + (r(3) - 0.5) * size[2]];
    const vel: Vec3 = [num('vx') + (r(4) * 2 - 1) * random, num('vy') + (r(5) * 2 - 1) * random, num('vz') + (r(6) * 2 - 1) * random];
    out.push(flyShell(map, String(d.model ?? ''), spot, vel, 0, (num('life') || 2.5) + r(7), s, {
      gravity: 0.5, body: Math.floor(r(8) * Math.max(1, bodies)), alpha: glass ? 128 / 255 : 1, fade: true, noSpin: r(9) * 256 >= 200,
    }));
  }
  return out;
}

/** Position, angles and opacity of a shell or piece `age` seconds after it was thrown; null once it is gone. */
export function shellAt(f: ShellFlight, age: number): { origin: Vec3; angles: Vec3; alpha: number } | null {
  if (age < 0) return null;
  let alpha = f.alpha;
  if (age >= f.life) {
    // the engine fades a piece by half its opacity per second once its life is over
    if (!f.fade) return null;
    alpha *= 1 - (age - f.life) * 0.5;
    if (alpha <= 0) return null;
  }
  const k = f.keys;
  const n = k.length / 4;
  let i = Math.min(n - 1, Math.floor(age / STEP));
  while (i > 0 && k[i * 4] > age) i--;
  const j = Math.min(n - 1, i + 1);
  const span = k[j * 4] - k[i * 4];
  const u = span > 0 ? Math.min(1, Math.max(0, (age - k[i * 4]) / span)) : 0;
  const origin: Vec3 = [
    k[i * 4 + 1] + (k[j * 4 + 1] - k[i * 4 + 1]) * u,
    k[i * 4 + 2] + (k[j * 4 + 2] - k[i * 4 + 2]) * u,
    k[i * 4 + 3] + (k[j * 4 + 3] - k[i * 4 + 3]) * u,
  ];
  const turn = Math.min(age, f.rest);
  const lying = age >= f.rest;
  return { origin, angles: [lying ? 0 : f.spin[0] * turn, f.yaw + f.spin[1] * turn, lying ? 0 : f.spin[2] * turn], alpha };
}

/** Draws this frame's shells and pieces with a pool of model instances per model. */
export class ShellRenderer {
  private cache: StudioCache;
  private scene: THREE.Object3D;
  private pools = new Map<string, StudioInstance[]>();
  private used = new Map<string, number>();
  private light: StudioLight = newStudioLight();

  constructor(cache: StudioCache, scene: THREE.Object3D) {
    this.cache = cache;
    this.scene = scene;
  }

  preload(): Promise<unknown> {
    return Promise.all(Object.values(SHELL_MODELS).map((p) => this.cache.load(p)));
  }

  begin(): void {
    this.used.clear();
  }

  add(model: string, origin: Vec3, angles: Vec3, time: number, lighting: ModelLighting | null, body = 0, alpha = 1): void {
    const gpu = this.cache.get(model);
    if (!gpu) return;
    let pool = this.pools.get(model);
    if (!pool) this.pools.set(model, (pool = []));
    const i = this.used.get(model) ?? 0;
    this.used.set(model, i + 1);
    let inst = pool[i];
    if (!inst) {
      inst = new StudioInstance(gpu, { xray: false });
      this.scene.add(inst.object);
      pool[i] = inst;
    }
    inst.configure(body, 0, alpha < 1 ? 2 : 0);
    inst.setOpacity(alpha);
    entityBones(gpu.model, { origin, angles, sequence: 0, frame: 0, frameRate: 0, animTime: time, scale: 1 }, time, inst.bones);
    if (lighting) {
      lighting.light(origin, this.light);
      inst.setLight(this.light.ambient, this.light.shade, this.light.dir, this.light.color);
    }
    inst.object.visible = true;
  }

  finish(): void {
    for (const [model, pool] of this.pools) {
      const n = this.used.get(model) ?? 0;
      for (let i = n; i < pool.length; i++) pool[i].object.visible = false;
    }
  }

  clear(): void {
    for (const pool of this.pools.values()) for (const inst of pool) inst.dispose();
    this.pools.clear();
    this.used.clear();
  }
}
