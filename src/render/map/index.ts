// Map loading and the MapModel implementation (module B).
//
//   const map = await loadMap(fs, 'de_inferno', (f) => bar(f));
//   scene.add(map.world); if (map.sky) scene.add(map.sky);
//   every frame: map.setTime(opts.time); map.sky?.position.copy(camera.position);
//
// Coordinates are GoldSrc units, Z up. Colours are display space (see materials.ts).
import * as THREE from 'three';
import type { MapModel } from '../../contract/modules.ts';
import type { Vec3 } from '../../contract/types.ts';
import type { GameFS } from '../../core/gamefs.ts';
import { parseBsp, type BspFile } from '../../formats/bsp.ts';
import { buildGammaTables, DEFAULT_GAMMA, gammaFromCvars, type GammaSettings, type GammaTables } from './gamma.ts';
import { readCvars } from '../../hud/formats.ts';
import { buildLightmapAtlas, computeSurfaces, fillLightmapAtlas, lightStyleScale, type LightmapAtlas } from './lightmap.ts';
import { loadMapTextures, type MapTextureSet } from './textures.ts';
import { buildModelGeometry, type ModelGeometry, type SurfaceGroup } from './geometry.ts';
import {
  createSharedUniforms, createSkyBoxMaterial, createSkyFaceMaterial, createSurfaceMaterial, createWaterMaterial,
  type SharedUniforms,
} from './materials.ts';
import { loadSky, type SkyTextures } from './sky.ts';
import { LightProbe, WorldTracer } from './trace.ts';
import { SurfaceQueries } from './surfaces.ts';

export { DEFAULT_GAMMA, buildGammaTables } from './gamma.ts';
export type { GammaSettings, GammaTables } from './gamma.ts';

export interface MapLoadOptions {
  /** Sky name from the demo (svc_newmovevars); overrides the worldspawn "skyname" key. */
  skyName?: string;
  /** Colour curve; without it the player's own gamma and brightness from their config files (see gamma.ts). */
  gamma?: Partial<GammaSettings>;
  /** Anisotropic filtering of world textures; the user's config has gl_ansio 0 (= 1). */
  anisotropy?: number;
  /** The server's light style patterns (style number -> pattern), from the demo. Without them every style is on. */
  lightStyles?: Map<number, string>;
}

export interface MapStats {
  loadMs: number;
  fetchMs: number;
  parseMs: number;
  textureMs: number;
  geometryMs: number;
  bspBytes: number;
  faces: number;
  worldFaces: number;
  worldTriangles: number;
  worldDrawCalls: number;
  brushModels: number;
  texturesUsed: number;
  texturesEmbedded: number;
  missingTextures: string[];
  missingFaces: number;
  wadsUsed: string[];
  wadsMissing: string[];
  lightmapPages: string[];
  lightmapBadFaces: number;
  skyName: string;
  skyMissing: string[];
  animatedSequences: number;
}

/** Brush entities the game never draws (or draws with render amount 0). createBrushModel returns null. */
export function isHiddenBrushClass(cls: string): boolean {
  if (cls.startsWith('trigger_') || cls.startsWith('env_') || cls.startsWith('game_') || cls.startsWith('info_')) return true;
  return HIDDEN_CLASSES.has(cls);
}
const HIDDEN_CLASSES = new Set([
  'func_buyzone', 'func_bomb_target', 'func_hostage_rescue', 'func_escapezone', 'func_vip_safetyzone',
  'func_ladder', 'func_friction', 'func_mortar_field', 'func_monsterclip', 'func_grencatch',
  'func_weaponcheck', 'func_traincontrols', 'func_clip', 'func_nobuild', 'func_noclip',
]);

/** Drawn brush entities that bullets and players pass through. */
const NON_SOLID_CLASSES = new Set(['func_illusionary', 'func_water', 'func_rain', 'func_snow']);

const NORMAL_RENDER = { mode: 0, amt: 255, color: [255, 255, 255] as Vec3 };

export class BspMap implements MapModel {
  readonly name: string;
  readonly world: THREE.Group;
  readonly sky: THREE.Object3D | null;
  readonly entities: Record<string, string>[];
  readonly bounds: { min: Vec3; max: Vec3 };
  readonly bsp: BspFile;
  readonly stats: MapStats;
  private gammaTables: GammaTables;
  /** Brush model index -> classname of the entity using it ("" when no entity uses it). */
  readonly modelClass: string[];
  /** Brush model index -> the entity lump entry using it (null when none). */
  readonly modelEntity: (Record<string, string> | null)[];

  private shared: SharedUniforms;
  private texSet: MapTextureSet;
  private atlas: LightmapAtlas;
  private lightmapTextures: THREE.DataTexture[];
  private skyTex: SkyTextures | null;
  private sharedMaterials = new Map<string, THREE.ShaderMaterial>();
  private ownMaterials = new Set<THREE.Material>();
  private modelGeometry = new Map<number, ModelGeometry>();
  private tracer: WorldTracer;
  private surfaces: SurfaceQueries;
  private probe: LightProbe;
  private disposed = false;

  constructor(init: {
    name: string; bsp: BspFile; gamma: GammaTables; texSet: MapTextureSet; atlas: LightmapAtlas;
    sky: SkyTextures | null; stats: MapStats; faceLit: Uint8Array;
  }) {
    this.name = init.name;
    this.bsp = init.bsp;
    this.gammaTables = init.gamma;
    this.texSet = init.texSet;
    this.atlas = init.atlas;
    this.skyTex = init.sky;
    this.stats = init.stats;
    this.entities = init.bsp.entities;
    const m0 = init.bsp.models[0];
    this.bounds = { min: [m0.mins[0], m0.mins[1], m0.mins[2]], max: [m0.maxs[0], m0.maxs[1], m0.maxs[2]] };
    this.shared = createSharedUniforms();
    this.lightmapTextures = init.atlas.pages.map((p) => {
      const t = new THREE.DataTexture(p.data, p.width, p.height, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearFilter;
      t.generateMipmaps = false;
      t.wrapS = THREE.ClampToEdgeWrapping;
      t.wrapT = THREE.ClampToEdgeWrapping;
      t.flipY = false;
      t.colorSpace = THREE.NoColorSpace;
      t.needsUpdate = true;
      return t;
    });
    this.tracer = new WorldTracer(init.bsp);
    const faceUse = new Uint8Array(init.bsp.faceTexinfo.length);
    for (let f = 0; f < faceUse.length; f++) {
      const kind = init.texSet.textures[init.bsp.texinfoMiptex[init.bsp.faceTexinfo[f]]]?.kind;
      faceUse[f] = kind === 'normal' || kind === 'alpha' ? 1 : kind === 'sky' ? 2 : 0;
    }
    this.surfaces = new SurfaceQueries(init.bsp, (f) => (faceUse[f] === 1 ? 'solid' : faceUse[f] === 2 ? 'sky' : 'none'));
    this.probe = new LightProbe(init.bsp, init.atlas.surf, init.gamma, init.faceLit);

    this.modelClass = new Array<string>(init.bsp.models.length).fill('');
    this.modelEntity = new Array<Record<string, string> | null>(init.bsp.models.length).fill(null);
    for (const e of init.bsp.entities) {
      const mm = /^\*(\d+)$/.exec(e.model ?? '');
      if (!mm) continue;
      const i = Number(mm[1]);
      if (i > 0 && i < this.modelClass.length) { this.modelClass[i] = e.classname ?? ''; this.modelEntity[i] = e; }
    }

    // world = model 0
    const t0 = performance.now();
    const wg = this.geometryOf(0);
    this.world = new THREE.Group();
    this.world.name = `world:${this.name}`;
    let tris = 0;
    for (const g of wg.groups) {
      const mat = this.sharedMaterial(g);
      if (!mat) continue;
      const mesh = new THREE.Mesh(g.geometry, mat);
      mesh.name = g.texture ? g.texture.name : 'sky';
      mesh.userData.bspSurface = g;
      mesh.matrixAutoUpdate = false;
      this.world.add(mesh);
      tris += g.triangles;
    }
    this.world.matrixAutoUpdate = false;
    this.world.updateMatrixWorld(true);
    this.stats.worldTriangles = tris;
    this.stats.worldDrawCalls = this.world.children.length;
    this.stats.missingFaces = wg.missingFaces;
    this.stats.geometryMs += performance.now() - t0;

    // camera-centred sky box (the viewer moves it to the camera every frame)
    if (this.skyTex) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(64, 64, 64), createSkyBoxMaterial(this.skyTex.texture, this.skyTex.size));
      box.name = `sky:${this.skyTex.name}`;
      box.renderOrder = -1000;
      box.frustumCulled = false;
      this.sky = box;
    } else {
      this.sky = null;
    }
  }

  /** Drive water turbulence and animated ("+0..") textures from a time in seconds (the demo time). */
  setTime(t: number): void {
    this.shared.uTime.value = t;
    this.texSet.setTime(t);
  }

  /** Current colour settings. */
  get gamma(): GammaSettings {
    return { ...this.gammaTables.settings };
  }

  /**
   * Re-bake textures, lightmaps and sky with other colour settings (e.g. a brightness option).
   * Takes ~100-300 ms on a big map; lightAt follows the new curve too.
   */
  setGamma(settings: Partial<GammaSettings>): void {
    if (this.disposed) return;
    this.gammaTables = buildGammaTables({ ...this.gammaTables.settings, ...settings });
    this.texSet.applyGamma(this.gammaTables);
    fillLightmapAtlas(this.bsp, this.atlas, this.gammaTables);
    for (const t of this.lightmapTextures) t.needsUpdate = true;
    this.skyTex?.applyColorMap(this.gammaTables.tex);
    this.probe.setTables(this.gammaTables);
  }

  /** Debug views for the test page: 0 normal, 1 lightmap only, 2 texture only. */
  setDebugView(mode: 0 | 1 | 2): void {
    this.shared.uDebug.value = mode;
  }

  /** Classname of the entity using brush model *index ("" if none). */
  modelClassName(index: number): string {
    return this.modelClass[index] ?? '';
  }

  private geometryOf(model: number): ModelGeometry {
    let g = this.modelGeometry.get(model);
    if (!g) {
      g = buildModelGeometry(this.bsp, model, this.atlas, this.texSet);
      this.modelGeometry.set(model, g);
    }
    return g;
  }

  private sharedMaterial(g: SurfaceGroup): THREE.ShaderMaterial | null {
    if (g.kind === 'sky') {
      if (!this.skyTex) return null;
      let m = this.sharedMaterials.get('sky');
      if (!m) { m = createSkyFaceMaterial(this.skyTex.texture, this.skyTex.size); this.sharedMaterials.set('sky', m); }
      return m;
    }
    const tex = g.texture!;
    const key = `${tex.index}|${g.lmPage}|${g.kind}`;
    let m = this.sharedMaterials.get(key);
    if (!m) {
      m = this.newSurfaceMaterial(g);
      this.sharedMaterials.set(key, m);
    }
    return m;
  }

  private newSurfaceMaterial(g: SurfaceGroup): THREE.ShaderMaterial {
    const tex = g.texture!;
    if (g.kind === 'water') return createWaterMaterial(this.shared, tex.uniform, tex.width, tex.height);
    return createSurfaceMaterial(this.shared, {
      map: tex.uniform,
      lightmap: this.lightmapTextures[Math.max(0, g.lmPage)] ?? null,
      alphaTest: g.kind === 'alpha',
      fullbright: false,
    });
  }

  createBrushModel(index: number): THREE.Object3D | null {
    if (this.disposed || !Number.isInteger(index) || index <= 0 || index >= this.bsp.models.length) return null;
    const cls = this.modelClass[index];
    if (cls && isHiddenBrushClass(cls)) return null;
    const mg = this.geometryOf(index);
    const group = new THREE.Group();
    group.name = `*${index}${cls ? ` ${cls}` : ''}`;
    group.userData.bspModel = index;
    group.userData.classname = cls;
    for (const g of mg.groups) {
      if (g.kind === 'sky') continue;
      const mat = this.sharedMaterial(g);
      if (!mat) continue;
      const mesh = new THREE.Mesh(g.geometry, mat);
      mesh.name = g.texture?.name ?? '';
      mesh.userData.bspSurface = g;
      group.add(mesh);
    }
    if (!group.children.length) return null;
    // Start with the render settings of the entity lump; the viewer overrides them with the demo's.
    const ent = this.modelEntity[index];
    const r = ent ? entityRender(ent) : NORMAL_RENDER;
    if (r.mode !== 0) this.applyRender(group, r.mode, r.amt, r.color);
    return group;
  }

  applyRender(obj: THREE.Object3D, renderMode: number, renderAmt: number, renderColor: Vec3): void {
    const mode = renderMode | 0;
    const blend = mode === 1 || mode === 2 || mode === 3 || mode === 5;
    const alpha = Math.min(1, Math.max(0, renderAmt / 255));
    // GoldSrc skips non-normal entities with render amount 0 entirely.
    const visible = mode === 0 || renderAmt > 0;
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const g = mesh.userData?.bspSurface as SurfaceGroup | undefined;
      if (!mesh.isMesh || !g || g.kind === 'sky') return;
      let mat = mesh.material as THREE.ShaderMaterial;
      if (!mesh.userData.ownMaterial) {
        if (mode === 0) return; // still the shared normal material
        mat = this.newSurfaceMaterial(g);
        mesh.material = mat;
        mesh.userData.ownMaterial = true;
        this.ownMaterials.add(mat);
      }
      mat.visible = visible;
      mat.transparent = blend;
      mat.depthWrite = !blend;
      mat.blending = mode === 5 ? THREE.AdditiveBlending : THREE.NormalBlending;
      const u = mat.uniforms;
      if (u.uAlpha) u.uAlpha.value = blend ? alpha : 1;
      if (g.kind !== 'water') {
        // lightmaps only for normal and solid (alpha-test) modes, as R_BlendLightmaps
        u.uUseLightmap.value = mode === 0 || mode === 4 ? 1 : 0;
        u.uColorMode.value = mode === 1 ? 1 : 0;
        (u.uColor.value as THREE.Vector3).set(renderColor[0] / 255, renderColor[1] / 255, renderColor[2] / 255);
        u.uAlphaRef.value = g.kind === 'alpha' || mode === 4 ? 0.25 : 0;
      }
    });
  }

  traceLine(start: Vec3, end: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null } {
    return this.tracer.trace(start, end);
  }

  traceModel(model: number, start: Vec3, end: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null } {
    const head = this.tracer.modelHead(model);
    if (head < 0) return { fraction: 1, endPos: [end[0], end[1], end[2]], normal: null };
    return this.tracer.trace(start, end, head);
  }

  textureAt(model: number, start: Vec3, end: Vec3): string {
    const f = this.surfaces.faceAt(model, start, end);
    return f < 0 ? '' : this.surfaces.textureName(f);
  }

  decalPolys(model: number, pos: Vec3, width: number, height: number, normal: Vec3 | null): Float32Array[] {
    return this.surfaces.decalPolys(model, pos, width, height, normal);
  }

  brushInfo(index: number): { classname: string; solid: boolean; renderMode: number } | null {
    if (!Number.isInteger(index) || index <= 0 || index >= this.bsp.models.length) return null;
    const classname = this.modelClass[index] ?? '';
    const ent = this.modelEntity[index];
    const solid = !isHiddenBrushClass(classname) && !NON_SOLID_CLASSES.has(classname);
    return { classname, solid, renderMode: ent ? entityRender(ent).mode : 0 };
  }

  /** Contents (CONTENTS_*) at a point of the world. */
  pointContents(p: Vec3): number {
    return this.tracer.pointContents(p);
  }

  lightAt(point: Vec3): [number, number, number] {
    return this.probe.lightAt(point);
  }

  lightRawAt(point: Vec3): [number, number, number] {
    return this.probe.lightRawAt(point);
  }

  lightOnLine(model: number, start: Vec3, end: Vec3): [number, number, number] | null {
    return this.probe.lightOnLine(model, start, end);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const g of this.modelGeometry.values()) for (const s of g.groups) s.geometry.dispose();
    for (const m of this.sharedMaterials.values()) m.dispose();
    for (const m of this.ownMaterials) m.dispose();
    this.texSet.dispose();
    for (const t of this.lightmapTextures) t.dispose();
    this.skyTex?.texture.dispose();
    if (this.sky) {
      const box = this.sky as THREE.Mesh;
      box.geometry.dispose();
      (box.material as THREE.Material).dispose();
    }
    this.world.clear();
  }
}

/** rendermode / renderamt / rendercolor keys of an entity lump entry. */
export function entityRender(e: Record<string, string>): { mode: number; amt: number; color: Vec3 } {
  const mode = parseInt(e.rendermode ?? '0', 10) || 0;
  const amt = parseFloat(e.renderamt ?? '0') || 0;
  const c = (e.rendercolor ?? '0 0 0').trim().split(/\s+/).map((x) => parseFloat(x) || 0);
  return { mode, amt, color: [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0] };
}

function normalizeMapName(name: string): string {
  let n = name.replace(/\\/g, '/').toLowerCase();
  n = n.substring(n.lastIndexOf('/') + 1);
  return n.replace(/\.bsp$/, '');
}

/**
 * Load maps/<mapName>.bsp with its textures, lightmaps and sky. onProgress gets 0..1.
 * The returned object implements MapModel plus setTime / setDebugView / stats.
 */
/** The player's gamma and brightness (cstrike autoexec.cfg, config.cfg, userconfig.cfg; the last one setting a cvar wins). */
export async function readGammaCvars(fs: GameFS): Promise<Partial<GammaSettings>> {
  try {
    const texts = await Promise.all(['autoexec.cfg', 'config.cfg', 'userconfig.cfg'].map((f) => (fs.readTextIfExists ? fs.readTextIfExists(f) : fs.readText(f).catch(() => null))));
    return gammaFromCvars(readCvars(texts));
  } catch {
    return {};
  }
}

export async function loadMap(fs: GameFS, mapName: string, onProgress?: (fraction: number) => void, opts: MapLoadOptions = {}): Promise<BspMap> {
  const t0 = performance.now();
  const name = normalizeMapName(mapName);
  onProgress?.(0);
  const bytes = await fs.read(`maps/${name}.bsp`);
  if (!bytes) throw new Error(`Map file maps/${name}.bsp was not found in cstrike, cstrike_downloads or valve`);
  const t1 = performance.now();
  onProgress?.(0.3);
  const bsp = parseBsp(bytes);
  const t2 = performance.now();
  onProgress?.(0.35);

  const gamma = buildGammaTables({ ...DEFAULT_GAMMA, ...(opts.gamma ?? await readGammaCvars(fs)) });
  const worldspawn = bsp.entities[0] ?? {};
  const skyName = (opts.skyName || worldspawn.skyname || 'desert').toLowerCase();
  const skyPromise = loadSky(fs, skyName, gamma.tex);
  const texSet = await loadMapTextures(fs, bsp, gamma, {
    anisotropy: opts.anisotropy ?? 1,
    onProgress: (f) => onProgress?.(0.35 + 0.45 * f),
  });
  const t3 = performance.now();

  // Lightmaps for every face that is lit (all models, so brush entities have theirs too).
  const surf = computeSurfaces(bsp);
  if (opts.lightStyles) for (const [style, pattern] of opts.lightStyles) if (style >= 0 && style < 256) surf.styleScale[style] = lightStyleScale(pattern);
  const nFaces = bsp.faceTexinfo.length;
  const faceLit = new Uint8Array(nFaces);
  const litFaces: number[] = [];
  for (let f = 0; f < nFaces; f++) {
    const tex = texSet.textures[bsp.texinfoMiptex[bsp.faceTexinfo[f]]];
    if (!tex || (tex.kind !== 'normal' && tex.kind !== 'alpha')) continue;
    faceLit[f] = 1;
    litFaces.push(f);
  }
  const atlas = buildLightmapAtlas(bsp, surf, litFaces, gamma);
  const t4 = performance.now();
  onProgress?.(0.9);
  const sky = await skyPromise;
  if (!sky) console.warn(`[map] sky "${skyName}" not found (gfx/env/${skyName}*.tga); sky faces are not drawn`);

  let embedded = 0, used = 0;
  for (const t of texSet.textures) {
    if (t.texture) { used++; if (t.source === 'bsp') embedded++; }
  }
  const stats: MapStats = {
    loadMs: 0,
    fetchMs: t1 - t0,
    parseMs: t2 - t1,
    textureMs: t3 - t2,
    geometryMs: t4 - t3,
    bspBytes: bytes.length,
    faces: nFaces,
    worldFaces: bsp.models[0].numFaces,
    worldTriangles: 0,
    worldDrawCalls: 0,
    brushModels: bsp.models.length - 1,
    texturesUsed: used,
    texturesEmbedded: embedded,
    missingTextures: texSet.missing,
    missingFaces: 0,
    wadsUsed: texSet.wadsUsed,
    wadsMissing: texSet.wadsMissing,
    lightmapPages: atlas.pages.map((p) => `${p.width}x${p.height}`),
    lightmapBadFaces: atlas.badFaces,
    skyName,
    skyMissing: sky ? sky.missing : ['rt', 'bk', 'lf', 'ft', 'up', 'dn'],
    animatedSequences: texSet.anims.size,
  };
  const map = new BspMap({ name, bsp, gamma, texSet, atlas, sky, stats, faceLit });
  stats.loadMs = performance.now() - t0;
  onProgress?.(1);
  return map;
}
