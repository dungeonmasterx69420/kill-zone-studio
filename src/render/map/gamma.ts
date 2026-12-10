// GoldSrc colour pipeline (OpenGL renderer), the structure of the engine's BuildGammaTable /
// R_BuildLightMap:
//
//   texture texel  -> 255 * (c/255) ^ (texGamma / gamma)
//   lightmap texel -> f = (c/255) ^ lightGamma, then the "brightness" curve (dark values lifted:
//                     g3 = 0.125 - brightness^2 * 0.075), then 255 * f ^ (1 / gamma)
//   every light style of a face adds its gamma-corrected sample, the sum is multiplied by
//   lightScale and clamped to 255, and the result multiplies the texture (GL_MODULATE).
//
// The defaults were calibrated against two real CS 1.6 frames of de_inferno (a demo rendered from
// the exact recorder camera of those frames, 20x20-pixel block averages over everything but the
// HUD/weapon):
//   gamma 2.1, brightness 0, texGamma 2.0, lightGamma 2.5, lightScale 1.5
//     -> block RMSE 5.3 and 5.9 grey levels, mean colour within 1.5 levels.
//   The engine's documented values with a typical config.cfg (gamma 3, brightness 1, lightScale
//   264/128 = 2.06) are far too bright: RMSE 61 (the lightmap saturates to white).
//
// What hw.dll (2024 build) does: lightgammatable has 1024 entries, built as above from i / 1023;
// R_BuildLightMap sums sample * 264 (style "m") over the styles, multiplies by `scale` and shifts
// right by 14 to index it, and uploads entry >> 2. scale is 256 with gl_overbright 1 (the lightmap
// is then blended at 2x) and round(2^(1 / lightgamma) * 256) = 338 with gl_overbright 0. Studio
// models use lightgammatable[illum * 4] / 1023 without that scale. With the dll's defaults (gamma
// 2.2, brightness 0, lightgamma 2.5, texgamma 2.0) and gl_overbright 0, this exact math gives block
// RMSE 5.8 / 6.3 on frames a / b (these defaults: 5.7 / 5.9, same 640x480 renders); gamma 3 with
// brightness 1 gives 32 / 38 and gl_overbright 1 (gamma 2.2) gives 61 / 24, so the frames were not taken with
// those. Blocks whose raw lightmap is 20-30: real 10.2, these defaults 10.2, exact math 11.1.

export interface GammaSettings {
  gamma: number;            // "gamma" cvar, 1.8 .. 3.0
  brightness: number;       // "brightness" cvar, 0 = no lift of dark values
  texGamma: number;         // "texgamma"
  lightGamma: number;       // "lightgamma"
  /** Multiplier of the summed light styles before the clamp (the engine's style value / 128). */
  lightScale: number;
}

export const DEFAULT_GAMMA: GammaSettings = { gamma: 2.1, brightness: 0, texGamma: 2.0, lightGamma: 2.5, lightScale: 1.5 };

export interface GammaTables {
  settings: GammaSettings;
  /** Texture colour channel (0..255) -> displayed channel. */
  tex: Uint8Array;
  /** Lightmap sample channel (0..255) -> gamma-corrected light 0..255 (float), before the style sum and lightScale. */
  light: Float32Array;
}

export function buildGammaTables(s: GammaSettings = DEFAULT_GAMMA): GammaTables {
  const gamma = Math.min(3, Math.max(1.8, s.gamma));
  const g1 = 1 / gamma;
  const g2 = g1 * s.texGamma;
  const br = s.brightness;
  const g3 = br <= 0 ? 0.125 : br <= 1 ? 0.125 - br * br * 0.075 : 0.05;
  const tex = new Uint8Array(256);
  const light = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    tex[i] = Math.max(0, Math.min(255, Math.round(255 * Math.pow(i / 255, g2))));
    let f = Math.pow(i / 255, s.lightGamma);
    if (br > 1) f *= br;
    if (f <= g3) f = (f / g3) * 0.125;
    else f = 0.125 + ((f - g3) / (1 - g3)) * 0.875;
    light[i] = 255 * Math.pow(f, g1);
  }
  return { settings: { ...s, gamma }, tex, light };
}
