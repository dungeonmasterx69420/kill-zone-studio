// Decals (bullet holes, blood, scorch marks): textures from the game's decals.wad and one mesh
// per texture holding the polygons the map module cut out for every decal on screen.
//
// decals.wad pictures are 8-bit with a palette, used two ways (as the engine does): when the last
// palette colour is pure blue the picture is a normal one with blue = see-through; otherwise the
// last palette colour is the decal's colour and the pixel value is its opacity.
import * as THREE from 'three';
import type { GameFS } from '../core/gamefs.ts';
import { cString } from '../core/gamefs.ts';
import { parseWad, type Wad } from '../formats/wad.ts';
import { parseHpk, type HpkFile } from '../formats/hpk.ts';
import type { DemoTimeline } from '../contract/types.ts';
import { texCurve } from './lighting.ts';

export interface DecalTexture {
  name: string;
  width: number;
  height: number;
  texture: THREE.DataTexture;
}

export class DecalLibrary {
  private fs: GameFS;
  private wad: Wad | null = null;
  private loading: Promise<void> | null = null;
  private cache = new Map<string, DecalTexture | null>();
  /** decals.wad has been read (or is missing: then every lookup gives null). */
  ready = false;

  constructor(fs: GameFS) {
    this.fs = fs;
  }

  load(): Promise<void> {
    this.loading ??= this.fs.read('decals.wad').then((bytes) => {
      if (bytes) {
        try { this.wad = parseWad(bytes); } catch (err) {
          console.warn(`[viewer] decals.wad: ${(err as Error).message}`);
        }
      } else {
        console.warn('[viewer] decals.wad not found: no bullet holes or blood marks');
      }
      this.ready = true;
    });
    return this.loading;
  }

  get(name: string): DecalTexture | null {
    const key = name.toLowerCase();
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (!this.ready) return null;
    let out: DecalTexture | null = null;
    const rec = this.wad?.lump(key) ?? null;
    if (rec) {
      try { out = decode(key, rec); } catch (err) {
        console.warn(`[viewer] decal ${key}: ${(err as Error).message}`);
      }
    }
    this.cache.set(key, out);
    return out;
  }

  dispose(): void {
    for (const d of this.cache.values()) d?.texture.dispose();
    this.cache.clear();
  }
}

function decode(name: string, rec: Uint8Array): DecalTexture {
  const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const width = dv.getUint32(16, true), height = dv.getUint32(20, true);
  const ofs0 = dv.getUint32(24, true), ofs3 = dv.getUint32(36, true);
  const pixels = width * height;
  if (!width || !height || width > 1024 || height > 1024) throw new Error(`bad size ${width}x${height} (${cString(rec, 0, 16)})`);
  if (!ofs0 || ofs0 + pixels > rec.length) throw new Error('no pixel data');
  let pal = ofs3 + (width >> 3) * (height >> 3) + 2;
  if (!ofs3 || pal + 768 > rec.length) pal = ofs0 + pixels + (pixels >> 2) + (pixels >> 4) + (pixels >> 6) + 2;
  if (pal + 768 > rec.length) throw new Error('no palette');
  const masked = rec[pal + 765] === 0 && rec[pal + 766] === 0 && rec[pal + 767] === 255;
  const rgba = new Uint8Array(pixels * 4);
  const cr = texCurve(rec[pal + 765]), cg = texCurve(rec[pal + 766]), cb = texCurve(rec[pal + 767]);
  for (let i = 0; i < pixels; i++) {
    const p = rec[ofs0 + i];
    if (masked) {
      rgba[i * 4] = texCurve(rec[pal + p * 3]); rgba[i * 4 + 1] = texCurve(rec[pal + p * 3 + 1]); rgba[i * 4 + 2] = texCurve(rec[pal + p * 3 + 2]);
      rgba[i * 4 + 3] = p === 255 ? 0 : 255;
    } else {
      rgba[i * 4] = cr; rgba[i * 4 + 1] = cg; rgba[i * 4 + 2] = cb; rgba[i * 4 + 3] = p;
    }
  }
  const texture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return { name, width, height, texture };
}

/**
 * Spray logos. A player's logo is a small WAD file his game uploads to the server; the server tells
 * every other game its MD5, and each game keeps the files it received in custom.hpk. A demo only
 * holds the MD5 (and only for players whose logo was announced while it was recording), so a logo
 * can be drawn when this computer's custom.hpk has that file, which is also when the game itself
 * would draw it on playback. The recorder's own logo is never announced to him: it is the
 * tempdecal.wad in his game folder.
 */
export class SprayLogos {
  private fs: GameFS;
  private tl: DemoTimeline | null = null;
  /** Per player: the logos announced for him, in time order. */
  private announced = new Map<number, { time: number; md5: string }[]>();
  private hpk: HpkFile | null = null;
  private own: Uint8Array | null = null;
  private loading: Promise<void> | null = null;
  private loaded = false;
  private cache = new Map<string, DecalTexture | null>();

  constructor(fs: GameFS) {
    this.fs = fs;
  }

  setTimeline(tl: DemoTimeline | null): void {
    this.tl = tl;
    this.announced.clear();
    for (const e of tl?.effects ?? []) {
      if (e.type !== 'other' || e.data?.te !== 'logo' || !e.slot) continue;
      let list = this.announced.get(e.slot);
      if (!list) this.announced.set(e.slot, (list = []));
      list.push({ time: e.time, md5: String(e.data.md5 ?? '') });
    }
  }

  /** Read the stored logos (only when the demo has sprays). */
  load(): Promise<void> {
    const tl = this.tl;
    if (!tl || !tl.effects.some((e) => e.type === 'other' && e.data?.te === 'spray')) return Promise.resolve();
    this.loading ??= Promise.all([this.fs.read('custom.hpk'), this.fs.read('tempdecal.wad')]).then(([hpk, own]) => {
      if (hpk) {
        try { this.hpk = parseHpk(hpk); } catch (err) {
          console.warn(`[viewer] custom.hpk: ${(err as Error).message}`);
        }
      }
      this.own = own;
      this.loaded = true;
    });
    return this.loading;
  }

  /** The logo a player sprays at a time, null when its picture is not known. */
  forPlayer(slot: number, time: number): DecalTexture | null {
    const tl = this.tl;
    if (!tl || !slot || !this.loaded) return null;
    let md5 = '';
    for (const a of this.announced.get(slot) ?? []) if (a.time <= time) md5 = a.md5;
    const own = !md5 && slot === tl.info.recorderSlot && !tl.info.hltv;
    const key = own ? 'own' : md5;
    if (!key) return null;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const file = own ? this.own : this.hpk?.get(md5) ?? null;
    let out: DecalTexture | null = null;
    if (file) {
      try {
        const wad = parseWad(file);
        const first = wad.lumps.keys().next().value;
        const rec = first ? wad.lump(first) : null;
        if (rec) out = decode(`spray:${key}`, rec);
      } catch (err) {
        console.warn(`[viewer] spray logo ${key}: ${(err as Error).message}`);
      }
    }
    this.cache.set(key, out);
    return out;
  }

  dispose(): void {
    for (const d of this.cache.values()) d?.texture.dispose();
    this.cache.clear();
  }
}

const DECAL_VERTEX = /* glsl */ `
attribute vec3 color;
varying vec2 vUv;
varying vec3 vLight;
void main() {
  vUv = uv;
  vLight = color;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;
const DECAL_FRAGMENT = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec3 vLight;
void main() {
  vec4 t = texture2D(map, vUv);
  if (t.a < 0.004) discard;
  gl_FragColor = vec4(t.rgb * vLight, t.a);
}
`;

/**
 * One decal to draw: its texture, its polygons (x, y, z, u, v per corner) in world space and the
 * light of the wall under it (as drawn, 0..1; the game draws decals under the lightmap).
 */
export interface DecalDraw { tex: DecalTexture; polys: Float32Array[]; light?: [number, number, number] }

interface Layer { mesh: THREE.Mesh; geo: THREE.BufferGeometry; cap: number; verts: number; tris: number }

/** Every decal on screen, one draw call per decal texture. Rebuilt only when the set changes. */
export class DecalBatch {
  private scene: THREE.Object3D;
  private layers = new Map<string, Layer>();

  constructor(scene: THREE.Object3D) {
    this.scene = scene;
  }

  private layer(tex: DecalTexture): Layer {
    let l = this.layers.get(tex.name);
    if (!l) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: DECAL_VERTEX, fragmentShader: DECAL_FRAGMENT, uniforms: { map: { value: tex.texture } },
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
      });
      const geo = new THREE.BufferGeometry();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = -10;   // before smoke and other sprites
      this.scene.add(mesh);
      l = { mesh, geo, cap: 0, verts: 0, tris: 0 };
      this.layers.set(tex.name, l);
    }
    return l;
  }

  set(list: DecalDraw[]): void {
    const need = new Map<string, { tex: DecalTexture; verts: number; tris: number; polys: Float32Array[]; lights: ([number, number, number] | undefined)[] }>();
    for (const d of list) {
      let n = need.get(d.tex.name);
      if (!n) need.set(d.tex.name, (n = { tex: d.tex, verts: 0, tris: 0, polys: [], lights: [] }));
      for (const p of d.polys) {
        const c = p.length / 5;
        if (c < 3) continue;
        n.verts += c;
        n.tris += c - 2;
        n.polys.push(p);
        n.lights.push(d.light);
      }
    }
    for (const [name, l] of this.layers) if (!need.has(name)) l.mesh.visible = false;
    for (const n of need.values()) {
      const l = this.layer(n.tex);
      if (n.verts > l.cap) {
        l.cap = Math.max(n.verts, l.cap * 2, 256);
        l.geo.dispose();
        l.geo = new THREE.BufferGeometry();
        l.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(l.cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
        l.geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(l.cap * 2), 2).setUsage(THREE.DynamicDrawUsage));
        l.geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(l.cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
        l.geo.setIndex(new THREE.BufferAttribute(new Uint32Array(l.cap * 3), 1).setUsage(THREE.DynamicDrawUsage));
        l.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
        l.mesh.geometry = l.geo;
      }
      const pos = l.geo.getAttribute('position') as THREE.BufferAttribute;
      const uv = l.geo.getAttribute('uv') as THREE.BufferAttribute;
      const col = l.geo.getAttribute('color') as THREE.BufferAttribute;
      const index = l.geo.getIndex()!;
      const P = pos.array as Float32Array, U = uv.array as Float32Array, C = col.array as Float32Array, I = index.array as Uint32Array;
      let v = 0, k = 0;
      n.polys.forEach((p, pi) => {
        const c = p.length / 5;
        const light = n.lights[pi];
        for (let i = 0; i < c; i++) {
          P[(v + i) * 3] = p[i * 5]; P[(v + i) * 3 + 1] = p[i * 5 + 1]; P[(v + i) * 3 + 2] = p[i * 5 + 2];
          U[(v + i) * 2] = p[i * 5 + 3]; U[(v + i) * 2 + 1] = p[i * 5 + 4];
          C[(v + i) * 3] = light ? light[0] : 1; C[(v + i) * 3 + 1] = light ? light[1] : 1; C[(v + i) * 3 + 2] = light ? light[2] : 1;
        }
        for (let i = 1; i < c - 1; i++) { I[k++] = v; I[k++] = v + i; I[k++] = v + i + 1; }
        v += c;
      });
      pos.needsUpdate = true; uv.needsUpdate = true; col.needsUpdate = true; index.needsUpdate = true;
      l.geo.setDrawRange(0, k);
      l.mesh.visible = k > 0;
    }
  }

  dispose(): void {
    for (const l of this.layers.values()) {
      l.geo.dispose();
      (l.mesh.material as THREE.Material).dispose();
      l.mesh.removeFromParent();
    }
    this.layers.clear();
  }
}
