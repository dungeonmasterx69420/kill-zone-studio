// GoldSrc angle and eye maths without Three.js, so plain Node code (the Trainer, tools, tests) can
// use it. src/core/goldsrc.ts re-exports all of it.
//
// Angles are [pitch, yaw, roll] in degrees, GoldSrc meaning: yaw 0 looks along +X, yaw 90
// along +Y, pitch > 0 looks DOWN, pitch < 0 looks up.
import type { Vec3 } from '../contract/types.ts';

const DEG = Math.PI / 180;

/** GoldSrc AngleVectors: forward, right, up unit vectors for [pitch, yaw, roll] degrees. */
export function angleVectors(a: Vec3): { forward: Vec3; right: Vec3; up: Vec3 } {
  const sy = Math.sin(a[1] * DEG), cy = Math.cos(a[1] * DEG);
  const sp = Math.sin(a[0] * DEG), cp = Math.cos(a[0] * DEG);
  const sr = Math.sin(a[2] * DEG), cr = Math.cos(a[2] * DEG);
  return {
    forward: [cp * cy, cp * sy, -sp],
    right: [-sr * sp * cy + cr * sy, -sr * sp * sy - cr * cy, -sr * cp],
    up: [cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp],
  };
}

/** Eye position of a player from its entity origin (hull centre). */
export function eyeOrigin(origin: Vec3, ducking: boolean): Vec3 {
  return [origin[0], origin[1], origin[2] + (ducking ? 12 : 17)];
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Interpolate angles in degrees along the shortest way. */
export function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return a + d * t;
}

/** An angle difference in degrees brought into -180..180. */
export function wrapDegrees(d: number): number {
  return (((d % 360) + 540) % 360) - 180;
}

/** GoldSrc angles [pitch, yaw] of the line from a to b (pitch > 0 = down). */
export function anglesTo(a: Vec3, b: Vec3): [number, number] {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  return [-Math.atan2(dz, Math.hypot(dx, dy)) / DEG, Math.atan2(dy, dx) / DEG];
}

/** The angle in degrees between two view directions given as pitch and yaw. */
export function angleBetween(pitch1: number, yaw1: number, pitch2: number, yaw2: number): number {
  const a = angleVectors([pitch1, yaw1, 0]).forward, b = angleVectors([pitch2, yaw2, 0]).forward;
  return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / DEG;
}
