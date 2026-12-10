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
// Inside a clip, demo time advances at speed 1 except inside speed effects. Each speed effect
// eases from 1 to its speed over `ramp` demo seconds at its edges (in steps); where speed effects
// overlap the slowest wins. The speed curve is piecewise constant, so output time <-> demo time is
// piecewise linear, continuous and exact in both directions.
//
// The other effects cover the output time of their demo span (the part inside the clip): x-ray
// (strength and look), zoom (into a point of the frame, easing in and out over output seconds),
// hud (which HUD parts show) and camera (whose eyes, or a still free camera). Where two effects
// of the same type overlap, the later one in the effect list wins.
import type { CameraSpec } from '../contract/modules.ts';
import type { HighlightEffect, RenderClip, RenderJob, StitchTransition, XrayLook, EffectOf } from '../highlights/types.ts';

// ---------------------------------------------------------------- public types

/** One stretch of a clip where demo time runs at a constant speed. Times are local output
 *  seconds from the start of the piece. */
export interface SpeedSegment {
  outStart: number;
  outEnd: number;
  demoStart: number;
  demoEnd: number;
  /** demo seconds per output second */
  speed: number;
}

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

/** A zoom effect in local output time. */
export interface ZoomWindow extends EffectWindow {
  /** zoom at full strength (1 = none) */
  amount: number;
  /** point of the frame zoomed into, 0..1 (0.5 / 0.5 = centre) */
  x: number;
  y: number;
  /** output seconds to ease in at the start and out at the end */
  ease: number;
}

/** A hud or camera effect as a demo span (inside the clip). */
export interface HudWindow { demoStart: number; demoEnd: number; hud: HudParts }
export interface CameraWindow { demoStart: number; demoEnd: number; camera: CameraSpec }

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
  zooms: ZoomWindow[];
  xray: XrayWindow[];
  huds: HudWindow[];
  cameras: CameraWindow[];
  /** Map local output seconds -> demo time. */
  demoAt(local: number): number;
  /** Map demo time -> local output seconds (first output time showing that demo time). */
  outAt(demo: number): number;
  speedAt(local: number): number;
  /** Camera in use at a demo time of this clip. */
  cameraAt(demo: number): CameraSpec;
  /** HUD parts at a demo time of this clip (before the first person rule for the crosshair). */
  hudAt(demo: number): HudParts;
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
  /** zoom of the 3D picture (not the HUD); 1 = none */
  zoom: number;
  /** centre of the visible part of the picture, 0..1 of the frame, already clamped so the zoomed
   *  picture covers the frame (0.5 / 0.5 when not zoomed) */
  focus: [number, number];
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
}

// ---------------------------------------------------------------- tuning

export const PLAN_DEFAULTS = {
  /** A transition may use at most this fraction of either neighbouring piece. */
  maxTransitionShare: 0.45,
  /** Speed ramps: one step per this many demo seconds, at least rampMinSteps, at most rampMaxSteps. */
  rampStepLength: 0.03,
  rampMinSteps: 4,
  rampMaxSteps: 16,
  minSpeed: 0.1,
  maxSpeed: 4,
  minZoom: 1,
  maxZoom: 4,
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

// ---------------------------------------------------------------- speed curve

interface Window { a: number; b: number; speed: number }

function clampSpeed(s: number): number {
  if (!finite(s) || s <= 0) return 1;
  return Math.min(PLAN_DEFAULTS.maxSpeed, Math.max(PLAN_DEFAULTS.minSpeed, s));
}

/** Speed windows of one speed effect in demo time: stepped ramps at both edges, then the plateau. */
function speedWindows(e: EffectOf<'speed'>): Window[] {
  const speed = clampSpeed(e.speed);
  const a = e.start, b = e.end;
  if (speed === 1 || !finite(a) || !finite(b) || !(b > a)) return [];
  const ramp = Math.min(Math.max(0, finite(e.ramp) ? e.ramp : 0), (b - a) / 2);
  if (ramp <= 1e-9) return [{ a, b, speed }];
  const D = PLAN_DEFAULTS;
  const k = Math.min(D.rampMaxSteps, Math.max(D.rampMinSteps, Math.round(ramp / D.rampStepLength)));
  const out: Window[] = [];
  // geometric steps from near 1 towards the target speed
  for (let j = 0; j < k; j++) {
    const s = Math.pow(speed, (j + 0.5) / (k + 0.5));
    out.push({ a: a + (j * ramp) / k, b: a + ((j + 1) * ramp) / k, speed: s });
    out.push({ a: b - ((j + 1) * ramp) / k, b: b - (j * ramp) / k, speed: s });
  }
  if (b - a - 2 * ramp > 1e-9) out.push({ a: a + ramp, b: b - ramp, speed });
  return out;
}

/** Piecewise-constant speed segments for a clip (local output time starts at 0). */
export function buildSegments(clip: RenderClip): SpeedSegment[] {
  const start = clip.demoStart;
  const end = clip.demoEnd;
  if (!finite(start) || !finite(end) || !(end > start)) return [];
  const windows: Window[] = [];
  for (const e of clip.effects) if (e.type === 'speed') windows.push(...speedWindows(e));
  // Elementary intervals between every breakpoint inside [start, end].
  const pts = new Set<number>([start, end]);
  for (const w of windows) {
    if (w.a > start && w.a < end) pts.add(w.a);
    if (w.b > start && w.b < end) pts.add(w.b);
  }
  const sorted = [...pts].sort((x, y) => x - y);
  const segs: SpeedSegment[] = [];
  let out = 0;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (b - a < 1e-9) continue;
    const mid = (a + b) / 2;
    // the slowest window wins
    let speed = Infinity;
    for (const w of windows) if (w.a <= mid && mid < w.b && w.speed < speed) speed = w.speed;
    if (speed === Infinity) speed = 1;
    const last = segs[segs.length - 1];
    if (last && Math.abs(last.speed - speed) < 1e-9) {
      last.demoEnd = b;
      last.outEnd = last.outStart + (b - last.demoStart) / speed;
      out = last.outEnd;
      continue;
    }
    const dur = (b - a) / speed;
    segs.push({ outStart: out, outEnd: out + dur, demoStart: a, demoEnd: b, speed });
    out += dur;
  }
  return segs;
}

function segmentAtOut(segs: SpeedSegment[], local: number): SpeedSegment {
  // Binary search on outStart; segments are contiguous.
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].outStart <= local) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo];
}

function demoAtSegs(segs: SpeedSegment[], local: number, fallback: number): number {
  if (segs.length === 0) return fallback;
  const first = segs[0], last = segs[segs.length - 1];
  if (local <= first.outStart) return first.demoStart;
  if (local >= last.outEnd) return last.demoEnd;
  const s = segmentAtOut(segs, local);
  return s.demoStart + (local - s.outStart) * s.speed;
}

function outAtSegs(segs: SpeedSegment[], demo: number): number {
  if (segs.length === 0) return 0;
  if (demo <= segs[0].demoStart) return 0;
  for (const s of segs) {
    if (demo <= s.demoEnd && demo >= s.demoStart) return s.outStart + (demo - s.demoStart) / s.speed;
  }
  return segs[segs.length - 1].outEnd;
}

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

/**
 * Zoom and focus of one zoom window at local output time `local`: eases in over `ease` output
 * seconds at the start of the whole effect and out at its end (ease at most a third of it). The
 * focus moves from the centre towards the zoom point as the zoom grows, clamped so the zoomed
 * picture covers the frame. null outside [start, end).
 */
export function zoomLevel(w: ZoomWindow, local: number): { zoom: number; focus: [number, number] } | null {
  if (!(w.end - w.start > 0) || !(local >= w.start && local < w.end)) return null;
  const from = finite(w.fullStart) ? Math.min(w.start, w.fullStart) : w.start;
  const to = finite(w.fullEnd) ? Math.max(w.end, w.fullEnd) : w.end;
  const ease = Math.min(Math.max(0, w.ease), (to - from) / 3);
  const env = ease > 0 ? easeInOutCubic((local - from) / ease) * easeInOutCubic((to - local) / ease) : 1;
  const zoom = 1 + (w.amount - 1) * env;
  return { zoom, focus: zoomFocus(zoom, w.amount, w.x, w.y) };
}

/** Centre of the visible part at `zoom` when zooming to `amount` into point (x, y). */
export function zoomFocus(zoom: number, amount: number, x: number, y: number): [number, number] {
  if (!(zoom > 1 + 1e-9)) return [0.5, 0.5];
  const k = amount > 1 ? clamp01((zoom - 1) / (amount - 1)) : 1;
  const half = 0.5 / zoom;
  const fx = 0.5 + (x - 0.5) * k, fy = 0.5 + (y - 0.5) * k;
  return [Math.min(1 - half, Math.max(half, fx)), Math.min(1 - half, Math.max(half, fy))];
}

// ---------------------------------------------------------------- pieces

/** Speed of the first (or, with `last`, the last) segment: how the clip plays at that edge. */
function edgeSpeed(segs: SpeedSegment[], last: boolean): number {
  const s = segs.length ? segs[last ? segs.length - 1 : 0].speed : 1;
  return s > 0 && finite(s) ? s : 1;
}

/** CameraSpec of a camera effect; null when it cannot be used (a free camera without a place). */
function cameraOf(e: EffectOf<'camera'>): CameraSpec | null {
  if (e.mode === 'free') {
    const ok = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(finite);
    if (!ok(e.origin) || !ok(e.angles)) return null;
    return { mode: 'free', origin: [...e.origin], angles: [...e.angles] };
  }
  if (!finite(e.slot) || e.slot <= 0) return null;
  return { mode: 'pov', slot: e.slot };
}

function makePiece(clip: RenderClip, clipIndex: number): Omit<PlannedPiece, 'index' | 'outStart' | 'outEnd' | 'transitionIn'> {
  const segments = buildSegments(clip);
  const duration = segments.length ? segments[segments.length - 1].outEnd : 0;
  const killDemo = (clip.killTimes ?? []).filter((k) => k >= clip.demoStart && k <= clip.demoEnd).sort((a, b) => a - b);
  const killOut = killDemo.map((k) => outAtSegs(segments, k));
  const zooms: ZoomWindow[] = [];
  const xray: XrayWindow[] = [];
  const huds: HudWindow[] = [];
  const cameras: CameraWindow[] = [];

  /** Demo span clipped to the clip; null if empty. */
  const demoSpan = (e: HighlightEffect): { a: number; b: number } | null => {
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
    } else if (e.type === 'zoom') {
      const w = outWindow(e);
      const D = PLAN_DEFAULTS;
      const amount = finite(e.amount) ? Math.min(D.maxZoom, Math.max(D.minZoom, e.amount)) : 1;
      if (w && amount > 1 + 1e-6) {
        zooms.push({
          ...w, amount,
          x: finite(e.x) ? clamp01(e.x) : 0.5,
          y: finite(e.y) ? clamp01(e.y) : 0.5,
          ease: finite(e.ease) ? Math.max(0, e.ease) : 0,
        });
      }
    } else if (e.type === 'hud') {
      const s = demoSpan(e);
      if (s) huds.push({ demoStart: s.a, demoEnd: s.b, hud: { status: !!e.hud, killFeed: !!e.killFeed, crosshair: !!e.crosshair } });
    } else if (e.type === 'camera') {
      const s = demoSpan(e);
      const camera = s ? cameraOf(e) : null;
      if (s && camera) cameras.push({ demoStart: s.a, demoEnd: s.b, camera });
    }
  }

  const baseCamera: CameraSpec = { mode: 'pov', slot: clip.slot };
  /** The last window (later in the list wins) covering demo time d. */
  const lastCovering = <W extends { demoStart: number; demoEnd: number }>(list: W[], d: number): W | null => {
    for (let i = list.length - 1; i >= 0; i--) if (d >= list[i].demoStart && d < list[i].demoEnd) return list[i];
    return null;
  };
  return {
    clipIndex, clip, duration, segments, killDemo, killOut, zooms, xray, huds, cameras,
    demoAt: (local) => demoAtSegs(segments, local, clip.demoStart),
    outAt: (demo) => outAtSegs(segments, demo),
    speedAt: (local) => (segments.length ? segmentAtOut(segments, Math.max(0, local)).speed : 1),
    cameraAt: (d) => lastCovering(cameras, d)?.camera ?? baseCamera,
    hudAt: (d) => lastCovering(huds, d)?.hud ?? { ...BASE_HUD },
  };
}

// ---------------------------------------------------------------- planner

export function planJob(job: RenderJob): JobPlan {
  const D = PLAN_DEFAULTS;
  const pieces: PlannedPiece[] = [];
  job.clips.forEach((clip, clipIndex) => {
    if (!finite(clip.demoStart) || !finite(clip.demoEnd) || !(clip.demoEnd > clip.demoStart)) return;
    const draft = makePiece(clip, clipIndex);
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

  function layerFor(p: PlannedPiece, t: number): LayerSpec {
    const local = t - p.outStart;
    const demoTime = p.demoAt(local);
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
    let zoom = 1;
    let focus: [number, number] = [0.5, 0.5];
    for (let i = p.zooms.length - 1; i >= 0; i--) {
      const z = zoomLevel(p.zooms[i], local);
      if (!z) continue;
      zoom = z.zoom;
      focus = z.focus;
      break;
    }
    const camera = p.cameraAt(demoTime);
    const firstPerson = camera.mode === 'pov';
    const hud = p.hudAt(demoTime);
    return {
      piece: p.index,
      clipIndex: p.clipIndex,
      clip: p.clip,
      demoTime,
      local,
      speed: p.speedAt(local),
      zoom,
      focus,
      xray: xrayStrength > 0.001,
      xrayStrength,
      xrayGlow: xrayStrength > 0.001 ? xrayGlow : 0,
      camera,
      firstPerson,
      hudSlot: p.clip.slot,
      hud: { status: hud.status, killFeed: hud.killFeed, crosshair: hud.crosshair && firstPerson },
    };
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

  return { duration, pieces, at, demoAt, outAt };
}

