// Demo file export: which demo range a clip becomes, the .studio.json sidecar that goes next to an
// exported demo, and turning a sidecar back into a clip when that demo is opened.
// Plain functions (no DOM): used by the export dialog, the editor and the tests.
import { draftOf, speedToLine, upgradeItem, type OldEdit } from './convert.ts';
import { cloneEffect, shiftEffect, validEffect } from './edit.ts';
import { checkSpeedLine, cloneSpeedLine, hasSpeed, shiftSpeedLine } from './speedline.ts';
import type { DraftItem, Highlight, MovieItem } from './types.ts';

/** One clip of a demo export: the highlight and the items it has (its rough cut raw, or its edit). */
export interface DemoPart {
  clip: Highlight;
  items: DraftItem[];
}

/** The demo range a clip exports as: first moment of its items to the last. A demo cannot skip
 *  time, so what lies between the items plays anyway (hasCuts says there is something). */
export interface DemoRange { start: number; end: number; hasCuts: boolean }

export function demoRangeOf(items: Pick<DraftItem, 'start' | 'end'>[]): DemoRange {
  const sorted = items.filter((p) => p.end > p.start).sort((a, b) => a.start - b.start);
  if (!sorted.length) return { start: 0, end: 0, hasCuts: false };
  const start = sorted[0].start;
  let end = sorted[0].end, hasCuts = false;
  for (const p of sorted.slice(1)) {
    if (p.start > end + 1e-3) hasCuts = true;
    end = Math.max(end, p.end);
  }
  return { start, end, hasCuts };
}

/** The raw items of a clip that has no edit. */
export function rawPart(h: Highlight): DemoPart {
  return { clip: h, items: [{ start: h.start, end: h.end, effects: [] }] };
}

/**
 * The parts a movie exports as demo files, in timeline order: neighbouring items of the same clip
 * go into one demo.
 */
export function demoParts(items: MovieItem[], clipOf: (clipId: string) => Highlight | null): DemoPart[] {
  const out: DemoPart[] = [];
  let lastClip: string | null = null;
  for (const it of items) {
    const h = clipOf(it.clipId);
    if (!h || !(it.end > it.start)) continue;
    const d: DraftItem = { start: it.start, end: it.end, effects: it.effects.map(cloneEffect), ...(it.speed ? { speed: cloneSpeedLine(it.speed) } : {}) };
    if (lastClip === it.clipId) out[out.length - 1].items.push(d);
    else out.push({ clip: h, items: [d] });
    lastClip = it.clipId;
  }
  return out;
}

export const SIDECAR_EXT = '.studio.json';
const SIDECAR_FORMAT = 'kill-zone-demo-studio/demo-sidecar';

type SidecarClip = Pick<Highlight, 'id' | 'kind' | 'badges' | 'slot' | 'playerName' | 'round' | 'liveRound' | 'kills' | 'start' | 'end'>;

/** What is written next to an exported demo. Every time in `clip` and `items` is a time of the NEW
 *  demo. Version 3 since 1.3: effects may be camera paths and field of view keys. Version 4 since
 *  1.4: an item has a speed line in place of speed effects. Version 5 since 1.5: a camera effect
 *  may be an orbit or a follow camera. Version 6 since 1.6: an item may have motion blur and
 *  focus effects. */
export interface DemoSidecar {
  format: typeof SIDECAR_FORMAT;
  version: 6;
  /** File name of the demo it was cut from. */
  sourceDemo: string;
  /** The range taken from the source demo (source times). */
  sourceRange: [number, number];
  /** Source time of the new demo's time 0 (new time = source time - offset). */
  offset: number;
  /** Time between the items that the demo cannot skip (it plays in the demo). */
  hasCuts: boolean;
  clip: SidecarClip;
  /** The clip's items on the movie timeline when it was exported. */
  items: DraftItem[];
  /** Effect types the clip has ("speed" for a speed line that changes the speed), for people
   *  reading the file. */
  effectsList: string[];
}

const shift = (t: number, by: number): number => Math.round((t - by) * 1000) / 1000;

export function makeSidecar(part: DemoPart, sourceDemo: string, range: DemoRange, offset: number): DemoSidecar {
  const h = part.clip;
  return {
    format: SIDECAR_FORMAT,
    version: 6,
    sourceDemo,
    sourceRange: [range.start, range.end],
    offset,
    hasCuts: range.hasCuts,
    clip: {
      id: h.id, kind: h.kind, badges: [...h.badges], slot: h.slot, playerName: h.playerName, round: h.round, liveRound: h.liveRound,
      kills: h.kills.map((k) => ({ ...k, time: shift(k.time, offset), tags: [...k.tags] })),
      start: shift(h.start, offset), end: shift(h.end, offset),
    },
    items: part.items.map((p) => ({
      start: shift(p.start, offset),
      end: shift(p.end, offset),
      effects: p.effects.map((e) => shiftEffect(e, -offset)),
      ...(p.speed ? { speed: shiftSpeedLine(p.speed, -offset) } : {}),
    })),
    effectsList: [...new Set(part.items.flatMap((p) => [...p.effects.map((e) => e.type as string), ...(hasSpeed(p.speed) ? ['speed'] : [])]))],
  };
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A sidecar read from JSON, or null when it is not one of ours or is damaged. Sidecars written by
 *  1.x (the edit on the highlight), by 1.2 (zooms, still free cameras) and by 1.3 (speed effects)
 *  come back in today's shape; one written by 1.4 or 1.5 is in it already. */
export function readSidecar(json: unknown): DemoSidecar | null {
  if (!json || typeof json !== 'object') return null;
  const s = json as Partial<Omit<DemoSidecar, 'version'>> & { version?: number; highlight?: SidecarClip & Partial<OldEdit> };
  if (s.format !== SIDECAR_FORMAT) return null;
  let clip: SidecarClip | undefined = s.clip;
  let items: DraftItem[] | undefined = s.items;
  if (s.version === 1 && s.highlight && typeof s.highlight === 'object') {
    clip = s.highlight;
    items = num(s.highlight.start) && num(s.highlight.end) ? draftOf(s.highlight, -Infinity, Infinity) : [];
  } else if ((s.version === 2 || s.version === 3) && Array.isArray(items)) {
    const old = s.version === 2;
    items = items.map((p) => (p && typeof p === 'object' && num(p.start) && num(p.end) ? (old ? upgradeItem(p) : speedToLine(p)) : p));
  } else if (s.version !== 4 && s.version !== 5 && s.version !== 6) return null;
  if (!clip || typeof clip !== 'object' || !Array.isArray(items)) return null;
  if (!num(clip.start) || !num(clip.end) || !(clip.end > clip.start) || !num(clip.slot) || !Array.isArray(clip.kills)) return null;
  return {
    format: SIDECAR_FORMAT,
    version: 6,
    sourceDemo: String(s.sourceDemo ?? ''),
    sourceRange: Array.isArray(s.sourceRange) && num(s.sourceRange[0]) && num(s.sourceRange[1]) ? [s.sourceRange[0], s.sourceRange[1]] : [clip.start, clip.end],
    offset: num(s.offset) ? s.offset : 0,
    hasCuts: !!s.hasCuts,
    clip,
    items,
    effectsList: Array.isArray(s.effectsList) ? s.effectsList.map(String) : [],
  };
}

/** The clip a sidecar describes, in the opened demo's times, clamped to [min, max]. It comes back
 *  as a manual highlight (so it is saved with the demo) that keeps its badges, with its items. */
export function partFromSidecar(s: DemoSidecar, min: number, max: number): DemoPart {
  const h = s.clip;
  const clamp = (t: number): number => Math.max(min, Math.min(max, t));
  const start = clamp(h.start), end = Math.max(clamp(h.end), start + 0.05);
  const clip: Highlight = {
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
    coverage: 1,
  };
  const items: DraftItem[] = [];
  for (const p of s.items) {
    if (!p || !num(p.start) || !num(p.end)) continue;
    const a = clamp(p.start), b = clamp(p.end);
    if (!(b - a >= 0.05)) continue;
    const speed = checkSpeedLine(p.speed);
    items.push({ start: a, end: b, effects: (Array.isArray(p.effects) ? p.effects : []).filter(validEffect).map(cloneEffect), ...(speed ? { speed } : {}) });
  }
  return { clip, items: items.length ? items : [{ start, end, effects: [] }] };
}

/** "02 rook round 4 3K" for the second demo of a movie exported as demos. */
export function numberedName(i: number, count: number, name: string): string {
  return `${String(i + 1).padStart(count >= 100 ? 3 : 2, '0')} ${name}`;
}
