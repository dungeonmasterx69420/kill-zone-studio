// Sprites for effects and sprite entities: each .spr becomes one atlas texture (frames in a grid),
// and BillboardBatch draws any number of camera-facing (or upright / oriented) quads of one atlas
// in a single draw call, sorted back to front every frame.
import * as THREE from 'three';
import type { GameFS } from '../core/gamefs.ts';
import { normalizeGamePath } from '../core/gamefs.ts';
import type { Sprite } from '../contract/modules.ts';
import { parseSprite } from '../formats/spr.ts';
import { texGammaTable } from './lighting.ts';

export interface SpriteAtlas {
  path: string;
  sprite: Sprite;
  texture: THREE.Texture;
  /** Per frame: uv rect (u0, v0, u1, v1), size in pixels and origin. */
  frames: { u0: number; v0: number; u1: number; v1: number; w: number; h: number; ox: number; oy: number }[];
  /** 'additive' for additive sprites, 'alpha' otherwise. */
  blend: 'additive' | 'alpha';
}

/** Build an atlas from RGBA frames. */
export function makeAtlas(path: string, sprite: Sprite, gamma: boolean): SpriteAtlas {
  const n = Math.max(1, sprite.frames.length);
  const cw = Math.max(1, ...sprite.frames.map((f) => f.width));
  const chh = Math.max(1, ...sprite.frames.map((f) => f.height));
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const W = cols * (cw + 2), H = rows * (chh + 2);
  const data = new Uint8Array(W * H * 4);
  const gt = texGammaTable();
  const frames: SpriteAtlas['frames'] = [];
  sprite.frames.forEach((f, i) => {
    const cx = (i % cols) * (cw + 2) + 1, cy = Math.floor(i / cols) * (chh + 2) + 1;
    for (let y = 0; y < f.height; y++) {
      for (let x = 0; x < f.width; x++) {
        const s = (y * f.width + x) * 4, d = ((cy + y) * W + cx + x) * 4;
        data[d] = gamma ? gt[f.rgba[s]] : f.rgba[s];
        data[d + 1] = gamma ? gt[f.rgba[s + 1]] : f.rgba[s + 1];
        data[d + 2] = gamma ? gt[f.rgba[s + 2]] : f.rgba[s + 2];
        data[d + 3] = f.rgba[s + 3];
      }
    }
    frames.push({
      u0: cx / W, v0: cy / H, u1: (cx + f.width) / W, v1: (cy + f.height) / H,
      w: f.width, h: f.height, ox: f.originX, oy: f.originY,
    });
  });
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return { path, sprite, texture: tex, frames, blend: sprite.texFormat === 1 ? 'additive' : 'alpha' };
}

/** A soft round puff, used when the game's smoke puff sprite is missing. */
export function generatedPuff(): Sprite {
  const S = 64;
  const rgba = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5) / S * 2 - 1, dy = (y + 0.5) / S * 2 - 1;
      const r = Math.hypot(dx, dy);
      const a = Math.max(0, 1 - r) ** 1.6;
      const i = (y * S + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = 255;
      rgba[i + 3] = Math.round(a * 255);
    }
  }
  return { type: 2, texFormat: 2, maxWidth: S, maxHeight: S, frames: [{ width: S, height: S, originX: -S / 2, originY: S / 2, rgba }] };
}

/** A small round dot with a soft edge: one engine particle (blood, wall dust). */
export function generatedDot(): Sprite {
  const S = 16;
  const rgba = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const r = Math.hypot((x + 0.5) / S * 2 - 1, (y + 0.5) / S * 2 - 1);
      const i = (y * S + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = 255;
      rgba[i + 3] = Math.round(Math.max(0, Math.min(1, (1 - r) * 4)) * 255);
    }
  }
  return { type: 2, texFormat: 2, maxWidth: S, maxHeight: S, frames: [{ width: S, height: S, originX: -S / 2, originY: S / 2, rgba }] };
}

/** A white radial glow (flashbang pop, bomb light). */
export function generatedGlow(): Sprite {
  const S = 64;
  const rgba = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5) / S * 2 - 1, dy = (y + 0.5) / S * 2 - 1;
      const r = Math.hypot(dx, dy);
      const v = Math.max(0, 1 - r) ** 2;
      const i = (y * S + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = Math.round(v * 255);
      rgba[i + 3] = 255;
    }
  }
  return { type: 2, texFormat: 1, maxWidth: S, maxHeight: S, frames: [{ width: S, height: S, originX: -S / 2, originY: S / 2, rgba }] };
}

export class SpriteCache {
  private fs: GameFS;
  private ready = new Map<string, SpriteAtlas | null>();
  private pending = new Map<string, Promise<SpriteAtlas | null>>();

  constructor(fs: GameFS) {
    this.fs = fs;
  }

  get(path: string): SpriteAtlas | null {
    const key = normalizeGamePath(path);
    const r = this.ready.get(key);
    if (r !== undefined) return r;
    void this.load(key);
    return null;
  }

  /** Register a generated sprite under a made-up name. */
  put(name: string, sprite: Sprite): SpriteAtlas {
    const a = makeAtlas(name, sprite, false);
    this.ready.set(name, a);
    return a;
  }

  load(path: string): Promise<SpriteAtlas | null> {
    const key = normalizeGamePath(path);
    const r = this.ready.get(key);
    if (r !== undefined) return Promise.resolve(r);
    let p = this.pending.get(key);
    if (!p) {
      p = this.fs.read(key).then((bytes) => {
        let a: SpriteAtlas | null = null;
        if (bytes) {
          try { a = makeAtlas(key, parseSprite(bytes), true); } catch (err) {
            console.warn(`[viewer] sprite ${key}: ${(err as Error).message}`);
          }
        } else {
          console.warn(`[viewer] sprite not found: ${key}`);
        }
        this.ready.set(key, a);
        this.pending.delete(key);
        return a;
      });
      this.pending.set(key, p);
    }
    return p;
  }

  /** Try the sprites again that were not there (their files may have arrived). */
  retryMissing(): void {
    for (const [key, a] of [...this.ready]) if (!a) this.ready.delete(key);
  }

  dispose(): void {
    for (const a of this.ready.values()) a?.texture.dispose();
    this.ready.clear();
  }
}

const BB_VERTEX = /* glsl */ `
attribute vec4 color;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = uv;
  vColor = color;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;
const BB_FRAGMENT = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 t = texture2D(map, vUv);
#if defined(ADDITIVE)
  gl_FragColor = vec4(t.rgb * vColor.rgb * (vColor.a * t.a), 1.0);
#elif defined(OCCLUDE)
  // x-ray occluder: only the thick part of the sprite counts as hiding what is behind it
  if (t.a * vColor.a < OCCLUDE) discard;
  gl_FragColor = vec4(0.0);
#else
  if (t.a * vColor.a < 0.004) discard;
  gl_FragColor = vec4(t.rgb * vColor.rgb, t.a * vColor.a);
#endif
}
`;

export type BillboardOrient = 'parallel' | 'upright' | 'oriented';

export interface BillboardItem {
  center: [number, number, number];
  /** World units per sprite pixel. */
  scale: number;
  frame: number;
  /** Rotation in the view plane, degrees. */
  roll: number;
  color: [number, number, number];
  alpha: number;
  orient: BillboardOrient;
  /** For 'oriented': right and up axes. */
  axes?: { right: THREE.Vector3; up: THREE.Vector3 };
}

/** Quads of one sprite atlas, rebuilt every frame. */
export class BillboardBatch {
  readonly mesh: THREE.Mesh;
  private atlas: SpriteAtlas;
  private items: BillboardItem[] = [];
  private cap = 0;
  private geo = new THREE.BufferGeometry();

  readonly blend: 'additive' | 'alpha';
  /** Twin of the quads for the x-ray scene (see occluder()), or null. */
  private occ: THREE.Mesh | null = null;

  constructor(atlas: SpriteAtlas, blend: 'additive' | 'alpha', opts: { depthTest?: boolean; polygonOffset?: boolean } = {}) {
    this.atlas = atlas;
    this.blend = blend;
    const additive = blend === 'additive';
    const mat = new THREE.ShaderMaterial({
      vertexShader: BB_VERTEX,
      fragmentShader: BB_FRAGMENT,
      defines: additive ? { ADDITIVE: '1' } : {},
      uniforms: { map: { value: atlas.texture } },
      transparent: true,
      depthWrite: false,
      depthTest: opts.depthTest ?? true,
      polygonOffset: opts.polygonOffset ?? false,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.ensure(16);
  }

  private ensure(n: number): void {
    if (n <= this.cap) return;
    this.cap = Math.max(n, this.cap * 2);
    this.geo.dispose();
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.cap * 4 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.cap * 4 * 2), 2).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.cap * 4 * 4), 4).setUsage(THREE.DynamicDrawUsage));
    const idx = new Uint32Array(this.cap * 6);
    for (let i = 0; i < this.cap; i++) {
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    this.mesh.geometry = this.geo;
    if (this.occ) this.occ.geometry = this.geo;
  }

  /**
   * A twin of these quads for the x-ray scene: where the sprite is thicker than `minAlpha` and in
   * front of everything else, it clears the x-ray's "player visible" stencil, so a player hidden only
   * by it (smoke) glows like one hidden by a wall. Draw it after the x-ray marker, before the depth reset.
   */
  occluder(minAlpha: number, renderOrder: number): THREE.Mesh {
    if (this.occ) return this.occ;
    const mat = new THREE.ShaderMaterial({
      vertexShader: BB_VERTEX,
      fragmentShader: BB_FRAGMENT,
      defines: { OCCLUDE: minAlpha.toFixed(3) },
      uniforms: { map: { value: this.atlas.texture } },
      colorWrite: false,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });
    mat.stencilWrite = true;
    mat.stencilFunc = THREE.AlwaysStencilFunc;
    mat.stencilRef = 0;
    mat.stencilFail = THREE.KeepStencilOp;
    mat.stencilZFail = THREE.KeepStencilOp;
    mat.stencilZPass = THREE.ZeroStencilOp;
    this.occ = new THREE.Mesh(this.geo, mat);
    this.occ.frustumCulled = false;
    this.occ.matrixAutoUpdate = false;
    this.occ.renderOrder = renderOrder;
    this.occ.visible = this.mesh.visible;
    return this.occ;
  }

  clear(): void {
    this.items.length = 0;
  }

  add(item: BillboardItem): void {
    this.items.push(item);
  }

  get count(): number { return this.items.length; }

  /** Squared distance from a point to the nearest quad of this frame (Infinity when empty). */
  nearest(x: number, y: number, z: number): number {
    let best = Infinity;
    for (const it of this.items) {
      const d = (it.center[0] - x) ** 2 + (it.center[1] - y) ** 2 + (it.center[2] - z) ** 2;
      if (d < best) best = d;
    }
    return best;
  }

  /** Write the quads for this camera (sorted far to near) and hide the mesh when empty. */
  build(camera: THREE.Camera): void {
    const items = this.items;
    this.mesh.visible = items.length > 0;
    if (this.occ) this.occ.visible = this.mesh.visible;
    if (!items.length) return;
    this.ensure(items.length);
    const cp = camera.position;
    const camRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const d2 = (it: BillboardItem) => (it.center[0] - cp.x) ** 2 + (it.center[1] - cp.y) ** 2 + (it.center[2] - cp.z) ** 2;
    if (this.blend !== 'additive') items.sort((a, b) => d2(b) - d2(a));
    const pos = this.geo.getAttribute('position') as THREE.BufferAttribute;
    const uv = this.geo.getAttribute('uv') as THREE.BufferAttribute;
    const col = this.geo.getAttribute('color') as THREE.BufferAttribute;
    const P = pos.array as Float32Array, U = uv.array as Float32Array, C = col.array as Float32Array;
    const right = new THREE.Vector3(), up = new THREE.Vector3();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const fr = this.atlas.frames[Math.max(0, Math.min(this.atlas.frames.length - 1, Math.floor(it.frame)))];
      if (it.orient === 'oriented' && it.axes) {
        right.copy(it.axes.right); up.copy(it.axes.up);
      } else if (it.orient === 'upright') {
        up.set(0, 0, 1);
        right.set(it.center[0] - cp.x, it.center[1] - cp.y, 0);
        // right = up x forward (perpendicular to the view direction, horizontal)
        right.set(right.y, -right.x, 0).normalize();
        if (right.lengthSq() < 0.5) right.copy(camRight);
      } else {
        right.copy(camRight); up.copy(camUp);
      }
      if (it.roll) {
        const r = (it.roll * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
        const rx = right.clone().multiplyScalar(c).addScaledVector(up, s);
        const ux = up.clone().multiplyScalar(c).addScaledVector(right, -s);
        right.copy(rx); up.copy(ux);
      }
      // Sprite frame origin: (ox, oy) is the top-left corner relative to the entity origin, y up.
      const x0 = fr.ox * it.scale, x1 = (fr.ox + fr.w) * it.scale;
      const y0 = (fr.oy - fr.h) * it.scale, y1 = fr.oy * it.scale;
      const corners: [number, number, number, number][] = [
        [x0, y0, fr.u0, fr.v1], [x1, y0, fr.u1, fr.v1], [x1, y1, fr.u1, fr.v0], [x0, y1, fr.u0, fr.v0],
      ];
      for (let k = 0; k < 4; k++) {
        const [x, y, u, v] = corners[k];
        const o = (i * 4 + k) * 3;
        P[o] = it.center[0] + right.x * x + up.x * y;
        P[o + 1] = it.center[1] + right.y * x + up.y * y;
        P[o + 2] = it.center[2] + right.z * x + up.z * y;
        U[(i * 4 + k) * 2] = u; U[(i * 4 + k) * 2 + 1] = v;
        const c = (i * 4 + k) * 4;
        C[c] = it.color[0]; C[c + 1] = it.color[1]; C[c + 2] = it.color[2]; C[c + 3] = it.alpha;
      }
    }
    pos.needsUpdate = true; uv.needsUpdate = true; col.needsUpdate = true;
    pos.addUpdateRange(0, items.length * 12); uv.addUpdateRange(0, items.length * 8); col.addUpdateRange(0, items.length * 16);
    this.geo.setDrawRange(0, items.length * 6);
  }

  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
    if (this.occ) {
      (this.occ.material as THREE.Material).dispose();
      this.occ.removeFromParent();
    }
  }
}
