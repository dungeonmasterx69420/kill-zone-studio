// Demo file export: which demo range a highlight becomes, the .studio.json sidecar that goes next
// to an exported demo, and turning a sidecar back into a highlight when that demo is opened.
// Plain functions (no DOM): used by the export dialog, the editor and the tests.
import { keptPieces, pieces } from './edit.ts';
import type { Highlight, HighlightEffect } from './types.ts';

/** The demo range a highlight exports as: first kept moment to last kept moment. A demo cannot skip
 *  time, so deleted pieces between those play anyway (hasCuts says there are some). */
export interface DemoRange { start: number; end: number; hasCuts: boolean }

export function demoRangeOf(h: Pick<Highlight, 'start' | 'end' | 'cuts' | 'removed'>): DemoRange {
  const kept = keptPieces(h as Highlight);
  if (!kept.length) return { start: h.start, end: h.end, hasCuts: false };
  const start = kept[0].start, end = kept[kept.length - 1].end;
  const hasCuts = pieces(h as Highlight).some((p) => p.removed && p.start >= start - 1e-6 && p.end <= end + 1e-6);
  return { start, end, hasCuts };
}

export const SIDECAR_EXT = '.studio.json';
const SIDECAR_FORMAT = 'kill-zone-demo-studio/demo-sidecar';

/** What is written next to an exported demo. Every time in `highlight` is a time of the NEW demo. */
export interface DemoSidecar {
  format: typeof SIDECAR_FORMAT;
  version: 1;
  /** File name of the demo it was cut from. */
  sourceDemo: string;
  /** The range taken from the source demo (source times). */
  sourceRange: [number, number];
  /** Source time of the new demo's time 0 (new time = source time - offset). */
  offset: number;
  /** Cuts inside the range that the demo cannot skip (they play in the demo). */
  hasCuts: boolean;
  highlight: Pick<Highlight, 'id' | 'kind' | 'badges' | 'slot' | 'playerName' | 'round' | 'liveRound' | 'kills' | 'start' | 'end' | 'cuts' | 'removed' | 'effects'>;
  /** Effect types the highlight has, for people reading the file. */
  effectsList: string[];
}

const shift = (t: number, by: number): number => Math.round((t - by) * 1000) / 1000;

export function makeSidecar(h: Highlight, sourceDemo: string, range: DemoRange, offset: number): DemoSidecar {
  return {
    format: SIDECAR_FORMAT,
    version: 1,
    sourceDemo,
    sourceRange: [range.start, range.end],
    offset,
    hasCuts: range.hasCuts,
    highlight: {
      id: h.id, kind: h.kind, badges: [...h.badges], slot: h.slot, playerName: h.playerName, round: h.round, liveRound: h.liveRound,
      kills: h.kills.map((k) => ({ ...k, time: shift(k.time, offset), tags: [...k.tags] })),
      start: shift(h.start, offset), end: shift(h.end, offset),
      cuts: h.cuts.map((c) => shift(c, offset)),
      removed: h.removed.map(([a, b]) => [shift(a, offset), shift(b, offset)] as [number, number]),
      effects: h.effects.map((e) => ({ ...e, start: shift(e.start, offset), end: shift(e.end, offset) }) as HighlightEffect),
    },
    effectsList: [...new Set(h.effects.map((e) => e.type))],
  };
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A sidecar read from JSON, or null when it is not one of ours or is damaged. */
export function readSidecar(json: unknown): DemoSidecar | null {
  if (!json || typeof json !== 'object') return null;
  const s = json as Partial<DemoSidecar>;
  if (s.format !== SIDECAR_FORMAT || s.version !== 1 || !s.highlight || typeof s.highlight !== 'object') return null;
  const h = s.highlight;
  if (!num(h.start) || !num(h.end) || !(h.end > h.start) || !num(h.slot) || !Array.isArray(h.kills)) return null;
  return s as DemoSidecar;
}

/** The highlight a sidecar describes, in the opened demo's times, clamped to [min, max]. It comes
 *  back as a manual highlight (so it is saved with the demo) that keeps its badges. */
export function highlightFromSidecar(s: DemoSidecar, min: number, max: number): Highlight {
  const h = s.highlight;
  const clamp = (t: number): number => Math.max(min, Math.min(max, t));
  const start = clamp(h.start), end = Math.max(clamp(h.end), start + 0.05);
  return {
    id: `manual:import:${String(h.id).replace(/^manual:/, '')}`,
    kind: 'manual',
    badges: Array.isArray(h.badges) && h.badges.length ? h.badges.map(String) : ['Manual'],
    slot: h.slot,
    playerName: String(h.playerName ?? ''),
    round: num(h.round) ? h.round : 0,
    liveRound: num(h.liveRound) ? h.liveRound : 0,
    kills: h.kills.filter((k) => k && num(k.time)).map((k) => ({ ...k, tags: Array.isArray(k.tags) ? [...k.tags] : [] })),
    autoStart: start,
    autoEnd: end,
    start,
    end,
    cuts: (h.cuts ?? []).filter(num).filter((c) => c > start && c < end).sort((a, b) => a - b),
    removed: (h.removed ?? []).filter((r) => Array.isArray(r) && num(r[0]) && num(r[1]) && r[1] > r[0]).map(([a, b]) => [a, b] as [number, number]),
    effects: (h.effects ?? []).filter((e) => e && num(e.start) && num(e.end) && e.end > e.start).map((e) => ({ ...e })),
    coverage: 1,
  };
}

/** "02 rook round 4 3K" for the second demo of a stitched export. */
export function numberedName(i: number, count: number, name: string): string {
  return `${String(i + 1).padStart(count >= 100 ? 3 : 2, '0')} ${name}`;
}
