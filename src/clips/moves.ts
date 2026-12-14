// Ready-made camera moves: cameras that need no keys.
//
//   - orbit: the camera circles a player at a set distance and height and looks at the player's
//     head all the way round. It starts at an angle counted from behind the player (the way the
//     player faces when the effect starts) and turns a set number of degrees over the effect's
//     span, at an even speed;
//   - follow: the camera stays a set distance behind and above a player and looks the way the
//     player looks, a little over the head. Quick flicks of the player do not whip it round: its
//     direction is the player's yaw averaged over the last half second (smoothYaw).
//
// Both go with the player: the place is worked out from where the player's head is at that demo
// time. Both stay out of walls: a line is traced from the head to the place the camera wants, and
// when it hits the map the camera stops a little in front of what it hit (pullIn).
//
// The push in on a kill is not a camera of its own: it is a set of field of view keys around the
// kill (pushInKeys) for an ordinary field of view effect.
//
// Everything here is a pure function of demo time: no clock and nothing kept from one frame to
// the next, so the preview can scrub, the exporter can render frames in any order, and both get
// the same camera. What the maths needs to know about the demo and the map comes in as a
// MoveWorld (the real one is moveWorld in src/render/camera.ts). No DOM and no Three.js: it runs
// in Node.
import type { Vec3 } from '../contract/types.ts';
import type { CameraMode, CameraMove } from '../highlights/types.ts';
import { FOV_NORMAL, type PathKey, type PathPose } from './campath.ts';

/** What a move asks about the demo and the map, for any demo time and in any order. */
export interface MoveWorld {
  /** Where a player's head is (the eye point; the body once the player is dead), null when the
   *  demo knows nothing of the player. */
  headAt(slot: number, time: number): Vec3 | null;
  /** The way a player looks, as degrees of yaw; null when the demo knows nothing of the player. */
  yawAt(slot: number, time: number): number | null;
  /** How much of the line from `from` to `to` is free before it hits the map: 1 = all of it. */
  trace(from: Vec3, to: Vec3): number;
}

export type MoveMode = 'orbit' | 'follow';

/** A move with every setting filled in, as the maths uses it. */
export interface MoveSpec extends Required<CameraMove> {
  mode: MoveMode;
  /** The player the camera is on. */
  slot: number;
  /** The effect's demo span: an orbit turns over it. */
  start: number;
  end: number;
}

/** The settings a new move starts with. */
export const MOVE_DEFAULTS: Record<MoveMode, Required<CameraMove>> = {
  orbit: { distance: 110, height: 20, startAngle: 0, turn: 180 },
  follow: { distance: 90, height: 24, startAngle: 0, turn: 0 },
};

/** How far the settings go. */
export const MOVE_LIMITS = {
  distance: { min: 24, max: 400 },
  height: { min: -32, max: 200 },
  /** Degrees an orbit turns, either way. */
  turn: 720,
};

/** Units the camera stops in front of a wall. */
export const WALL_GAP = 8;
/** The follow camera looks at a point this many units above the player's head, so what is in
 *  front of the player shows over it. */
export const FOLLOW_LOOK_OVER = 10;
/** The follow camera's direction: the player's yaw averaged over this many seconds before the
 *  frame, read at `steps` + 1 moments. */
export const FOLLOW_SMOOTH = { window: 0.5, steps: 64 };
/** A move turned into a camera path gets a key about this often (seconds), and at least one for
 *  every `BAKE_TURN` degrees an orbit turns, so the path goes the same way round. */
export const BAKE_STEP = 0.4;
export const BAKE_TURN = 90;
/** Push in on a kill: the field of view goes from normal `lead` seconds before the kill to `fov`
 *  at the kill, and is back to normal `tail` seconds after it. */
export const PUSH_IN = { lead: 1.5, tail: 0.6, fov: 60 };
/** Keys of a push in are at least this far apart (seconds). */
const PUSH_MIN_GAP = 0.05;

const DEG = Math.PI / 180;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** An angle in degrees brought into -180..180. */
export function wrap180(a: number): number {
  const r = ((a + 180) % 360 + 360) % 360 - 180;
  return r === -180 ? 180 : r;
}

export function isMoveMode(mode: unknown): mode is MoveMode {
  return mode === 'orbit' || mode === 'follow';
}

/** The settings of a move, whatever was saved: missing or bad ones are the defaults, the rest are
 *  kept inside their limits. */
export function moveSettings(mode: MoveMode, move?: Partial<CameraMove> | null): Required<CameraMove> {
  const d = MOVE_DEFAULTS[mode], L = MOVE_LIMITS;
  const m = move && typeof move === 'object' ? move : {};
  return {
    distance: clamp(finite(m.distance) ? m.distance : d.distance, L.distance.min, L.distance.max),
    height: clamp(finite(m.height) ? m.height : d.height, L.height.min, L.height.max),
    startAngle: finite(m.startAngle) ? wrap180(m.startAngle) : d.startAngle,
    turn: clamp(finite(m.turn) ? m.turn : d.turn, -L.turn, L.turn),
  };
}

/** The move of a camera effect, or null when the effect is not an orbit or a follow camera. */
export function moveSpec(e: { mode: CameraMode; slot: number; start: number; end: number; move?: CameraMove }): MoveSpec | null {
  if (!isMoveMode(e.mode) || !finite(e.slot) || e.slot <= 0 || !finite(e.start) || !finite(e.end)) return null;
  return { mode: e.mode, slot: e.slot, start: e.start, end: e.end, ...moveSettings(e.mode, e.move) };
}

/**
 * The place of a camera that wants to be at `want` and must see `head`: `want` itself when the
 * line between them is free, else WALL_GAP units in front of what the line hits (at the head when
 * the wall is nearer than that).
 */
export function pullIn(head: Vec3, want: Vec3, trace: MoveWorld['trace']): Vec3 {
  const d: Vec3 = [want[0] - head[0], want[1] - head[1], want[2] - head[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len > 1e-6)) return [...want];
  const free = trace(head, want);
  if (!(free < 1)) return [...want];
  const keep = Math.max(0, Math.max(0, free) * len - WALL_GAP) / len;
  return [head[0] + d[0] * keep, head[1] + d[1] * keep, head[2] + d[2] * keep];
}

/** Degrees an orbit has turned from behind the player at demo time t: its starting angle at the
 *  start of its span, starting angle plus its turn at the end, even in between. */
export function orbitAngle(m: Pick<MoveSpec, 'start' | 'end' | 'startAngle' | 'turn'>, t: number): number {
  const span = m.end - m.start;
  const k = span > 1e-9 ? clamp((t - m.start) / span, 0, 1) : 0;
  return m.startAngle + m.turn * k;
}

/**
 * The orbit camera at demo time t. Angle 0 is behind the player as the player faces when the
 * effect starts, 90 at the player's right, 180 in front; a positive turn goes counter-clockwise
 * seen from above. The camera is `distance` units from the head measured along the ground and
 * `height` units above it, and looks at the head.
 */
export function orbitPose(world: MoveWorld, m: MoveSpec, t: number): PathPose | null {
  const head = world.headAt(m.slot, t);
  if (!head) return null;
  const facing = world.yawAt(m.slot, m.start) ?? world.yawAt(m.slot, t) ?? 0;
  const around = facing + 180 + orbitAngle(m, t);
  const r = around * DEG;
  const want: Vec3 = [head[0] + Math.cos(r) * m.distance, head[1] + Math.sin(r) * m.distance, head[2] + m.height];
  // pulled in, the camera is still on the line to the head: the direction stays
  const origin = pullIn(head, want, world.trace);
  return { origin, angles: [Math.atan2(m.height, m.distance) / DEG, wrap180(around + 180), 0], fov: FOV_NORMAL };
}

/**
 * A player's yaw at demo time t with quick turns smoothed out: the average of the yaw over the
 * FOLLOW_SMOOTH.window seconds before t, the middle of that window counting most and both of its
 * ends least, so a flick starts the camera turning gently and it comes to rest as gently half a
 * second later. The yaw is read at fixed steps back from t and nothing is kept between calls:
 * the answer for a time is the same whatever was asked before it.
 */
export function smoothYaw(world: MoveWorld, slot: number, t: number): number | null {
  const now = world.yawAt(slot, t);
  if (now === null || !finite(now)) return null;
  const { window, steps } = FOLLOW_SMOOTH;
  let sum = 0, weights = 0;
  // the yaw at each step back, counted from `now` without the jump at +-180
  let prev = now, off = 0;
  for (let k = 0; k <= steps; k++) {
    const y = k === 0 ? now : world.yawAt(slot, t - (k * window) / steps);
    if (y === null || !finite(y)) break;
    off += wrap180(y - prev);
    prev = y;
    const w = Math.sin((Math.PI * (k + 0.5)) / (steps + 1)) ** 2;
    sum += w * off;
    weights += w;
  }
  return wrap180(now + sum / weights);
}

/**
 * The follow camera at demo time t: `distance` units behind the player's head along the smoothed
 * yaw and `height` units above it, looking along that yaw at a point FOLLOW_LOOK_OVER units above
 * the head.
 */
export function followPose(world: MoveWorld, m: MoveSpec, t: number): PathPose | null {
  const head = world.headAt(m.slot, t);
  const yaw = head ? smoothYaw(world, m.slot, t) : null;
  if (!head || yaw === null) return null;
  const r = yaw * DEG;
  const want: Vec3 = [head[0] - Math.cos(r) * m.distance, head[1] - Math.sin(r) * m.distance, head[2] + m.height];
  const origin = pullIn(head, want, world.trace);
  return { origin, angles: [Math.atan2(m.height - FOLLOW_LOOK_OVER, m.distance) / DEG, yaw, 0], fov: FOV_NORMAL };
}

/** The camera of a move at demo time t, null when the demo knows nothing of its player. */
export function movePose(world: MoveWorld, m: MoveSpec, t: number): PathPose | null {
  return m.mode === 'orbit' ? orbitPose(world, m, t) : followPose(world, m, t);
}

/** The demo times a move gets a key at when it is turned into a camera path: its start, its end,
 *  and evenly between them (see BAKE_STEP). */
export function bakeTimes(m: Pick<MoveSpec, 'mode' | 'start' | 'end' | 'turn'>): number[] {
  const span = m.end - m.start;
  if (!(span > 1e-6)) return [m.start];
  const byTime = Math.ceil(span / BAKE_STEP - 1e-9);
  const byTurn = m.mode === 'orbit' ? Math.ceil(Math.abs(m.turn) / BAKE_TURN - 1e-9) : 0;
  const n = Math.max(1, byTime, byTurn);
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(i === n ? m.end : m.start + (span * i) / n);
  return out;
}

/** A move as the keys of a camera path: where the move's camera is at each of bakeTimes. */
export function bakeMove(world: MoveWorld, m: MoveSpec): PathKey[] {
  const out: PathKey[] = [];
  for (const time of bakeTimes(m)) {
    const pose = movePose(world, m, time);
    if (pose) out.push({ time, ...pose });
  }
  return out;
}

/**
 * The field of view keys of a push in on a kill at demo time `kill`, inside [from, to] (the item):
 * normal PUSH_IN.lead seconds before the kill, PUSH_IN.fov at the kill, normal again PUSH_IN.tail
 * seconds after it. A kill too near an edge of the item loses the key on that side.
 */
export function pushInKeys(kill: number, from: number, to: number): { time: number; fov: number }[] {
  const at = clamp(kill, from, Math.max(from, to));
  const before = Math.max(from, at - PUSH_IN.lead), after = Math.min(to, at + PUSH_IN.tail);
  const keys = [{ time: at, fov: PUSH_IN.fov }];
  if (at - before >= PUSH_MIN_GAP) keys.unshift({ time: before, fov: FOV_NORMAL });
  if (after - at >= PUSH_MIN_GAP) keys.push({ time: after, fov: FOV_NORMAL });
  return keys;
}
