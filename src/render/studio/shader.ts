// Studio model shaders. Vertices stay in bone space on the GPU and are moved by the world bone
// matrices of the instance (3 vec4 rows per bone, the engine's float[3][4]), so every
// instance of a model shares one geometry. Lighting is the engine's per-vertex R_StudioLighting
// (ambient + shade with the "modified hemispherical" lambert 1.5) followed by lightgammatable;
// chrome texture coordinates follow R_StudioSetupChrome.
import * as THREE from 'three';
import { MAX_STUDIO_BONES } from './bones.ts';
import { colorGlsl, colorUniforms } from '../lighting.ts';
import { ELIGHT_GLSL, lightUniforms } from '../dlights.ts';

/** Uniforms one model instance shares between all of its materials. */
export interface InstanceUniforms {
  boneRows: { value: Float32Array };
  lightVec: { value: THREE.Vector3 };
  ambient: { value: number };
  shade: { value: number };
  lightColor: { value: THREE.Vector3 };
  opacity: { value: number };
  xrayColor: { value: THREE.Vector3 };
}

/** Uniforms shared by every studio material (camera dependent). */
export const frameUniforms = {
  viewOrigin: { value: new THREE.Vector3() },
  viewRight: { value: new THREE.Vector3(0, -1, 0) },
  /** 0..1 opacity of the x-ray glow (RenderOptions.xrayStrength) */
  xrayStrength: { value: 1 },
  /** 0..1 extra white on the x-ray (RenderOptions.xrayGlow) */
  xrayGlow: { value: 0 },
};

export function newInstanceUniforms(): InstanceUniforms {
  return {
    boneRows: { value: new Float32Array(MAX_STUDIO_BONES * 12) },
    lightVec: { value: new THREE.Vector3(0, 0, -1) },
    ambient: { value: 64 },
    shade: { value: 128 },
    lightColor: { value: new THREE.Vector3(1, 1, 1) },
    opacity: { value: 1 },
    xrayColor: { value: new THREE.Vector3(1, 1, 1) },
  };
}

const VERTEX = /* glsl */ `
#define MAX_BONES ${MAX_STUDIO_BONES}
uniform vec4 boneRows[MAX_BONES * 3];
uniform vec3 lightVec;
uniform float ambient;
uniform float shade;
uniform vec3 lightColor;
uniform vec3 viewOrigin;
uniform vec3 viewRight;
uniform vec2 texSize;
attribute vec2 st;
attribute vec2 boneIndex;
varying vec2 vUv;
varying vec3 vLight;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
${colorGlsl()}
${ELIGHT_GLSL}

vec3 boneTransform(int b, vec3 p) {
  vec4 r0 = boneRows[b * 3], r1 = boneRows[b * 3 + 1], r2 = boneRows[b * 3 + 2];
  return vec3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
}
vec3 boneRotate(int b, vec3 n) {
  return vec3(dot(boneRows[b * 3].xyz, n), dot(boneRows[b * 3 + 1].xyz, n), dot(boneRows[b * 3 + 2].xyz, n));
}

void main() {
  int vb = int(boneIndex.x + 0.5);
  int nb = int(boneIndex.y + 0.5);
  vec3 wp = boneTransform(vb, position);
  vec3 wn = normalize(boneRotate(nb, normal));
#if defined(XRAY_MARK)
  // Marker of the x-ray pass: pulled towards the camera, so parts hidden by less than this many
  // units (feet in the floor, a hand through a door frame) count as visible and never glow.
  // The pull stops XRAY_NEAR_KEEP units in front of the camera (along its view axis): a vertex pulled
  // past the near plane is clipped, never marks itself visible and would glow in plain view.
  vec3 toCam = cameraPosition - wp;
  float camDist = length(toCam);
  float viewDepth = -(viewMatrix * vec4(wp, 1.0)).z;
  float pull = viewDepth > XRAY_NEAR_KEEP ? min(XRAY_MARK, camDist * (1.0 - XRAY_NEAR_KEEP / viewDepth)) : 0.0;
  wp += toCam / max(camDist, 0.001) * pull;
#endif
  vWorldPos = wp;
  vWorldNormal = wn;
#if defined(FULLBRIGHT)
  vLight = vec3(1.0);
#else
  float illum = ambient;
  #if defined(FLATSHADE)
  illum += shade * 0.8;
  #else
  float lightcos = min(dot(wn, lightVec), 1.0);
  illum += shade;
  lightcos = (lightcos + 0.5) / 1.5;
  if (lightcos > 0.0) illum -= shade * lightcos;
  illum = max(illum, 0.0);
  #endif
  illum = min(illum, 255.0);
  vLight = studioLight(illum / 255.0) * lightColor;
  if (uElightCount > 0) {
    // entity lights (a muzzle flash) on top; the engine scales the sum back when a channel passes 1
  #if defined(MIRRORED_LIGHT)
    // The right-handed weapon in hand. The game lights it from entity lights with the surface
    // directions it has before the mirroring, the other way round: the muzzle light, which sits in
    // front of every surface the player sees, lights the sleeve and the sides turned to the camera
    // and leaves the front dark. Checked against the game's own picture on the frames after a shot.
    vec3 en = 2.0 * dot(wn, viewRight) * viewRight - wn;
  #else
    vec3 en = wn;
  #endif
    vLight += elightAdd(wp, en);
    float top = max(vLight.r, max(vLight.g, vLight.b));
    if (top > 1.0) vLight /= top;
  }
#endif
#if defined(CHROME)
  vec3 bonePos = vec3(boneRows[nb * 3].w, boneRows[nb * 3 + 1].w, boneRows[nb * 3 + 2].w);
  vec3 tmp = normalize(bonePos - viewOrigin);
  vec3 cup = normalize(cross(tmp, viewRight));
  vec3 cright = normalize(cross(tmp, cup));
  vUv = vec2((dot(wn, cright) + 1.0) * 32.0 / texSize.x, (dot(wn, cup) + 1.0) * 32.0 / texSize.y);
#else
  vUv = st / texSize;
#endif
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D map;
${colorGlsl()}
uniform float opacity;
uniform vec3 xrayColor;
uniform float xrayStrength;
uniform float xrayGlow;
varying vec2 vUv;
varying vec3 vLight;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
#if defined(XRAY)
  // Team coloured silhouette, brighter towards the outline (fresnel rim).
  vec3 v = normalize(cameraPosition - vWorldPos);
  float rim = 1.0 - abs(dot(normalize(vWorldNormal), v));
  rim = rim * rim;
  float a = 0.30 + 0.70 * rim;
  vec3 xc = mix(xrayColor, vec3(1.0), rim * 0.25);
  gl_FragColor = vec4(mix(xc, vec3(1.0), xrayGlow * 0.65), min(1.0, a + xrayGlow * 0.3) * xrayStrength);
#else
  vec4 t = texture2D(map, vUv);
  #if defined(MASKED)
  if (t.a < 0.5) discard;
  #endif
  vec3 c = texCurve(t.rgb) * vLight;
  #if defined(ADDITIVE)
  gl_FragColor = vec4(c * opacity, 1.0);
  #else
  gl_FragColor = vec4(c, opacity);
  #endif
#endif
}
`;

/** normal: the model; xray: team coloured silhouette; mark: x-ray stencil marker (biased depth test). */
export type StudioPass = 'normal' | 'xray' | 'mark';

/** World units a player part may be hidden by and still count as visible for the x-ray. */
export const XRAY_MARK_BIAS = 12;
/** The x-ray marker is never pulled closer than this to the camera (view depth; the near plane is 4). */
const XRAY_NEAR_KEEP = 6;

export interface StudioMaterialOptions {
  pass: StudioPass;
  texture: THREE.Texture | null;
  texWidth: number;
  texHeight: number;
  /** STUDIO_NF_* texture flags. */
  flags: number;
  /** Entity render mode: 0 normal, 2 texture (alpha), 5 additive. */
  renderMode: number;
  uniforms: InstanceUniforms;
  /** The mirrored (right-handed) weapon in hand: entity lights fall on it the game's way. */
  mirrored?: boolean;
}

const DEFINE_FLAGS: [number, string][] = [[0x1, 'FLATSHADE'], [0x2, 'CHROME'], [0x4, 'FULLBRIGHT'], [0x40, 'MASKED'], [0x20, 'ADDITIVE']];

export function createStudioMaterial(o: StudioMaterialOptions): THREE.ShaderMaterial {
  const defines: Record<string, string> = {};
  if (o.pass === 'xray' || o.pass === 'mark') {
    defines.XRAY = '1';
    if (o.pass === 'mark') {
      defines.XRAY_MARK = XRAY_MARK_BIAS.toFixed(1);
      defines.XRAY_NEAR_KEEP = XRAY_NEAR_KEEP.toFixed(1);
    }
  } else {
    for (const [bit, name] of DEFINE_FLAGS) if (o.flags & bit) defines[name] = '1';
    if (o.renderMode === 5) defines.ADDITIVE = '1';
    if (o.mirrored) defines.MIRRORED_LIGHT = '1';
  }
  const u = o.uniforms;
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines,
    uniforms: {
      boneRows: u.boneRows,
      lightVec: u.lightVec,
      ambient: u.ambient,
      shade: u.shade,
      lightColor: u.lightColor,
      opacity: u.opacity,
      xrayColor: u.xrayColor,
      viewOrigin: frameUniforms.viewOrigin,
      viewRight: frameUniforms.viewRight,
      xrayStrength: frameUniforms.xrayStrength,
      xrayGlow: frameUniforms.xrayGlow,
      lightParams: colorUniforms.lightParams,
      lightParams2: colorUniforms.lightParams2,
      uElightCount: lightUniforms.uElightCount,
      uElightPos: lightUniforms.uElightPos,
      uElightColor: lightUniforms.uElightColor,
      map: { value: o.texture },
      texSize: { value: new THREE.Vector2(Math.max(1, o.texWidth), Math.max(1, o.texHeight)) },
    },
    side: THREE.BackSide,
  });
  if (o.pass === 'mark') {
    // Stencil 1 wherever the (biased) player passes the depth test of the finished main scene.
    mat.colorWrite = false;
    mat.depthWrite = false;
    mat.depthFunc = THREE.LessEqualDepth;
    mat.stencilWrite = true;
    mat.stencilRef = 1;
    mat.stencilFunc = THREE.AlwaysStencilFunc;
    mat.stencilZPass = THREE.ReplaceStencilOp;
  } else if (o.pass === 'xray') {
    mat.transparent = true;
    mat.depthWrite = false;
    mat.depthFunc = THREE.LessEqualDepth;
    mat.blending = THREE.NormalBlending;
  } else if (defines.ADDITIVE) {
    mat.transparent = true;
    mat.depthWrite = false;
    mat.blending = THREE.AdditiveBlending;
  } else if (o.renderMode === 1 || o.renderMode === 2) {
    mat.transparent = true;
    mat.depthWrite = false;
  }
  return mat;
}

/** Depth-only twin of an x-ray material (same program, so depths match exactly). */
export function xrayDepthMaterial(color: THREE.ShaderMaterial): THREE.ShaderMaterial {
  const m = color.clone();
  m.uniforms = color.uniforms;
  m.transparent = false;
  m.blending = THREE.NoBlending;
  m.colorWrite = false;
  m.depthWrite = true;
  m.depthFunc = THREE.LessEqualDepth;
  return m;
}

/** Stencil state for the x-ray passes: only where no visible player was drawn. */
export function setXrayStencil(m: THREE.Material): void {
  m.stencilWrite = true;
  m.stencilRef = 1;
  m.stencilFunc = THREE.NotEqualStencilFunc;
  m.stencilFail = THREE.KeepStencilOp;
  m.stencilZFail = THREE.KeepStencilOp;
  m.stencilZPass = THREE.KeepStencilOp;
}
