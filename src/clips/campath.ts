// Camera paths and field of view keys: where the camera is at a demo time.
//
// A path is a list of keys, each a demo time with a place, a direction (GoldSrc angles) and a
// field of view. The camera is at key i exactly at that key's time. Between keys:
//
//   - the place runs along a centripetal Catmull-Rom curve through the keys' places (that kind
//     never loops or overshoots between keys that are unevenly spaced). How far along the curve
//     the camera is comes from a smooth, never backwards function of time through the keys'
//     times, so the speed has no jumps at the keys, starts from rest at the first key (ease in)
//     and comes to rest at the last (ease out);
//   - the direction is a cubic quaternion curve (Kim, Kim and Shin's Hermite form) that takes the
//     shortest way from key to key, turns through the keys without a jerk and is at rest at both
//     ends;
//   - the field of view is a monotone cubic through the keys' values, also at rest at both ends,
//     so it never goes past a key's value.
//
// One key is a still camera. Everything here is a pure function of demo time: no clock, no state,
// so the preview and the export get the same camera. No DOM and no Three.js: it runs in Node.
import type { Vec3 } from '../contract/types.ts';

/** A camera key as the maths needs it (CameraKey in src/highlights/types.ts has an id as well). */
export interface PathKey { time: number; origin: Vec3; angles: Vec3; fov: number }

/** The camera at one moment. fov is the CS fov at 4:3 (90 = normal). */
export interface PathPose { origin: Vec3; angles: Vec3; fov: number }

export interface CameraPath {
  /** Demo times of the first and the last key. */
  start: number;
  end: number;
  /** The keys in use, in time order. */
  keys: PathKey[];
  /** The camera at demo time t (before the first key: the first key; after the last: the last). */
  at(t: number): PathPose;
}

export interface FovCurve {
  start: number;
  end: number;
  /** Field of view at demo time t (clamped to the keys). */
  at(t: number): number;
}

/** Limits of a field of view key (CS fov at 4:3). */
export const FOV_MIN = 10;
export const FOV_MAX = 150;
export const FOV_NORMAL = 90;

const DEG = Math.PI / 180;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const vec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(finite);

export function clampFov(fov: number): number {
  return finite(fov) ? Math.min(FOV_MAX, Math.max(FOV_MIN, fov)) : FOV_NORMAL;
}

/** The field of view that enlarges the middle of a `base` picture `amount` times. */
export function zoomToFov(amount: number, base = FOV_NORMAL): number {
  return (2 * Math.atan(Math.tan((base * DEG) / 2) / amount)) / DEG;
}

/** How many times larger the middle of the picture is at `fov` than at `base`. */
export function fovToZoom(fov: number, base = FOV_NORMAL): number {
  return Math.tan((base * DEG) / 2) / Math.tan((fov * DEG) / 2);
}

/**
 * A field of view key on top of the fov the demo has at that moment (90, or less through a scope):
 * the two enlargements multiply. A key of 90 leaves the demo's fov as it is, and a key of 45 makes
 * the picture about 2.4 times larger whether the player is scoped or not.
 */
export function combineFov(demoFov: number, keyFov: number): number {
  if (!finite(keyFov) || keyFov === FOV_NORMAL) return demoFov;
  if (!finite(demoFov) || demoFov === FOV_NORMAL) return keyFov;
  return (2 * Math.atan(Math.tan((demoFov * DEG) / 2) * Math.tan((keyFov * DEG) / 2))) / DEG;
}

// ---------------------------------------------------------------- quaternions [x, y, z, w]

type Quat = [number, number, number, number];

function qmul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function qconj(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

/** The rotation by |v| radians around v. */
function qexp(v: Vec3): Quat {
  const angle = Math.hypot(v[0], v[1], v[2]);
  if (angle < 1e-12) return [v[0] / 2, v[1] / 2, v[2] / 2, 1];
  const s = Math.sin(angle / 2) / angle;
  return [v[0] * s, v[1] * s, v[2] * s, Math.cos(angle / 2)];
}

/** The rotation vector (axis times angle, at most half a turn) of a unit quaternion. */
function qlog(qIn: Quat): Vec3 {
  // q and -q are the same rotation: the one with w >= 0 is the shortest way
  const q = qIn[3] < 0 ? [-qIn[0], -qIn[1], -qIn[2], -qIn[3]] : qIn;
  const s = Math.hypot(q[0], q[1], q[2]);
  if (s < 1e-12) return [0, 0, 0];
  const k = (2 * Math.atan2(s, q[3])) / s;
  return [q[0] * k, q[1] * k, q[2] * k];
}

/** GoldSrc angles [pitch, yaw, roll] in degrees as a quaternion: yaw around Z, then pitch around
 *  Y (positive looks down), then roll around X. */
export function quatFromAngles(a: Vec3): Quat {
  const hy = (a[1] * DEG) / 2, hp = (a[0] * DEG) / 2, hr = (a[2] * DEG) / 2;
  const qz: Quat = [0, 0, Math.sin(hy), Math.cos(hy)];
  const qy: Quat = [0, Math.sin(hp), 0, Math.cos(hp)];
  const qx: Quat = [Math.sin(hr), 0, 0, Math.cos(hr)];
  return qmul(qmul(qz, qy), qx);
}

/** The GoldSrc angles of a unit quaternion (yaw in -180..180). */
export function anglesFromQuat(q: Quat): Vec3 {
  const [x, y, z, w] = q;
  // the rotated axes: forward (X), left (Y), up (Z)
  const fx = 1 - 2 * (y * y + z * z), fy = 2 * (x * y + w * z), fz = 2 * (x * z - w * y);
  const lx = 2 * (x * y - w * z), ly = 1 - 2 * (x * x + z * z), lz = 2 * (y * z + w * x);
  const uz = 1 - 2 * (x * x + y * y);
  const pitch = Math.asin(Math.min(1, Math.max(-1, -fz))) / DEG;
  // straight up or down: yaw and roll turn around the same axis, so all of it is called yaw
  if (Math.hypot(fx, fy) < 1e-9) return [pitch, Math.atan2(-lx, ly) / DEG, 0];
  return [pitch, Math.atan2(fy, fx) / DEG, Math.atan2(lz, uz) / DEG];
}

// ---------------------------------------------------------------- curves through numbers

/**
 * Slopes of a monotone cubic through (x[i], y[i]) (Fritsch and Butland), with both ends at rest.
 * The curve never leaves the range of the two values it is between.
 */
export function restSlopes(x: number[], y: number[]): number[] {
  const n = x.length;
  const m = new Array<number>(n).fill(0);
  for (let i = 1; i + 1 < n; i++) {
    const h0 = x[i] - x[i - 1], h1 = x[i + 1] - x[i];
    const d0 = (y[i] - y[i - 1]) / h0, d1 = (y[i + 1] - y[i]) / h1;
    if (d0 * d1 <= 0) continue;
    const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0;
    m[i] = (w0 + w1) / (w0 / d0 + w1 / d1);
  }
  return m;
}

/** Cubic Hermite from y0 to y1 over a step of h, with slopes m0 and m1, at fraction f. */
export function hermite(y0: number, y1: number, m0: number, m1: number, h: number, f: number): number {
  const f2 = f * f, f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * y0 + (f3 - 2 * f2 + f) * h * m0 + (-2 * f3 + 3 * f2) * y1 + (f3 - f2) * h * m1;
}

/** Index i of the step [x[i], x[i + 1]] that holds t (x has at least two entries). */
export function stepAt(x: number[], t: number): number {
  let lo = 0, hi = x.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (x[mid] <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

// ---------------------------------------------------------------- the place: centripetal Catmull-Rom by length

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Points measured along each piece of the curve to turn a length into a place. */
const LENGTH_STEPS = 32;

interface Piece {
  p0: Vec3; p1: Vec3;
  /** Hermite tangents at both ends, per unit of the piece's own 0..1 parameter. */
  m0: Vec3; m1: Vec3;
  /** Length along the piece at parameter j / LENGTH_STEPS. */
  lengths: number[];
  length: number;
}

function piecePoint(pc: Piece, u: number): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) out[k] = hermite(pc.p0[k], pc.p1[k], pc.m0[k], pc.m1[k], 1, u);
  return out;
}

/** The place `len` units along a piece. */
function pieceAtLength(pc: Piece, len: number): Vec3 {
  if (!(pc.length > 1e-9) || len <= 0) return [...pc.p0];
  if (len >= pc.length) return [...pc.p1];
  let lo = 0, hi = LENGTH_STEPS;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pc.lengths[mid] <= len) lo = mid; else hi = mid;
  }
  const a = pc.lengths[lo], b = pc.lengths[hi];
  const u = (lo + (b > a ? (len - a) / (b - a) : 0)) / LENGTH_STEPS;
  return piecePoint(pc, u);
}

/**
 * The pieces of a centripetal Catmull-Rom curve through `pts`, one per pair of neighbours. The
 * knot step between two points is the square root of their distance. At the two ends, and next to
 * a point that repeats its neighbour, the curve leaves along the straight line to the next point.
 */
function curvePieces(pts: Vec3[]): Piece[] {
  const out: Piece[] = [];
  const step = (a: Vec3, b: Vec3): number => Math.sqrt(dist(a, b));
  for (let i = 0; i + 1 < pts.length; i++) {
    const p1 = pts[i], p2 = pts[i + 1];
    const d1 = step(p1, p2);
    const chord = sub(p2, p1);
    let m0: Vec3 = chord, m1: Vec3 = chord;
    if (d1 > 1e-6) {
      const p0 = pts[i - 1], p3 = pts[i + 2];
      const d0 = p0 ? step(p0, p1) : 0, d2 = p3 ? step(p2, p3) : 0;
      if (p0 && d0 > 1e-6) {
        const a = sub(p1, p0), b = sub(p2, p0);
        m0 = [0, 1, 2].map((k) => d1 * (a[k] / d0 - b[k] / (d0 + d1) + chord[k] / d1)) as Vec3;
      }
      if (p3 && d2 > 1e-6) {
        const a = sub(p3, p1), b = sub(p3, p2);
        m1 = [0, 1, 2].map((k) => d1 * (chord[k] / d1 - a[k] / (d1 + d2) + b[k] / d2)) as Vec3;
      }
    }
    const pc: Piece = { p0: p1, p1: p2, m0, m1, lengths: [0], length: 0 };
    let prev = p1, total = 0;
    for (let j = 1; j <= LENGTH_STEPS; j++) {
      const p = j === LENGTH_STEPS ? p2 : piecePoint(pc, j / LENGTH_STEPS);
      total += dist(prev, p);
      pc.lengths.push(total);
      prev = p;
    }
    pc.length = total;
    out.push(pc);
  }
  return out;
}

// ---------------------------------------------------------------- paths

/** The keys that can be used, in time order; of two keys at the same time the first is kept. */
export function usableKeys<K extends PathKey>(keys: readonly K[] | null | undefined): K[] {
  const ok = (keys ?? []).filter((k) => k && finite(k.time) && vec3(k.origin) && vec3(k.angles));
  const sorted = [...ok].sort((a, b) => a.time - b.time);
  return sorted.filter((k, i) => i === 0 || k.time - sorted[i - 1].time > 1e-6);
}

/** The path through `keys`, or null when there is no usable key. */
export function makePath(keysIn: readonly PathKey[] | null | undefined): CameraPath | null {
  const keys = usableKeys(keysIn);
  if (!keys.length) return null;
  const poseOf = (k: PathKey): PathPose => ({ origin: [...k.origin], angles: [...k.angles], fov: clampFov(k.fov) });
  const first = keys[0], last = keys[keys.length - 1];
  if (keys.length === 1) return { start: first.time, end: first.time, keys, at: () => poseOf(first) };

  const times = keys.map((k) => k.time);
  const n = keys.length;

  // the place: length along the curve as a function of time
  const pieces = curvePieces(keys.map((k) => k.origin));
  const along = [0];
  for (const pc of pieces) along.push(along[along.length - 1] + pc.length);
  const alongSlopes = restSlopes(times, along);

  // the direction: each key as a quaternion on the same side as the one before it, the turn from
  // each key to the next as a rotation vector, and the turning speed (radians a second, in the
  // camera's own axes) the curve has at each key
  const quats: Quat[] = [];
  for (const k of keys) {
    let q = quatFromAngles(k.angles);
    const prev = quats[quats.length - 1];
    if (prev && prev[0] * q[0] + prev[1] * q[1] + prev[2] * q[2] + prev[3] * q[3] < 0) q = [-q[0], -q[1], -q[2], -q[3]];
    quats.push(q);
  }
  const turns: Vec3[] = [];
  for (let i = 0; i + 1 < n; i++) turns.push(qlog(qmul(qconj(quats[i]), quats[i + 1])));
  const spin: Vec3[] = keys.map(() => [0, 0, 0] as Vec3);
  for (let i = 1; i + 1 < n; i++) {
    const h0 = times[i] - times[i - 1], h1 = times[i + 1] - times[i];
    const a = turns[i - 1].map((v) => v / h0), b = turns[i].map((v) => v / h1);
    // turning back at this key: come to rest in it, like the place does
    if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] <= 0) continue;
    const w = [0, 1, 2].map((k) => (h1 * a[k] + h0 * b[k]) / (h0 + h1));
    const size = Math.hypot(w[0], w[1], w[2]);
    const most = 3 * Math.min(Math.hypot(a[0], a[1], a[2]), Math.hypot(b[0], b[1], b[2]));
    const k = size > most && size > 0 ? most / size : 1;
    spin[i] = [w[0] * k, w[1] * k, w[2] * k];
  }

  const fovs = keys.map((k) => clampFov(k.fov));
  const fovSlopes = restSlopes(times, fovs);

  const at = (tIn: number): PathPose => {
    if (!(tIn > first.time)) return poseOf(first);
    if (tIn >= last.time) return poseOf(last);
    const i = stepAt(times, tIn);
    const h = times[i + 1] - times[i];
    const f = (tIn - times[i]) / h;

    const len = hermite(along[i], along[i + 1], alongSlopes[i], alongSlopes[i + 1], h, f);
    const origin = pieceAtLength(pieces[i], Math.min(pieces[i].length, Math.max(0, len - along[i])));

    const w1: Vec3 = [(spin[i][0] * h) / 3, (spin[i][1] * h) / 3, (spin[i][2] * h) / 3];
    const w3: Vec3 = [(spin[i + 1][0] * h) / 3, (spin[i + 1][1] * h) / 3, (spin[i + 1][2] * h) / 3];
    const whole = qmul(qconj(quats[i]), quats[i + 1]);
    const w2 = qlog(qmul(qmul(qconj(qexp(w1)), whole), qconj(qexp(w3))));
    const g = 1 - f;
    const b1 = 1 - g * g * g, b2 = 3 * f * f - 2 * f * f * f, b3 = f * f * f;
    const scale = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];
    const q = qmul(qmul(qmul(quats[i], qexp(scale(w1, b1))), qexp(scale(w2, b2))), qexp(scale(w3, b3)));
    const norm = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    const angles = anglesFromQuat([q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm]);

    const fov = hermite(fovs[i], fovs[i + 1], fovSlopes[i], fovSlopes[i + 1], h, f);
    return { origin, angles, fov };
  };
  return { start: first.time, end: last.time, keys, at };
}

/** The camera of a path at demo time t (null without a usable key). For one call only: a caller
 *  that asks for many times keeps the path of makePath. */
export function evalPath(keys: readonly PathKey[] | null | undefined, t: number): PathPose | null {
  return makePath(keys)?.at(t) ?? null;
}

// ---------------------------------------------------------------- field of view keys

/** The curve through field of view keys: one key is a steady value, more are eased from key to
 *  key with both ends at rest. null without a usable key. */
export function makeFovCurve(keysIn: readonly { time: number; fov: number }[] | null | undefined): FovCurve | null {
  const ok = (keysIn ?? []).filter((k) => k && finite(k.time) && finite(k.fov));
  const sorted = [...ok].sort((a, b) => a.time - b.time);
  const keys = sorted.filter((k, i) => i === 0 || k.time - sorted[i - 1].time > 1e-6);
  if (!keys.length) return null;
  const times = keys.map((k) => k.time);
  const fovs = keys.map((k) => clampFov(k.fov));
  const n = keys.length;
  if (n === 1) return { start: times[0], end: times[0], at: () => fovs[0] };
  const slopes = restSlopes(times, fovs);
  return {
    start: times[0],
    end: times[n - 1],
    at: (t) => {
      if (!(t > times[0])) return fovs[0];
      if (t >= times[n - 1]) return fovs[n - 1];
      const i = stepAt(times, t);
      const h = times[i + 1] - times[i];
      return hermite(fovs[i], fovs[i + 1], slopes[i], slopes[i + 1], h, (t - times[i]) / h);
    },
  };
}
