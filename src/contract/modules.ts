// Interfaces between modules. Each module's real class/functions must satisfy these.
// Only the orchestrator edits this file; ask for changes in your final report.
import type * as THREE from 'three';
import type { FocusSpec } from '../clips/focus.ts';
import type { GameFS } from '../core/gamefs.ts';
import type { DemoTimeline, Snapshot, Team, Vec3 } from './types.ts';

// ================================================================ demo module (src/demo/)
// export function parseDemo(bytes: Uint8Array, opts?: ParseOptions): TimelineData   (src/demo/index.ts)
// export function createTimeline(data: TimelineData): DemoTimeline                   (src/demo/index.ts)
// export function timelineTransferables(data: TimelineData): ArrayBuffer[]           (src/demo/index.ts)
// export function parseDemoInWorker(bytes, opts): Promise<DemoTimeline>              (src/demo/client.ts, runs src/demo/worker.ts)
// export function killsByRound(tl, slot): RoundKills[]                               (src/demo/analysis.ts)
// export function coverageOf(tl, slot, start, end): number                          (src/demo/analysis.ts)

export interface ParseOptions {
  fileName?: string;
  onProgress?: (fraction: number) => void;
  /** parseDemoInWorker: aborting stops the worker and rejects with an AbortError. */
  signal?: AbortSignal;
}

/** Plain data (structured-clone friendly; big arrays are typed arrays so they can be transferred). */
export type TimelineData = { readonly __timelineData: true } & Record<string, unknown>;

export interface RoundKills {
  round: number;            // RoundInfo.number
  liveRound: number;
  kills: number;
  headshots: number;
  died: boolean;
  label: string;            // "", "2K", "3K", "4K", "ACE"
  killTimes: number[];
}


// ================================================================ map module (src/render/map/)
// export async function loadMap(fs: GameFS, mapName: string, onProgress?): Promise<MapModel>   (src/render/map/index.ts)

export interface MapModel {
  readonly name: string;
  /** Static world (BSP model 0) with textures and lightmaps; add once to the scene. */
  readonly world: THREE.Object3D;
  /** Skybox; the viewer keeps it centred on the camera. null if the map has no sky texture. */
  readonly sky: THREE.Object3D | null;
  /** A fresh instance of brush submodel "*index" (doors, func_wall, breakables), placed at the origin. */
  createBrushModel(index: number): THREE.Object3D | null;
  /** Apply an entity's render mode (0 normal, 1 color, 2 texture, 3 glow, 4 solid/alpha-test, 5 additive)
   *  to an object made by createBrushModel. */
  applyRender(obj: THREE.Object3D, renderMode: number, renderAmt: number, renderColor: Vec3): void;
  readonly entities: Record<string, string>[];   // the BSP entity lump
  readonly bounds: { min: Vec3; max: Vec3 };
  /** Line trace against the world (hull 0). fraction 1 = no hit. */
  traceLine(start: Vec3, end: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null };
  /** Light level at a point, 0..1 per channel (from lightmaps), for lighting studio models. */
  lightAt(point: Vec3): [number, number, number];
  /** The raw light (0..255, before any curve) of the floor below a point, as models are lit by it. */
  lightRawAt?(point: Vec3): [number, number, number];
  /** Animated textures and water follow demo time (the viewer calls it every frame). */
  setTime?(t: number): void;
  /** BSP contents at a point (-1 empty, -2 solid, -6 sky, ...); the viewer uses it for sky light. */
  pointContents?(p: Vec3): number;
  /** Line trace against brush model `model` (0 = the world) in the model's own space. */
  traceModel?(model: number, start: Vec3, end: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null };
  /** Texture name (lower case) of the first face of a model the line crosses, "" when none. */
  textureAt?(model: number, start: Vec3, end: Vec3): string;
  /**
   * A decal of width x height texels at pos (model space) the way the engine places it: the parts of
   * the model's faces it covers, each a polygon of x, y, z, u, v. normal = the side that was hit, if known.
   */
  /** Light (as drawn, 0..1 rgb) of the first lit face of a brush model (0 = world) that a line crosses, in the
   *  model's own space; null when it crosses none. Marks on a wall take the wall's light. */
  lightOnLine?(model: number, start: Vec3, end: Vec3): [number, number, number] | null;
  decalPolys?(model: number, pos: Vec3, width: number, height: number, normal: Vec3 | null): Float32Array[];
  /** The entity lump's entry for brush model *index: class, whether bullets stop at it, render mode. */
  brushInfo?(index: number): { classname: string; solid: boolean; renderMode: number } | null;
  /** Colour curve of walls; the viewer applies the same one to models. */
  readonly gamma?: { gamma: number; brightness: number; texGamma: number; lightGamma: number; lightScale: number };
  setGamma?(settings: Partial<{ gamma: number; brightness: number; texGamma: number; lightGamma: number; lightScale: number }>): void;
  dispose(): void;
}

// ================================================================ formats (src/formats/)
// bsp.ts, wad.ts, tga.ts, spr.ts, hudtxt.ts by the map module; mdl.ts by the viewer module.

export interface SpriteFrame { width: number; height: number; originX: number; originY: number; rgba: Uint8ClampedArray }
export interface Sprite {
  type: number;             // 0 parallel upright, 1 facing upright, 2 parallel, 3 oriented, 4 parallel oriented
  texFormat: number;        // 0 normal, 1 additive, 2 indexalpha, 3 alphatest
  maxWidth: number;
  maxHeight: number;
  frames: SpriteFrame[];    // RGBA already resolved by texFormat (alpha set for alphatest / indexalpha / additive = black)
}
// export function parseSprite(bytes: Uint8Array): Sprite                        (src/formats/spr.ts)
// export interface HudSpriteDef { name: string; res: number; file: string; x: number; y: number; w: number; h: number }
// export function parseHudTxt(text: string): HudSpriteDef[]                     (src/formats/hudtxt.ts)
// export function decodeTga(bytes: Uint8Array): { width: number; height: number; rgba: Uint8ClampedArray }   (src/formats/tga.ts)

// ================================================================ viewer module (src/render/)
// export class Viewer implements ViewerApi   (src/render/viewer.ts)  constructor(canvas: HTMLCanvasElement, fs: GameFS)

export type CameraSpec =
  | { mode: 'pov'; slot: number }                     // first person of a player (exact demo camera for the recorder)
  | { mode: 'chase'; slot: number; distance?: number; yaw?: number; pitch?: number } // third person orbit around a player
  | { mode: 'free'; origin: Vec3; angles: Vec3; fov?: number }; // free camera; fov = its CS fov at 4:3 (RenderOptions.fov without)

export interface RenderOptions {
  time: number;             // demo time (animation, effects). Rendering must depend only on inputs, never the wall clock.
  xray: boolean;            // players visible through walls as team-coloured glow (CS2 style)
  xrayStrength?: number;    // 0..1 how strongly the x-ray shows (default 1); effects fade it in and out
  xrayGlow?: number;        // 0..1 extra white on the x-ray (default 0); the bright start of an x-ray flash
  showViewModel: boolean;   // first-person weapon
  fov: number;              // CS fov at 4:3, default 90. In first person it multiplies with the demo's own fov
                            // (a scope), see combineFov in src/clips/campath.ts; a free camera's own fov replaces it
  hideSlots?: number[];
  /** The flashbang whiteout worked out from the grenades, for a player whose own screen fade the
   *  demo does not hold (every player of an HLTV demo). Default true; a fade the demo holds is
   *  always shown. */
  flashWhiteout?: boolean;
  /** Demo seconds one frame of the video covers: what the game shows for one drawn frame (a
   *  muzzle flash) stays that long. Missing: the demo time since the frame drawn before this one.
   *  The pictures a blurred frame is averaged from are a fraction of a frame apart and in no
   *  order, so they say it. */
  frameTime?: number;
  /** Show this many times the game's angle (the tangent of the half angle is multiplied, both
   *  ways): the wider view of a vertical video, see src/clips/output.ts. The first person weapon
   *  keeps the game's own projection. Missing = 1. */
  widen?: number;
  /** Depth of field: draw this picture from the point (x, y) of the lens disc (inside the unit
   *  circle), with the focus where `focus` says (src/clips/focus.ts). Averaging such pictures
   *  over the disc gives the depth of field. The first person weapon is drawn from the middle of
   *  the lens every time, so it stays sharp. */
  lens?: { x: number; y: number; focus: FocusSpec };
}

/**
 * Averaging several pictures into one (motion blur, depth of field; see src/clips/blur.ts). There
 * are two averages (slots 0 and 1) so that both clips of a transition can be worked on in turns.
 * An average lives until the viewer is resized; `epoch` moves when that happens.
 */
export interface ViewerBlend {
  readonly epoch: number;
  /** Start a new average in a slot: what was added to it is dropped. */
  begin(slot: number): void;
  /** Draw a picture as render() does and add it to the slot's average. */
  add(slot: number, snap: Snapshot, camera: CameraSpec, opts: RenderOptions): CameraResult;
  /** How many pictures the slot's average holds. */
  count(slot: number): number;
  /** Put the slot's average on the canvas. */
  show(slot: number): void;
}

export interface CameraResult {
  origin: Vec3; angles: Vec3; fovY: number; slot: number | null;
  /** false = the player is not in the demo at this time (outside the recorder's view); a dead player is present. */
  present: boolean;
  /** The camera's player is dead at this time (the camera shows the game's dead view). */
  dead?: boolean;
}

export interface ViewerApi {
  readonly canvas: HTMLCanvasElement;
  setMap(map: MapModel | null): void;
  /** Preloads every player / weapon / grenade model the demo uses. */
  setTimeline(tl: DemoTimeline | null): Promise<void>;
  setSize(width: number, height: number, pixelRatio?: number): void;
  /** Draws one frame. The WebGL context uses preserveDrawingBuffer so the canvas can be copied right after. */
  render(snap: Snapshot, camera: CameraSpec, opts: RenderOptions): CameraResult;
  /** Screen position (CSS pixels of the canvas) of a world point for the last rendered frame, null if behind. */
  project(point: Vec3): { x: number; y: number } | null;
  /** Averaging pictures; missing or null when the viewer (or the graphics card) cannot do it, and
   *  frames then come out without motion blur and depth of field. */
  readonly blend?: ViewerBlend | null;
  dispose(): void;
}

// ================================================================ HUD module (src/hud/)
// export async function loadHud(fs: GameFS): Promise<CsHud>   (src/hud/index.ts)

export interface HudOptions {
  status: boolean;          // health / armor / money / ammo / clock row
  killFeed: boolean;
  chat?: boolean;           // chat lines; missing = drawn with the kill feed (highlight videos pass false)
  crosshair: boolean;
  scoreboard: boolean;      // CS 1.6 scoreboard (Tab)
  /** Draw the scoreboard at the times the recording player had it open (client demos); missing = off. */
  recordedScoreboard?: boolean;
  spectatorBars: boolean;   // the black top/bottom bars of CS 1.6 spectator mode with the watched player's name
  radar?: boolean;          // CS 1.6 radar top-left with every living player in team colours; missing = off
  scale: number;            // 1 = 640-res sprites drawn as in game at the output height
  /** The 3D picture under the HUD shows this many times the game's angle (a vertical export with
   *  a wider view, see src/clips/output.ts): the sniper scope's circle is that much smaller.
   *  Missing = 1. */
  widen?: number;
}

export interface CsHud {
  /**
   * Draw the in-game HUD for `watched` at `time` onto a 2D canvas of the given size. The canvas
   * should hold the frame the HUD belongs to: the game adds its HUD sprites to the picture, so they
   * come out as in the game only on top of it (on an empty canvas they are drawn alone).
   */
  draw(ctx: CanvasRenderingContext2D, width: number, height: number, tl: DemoTimeline, time: number, watched: number, opts: HudOptions): void;
  /** Weapon kill icon from hud.txt ("d_ak47"), coloured; for UI lists. null if unknown. */
  killIcon(weapon: string, headshot?: boolean): HTMLCanvasElement | null;
}

// ================================================================ audio module (src/audio/)
// export class GameAudio implements GameAudioApi   (src/audio/gameaudio.ts)  constructor(fs: GameFS, tl: DemoTimeline, map?: MapModel | null)

export interface Listener { origin: Vec3; angles: Vec3; slot: number | null }

export interface AudioSegment {
  outStart: number;                         // output seconds
  outEnd: number;
  demoAt(outTime: number): number;          // output time -> demo time (slow motion = slower)
  listenerAt(outTime: number): Listener;
  gain: number;                             // 0..1 (fades)
}

export interface AudioRenderPlan {
  sampleRate: number;
  duration: number;                         // output seconds
  segments: AudioSegment[];
}

export interface GameAudioApi {
  preload(onProgress?: (f: number) => void): Promise<void>;
  /** Live preview: call every animation frame. */
  update(ctx: AudioContext, time: number, playing: boolean, rate: number, listener: Listener): void;
  /** Stop everything (seek / pause / switch demo). */
  stopAll(): void;
  setVolume(v: number): void;
  /** Offline mix for export. opts.onProgress gets 0..1 while it mixes; opts.signal cancels it (rejects with the abort reason). */
  renderOffline(plan: AudioRenderPlan, opts?: { signal?: AbortSignal; onProgress?: (fraction: number) => void }): Promise<AudioBuffer>;
}

// ================================================================ app (src/app/), owned by the UI module

export interface AppState {
  demoPath: string | null;
  time: number;
  playing: boolean;
  speed: number;            // 0.25 .. 8
  watched: number;          // slot whose POV / HUD is shown, 0 = none
  camera: CameraSpec;
  xray: boolean;
  showHud: boolean;
  showViewModel: boolean;
  volume: number;
}

/** A source of finished frames that takes over the main view (the clip and movie previews). */
export interface FrameSource {
  duration: number;
  /** Draw output time `t` onto ctx (canvas of width x height). */
  draw(ctx: CanvasRenderingContext2D, width: number, height: number, t: number): void;
}

export interface AppContext {
  readonly fs: GameFS;
  readonly timeline: DemoTimeline | null;
  readonly map: MapModel | null;
  readonly viewer: ViewerApi;
  readonly hud: CsHud | null;
  readonly audio: GameAudioApi | null;
  readonly state: Readonly<AppState>;
  set(patch: Partial<AppState>): void;
  seek(time: number): void;
  play(): void;
  pause(): void;
  watch(slot: number): void;
  /** Take over the main view with rendered highlight frames (null gives it back to normal playback). */
  setFrameSource(src: FrameSource | null, playFrom?: number): void;
  on(event: 'timeline' | 'state' | 'tick', cb: () => void): () => void;
  api: ServerApiClient;
}

// ================================================================ server API (server/), client in src/app/api.ts

export interface DemoEntry { name: string; path: string; size: number; mtime: number; map: string }
export interface StudioConfig {
  gameDir: string; demoDirs: string[]; outputDir: string; downloadDir: string;
  /** Fetch files a demo's server required and no game folder has, from the address in the demo.
   *  Missing in answers from older servers: on. */
  fetchServerFiles?: boolean;
  /** In answers from /api/config only (never saved): false when no Counter-Strike 1.6 was found
   *  in gameDir, which is then only a guess. */
  gameFound?: boolean;
}
export interface ExportBegin { name: string; width: number; height: number; fps: number; frameFormat: 'jpeg' | 'png'; crf?: number }
/** File export: the page makes the MP4 itself; `name` without extension, `info` one line for the server log. */
export interface ExportFileBegin { name: string; info?: string }

export interface ServerApiClient {
  config(): Promise<StudioConfig>;
  saveConfig(patch: Partial<StudioConfig>): Promise<StudioConfig>;
  demos(): Promise<DemoEntry[]>;
  // ffmpeg export (fallback when the page cannot encode H.264): frames and a WAV go to ffmpeg on the server
  exportBegin(req: ExportBegin): Promise<{ id: string }>;
  exportFrame(id: string, index: number, image: Blob): Promise<void>;
  exportAudio(id: string, wav: Blob): Promise<void>;
  exportEnd(id: string): Promise<{ file: string }>;
  exportCancel(id: string): Promise<void>;
  // File export (default): the page streams the finished MP4 bytes, the server writes them to
  // "<file>.part" in StudioConfig.outputDir and renames it on finish. Optional: without these
  // the exporter uses the ffmpeg export.
  /** Reserves a unique name in the output folder; `file` is the final path. */
  exportFileBegin?(req: ExportFileBegin): Promise<{ id: string; file: string }>;
  /** Appends bytes; `at` must equal the number of bytes sent before. */
  exportFileAppend?(id: string, at: number, data: Blob): Promise<void>;
  /** Rewrites bytes already sent (e.g. a size field in the file header). */
  exportFileWrite?(id: string, at: number, data: Blob): Promise<void>;
  /** Closes and renames the file; returns the final path (another free name if the reserved one was taken). */
  exportFileFinish?(id: string): Promise<{ file: string; bytes: number }>;
  /** Deletes the partial file. */
  exportFileCancel?(id: string): Promise<void>;
  /** True when the server can start ffmpeg (the fallback export needs it; the installed program
   *  ships none). Optional: without it the exporter only uses ffmpeg when the page has no H.264. */
  ffmpegAvailable?(): Promise<boolean>;
  reveal(file: string): Promise<void>;     // show the file in Explorer
}

// ================================================================ highlights (src/clips/)
// The render engine takes a RenderJob (src/highlights/types.ts):
// export function planJob(job: RenderJob, world?: MoveWorld | null): JobPlan           (src/clips/plan.ts)
// export function createJobSource(job, app, options?): JobSource                       (src/clips/compositor.ts)
// export async function exportJob(job, app, onProgress, signal?, extras?): Promise<ExportResult>   (src/clips/exporter.ts)
// export function buildAudioPlan(job, plan, tl, sampleRate?): AudioRenderPlan          (src/clips/audioplan.ts)

export type TeamSide = Team;
