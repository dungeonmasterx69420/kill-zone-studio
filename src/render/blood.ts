// The blood of a hit as the engine draws it (R_BloodSprite, the answer to the server's
// TE_BLOODSPRITE): one spray sprite that plays through in a quarter second, and drops that fly
// out from the hit.
//
// The numbers are the engine's own, read from hw.dll:
//   - one roll of 1 to 3 is added to the palette colour that was sent; the spray takes that
//     entry and the drops the entry before it, so the spray is one step brighter than the drops;
//   - drops: the sent size plus two rolls of 1 to 8 of them. Each starts at the hit, flies
//     sideways at -96 to 95 units a second on both axes and up at -32 to 95, falls at half
//     gravity, is size / 25 to size / 15 large, shows one picture (1 to 8) of the drop sprite and
//     lives 1 to 2 seconds;
//   - a drop loses all its speed where it touches the world: on a floor it stays, at a wall or a
//     ceiling it drops straight down from there to the floor.
// Both sprites always face the camera the same way up (their type has no roll).
//
// Everything is a pure function of the event's number, so a drop is at the same place whenever
// and in whatever order frames are drawn.
import type { Vec3 } from '../contract/types.ts';
import { hashRand as rand } from './bullets.ts';

/** Half of sv_gravity 800 (FTENT_SLOWGRAVITY), as the fall distance per second squared. */
const HALF_FALL = 200;
/** A surface this level is a floor: the drop stays on it. */
const FLOOR_NORMAL_Z = 0.9;
/** The flight is followed in steps of this many seconds until the world is in the way. */
const STEP = 0.05;

export interface BloodDrop {
  p0: Vec3;
  v0: Vec3;
  /** When it first touches the world (Infinity: never in its life) and where. */
  hit: number;
  at: Vec3;
  /** It touched a wall or a ceiling and falls from `at`; `land` is when it reaches the floor at `rest`. */
  falls: boolean;
  land: number;
  rest: Vec3;
  /** Seconds it lives. */
  die: number;
  scale: number;
  /** Picture of the drop sprite. */
  frame: number;
}

/** What the drops need from the map: a line trace (GoldSrcMap.traceLine). */
export interface BloodTracer {
  traceLine(start: Vec3, end: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null };
}

/** Palette entries of the spray and of the drops for the colour the server sent. */
export function bloodColours(sent: number, id: number): { spray: number; drops: number } {
  const roll = 1 + Math.floor(rand(id, 3) * 3);
  return { spray: sent + roll, drops: sent + roll - 1 };
}

/** Size of the spray sprite: size / 35 to size / 25. */
export function sprayScale(size: number, id: number): number {
  return size / 35 + rand(id, 1) * (size / 25 - size / 35);
}

/** How many drops a hit of this size throws: the size plus two rolls of 1 to 8. */
export function dropCount(size: number, id: number): number {
  return Math.max(0, Math.floor(size + 1 + Math.floor(rand(id, 4) * 8) + 1 + Math.floor(rand(id, 5) * 8)));
}

/** The drops of one hit. `frames` is how many pictures the drop sprite has. */
export function bloodDrops(id: number, origin: Vec3, size: number, frames: number, map: BloodTracer | null): BloodDrop[] {
  const out: BloodDrop[] = [];
  const n = dropCount(size, id);
  for (let k = 0; k < n; k++) {
    const s = 10 + k * 8;
    const v0: Vec3 = [-96 + rand(id, s) * 191, -96 + rand(id, s + 1) * 191, -32 + rand(id, s + 2) * 127];
    const die = 1 + rand(id, s + 3);
    const scale = size / 25 + rand(id, s + 4) * (size / 15 - size / 25);
    let frame = 1 + Math.floor(rand(id, s + 5) * Math.max(1, frames - 1));
    if (frame > 8 || frame > frames - 1) frame = Math.max(0, frames - 1);
    const d: BloodDrop = { p0: origin, v0, hit: Infinity, at: origin, falls: false, land: Infinity, rest: origin, die, scale, frame };
    if (map) settle(d, map);
    out.push(d);
  }
  return out;
}

function flight(d: BloodDrop, t: number): Vec3 {
  return [d.p0[0] + d.v0[0] * t, d.p0[1] + d.v0[1] * t, d.p0[2] + d.v0[2] * t - HALF_FALL * t * t];
}

/** Follow the drop until it lies still: where it first touches the world, and the fall after a wall. */
function settle(d: BloodDrop, map: BloodTracer): void {
  let prev = d.p0;
  for (let t = STEP; t < d.die + STEP; t += STEP) {
    const cur = flight(d, t);
    const tr = map.traceLine(prev, cur);
    if (tr.fraction < 1) {
      d.hit = t - STEP + STEP * tr.fraction;
      d.at = tr.endPos;
      const n = tr.normal;
      if (n && n[2] <= FLOOR_NORMAL_Z) {
        // a wall or a ceiling: straight down from just off it
        const from: Vec3 = [tr.endPos[0] + n[0] * 0.25, tr.endPos[1] + n[1] * 0.25, tr.endPos[2] + n[2] * 0.25];
        const left = d.die - d.hit;
        const depth = HALF_FALL * left * left;
        const down = map.traceLine(from, [from[0], from[1], from[2] - depth]);
        d.falls = true;
        d.at = from;
        if (down.fraction < 1) {
          d.land = d.hit + Math.sqrt((depth * down.fraction) / HALF_FALL);
          d.rest = down.endPos;
        }
      }
      return;
    }
    prev = cur;
  }
}

/** Where a drop is `age` seconds after the hit, or null once it is gone. */
export function dropAt(d: BloodDrop, age: number): Vec3 | null {
  if (age < 0 || age >= d.die) return null;
  if (age < d.hit) return flight(d, age);
  if (!d.falls) return d.at;
  if (age >= d.land) return d.rest;
  const t = age - d.hit;
  return [d.at[0], d.at[1], d.at[2] - HALF_FALL * t * t];
}
