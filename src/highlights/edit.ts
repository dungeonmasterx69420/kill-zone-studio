// Edits as plain data changes. On a clip: its rough cut (start and end). On the movie: add and
// remove clips, split, trim, delete and reorder items, effects, transitions and markers. And
// turning the movie (or one clip) into a render job for the preview and the export.
// The speed line of an item has its own file (./speedline.ts).
// Pure functions (no DOM), so the tests run them in Node.
import type { DemoTimeline, Vec3 } from '../contract/types.ts';
import { clampShutter, SHUTTER_DEFAULT } from '../clips/blur.ts';
import { clampFov, FOV_NORMAL } from '../clips/campath.ts';
import { clampFocusDistance, clampStrength, FOCUS_DEFAULTS, makeFocusCurve } from '../clips/focus.ts';
import { bakeMove, isMoveMode, MOVE_DEFAULTS, moveSettings, moveSpec, pushInKeys, PUSH_IN, type MoveMode, type MoveWorld } from '../clips/moves.ts';
import { coverageOf } from '../demo/analysis.ts';
import { cloneSpeedLine, hasSpeed, splitSpeedLine } from './speedline.ts';
import {
  TRANSITION_SECONDS,
  type CameraKey, type DraftItem, type EffectKey, type EffectOf, type EffectType, type FocusKey, type FovKey, type Highlight, type HighlightEffect,
  type HighlightKill, type KeyedEffect, type Movie, type MovieItem, type MovieMarker, type RenderClip, type RenderJob, type StitchTransition,
} from './types.ts';

/** Shortest clip, item and effect (demo seconds). */
export const MIN_PIECE = 0.1;
/** Closest two keys of one effect may be (demo seconds). A playhead this close to a key is on it. */
export const MIN_KEY_GAP = 0.01;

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

/** An item has more than its raw range: effects, a speed change, or a transition into it. */
export function isEditedItem(it: MovieItem): boolean {
  return it.effects.length > 0 || it.transitionIn !== 'cut' || hasSpeed(it.speed);
}

/**
 * Put a clip on the timeline at `index` (the end by default): one raw item over its rough cut, or
 * the items of `draft` (the edit it brought along). Returns the new items.
 */
export function addClip(movie: Movie, h: Highlight, draft?: DraftItem[] | null, index?: number): MovieItem[] {
  const made: MovieItem[] = draft?.length
    ? draft.map((d) => ({
      id: newId('it-'), clipId: h.id, start: d.start, end: d.end, effects: d.effects.map(cloneEffect),
      ...(d.speed ? { speed: cloneSpeedLine(d.speed) } : {}), transitionIn: 'cut' as StitchTransition,
    }))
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
 * effect across the split keeps its shape: a camera path or a field of view effect across it is in
 * both halves with all of its keys, and each half shows its part of the same motion. The speed
 * line is divided at the split (splitSpeedLine): each half plays its part at the speeds it had.
 * Markers at or after t move to the second half. Returns the second half, or null when t is
 * outside the item or too close to an edge.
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
    effects: it.effects.filter((e) => e.end > at).map((e) => ({ ...cloneEffect(e), id: newId('fx-') })),
    transitionIn: 'cut',
  };
  it.end = at;
  it.effects = it.effects.filter((e) => e.start < at);
  if (it.speed) [it.speed, second.speed] = splitSpeedLine(it.speed, at);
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

export const EFFECT_ORDER: EffectType[] = ['camera', 'fov', 'blur', 'focus', 'xray', 'hud'];

export const EFFECT_LABEL: Record<EffectType, string> = {
  xray: 'X-ray',
  fov: 'Field of view',
  hud: 'HUD',
  camera: 'Camera',
  blur: 'Motion blur',
  focus: 'Focus',
};

export const EFFECT_TITLE: Record<EffectType, string> = {
  xray: 'See players through walls',
  fov: 'Zoom the first person view in and out with field of view keys',
  hud: 'Show or hide the HUD, kill feed and crosshair',
  camera: 'First person of another player, victim view, a camera path, an orbit or a follow camera',
  blur: 'Motion blur as a camera makes it: fast turns and moving things smear, the HUD stays sharp',
  focus: 'Depth of field: a player or a distance is in focus, what is nearer or farther blurs',
};

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const vec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(num);

function validCameraKey(k: CameraKey): boolean {
  return !!k && typeof k === 'object' && typeof k.id === 'string' && num(k.time) && vec3(k.origin) && vec3(k.angles) && num(k.fov);
}

function validFovKey(k: FovKey): boolean {
  return !!k && typeof k === 'object' && typeof k.id === 'string' && num(k.time) && num(k.fov);
}

function validFocusKey(k: FocusKey): boolean {
  return !!k && typeof k === 'object' && typeof k.id === 'string' && num(k.time) && num(k.slot) && num(k.distance) && num(k.strength);
}

export function validEffect(e: HighlightEffect): boolean {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !(Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start)) return false;
  if (!(EFFECT_ORDER as string[]).includes(e.type)) return false;
  if (e.type === 'fov') return Array.isArray(e.keys) && e.keys.length > 0 && e.keys.every(validFovKey);
  if (e.type === 'focus') return Array.isArray(e.keys) && e.keys.length > 0 && e.keys.every(validFocusKey);
  if (e.type === 'blur') return num(e.shutter);
  if (e.type === 'camera') {
    if (e.mode === 'path') return Array.isArray(e.keys) && e.keys.length > 0 && e.keys.every(validCameraKey);
    // an orbit or a follow camera: its settings are read through moveSettings, which mends them
    if (isMoveMode(e.mode)) return num(e.slot) && (e.move === undefined || (!!e.move && typeof e.move === 'object' && !Array.isArray(e.move)));
    return e.mode === 'pov' || e.mode === 'victim';
  }
  return true;
}

/** A copy of an effect that shares nothing with it (the keys are copied too). */
export function cloneEffect<E extends HighlightEffect>(e: E): E {
  const out = { ...e };
  if (out.type === 'fov') out.keys = out.keys.map((k) => ({ ...k }));
  else if (out.type === 'focus') out.keys = out.keys.map((k) => ({ ...k }));
  else if (out.type === 'camera' && out.keys) out.keys = out.keys.map((k) => ({ ...k, origin: [...k.origin] as Vec3, angles: [...k.angles] as Vec3 }));
  if (out.type === 'camera' && out.move) out.move = { ...out.move };
  return out;
}

/** A still camera behind and above a player at demo time t (start of a camera path). */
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

/** A camera pose (place, direction, field of view) as the fly camera gives it. */
export interface CameraPose { origin: Vec3; angles: Vec3; fov?: number }

export function cameraKey(time: number, pose: CameraPose): CameraKey {
  return {
    id: newId('ck-'),
    time: round3(time),
    origin: pose.origin.map(round3) as Vec3,
    angles: pose.angles.map(round3) as Vec3,
    fov: round3(clampFov(pose.fov ?? FOV_NORMAL)),
  };
}

export function fovKey(time: number, fov: number): FovKey {
  return { id: newId('fk-'), time: round3(time), fov: round3(clampFov(fov)) };
}

/** What a focus key is on: a player (slot above 0) or a fixed distance, and how much the rest blurs. */
export type FocusAimValues = Pick<FocusKey, 'slot' | 'distance' | 'strength'>;

export function focusKey(time: number, v: FocusAimValues): FocusKey {
  return {
    id: newId('ok-'),
    time: round3(time),
    slot: v.slot > 0 ? Math.round(v.slot) : 0,
    distance: Math.round(clampFocusDistance(v.distance)),
    strength: Math.round(clampStrength(v.strength) * 100) / 100,
  };
}

/** A new focus effect with one key: that focus over [start, end]. */
export function newFocus(start: number, end: number, key: FocusKey): EffectOf<'focus'> {
  const e: EffectOf<'focus'> = { id: newId('fx-'), start: round3(start), end: round3(Math.max(end, start + MIN_PIECE)), type: 'focus', keys: [key] };
  fitKeys(e);
  return e;
}

/**
 * What the focus of an effect is on at demo time t, as the values of a key: the target it is on
 * (during a pull, the one it is nearer to) and the strength there. A key put at t with these
 * changes as little as a key can.
 */
export function focusValuesAt(e: EffectOf<'focus'>, t: number): FocusAimValues {
  const state = makeFocusCurve(e.keys)?.at(t);
  if (!state) return { slot: 0, ...FOCUS_DEFAULTS };
  const aim = state.aims.reduce((a, b) => (b.weight > a.weight ? b : a));
  return { slot: aim.slot, distance: aim.distance, strength: state.strength };
}

/** A new camera path with one key: a still camera over [start, end]. */
export function newPath(slot: number, start: number, end: number, key: CameraKey): EffectOf<'camera'> & { mode: 'path'; keys: CameraKey[] } {
  const e = { id: newId('fx-'), start: round3(start), end: round3(Math.max(end, start + MIN_PIECE)), type: 'camera' as const, mode: 'path' as const, slot, keys: [key] };
  fitKeys(e);
  return e;
}

/** A new field of view effect with one key: that field of view over [start, end]. */
export function newFov(start: number, end: number, key: FovKey): EffectOf<'fov'> {
  const e: EffectOf<'fov'> = { id: newId('fx-'), start: round3(start), end: round3(Math.max(end, start + MIN_PIECE)), type: 'fov', keys: [key] };
  fitKeys(e);
  return e;
}

/** Field of view a new field of view effect zooms to, and the demo seconds it takes to get there. */
const NEW_FOV = 60;
const NEW_FOV_EASE = 0.3;

/** A new effect of `type` over [start, end] of a clip, with its starting settings. */
export function makeEffect(type: EffectType, h: Highlight, start: number, end: number, tl: DemoTimeline | null,
  freeCam?: CameraPose | null): HighlightEffect {
  const base = { id: newId('fx-'), start: round3(start), end: round3(Math.max(end, start + MIN_PIECE)) };
  switch (type) {
    case 'xray': return { ...base, type, strength: 1, look: 'steady' };
    case 'fov': {
      // in, hold, out: four keys the user can pull about
      const ease = Math.min(NEW_FOV_EASE, (base.end - base.start) / 3);
      const keys = [
        fovKey(base.start, FOV_NORMAL), fovKey(base.start + ease, NEW_FOV), fovKey(base.end - ease, NEW_FOV), fovKey(base.end, FOV_NORMAL),
      ];
      return { ...base, type, keys };
    }
    case 'hud': return { ...base, type, hud: false, killFeed: false, crosshair: false };
    case 'blur': return { ...base, type, shutter: SHUTTER_DEFAULT };
    case 'focus': {
      // on the player killed first in the range, else on the last one killed before it; without
      // a kill at a fixed distance
      const inRange = h.kills.find((k) => k.time >= start && k.time <= end + 0.5);
      const victim = inRange?.victim ?? [...h.kills].reverse().find((k) => k.time < start)?.victim ?? 0;
      return { ...base, type, keys: [focusKey(base.start, { slot: victim, ...FOCUS_DEFAULTS })] };
    }
    case 'camera': {
      // the victim of the first kill in the range, else the last victim before it
      const inRange = h.kills.find((k) => k.time >= start && k.time <= end + 0.5);
      const victim = inRange?.victim ?? h.kills[h.kills.length - 1]?.victim;
      if (victim) return { ...base, type, mode: 'victim', slot: victim };
      const pose = freeCam ?? (tl ? cameraBehind(tl, h.slot, start) : { origin: [0, 0, 64] as Vec3, angles: [15, 0, 0] as Vec3 });
      return { ...base, type, mode: 'path', slot: h.slot, keys: [cameraKey(base.start, pose)] };
    }
  }
}

// ---------------------------------------------------------------- ready-made camera moves

/** The camera moves the Edit screen offers, in that order. */
export type CameraMoveKind = 'orbit' | 'follow' | 'push' | 'victim';

export const MOVE_ORDER: CameraMoveKind[] = ['orbit', 'follow', 'push', 'victim'];

export const MOVE_LABEL: Record<CameraMoveKind, string> = {
  orbit: 'Orbit',
  follow: 'Follow from behind',
  push: 'Push in on a kill',
  victim: 'Victim\'s view',
};

export const MOVE_TITLE: Record<CameraMoveKind, string> = {
  orbit: 'The camera circles the player and keeps looking at them, from the playhead for 3 seconds or to the end of the clip',
  follow: 'The camera stays behind and above the player and looks the way they look, from the playhead for 3 seconds or to the end of the clip',
  push: 'The first person view closes in on the kill nearest the playhead and opens up again after it: three field of view keys you can change',
  victim: 'The kill nearest the playhead seen through the eyes of the player who is killed',
};

/** Seconds a new orbit or follow camera lasts (less when the item ends sooner). */
export const NEW_MOVE_SECONDS = 3;
/** A new victim's view starts `lead` seconds before the kill and ends `tail` seconds after it. */
export const VICTIM_VIEW = { lead: 2, tail: 0.3 };

/** The kill of the clip's player nearest demo time t, of those inside the item; null without one. */
export function nearestKill(h: Highlight, item: Pick<MovieItem, 'start' | 'end'>, t: number): HighlightKill | null {
  let best: HighlightKill | null = null;
  for (const k of h.kills) {
    if (k.time < item.start || k.time > item.end) continue;
    if (!best || Math.abs(k.time - t) < Math.abs(best.time - t)) best = k;
  }
  return best;
}

/** A new orbit or follow camera on `slot` over [start, end], with the settings a move starts with. */
export function newMove(mode: MoveMode, slot: number, start: number, end: number): EffectOf<'camera'> {
  const d = MOVE_DEFAULTS[mode];
  // a follow camera has nothing to turn: it keeps only what it uses
  const move = mode === 'orbit' ? { ...d } : { distance: d.distance, height: d.height };
  return { id: newId('fx-'), start: round3(start), end: round3(Math.max(end, start + MIN_PIECE)), type: 'camera', mode, slot, move };
}

/**
 * A ready-made camera move for an item, with the playhead at demo time t:
 *
 *   - orbit, follow: that camera on the clip's player, from the playhead for NEW_MOVE_SECONDS or
 *     to the end of the item;
 *   - push: a field of view effect whose keys close in on the item's kill nearest the playhead
 *     (pushInKeys); without a kill in the item it closes in on the playhead;
 *   - victim: the first person of the player killed in that kill, from VICTIM_VIEW.lead seconds
 *     before it to VICTIM_VIEW.tail after it; null without a kill in the item.
 */
export function makeMove(kind: CameraMoveKind, h: Highlight, item: Pick<MovieItem, 'start' | 'end'>, t: number): HighlightEffect | null {
  const at = Math.min(item.end, Math.max(item.start, t));
  const kill = nearestKill(h, item, at);
  switch (kind) {
    case 'orbit':
    case 'follow': {
      const start = Math.max(item.start, Math.min(at, item.end - MIN_PIECE));
      return newMove(kind, h.slot, start, Math.min(item.end, start + NEW_MOVE_SECONDS));
    }
    case 'push': {
      const moment = kill?.time ?? at;
      const keys = pushInKeys(moment, item.start, item.end).map((k) => fovKey(k.time, k.fov));
      const start = Math.max(item.start, moment - PUSH_IN.lead);
      const e: EffectOf<'fov'> = { id: newId('fx-'), start: round3(start), end: round3(Math.max(Math.min(item.end, moment + PUSH_IN.tail), start + MIN_PIECE)), type: 'fov', keys };
      fitKeys(e);
      return e;
    }
    case 'victim': {
      if (!kill) return null;
      const start = Math.max(item.start, Math.min(kill.time - VICTIM_VIEW.lead, item.end - MIN_PIECE));
      const end = Math.max(Math.min(item.end, kill.time + VICTIM_VIEW.tail), start + MIN_PIECE);
      return { id: newId('fx-'), start: round3(start), end: round3(end), type: 'camera', mode: 'victim', slot: kill.victim };
    }
  }
}

/** The effect is an orbit or a follow camera. */
export function isMove(e: HighlightEffect | null | undefined): e is EffectOf<'camera'> & { mode: MoveMode } {
  return !!e && e.type === 'camera' && isMoveMode(e.mode);
}

/**
 * Turn an orbit or a follow camera into a camera path, in place: a key wherever bakeMove puts one,
 * with the camera the move has at that moment (walls and all), so the path starts out as the same
 * flight and can then be changed key by key. False when the demo knows nothing of the player.
 */
export function moveToPath(e: HighlightEffect, world: MoveWorld): e is EffectOf<'camera'> & { mode: 'path'; keys: CameraKey[] } {
  const spec = isMove(e) ? moveSpec(e) : null;
  if (!isMove(e) || !spec) return false;
  const keys = bakeMove(world, spec).map((k) => cameraKey(k.time, k));
  if (!keys.length) return false;
  const path = e as EffectOf<'camera'>;
  path.mode = 'path';
  path.keys = keys;
  delete path.move;
  if (isKeyed(path)) fitKeys(path);
  return true;
}

// ---------------------------------------------------------------- keys of camera paths, field of view and focus effects

/** The effect has keys in use: a field of view effect, a focus effect, or a camera effect that is
 *  a path. */
export function isKeyed(e: HighlightEffect | null | undefined): e is KeyedEffect {
  return !!e && (e.type === 'fov' || e.type === 'focus' || (e.type === 'camera' && e.mode === 'path' && Array.isArray(e.keys)));
}

export function isFocus(e: HighlightEffect | null | undefined): e is EffectOf<'focus'> {
  return !!e && e.type === 'focus';
}

export function isPath(e: HighlightEffect | null | undefined): e is EffectOf<'camera'> & { mode: 'path'; keys: CameraKey[] } {
  return !!e && e.type === 'camera' && e.mode === 'path' && Array.isArray(e.keys);
}

/** The keys of an effect in time order ([] for an effect without keys). */
export function keysOf(e: HighlightEffect | null | undefined): EffectKey[] {
  return isKeyed(e) ? e.keys : [];
}

/**
 * Put a keyed effect in order after its keys changed: the keys by time, and its span. With two or
 * more keys the span runs from the first key to the last; with one key the span stays and the key
 * is kept inside it.
 *
 * A focus effect is different: it keeps the span it was given, with its keys inside, and holds its
 * first key from the start and its last key to the end (so "on this player, then pull to that
 * one" takes two keys, not four). Its span only grows, to take in a key put outside it.
 */
export function fitKeys(e: KeyedEffect): void {
  const keys: EffectKey[] = e.keys;
  keys.sort((a, b) => a.time - b.time);
  if (e.type === 'focus') {
    if (!keys.length) return;
    e.start = Math.min(e.start, keys[0].time);
    e.end = round3(Math.max(e.end, keys[keys.length - 1].time, e.start + MIN_KEY_GAP));
    return;
  }
  if (keys.length >= 2) {
    e.start = keys[0].time;
    e.end = round3(Math.max(keys[keys.length - 1].time, e.start + MIN_KEY_GAP));
  } else if (keys.length === 1) {
    keys[0].time = round3(Math.min(e.end, Math.max(e.start, keys[0].time)));
  }
}

/** The key of `keys` at demo time t (within MIN_KEY_GAP), the nearest when two are that close. */
function nearKey<K extends { time: number }>(keys: K[], t: number): K | null {
  let best: K | null = null;
  for (const k of keys) {
    const d = Math.abs(k.time - t);
    if (d < MIN_KEY_GAP && (!best || d < Math.abs(best.time - t))) best = k;
  }
  return best;
}

/** The key of an effect at demo time t: the one the playhead is on. */
export function keyAt(e: KeyedEffect, t: number): EffectKey | null {
  return nearKey<EffectKey>(e.keys, t);
}

/**
 * Put a camera key at demo time t of a path: a key already there is replaced (it keeps its id and
 * its time), else a new one goes in. Returns the key.
 */
export function putCameraKey(e: EffectOf<'camera'> & { keys: CameraKey[] }, t: number, pose: CameraPose): CameraKey {
  const made = cameraKey(t, pose);
  const old = nearKey(e.keys, made.time);
  if (old) {
    old.origin = made.origin;
    old.angles = made.angles;
    old.fov = made.fov;
    return old;
  }
  e.keys.push(made);
  if (isKeyed(e)) fitKeys(e);
  return made;
}

/** Put a field of view key at demo time t: a key already there gets the value, else a new one. */
export function putFovKey(e: EffectOf<'fov'>, t: number, fov: number): FovKey {
  const made = fovKey(t, fov);
  const old = nearKey(e.keys, made.time);
  if (old) {
    old.fov = made.fov;
    return old;
  }
  e.keys.push(made);
  fitKeys(e);
  return made;
}

/** Put a focus key at demo time t: a key already there gets the values, else a new one. */
export function putFocusKey(e: EffectOf<'focus'>, t: number, v: FocusAimValues): FocusKey {
  const made = focusKey(t, v);
  const old = nearKey(e.keys, made.time);
  if (old) {
    old.slot = made.slot;
    old.distance = made.distance;
    old.strength = made.strength;
    return old;
  }
  e.keys.push(made);
  fitKeys(e);
  return made;
}

/**
 * Move a key to demo time t. It cannot pass its neighbours (MIN_KEY_GAP stays between them) and
 * stays inside [min, max]. Returns whether it moved.
 */
export function moveKey(e: KeyedEffect, keyId: string, t: number, min: number, max: number): boolean {
  const keys: EffectKey[] = e.keys;
  const i = keys.findIndex((k) => k.id === keyId);
  if (i < 0) return false;
  // a single key holds over the effect's span and stays inside it; so does every key of a focus
  // effect
  const inside = keys.length === 1 || e.type === 'focus';
  const lo = Math.max(min, i > 0 ? keys[i - 1].time + MIN_KEY_GAP : inside ? e.start : -Infinity);
  const hi = Math.min(max, i + 1 < keys.length ? keys[i + 1].time - MIN_KEY_GAP : inside ? e.end : Infinity);
  if (hi < lo) return false;
  const to = round3(Math.min(hi, Math.max(lo, t)));
  if (to === keys[i].time) return false;
  keys[i].time = to;
  fitKeys(e);
  return true;
}

/** Take a key out. Returns false when the effect has no such key. An effect left without keys
 *  has nothing to show: the caller removes it. */
export function removeKey(e: KeyedEffect, keyId: string): boolean {
  const keys: EffectKey[] = e.keys;
  const i = keys.findIndex((k) => k.id === keyId);
  if (i < 0) return false;
  // down to one key: it holds over the span the keys had
  keys.splice(i, 1);
  if (keys.length >= 2) fitKeys(e);
  return true;
}

/** Shift an effect in time by `by` seconds, keys and all. */
export function shiftEffect<E extends HighlightEffect>(e: E, by: number): E {
  const out = cloneEffect(e);
  out.start = round3(e.start + by);
  out.end = round3(e.end + by);
  for (const k of keysOf(out)) k.time = round3(k.time + by);
  return out;
}

/** Move an effect to start at `start` keeping its length, inside [min, max]. Keys move with it. */
export function moveEffect(e: HighlightEffect, start: number, min: number, max: number): void {
  const len = e.end - e.start;
  const a = round3(Math.min(Math.max(start, min), max - len));
  const by = a - e.start;
  e.start = a;
  e.end = round3(a + len);
  for (const k of keysOf(e)) k.time = round3(k.time + by);
  if (isKeyed(e)) fitKeys(e);
}

/**
 * Change one edge of an effect, keeping at least MIN_PIECE. The edge of a path or a field of view
 * effect with two or more keys is its first or last key: that key moves, as far as its neighbour.
 * The edge of a focus effect moves by itself and stops at the effect's first or last key.
 */
export function resizeEffect(e: HighlightEffect, edge: 'start' | 'end', t: number, min: number, max: number): void {
  if (isKeyed(e) && e.type !== 'focus' && e.keys.length >= 2) {
    const k = edge === 'start' ? e.keys[0] : e.keys[e.keys.length - 1];
    moveKey(e, k.id, t, min, max);
    return;
  }
  const focus = isFocus(e) && e.keys.length ? e.keys : null;
  if (edge === 'start') e.start = round3(Math.min(Math.max(t, min), e.end - MIN_PIECE, focus ? focus[0].time : Infinity));
  else e.end = round3(Math.max(Math.min(t, max), e.start + MIN_PIECE, focus ? focus[focus.length - 1].time : -Infinity));
  if (isKeyed(e)) fitKeys(e);
}

export function removeEffect(it: MovieItem, id: string): boolean {
  const n = it.effects.length;
  it.effects = it.effects.filter((e) => e.id !== id);
  return it.effects.length !== n;
}

export function fmtFov(fov: number): string {
  return String(Math.round(fov * 10) / 10);
}

export function effectSummary(e: HighlightEffect, playerName: (slot: number) => string): string {
  const count = (n: number): string => `${n} key${n === 1 ? '' : 's'}`;
  switch (e.type) {
    case 'xray': return `${e.look === 'flash' ? 'Flash' : 'Steady'}, ${Math.round(e.strength * 100)}%`;
    case 'fov': {
      const low = Math.min(...e.keys.map((k) => k.fov)), high = Math.max(...e.keys.map((k) => k.fov));
      return e.keys.length === 1 ? fmtFov(low) : `${count(e.keys.length)}, ${low === high ? fmtFov(low) : `${fmtFov(low)} to ${fmtFov(high)}`}`;
    }
    case 'hud': {
      const on = [e.hud && 'HUD', e.killFeed && 'kill feed', e.crosshair && 'crosshair'].filter(Boolean);
      return on.length === 3 ? 'All shown' : on.length ? `Only ${on.join(', ')}` : 'All hidden';
    }
    case 'blur': return `${Math.round(clampShutter(e.shutter) * 100)}%`;
    case 'focus': {
      const on = [...new Set(e.keys.map((k) => focusAimText(k, playerName)))];
      return e.keys.length === 1 ? `${on[0]}, ${Math.round(e.keys[0].strength * 100)}%` : `${count(e.keys.length)}, ${on.length === 1 ? on[0] : `${on.length} targets`}`;
    }
    case 'camera':
      if (e.mode === 'path') return (e.keys?.length ?? 0) === 1 ? 'Still camera' : `Path, ${count(e.keys?.length ?? 0)}`;
      if (e.mode === 'orbit') return `Orbit: ${playerName(e.slot)}, ${Math.round(Math.abs(moveSettings('orbit', e.move).turn))}\u00b0`;
      if (e.mode === 'follow') return `Follow: ${playerName(e.slot)}`;
      return `${e.mode === 'victim' ? 'Victim' : 'First person'}: ${playerName(e.slot)}`;
  }
}

/** What a focus key is on: the player's name, or "400 units". */
export function focusAimText(k: Pick<FocusKey, 'slot' | 'distance'>, playerName: (slot: number) => string): string {
  return k.slot > 0 ? playerName(k.slot) : `${Math.round(k.distance)} units`;
}

export function fmtSpeed(s: number): string {
  return `${s.toFixed(2).replace(/\.?0+$/, '')}x`;
}

// ---------------------------------------------------------------- render jobs

/** The render clip of one movie item. */
export function renderClipOf(it: Pick<MovieItem, 'id' | 'start' | 'end' | 'effects' | 'speed'>, h: Highlight, transition: StitchTransition): RenderClip {
  return {
    id: it.id,
    highlightId: h.id,
    slot: h.slot,
    demoStart: it.start,
    demoEnd: it.end,
    killTimes: h.kills.map((k) => k.time),
    effects: it.effects.map(cloneEffect),
    ...(it.speed?.points.length ? { speed: cloneSpeedLine(it.speed) } : {}),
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
