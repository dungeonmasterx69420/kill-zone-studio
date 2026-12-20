// Where a shot's bullets go, after the game's own client code (EV_HLDM_FireBullets in cl_dll):
// the bullet leaves the shooter's eye along his view angles plus punch angle plus the spread the
// server rolled (sent in the weapon event), stops at walls and players, and goes on through them
// while the weapon has penetrations left. The texture it hits decides the colour of the puff,
// whether sparks fly and how much power is left. Pure: the same shot always gives the same result.
import type { Vec3 } from '../contract/types.ts';
import { angleVectors } from '../core/goldsrc.ts';

/** Bullet kinds of the game: how far into a wall the bullet restarts and how far it still penetrates. */
const AMMO: Record<string, { power: number; reach: number }> = {
  '9mm': { power: 21, reach: 800 },
  '45acp': { power: 15, reach: 500 },
  '50ae': { power: 30, reach: 1000 },
  '762': { power: 39, reach: 5000 },
  '556': { power: 35, reach: 4000 },
  '338': { power: 45, reach: 8000 },
  '57': { power: 30, reach: 2000 },
  '357sig': { power: 25, reach: 800 },
  buckshot: { power: 0, reach: 0 },
};

export type ShellKind = 'rifle' | 'pistol' | 'shotgun' | 'big';

export interface WeaponShot {
  ammo: string;
  /** Surfaces one bullet can go through. */
  penetration: number;
  pellets: number;
  distance: number;
  /** Shotgun cone (pellets roll their own spread inside it). */
  cone: number;
  shell: ShellKind;
  /** The shell leaves later, announced by the game's Brass message (bolt action and pump). */
  lateShell: boolean;
}

const W = (ammo: string, penetration: number, shell: ShellKind, more: Partial<WeaponShot> = {}): WeaponShot =>
  ({ ammo, penetration, pellets: 1, distance: 8192, cone: 0, shell, lateShell: false, ...more });

/** Weapon (ShotEvent.weapon) -> what its event script fires. */
export const WEAPON_SHOTS: Record<string, WeaponShot> = {
  ak47: W('762', 2, 'rifle'), m4a1: W('556', 2, 'rifle'), aug: W('556', 2, 'rifle'), sg552: W('556', 2, 'rifle'),
  famas: W('556', 2, 'rifle'), galil: W('556', 2, 'rifle'), m249: W('556', 2, 'rifle'), sg550: W('556', 2, 'rifle'),
  g3sg1: W('762', 3, 'rifle'),
  scout: W('762', 3, 'big', { lateShell: true }), awp: W('338', 3, 'big', { lateShell: true }),
  deagle: W('50ae', 2, 'pistol'), usp: W('45acp', 1, 'pistol'), glock18: W('9mm', 1, 'pistol'), p228: W('357sig', 1, 'pistol'),
  fiveseven: W('57', 1, 'pistol'), elite: W('9mm', 1, 'pistol'),
  mp5navy: W('9mm', 1, 'pistol'), tmp: W('9mm', 1, 'pistol'), mac10: W('45acp', 1, 'pistol'), ump45: W('45acp', 1, 'pistol'),
  p90: W('57', 1, 'rifle'),
  m3: W('buckshot', 1, 'shotgun', { pellets: 9, distance: 3000, cone: 0.0675, lateShell: true }),
  xm1014: W('buckshot', 1, 'shotgun', { pellets: 6, distance: 3048, cone: 0.0725 }),
};

export interface BulletTrace {
  fraction: number;
  endPos: Vec3;
  normal: Vec3 | null;
  /** What stopped the bullet: the world, a brush entity (door, crate, glass) or a player. */
  kind: 'world' | 'brush' | 'player';
  /** Brush model number (0 = world). */
  model: number;
  /** Entity index of a brush entity, slot of a player. */
  ent: number;
  /** Texture hit (lower case), "" when unknown. */
  texture: string;
  /** Render mode of a brush entity (0 for the world). */
  renderMode: number;
  classname: string;
  /** Brush entity hits: the point and the normal in the entity's own space (its decal moves with it). */
  localPos?: Vec3;
  localNormal?: Vec3;
}

export interface BulletImpact {
  pos: Vec3;
  normal: Vec3;
  /** Direction the bullet travelled. */
  dir: Vec3;
  model: number;
  ent: number;
  /** Texture type letter of materials.txt ('C' concrete, 'M' metal, 'W' wood, ...). */
  texType: string;
  /** Wall puff colour, 0..255. */
  puff: [number, number, number];
  sparks: boolean;
  /** Decal texture name. */
  decal: string;
  /** The far side of a wall the bullet went through. */
  exit: boolean;
  /** Brush entity hits: position and normal in the entity's own space. */
  localPos?: Vec3;
  localNormal?: Vec3;
}

export interface BulletPath {
  /** Start and end of the first stretch (to the first thing hit), for the tracer. */
  start: Vec3;
  end: Vec3;
  impacts: BulletImpact[];
  /** The first player in the bullet's way (his box), if any. */
  player?: { slot: number; pos: Vec3 };
}

export interface BulletWorld {
  /** Nearest hit on the line, null when nothing is hit. The shooter is never hit. */
  trace(start: Vec3, end: Vec3): BulletTrace | null;
  /** Whether a point is inside the world's solid. */
  solid(p: Vec3): boolean;
  /** Texture type letter of a texture name. */
  textureType(name: string): string;
}

/** Small deterministic hash -> [0, 1). */
export function hashRand(seed: number, k: number): number {
  let h = (seed * 374761393 + k * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function along(p: Vec3, d: Vec3, k: number): Vec3 {
  return [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k];
}

/** EV_HLDM_DamageDecal: glass breaks, see-through brushes get the bulletproof mark, the rest a hole. */
function damageDecal(tr: BulletTrace, texType: string, seed: number): string {
  if (tr.kind === 'brush' && tr.classname === 'func_breakable' && texType === 'Y') return `{break${1 + Math.floor(hashRand(seed, 91) * 3)}`;
  if (tr.kind === 'brush' && tr.renderMode !== 0) return '{bproof1';
  return `{shot${1 + Math.floor(hashRand(seed, 92) * 5)}`;
}

/**
 * The bullets of one shot. `eye` = the shooter's eye, `angles` = view angles (punch added here),
 * `seed` any number that is the same every time for this shot.
 */
export function fireBullets(
  world: BulletWorld, weapon: string, eye: Vec3, angles: Vec3, punch: [number, number] | undefined,
  spread: [number, number] | undefined, seed: number,
): BulletPath[] {
  const w = WEAPON_SHOTS[weapon];
  if (!w) return [];
  const ammo = AMMO[w.ammo];
  const { forward, right, up } = angleVectors([angles[0] + (punch?.[0] ?? 0), angles[1] + (punch?.[1] ?? 0), angles[2]]);
  const out: BulletPath[] = [];
  for (let p = 0; p < w.pellets; p++) {
    let sx = spread?.[0] ?? 0, sy = spread?.[1] ?? 0;
    if (w.ammo === 'buckshot') {
      // pellets: two uniform rolls per axis, inside the unit circle, times the cone
      let x = 0, y = 0;
      for (let tries = 0; tries < 16; tries++) {
        x = hashRand(seed, p * 64 + tries * 4) + hashRand(seed, p * 64 + tries * 4 + 1) - 1;
        y = hashRand(seed, p * 64 + tries * 4 + 2) + hashRand(seed, p * 64 + tries * 4 + 3) - 1;
        if (x * x + y * y <= 1) break;
      }
      sx = x * w.cone;
      sy = y * w.cone;
    }
    const raw: Vec3 = [
      forward[0] + sx * right[0] + sy * up[0],
      forward[1] + sx * right[1] + sy * up[1],
      forward[2] + sx * right[2] + sy * up[2],
    ];
    const len = Math.hypot(raw[0], raw[1], raw[2]) || 1;
    const dir: Vec3 = [raw[0] / len, raw[1] / len, raw[2] / len];
    const path: BulletPath = { start: eye, end: along(eye, dir, w.distance), impacts: [] };
    let src = eye;
    let dist = w.distance;
    let left = w.penetration;
    let power = ammo.power;
    for (let step = 0; step < 8 && left > 0; step++) {
      const end = along(src, dir, dist);
      const tr = world.trace(src, end);
      const stop = tr ? tr.endPos : end;
      if (step === 0) path.end = stop;
      const travelled = (tr ? tr.fraction : 1) * dist;
      if (travelled === 0 && tr) break;
      if (travelled > ammo.reach) left = 0; else left--;
      if (!tr) break;
      let puff: [number, number, number] = [40, 40, 40];
      let sparks = true;
      let texType = 'C';
      if (tr.kind === 'player' && !path.player) path.player = { slot: tr.ent, pos: tr.endPos };
      if (tr.kind !== 'player') {
        texType = world.textureType(tr.texture);
        switch (texType) {
          case 'M': power *= 0.15; break;
          case 'C': puff = [65, 65, 65]; power *= 0.25; break;
          case 'G': case 'V': power *= 0.5; break;
          case 'T': power *= 0.65; break;
          case 'P': power *= 0.4; break;
          case 'W': sparks = false; puff = [75, 42, 15]; break;
          default: break;
        }
        const sky = tr.texture.startsWith('sky');
        if (tr.normal && !sky) {
          path.impacts.push({
            pos: tr.endPos, normal: tr.normal, dir, model: tr.model, ent: tr.ent, texType, puff, sparks,
            decal: damageDecal(tr, texType, seed + p * 7 + step), exit: false,
            localPos: tr.localPos, localNormal: tr.localNormal,
          });
        }
        if (sky) break;
      }
      // go on from inside (or behind) what was hit, with half the range left
      const next = along(tr.endPos, dir, power);
      dist = (dist - travelled) * 0.5;
      if (left > 0 && tr.kind === 'world' && power > 0 && !world.solid(next)) {
        // came out the other side: mark the exit
        const back = world.trace(next, along(tr.endPos, dir, 0.5));
        if (back && back.kind === 'world' && back.normal && back.fraction > 0) {
          const type = world.textureType(back.texture);
          path.impacts.push({
            pos: back.endPos, normal: back.normal, dir, model: 0, ent: 0, texType: type, puff, sparks: sparks && type !== 'W',
            decal: `{shot${1 + Math.floor(hashRand(seed + p * 7 + step, 93) * 5)}`, exit: true,
          });
        }
      }
      src = next;
    }
    out.push(path);
  }
  return out;
}

/**
 * sound/materials.txt: "<type letter> <texture name>" lines. Lookup as the game does it: a leading
 * "-N" / "+N" and one of { ! ~ space are dropped, 12 characters compared, concrete when unlisted.
 */
export class TextureTypes {
  private types = new Map<string, string>();

  constructor(text: string | null) {
    if (!text) return;
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z])\s+(\S+)/.exec(line);
      if (!m || line.trim().startsWith('//')) continue;
      const key = m[2].slice(0, 12).toLowerCase();
      if (!this.types.has(key)) this.types.set(key, m[1].toUpperCase());
    }
  }

  type(texture: string): string {
    let n = texture;
    if (n[0] === '-' || n[0] === '+') n = n.slice(2);
    if (n[0] === '{' || n[0] === '!' || n[0] === '~' || n[0] === ' ') n = n.slice(1);
    return this.types.get(n.slice(0, 12).toLowerCase()) ?? 'C';
  }
}
