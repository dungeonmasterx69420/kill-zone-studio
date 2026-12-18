// Effects drawn from the timeline's events, all as pure functions of the demo time:
// smoke grenade clouds, HE / bomb explosions, flashbang pops, muzzle flashes, the planted bomb's
// blinking light, sprite entities (env_sprite / glows), and what bullets and hits leave behind:
// tracers, bullet holes, wall puffs, sparks, blood sprays, blood jets, blood and scorch marks,
// shell casings, the pieces of broken crates, glass and grates, spray logos, the light of
// explosions and muzzle flashes, and the round shadow under players.
//
// The game makes most of the bullet effects on the client from the weapon event alone
// (cl_dll EV_HLDM_FireBullets), so the same is done here: bullets.ts walks each bullet through
// the map, and this file draws what the game's effect code would have spawned, with the engine's
// own numbers (particle speeds, lifetimes, sprite frame rates). Random rolls are hashed from the
// event's index, so a frame looks the same every time it is drawn.
import * as THREE from 'three';
import type { DemoTimeline, EffectEvent, EntityState, ScreenFadeEvent, ShotEvent, Vec3 } from '../contract/types.ts';
import type { MapModel } from '../contract/modules.ts';
import type { GameFS } from '../core/gamefs.ts';
import { angleVectors } from '../core/goldsrc.ts';
import { BillboardBatch, generatedDot, generatedGlow, generatedPuff } from './sprites.ts';
import type { BillboardItem, SpriteAtlas, SpriteCache } from './sprites.ts';
import { DecalBatch, DecalLibrary, SprayLogos } from './decals.ts';
import type { DecalDraw, DecalTexture } from './decals.ts';
import { hashRand as rand, TextureTypes, WEAPON_SHOTS } from './bullets.ts';
import { bloodColours, bloodDrops, dropAt, sprayScale } from './blood.ts';
import type { BloodDrop } from './blood.ts';
import type { BulletImpact } from './bullets.ts';
import { breakPieces, shellAt, ShellRenderer } from './shells.ts';
import type { ShellFlight } from './shells.ts';
import { add3, brushShown, ShotSim, SHELL_LIFE, toLocal, toWorld } from './shotsim.ts';
import type { StudioCache } from './studio/cache.ts';
import { entityTransform } from './studio/bones.ts';
import type { ModelLighting } from './light.ts';
import type { DLight } from './dlights.ts';
import { FlashBlind } from './flashblind.ts';

/**
 * Smoke grenade cloud as CS 1.6's client.dll (Steam build) makes it from the grenade's first event
 * (iparam2 = 1), read from its code:
 *  - 18 puffs thrown out from the grenade at 375 units/s (8 at 165 units/s upward, 8 at 265, 2 at
 *    120). After 0.2 s they keep 3.5 % of that speed and drift on. They live 20 s at most.
 *  - On the next frame 19 puffs that stay put: 8 around it 90..110 units out and 45 up, 8 at 90 out
 *    and 60 up, 2 at 45 out and 55 up and 1 on the grenade. They live 30 s at most.
 *  - Every puff is gas_puff_01.spr 175..225 units across, growing 3 units a second (thrown) or 1.5
 *    (staying), grey 155..175, at 190 of 255 from its first frame to five seconds before its end.
 *  - In those last five seconds the game takes age * 0.1 off the 190 on every frame it draws, so
 *    the end depends on the frame rate: at 100 frames a second the thrown puffs are gone 16.2 s
 *    after the burst and the staying ones 25.7 s after it.
 * Each later event of the grenade (about one a second) lets two small puffs rise from it.
 */
const SMOKE_SEED_LIFE = 20;
const SMOKE_PUFF_LIFE = 30;
const SMOKE_BURST_DELAY = 0.2;
const SMOKE_SEED_SPEED = 375;
const SMOKE_SLOW = 0.035;
const SMOKE_FADE = 5;
/** Frames a second the fade is counted at: the game's usual 100 (fps_max). */
const SMOKE_FRAME_RATE = 100;
/** The staying puffs come one frame after the burst. */
const SMOKE_RING_DELAY = 1 / SMOKE_FRAME_RATE;
/** Start brightness of a puff, of 255. */
const SMOKE_AMOUNT = 190;

/** How much of a puff shows (0..1) at an age, for a puff that lives `life` seconds at most. */
export function smokeAlpha(age: number, life: number): number {
  if (age < 0 || age >= life) return 0;
  const from = life - SMOKE_FADE;
  const b = age <= from ? SMOKE_AMOUNT : SMOKE_AMOUNT - 0.05 * SMOKE_FRAME_RATE * (age * age - from * from);
  return Math.max(0, b) / 255;
}
/** How long a smoke cloud stays, seconds (fade in and out included). */
export const SMOKE_LIFE = SMOKE_BURST_DELAY + SMOKE_PUFF_LIFE;
/** The 18 thrown puffs: direction (yaw, degrees) and upward speed. */
const SMOKE_SEEDS: { yaw: number; up: number }[] = [
  ...[0, 45, 90, 135, 180, 225, 270, 315].map((yaw) => ({ yaw, up: 165 })),
  ...[0, 45, 90, 135, 180, 225, 270, 315].map((yaw) => ({ yaw, up: 265 })),
  { yaw: 45, up: 120 }, { yaw: 270, up: 120 },
];
/** The 19 puffs that stay put: direction, distance (a range for the first ring) and height. */
const SMOKE_RING: { yaw: number; out: [number, number]; up: number }[] = [
  ...[0, 45, 90, 135, 180, 225, 270, 315].map((yaw) => ({ yaw, out: [90, 110] as [number, number], up: 45 })),
  ...[0, 45, 90, 135, 180, 225, 270, 315].map((yaw) => ({ yaw, out: [90, 90] as [number, number], up: 60 })),
  { yaw: 45, out: [45, 45], up: 55 }, { yaw: 270, out: [45, 45], up: 55 }, { yaw: 0, out: [0, 0], up: 0 },
];
/** Smoke at least this opaque (sprite alpha) hides a player well enough for the x-ray to show them. */
const SMOKE_XRAY_ALPHA = 0.1;
/** The game takes a muzzle flash away 0.01 s after it was made, so it shows for one drawn frame. */
const MUZZLE_LIFE = 0.01;
/** One drawn frame when the caller does not say how long its frames are. */
const DEFAULT_FRAME = 1 / 60;

/**
 * How long things the game shows for one drawn frame stay, given the demo time since the frame
 * before (0 or far away after a seek): one frame, and never less than the game's 0.01 s.
 */
export function oneFrameTime(step: number): number {
  return Math.max(MUZZLE_LIFE, step > 0 && step <= 0.05 ? step : DEFAULT_FRAME);
}
/** A piece of a broken thing lives up to 3.5 s and then fades for 2. */
const PIECE_WINDOW = 5.6;

/** Bullet marks kept at once (the game's own limit is per player; a demo can hold every player's). */
const MAX_DECALS = 600;
/** A spark is a quad half a unit to each side of its line with the engine's particle dot over it. */
const SPARK_HALF_WIDTH = 0.5;
/** The engine's particle is 1.5 units across and its dot fills half of it. */
const PARTICLE_SIZE = 0.75;
/** tracerred / green / blue, the engine's default streak colour. */
const TRACER_RGB: Vec3 = [0.8, 0.8, 0.4];
/** The engine's spark colour (255, 167, 17). */
const SPARK_RGB: Vec3 = [1, 167 / 255, 17 / 255];
/**
 * How much of its colour a streak adds to the picture. Measured on the game's own frames: the pale
 * streaks of a bullet hit add about (70, 72, 56) and a grenade's sparks stay orange on a bright
 * floor, both about 0.375 of the full colour.
 */
const STREAK_STRENGTH = 0.375;
/** How strongly the game adds an explosion's fire to the picture (render amount 180 of 255). */
const EXPLOSION_AMOUNT = 180 / 255;
/** A wall puff plays its 30 frames at 30 per second. */
const PUFF_RATE = 30;
/** Shots older than this have nothing left to draw but their shell. */
const IMPACT_WINDOW = 1.1;

export const EFFECT_SPRITES = [
  'sprites/gas_puff_01.spr', 'sprites/fexplo.spr', 'sprites/eexplo.spr', 'sprites/zerogxplode.spr',
  'sprites/muzzleflash1.spr', 'sprites/muzzleflash2.spr', 'sprites/muzzleflash3.spr', 'sprites/ledglow.spr',
  'sprites/steam1.spr',
  'sprites/black_smoke1.spr', 'sprites/black_smoke2.spr', 'sprites/black_smoke3.spr', 'sprites/black_smoke4.spr',
  'sprites/wall_puff1.spr', 'sprites/wall_puff2.spr', 'sprites/wall_puff3.spr', 'sprites/wall_puff4.spr',
  'sprites/bloodspray.spr', 'sprites/blood.spr', 'sprites/richo1.spr', 'sprites/shadow_circle.spr',
];

/**
 * One smoke grenade. CS sends its smoke event once when it goes off (bparam2 0) and then every second
 * for ~20 s at the grenade's current position (bparam2 1, fparam1/2 a small offset); the cloud is
 * drawn from the first events of a grenade, so puffs start where the grenade lay in its first seconds.
 */
interface SmokeCloud {
  id: number;
  start: number;
  /** Where the grenade was at its first event: the puffs start there. */
  origin: Vec3;
  /** How far each thrown puff can go before it hits a wall, and how far it can rise after its
   *  burst before it meets a ceiling (decided once a map is there). */
  reach: { out: number; up: number }[] | null;
}

/** The grenade's first smoke event: the one that makes the cloud (the game looks at iparam2). */
function smokeBurst(e: EffectEvent): boolean {
  const d = e.data ?? {};
  return d.iparam2 !== undefined ? Number(d.iparam2) === 1 : Number(d.bparam2 ?? 1) === 0;
}

function buildSmokeClouds(effects: EffectEvent[]): SmokeCloud[] {
  const clouds: SmokeCloud[] = [];
  effects.forEach((e, i) => {
    if (e.type !== 'smoke' || !smokeBurst(e)) return;
    // The first event of a grenade comes twice in the same frame (two svc_event_reliable, HLTV demos
    // included): one grenade, one cloud.
    if (clouds.some((k) => k.start === e.time && Math.hypot(e.origin[0] - k.origin[0], e.origin[1] - k.origin[1], e.origin[2] - k.origin[2]) < 1)) return;
    clouds.push({ id: i, start: e.time, origin: e.origin, reach: null });
  });
  return clouds.sort((a, b) => a.start - b.start);
}

function lowerBound(times: ArrayLike<number>, t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function upperBound(times: ArrayLike<number>, t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

const STREAK_VERTEX = /* glsl */ `
attribute vec4 color;
varying vec4 vColor;
varying float vSide;
attribute float side;
void main() {
  vColor = color;
  vSide = side;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;
const STREAK_FRAGMENT = /* glsl */ `
varying vec4 vColor;
varying float vSide;
void main() {
  float e = 1.0 - vSide * vSide;
  e *= e;
  gl_FragColor = vec4(vColor.rgb * vColor.a * e, 1.0);
}
`;

/** Camera-facing additive line quads (tracers and sparks), soft across their width like the engine's particle dot. */
class StreakBatch {
  readonly mesh: THREE.Mesh;
  private geo = new THREE.BufferGeometry();
  private cap = 0;
  private segs: { a: Vec3; b: Vec3; half: number; color: Vec3; alpha: number }[] = [];

  constructor() {
    const mat = new THREE.ShaderMaterial({
      vertexShader: STREAK_VERTEX, fragmentShader: STREAK_FRAGMENT,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.ensure(64);
  }

  private ensure(n: number): void {
    if (n <= this.cap) return;
    this.cap = Math.max(n, this.cap * 2);
    this.geo.dispose();
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.cap * 4 * 3), 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.cap * 4 * 4), 4));
    const side = new Float32Array(this.cap * 4);
    for (let i = 0; i < this.cap; i++) side.set([-1, 1, 1, -1], i * 4);
    this.geo.setAttribute('side', new THREE.BufferAttribute(side, 1));
    const idx = new Uint32Array(this.cap * 6);
    for (let i = 0; i < this.cap; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    this.mesh.geometry = this.geo;
  }

  clear(): void { this.segs.length = 0; }
  /** A streak from a to b, `half` units to each side. */
  add(a: Vec3, b: Vec3, half: number, color: Vec3, alpha = 1): void { this.segs.push({ a, b, half, color, alpha }); }

  build(camera: THREE.Camera): void {
    this.mesh.visible = this.segs.length > 0;
    if (!this.segs.length) return;
    this.ensure(this.segs.length);
    const P = (this.geo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    const C = (this.geo.getAttribute('color') as THREE.BufferAttribute).array as Float32Array;
    const cp = camera.position;
    const d = new THREE.Vector3(), v = new THREE.Vector3(), w = new THREE.Vector3();
    this.segs.forEach((s, i) => {
      d.set(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
      v.set((s.a[0] + s.b[0]) / 2 - cp.x, (s.a[1] + s.b[1]) / 2 - cp.y, (s.a[2] + s.b[2]) / 2 - cp.z);
      w.crossVectors(d, v);
      if (w.lengthSq() < 1e-12) w.set(0, 0, 1);
      w.normalize().multiplyScalar(s.half);
      const pts = [
        [s.a[0] - w.x, s.a[1] - w.y, s.a[2] - w.z], [s.a[0] + w.x, s.a[1] + w.y, s.a[2] + w.z],
        [s.b[0] + w.x, s.b[1] + w.y, s.b[2] + w.z], [s.b[0] - w.x, s.b[1] - w.y, s.b[2] - w.z],
      ];
      for (let k = 0; k < 4; k++) {
        P.set(pts[k], (i * 4 + k) * 3);
        C.set([s.color[0], s.color[1], s.color[2], s.alpha], (i * 4 + k) * 4);
      }
    });
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    this.geo.setDrawRange(0, this.segs.length * 6);
  }

  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}

export interface EffectsFrame {
  time: number;
  tl: DemoTimeline | null;
  map: MapModel | null;
  /** Muzzle position of a drawn player's weapon, if drawn. */
  muzzle(slot: number): Vec3 | null;
  /** Slot seen in first person (its shots start at the first-person weapon). */
  firstPerson: number | null;
  /** First-person weapon muzzle (attachment 0) this frame, if drawn. */
  viewMuzzle: Vec3 | null;
  /** Ducking state of a player now (for shot origins), null if unknown. */
  ducking(slot: number): boolean | null;
  /** This frame's entities: marks on doors and crates move with them. */
  entities: EntityState[];
  /** Camera position (the engine sizes particles and counts wall dust by distance). */
  viewOrigin: Vec3;
  /** Light for shell casings. */
  lighting: ModelLighting | null;
  /** How long a thing the game shows for one drawn frame stays (oneFrameTime). */
  frameTime?: number;
  /** Where the first-person weapon's shell leaves it for shot number i (a view model attachment), if known. */
  viewShellPort?(shot: number): Vec3 | null;
}

interface DecalRec {
  time: number; tex: DecalTexture; ent: number; model: number; polys: Float32Array[];
  /** The light of the wall under the mark, as drawn (0..1). */
  light: [number, number, number];
  /** A spray logo: the player it belongs to (0 for other marks) and when his next one replaced it. */
  owner: number;
  until: number;
}

/** The marks between two decal wipes (round restarts), filled in as the demo time reaches them. */
interface DecalSpan {
  index: number;
  to: number;
  recs: DecalRec[];
  times: number[];
  /** Next shot / next server decal to look at. */
  shot: number;
  te: number;
  /** Some mark sits on a moving brush entity. */
  dynamic: boolean;
}

/** Render effect "constant glow": a glow that does not fade with distance. */
const FX_NO_DISSIPATION = 14;

/**
 * How the game draws a sprite in glow mode (its GlowBlend): nothing when more than 8 units of the
 * line from the eye to it are blocked; otherwise 19000 / distance squared of its brightness,
 * between 5 % and all of it, and a size that grows with the distance (distance / 200), so it stays
 * as large on screen. A constant glow keeps its brightness and its size.
 * `free` is the share of the line from the eye that is not blocked (1 = all).
 */
export function glowBlend(dist: number, free: number, renderFx: number): { brightness: number; scale: number } {
  if ((1 - free) * dist > 8) return { brightness: 0, scale: 1 };
  if (renderFx === FX_NO_DISSIPATION) return { brightness: 1, scale: 1 };
  const brightness = Math.min(1, Math.max(0.05, 19000 / Math.max(1e-6, dist * dist)));
  return { brightness, scale: dist / 200 };
}

export class EffectsRenderer {
  private sprites: SpriteCache;
  private scene: THREE.Object3D;
  private vmScene: THREE.Object3D;
  private fs: GameFS;
  private batches = new Map<string, BillboardBatch>();
  /** Goes into the viewer's x-ray scene: smoke that hides players from the x-ray marker (see smoke()). */
  readonly xrayOccluders = new THREE.Group();
  private streaks = new StreakBatch();
  private decals: DecalLibrary;
  private decalBatch: DecalBatch;
  private shells: ShellRenderer;
  private studio: StudioCache;
  private logos: SprayLogos;
  private puff: SpriteAtlas;
  private glow: SpriteAtlas;
  private dot: SpriteAtlas;
  private tl: DemoTimeline | null = null;
  private map: MapModel | null = null;
  private effectTimes = new Float64Array(0);
  private shotTimes = new Float64Array(0);
  /** Planted bomb intervals: from the plant to the defuse, the explosion or the next round. */
  private plants: { from: number; to: number }[] = [];
  private clouds: SmokeCloud[] = [];
  private cloudStarts = new Float64Array(0);

  /** sound/materials.txt (texture -> what it is made of) and the engine's particle palette. */
  private texTypes = new TextureTypes(null);
  private palette: Uint8Array | null = null;
  /** Bullets and shells of every shot (made anew for another map or other game files). */
  private sim: ShotSim | null = null;
  private pieces = new Map<number, ShellFlight[]>();
  private blind: FlashBlind | null = null;
  /** The timeline has TE_DLIGHT lights (they can last 25 s; explosions are over in one). */
  private longLights = false;
  /** This frame's muzzle flash lights, for the viewer to hand to the model shaders. */
  elights: DLight[] = [];
  private bloodDrops = new Map<number, BloodDrop[]>();
  /** Times the game wipes its decals, and the marks made between them. */
  private cuts = new Float64Array(0);
  private spans = new Map<number, DecalSpan>();
  private teDecals: number[] = [];
  /** Spray logos stay through the round wipes: their own list, filled in as the demo time reaches them. */
  private sprayIdx: number[] = [];
  /** Effect number of a player attachment -> when it goes. */
  private attachEnd = new Map<number, number>();
  private sprayLog: DecalSpan | null = null;
  /** The map's own decals (infodecal): made once, drawn all the time. */
  private mapDecalLog: DecalSpan | null = null;
  private teTimes = new Float64Array(0);
  private decalSig = '';
  private assets: Promise<unknown> | null = null;

  constructor(sprites: SpriteCache, scene: THREE.Object3D, vmScene: THREE.Object3D, fs: GameFS, studio: StudioCache) {
    this.sprites = sprites;
    this.scene = scene;
    this.vmScene = vmScene;
    this.fs = fs;
    this.puff = sprites.put('generated/puff', generatedPuff());
    this.glow = sprites.put('generated/glow', generatedGlow());
    this.dot = sprites.put('generated/dot', generatedDot());
    this.decals = new DecalLibrary(fs);
    this.decalBatch = new DecalBatch(scene);
    this.shells = new ShellRenderer(studio, scene);
    this.studio = studio;
    this.logos = new SprayLogos(fs);
    scene.add(this.streaks.mesh);
  }

  setTimeline(tl: DemoTimeline | null): void {
    this.tl = tl;
    this.forget();
    this.logos.setTimeline(tl);
    this.longLights = !!tl && tl.effects.some((e) => e.type === 'other' && e.data?.te === 'dlight');
    this.spans.clear();
    this.cuts = new Float64Array(0);
    this.teDecals = [];
    this.sprayIdx = [];
    this.attachEnd = new Map();
    this.teTimes = new Float64Array(0);
    if (!tl) {
      this.effectTimes = new Float64Array(0);
      this.shotTimes = new Float64Array(0);
      this.plants = [];
      this.clouds = [];
      this.cloudStarts = new Float64Array(0);
      return;
    }
    this.clouds = buildSmokeClouds(tl.effects);
    this.cloudStarts = Float64Array.from(this.clouds, (c) => c.start);
    this.effectTimes = Float64Array.from(tl.effects, (e) => e.time);
    this.shotTimes = Float64Array.from(tl.shots, (s) => s.time);
    const ends = tl.bombEvents.filter((b) => b.type === 'defused' || b.type === 'exploded').map((b) => b.time);
    const starts = tl.rounds.map((r) => r.startTime);
    this.plants = tl.bombEvents.filter((b) => b.type === 'planted').map((b) => {
      let to = b.time + 90;
      for (const t of ends) if (t > b.time && t < to) to = t;
      for (const t of starts) if (t > b.time && t < to) to = t;
      return { from: b.time, to };
    }).sort((a, b) => a.from - b.from);

    // Decals are wiped when the game says so (its decal_reset event) and at every round start.
    const marks: number[] = [...starts];
    tl.effects.forEach((e, i) => {
      if (e.type === 'other' && e.data?.te === 'decal_reset') marks.push(e.time);
      if (e.type === 'decal' || e.type === 'bullethole') this.teDecals.push(i);
      if (e.type === 'other' && e.data?.te === 'spray') this.sprayIdx.push(i);
      if (e.type === 'other' && e.data?.te === 'attach') {
        // it goes when its life is over or when the game takes the player's attachments away
        let end = e.time + (Number(e.data.life) || 0);
        for (let k = i + 1; k < tl.effects.length && tl.effects[k].time < end; k++) {
          const u = tl.effects[k];
          if (u.type === 'other' && u.data?.te === 'unattach' && u.slot === e.slot) { end = u.time; break; }
        }
        this.attachEnd.set(i, end);
      }
    });
    marks.sort((a, b) => a - b);
    const cuts: number[] = [];
    for (const m of marks) if (!cuts.length || m - cuts[cuts.length - 1] > 0.5) cuts.push(m);
    this.cuts = Float64Array.from(cuts);
    this.teTimes = Float64Array.from(this.teDecals, (i) => tl.effects[i].time);
  }

  /** Drop everything worked out from the map or the game files (another map, files just loaded). */
  private forget(): void {
    this.sim = this.tl ? new ShotSim(this.tl, this.map, this.texTypes) : null;
    this.blind = null;
    this.pieces.clear();
    this.bloodDrops.clear();
    this.spans.clear();
    this.sprayLog = null;
    this.mapDecalLog = null;
    this.decalSig = '';
  }

  /** 'smoke': smoke grenade clouds, which also hide players from the x-ray's "visible" test. */
  private batch(atlas: SpriteAtlas, blend: 'additive' | 'alpha', where: 'world' | 'view' | 'ground' | 'smoke' | 'glow' = 'world'): BillboardBatch {
    const key = `${atlas.path}|${blend}|${where}`;
    let b = this.batches.get(key);
    if (!b) {
      // a glow is drawn over whatever is in front of it (the game switches the depth test off)
      b = new BillboardBatch(atlas, blend, { polygonOffset: where === 'ground', depthTest: where !== 'glow' });
      if (where === 'ground') b.mesh.renderOrder = -5;
      (where === 'view' ? this.vmScene : this.scene).add(b.mesh);
      // after the x-ray marker (-2000), before the viewer's depth reset (-1000)
      if (where === 'smoke') this.xrayOccluders.add(b.occluder(SMOKE_XRAY_ALPHA, -1500));
      this.batches.set(key, b);
    }
    return b;
  }

  /** Start a frame: forget last frame's quads. */
  private eye: Vec3 | null = null;
  private sight: ((from: Vec3, to: Vec3) => number) | null = null;

  /**
   * Start of a frame. `eye` is the camera position and `sight` says how much of the way from one
   * point to another is free (1 = all of it): glows need both.
   */
  begin(eye?: Vec3, sight?: (from: Vec3, to: Vec3) => number): void {
    this.eye = eye ?? null;
    this.sight = sight ?? null;
    for (const b of this.batches.values()) b.clear();
    this.streaks.clear();
    this.shells.begin();
  }

  /** Effects from the timeline around the frame time. */
  timelineEffects(fx: EffectsFrame): void {
    const tl = this.tl;
    this.elights = [];
    if (!tl) return;
    if (fx.map !== this.map) {
      this.map = fx.map;
      this.forget();
    }
    const sim = this.sim!;
    const t = fx.time;
    const effects = tl.effects;
    for (let i = lowerBound(this.cloudStarts, t - SMOKE_LIFE); i < this.clouds.length && this.clouds[i].start <= t; i++) {
      this.smoke(this.clouds[i], t, fx.map);
    }
    for (let i = lowerBound(this.effectTimes, t - PIECE_WINDOW); i < effects.length && effects[i].time <= t; i++) {
      const e = effects[i];
      const age = t - e.time;
      switch (e.type) {
        case 'explosion': if (age < 1.5) this.explosion(e, i, age, false); break;
        case 'bomb_explosion': if (age < 3) this.explosion(e, i, age, true); break;
        case 'flashbang': if (age < 0.3) this.flash(e, age); break;
        case 'blood': this.blood(e, i, age, fx); break;
        case 'sparks': if (age < 0.5) this.sparks(e, i, age, fx); break;
        case 'bullethole': if (age < 0.5) this.impactDust(e.origin, i, age, fx); break;
        case 'smoke': if (age < 1.6 && !smokeBurst(e)) this.smokeWisp(e, i, age); break;
        case 'other':
          if (e.data?.te === 'smoke') this.teSmoke(e, i, age);
          else if (e.data?.te === 'brass') this.drawShell(sim.brass(i), age, t, fx);
          else if (e.data?.te === 'breakmodel') this.breakModel(e, i, age, fx);
          else if (e.data?.te === 'attach' && t < (this.attachEnd.get(i) ?? 0)) this.attachment(e, age);
          break;
        default: break;
      }
    }
    // Shots: muzzle flashes, tracers, what the bullets hit, shells.
    const shots = tl.shots;
    for (let i = lowerBound(this.shotTimes, t - SHELL_LIFE); i < shots.length && shots[i].time <= t; i++) {
      const s = shots[i];
      const age = t - s.time;
      if (!WEAPON_SHOTS[s.weapon]) continue;   // the knife
      const frame = fx.frameTime ?? DEFAULT_FRAME;
      if (age < frame && fx.firstPerson !== s.slot) this.muzzleFlash(s, i, fx);
      // The game makes the muzzle light on the frame that draws the flash, so its age counts in
      // whole frames from there. The own weapon shows it from the frame after the flash (seen in
      // the game's picture: flash, then two lit frames at 60 a second).
      const lightAge = Math.floor(age / frame) * frame;
      if (lightAge < 0.05 - 1e-6 && (fx.firstPerson !== s.slot || lightAge > 0)) this.muzzleLight(s, lightAge, fx);
      if (age < IMPACT_WINDOW) {
        const f = sim.shot(i);
        // No tracer lines: the game's weapon events ask for none (not one shows in the game's own
        // picture, for the player's shots or anyone else's).
        f.paths.forEach((path, p) => {
          path.impacts.forEach((imp, k) => this.impact(imp, (i * 16 + p) * 8 + k, age, fx));
        });
      }
      const shell = sim.shell(i, fx.firstPerson === s.slot ? fx.viewShellPort?.(i) ?? null : null);
      if (shell) this.drawShell(shell, age, t, fx);
    }
    this.drawDecals(fx);
  }

  // ------------------------------------------------------------------ bullets

  /** A spark: a short streak thrown from `pos` that falls (the engine's gravity tracer particle). */
  private spark(pos: Vec3, v0: Vec3, life: number, ramp: number, color: Vec3, age: number): void {
    if (age >= life) return;
    const org: Vec3 = [pos[0] + v0[0] * age, pos[1] + v0[1] * age, pos[2] + v0[2] * age - 200 * age * age];
    const v: Vec3 = [v0[0], v0[1], v0[2] - 400 * age];
    this.streaks.add(org, add3(org, v, ramp * Math.min(0.1, life - age)), SPARK_HALF_WIDTH, color, STREAK_STRENGTH);
  }

  /** R_SparkStreaks: `count` orange sparks, each axis of the speed between lo and hi, alive 0.1 to 0.5 s. */
  private sparkStreaks(pos: Vec3, id: number, count: number, lo: number, hi: number, age: number): void {
    for (let k = 0; k < count; k++) {
      const v: Vec3 = [lo + rand(id, k * 5 + 20) * (hi - lo), lo + rand(id, k * 5 + 21) * (hi - lo), lo + rand(id, k * 5 + 22) * (hi - lo)];
      this.spark(pos, v, 0.1 + rand(id, k * 5 + 23) * 0.4, 0.5, SPARK_RGB, age);
    }
  }

  /** R_StreakSplash: `count` sparks leaving along dir * speed, each axis off by lo..hi. */
  private streakSplash(pos: Vec3, dir: Vec3, speed: number, color: Vec3, id: number, count: number, lo: number, hi: number, age: number): void {
    for (let k = 0; k < count; k++) {
      const v: Vec3 = [
        dir[0] * speed + lo + rand(id, k * 5 + 60) * (hi - lo),
        dir[1] * speed + lo + rand(id, k * 5 + 61) * (hi - lo),
        dir[2] * speed + lo + rand(id, k * 5 + 62) * (hi - lo),
      ];
      this.spark(pos, v, 0.1 + rand(id, k * 5 + 63) * 0.4, 1, color, age);
    }
  }

  /** One engine particle: a dot 1.5 units across, larger with distance as the engine draws it. */
  private particle(p: Vec3, color: Vec3, fx: EffectsFrame): void {
    const dist = Math.hypot(p[0] - fx.viewOrigin[0], p[1] - fx.viewOrigin[1], p[2] - fx.viewOrigin[2]);
    const size = PARTICLE_SIZE * (dist < 20 ? 1 : 1 + dist * 0.004);
    this.batch(this.dot, 'alpha').add({ center: p, scale: size / 16, frame: 0, roll: 0, color, alpha: 1, orient: 'parallel' });
  }

  /** An engine particle that glows (drawn additive, the size of a spark). */
  private speck(p: Vec3, color: Vec3): void {
    this.batch(this.dot, 'additive').add({ center: p, scale: 2 / 16, frame: 0, roll: 0, color, alpha: 1, orient: 'parallel' });
  }

  private paletteColor(index: number): Vec3 {
    const p = this.palette;
    const i = Math.max(0, Math.min(255, index | 0));
    if (!p) return i >= 224 ? [0.4, 0, 0] : [i / 255, i / 255, i / 255];
    return [p[i * 3] / 255, p[i * 3 + 1] / 255, p[i * 3 + 2] / 255];
  }

  /**
   * R_BulletImpactParticles: two sparks, and dark dust thrown out at 50 to 100 units a second that
   * falls for half a second; the nearer the camera, the more dust (up to 40 specks within 1000 units).
   */
  private impactDust(pos: Vec3, id: number, age: number, fx: EffectsFrame): void {
    if (age >= 0.5) return;
    this.sparkStreaks(pos, id, 2, -200, 200, age);
    const dist = Math.min(1000, Math.hypot(pos[0] - fx.viewOrigin[0], pos[1] - fx.viewOrigin[1], pos[2] - fx.viewOrigin[2]));
    const quantity = Math.max(1, Math.floor((1000 - dist) / 100));
    const color = this.paletteColor(Math.floor((30 * quantity) / 100));
    for (let k = 0; k < quantity * 4; k++) {
      const sp = 50 + rand(id, k * 4 + 103) * 50;
      const v: Vec3 = [(rand(id, k * 4 + 100) * 2 - 1) * sp, (rand(id, k * 4 + 101) * 2 - 1) * sp, (rand(id, k * 4 + 102) * 2 - 1) * sp];
      this.particle([pos[0] + v[0] * age, pos[1] + v[1] * age, pos[2] + v[2] * age - 400 * age * age], color, fx);
    }
  }

  /** What a bullet leaves where it lands (EV_HLDM_DecalGunshot): dust, sparks and the wall puff. The hole is a decal. */
  private impact(imp: BulletImpact, id: number, age: number, fx: EffectsFrame): void {
    this.impactDust(imp.pos, id, age, fx);
    const n = imp.normal;
    if (imp.sparks && age < 0.5) {
      // R_StreakSplash(pos, dir, 4, 5..10 sparks, dir.z, -75, 75), dir = the normal's squares times 4..12
      const dir: Vec3 = [n[0] * n[0] * (4 + rand(id, 40) * 8), n[1] * n[1] * (4 + rand(id, 41) * 8), n[2] * n[2] * (4 + rand(id, 42) * 8)];
      this.streakSplash(imp.pos, dir, dir[2], TRACER_RGB, id, 5 + Math.floor(rand(id, 43) * 6), -75, 75, age);
    }
    // Wall puff: an additive sprite at half size, 30 frames at 30 a second, tinted by what was hit.
    // It leaves along the normal at 25 units a second; from frame 8 on it slows and drifts up.
    const atlas = this.sprites.get(`sprites/wall_puff${1 + Math.floor(rand(id, 44) * 4)}.spr`);
    if (!atlas) return;
    const frame = age * PUFF_RATE;
    if (frame >= atlas.frames.length) return;
    const t0 = 7 / PUFF_RATE;
    const dirv: Vec3 = [n[0] + (rand(id, 45) - 0.5) * 0.3, n[1] + (rand(id, 46) - 0.5) * 0.3, n[2] + (rand(id, 47) - 0.5) * 0.3];
    const lin = Math.min(age, t0) * 25;
    const p: Vec3 = [imp.pos[0] + n[0] * 2 + dirv[0] * lin, imp.pos[1] + n[1] * 2 + dirv[1] * lin, imp.pos[2] + n[2] * 2 + dirv[2] * lin];
    if (age > t0) {
      const tau = age - t0, k = 3.05, decay = (1 - Math.exp(-k * tau)) / k, rise = 70 / k;
      p[0] += dirv[0] * 25 * decay;
      p[1] += dirv[1] * 25 * decay;
      p[2] += rise * tau + (dirv[2] * 25 - rise) * decay;
    }
    const amt = (100 + rand(id, 48) * 80) / 256;
    this.batch(atlas, 'additive').add({
      center: p, scale: 0.5, frame, roll: 0, color: [imp.puff[0] / 255, imp.puff[1] / 255, imp.puff[2] / 255], alpha: amt, orient: 'parallel',
    });
  }

  // ------------------------------------------------------------------ shells

  private drawShell(f: ShellFlight, age: number, time: number, fx: EffectsFrame): void {
    const at = shellAt(f, age);
    if (at) this.shells.add(f.model, at.origin, at.angles, time, fx.lighting, f.body, at.alpha);
  }

  /**
   * TE_BREAKMODEL (R_BreakModel): a crate, a pane of glass or a vent grate breaks into pieces of its
   * gib model, thrown from inside its box, that fall at half gravity, bounce and fade away.
   */
  private breakModel(e: EffectEvent, i: number, age: number, fx: EffectsFrame): void {
    let list = this.pieces.get(i);
    if (!list) {
      const path = String(e.data?.model ?? '');
      const gpu = path.endsWith('.mdl') ? this.studio.get(path) : null;
      if (!gpu) return;   // not loaded yet, or not a studio model
      list = breakPieces(this.map, e, i, gpu.model.bodyParts[0]?.models.length ?? 1);
      this.pieces.set(i, list);
    }
    for (const f of list) this.drawShell(f, age, fx.time, fx);
  }

  /** The flashbang screen fades of a player worked out from the grenades (see flashblind.ts). */
  flashFades(slot: number): ScreenFadeEvent[] {
    if (!this.sim || !this.map) return [];
    this.blind ??= new FlashBlind(this.sim);
    return this.blind.fades(slot);
  }

  // ------------------------------------------------------------------ lights

  /**
   * The dynamic lights at a time (they light the walls and the models): the two every explosion
   * makes (R_Explosion: a flash of 200 units for an instant, and a glow of 150 units that shrinks
   * by 200 a second) and the game's TE_DLIGHT lights.
   */
  dynamicLights(time: number): DLight[] {
    const out: DLight[] = [];
    const tl = this.tl;
    if (!tl) return out;
    const effects = tl.effects;
    for (let i = lowerBound(this.effectTimes, time - (this.longLights ? 26 : 1)); i < effects.length && effects[i].time <= time; i++) {
      const e = effects[i];
      const d = e.data ?? {};
      const age = time - e.time;
      if (e.type === 'explosion' && !(Number(d.flags) & 2) && Number(d.scale ?? 1) !== 0) {
        // the flash lives 0.01 s in the game, which is one drawn frame
        if (age < 0.02) out.push({ origin: e.origin, radius: 200 - 800 * age, color: [250, 250, 150] });
        const r = 150 - 200 * age;
        if (r > 0) out.push({ origin: e.origin, radius: r, color: [255, 190, 40] });
      } else if (e.type === 'other' && d.te === 'dlight') {
        const r = Number(d.radius) * 10 - Number(d.decay) * 10 * age;
        if (age < Number(d.life) * 0.1 && r > 0) out.push({ origin: e.origin, radius: r, color: [Number(d.r) || 0, Number(d.g) || 0, Number(d.b) || 0] });
      }
    }
    return out;
  }

  /**
   * The light a firing gun throws on the models around its muzzle (R_StudioClientEvents on
   * EF_MUZZLEFLASH): 24 units, warm yellow, gone in a twentieth of a second. Guns with the
   * silencer on make none.
   */
  private muzzleLight(s: ShotEvent, age: number, fx: EffectsFrame): void {
    const quiet = s.silenced ?? (s.weapon === 'm4a1' || s.weapon === 'usp' || s.weapon === 'tmp');
    if (quiet) return;
    const pos = fx.firstPerson === s.slot ? fx.viewMuzzle : fx.muzzle(s.slot);
    const radius = 24 - 320 * age;
    if (pos && radius > 0) this.elights.push({ origin: pos, radius, color: [255, 192, 64] });
  }

  // ------------------------------------------------------------------ decals

  private span(t: number): DecalSpan {
    const index = upperBound(this.cuts, t);
    let s = this.spans.get(index);
    if (!s) {
      const from = index > 0 ? this.cuts[index - 1] : -Infinity;
      s = {
        index, to: index < this.cuts.length ? this.cuts[index] : Infinity, recs: [], times: [],
        shot: lowerBound(this.shotTimes, from), te: lowerBound(this.teTimes, from), dynamic: false,
      };
      this.spans.set(index, s);
    }
    return s;
  }

  private addDecal(span: DecalSpan, time: number, tex: DecalTexture | null, model: number, ent: number, pos: Vec3, normal: Vec3 | null, owner = 0): void {
    if (!tex || !this.map?.decalPolys) return;
    const polys = this.map.decalPolys(model, pos, tex.width, tex.height, normal);
    if (!polys.length) return;
    // a player has one spray logo at a time: his new one takes the old one away
    if (owner) for (const r of span.recs) if (r.owner === owner && r.until > time) r.until = time;
    span.recs.push({ time, tex, ent, model, polys, light: this.wallLight(model, polys[0]), owner, until: Infinity });
    span.times.push(time);
    if (ent) span.dynamic = true;
  }

  /** The light of the face a mark's first polygon lies on: sampled at its middle, along its normal. */
  private wallLight(model: number, poly: Float32Array): [number, number, number] {
    const map = this.map;
    if (!map?.lightOnLine || poly.length < 15) return [1, 1, 1];
    const n = poly.length / 5;
    const c: Vec3 = [0, 0, 0];
    for (let k = 0; k < poly.length; k += 5) { c[0] += poly[k] / n; c[1] += poly[k + 1] / n; c[2] += poly[k + 2] / n; }
    const ax = poly[5] - poly[0], ay = poly[6] - poly[1], az = poly[7] - poly[2];
    const bx = poly[10] - poly[0], by = poly[11] - poly[1], bz = poly[12] - poly[2];
    const nrm: Vec3 = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (!(len > 0)) return [1, 1, 1];
    const d: Vec3 = [nrm[0] / len, nrm[1] / len, nrm[2] / len];
    return map.lightOnLine(model, add3(c, d, 2), add3(c, d, -2)) ?? [1, 1, 1];
  }

  /** A decal the server sent (blood, a scorch mark, a spray logo): on the world, or on the brush entity it names. */
  private serverDecal(span: DecalSpan, e: EffectEvent, tex: DecalTexture | null, owner = 0): void {
    if (!tex) return;
    const entIndex = Number(e.data?.entity ?? 0) || 0;
    if (!entIndex) { this.addDecal(span, e.time, tex, 0, 0, e.origin, null, owner); return; }
    const ent = this.tl!.sample(e.time).entities.find((x) => x.index === entIndex);
    if (!ent || ent.kind !== 'brush') return;
    const n = parseInt(ent.model.slice(1), 10);
    if (!Number.isFinite(n)) return;
    this.addDecal(span, e.time, tex, n, entIndex, toLocal(entityTransform(ent.origin, ent.angles, 1, new Float32Array(12)), e.origin), null, owner);
  }

  /**
   * The spray logos made up to time t. A logo is drawn when its picture is known (see SprayLogos);
   * it stays until the same player sprays again, through round restarts, as in the game.
   */
  private sprays(t: number): DecalSpan {
    const log = (this.sprayLog ??= { index: -1, to: Infinity, recs: [], times: [], shot: 0, te: 0, dynamic: false });
    const tl = this.tl!;
    while (log.te < this.sprayIdx.length) {
      const e = tl.effects[this.sprayIdx[log.te]];
      if (e.time > t) break;
      log.te++;
      const owner = e.slot ?? 0;
      this.serverDecal(log, e, this.logos.forPlayer(owner, e.time), owner);
    }
    return log;
  }

  /**
   * The map's own decals (infodecal): the game puts them on while it loads (TE_BSPDECAL) and keeps
   * them through every round restart, under all other marks.
   */
  private mapDecals(): DecalSpan {
    let log = this.mapDecalLog;
    if (log) return log;
    log = this.mapDecalLog = { index: -2, to: Infinity, recs: [], times: [], shot: 0, te: 0, dynamic: false };
    const tl = this.tl!;
    const start = tl.info.startTime;
    for (const d of tl.info.staticDecals ?? []) {
      const tex = this.decals.get(d.decal);
      if (!tex) continue;
      if (!d.entity) { this.addDecal(log, -Infinity, tex, 0, 0, d.origin, null); continue; }
      const n = parseInt(d.model.slice(1), 10);
      const ent = tl.sample(start).entities.find((x) => x.index === d.entity);
      if (!Number.isFinite(n) || !ent || ent.kind !== 'brush') continue;
      this.addDecal(log, -Infinity, tex, n, d.entity, toLocal(entityTransform(ent.origin, ent.angles, 1, new Float32Array(12)), d.origin), null);
    }
    return log;
  }

  /** Bring a span's list of marks up to time t: bullet holes from the shots; blood and scorch marks from the server. */
  private extend(span: DecalSpan, t: number): void {
    const tl = this.tl!;
    const shots = tl.shots;
    for (;;) {
      const st = span.shot < shots.length ? shots[span.shot].time : Infinity;
      const tt = span.te < this.teDecals.length ? this.teTimes[span.te] : Infinity;
      const next = Math.min(st, tt);
      if (next > t || next >= span.to) break;
      if (st <= tt) {
        const i = span.shot++;
        if (!WEAPON_SHOTS[shots[i].weapon]) continue;
        for (const path of this.sim!.shot(i).paths) {
          for (const imp of path.impacts) this.addDecal(span, st, this.decals.get(imp.decal), imp.model, imp.ent, imp.localPos ?? imp.pos, imp.localNormal ?? imp.normal);
        }
      } else {
        const e = tl.effects[this.teDecals[span.te++]];
        const name = String(e.data?.decal ?? '');
        if (name.startsWith('{')) this.serverDecal(span, e, this.decals.get(name));
      }
    }
  }

  private drawDecals(fx: EffectsFrame): void {
    if (!this.decals.ready || !this.map) return;
    const span = this.span(fx.time);
    this.extend(span, fx.time);
    const hi = upperBound(span.times, fx.time);
    const lo = Math.max(0, hi - MAX_DECALS);
    const logos = this.sprays(fx.time).recs.filter((r) => r.time <= fx.time && r.until > fx.time);
    const mapDecals = this.mapDecals();
    logos.unshift(...mapDecals.recs);
    const sig = `${span.index}:${lo}:${hi}|${logos.map((r) => r.time).join(',')}`;
    if (sig === this.decalSig && !span.dynamic && !this.sprayLog?.dynamic && !mapDecals.dynamic) return;
    this.decalSig = sig;
    const list: DecalDraw[] = [];
    let byIndex: Map<number, EntityState> | null = null;
    const m = new Float32Array(12);
    for (const r of [...logos, ...span.recs.slice(lo, hi)]) {
      if (!r.ent) { list.push(r); continue; }
      byIndex ??= new Map(fx.entities.map((e) => [e.index, e]));
      const e = byIndex.get(r.ent);
      if (!e || e.model !== `*${r.model}` || !brushShown(e)) continue;
      entityTransform(e.origin, e.angles, 1, m);
      list.push({
        tex: r.tex, light: r.light,
        polys: r.polys.map((p) => {
          const out = new Float32Array(p.length);
          for (let k = 0; k < p.length; k += 5) {
            const w = toWorld(m, p, k);
            out[k] = w[0]; out[k + 1] = w[1]; out[k + 2] = w[2]; out[k + 3] = p[k + 3]; out[k + 4] = p[k + 4];
          }
          return out;
        }),
      });
    }
    this.decalBatch.set(list);
  }

  // ------------------------------------------------------------------ blood and sparks from the server

  private blood(e: EffectEvent, id: number, age: number, fx: EffectsFrame): void {
    const d = e.data ?? {};
    if (d.te === 'sprite') this.bloodSprite(e, id, age);
    else if (d.te === 'stream') this.bloodStream(e, id, age, fx);
  }

  /**
   * TE_BLOODSPRITE (R_BloodSprite): the spray sprite plays once in a quarter second and the drops
   * fly out from the hit. Counts, speeds, sizes and colours are the engine's (blood.ts).
   */
  private bloodSprite(e: EffectEvent, id: number, age: number): void {
    const d = e.data ?? {};
    const size = Number(d.scale) || 4;
    const colours = bloodColours(Number(d.color ?? 247), id);
    const spray = this.sprites.get(String(d.sprite || 'sprites/bloodspray.spr'));
    if (spray && age < 0.25) {
      this.batch(spray, 'alpha').add({
        center: e.origin, scale: sprayScale(size, id), frame: age * spray.frames.length * 4, roll: 0,
        color: this.paletteColor(colours.spray), alpha: 1, orient: 'parallel',
      });
    }
    const drop = this.sprites.get(String(d.drop || 'sprites/blood.spr'));
    if (!drop || age >= 2) return;
    let drops = this.bloodDrops.get(id);
    if (!drops) this.bloodDrops.set(id, (drops = bloodDrops(id, e.origin, size, drop.frames.length, this.map)));
    const color = this.paletteColor(colours.drops);
    const b = this.batch(drop, 'alpha');
    for (const o of drops) {
      const center = dropAt(o, age);
      if (center) b.add({ center, scale: o.scale, frame: o.frame, roll: 0, color, alpha: 1, orient: 'parallel' });
    }
  }

  /**
   * TE_BLOODSTREAM (R_BloodStream), the jet of a headshot: 100 particles along the direction at the
   * sent speed, fanned upward, that fall for 2 seconds, and speed / 5 slower groups of three that
   * drip for 3. Colours are the palette entry sent plus 0 to 9.
   */
  private bloodStream(e: EffectEvent, id: number, age: number, fx: EffectsFrame): void {
    if (age >= 3) return;
    const d = e.data ?? {};
    const dir: Vec3 = [Number(d.dx) || 0, Number(d.dy) || 0, Number(d.dz) || 0];
    const speed = Number(d.amount) || 0;
    const pcolor = Number(d.color ?? 70);
    const put = (org: Vec3, v: Vec3, gravity: number, life: number, k: number): void => {
      if (age >= life) return;
      this.particle([org[0] + v[0] * age, org[1] + v[1] * age, org[2] + v[2] * age - 0.5 * gravity * age * age], this.paletteColor(pcolor + Math.floor(rand(id, k) * 10)), fx);
    };
    let arc = 0.05;
    for (let i = 0; i < 100; i++) {
      put(e.origin, [dir[0] * speed, dir[1] * speed, (dir[2] - arc) * speed], 320, 2, i);
      arc -= 0.005;
    }
    arc = 0.075;
    for (let i = 0; i < Math.floor(speed / 5); i++) {
      const num = rand(id, 1000 + i * 8);
      const mul = num * 1.7 * speed * num;
      const v: Vec3 = [dir[0] * mul, dir[1] * mul, (dir[2] - arc) * mul];
      put(e.origin, v, 160, 3, 2000 + i * 8);
      for (let j = 0; j < 2; j++) {
        const s = 1001 + i * 8 + j * 3;
        put([e.origin[0] + rand(id, s) * 2 - 1, e.origin[1] + rand(id, s + 1) * 2 - 1, e.origin[2] + rand(id, s + 2) * 2 - 1], v, 160, 3, 2001 + i * 8 + j);
      }
      arc -= 0.005;
    }
  }

  /** TE_SPARKS (a grenade's spark shower), TE_STREAK_SPLASH (a bullet off a helmet), TE_ARMOR_RICOCHET, TE_GUNSHOT. */
  private sparks(e: EffectEvent, id: number, age: number, fx: EffectsFrame): void {
    const d = e.data ?? {};
    if (d.te === 'streak') {
      const color = Number(d.color) === 5 ? SPARK_RGB : TRACER_RGB;
      this.streakSplash(e.origin, [Number(d.dx) || 0, Number(d.dy) || 0, Number(d.dz) || 0], Number(d.speed) || 0, color, id, Number(d.count) || 0, -(Number(d.range) || 0), Number(d.range) || 0, age);
      return;
    }
    if (d.te === 'gunshot') { this.impactDust(e.origin, id, age, fx); return; }
    // R_SparkEffect: the ricochet flash for a tenth of a second, and eight sparks
    const richo = this.sprites.get('sprites/richo1.spr');
    if (richo && age < 0.1) {
      this.batch(richo, 'additive').add({
        center: e.origin, scale: 0.5 + rand(id, 5) * 0.5, frame: 0, roll: 45 * Math.floor(rand(id, 6) * 8),
        color: [1, 1, 1], alpha: (200 / 255) * (1 - age / 0.1), orient: 'parallel',
      });
    }
    if (d.te !== 'ricochet') this.sparkStreaks(e.origin, id, 8, -200, 200, age);
  }

  // ------------------------------------------------------------------ grenades

  private smoke(c: SmokeCloud, t: number, map: MapModel | null): void {
    const age = t - c.start;
    if (age < 0 || age >= SMOKE_LIFE) return;
    const o = c.origin;
    if (!c.reach && map) {
      // The thrown puffs collide with the world: each stops where its path meets a wall, and its
      // slow rise afterwards stops under a ceiling.
      const far = SMOKE_SEED_SPEED * SMOKE_BURST_DELAY + SMOKE_SEED_SPEED * SMOKE_SLOW * (SMOKE_SEED_LIFE - SMOKE_BURST_DELAY);
      c.reach = SMOKE_SEEDS.map((sd) => {
        const a = (sd.yaw * Math.PI) / 180;
        const z = o[2] + sd.up * SMOKE_BURST_DELAY;
        const tr = map.traceLine([o[0], o[1], z], [o[0] + Math.cos(a) * far, o[1] + Math.sin(a) * far, z]);
        const out = Math.max(0, tr.fraction * far - 16);
        const rise = sd.up * SMOKE_SLOW * SMOKE_SEED_LIFE;
        const at: Vec3 = [o[0] + Math.cos(a) * Math.min(out, SMOKE_SEED_SPEED * SMOKE_BURST_DELAY), o[1] + Math.sin(a) * Math.min(out, SMOKE_SEED_SPEED * SMOKE_BURST_DELAY), z];
        const up = map.traceLine(at, [at[0], at[1], at[2] + rise]);
        return { out, up: Math.max(0, up.fraction * rise - 16) };
      });
    }
    const atlas = this.sprites.get('sprites/gas_puff_01.spr') ?? this.puff;
    const b = this.batch(atlas, 'alpha', 'smoke');
    const pxScale = atlas.frames[0]?.w ?? 64;
    const frames = Math.max(1, atlas.frames.length);
    const id = c.id;
    const add = (k: number, p: Vec3, pa: number, life: number, grow: number) => {
      const alpha = smokeAlpha(pa, life);
      if (alpha <= 0) return;
      const grey = (155 + rand(id, k * 7 + 4) * 20) / 255;
      const spin = (rand(id, k * 7 + 5) - 0.5) * 2;
      b.add({
        center: p,
        scale: (175 + rand(id, k * 7 + 3) * 50 + pa * grow) / pxScale,
        // one of the sprite's two pictures, not animated
        frame: Math.floor(rand(id, k * 7 + 6) * frames) % frames,
        roll: rand(id, k * 7 + 2) * 360 + pa * spin,
        color: [grey, grey, grey],
        alpha,
        orient: 'parallel',
      });
    };
    SMOKE_SEEDS.forEach((sd, k) => {
      const a = (sd.yaw * Math.PI) / 180;
      const fast = Math.min(age, SMOKE_BURST_DELAY);
      const slow = Math.max(0, age - SMOKE_BURST_DELAY) * SMOKE_SLOW;
      const d = Math.min(SMOKE_SEED_SPEED * (fast + slow), c.reach?.[k].out ?? Infinity);
      const rise = Math.min(sd.up * slow, c.reach?.[k].up ?? Infinity);
      const p: Vec3 = [o[0] + Math.cos(a) * d, o[1] + Math.sin(a) * d, o[2] + sd.up * fast + rise];
      add(k, p, age, SMOKE_SEED_LIFE, 3);
    });
    SMOKE_RING.forEach((r, j) => {
      const k = SMOKE_SEEDS.length + j;
      const a = (r.yaw * Math.PI) / 180;
      const d = r.out[0] + rand(id, k * 7 + 1) * (r.out[1] - r.out[0]);
      add(k, [o[0] + Math.cos(a) * d, o[1] + Math.sin(a) * d, o[2] + r.up], age - SMOKE_RING_DELAY, SMOKE_PUFF_LIFE, 1.5);
    });
  }

  /**
   * The two small puffs every later event of a smoke grenade lets rise from it (the game's
   * follow-up puffs in hardware mode): black_smoke sprites at 200 of 255 in the grenade's grey,
   * leaving along the direction the event carries, one at 5 to 15 units a second and one, turned
   * 15 degrees, at 0.75 of 2 to 10.
   */
  private smokeWisp(e: EffectEvent, id: number, age: number): void {
    const d = e.data ?? {};
    const dir: Vec3 = [Number(d.fparam1) || 0, Number(d.fparam2) || 0, (Number(d.iparam1) || 0) / 100];
    const grey = (155 + Math.floor(rand(id, 1) * 21)) / 255;
    const turn = 0.261793, ct = Math.cos(turn), st = Math.sin(turn);
    const puffs: { v: Vec3; scale: number; fps: number }[] = [
      { v: dir, scale: 1, fps: 25 },
      { v: [(dir[0] * ct - dir[1] * st) * 0.75, (dir[0] * st + dir[1] * ct) * 0.75, dir[2] * 0.75], scale: 1.2, fps: 20 },
    ];
    puffs.forEach((p, k) => {
      const atlas = this.sprites.get(`sprites/black_smoke${1 + Math.floor(rand(id, 10 + k) * 4)}.spr`);
      if (!atlas) return;
      const frame = age * p.fps;
      if (frame >= atlas.frames.length) return;
      const speed = (k === 0 ? Math.floor(5 + rand(id, 20) * 5) : Math.floor(2 + rand(id, 21) * 3)) + Math.floor(rand(id, 22 + k) * 6);
      this.batch(atlas, 'alpha').add({
        center: [e.origin[0] + p.v[0] * speed * age, e.origin[1] + p.v[1] * speed * age, e.origin[2] + p.v[2] * speed * age],
        scale: p.scale + rand(id, 30 + k) * p.scale / 2, frame, roll: 0,
        color: [grey, grey, grey], alpha: 200 / 255, orient: 'parallel',
      });
    });
  }

  /** TE_SMOKE (dark puff after an HE grenade): alpha sprite rising 30 units/s, scale / 10, one pass of its frames. */
  private teSmoke(e: EffectEvent, id: number, age: number): void {
    const d = e.data ?? {};
    const atlas = this.sprites.get(String(d.sprite ?? 'sprites/steam1.spr'));
    if (!atlas) return;
    const fps = Number(d.framerate) || 10;
    const frame = age * fps;
    if (frame >= atlas.frames.length) return;
    // R_Sprite_Smoke: a grey between 20 and 35 of 255, as it is (nearly black in the game's picture)
    const grey = (20 + rand(id, 1) * 15) / 255;
    this.batch(atlas, 'alpha').add({
      center: [e.origin[0], e.origin[1], e.origin[2] + 20 + age * 30],
      scale: (Number(d.scale) || 10) / 10, frame, roll: 0,
      color: [grey, grey, grey], alpha: Math.min(1, (atlas.frames.length - frame) / 3), orient: 'parallel',
    });
  }

  /**
   * R_AttachTentToPlayer (hw.dll): a sprite that stays `height` units over the player's origin, drawn
   * as it is (normal render mode, full bright), its frames played at 1 a second in a loop.
   */
  private attachment(e: EffectEvent, age: number): void {
    const atlas = this.sprites.get(String(e.data?.sprite ?? ''));
    const ps = e.slot ? this.tl?.playerAt(e.slot, e.time + age) : null;
    if (!atlas || !ps) return;
    this.batch(atlas, atlas.blend).add({
      center: [ps.origin[0], ps.origin[1], ps.origin[2] + e.origin[2]],
      scale: 1, frame: Math.floor(age) % atlas.frames.length, roll: 0, color: [1, 1, 1], alpha: 1, orient: 'parallel',
    });
  }

  private explosion(e: EffectEvent, id: number, age: number, bomb: boolean): void {
    const d = e.data ?? {};
    const parts: { path: string; scale: number; fps: number; at: number; off: Vec3 }[] = [];
    const spr = typeof d.sprite === 'string' ? d.sprite : typeof d.model === 'string' ? d.model : '';
    if (spr.endsWith('.spr')) {
      // TE_EXPLOSION as sent: sprite, scale in tenths, frame rate.
      parts.push({ path: spr, scale: Number(d.scale ?? 25) / 10, fps: Number(d.framerate ?? 30), at: 0, off: [0, 0, 0] });
    } else if (bomb) {
      for (let k = 0; k < 6; k++) {
        parts.push({
          path: k % 2 ? 'sprites/eexplo.spr' : 'sprites/fexplo.spr', scale: 5 + rand(id, k) * 2.5, fps: 20,
          at: k * 0.18, off: [(rand(id, k + 10) - 0.5) * 260, (rand(id, k + 20) - 0.5) * 260, 40 + rand(id, k + 30) * 120],
        });
      }
    } else {
      // CS HE grenade: fexplo at +20 (scale 2.5) and eexplo offset (scale 3), both 30 fps.
      parts.push({ path: 'sprites/fexplo.spr', scale: 2.5, fps: 30, at: 0, off: [0, 0, 20] });
      parts.push({ path: 'sprites/eexplo.spr', scale: 3, fps: 30, at: 0, off: [(rand(id, 1) - 0.5) * 128, (rand(id, 2) - 0.5) * 128, 30 + rand(id, 3) * 5] });
    }
    for (const p of parts) {
      const atlas = this.sprites.get(p.path);
      if (!atlas) continue;
      const lt = age - p.at;
      if (lt < 0) continue;
      const frame = lt * p.fps;
      if (frame >= atlas.frames.length) continue;
      // R_Sprite_Explode (hw.dll): an additive sprite at 180 of 255, put 10 units up, rising 8 a second
      this.batch(atlas, 'additive').add({
        center: [e.origin[0] + p.off[0], e.origin[1] + p.off[1], e.origin[2] + p.off[2] + 10 + 8 * lt],
        scale: p.scale, frame, roll: 0, color: [1, 1, 1], alpha: EXPLOSION_AMOUNT, orient: 'parallel',
      });
    }
    // R_FlickerParticles: 15 bright specks that rise from the explosion for two seconds
    if (spr.endsWith('.spr') && !(Number(d.flags) & 8) && age < 2) {
      const color = this.paletteColor(254);
      for (let k = 0; k < 15; k++) {
        const vx = rand(id, 300 + k * 3) * 64 - 32, vy = rand(id, 301 + k * 3) * 64 - 32, vz = 80 + rand(id, 302 + k * 3) * 63;
        this.speck([e.origin[0] + vx * age, e.origin[1] + vy * age, e.origin[2] + vz * age - 20 * age * age], color);
      }
    }
  }

  private flash(e: EffectEvent, age: number): void {
    const a = age < 0.05 ? 1 : Math.max(0, 1 - (age - 0.05) / 0.25);
    this.batch(this.glow, 'additive').add({
      center: e.origin, scale: 260 / 64, frame: 0, roll: 0, color: [1, 1, 1], alpha: a, orient: 'parallel',
    });
  }

  // ------------------------------------------------------------------ guns, bomb, sprites, shadows

  private muzzleFlash(s: ShotEvent, id: number, fx: EffectsFrame): void {
    const pos = fx.muzzle(s.slot);
    if (!pos) return;
    const atlas = this.sprites.get('sprites/muzzleflash1.spr');
    if (!atlas) return;
    // R_MuzzleFlash type 40: rifle flash, scale 0.4 * (0.5..0.6), roll in steps of 90.
    this.batch(atlas, 'additive').add({
      center: pos, scale: 0.4 * (0.5 + rand(id, 1) * 0.1), frame: 0, roll: 90 * Math.floor(rand(id, 2) * 4),
      color: [1, 1, 1], alpha: 1, orient: 'parallel',
    });
  }

  /** First-person muzzle flash at the view model's attachment (drawn with the view model). */
  viewModelFlash(pos: Vec3, type: number, seed: number): void {
    const index = (type % 10) % 3;
    let scale = Math.floor(type / 10) * 0.1;
    if (scale === 0) scale = 0.5;
    const atlas = this.sprites.get(`sprites/muzzleflash${index + 1}.spr`);
    if (!atlas) return;
    this.batch(atlas, 'additive', 'view').add({
      center: pos, scale: index === 0 ? scale * (0.5 + rand(seed, 1) * 0.1) : scale,
      frame: Math.floor(rand(seed, 3) * atlas.frames.length), roll: index === 0 ? 90 * Math.floor(rand(seed, 2) * 4) : rand(seed, 2) * 360,
      color: [1, 1, 1], alpha: 1, orient: 'parallel',
    });
  }

  /** The planted C4's blink (TE_GLOWSPRITE ledglow every 2 s, 0.1 s); a dropped bomb does not blink. */
  bombLight(pos: Vec3, time: number): void {
    const plant = this.plants.find((p) => p.from <= time && time < p.to);
    if (!plant) return;
    const phase = (time - plant.from) % 2;
    if (phase > 0.1) return;
    const atlas = this.sprites.get('sprites/ledglow.spr');
    if (!atlas) return;
    this.batch(atlas, 'additive').add({
      center: [pos[0], pos[1], pos[2] + 5], scale: 0.3, frame: 0, roll: 0, color: [1, 1, 1], alpha: 1, orient: 'parallel',
    });
  }

  /**
   * The round shadow under a player (cl_shadows, the game's StudioDrawShadow): the shadow sprite
   * flat on the floor below, `half` units to each side, darker the nearer the floor is (nothing
   * past 150 units).
   */
  shadow(origin: Vec3, half: number, map: MapModel | null): void {
    const atlas = this.sprites.get('sprites/shadow_circle.spr');
    if (!atlas || !map) return;
    const tr = map.traceLine(origin, [origin[0], origin[1], origin[2] - 150]);
    if (tr.fraction >= 1 || tr.fraction <= 0 || !tr.normal) return;
    const n = tr.normal;
    // two axes lying in the floor
    const right = new THREE.Vector3(n[2], 0, -n[0]);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3(n[0], n[1], n[2]).cross(right).normalize();
    this.batch(atlas, 'alpha', 'ground').add({
      center: [tr.endPos[0] + n[0] * 0.2, tr.endPos[1] + n[1] * 0.2, tr.endPos[2] + n[2] * 0.2],
      scale: (half * 2 * n[2]) / (atlas.frames[0]?.w ?? 64), frame: 0, roll: 0, color: [0, 0, 0], alpha: 1 - tr.fraction,
      orient: 'oriented', axes: { right, up },
    });
  }

  /** A sprite entity (env_sprite, env_glow, ...). */
  spriteEntity(e: EntityState, time: number): void {
    const atlas = this.sprites.get(e.model);
    if (!atlas) return;
    const n = atlas.frames.length;
    let frame = e.frame;
    if (e.frameRate > 0 && time > e.animTime) frame += (time - e.animTime) * e.frameRate;
    frame = n > 0 ? ((frame % n) + n) % n : 0;
    const additive = e.renderMode === 3 || e.renderMode === 5 || atlas.blend === 'additive';
    const rc = e.renderColor;
    const color: [number, number, number] = e.renderMode !== 0 && (rc[0] || rc[1] || rc[2]) ? [rc[0] / 255, rc[1] / 255, rc[2] / 255] : [1, 1, 1];
    let alpha = e.renderMode === 0 ? 1 : e.renderAmt / 255;
    let scale = e.scale > 0 ? e.scale : 1;
    const glow = e.renderMode === 3 && this.eye !== null;
    if (glow) {
      // a glow (lamp flare) fades with distance, keeps its size on screen and is not drawn at
      // all when something stands between it and the eye
      const eye = this.eye!;
      const dist = Math.hypot(e.origin[0] - eye[0], e.origin[1] - eye[1], e.origin[2] - eye[2]);
      const free = this.sight ? this.sight(eye, e.origin) : 1;
      const g = glowBlend(dist, free, e.renderFx);
      alpha *= g.brightness;
      scale *= g.scale;
    }
    if (alpha <= 0) return;
    const type = atlas.sprite.type;
    let orient: BillboardItem['orient'] = type === 0 || type === 1 ? 'upright' : type === 3 || type === 4 ? 'oriented' : 'parallel';
    let axes: BillboardItem['axes'];
    if (orient === 'oriented') {
      const v = angleVectors(e.angles);
      axes = { right: new THREE.Vector3(...v.right), up: new THREE.Vector3(...v.up) };
      if (type === 4) orient = 'parallel';
    }
    this.batch(atlas, additive ? 'additive' : 'alpha', glow ? 'glow' : 'world').add({
      center: e.origin, scale, frame, roll: type === 4 ? e.angles[2] : 0, color, alpha, orient, axes,
    });
  }

  /** Upload this frame's quads for the camera. */
  finish(camera: THREE.Camera): void {
    for (const b of this.batches.values()) b.build(camera);
    // The game draws see-through things from far to near, whatever their kind: a grenade's black
    // smoke hides the fire behind it. Each batch is one mesh, so the batches are put in the order
    // of their nearest quad (the marks on the floor stay first, streaks go last).
    const cp = camera.position;
    const order: { mesh: THREE.Mesh; d: number }[] = [];
    for (const [key, b] of this.batches) {
      if (!b.count || key.endsWith('|ground') || key.endsWith('|view')) continue;
      order.push({ mesh: b.mesh, d: b.nearest(cp.x, cp.y, cp.z) });
    }
    order.sort((a, b) => b.d - a.d);
    order.forEach((o, i) => { o.mesh.renderOrder = i; });
    this.streaks.mesh.renderOrder = order.length;
    this.streaks.build(camera);
    this.shells.finish();
  }

  /** Sprites, decal pictures, shell and piece models, spray logos, the texture material list and the particle palette. */
  preload(): Promise<unknown> {
    const pieceModels = new Set<string>(), attached = new Set<string>();
    for (const e of this.tl?.effects ?? []) {
      const m = e.type === 'other' && e.data?.te === 'breakmodel' ? String(e.data.model ?? '') : '';
      if (m.endsWith('.mdl')) pieceModels.add(m);
      const a = e.type === 'other' && e.data?.te === 'attach' ? String(e.data.sprite ?? '') : '';
      if (a.endsWith('.spr')) attached.add(a);
    }
    const perDemo = [...[...attached].map((p) => this.sprites.load(p)),this.logos.load().then(() => { this.sprayLog = null; this.decalSig = ''; }), ...[...pieceModels].map((p) => this.studio.load(p))];
    this.assets ??= Promise.all([
      this.decals.load(),
      this.shells.preload(),
      this.fs.readText('sound/materials.txt').then((text) => { this.texTypes = new TextureTypes(text); }),
      this.fs.read('gfx/palette.lmp').then((bytes) => { if (bytes && bytes.length >= 768) this.palette = bytes; }),
    ]).then(() => this.forget());
    return Promise.all([this.assets, ...perDemo, ...EFFECT_SPRITES.map((p) => this.sprites.load(p))]);
  }

  dispose(): void {
    for (const b of this.batches.values()) b.dispose();
    this.batches.clear();
    this.streaks.dispose();
    this.decalBatch.dispose();
    this.decals.dispose();
    this.logos.dispose();
    this.shells.clear();
  }
}
