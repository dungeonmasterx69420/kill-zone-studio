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
// Pure functions (no DOM, no storage): the tests run them in Node.
import { FOV_NORMAL, zoomToFov } from '../clips/campath.ts';
import { buildSegments, type SpeedSegment } from '../clips/plan.ts';
import { cloneEffect, MIN_KEY_GAP, MIN_PIECE, round3, validEffect } from './edit.ts';
import {
  TRANSITION_ORDER,
  type DraftItem, type FovKey, type Highlight, type HighlightEffect, type MovieItem, type RenderClip, type StitchTransition,
} from './types.ts';
import type { SavedProject } from './store.ts';

/** A zoom effect as 1.x and 1.2 saved it: the picture enlarged `amount` times into the point
 *  (x, y) of the frame, easing in and out over `ease` output seconds. */
export interface OldZoomEffect { id: string; start: number; end: number; type: 'zoom'; amount: number; x: number; y: number; ease: number }

/** A still free camera as 1.x and 1.2 saved it. */
export interface OldFreeCamera { id: string; start: number; end: number; type: 'camera'; mode: 'free'; slot: number; origin?: unknown; angles?: unknown }

/** An effect as any version saved it. */
export type SavedEffect = HighlightEffect | OldZoomEffect | OldFreeCamera;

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

/** A list of saved effects has one that upgradeEffects would change. */
export function hasOldEffects(effects: unknown): boolean {
  return Array.isArray(effects) && effects.some((e) => e && typeof e === 'object' && (isOldZoom(e as SavedEffect) || isOldFree(e as SavedEffect)));
}

/** Output seconds of an item (from its start) <-> demo time, going on past both ends at the speed
 *  the item plays there. 1.x counted the cut-off part of an effect the same way. */
function itemClock(item: { start: number; end: number; effects: readonly SavedEffect[] }): { outOf(demo: number): number; demoOf(out: number): number } {
  const speeds = item.effects.filter((e) => e && (e as { type?: unknown }).type === 'speed');
  const segs: SpeedSegment[] = buildSegments({ demoStart: item.start, demoEnd: item.end, effects: speeds } as unknown as RenderClip);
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
 * had no place showed nothing and is dropped. `item` is the range the effects show in, and its
 * effects are the ones in the list (their speed effects place the zoom's keys).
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
    } else if (validEffect(e)) out.push(cloneEffect(e));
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

/** The items a 1.x edit becomes: one per kept piece, each with the effects that reach into it. */
export function draftOf(e: Partial<OldEdit>, min: number, max: number): DraftItem[] {
  const effects = (Array.isArray(e.effects) ? e.effects : []).filter((x) => x && typeof x === 'object' && num(x.start) && num(x.end));
  return keptRanges(e, min, max).map((p, i) => ({
    start: p.start,
    end: p.end,
    // every copy needs its own id; the first keeps the saved one
    effects: upgradeEffects(effects.filter((x) => x.end > p.start && x.start < p.end), p).map((x) => ({ ...x, id: i === 0 ? x.id : `${x.id}-${i + 1}` })),
  }));
}

/** A draft that says nothing a raw clip over [start, end] would not. */
function isRaw(d: DraftItem[], start: number, end: number): boolean {
  return d.length === 1 && !d[0].effects.length && Math.abs(d[0].start - start) < 1e-6 && Math.abs(d[0].end - end) < 1e-6;
}

/**
 * The project a 1.x record becomes. `detected` are the highlights found in the demo now (their
 * detected ranges are used for ticked highlights that had no edit); [min, max] is the demo.
 */
export function convertOldRecord(old: OldSavedHighlights, detected: Highlight[], min: number, max: number): SavedProject {
  const out: SavedProject = {
    version: 3,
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
      const it: MovieItem = { id: `it-${i + 1}-${n + 1}`, clipId: id, start: d.start, end: d.end, effects: d.effects, transitionIn: n === 0 ? into : 'cut' };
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
