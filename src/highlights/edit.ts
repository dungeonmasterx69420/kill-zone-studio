// Edits as plain data changes. On a clip: its rough cut (start and end). On the movie: add and
// remove clips, split, trim, delete and reorder items, effects, transitions and markers. And
// turning the movie (or one clip) into a render job for the preview and the export.
// Pure functions (no DOM), so the tests run them in Node.
import type { DemoTimeline, Vec3 } from '../contract/types.ts';
import { coverageOf } from '../demo/analysis.ts';
import {
  TRANSITION_SECONDS,
  type DraftItem, type EffectType, type Highlight, type HighlightEffect, type Movie, type MovieItem, type MovieMarker,
  type RenderClip, type RenderJob, type StitchTransition,
} from './types.ts';

/** Shortest clip, item and effect (demo seconds). */
export const MIN_PIECE = 0.1;

// ---------------------------------------------------------------- ids

let idSeq = 0;
export function newId(prefix: string): string {
  idSeq = (idSeq + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${idSeq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

// ---------------------------------------------------------------- the rough cut of a clip

/** Trim a clip to [start, end] inside [min, max] (the demo). */
export function trimClip(h: Highlight, start: number, end: number, min: number, max: number): void {
  let a = Math.max(min, Math.min(start, max - MIN_PIECE));
  let b = Math.min(max, Math.max(end, min + MIN_PIECE));
  if (b - a < MIN_PIECE) {
    if (start !== h.start) a = b - MIN_PIECE; else b = a + MIN_PIECE;
  }
  h.start = round3(a);
  h.end = round3(b);
}

/** Back to the detected (or marked) range. */
export function resetClip(h: Highlight): void {
  h.start = h.autoStart;
  h.end = h.autoEnd;
}

export function isTrimmed(h: Highlight): boolean {
  return h.start !== h.autoStart || h.end !== h.autoEnd;
}

export function clipLength(h: Highlight): number {
  return Math.max(0, h.end - h.start);
}

/** A highlight the user marked: [a, b] of `slot`'s first person. */
export function manualHighlight(tl: DemoTimeline, slot: number, a: number, b: number): Highlight {
  const start = round3(Math.max(tl.info.startTime, Math.min(a, b)));
  const end = round3(Math.min(tl.info.endTime, Math.max(a, b, start + MIN_PIECE)));
  const round = tl.roundAt((start + end) / 2) ?? tl.roundAt(start);
  const kills = tl.kills
    .filter((k) => k.killer === slot && k.victim !== slot && !k.teamKill && k.time >= start && k.time <= end)
    .map((k) => ({ time: k.time, victim: k.victim, weapon: k.weapon, headshot: k.headshot, tags: k.headshot ? ['headshot' as const] : [] }));
  return {
    id: newId('manual:'),
    kind: 'manual',
    badges: ['Manual'],
    slot,
    playerName: tl.nameAt(slot, start) || `Player ${slot}`,
    round: round?.number ?? 0,
    liveRound: round?.liveNumber ?? 0,
    kills,
    autoStart: start,
    autoEnd: end,
    start,
    end,
    coverage: coverageOf(tl, slot, start, end),
  };
}

export function roundText(h: Highlight): string {
  return h.liveRound ? `round ${h.liveRound}` : h.round ? 'warmup' : 'no round';
}

/** "rook round 14 3K" (file names, dialog titles). */
export function highlightName(h: Highlight): string {
  return [h.playerName, roundText(h), h.badges[0] ?? ''].filter(Boolean).join(' ');
}

/** Players this clip's player killed in it, in kill order (no repeats). */
export function victimsOf(h: Highlight): number[] {
  const out: number[] = [];
  for (const k of h.kills) if (!out.includes(k.victim)) out.push(k.victim);
  return out;
}

// ---------------------------------------------------------------- movie items

export function emptyMovie(): Movie {
  return { items: [], markers: [] };
}

/** A raw item covering the clip's rough cut. */
export function newItem(h: Highlight): MovieItem {
  return { id: newId('it-'), clipId: h.id, start: h.start, end: h.end, effects: [], transitionIn: 'cut' };
}

export function itemLength(it: Pick<MovieItem, 'start' | 'end'>): number {
  return Math.max(0, it.end - it.start);
}

export function itemsOfClip(movie: Movie, clipId: string): MovieItem[] {
  return movie.items.filter((it) => it.clipId === clipId);
}

export function inMovie(movie: Movie, clipId: string): boolean {
  return movie.items.some((it) => it.clipId === clipId);
}

/** An item has more than its raw range: effects, or a transition into it. */
export function isEditedItem(it: MovieItem): boolean {
  return it.effects.length > 0 || it.transitionIn !== 'cut';
}

/**
 * Put a clip on the timeline at `index` (the end by default): one raw item over its rough cut, or
 * the items of `draft` (the edit it brought along). Returns the new items.
 */
export function addClip(movie: Movie, h: Highlight, draft?: DraftItem[] | null, index?: number): MovieItem[] {
  const made: MovieItem[] = draft?.length
    ? draft.map((d) => ({ id: newId('it-'), clipId: h.id, start: d.start, end: d.end, effects: d.effects.map((e) => ({ ...e })), transitionIn: 'cut' as StitchTransition }))
    : [newItem(h)];
  const at = index === undefined ? movie.items.length : Math.max(0, Math.min(movie.items.length, index));
  movie.items.splice(at, 0, ...made);
  return made;
}

/** Take every item of a clip off the timeline. Returns how many went. */
export function removeClip(movie: Movie, clipId: string): number {
  const gone = new Set(movie.items.filter((it) => it.clipId === clipId).map((it) => it.id));
  if (!gone.size) return 0;
  movie.items = movie.items.filter((it) => !gone.has(it.id));
  movie.markers = movie.markers.filter((m) => !gone.has(m.itemId));
  return gone.size;
}

/** Delete one item; the ones after it close up. */
export function removeItem(movie: Movie, id: string): boolean {
  const n = movie.items.length;
  movie.items = movie.items.filter((it) => it.id !== id);
  if (movie.items.length === n) return false;
  movie.markers = movie.markers.filter((m) => m.itemId !== id);
  return true;
}

/**
 * Split an item at demo time t into two. Both halves keep the effects that reach into them, so an
 * effect across the split keeps its shape. Markers at or after t move to the second half. Returns
 * the second half, or null when t is outside the item or too close to an edge.
 */
export function splitItem(movie: Movie, id: string, t: number): MovieItem | null {
  const i = movie.items.findIndex((it) => it.id === id);
  const it = movie.items[i];
  if (!it) return null;
  const at = round3(t);
  if (!(at >= it.start + MIN_PIECE && at <= it.end - MIN_PIECE)) return null;
  const second: MovieItem = {
    id: newId('it-'),
    clipId: it.clipId,
    start: at,
    end: it.end,
    effects: it.effects.filter((e) => e.end > at).map((e) => ({ ...e, id: newId('fx-') })),
    transitionIn: 'cut',
  };
  it.end = at;
  it.effects = it.effects.filter((e) => e.start < at);
  movie.items.splice(i + 1, 0, second);
  for (const m of movie.markers) if (m.itemId === id && m.time >= at) m.itemId = second.id;
  return second;
}

/** Move one edge of an item to demo time t, inside [min, max] (the demo), keeping MIN_PIECE. */
export function trimItem(it: MovieItem, edge: 'start' | 'end', t: number, min: number, max: number): void {
  if (edge === 'start') it.start = round3(Math.max(min, Math.min(t, it.end - MIN_PIECE)));
  else it.end = round3(Math.min(max, Math.max(t, it.start + MIN_PIECE)));
}

/** Move the item at index `from` to index `to` (the others close up and make room). */
export function moveItem(movie: Movie, from: number, to: number): boolean {
  if (from === to || from < 0 || from >= movie.items.length) return false;
  const [it] = movie.items.splice(from, 1);
  movie.items.splice(Math.max(0, Math.min(movie.items.length, to)), 0, it);
  return true;
}

/**
 * A clip's rough cut changed on the Clips screen from [oldStart, oldEnd]: item edges that sat on
 * the old edge follow it, so a clip that was not cut further stays whole.
 */
export function followRoughCut(movie: Movie, h: Highlight, oldStart: number, oldEnd: number): boolean {
  let changed = false;
  for (const it of movie.items) {
    if (it.clipId !== h.id) continue;
    if (Math.abs(it.start - oldStart) < 1e-6 && h.start !== it.start) {
      it.start = round3(Math.min(h.start, it.end - MIN_PIECE));
      changed = true;
    }
    if (Math.abs(it.end - oldEnd) < 1e-6 && h.end !== it.end) {
      it.end = round3(Math.max(h.end, it.start + MIN_PIECE));
      changed = true;
    }
  }
  return changed;
}

// ---------------------------------------------------------------- markers

export function addMarker(movie: Movie, itemId: string, time: number): MovieMarker | null {
  const it = movie.items.find((x) => x.id === itemId);
  if (!it) return null;
  const t = round3(Math.min(it.end, Math.max(it.start, time)));
  const same = movie.markers.find((m) => m.itemId === itemId && Math.abs(m.time - t) < 0.02);
  if (same) return same;
  const m: MovieMarker = { id: newId('mk-'), itemId, time: t };
  movie.markers.push(m);
  return m;
}

export function removeMarker(movie: Movie, id: string): boolean {
  const n = movie.markers.length;
  movie.markers = movie.markers.filter((m) => m.id !== id);
  return movie.markers.length !== n;
}

// ---------------------------------------------------------------- effects

export const EFFECT_ORDER: EffectType[] = ['camera', 'speed', 'xray', 'hud', 'zoom'];

export const EFFECT_LABEL: Record<EffectType, string> = {
  xray: 'X-ray',
  zoom: 'Zoom',
  speed: 'Speed',
  hud: 'HUD',
  camera: 'Camera',
};

export const EFFECT_TITLE: Record<EffectType, string> = {
  xray: 'See players through walls',
  zoom: 'Zoom into a point of the picture',
  speed: 'Slow motion or speed up, with a ramp',
  hud: 'Show or hide the HUD, kill feed and crosshair',
  camera: 'First person of another player, victim view or a still free camera',
};

export function validEffect(e: HighlightEffect): boolean {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !(Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start)) return false;
  return (EFFECT_ORDER as string[]).includes(e.type);
}

/** A still camera behind and above a player at demo time t (start of a free camera effect). */
export function cameraBehind(tl: DemoTimeline, slot: number, t: number): { origin: Vec3; angles: Vec3 } {
  const p = tl.playerAt(slot, t);
  if (!p) return { origin: [0, 0, 64], angles: [15, 0, 0] };
  const yaw = p.viewAngles[1];
  const r = (yaw * Math.PI) / 180;
  const fx = Math.cos(r), fy = Math.sin(r);
  return {
    origin: [round3(p.origin[0] - fx * 120), round3(p.origin[1] - fy * 120), round3(p.origin[2] + 60)],
    angles: [20, round3(yaw), 0],
  };
}

/** A new effect of `type` over [start, end] of a clip, with its starting settings. */
export function makeEffect(type: EffectType, h: Highlight, start: number, end: number, tl: DemoTimeline | null,
  freeCam?: { origin: Vec3; angles: Vec3 } | null): HighlightEffect {
  const base = { id: newId('fx-'), start: round3(start), end: round3(Math.max(end, start + MIN_PIECE)) };
  switch (type) {
    case 'xray': return { ...base, type, strength: 1, look: 'steady' };
    case 'zoom': return { ...base, type, amount: 1.5, x: 0.5, y: 0.5, ease: 0.3 };
    case 'speed': return { ...base, type, speed: 0.5, ramp: 0.15 };
    case 'hud': return { ...base, type, hud: false, killFeed: false, crosshair: false };
    case 'camera': {
      // the victim of the first kill in the range, else the last victim before it
      const inRange = h.kills.find((k) => k.time >= start && k.time <= end + 0.5);
      const victim = inRange?.victim ?? h.kills[h.kills.length - 1]?.victim;
      if (victim) return { ...base, type, mode: 'victim', slot: victim };
      const pose = freeCam ?? (tl ? cameraBehind(tl, h.slot, start) : { origin: [0, 0, 64] as Vec3, angles: [15, 0, 0] as Vec3 });
      return { ...base, type, mode: 'free', slot: h.slot, origin: pose.origin, angles: pose.angles };
    }
  }
}

/** Move an effect to start at `start` keeping its length, inside [min, max]. */
export function moveEffect(e: HighlightEffect, start: number, min: number, max: number): void {
  const len = e.end - e.start;
  const a = Math.min(Math.max(start, min), max - len);
  e.start = round3(a);
  e.end = round3(a + len);
}

/** Change one edge of an effect, keeping at least MIN_PIECE. */
export function resizeEffect(e: HighlightEffect, edge: 'start' | 'end', t: number, min: number, max: number): void {
  if (edge === 'start') e.start = round3(Math.min(Math.max(t, min), e.end - MIN_PIECE));
  else e.end = round3(Math.max(Math.min(t, max), e.start + MIN_PIECE));
}

export function removeEffect(it: MovieItem, id: string): boolean {
  const n = it.effects.length;
  it.effects = it.effects.filter((e) => e.id !== id);
  return it.effects.length !== n;
}

export function effectSummary(e: HighlightEffect, playerName: (slot: number) => string): string {
  switch (e.type) {
    case 'xray': return `${e.look === 'flash' ? 'Flash' : 'Steady'}, ${Math.round(e.strength * 100)}%`;
    case 'zoom': return `${e.amount.toFixed(2).replace(/\.?0+$/, '')}x`;
    case 'speed': return `${fmtSpeed(e.speed)}`;
    case 'hud': {
      const on = [e.hud && 'HUD', e.killFeed && 'kill feed', e.crosshair && 'crosshair'].filter(Boolean);
      return on.length === 3 ? 'All shown' : on.length ? `Only ${on.join(', ')}` : 'All hidden';
    }
    case 'camera':
      return e.mode === 'free' ? 'Free camera' : `${e.mode === 'victim' ? 'Victim' : 'First person'}: ${playerName(e.slot)}`;
  }
}

export function fmtSpeed(s: number): string {
  return `${s.toFixed(2).replace(/\.?0+$/, '')}x`;
}

// ---------------------------------------------------------------- render jobs

/** The render clip of one movie item. */
export function renderClipOf(it: Pick<MovieItem, 'id' | 'start' | 'end' | 'effects'>, h: Highlight, transition: StitchTransition): RenderClip {
  return {
    id: it.id,
    highlightId: h.id,
    slot: h.slot,
    demoStart: it.start,
    demoEnd: it.end,
    killTimes: h.kills.map((k) => k.time),
    effects: it.effects.map((e) => ({ ...e })),
    transitionIn: { type: transition, duration: TRANSITION_SECONDS[transition] },
  };
}

/**
 * The render job of items in this order. Items whose clip is gone are left out. `clipOf` finds an
 * item's highlight.
 */
export function jobForItems(items: MovieItem[], clipOf: (clipId: string) => Highlight | null, output: RenderJob['output'],
  demoPath: string, name: string): RenderJob {
  const clips: RenderClip[] = [];
  for (const it of items) {
    const h = clipOf(it.clipId);
    if (!h || !(it.end > it.start)) continue;
    clips.push(renderClipOf(it, h, clips.length ? it.transitionIn : 'cut'));
  }
  return { name, demoPath, clips, output: { ...output } };
}

/** The render job of one clip by itself: its rough cut raw, or the items of its edit. */
export function jobForClip(h: Highlight, items: DraftItem[] | null, output: RenderJob['output'], demoPath: string): RenderJob {
  const parts = items?.length ? items : [{ start: h.start, end: h.end, effects: [] }];
  return {
    name: highlightName(h),
    demoPath,
    clips: parts.map((p, i) => renderClipOf({ id: `${h.id}#${i}`, ...p }, h, 'cut')),
    output: { ...output },
  };
}
