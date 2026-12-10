// The engine's two kinds of moving light, as shader inputs shared by every material:
//  - dynamic lights (dlights): light up the world's lightmaps and the models near them. The game
//    makes them for explosions (R_Explosion) and for TE_DLIGHT;
//  - entity lights (elights): light up models only. The game makes one at the muzzle of a firing
//    weapon (R_StudioClientEvents on EF_MUZZLEFLASH).
// The lists are a pure function of the demo time: the viewer fills them every frame.
import * as THREE from 'three';
import type { Vec3 } from '../contract/types.ts';

export const MAX_DLIGHTS = 8;
export const MAX_ELIGHTS = 4;

export interface DLight {
  origin: Vec3;
  radius: number;
  /** 0..255 per channel. */
  color: Vec3;
}

/** Shared by the world's surface materials (dlights) and every studio material (elights). */
export const lightUniforms = {
  uDlightCount: { value: 0 },
  /** xyz, radius */
  uDlightPos: { value: Array.from({ length: MAX_DLIGHTS }, () => new THREE.Vector4()) },
  /** colour 0..1 */
  uDlightColor: { value: Array.from({ length: MAX_DLIGHTS }, () => new THREE.Vector3()) },
  uElightCount: { value: 0 },
  /** xyz, radius squared */
  uElightPos: { value: Array.from({ length: MAX_ELIGHTS }, () => new THREE.Vector4()) },
  uElightColor: { value: Array.from({ length: MAX_ELIGHTS }, () => new THREE.Vector3()) },
};

/** The strongest lights first when there are more than the shaders take. */
function strongest(list: DLight[], max: number): DLight[] {
  if (list.length <= max) return list;
  return [...list].sort((a, b) => b.radius - a.radius).slice(0, max);
}

export function setDlights(list: DLight[]): void {
  const use = strongest(list, MAX_DLIGHTS);
  lightUniforms.uDlightCount.value = use.length;
  use.forEach((l, i) => {
    lightUniforms.uDlightPos.value[i].set(l.origin[0], l.origin[1], l.origin[2], l.radius);
    lightUniforms.uDlightColor.value[i].set(l.color[0] / 255, l.color[1] / 255, l.color[2] / 255);
  });
}

export function setElights(list: DLight[]): void {
  const use = strongest(list, MAX_ELIGHTS);
  lightUniforms.uElightCount.value = use.length;
  use.forEach((l, i) => {
    lightUniforms.uElightPos.value[i].set(l.origin[0], l.origin[1], l.origin[2], l.radius * l.radius);
    lightUniforms.uElightColor.value[i].set(l.color[0] / 255, l.color[1] / 255, l.color[2] / 255);
  });
}

/**
 * GLSL for a lit world surface: the raw light the dlights add at a point of a face (the engine's
 * R_AddDynamicLights: a light reaches radius minus its distance from the face's plane, and adds
 * that reach minus the distance along the face, times its colour, in lightmap units of 256).
 */
export const DLIGHT_GLSL = /* glsl */ `
uniform int uDlightCount;
uniform vec4 uDlightPos[${MAX_DLIGHTS}];
uniform vec3 uDlightColor[${MAX_DLIGHTS}];
vec3 dlightAdd(vec3 wp, vec3 n) {
  vec3 add = vec3(0.0);
  for (int i = 0; i < ${MAX_DLIGHTS}; i++) {
    if (i >= uDlightCount) break;
    vec3 d = wp - uDlightPos[i].xyz;
    float off = dot(d, n);
    float rad = uDlightPos[i].w - abs(off);
    float dist = length(d - n * off);
    if (dist < rad) add += uDlightColor[i] * ((rad - dist) / 256.0);
  }
  return add;
}`;

/**
 * GLSL for a studio vertex: what the elights add (the engine's R_LightLambert local lights: colour
 * times radius squared over distance squared times the cosine, for lights in front of the surface).
 */
export const ELIGHT_GLSL = /* glsl */ `
uniform int uElightCount;
uniform vec4 uElightPos[${MAX_ELIGHTS}];
uniform vec3 uElightColor[${MAX_ELIGHTS}];
vec3 elightAdd(vec3 wp, vec3 n) {
  vec3 add = vec3(0.0);
  for (int i = 0; i < ${MAX_ELIGHTS}; i++) {
    if (i >= uElightCount) break;
    vec3 d = uElightPos[i].xyz - wp;
    float r = dot(n, d);
    float r2 = dot(d, d);
    // the engine drops a light weaker than 0.004 at the model
    if (r > 0.0 && r2 > 0.0 && r2 < uElightPos[i].w * 250.0) add += uElightColor[i] * (r * uElightPos[i].w / (r2 * sqrt(r2)));
  }
  return add;
}`;

/**
 * What the dlights add to a model at `origin` (the engine's StudioDynamicLight): each light in
 * reach adds radius minus distance, in the 0..255 light units, and pulls the light direction its way.
 * `light` and `dir` are changed in place; returns whether any light reached.
 */
export function addDlightsToModel(list: DLight[], origin: Vec3, light: Vec3, dir: Vec3): boolean {
  let any = false;
  let total = Math.max(light[0], light[1], light[2]);
  const v: Vec3 = [dir[0] * total, dir[1] * total, dir[2] * total];
  for (const l of list) {
    const dx = origin[0] - l.origin[0], dy = origin[1] - l.origin[1], dz = origin[2] - l.origin[2];
    const r = Math.hypot(dx, dy, dz);
    const add = l.radius - r;
    if (add <= 0) continue;
    any = true;
    total += add;
    const k = r > 1 ? add / r : add;
    v[0] += dx * k; v[1] += dy * k; v[2] += dz * k;
    for (let c = 0; c < 3; c++) light[c] += (l.color[c] / 255) * add;
  }
  if (any) {
    const len = Math.hypot(v[0], v[1], v[2]) || 1;
    dir[0] = v[0] / len; dir[1] = v[1] / len; dir[2] = v[2] / len;
  }
  return any;
}
