// Light and colour curves of the GoldSrc renderer (BuildGammaTable), shared with the world.
//
// The engine works in "gamma space": textures go through texgammatable and every light value
// (lightmaps and studio vertex light alike) through lightgammatable before the fixed function
// multiply. Doing the same here keeps models exactly as bright as the walls around them.
//
// The settings follow module B's map (its `gamma` getter: values calibrated against real CS 1.6
// frames, see src/render/map/gamma.ts), so a brightness change of the map changes the models too.
// The curves run in the shaders from `colorUniforms`; the CPU functions below give the same numbers.
// The viewer's WebGL output does no colour space conversion (see viewer.ts).
import * as THREE from 'three';
import { DEFAULT_GAMMA } from './map/gamma.ts';

export interface ColorSettings {
  gamma: number;        // "gamma" cvar, 1.8 .. 3.0
  brightness: number;   // "brightness" cvar
  texGamma: number;     // "texgamma"
  lightGamma: number;   // "lightgamma"
  /** Scale of the raw light before it is clamped to 1 and goes through the curve (the engine's lightmap scale). */
  lightScale: number;
}

/** The engine's defaults (DEFAULT_GAMMA in src/render/map/gamma.ts). */
export const DEFAULT_COLOR: ColorSettings = { ...DEFAULT_GAMMA };

let current: ColorSettings = { ...DEFAULT_COLOR };

/**
 * Studio model light relative to the world curve. Calibrated on a real CS 1.6 frame (1280x960) (the
 * recorder's v_ak47 in full sun on de_inferno): with 1.0 the gun and arm
 * came out 13% brighter than the real frame in every channel (region means, e.g. receiver 97 vs 84,
 * arm 173 vs 152); 0.87 matches.
 */
export const MODEL_LIGHT_SCALE = 0.87;

/** Shared by every studio and sprite material. */
export const colorUniforms = {
  /** lightGamma, g3 (brightness shift point), 1 / gamma, lightScale (before the curve) */
  lightParams: { value: new THREE.Vector4() },
  /** brightness multiplier (> 1 only), texture exponent texGamma / gamma, model light scale */
  lightParams2: { value: new THREE.Vector3() },
};

function brightnessShift(b: number): number {
  if (b <= 0) return 0.125;
  if (b > 1) return 0.05;
  return 0.125 - b * b * 0.075;
}

function clampGamma(g: number): number {
  return Number.isFinite(g) ? Math.min(3, Math.max(1.8, g)) : DEFAULT_COLOR.gamma;
}

function updateUniforms(): void {
  const g = clampGamma(current.gamma);
  colorUniforms.lightParams.value.set(current.lightGamma, brightnessShift(current.brightness), 1 / g, current.lightScale);
  colorUniforms.lightParams2.value.set(current.brightness > 1 ? current.brightness : 1, current.texGamma / g, MODEL_LIGHT_SCALE);
}
updateUniforms();

export function colorSettings(): ColorSettings {
  return current;
}

/** Use other colour settings (cheap when nothing changed). Returns true when they changed. */
export function setColorSettings(s: Partial<ColorSettings> | null | undefined): boolean {
  const next: ColorSettings = { ...DEFAULT_COLOR, ...(s ?? {}) };
  if (next.gamma === current.gamma && next.brightness === current.brightness && next.texGamma === current.texGamma
    && next.lightGamma === current.lightGamma && next.lightScale === current.lightScale) return false;
  current = next;
  updateUniforms();
  return true;
}

/**
 * lightgammatable as a function, times the light scale: raw light 0..1 (lightmap sample or studio
 * illum / 255) -> displayed light 0..1.
 */
export function lightCurve(raw: number): number {
  const s = current;
  let f = Math.pow(Math.min(1, Math.max(0, raw * s.lightScale)), s.lightGamma);
  if (s.brightness > 1) f *= s.brightness;
  const g3 = brightnessShift(s.brightness);
  f = f <= g3 ? (f / g3) * 0.125 : 0.125 + ((f - g3) / (1 - g3)) * 0.875;
  return Math.min(1, Math.pow(Math.max(0, f), 1 / clampGamma(s.gamma)));
}

/** texgammatable: texture colour channel 0..255 -> uploaded colour 0..255. */
export function texCurve(c: number): number {
  const e = current.texGamma / clampGamma(current.gamma);
  return Math.max(0, Math.min(255, Math.round(255 * Math.pow(c / 255, e))));
}

/** 256-entry table of texCurve with the current settings. */
export function texGammaTable(): Uint8Array {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) t[i] = texCurve(i);
  return t;
}

/** Inverse of lightCurve: displayed light 0..1 -> raw light 0..1 (the smallest raw giving it). */
export function lightCurveInverse(v: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (lightCurve(mid) < v) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** GLSL: uniforms and lightCurve() / lightCurveInverse() / studioLight() / texCurve() reading colorUniforms. */
export function colorGlsl(): string {
  return `
uniform vec4 lightParams;
uniform vec3 lightParams2;
float lightCurve(float raw) {
  float f = pow(clamp(raw * lightParams.w, 0.0, 1.0), lightParams.x) * lightParams2.x;
  float g3 = lightParams.y;
  f = f <= g3 ? (f / g3) * 0.125 : 0.125 + ((f - g3) / (1.0 - g3)) * 0.875;
  return min(1.0, pow(max(f, 0.0), lightParams.z));
}
float lightCurveInverse(float shown) {
  float f = pow(clamp(shown, 0.0, 1.0), 1.0 / lightParams.z);
  float g3 = lightParams.y;
  f = f <= 0.125 ? (f / 0.125) * g3 : g3 + ((f - 0.125) / 0.875) * (1.0 - g3);
  return pow(max(f / lightParams2.x, 0.0), 1.0 / lightParams.x) / lightParams.w;
}
float studioLight(float raw) {
  return lightCurve(raw) * lightParams2.z;
}
vec3 texCurve(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(lightParams2.y));
}`;
}
