// Edits saved by 1.x, turned into a project.
//
// 1.x kept the edit on the highlight: a trimmed range, split points, deleted pieces and effects,
// plus a list of ticked highlights with a transition between each pair (the stitched video).
// Since 1.2 a highlight only has a rough cut and the rest lives on the movie's items. So:
//
//   - the trimmed range becomes the clip's rough cut;
//   - the ticked highlights become the movie, in the same order: one item per kept piece, each
//     with the effects that reach into it, and the pair's transition on the first item;
//   - a highlight that was edited but not ticked keeps its pieces and effects as a draft, which
//     becomes its items when the clip is added to the movie.
//
//
// Effects saved before 1.3 are brought up to date here too (upgradeEffects), for 1.x records, for
// projects saved by 1.2 and for the sidecars of exported demos:
//
//   - a zoom effect becomes a field of view effect whose keys give the same enlargement in the
//     middle of the picture, with the ease in and out taking the same time on screen. A zoom into
//     a point away from the middle cannot be kept: a field of view always zooms into the middle;
//   - a still free camera becomes a camera path with one key.
//
// And the speed effects of everything before 1.4 (1.x, 1.2 and 1.3) become the item's speed line
// (speedLineOf): each slow or fast span is a flat stretch of the line at the same speed over the
// same part of the demo, and each stepped ramp is an eased stretch over the same demo seconds
// whose handle is set so that it takes the same time on screen as the steps did. The item comes
// out as long as it was, to well under a frame.
//
// Pure functions (no DOM, no storage): the tests run them in Node.
import { FOV_NORMAL, zoomToFov } from '../clips/campath.ts';
import { outputLength } from '../clips/speed.ts';
import { cloneEffect, MIN_KEY_GAP, MIN_PIECE, round3, validEffect } from './edit.ts';
import { checkSpeedLine } from './speedline.ts';
import {
  TRANSITION_ORDER,
  type DraftItem, type FovKey, type Highlight, type HighlightEffect, type MovieItem, type SpeedLine, type SpeedPoint, type StitchTransition,
} from './types.ts';
import type { SavedProject } from './store.ts';

/** A zoom effect as 1.x and 1.2 saved it: the picture enlarged `amount` times into the point
 *  (x, y) of the frame, easing in and out over `ease` output seconds. */
export interface OldZoomEffect { id: string; start: number; end: number; type: 'zoom'; amount: number; x: number; y: number; ease: number }

/** A still free camera as 1.x and 1.2 saved it. */
export interface OldFreeCamera { id: string; start: number; end: number; type: 'camera'; mode: 'free'; slot: number; origin?: unknown; angles?: unknown }

/** A speed effect as 1.x, 1.2 and 1.3 saved it: the span played at `speed` (0.1 .. 4), easing
 *  from normal speed and back over `ramp` demo seconds at each edge, in steps. Where two of them
 *  overlapped, the slowest won. */
export interface OldSpeedEffect { id: string; start: number; end: number; type: 'speed'; speed: number; ramp: number }

/** An effect as any version saved it. */
export type SavedEffect = HighlightEffect | OldZoomEffect | OldFreeCamera | OldSpeedEffect;

/** The edit of one highlight as 1.x saved it. */
export interface OldEdit {
  start: number;
  end: number;
  cuts: number[];
  removed: [number, number][];
  effects: SavedEffect[];
}

/** The record 1.x saved per demo (database "kzds-highlights", version 1 records). */
export interface OldSavedHighlights {
  version: 1;
  fileName: string;
  endTime: number;
  edits: Record<string, OldEdit>;
  /** Highlights added by hand, saved whole with their edit. */
  manual: (Highlight & Partial<OldEdit>)[];
  checked: string[];
  transitions: Record<string, StitchTransition>;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const vec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(num);

// ---------------------------------------------------------------- effects from before 1.3

/** The most a zoom effect could enlarge. */
const OLD_MAX_ZOOM = 4;

function isOldZoom(e: SavedEffect): e is OldZoomEffect {
  return (e as { type?: unknown }).type === 'zoom';
}

function isOldFree(e: SavedEffect): e is OldFreeCamera {
  return (e as { type?: unknown }).type === 'camera' && (e as { mode?: unknown }).mode === 'free';
}

function isOldSpeed(e: SavedEffect): e is OldSpeedEffect {
  return (e as { type?: unknown }).type === 'speed';
}

/** A list of saved effects has one that upgradeEffects would change. */
export function hasOldEffects(effects: unknown): boolean {
  return Array.isArray(effects) && effects.some((e) => e && typeof e === 'object' && (isOldZoom(e as SavedEffect) || isOldFree(e as SavedEffect)));
}

// ---------------------------------------------------------------- speed effects from before 1.4

/** A list of saved effects has a speed effect (which speedLineOf turns into a speed line). */
export function hasOldSpeed(effects: unknown): boolean {
  return Array.isArray(effects) && effects.some((e) => e && typeof e === 'object' && isOldSpeed(e as SavedEffect));
}

/** How 1.3 stepped a ramp: one step per this many demo seconds, at least minSteps, at most maxSteps. */
const OLD_RAMP = { stepLength: 0.03, minSteps: 4, maxSteps: 16 };
const OLD_MIN_SPEED = 0.1;
const OLD_MAX_SPEED = 4;

/** A stretch of the demo that an old speed effect played at one speed: a step of the ramp in
 *  (`in`) or out (`out`), or the span between them (`hold`). */
interface OldWindow { a: number; b: number; speed: number; effect: number; part: 'in' | 'hold' | 'out' }

function oldClampSpeed(s: number): number {
  if (!num(s) || s <= 0) return 1;
  return Math.min(OLD_MAX_SPEED, Math.max(OLD_MIN_SPEED, s));
}

/** The windows of one speed effect as 1.3 planned them: stepped ramps at both edges, then the hold. */
function oldSpeedWindows(e: OldSpeedEffect, effect: number): OldWindow[] {
  const speed = oldClampSpeed(e.speed);
  const a = e.start, b = e.end;
  if (speed === 1 || !num(a) || !num(b) || !(b > a)) return [];
  const ramp = Math.min(Math.max(0, num(e.ramp) ? e.ramp : 0), (b - a) / 2);
  if (ramp <= 1e-9) return [{ a, b, speed, effect, part: 'hold' }];
  const k = Math.min(OLD_RAMP.maxSteps, Math.max(OLD_RAMP.minSteps, Math.round(ramp / OLD_RAMP.stepLength)));
  const out: OldWindow[] = [];
  // geometric steps from near 1 towards the target speed
  for (let j = 0; j < k; j++) {
    const s = Math.pow(speed, (j + 0.5) / (k + 0.5));
    out.push({ a: a + (j * ramp) / k, b: a + ((j + 1) * ramp) / k, speed: s, effect, part: 'in' });
    out.push({ a: b - ((j + 1) * ramp) / k, b: b - (j * ramp) / k, speed: s, effect, part: 'out' });
  }
  if (b - a - 2 * ramp > 1e-9) out.push({ a: a + ramp, b: b - ramp, speed, effect, part: 'hold' });
  return out;
}

/** A stretch of the demo at one speed, with what set it (effect -1: no speed effect there). */
interface OldStretch { a: number; b: number; speed: number; effect: number; part: 'none' | 'in' | 'hold' | 'out' }

/**
 * What a list of old speed effects played, as stretches of constant speed in demo time, from the
 * first effect's start to the last one's end: where windows overlap the slowest wins, and without
 * a window the speed is 1. This is 1.3's plan, not clipped to an item.
 */
function oldStretches(effects: readonly OldSpeedEffect[]): OldStretch[] {
  const windows: OldWindow[] = [];
  effects.forEach((e, i) => windows.push(...oldSpeedWindows(e, i)));
  const sorted = [...new Set(windows.flatMap((w) => [w.a, w.b]))].sort((x, y) => x - y);
  const out: OldStretch[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (b - a < 1e-9) continue;
    const mid = (a + b) / 2;
    let win: OldWindow | null = null;
    for (const w of windows) if (w.a <= mid && mid < w.b && (!win || w.speed < win.speed)) win = w;
    out.push(win ? { a, b, speed: win.speed, effect: win.effect, part: win.part } : { a, b, speed: 1, effect: -1, part: 'none' });
  }
  return out;
}

/** Seconds on screen the demo range [from, to] took with old speed effects. */
function oldOutput(stretches: readonly OldStretch[], from: number, to: number): number {
  let out = 0, covered = 0;
  for (const s of stretches) {
    const len = Math.min(to, s.b) - Math.max(from, s.a);
    if (len <= 0) continue;
    out += len / s.speed;
    covered += len;
  }
  return out + Math.max(0, to - from - covered);
}

/** The speed effects of a saved list that did something. */
function oldSpeeds(effects: unknown): OldSpeedEffect[] {
  return (Array.isArray(effects) ? effects : []).filter((e): e is OldSpeedEffect => (
    !!e && typeof e === 'object' && isOldSpeed(e as SavedEffect) && num((e as OldSpeedEffect).start) && num((e as OldSpeedEffect).end)
    && (e as OldSpeedEffect).end > (e as OldSpeedEffect).start && oldClampSpeed((e as OldSpeedEffect).speed) !== 1));
}

type LinePoint = Omit<SpeedPoint, 'id'>;

/**
 * Set the handles of an eased stretch from `left` to `right` so that the part of it inside
 * [from, to] takes `want` seconds on screen. One handle does it: on the slower point to take
 * longer than a straight ramp, on the faster point to take less. Returns how far off it stays.
 */
function fitEase(left: LinePoint, right: LinePoint, from: number, to: number, want: number): number {
  const gap = right.time - left.time;
  const slowRight = right.speed < left.speed;
  const length = (q: number): number => {
    const onSlow = Math.round(Math.max(0, q) * gap * 1e4) / 1e4, onFast = Math.round(Math.max(0, -q) * gap * 1e4) / 1e4;
    left.easeOut = slowRight ? onFast : onSlow;
    right.easeIn = slowRight ? onSlow : onFast;
    return outputLength({ points: [{ ...left, id: 'a' }, { ...right, id: 'b' }], keepLength: false }, from, to);
  };
  let lo = -1, hi = 1;
  if (want <= length(lo)) return Math.abs(length(lo) - want);
  if (want >= length(hi)) return Math.abs(length(hi) - want);
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (length(mid) < want) lo = mid; else hi = mid;
  }
  return Math.abs(length((lo + hi) / 2) - want);
}

/** The old speed effects exactly as they played: a hard change at every step. Many points, but
 *  the same speed at every moment. */
function steppedLine(stretches: readonly OldStretch[]): LinePoint[] {
  const out: LinePoint[] = [];
  let level = 1;
  const change = (time: number, speed: number): void => {
    if (Math.abs(speed - level) < 1e-12) return;
    out.push({ time, speed: level, easeIn: 0, easeOut: 0 }, { time, speed, easeIn: 0, easeOut: 0 });
    level = speed;
  };
  for (const s of stretches) change(s.a, s.speed);
  if (stretches.length) change(stretches[stretches.length - 1].b, 1);
  return out;
}

/**
 * The speed line that plays an item the way its old speed effects did, or undefined when it had
 * none that did anything. `item` is the range the effects showed in.
 *
 * Every span at one speed (an effect's hold, or normal speed between effects) becomes a flat
 * stretch between two points; a ramp becomes the eased stretch between the two flat ones on
 * either side of it, over the same demo seconds, and a ramp of 0 a hard change. An effect whose
 * two ramps met in the middle has one point there. The handle of each eased stretch is fitted
 * (fitEase) to the time its steps took on screen, counted inside the item when the item cuts it.
 * Where the old plan cannot be told as flat stretches and ramps between them (ramps of two
 * overlapping effects crossing each other), or a fit stays off, the line repeats the old steps
 * one by one instead, so the item is never longer or shorter than it was.
 */
export function speedLineOf(effects: unknown, item: { start: number; end: number }): SpeedLine | undefined {
  const old = oldSpeeds(effects);
  const stretches = oldStretches(old);
  if (!stretches.length) return undefined;
  const points: LinePoint[] = [];
  let exact = true;
  /** The speed of the flat stretch the walk is on, and the ramp steps since it ended. */
  let level = 1;
  let run: OldStretch[] = [];
  /** The point where the flat stretch at `level` ends at `time` (the last point, when it is there). */
  const endOfFlat = (time: number): LinePoint => {
    const last = points[points.length - 1];
    if (last && Math.abs(last.time - time) < 1e-9 && last.speed === level) return last;
    const p = { time, speed: level, easeIn: 0, easeOut: 0 };
    points.push(p);
    return p;
  };
  /** A flat stretch at `speed` begins at `time`: close the ramp that led to it, or make a hard change. */
  const flatFrom = (time: number, speed: number): void => {
    if (!run.length) {
      if (speed === level) return;
      endOfFlat(time);
      points.push({ time, speed, easeIn: 0, easeOut: 0 });
      level = speed;
      return;
    }
    const left = endOfFlat(run[0].a);
    const right = { time, speed, easeIn: 0, easeOut: 0 };
    points.push(right);
    const lo = Math.min(level, speed) - 1e-9, hi = Math.max(level, speed) + 1e-9;
    if (level === speed || run.some((s) => s.speed < lo || s.speed > hi)) exact = false;
    else {
      // the part of the ramp the item shows; all of it when the item shows none
      let from = Math.max(left.time, item.start), to = Math.min(right.time, item.end);
      if (!(to - from > 1e-6)) { from = left.time; to = right.time; }
      if (fitEase(left, right, from, to, oldOutput(run, from, to)) > 2e-4) exact = false;
    }
    run = [];
    level = speed;
  };
  for (const s of stretches) {
    if (s.part === 'none' || s.part === 'hold') { flatFrom(s.a, s.speed); continue; }
    const prev = run[run.length - 1];
    if (prev && prev.effect === s.effect && prev.part === 'in' && s.part === 'out') {
      // the two ramps of one effect meet: the effect's own speed is reached for a moment
      flatFrom(s.a, oldClampSpeed(old[s.effect].speed));
    } else if (prev && prev.part === 'out' && s.part === 'in' && old[prev.effect].end <= old[s.effect].start + 1e-9) {
      // two effects back to back: normal speed for a moment between them
      flatFrom(s.a, 1);
    } else if (prev && (prev.effect !== s.effect || prev.part !== s.part)) exact = false;
    run.push(s);
  }
  flatFrom(stretches[stretches.length - 1].b, 1);

  const was = oldOutput(stretches, item.start, item.end);
  const line = (list: LinePoint[]): SpeedLine => ({
    points: list.map((p, i) => ({ id: `sp-${i + 1}`, time: Math.round(p.time * 1e6) / 1e6, speed: p.speed, easeIn: p.easeIn, easeOut: p.easeOut })),
    keepLength: false,
  });
  const made = line(points);
  if (exact && Math.abs(outputLength(made, item.start, item.end) - was) <= 1e-3) return made;
  return line(steppedLine(stretches));
}

/**
 * An item (or a clip's waiting edit) as 1.3 saved it, in today's shape: its speed effects as a
 * speed line, the other effects as they are. An item that has a speed line already keeps it.
 */
export function speedToLine<T extends { start: number; end: number; effects?: unknown; speed?: unknown }>(it: T): T & { speed?: SpeedLine } {
  const speed = checkSpeedLine(it.speed) ?? speedLineOf(it.effects, it);
  const out = { ...it } as T & { speed?: SpeedLine };
  if (Array.isArray(it.effects)) out.effects = it.effects.filter((e) => !(e && typeof e === 'object' && isOldSpeed(e as SavedEffect)));
  if (speed) out.speed = speed; else delete out.speed;
  return out;
}

/**
 * An item (or a clip's waiting edit) as 1.2 or 1.x saved it, in today's shape: its effects brought
 * up to date (upgradeEffects) and its speed effects as a speed line.
 */
export function upgradeItem<T extends { start: number; end: number; effects?: unknown; speed?: unknown }>(it: T): T & { effects: HighlightEffect[]; speed?: SpeedLine } {
  return { ...speedToLine(it), effects: upgradeEffects(it.effects, it) };
}

/** One stretch of an item at a constant speed, as 1.3 planned it (out times from the item's start). */
interface OldSegment { outStart: number; outEnd: number; demoStart: number; demoEnd: number; speed: number }

/** The stretches of constant speed the demo range [start, end] played in with old speed effects. */
function oldSegments(start: number, end: number, effects: readonly OldSpeedEffect[]): OldSegment[] {
  const segs: OldSegment[] = [];
  if (!num(start) || !num(end) || !(end > start)) return segs;
  let out = 0;
  const add = (a: number, b: number, speed: number): void => {
    if (b - a < 1e-9) return;
    const last = segs[segs.length - 1];
    if (last && Math.abs(last.speed - speed) < 1e-9) {
      last.demoEnd = b;
      last.outEnd = last.outStart + (b - last.demoStart) / speed;
      out = last.outEnd;
      return;
    }
    const dur = (b - a) / speed;
    segs.push({ outStart: out, outEnd: out + dur, demoStart: a, demoEnd: b, speed });
    out += dur;
  };
  let at = start;
  for (const s of oldStretches(effects)) {
    const a = Math.max(start, s.a), b = Math.min(end, s.b);
    if (!(b > a)) continue;
    add(at, a, 1);
    add(a, b, s.speed);
    at = b;
  }
  add(at, end, 1);
  return segs;
}

/** Output seconds of an item (from its start) <-> demo time, going on past both ends at the speed
 *  the item plays there. 1.x counted the cut-off part of an effect the same way. */
function itemClock(item: { start: number; end: number; effects: readonly SavedEffect[] }): { outOf(demo: number): number; demoOf(out: number): number } {
  const segs = oldSegments(item.start, item.end, oldSpeeds(item.effects));
  if (!segs.length) return { outOf: (d) => d - item.start, demoOf: (o) => item.start + o };
  const first = segs[0], last = segs[segs.length - 1];
  return {
    outOf: (d) => {
      if (d <= first.demoStart) return (d - first.demoStart) / first.speed;
      if (d >= last.demoEnd) return last.outEnd + (d - last.demoEnd) / last.speed;
      const s = segs.find((x) => d <= x.demoEnd) ?? last;
      return s.outStart + (d - s.demoStart) / s.speed;
    },
    demoOf: (o) => {
      if (o <= 0) return first.demoStart + o * first.speed;
      if (o >= last.outEnd) return last.demoEnd + (o - last.outEnd) * last.speed;
      const s = segs.find((x) => o <= x.outEnd) ?? last;
      return s.demoStart + (o - s.outStart) * s.speed;
    },
  };
}

/**
 * The field of view effect a zoom effect becomes, or null for a zoom that did nothing. The field
 * of view is the one that enlarges the middle of the picture `amount` times. Four keys: normal at
 * the start, zoomed once the old ease in was over, still zoomed where the old ease out began,
 * normal at the end. The ease was counted in output seconds, so the item's speed effects decide
 * where those two moments are in the demo. A zoom without ease becomes one key: on for the span.
 */
export function zoomToFovEffect(e: OldZoomEffect, item: { start: number; end: number; effects: readonly SavedEffect[] }): HighlightEffect | null {
  if (!num(e.start) || !num(e.end) || !(e.end > e.start) || !num(e.amount)) return null;
  const amount = Math.min(OLD_MAX_ZOOM, e.amount);
  if (!(amount > 1 + 1e-6)) return null;
  const fov = round3(zoomToFov(amount));
  const base = { id: String(e.id), start: e.start, end: e.end, type: 'fov' as const };
  const key = (n: number, time: number, value: number): FovKey => ({ id: `${e.id}-k${n}`, time: round3(time), fov: value });
  const hold: HighlightEffect = { ...base, keys: [key(1, e.start, fov)] };

  const clock = itemClock(item);
  const from = clock.outOf(e.start), to = clock.outOf(e.end);
  const ease = Math.min(Math.max(0, num(e.ease) ? e.ease : 0), (to - from) / 3);
  if (!(ease > 1e-3)) return hold;
  const keys = [
    key(1, e.start, FOV_NORMAL), key(2, clock.demoOf(from + ease), fov), key(3, clock.demoOf(to - ease), fov), key(4, e.end, FOV_NORMAL),
  ];
  for (let i = 1; i < keys.length; i++) if (!(keys[i].time - keys[i - 1].time >= MIN_KEY_GAP)) return hold;
  return { ...base, start: keys[0].time, end: keys[3].time, keys };
}

/**
 * The effects of an item (or of a clip's waiting edit) in today's shape: zooms as field of view
 * keys, still free cameras as one-key paths, the rest as they were (copied). A free camera that
 * had no place showed nothing and is dropped. Speed effects are not effects any more and are left
 * out: speedLineOf makes the item's speed line from them. `item` is the range the effects show
 * in, and its effects are the ones in the list (their speed effects place the zoom's keys).
 */
export function upgradeEffects(effects: unknown, item: { start: number; end: number }): HighlightEffect[] {
  const list = (Array.isArray(effects) ? effects : []).filter((e): e is SavedEffect => !!e && typeof e === 'object');
  const out: HighlightEffect[] = [];
  for (const e of list) {
    if (isOldZoom(e)) {
      const made = zoomToFovEffect(e, { start: item.start, end: item.end, effects: list });
      if (made) out.push(made);
    } else if (isOldFree(e)) {
      if (!vec3(e.origin) || !vec3(e.angles)) continue;
      out.push({
        id: e.id, start: e.start, end: e.end, type: 'camera', mode: 'path', slot: e.slot,
        keys: [{ id: `${e.id}-k1`, time: e.start, origin: [...e.origin], angles: [...e.angles], fov: FOV_NORMAL }],
      });
    } else if (!isOldSpeed(e) && validEffect(e)) out.push(cloneEffect(e));
  }
  return out.filter(validEffect);
}

// ---------------------------------------------------------------- 1.x records

/** The kept pieces of a 1.x edit, in order, as demo ranges inside [min, max]. */
export function keptRanges(e: Partial<OldEdit>, min: number, max: number): { start: number; end: number }[] {
  if (!num(e.start) || !num(e.end)) return [];
  const start = Math.max(min, e.start), end = Math.min(max, e.end);
  if (!(end - start >= MIN_PIECE)) return [];
  const cuts = (Array.isArray(e.cuts) ? e.cuts : []).filter((c) => num(c) && c > start && c < end).sort((a, b) => a - b);
  const removed = (Array.isArray(e.removed) ? e.removed : []).filter((r) => Array.isArray(r) && num(r[0]) && num(r[1]) && r[1] > r[0]);
  const bounds = [start, ...cuts, end];
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const a = bounds[i], b = bounds[i + 1];
    const mid = (a + b) / 2;
    if (b - a <= 1e-6 || removed.some(([x, y]) => mid >= x && mid <= y)) continue;
    out.push({ start: round3(a), end: round3(b) });
  }
  // 1.x never let the last piece go: an edit with everything deleted plays whole
  return out.length ? out : [{ start: round3(start), end: round3(end) }];
}

/** The items a 1.x edit becomes: one per kept piece, each with the effects that reach into it and
 *  the speed line its speed effects make. */
export function draftOf(e: Partial<OldEdit>, min: number, max: number): DraftItem[] {
  const effects = (Array.isArray(e.effects) ? e.effects : []).filter((x) => x && typeof x === 'object' && num(x.start) && num(x.end));
  return keptRanges(e, min, max).map((p, i) => {
    const reaching = effects.filter((x) => x.end > p.start && x.start < p.end);
    const speed = speedLineOf(reaching, p);
    return {
      start: p.start,
      end: p.end,
      // every copy needs its own id; the first keeps the saved one
      effects: upgradeEffects(reaching, p).map((x) => ({ ...x, id: i === 0 ? x.id : `${x.id}-${i + 1}` })),
      ...(speed ? { speed } : {}),
    };
  });
}

/** A draft that says nothing a raw clip over [start, end] would not. */
function isRaw(d: DraftItem[], start: number, end: number): boolean {
  return d.length === 1 && !d[0].effects.length && !d[0].speed && Math.abs(d[0].start - start) < 1e-6 && Math.abs(d[0].end - end) < 1e-6;
}

/**
 * The project a 1.x record becomes. `detected` are the highlights found in the demo now (their
 * detected ranges are used for ticked highlights that had no edit); [min, max] is the demo.
 */
export function convertOldRecord(old: OldSavedHighlights, detected: Highlight[], min: number, max: number): SavedProject {
  const out: SavedProject = {
    version: 4,
    fileName: old.fileName,
    endTime: old.endTime,
    trims: {},
    manual: [],
    discarded: [],
    movie: { items: [], markers: [] },
    drafts: {},
    convertedFrom: 1,
  };
  const edits = old.edits && typeof old.edits === 'object' ? old.edits : {};
  /** The edit of every highlight the record knows, by id. */
  const editOf = new Map<string, Partial<OldEdit>>();

  for (const h of detected) {
    const e = edits[h.id];
    if (!e || typeof e !== 'object') continue;
    editOf.set(h.id, e);
    if (num(e.start) && num(e.end) && e.end > e.start && (e.start !== h.autoStart || e.end !== h.autoEnd)) {
      out.trims[h.id] = { start: e.start, end: e.end };
    }
  }
  for (const m of Array.isArray(old.manual) ? old.manual : []) {
    if (!m || typeof m.id !== 'string' || !num(m.autoStart) || !num(m.autoEnd)) continue;
    editOf.set(m.id, m);
    const start = num(m.start) ? m.start : m.autoStart, end = num(m.end) && m.end > start ? m.end : m.autoEnd;
    out.manual.push({
      id: m.id, kind: 'manual', badges: Array.isArray(m.badges) ? m.badges.map(String) : ['Manual'], slot: m.slot, playerName: String(m.playerName ?? ''),
      round: num(m.round) ? m.round : 0, liveRound: num(m.liveRound) ? m.liveRound : 0,
      kills: Array.isArray(m.kills) ? m.kills.map((k) => ({ ...k, tags: Array.isArray(k.tags) ? [...k.tags] : [] })) : [],
      autoStart: m.autoStart, autoEnd: m.autoEnd, start, end, coverage: num(m.coverage) ? m.coverage : 1,
    });
  }

  const known = new Map<string, Highlight>();
  for (const h of detected) known.set(h.id, h);
  for (const h of out.manual) known.set(h.id, h);

  // the stitched video becomes the movie
  const checked = (Array.isArray(old.checked) ? old.checked : []).filter((id) => typeof id === 'string' && known.has(id));
  const transitions = old.transitions && typeof old.transitions === 'object' ? old.transitions : {};
  checked.forEach((id, i) => {
    const h = known.get(id)!;
    const e = editOf.get(id) ?? { start: h.start, end: h.end, cuts: [], removed: [], effects: [] };
    const wanted = i > 0 ? transitions[`${checked[i - 1]}>${id}`] : undefined;
    const into: StitchTransition = wanted && TRANSITION_ORDER.includes(wanted) ? wanted : 'cut';
    draftOf(e, min, max).forEach((d, n) => {
      const it: MovieItem = {
        id: `it-${i + 1}-${n + 1}`, clipId: id, start: d.start, end: d.end, effects: d.effects, ...(d.speed ? { speed: d.speed } : {}),
        transitionIn: n === 0 ? into : 'cut',
      };
      out.movie.items.push(it);
    });
  });

  // edited but not ticked: the edit waits with the clip
  const inMovie = new Set(checked);
  for (const [id, e] of editOf) {
    if (inMovie.has(id)) continue;
    const h = known.get(id)!;
    const start = out.trims[id]?.start ?? h.start, end = out.trims[id]?.end ?? h.end;
    const d = draftOf(e, min, max);
    if (d.length && !isRaw(d, Math.max(min, start), Math.min(max, end))) out.drafts[id] = d;
  }
  return out;
}
