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
// Pure functions (no DOM, no storage): the tests run them in Node.
import { MIN_PIECE, round3, validEffect } from './edit.ts';
import {
  TRANSITION_ORDER,
  type DraftItem, type Highlight, type HighlightEffect, type MovieItem, type StitchTransition,
} from './types.ts';
import type { SavedProject } from './store.ts';

/** The edit of one highlight as 1.x saved it. */
export interface OldEdit {
  start: number;
  end: number;
  cuts: number[];
  removed: [number, number][];
  effects: HighlightEffect[];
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
  const effects = (Array.isArray(e.effects) ? e.effects : []).filter(validEffect);
  return keptRanges(e, min, max).map((p, i) => ({
    start: p.start,
    end: p.end,
    // every copy needs its own id; the first keeps the saved one
    effects: effects.filter((x) => x.end > p.start && x.start < p.end).map((x) => ({ ...x, id: i === 0 ? x.id : `${x.id}-${i + 1}` })),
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
    version: 2,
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
