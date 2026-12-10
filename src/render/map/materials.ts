// Shaders for BSP surfaces. Colours are written as the game shows them (display space): textures
// carry the texture gamma, the lightmap atlas carries the light curve, and the shader multiplies
// them like GoldSrc's GL_MODULATE lightmap pass. No colour-space conversion or tone mapping.
import * as THREE from 'three';
import { colorGlsl, colorUniforms } from '../lighting.ts';
import { DLIGHT_GLSL, lightUniforms } from '../dlights.ts';

/** Shared per-map uniforms (one object per map, referenced by every material). */
export interface SharedUniforms {
  /** Seconds that drive water turbulence (set from the demo time, never the wall clock). */
  uTime: { value: number };
  /** 0 normal, 1 lightmap only, 2 texture only. */
  uDebug: { value: number };
}

export function createSharedUniforms(): SharedUniforms {
  return { uTime: { value: 0 }, uDebug: { value: 0 } };
}

const surfaceVertex = /* glsl */ `
attribute vec2 lmuv;
varying vec2 vUv;
varying vec2 vLm;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vLm = lmuv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Lit / fullbright / alpha-tested / blended brush surfaces (render modes 0-5).
const surfaceFragment = /* glsl */ `
uniform sampler2D map;
uniform sampler2D lightmap;
uniform float uAlpha;        // renderamt / 255 (1 for opaque modes)
uniform float uAlphaRef;     // > 0: discard texels with alpha below this ("{" textures)
uniform float uUseLightmap;  // 1 lit, 0 fullbright (translucent render modes)
uniform float uColorMode;    // 1: flat render colour (kRenderTransColor)
uniform vec3 uColor;
uniform int uDebug;
varying vec2 vUv;
varying vec2 vLm;
varying vec3 vWorld;
${colorGlsl()}
${DLIGHT_GLSL}
void main() {
  vec4 tex = texture2D(map, vUv);
  if (tex.a < uAlphaRef) discard;
  vec3 lm = uUseLightmap > 0.5 ? texture2D(lightmap, vLm).rgb : vec3(1.0);
  if (uDlightCount > 0 && uUseLightmap > 0.5) {
    // Dynamic lights (an explosion) add to the raw light of the face, before the light curve.
    vec3 add = dlightAdd(vWorld, normalize(cross(dFdx(vWorld), dFdy(vWorld))));
    if (add.r + add.g + add.b > 0.0) {
      lm = vec3(lightCurve(lightCurveInverse(lm.r) + add.r), lightCurve(lightCurveInverse(lm.g) + add.g), lightCurve(lightCurveInverse(lm.b) + add.b));
    }
  }
  if (uDebug == 1) tex.rgb = vec3(1.0);
  else if (uDebug == 2) lm = vec3(1.0);
  vec3 c = tex.rgb * lm;
  float a = tex.a * uAlpha;
  if (uColorMode > 0.5) { c = uColor; a = uAlpha; }
  gl_FragColor = vec4(c, a);
}
`;

// "!" water: GoldSrc EmitWaterPolys turbulence, s += 8 sin(t / 8 + time), t += 8 sin(s / 8 + time)
// in texels; drawn fullbright.
const waterFragment = /* glsl */ `
uniform sampler2D map;
uniform vec2 uTexSize;
uniform float uTime;
uniform float uAlpha;
uniform int uDebug;
varying vec2 vUv;
void main() {
  vec2 st = vUv * uTexSize;
  vec2 w = vec2(st.x + 8.0 * sin(st.y * 0.125 + uTime), st.y + 8.0 * sin(st.x * 0.125 + uTime));
  vec4 tex = texture2D(map, w / uTexSize);
  if (uDebug == 1) tex.rgb = vec3(1.0);
  gl_FragColor = vec4(tex.rgb, uAlpha);
}
`;

export const SKY_LAYER_SUFFIXES = ['rt', 'bk', 'lf', 'ft', 'up', 'dn'] as const;

// Sky: direction -> one of the six box pictures, Quake 2 / GoldSrc R_DrawSkyBox layout
// (rt = +X, bk = +Y, lf = -X, ft = -Y, up = +Z, dn = -Z).
const skyFragmentBody = /* glsl */ `
uniform sampler2DArray skyTex;
uniform float uHalfTexel;
vec4 skyColor(vec3 d) {
  vec3 a = abs(d);
  float layer;
  vec2 st;
  if (a.x >= a.y && a.x >= a.z) {
    if (d.x > 0.0) { layer = 0.0; st = vec2(-d.y, d.z) / a.x; }
    else { layer = 2.0; st = vec2(d.y, d.z) / a.x; }
  } else if (a.y >= a.z) {
    if (d.y > 0.0) { layer = 1.0; st = vec2(d.x, d.z) / a.y; }
    else { layer = 3.0; st = vec2(-d.x, d.z) / a.y; }
  } else {
    if (d.z > 0.0) { layer = 4.0; st = vec2(-d.y, -d.x) / a.z; }
    else { layer = 5.0; st = vec2(-d.y, d.x) / a.z; }
  }
  vec2 uv = clamp(vec2((st.x + 1.0) * 0.5, (1.0 - st.y) * 0.5), vec2(uHalfTexel), vec2(1.0 - uHalfTexel));
  return texture(skyTex, vec3(uv, layer));
}
`;

const skyFaceVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vDir = wp.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const skyBoxVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const skyFragment = /* glsl */ `
varying vec3 vDir;
${skyFragmentBody}
void main() {
  gl_FragColor = vec4(skyColor(vDir).rgb, 1.0);
}
`;

export interface SurfaceMaterialParams {
  map: { value: THREE.Texture | null };
  lightmap: THREE.Texture | null;
  alphaTest: boolean;
  fullbright: boolean;
}

export function createSurfaceMaterial(shared: SharedUniforms, p: SurfaceMaterialParams): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'bsp-surface',
    vertexShader: surfaceVertex,
    fragmentShader: surfaceFragment,
    uniforms: {
      map: p.map,
      lightmap: { value: p.lightmap },
      uAlpha: { value: 1 },
      uAlphaRef: { value: p.alphaTest ? 0.25 : 0 },
      uUseLightmap: { value: p.fullbright ? 0 : 1 },
      uColorMode: { value: 0 },
      uColor: { value: new THREE.Vector3(1, 1, 1) },
      uDebug: shared.uDebug,
      lightParams: colorUniforms.lightParams,
      lightParams2: colorUniforms.lightParams2,
      uDlightCount: lightUniforms.uDlightCount,
      uDlightPos: lightUniforms.uDlightPos,
      uDlightColor: lightUniforms.uDlightColor,
    },
    side: THREE.FrontSide,
  });
}

export function createWaterMaterial(shared: SharedUniforms, map: { value: THREE.Texture | null }, width: number, height: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'bsp-water',
    vertexShader: surfaceVertex,
    fragmentShader: waterFragment,
    uniforms: {
      map,
      uTexSize: { value: new THREE.Vector2(width || 64, height || 64) },
      uTime: shared.uTime,
      uAlpha: { value: 1 },
      uDebug: shared.uDebug,
    },
    side: THREE.FrontSide,
  });
}

/** Sky faces of the world: draw the box picture seen in that direction and write depth like a wall. */
export function createSkyFaceMaterial(sky: THREE.DataArrayTexture, size: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'bsp-sky-face',
    vertexShader: skyFaceVertex,
    fragmentShader: skyFragment,
    uniforms: { skyTex: { value: sky }, uHalfTexel: { value: 0.5 / size } },
    side: THREE.FrontSide,
  });
}

/** The camera-centred box: drawn first, behind everything, never writes depth. */
export function createSkyBoxMaterial(sky: THREE.DataArrayTexture, size: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'bsp-sky-box',
    vertexShader: skyBoxVertex,
    fragmentShader: skyFragment,
    uniforms: { skyTex: { value: sky }, uHalfTexel: { value: 0.5 / size } },
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
  });
}
