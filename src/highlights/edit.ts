// Edits on a highlight, as plain data changes: trim, split, delete or restore a piece, effects,
// reset to raw, and turning highlights into a render job for the preview and the export.
// Pure functions (no DOM), so the tests run them in Node.
import type { DemoTimeline, Vec3 } from '../contract/types.ts';
import { coverageOf } from '../demo/analysis.ts';
import {
  TRANSITION_SECONDS,
  type EffectType, type Highlight, type HighlightEffect, type RenderClip, type RenderJob, type StitchTransition,
} from './types.ts';

/** Shortest piece, trim and effect (demo seconds). */
export const MIN_PIECE = 0.1;

export interface Piece { start: number; end: number; removed: boolean }

/** The pieces of a highlight between its edges and cuts, in order. */
export function pieces(h: Highlight): Piece[] {
  const bounds = [h.start, ...h.cuts.filter((c) => c > h.start && c < h.end), h.end];
  const out: Piece[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const a = bounds[i], b = bounds[i + 1];
    const mid = (a + b) / 2;
    out.push({ start: a, end: b, removed: h.removed.some(([x, y]) => mid >= x && mid <= y) });
  }
  return out;
}

export function keptPieces(h: Highlight): Piece[] {
  return pieces(h).filter((p) => !p.removed && p.end - p.start > 1e-6);
}

/** Demo seconds left after deleted pieces. */
export function keptLength(h: Highlight): number {
  return keptPieces(h).reduce((n, p) => n + p.end - p.start, 0);
}

/** Index of the piece containing demo time t (the nearest one outside the range). */
export function pieceAt(h: Highlight, t: number): number {
  const ps = pieces(h);
  for (let i = 0; i < ps.length; i++) if (t < ps[i].end || i === ps.length - 1) return i;
  return ps.length - 1;
}

/** Split at t. False when t is outside or too close to an edge or another cut. */
export function splitAt(h: Highlight, t: number): boolean {
  if (!(t > h.start + MIN_PIECE / 2 && t < h.end - MIN_PIECE / 2)) return false;
  if (h.cuts.some((c) => Math.abs(c - t) < MIN_PIECE / 2)) return false;
  // a split inside a deleted piece keeps both halves deleted
  h.cuts = [...h.cuts, round3(t)].sort((a, b) => a - b);
  return true;
}

/** Remove the cut nearest to t; the two pieces join (deleted only if both were). */
export function removeCut(h: Highlight, t: number): boolean {
  if (!h.cuts.length) return false;
  let best = 0;
  for (let i = 1; i < h.cuts.length; i++) if (Math.abs(h.cuts[i] - t) < Math.abs(h.cuts[best] - t)) best = i;
  const ps = pieces(h);
  const left = ps[best], right = ps[best + 1];
  h.cuts = h.cuts.filter((_, i) => i !== best);
  if (left && right && left.removed !== right.removed) {
    // a kept piece joined with a deleted one: the joined piece is kept
    h.removed = h.removed.filter(([x, y]) => !overlaps(x, y, left.start, right.end));
  }
  return true;
}

export function deletePiece(h: Highlight, index: number): boolean {
  const ps = pieces(h);
  const p = ps[index];
  if (!p || p.removed) return false;
  // never delete the last kept piece: the highlight would be empty
  if (ps.filter((x) => !x.removed).length <= 1) return false;
  h.removed = [...h.removed, [round3(p.start), round3(p.end)]];
  return true;
}

export function restorePiece(h: Highlight, index: number): boolean {
  const p = pieces(h)[index];
  if (!p || !p.removed) return false;
  const mid = (p.start + p.end) / 2;
  h.removed = h.removed.filter(([x, y]) => !(mid >= x && mid <= y));
  return true;
}

/** Trim to [start, end] inside [min, max] (the demo). Cuts outside the new range go. */
export function trimTo(h: Highlight, start: number, end: number, min: number, max: number): void {
  let a = Math.max(min, Math.min(start, max - MIN_PIECE));
  let b = Math.min(max, Math.max(end, min + MIN_PIECE));
  if (b - a < MIN_PIECE) {
    if (start !== h.start) a = b - MIN_PIECE; else b = a + MIN_PIECE;
  }
  h.start = round3(a);
  h.end = round3(b);
  h.cuts = h.cuts.filter((c) => c > h.start + MIN_PIECE / 2 && c < h.end - MIN_PIECE / 2);
  h.removed = h.removed.filter(([x, y]) => y > h.start && x < h.end);
  if (!keptPieces(h).length) h.removed = [];
}

/** Back to the detected (or marked) range with no cuts and no effects. */
export function resetToRaw(h: Highlight): void {
  h.start = h.autoStart;
  h.end = h.autoEnd;
  h.cuts = [];
  h.removed = [];
  h.effects = [];
}

export function isEdited(h: Highlight): boolean {
  return h.start !== h.autoStart || h.end !== h.autoEnd || h.cuts.length > 0 || h.removed.length > 0 || h.effects.length > 0;
}

// ---------------------------------------------------------------- edits as saved data

export interface HighlightEdit {
  start: number;
  end: number;
  cuts: number[];
  removed: [number, number][];
  effects: HighlightEffect[];
}

export function editOf(h: Highlight): HighlightEdit {
  return { start: h.start, end: h.end, cuts: [...h.cuts], removed: h.removed.map(([a, b]) => [a, b]), effects: h.effects.map((e) => ({ ...e })) };
}

/** Put a saved edit back on a freshly detected highlight (values checked, bad ones dropped). */
export function applyEdit(h: Highlight, e: HighlightEdit, min: number, max: number): void {
  if (!e || typeof e !== 'object') return;
  if (Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start) trimTo(h, e.start, e.end, min, max);
  h.cuts = Array.isArray(e.cuts) ? e.cuts.filter((c) => Number.isFinite(c) && c > h.start && c < h.end).sort((a, b) => a - b) : [];
  h.removed = Array.isArray(e.removed)
    ? e.removed.filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] > r[0]).map(([a, b]) => [a, b] as [number, number])
    : [];
  if (!keptPieces(h).length) h.removed = [];
  h.effects = Array.isArray(e.effects) ? e.effects.filter(validEffect).map((x) => ({ ...x })) : [];
}

function validEffect(e: HighlightEffect): boolean {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !(Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start)) return false;
  return (EFFECT_ORDER as string[]).includes(e.type);
}

// ---------------------------------------------------------------- effects

export const EFFECT_ORDER: EffectType[] = ['xray', 'zoom', 'speed', 'hud', 'camera'];

export const EFFECT_LABEL: Record<EffectType, string> = {
  xray: 'X-ray',
  zoom: 'Zoom',
  speed: 'Slow-mo',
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

let idSeq = 0;
export function newId(prefix: string): string {
  idSeq = (idSeq + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${idSeq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** Players this highlight's player killed in it, in kill order (no repeats). */
export function victimsOf(h: Highlight): number[] {
  const out: number[] = [];
  for (const k of h.kills) if (!out.includes(k.victim)) out.push(k.victim);
  return out;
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

/** A new effect of `type` over [start, end] with its starting settings. */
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

export function removeEffect(h: Highlight, id: string): boolean {
  const n = h.effects.length;
  h.effects = h.effects.filter((e) => e.id !== id);
  return h.effects.length !== n;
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

// ---------------------------------------------------------------- manual highlights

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
    cuts: [],
    removed: [],
    effects: [],
    coverage: coverageOf(tl, slot, start, end),
  };
}

// ---------------------------------------------------------------- names and jobs

export function roundText(h: Highlight): string {
  return h.liveRound ? `round ${h.liveRound}` : h.round ? 'warmup' : 'no round';
}

/** "rook round 14 3K" (file names, dialog titles). */
export function highlightName(h: Highlight): string {
  return [h.playerName, roundText(h), h.badges[0] ?? ''].filter(Boolean).join(' ');
}

/** The render clips of one highlight (one per kept piece, joined by hard cuts). */
export function clipsOf(h: Highlight, transitionIn: { type: StitchTransition; duration: number }): RenderClip[] {
  const killTimes = h.kills.map((k) => k.time);
  return keptPieces(h).map((p, i) => ({
    id: `${h.id}#${i}`,
    highlightId: h.id,
    slot: h.slot,
    demoStart: p.start,
    demoEnd: p.end,
    killTimes,
    effects: h.effects.map((e) => ({ ...e })),
    transitionIn: i === 0 ? transitionIn : { type: 'cut', duration: 0 },
  }));
}

/** A render job for highlights in this order; transitions[i] joins highlight i and i + 1. */
export function jobFor(hs: Highlight[], transitions: StitchTransition[], output: RenderJob['output'], demoPath: string, name?: string): RenderJob {
  const clips: RenderClip[] = [];
  hs.forEach((h, i) => {
    const type: StitchTransition = i === 0 ? 'cut' : transitions[i - 1] ?? 'cut';
    clips.push(...clipsOf(h, { type, duration: TRANSITION_SECONDS[type] }));
  });
  return {
    name: name ?? (hs.length === 1 ? highlightName(hs[0]) : `${hs.length} highlights`),
    demoPath,
    clips,
    output: { ...output },
  };
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

function overlaps(a: number, b: number, c: number, d: number): boolean {
  return a < d && c < b;
}
