// GoldSrc conventions shared by every module.
//
// World space: the Three.js scene uses GoldSrc coordinates as they are (X, Y on the ground,
// Z up, 1 unit = 1 inch). Nothing is converted to Y-up. Cameras get `up = (0, 0, 1)` and are
// oriented with `orientCamera` below.
//
// Angles are [pitch, yaw, roll] in degrees, GoldSrc meaning: yaw 0 looks along +X, yaw 90
// along +Y, pitch > 0 looks DOWN, pitch < 0 looks up.
import * as THREE from 'three';
import type { Team, Vec3 } from '../contract/types.ts';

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

const _m = new THREE.Matrix4();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();

/** Place a Three.js camera at a GoldSrc eye position looking along GoldSrc angles. */
export function orientCamera(cam: THREE.Camera, origin: Vec3, angles: Vec3): void {
  const { forward, right, up } = angleVectors(angles);
  _x.set(right[0], right[1], right[2]);
  _y.set(up[0], up[1], up[2]);
  _z.set(-forward[0], -forward[1], -forward[2]); // Three cameras look down their -Z
  _m.makeBasis(_x, _y, _z);
  cam.position.set(origin[0], origin[1], origin[2]);
  cam.quaternion.setFromRotationMatrix(_m);
  cam.up.set(0, 0, 1);
  cam.updateMatrixWorld(true);
}

/**
 * CS fov is horizontal at 4:3 (default 90). Vertical fov in degrees for Three's PerspectiveCamera,
 * so wider outputs (16:9) see more at the sides, as the game does at widescreen.
 */
export function verticalFov(csFov: number): number {
  const h = csFov * DEG;
  return (2 * Math.atan(Math.tan(h / 2) * (3 / 4))) / DEG;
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

/** In-game colours (cl_dll: g_ColorRed / g_ColorBlue, HUD yellowish 255 160 0). */
export const TEAM_COLOR: Record<Team, string> = {
  T: 'rgb(255, 64, 64)',
  CT: 'rgb(153, 204, 255)',
  SPEC: 'rgb(204, 204, 204)',
  NONE: 'rgb(204, 204, 204)',
};
export const TEAM_RGB: Record<Team, [number, number, number]> = {
  T: [255, 64, 64],
  CT: [153, 204, 255],
  SPEC: [204, 204, 204],
  NONE: [204, 204, 204],
};
export const HUD_RGB: [number, number, number] = [255, 160, 0];

/** "models/p_ak47.mdl" / "models/v_ak47.mdl" / "weapon_ak47" / "ak47" -> "ak47". */
export function weaponShortName(s: string | null | undefined): string | null {
  if (!s) return null;
  let n = s.toLowerCase().replace(/\\/g, '/');
  n = n.substring(n.lastIndexOf('/') + 1);
  n = n.replace(/\.mdl$/, '').replace(/^(p_|v_|w_)/, '').replace(/^weapon_/, '');
  if (n === 'shield') return 'shield';
  return n || null;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The recorder of an own recording is dead at this time (and `slot` is him): the game then shows
 * its dead view, black bars top and bottom, first over his own body and then over the team mate he
 * watches.
 */
export function deadRecorder(tl: import('../contract/types.ts').DemoTimeline, time: number, slot: number): boolean {
  if (tl.info.hltv || !slot || slot !== tl.info.recorderSlot) return false;
  const p = tl.playerAt(slot, time);
  return !!p && !p.alive && (p.team === 'T' || p.team === 'CT');
}
