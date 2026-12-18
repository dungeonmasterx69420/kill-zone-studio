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
import { angleVectors } from './angles.ts';

// The angle and eye maths live in ./angles.ts (no Three.js there, so plain Node can use it).
export { angleBetween, anglesTo, angleVectors, eyeOrigin, lerp, lerpAngle, wrapDegrees } from './angles.ts';

const DEG = Math.PI / 180;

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
