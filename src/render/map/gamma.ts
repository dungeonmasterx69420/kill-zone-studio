// GoldSrc colour pipeline (OpenGL renderer), as hw.dll (2024 build) does it in BuildGammaTable /
// R_BuildLightMap / V_CheckGamma:
//
//   texture texel  -> 255 * (c/255) ^ (texGamma / gamma)
//   lightmap texel -> the samples of every light style are summed (each times 264, style "m"),
//                     times 338 (gl_overbright 0) and shifted right by 14: an index into the 1024
//                     entry lightgammatable, so raw light is scaled by 255 * 264 * 338 / (16384 * 1023)
//                     = 1.358 and clamped to 1 before the curve. lightgammatable[i]: f = (i/1023) ^
//                     lightGamma, times brightness when brightness > 1, then the "brightness" curve
//                     (dark values lifted: g3 = 0.125 - brightness^2 * 0.075), then f ^ (1 / gamma).
//                     The result multiplies the texture.
//
// V_CheckGamma runs every frame: it clamps gamma to 1.8 .. 3.0 and brightness to 0 .. 2 (online)
// and rebuilds the tables and lightmaps whenever one of the cvars changes, so what a player sees
// follows their own config.cfg. loadMap reads the player's gamma and brightness the same way
// (readGammaCvars); without a config the engine defaults (gamma 2.2, brightness 0) are used.
//
// Checked against two real CS 1.6 frames of de_inferno rendered with gamma 2.2 and brightness 0
// (20x20-pixel block averages): block RMSE 5.8 / 6.3 grey levels. Gamma 3 with brightness 1 (a
// common config) lifts dark areas about 2.6 times: a raw lightmap of 0.1 shows as 0.26, not 0.10.

export interface GammaSettings {
  gamma: number;            // "gamma" cvar, 1.8 .. 3.0
  brightness: number;       // "brightness" cvar, 0 = no lift of dark values
  texGamma: number;         // "texgamma"
  lightGamma: number;       // "lightgamma"
  /** Scale of the summed raw light (0..1 per style) before it is clamped and goes through the curve. */
  lightScale: number;
}

/** 255 * 264 * 338 / (16384 * 1023): raw lightmap sample (0..1) -> lightgammatable position (gl_overbright 0). */
export const ENGINE_LIGHT_SCALE = (255 * 264 * 338) / (16384 * 1023);

/** The engine's own defaults (hw.dll registers gamma 2.2, brightness 0, lightgamma 2.5, texgamma 2.0). */
export const DEFAULT_GAMMA: GammaSettings = { gamma: 2.2, brightness: 0, texGamma: 2.0, lightGamma: 2.5, lightScale: ENGINE_LIGHT_SCALE };

/** Most light styles a face can have; `light` covers every sum of their samples. */
const MAX_STYLES = 4;

/** The engine's clamps (V_CheckGamma): gamma 1.8 .. 3.0, brightness 0 .. 2 (2 is the online cap). */
export function clampGammaSettings(s: GammaSettings): GammaSettings {
  const gamma = Number.isFinite(s.gamma) ? Math.min(3, Math.max(1.8, s.gamma)) : DEFAULT_GAMMA.gamma;
  const brightness = Number.isFinite(s.brightness) ? Math.min(2, Math.max(0, s.brightness)) : DEFAULT_GAMMA.brightness;
  return { ...s, gamma, brightness };
}

/**
 * The player's gamma and brightness from their config files, read in the order the HUD reads them
 * (the last one setting a cvar wins). Only the cvars that are set are returned.
 */
export function gammaFromCvars(cvars: Map<string, string>): Partial<GammaSettings> {
  const out: Partial<GammaSettings> = {};
  const num = (k: string) => { const v = Number(cvars.get(k)); return cvars.has(k) && Number.isFinite(v) ? v : null; };
  const g = num('gamma'), b = num('brightness');
  if (g !== null) out.gamma = g;
  if (b !== null) out.brightness = b;
  return out;
}

/** lightgammatable as a function: position 0..1 -> light 0..1. */
export function engineLightCurve(x: number, s: GammaSettings): number {
  let f = Math.pow(Math.min(1, Math.max(0, x)), s.lightGamma);
  const br = s.brightness;
  if (br > 1) f *= br;
  const g3 = br <= 0 ? 0.125 : br <= 1 ? 0.125 - br * br * 0.075 : 0.05;
  if (f <= g3) f = (f / g3) * 0.125;
  else f = 0.125 + ((f - g3) / (1 - g3)) * 0.875;
  return Math.min(1, Math.pow(f, 1 / s.gamma));
}

export interface GammaTables {
  settings: GammaSettings;
  /** Texture colour channel (0..255) -> displayed channel. */
  tex: Uint8Array;
  /** Sum of a texel's raw samples over its light styles (0 .. 255 * 4) -> shown light 0..255 (float). */
  light: Float32Array;
}

export function buildGammaTables(input: GammaSettings = DEFAULT_GAMMA): GammaTables {
  const s = clampGammaSettings(input);
  const g2 = s.texGamma / s.gamma;
  const tex = new Uint8Array(256);
  for (let i = 0; i < 256; i++) tex[i] = Math.max(0, Math.min(255, Math.round(255 * Math.pow(i / 255, g2))));
  const light = new Float32Array(255 * MAX_STYLES + 1);
  for (let i = 0; i < light.length; i++) light[i] = 255 * engineLightCurve((i / 255) * s.lightScale, s);
  return { settings: s, tex, light };
}
