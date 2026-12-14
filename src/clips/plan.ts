// Render planner: turns a RenderJob into a timeline of output seconds.
//
// Pure and deterministic (no DOM, no clock), so it runs in Node for tests and gives the exporter
// and the live preview exactly the same frames.
//
// Layout of a job in output time:
//
//   [clip 1]--[clip 2]-- ... --[clip n]
//          ^^^ each clip's transitionIn overlaps the tail of the clip before it; during the
//              overlap both clips are on screen and FrameSpec.transition says how to mix them.
//
// The video starts and ends on a hard cut (raw): the first clip's transitionIn is ignored and
// there is no fade at the end.
//
// Inside a clip, demo time advances at the speed of the clip's speed line (./speed.ts): normal
// speed without one. The line is cut into stretches where the speed is straight in demo time, so
// output time <-> demo time is exact in both directions, continuous and never runs backwards.
// Every output frame shows one demo time: slow motion is more frames of the demo, never frames
// mixed together.
//
// The other effects cover the output time of their demo span (the part inside the clip): x-ray
// (strength and look), hud (which HUD parts show), camera (whose eyes, a camera path, or a ready-made
// move: an orbit or a follow camera) and field of view. Where two effects of the same type overlap,
// the later one in the list wins. The job's own HUD rule (RenderJob.output.hud: as edited, kill
// feed and crosshair only, or off) is applied to every frame after the clip's HUD effects.
//
// A camera path and a field of view effect are worked out per frame from the frame's demo time
// (src/clips/campath.ts), so they follow the speed line and are the same in the preview and the
// export. A path gives a free camera with its own field of view. A field of view effect changes
// the first person view only; there it multiplies with the fov the demo has (a scope), so a
// scoped shot stays scoped and gets closer still. It does nothing while a path camera is on.
//
// An orbit or a follow camera (src/clips/moves.ts) is worked out per frame too, from where its
// player is at the frame's demo time. That needs the demo and the map, which the planner does not
// have: whoever draws or mixes from the plan hands them in as a MoveWorld. Like a path it comes out
// as a free camera, so nothing of the first person view (weapon, crosshair) is drawn with it and
// the player's own body is. A plan made without a MoveWorld has the same lengths and times, and
// shows the clip's first person where a move would be.
//
// Motion blur and depth of field are not pictures of their own: a frame that has one is the
// average of several pictures of the demo (src/clips/blur.ts). The plan says how each frame is to
// be blurred (LayerSpec.shutter, LayerSpec.focus) and gives the layer of each of those pictures
// (JobPlan.sampleLayer): a sample is a video time a little before the frame's, and its demo time
// comes from the same speed line as everything else, so slow motion blurs less of the demo per
// frame. A focus on a player is looked up in the demo through the same MoveWorld as the moves.
import type { CameraSpec } from '../contract/modules.ts';
import type { HighlightEffect, RenderClip, RenderJob, StitchTransition, XrayLook, EffectOf } from '../highlights/types.ts';
import { clampShutter } from './blur.ts';
import { FOV_NORMAL, makeFovCurve, makePath, type CameraPath, type FovCurve } from './campath.ts';
import { makeFocusCurve, resolveFocus, type FocusCurve, type FocusSpec } from './focus.ts';
import { movePose, moveSpec, type MoveSpec, type MoveWorld } from './moves.ts';
import { hudForMode } from './output.ts';
import { demoAtSegments, outAtSegments, segmentAtOut, segmentSpeedAt, speedSegments, type SpeedSegment } from './speed.ts';

export type { SpeedSegment } from './speed.ts';

// ---------------------------------------------------------------- public types

/** Which parts of the HUD show. */
export interface HudParts {
  /** health, armour, money, ammo, timer */
  status: boolean;
  killFeed: boolean;
  /** crosshair and scope overlay (only drawn when the camera is first person) */
  crosshair: boolean;
}

/** Base HUD of a clip with no hud effect. */
export const BASE_HUD: Readonly<HudParts> = { status: true, killFeed: true, crosshair: true };

/**
 * An effect window in local output time. [start, end) is the part inside the clip, where it shows.
 * fullStart / fullEnd are the whole effect when the clip cuts it (the part outside counted at the
 * speed the clip plays at that edge), so an effect running across a cut keeps its shape instead of
 * starting over; missing means uncut.
 */
export interface EffectWindow {
  start: number;
  end: number;
  fullStart?: number;
  fullEnd?: number;
}

/** An x-ray effect in local output time. */
export interface XrayWindow extends EffectWindow {
  look: XrayLook;
  /** 0..1 */
  strength: number;
}

/** A hud, camera or field of view effect as a demo span (inside the clip). */
export interface HudWindow { demoStart: number; demoEnd: number; hud: HudParts }
/** `camera` is whose eyes; a path camera has `path` instead and an orbit or follow camera `move`:
 *  those are worked out per demo time. */
export interface CameraWindow { demoStart: number; demoEnd: number; camera: CameraSpec | null; path?: CameraPath; move?: MoveSpec }
export interface FovWindow { demoStart: number; demoEnd: number; curve: FovCurve }
/** A motion blur effect: the share of the frame time the shutter is open. */
export interface BlurWindow { demoStart: number; demoEnd: number; shutter: number }
export interface FocusWindow { demoStart: number; demoEnd: number; curve: FocusCurve }

export interface PlannedPiece {
  /** Index in plan.pieces. */
  index: number;
  /** Index of the clip in job.clips. */
  clipIndex: number;
  clip: RenderClip;
  /** Output time of the first frame (start of this piece's transition in). */
  outStart: number;
  /** Output time after the last frame. */
  outEnd: number;
  duration: number;
  /** Effective transition into this piece (cut for the first piece; duration clamped to fit both pieces). */
  transitionIn: { type: StitchTransition; duration: number };
  segments: SpeedSegment[];
  /** Kill times inside the clip range (demo time, sorted). */
  killDemo: number[];
  /** Local output time of each of those kills. */
  killOut: number[];
  xray: XrayWindow[];
  huds: HudWindow[];
  cameras: CameraWindow[];
  fovs: FovWindow[];
  blurs: BlurWindow[];
  focuses: FocusWindow[];
  /** Map local output seconds -> demo time. */
  demoAt(local: number): number;
  /** Map demo time -> local output seconds (first output time showing that demo time). */
  outAt(demo: number): number;
  speedAt(local: number): number;
  /** Camera in use at a demo time of this clip (a path, orbit or follow camera: a free camera at
   *  its place then). */
  cameraAt(demo: number): CameraSpec;
  /** Field of view of the first person view at a demo time of this clip (90 without an effect). */
  fovAt(demo: number): number;
  /** HUD parts at a demo time of this clip (before the first person rule for the crosshair). */
  hudAt(demo: number): HudParts;
  /** Motion blur at a demo time of this clip: the share of the frame time the shutter is open
   *  (0 without an effect). */
  shutterAt(demo: number): number;
  /** Depth of field at a demo time of this clip, with the players in focus looked up in the demo
   *  at that time; null without an effect or at strength 0. */
  focusAt(demo: number): FocusSpec | null;
  /** The demo time since which the camera on at `demo` has been on without a break: the clip's
   *  start, or where a camera effect last took over or let go. The samples of a blurred frame do
   *  not reach back past it, so a switch of camera inside a clip stays a clean cut. */
  cameraSince(demo: number): number;
}

export interface LayerSpec {
  piece: number;
  clipIndex: number;
  clip: RenderClip;
  /** demo time shown by this layer */
  demoTime: number;
  /** output seconds since this piece started */
  local: number;
  /** demo seconds per output second right now */
  speed: number;
  /** CS fov at 4:3 the 3D picture is drawn with (RenderOptions.fov): the field of view effect's
   *  value in first person (the viewer multiplies it with a scope's), a path camera's own, else 90 */
  fov: number;
  /** x-ray for this frame */
  xray: boolean;
  /** 0..1 how strongly the x-ray shows (look envelope times the effect's strength) */
  xrayStrength: number;
  /** 0..1 extra white on the x-ray (the bright start of an x-ray flash) */
  xrayGlow: number;
  /** camera the 3D picture is drawn from */
  camera: CameraSpec;
  /** true when the camera is someone's first person (view model and crosshair shown) */
  firstPerson: boolean;
  /** whose HUD is drawn (always the clip's player) */
  hudSlot: number;
  /** HUD parts drawn on this layer (crosshair already off when not first person) */
  hud: HudParts;
  /** motion blur: the share of the frame time the shutter is open, 0 = none */
  shutter: number;
  /** depth of field for this frame, null = everything sharp */
  focus: FocusSpec | null;
}

export interface TransitionSpec {
  type: StitchTransition;
  /** 0..1 linear progress through the transition */
  progress: number;
  duration: number;
  /** outgoing layer */
  from: LayerSpec;
  /** incoming layer */
  to: LayerSpec;
}

export interface FrameSpec {
  t: number;
  /** Layers bottom first: 0 (empty job), 1, or 2 during a transition (from, to). */
  layers: LayerSpec[];
  transition: TransitionSpec | null;
}

export interface JobPlan {
  /** Output seconds. */
  duration: number;
  /** One per RenderClip with a positive range. */
  pieces: PlannedPiece[];
  at(t: number): FrameSpec;
  /** Output time -> which clip (index in job.clips) and demo time is on screen (during a
   *  transition: the incoming clip once it is past half). null for an empty job. */
  demoAt(t: number): { clip: number; demo: number } | null;
  /** First output time showing demo time `demo` of clip `clip` (clamped to that clip). */
  outAt(clip: number, demo: number): number;
  /**
   * One of the pictures a blurred frame is averaged from: the layer `of` (a layer of the frame)
   * as it is at output time `t`, a moment shortly before the frame's (sampleTime in ./blur.ts).
   * The time stays inside the layer's piece, and its demo time does not go back past the last
   * switch of camera (PlannedPiece.cameraSince).
   */
  sampleLayer(of: LayerSpec, t: number): LayerSpec;
}

// ---------------------------------------------------------------- tuning

export const PLAN_DEFAULTS = {
  /** A transition may use at most this fraction of either neighbouring piece. */
  maxTransitionShare: 0.45,
  /** Steady x-ray: fade in / out (output seconds, at most a third of the window). */
  xrayRamp: 0.12,
  /** X-ray flash: rise to full (output seconds, at most 15% of the window), full until this share
   *  of the window, then fading out to nothing at its end; white glow over the first glow seconds
   *  (at most 40% of the window). */
  xrayFlashRise: 0.06,
  xrayFlashHold: 0.3,
  xrayFlashGlow: 0.25,
};

// ---------------------------------------------------------------- easing helpers (shared with the compositor)

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
export function easeOutCubic(x: number): number {
  const u = 1 - clamp01(x);
  return 1 - u * u * u;
}
export function easeInOutCubic(x: number): number {
  const v = clamp01(x);
  return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2;
}
export function smoothstep(x: number): number {
  const v = clamp01(x);
  return v * v * (3 - 2 * v);
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

// ---------------------------------------------------------------- speed line

/** The stretches of a clip in order (local output time starts at 0): see ./speed.ts. */
export function buildSegments(clip: RenderClip): SpeedSegment[] {
  return speedSegments(clip.speed, clip.demoStart, clip.demoEnd);
}

const demoAtSegs = demoAtSegments;
const outAtSegs = outAtSegments;

/** Output length of one clip on its own (no transitions), for lists in the UI. */
export function clipOutputDuration(clip: RenderClip): number {
  const segs = buildSegments(clip);
  return segs.length ? segs[segs.length - 1].outEnd : 0;
}

// ---------------------------------------------------------------- effect envelopes

/**
 * Strength (0..1) and white glow (0..1) of one x-ray window at local output time `local`, before
 * the effect's own strength. steady: on for the whole effect, fading in and out at its edges.
 * flash: rises to full almost at once with a white glow, stays full for the first part of the
 * effect, then fades out to nothing by its end. Only the part in [start, end) shows.
 */
export function xrayLevel(w: { start: number; end: number; look: XrayLook; fullStart?: number; fullEnd?: number }, local: number): { strength: number; glow: number } {
  if (!(w.end - w.start > 0) || !(local >= w.start && local < w.end)) return { strength: 0, glow: 0 };
  const from = finite(w.fullStart) ? Math.min(w.start, w.fullStart) : w.start;
  const to = finite(w.fullEnd) ? Math.max(w.end, w.fullEnd) : w.end;
  const len = to - from;
  const k = local - from;
  if (w.look === 'flash') {
    const D = PLAN_DEFAULTS;
    const rise = Math.min(D.xrayFlashRise, len * 0.15);
    const hold = Math.max(rise, len * D.xrayFlashHold);
    const strength = k < rise ? easeOutCubic(k / rise) : k <= hold ? 1 : 1 - smoothstep((k - hold) / Math.max(1e-6, len - hold));
    const glowLen = Math.min(D.xrayFlashGlow, len * 0.4);
    const glow = glowLen > 0 && k < glowLen ? (1 - k / glowLen) ** 2 : 0;
    return { strength, glow };
  }
  const r = Math.min(PLAN_DEFAULTS.xrayRamp, len / 3);
  return { strength: r > 0 ? smoothstep(k / r) * smoothstep((to - local) / r) : 1, glow: 0 };
}

// ---------------------------------------------------------------- pieces

/** Speed at the start of the first (or, with `last`, the end of the last) segment: how the clip
 *  plays at that edge. */
function edgeSpeed(segs: SpeedSegment[], last: boolean): number {
  const s = !segs.length ? 1 : last ? segs[segs.length - 1].speedEnd : segs[0].speed;
  return s > 0 && finite(s) ? s : 1;
}

/** CameraSpec of a first person camera effect; null when it cannot be used. */
function cameraOf(e: EffectOf<'camera'>): CameraSpec | null {
  if (e.mode !== 'pov' && e.mode !== 'victim') return null;
  if (!finite(e.slot) || e.slot <= 0) return null;
  return { mode: 'pov', slot: e.slot };
}

/**
 * The demo span of an effect with keys: first key to last with two or more keys, the effect's own
 * span with one (which then holds for all of it).
 */
function keyedSpan(e: HighlightEffect, curve: { start: number; end: number }, keys: number): { start: number; end: number } {
  return keys >= 2 ? { start: curve.start, end: curve.end } : { start: e.start, end: e.end };
}

function makePiece(clip: RenderClip, clipIndex: number, world: MoveWorld | null): Omit<PlannedPiece, 'index' | 'outStart' | 'outEnd' | 'transitionIn'> {
  const segments = buildSegments(clip);
  const duration = segments.length ? segments[segments.length - 1].outEnd : 0;
  const killDemo = (clip.killTimes ?? []).filter((k) => k >= clip.demoStart && k <= clip.demoEnd).sort((a, b) => a - b);
  const killOut = killDemo.map((k) => outAtSegs(segments, k));
  const xray: XrayWindow[] = [];
  const huds: HudWindow[] = [];
  const cameras: CameraWindow[] = [];
  const fovs: FovWindow[] = [];
  const blurs: BlurWindow[] = [];
  const focuses: FocusWindow[] = [];

  /** Demo span clipped to the clip; null if empty. */
  const demoSpan = (e: { start: number; end: number }): { a: number; b: number } | null => {
    if (!finite(e.start) || !finite(e.end)) return null;
    const a = Math.max(clip.demoStart, e.start), b = Math.min(clip.demoEnd, e.end);
    return b - a > 1e-9 ? { a, b } : null;
  };
  /** Output window of an effect's span inside the clip, with the whole span when the clip cuts
   *  it (the parts cut off counted at the speed the clip plays at that edge). */
  const outWindow = (e: HighlightEffect): EffectWindow | null => {
    const s = demoSpan(e);
    if (!s) return null;
    const start = outAtSegs(segments, s.a), end = outAtSegs(segments, s.b);
    if (!(end - start > 1e-6)) return null;
    const w: EffectWindow = { start, end };
    if (e.start < clip.demoStart) w.fullStart = start - (clip.demoStart - e.start) / edgeSpeed(segments, false);
    if (e.end > clip.demoEnd) w.fullEnd = end + (e.end - clip.demoEnd) / edgeSpeed(segments, true);
    return w;
  };

  for (const e of clip.effects) {
    if (e.type === 'xray') {
      const w = outWindow(e);
      const strength = finite(e.strength) ? clamp01(e.strength) : 1;
      if (w && strength > 0) xray.push({ ...w, look: e.look === 'flash' ? 'flash' : 'steady', strength });
    } else if (e.type === 'fov') {
      const curve = makeFovCurve(e.keys);
      const s = curve ? demoSpan(keyedSpan(e, curve, e.keys.length)) : null;
      if (s && curve) fovs.push({ demoStart: s.a, demoEnd: s.b, curve });
    } else if (e.type === 'hud') {
      const s = demoSpan(e);
      if (s) huds.push({ demoStart: s.a, demoEnd: s.b, hud: { status: !!e.hud, killFeed: !!e.killFeed, crosshair: !!e.crosshair } });
    } else if (e.type === 'blur') {
      const s = demoSpan(e);
      if (s) blurs.push({ demoStart: s.a, demoEnd: s.b, shutter: clampShutter(e.shutter) });
    } else if (e.type === 'focus') {
      // a focus effect keeps its own span: its first key holds from the start, its last to the end
      const curve = makeFocusCurve(e.keys);
      const s = curve ? demoSpan(e) : null;
      if (s && curve) focuses.push({ demoStart: s.a, demoEnd: s.b, curve });
    } else if (e.type === 'camera' && e.mode === 'path') {
      const path = makePath(e.keys);
      const s = path ? demoSpan(keyedSpan(e, path, path.keys.length)) : null;
      if (s && path) cameras.push({ demoStart: s.a, demoEnd: s.b, camera: null, path });
    } else if (e.type === 'camera' && (e.mode === 'orbit' || e.mode === 'follow')) {
      // the move keeps the effect's whole span, so an orbit cut by the clip keeps its angles
      const s = demoSpan(e);
      const move = s ? moveSpec(e) : null;
      if (s && move) cameras.push({ demoStart: s.a, demoEnd: s.b, camera: null, move });
    } else if (e.type === 'camera') {
      const s = demoSpan(e);
      const camera = s ? cameraOf(e) : null;
      if (s && camera) cameras.push({ demoStart: s.a, demoEnd: s.b, camera });
    }
  }

  const baseCamera: CameraSpec = { mode: 'pov', slot: clip.slot };
  const cameraAt = (d: number): CameraSpec => {
    const w = lastCovering(cameras, d);
    if (!w) return baseCamera;
    if (w.path) {
      const pose = w.path.at(d);
      return { mode: 'free', origin: pose.origin, angles: pose.angles, fov: pose.fov };
    }
    if (w.move) {
      // without the demo, or when it knows nothing of the player: the clip's first person
      const pose = world ? movePose(world, w.move, d) : null;
      return pose ? { mode: 'free', origin: pose.origin, angles: pose.angles, fov: pose.fov } : baseCamera;
    }
    return w.camera ?? baseCamera;
  };
  const cameraSince = (d: number): number => {
    const on = lastCovering(cameras, d);
    const at = on ? cameras.indexOf(on) : -1;
    let since = on ? on.demoStart : clip.demoStart;
    // a camera that was on top of this one until it ended
    for (let i = at + 1; i < cameras.length; i++) {
      const end = cameras[i].demoEnd;
      if (end <= d && end > since) since = end;
    }
    return since;
  };
  const focusAt = (d: number): FocusSpec | null => {
    const w = lastCovering(focuses, d);
    const state = w?.curve.at(d);
    if (!state || !(state.strength > 0)) return null;
    return resolveFocus(state, (slot) => world?.headAt(slot, d) ?? null);
  };
  return {
    clipIndex, clip, duration, segments, killDemo, killOut, xray, huds, cameras, fovs, blurs, focuses,
    demoAt: (local) => demoAtSegs(segments, local, clip.demoStart),
    outAt: (demo) => outAtSegs(segments, demo),
    speedAt: (local) => {
      if (!segments.length) return 1;
      const s = segmentAtOut(segments, Math.max(0, local));
      return segmentSpeedAt(s, Math.min(s.outEnd, Math.max(s.outStart, local)) - s.outStart);
    },
    cameraAt,
    fovAt: (d) => lastCovering(fovs, d)?.curve.at(d) ?? FOV_NORMAL,
    hudAt: (d) => lastCovering(huds, d)?.hud ?? { ...BASE_HUD },
    shutterAt: (d) => lastCovering(blurs, d)?.shutter ?? 0,
    focusAt,
    cameraSince,
  };
}

/** The last window (later in the list wins) covering demo time d. */
function lastCovering<W extends { demoStart: number; demoEnd: number }>(list: W[], d: number): W | null {
  for (let i = list.length - 1; i >= 0; i--) if (d >= list[i].demoStart && d < list[i].demoEnd) return list[i];
  return null;
}

// ---------------------------------------------------------------- planner

/** `world` is what the orbit and follow cameras of the job are worked out from (see the top of
 *  this file); layouts that never ask for a camera can leave it out. */
export function planJob(job: RenderJob, world: MoveWorld | null = null): JobPlan {
  const D = PLAN_DEFAULTS;
  const pieces: PlannedPiece[] = [];
  job.clips.forEach((clip, clipIndex) => {
    if (!finite(clip.demoStart) || !finite(clip.demoEnd) || !(clip.demoEnd > clip.demoStart)) return;
    const draft = makePiece(clip, clipIndex, world);
    if (!(draft.duration > 0)) return;
    const prev = pieces[pieces.length - 1] ?? null;
    let type: StitchTransition = prev ? clip.transitionIn?.type ?? 'cut' : 'cut';
    const want = clip.transitionIn?.duration;
    let dur = type === 'cut' ? 0 : Math.max(0, finite(want) ? want : 0);
    dur = Math.min(dur, draft.duration * D.maxTransitionShare);
    if (prev) dur = Math.min(dur, prev.duration * D.maxTransitionShare);
    if (dur <= 1e-6) { dur = 0; type = 'cut'; }
    const outStart = prev ? Math.max(prev.outStart, prev.outEnd - dur) : 0;
    pieces.push({
      ...draft,
      index: pieces.length,
      outStart,
      outEnd: outStart + draft.duration,
      transitionIn: { type, duration: dur },
    });
  });

  const duration = pieces.length ? pieces[pieces.length - 1].outEnd : 0;

  /** `notBefore`: the earliest demo time the layer may show (a sample of a blurred frame). */
  function layerFor(p: PlannedPiece, t: number, notBefore = -Infinity): LayerSpec {
    const local = t - p.outStart;
    const demoTime = Math.max(p.demoAt(local), notBefore);
    let xrayStrength = 0, xrayGlow = 0;
    // later in the list wins
    for (let i = p.xray.length - 1; i >= 0; i--) {
      const w = p.xray[i];
      if (local < w.start || local >= w.end) continue;
      const lv = xrayLevel(w, local);
      xrayStrength = lv.strength * w.strength;
      xrayGlow = lv.glow;
      break;
    }
    const camera = p.cameraAt(demoTime);
    const firstPerson = camera.mode === 'pov';
    const fov = firstPerson ? p.fovAt(demoTime) : camera.mode === 'free' && finite(camera.fov) ? camera.fov : FOV_NORMAL;
    // the HUD rule of the whole export goes on top of the clip's own HUD effects
    const hud = hudForMode(p.hudAt(demoTime), job.output.hud);
    return {
      piece: p.index,
      clipIndex: p.clipIndex,
      clip: p.clip,
      demoTime,
      local,
      speed: p.speedAt(local),
      fov,
      xray: xrayStrength > 0.001,
      xrayStrength,
      xrayGlow: xrayStrength > 0.001 ? xrayGlow : 0,
      camera,
      firstPerson,
      hudSlot: p.clip.slot,
      hud: { status: hud.status, killFeed: hud.killFeed, crosshair: hud.crosshair && firstPerson },
      shutter: p.shutterAt(demoTime),
      focus: p.focusAt(demoTime),
    };
  }

  function sampleLayer(of: LayerSpec, tIn: number): LayerSpec {
    const p = pieces[of.piece];
    if (!p) return of;
    const t = Math.min(p.outEnd, Math.max(p.outStart, finite(tIn) ? tIn : p.outStart));
    return layerFor(p, t, p.cameraSince(of.demoTime));
  }

  /** Index of the last piece that starts at or before t. */
  function lastStarted(t: number): number {
    let lo = 0, hi = pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pieces[mid].outStart <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Pieces on screen at t (at most two, outgoing first). */
  function activeAt(t: number): PlannedPiece[] {
    const lo = lastStarted(t);
    const out: PlannedPiece[] = [];
    for (let i = Math.max(0, lo - 1); i <= lo; i++) {
      const p = pieces[i];
      if (t >= p.outStart && t < p.outEnd) out.push(p);
    }
    if (out.length === 0) out.push(pieces[lo]);
    return out;
  }

  const clampT = (tIn: number) => Math.min(Math.max(0, finite(tIn) ? tIn : 0), Math.max(0, duration - 1e-6));

  function at(tIn: number): FrameSpec {
    const t = clampT(tIn);
    if (pieces.length === 0) return { t, layers: [], transition: null };
    const active = activeAt(t);
    const layers = active.map((p) => layerFor(p, t));
    let transition: TransitionSpec | null = null;
    if (layers.length === 2) {
      const top = active[1];
      const d = top.transitionIn.duration;
      transition = {
        type: top.transitionIn.type,
        progress: d > 0 ? clamp01((t - top.outStart) / d) : 1,
        duration: d,
        from: layers[0],
        to: layers[1],
      };
    }
    return { t, layers, transition };
  }

  function demoAt(tIn: number): { clip: number; demo: number } | null {
    if (pieces.length === 0) return null;
    const t = clampT(tIn);
    const active = activeAt(t);
    let p = active[active.length - 1];
    if (active.length === 2) {
      const d = p.transitionIn.duration;
      if (d > 0 && (t - p.outStart) / d < 0.5) p = active[0];
    }
    return { clip: p.clipIndex, demo: p.demoAt(t - p.outStart) };
  }

  function outAt(clip: number, demo: number): number {
    const p = pieces.find((x) => x.clipIndex === clip);
    if (!p) {
      // a clip with nothing to show: where the next one starts
      const next = pieces.find((x) => x.clipIndex > clip);
      return next ? next.outStart : duration;
    }
    const d = Math.min(p.clip.demoEnd, Math.max(p.clip.demoStart, finite(demo) ? demo : p.clip.demoStart));
    return Math.min(p.outEnd, p.outStart + p.outAt(d));
  }

  return { duration, pieces, at, demoAt, outAt, sampleLayer };
}

