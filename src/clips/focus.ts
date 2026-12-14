// Depth of field: where the focus is at a demo time, and the lens the picture is drawn through.
//
// A focus effect is a list of keys, each a demo time with what is in focus (a player's head, or a
// fixed distance in front of the camera) and a strength. At a key's time the focus is exactly on
// that key's target. Between two keys it is pulled from one target to the other, starting and
// ending at rest, and both targets are read at the frame's own time, so a pull between two moving
// players ends on the second one wherever that player is by then. Two keys on the same player keep
// the focus on that player all the way. The strength is eased through the keys like a field of
// view (a monotone cubic, at rest at both ends). One key holds for the whole effect.
//
// The pull is even in 1 / distance, as on a real lens: things between the two targets come into
// focus and leave it at an even pace, and a pull from very near to very far does not spend most
// of its time in the distance.
//
// The lens: a sample of a frame (src/clips/blur.ts) is drawn from a point on a disc around the
// camera, with the picture sheared so that what is at the focus distance does not move. Averaged
// over the disc, a thing at the focus distance is sharp and a thing at depth z is spread over a
// circle of radius  lens * |1/z - 1/focus|  (as a slope: times the focal length it is pixels).
// The disc's radius is set so that things far behind the focus blur by a set share of the picture
// height at full strength, whatever the focus distance and the field of view, and it is never
// wider than LENS_MAX. The limit is what keeps the picture readable: a lens much wider than a
// player's body would see round the player, and a player in front of the focus would fade to
// nothing instead of going soft. With the focus far away the background therefore blurs less
// than with a near focus, as with a real camera. Next to a wall the disc is cut back so that no
// sample looks from inside it.
//
// Pure functions of demo time, no DOM and no Three.js: it runs in Node, and the preview and the
// export get the same focus.
import type { Vec3 } from '../contract/types.ts';
import { hermite, restSlopes, stepAt } from './campath.ts';

/** A focus key as the maths needs it (FocusKey in src/highlights/types.ts has an id as well). */
export interface FocusKeyLike { time: number; slot: number; distance: number; strength: number }

/** Limits of a key's fixed distance, and of any focus distance (units). */
export const FOCUS_MIN = 24;
export const FOCUS_MAX = 8000;
/** What a new focus key starts with. */
export const FOCUS_DEFAULTS = { distance: 400, strength: 0.5 };
/** At full strength, things far behind the focus are spread over a circle with this radius, as a
 *  share of the picture's height. */
export const FOCUS_BLUR_FAR = 0.02;
/** The widest the lens disc gets (its radius in units). A player is 32 units wide: with a lens
 *  of a quarter of that, a player out of focus is spread by at most a quarter of their own width
 *  at any distance, so they go soft but keep their shape. */
export const LENS_MAX = 8;
/** Units a sample's camera stays away from a wall. */
export const LENS_WALL_GAP = 5;

const DEG = Math.PI / 180;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function clampFocusDistance(d: unknown): number {
  return finite(d) ? clamp(d, FOCUS_MIN, FOCUS_MAX) : FOCUS_DEFAULTS.distance;
}

export function clampStrength(s: unknown): number {
  return finite(s) ? clamp(s, 0, 1) : 0;
}

// ---------------------------------------------------------------- the focus over time

/** One thing the focus is on, and its share while the focus is pulled between two. */
export interface FocusAim {
  /** The player in focus; 0 = the fixed distance. */
  slot: number;
  /** Units in front of the camera: the focus without a player, and where the demo knows nothing
   *  of the player. */
  distance: number;
  /** 0..1; the weights of a state add up to 1. */
  weight: number;
}

/** The focus at one moment, before the players are looked up in the demo. */
export interface FocusState {
  strength: number;
  /** One aim, or two during a pull (the one the focus leaves first). */
  aims: FocusAim[];
}

export interface FocusCurve {
  /** Demo times of the first and the last key. */
  start: number;
  end: number;
  /** The focus at demo time t (before the first key: the first key; after the last: the last). */
  at(t: number): FocusState;
}

/** The keys that can be used, in time order; of two keys at the same time the first is kept. */
export function usableFocusKeys<K extends FocusKeyLike>(keys: readonly K[] | null | undefined): K[] {
  const ok = (keys ?? []).filter((k) => k && finite(k.time) && finite(k.slot) && finite(k.distance) && finite(k.strength));
  const sorted = [...ok].sort((a, b) => a.time - b.time);
  return sorted.filter((k, i) => i === 0 || k.time - sorted[i - 1].time > 1e-6);
}

const aimOf = (k: FocusKeyLike, weight: number): FocusAim => ({
  slot: k.slot > 0 ? Math.round(k.slot) : 0, distance: clampFocusDistance(k.distance), weight,
});

/** Two keys aim at the same thing: the same player, or the same fixed distance. */
function sameAim(a: FocusKeyLike, b: FocusKeyLike): boolean {
  if (a.slot > 0 || b.slot > 0) return Math.round(a.slot) === Math.round(b.slot);
  return clampFocusDistance(a.distance) === clampFocusDistance(b.distance);
}

/** The focus through `keys`, or null when there is no usable key. */
export function makeFocusCurve(keysIn: readonly FocusKeyLike[] | null | undefined): FocusCurve | null {
  const keys = usableFocusKeys(keysIn);
  if (!keys.length) return null;
  const n = keys.length;
  const times = keys.map((k) => k.time);
  const strengths = keys.map((k) => clampStrength(k.strength));
  const hold = (i: number): FocusState => ({ strength: strengths[i], aims: [aimOf(keys[i], 1)] });
  if (n === 1) return { start: times[0], end: times[0], at: () => hold(0) };
  const slopes = restSlopes(times, strengths);
  return {
    start: times[0],
    end: times[n - 1],
    at: (t) => {
      if (!(t > times[0])) return hold(0);
      if (t >= times[n - 1]) return hold(n - 1);
      const i = stepAt(times, t);
      const h = times[i + 1] - times[i];
      const f = (t - times[i]) / h;
      const strength = clamp(hermite(strengths[i], strengths[i + 1], slopes[i], slopes[i + 1], h, f), 0, 1);
      if (sameAim(keys[i], keys[i + 1])) return { strength, aims: [aimOf(keys[i], 1)] };
      // from one target to the next, at rest on both
      const w = f * f * (3 - 2 * f);
      return { strength, aims: [aimOf(keys[i], 1 - w), aimOf(keys[i + 1], w)] };
    },
  };
}

// ---------------------------------------------------------------- the focus of one frame

/** One aim with its player looked up: the place of the head, or null for a fixed distance. */
export interface FocusTarget {
  weight: number;
  point: Vec3 | null;
  distance: number;
}

/** What the viewer needs to draw a frame with depth of field. */
export interface FocusSpec {
  /** 0..1 */
  strength: number;
  targets: FocusTarget[];
}

/** A focus state with its players looked up through `headAt` (null from it: the fixed distance). */
export function resolveFocus(state: FocusState, headAt: (slot: number) => Vec3 | null): FocusSpec {
  return {
    strength: state.strength,
    targets: state.aims.map((a) => ({ weight: a.weight, point: a.slot > 0 ? headAt(a.slot) : null, distance: a.distance })),
  };
}

/**
 * The focus distance of a frame: how far in front of the camera (along the way it looks, so the
 * plane of focus goes through the target wherever it is in the picture) the sharp plane is.
 * `forward` is the unit vector the camera looks along. Targets are mixed in 1 / distance.
 */
export function focusDepth(spec: FocusSpec, origin: Vec3, forward: Vec3): number {
  let inv = 0, total = 0;
  for (const t of spec.targets) {
    if (!(t.weight > 0)) continue;
    const p = t.point;
    const d = p ? (p[0] - origin[0]) * forward[0] + (p[1] - origin[1]) * forward[1] + (p[2] - origin[2]) * forward[2] : t.distance;
    inv += t.weight / clamp(finite(d) ? d : t.distance, FOCUS_MIN, FOCUS_MAX);
    total += t.weight;
  }
  return total > 0 ? clamp(total / inv, FOCUS_MIN, FOCUS_MAX) : FOCUS_DEFAULTS.distance;
}

// ---------------------------------------------------------------- the lens

/**
 * Radius of the lens disc in units for a strength, a focus distance and the picture's vertical
 * field of view (degrees): wide enough to blur far things by FOCUS_BLUR_FAR of the picture height
 * at full strength, but never wider than LENS_MAX.
 */
export function lensRadius(strength: number, depth: number, fovY: number): number {
  const wanted = FOCUS_BLUR_FAR * 2 * Math.tan((fovY * DEG) / 2) * depth;
  return clampStrength(strength) * Math.min(LENS_MAX, wanted);
}

/**
 * Radius of the circle a point at depth `z` is spread over, as a share of the picture height, for
 * a lens of `radius` units focused at `depth`.
 */
export function blurCircle(radius: number, depth: number, z: number, fovY: number): number {
  return (radius * Math.abs(1 / z - 1 / depth)) / (2 * Math.tan((fovY * DEG) / 2));
}

/** How one sample's camera is moved and its picture sheared. */
export interface LensShift {
  /** Units the camera moves to its right and up. */
  right: number;
  up: number;
  /** The shear that keeps the focus plane in place: the slopes offset / focus distance. With a
   *  projection matrix P (camera looking down -z), P[0][2] loses P[0][0] * slopeX and P[1][2]
   *  loses P[1][1] * slopeY. */
  slopeX: number;
  slopeY: number;
}

/**
 * The shift of the sample at `lens` (a point of the unit disc) for a lens of `radius` units
 * focused at `depth`. `room` (0..1, default 1) is how much of the way to that point is free of
 * walls (lensRoom): the camera only goes that far.
 */
export function lensShift(lens: readonly [number, number], radius: number, depth: number, room = 1): LensShift {
  const k = radius * clamp(room, 0, 1);
  const right = lens[0] * k, up = lens[1] * k;
  return { right, up, slopeX: right / depth, slopeY: up / depth };
}

/**
 * How much of a move of `length` units the camera may make. `free` (0..1) is the share of the
 * line from the camera to LENS_WALL_GAP past the place it wants that is clear of the map: with
 * all of it clear the camera goes the whole way, else it stops LENS_WALL_GAP in front of what was
 * hit.
 */
export function lensRoom(length: number, free: number): number {
  if (!(length > 0) || free >= 1) return 1;
  return clamp((Math.max(0, free) * (length + LENS_WALL_GAP) - LENS_WALL_GAP) / length, 0, 1);
}
