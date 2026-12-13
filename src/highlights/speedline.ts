// Edits of an item's speed line as plain data changes: points (add, move, set, remove), a ready
// slow stretch, dividing the line at a split, and the rule that keeps an item's length.
// The line itself (the speed at a demo time, the two clocks) is src/clips/speed.ts.
// Pure functions (no DOM), so the tests run them in Node.
import { clampSpeed, outputLength, SPEED_MAX, SPEED_MIN, speedAt, usablePoints } from '../clips/speed.ts';
import type { SpeedLine, SpeedPoint } from './types.ts';

/** A playhead this close to a point (demo seconds) is on it. */
export const POINT_REACH = 0.01;
/** The handles a new point starts with (demo seconds on each side). */
export const DEFAULT_EASE = 0.1;
/** "Slow range": the range plays at this share of the speed it had, easing over SLOW_EASE demo
 *  seconds at each end. */
export const SLOW_FACTOR = 0.5;
export const SLOW_EASE = 0.15;

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

let idSeq = 0;
function pointId(): string {
  idSeq = (idSeq + 1) % 1e6;
  return `sp-${Date.now().toString(36)}${idSeq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** A speed as the user sets it: inside the range, two decimals. */
export function roundSpeed(s: number): number {
  return Math.round(clampSpeed(s) * 100) / 100;
}

export function emptyLine(): SpeedLine {
  return { points: [], keepLength: false };
}

/** A copy of a line that shares nothing with it. */
export function cloneSpeedLine(line: SpeedLine): SpeedLine {
  return { points: line.points.map((p) => ({ ...p })), keepLength: !!line.keepLength };
}

/**
 * A line read from saved data: the points that can be used, in time order. Undefined when there
 * is nothing worth keeping (no points and the length is not kept).
 */
export function checkSpeedLine(raw: unknown): SpeedLine | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Partial<SpeedLine>;
  const seen = new Set<string>();
  const points = usablePoints({ points: Array.isArray(v.points) ? v.points : [], keepLength: false })
    .filter((p) => {
      if (!p.id || seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  const keep = v.keepLength === true;
  return points.length || keep ? { points, keepLength: keep } : undefined;
}

/** The line has something to say: a point away from normal speed. */
export function hasSpeed(line: SpeedLine | null | undefined): boolean {
  return !!line && line.points.some((p) => p.speed !== 1);
}

/** A copy of a line moved in time by `by` seconds. */
export function shiftSpeedLine(line: SpeedLine, by: number): SpeedLine {
  return { points: line.points.map((p) => ({ ...p, time: round3(p.time + by) })), keepLength: !!line.keepLength };
}

/** The point of a line at demo time t (within POINT_REACH), the nearest when two are that close. */
export function pointAt(line: SpeedLine, t: number): SpeedPoint | null {
  let best: SpeedPoint | null = null;
  for (const p of line.points) {
    const d = Math.abs(p.time - t);
    if (d < POINT_REACH && (!best || d < Math.abs(best.time - t))) best = p;
  }
  return best;
}

/**
 * Put a point at demo time t, after the points that are already at that time. Without `speed` it
 * gets the speed the line has there, so the line stays as it was until the point is moved.
 */
export function addPoint(line: SpeedLine, t: number, speed?: number): SpeedPoint {
  const time = round3(t);
  const p: SpeedPoint = {
    id: pointId(), time, speed: speed === undefined ? round3(speedAt(line, time)) : roundSpeed(speed),
    easeIn: DEFAULT_EASE, easeOut: DEFAULT_EASE,
  };
  let i = line.points.length;
  while (i > 0 && line.points[i - 1].time > time) i--;
  line.points.splice(i, 0, p);
  return p;
}

/**
 * Move a point to demo time t. It stops at its neighbours (on a neighbour the two make a hard
 * change) and stays inside [min, max]. Returns whether it moved.
 */
export function movePoint(line: SpeedLine, id: string, t: number, min: number, max: number): boolean {
  const i = line.points.findIndex((p) => p.id === id);
  if (i < 0 || !finite(t)) return false;
  const lo = Math.max(min, i > 0 ? line.points[i - 1].time : -Infinity);
  const hi = Math.min(max, i + 1 < line.points.length ? line.points[i + 1].time : Infinity);
  if (hi < lo) return false;
  const to = round3(Math.min(hi, Math.max(lo, t)));
  if (to === line.points[i].time) return false;
  line.points[i].time = to;
  return true;
}

/** Set a point's speed (inside the range, two decimals). Returns whether it changed. */
export function setPointSpeed(line: SpeedLine, id: string, speed: number): boolean {
  const p = line.points.find((x) => x.id === id);
  if (!p || !finite(speed)) return false;
  const to = roundSpeed(speed);
  if (to === p.speed) return false;
  p.speed = to;
  return true;
}

/** The longest a handle of a point can be: as far as the neighbour on that side (0 without one). */
export function easeRoom(line: SpeedLine, id: string, side: 'in' | 'out'): number {
  const i = line.points.findIndex((p) => p.id === id);
  const other = i < 0 ? undefined : line.points[side === 'in' ? i - 1 : i + 1];
  return other ? Math.abs(other.time - line.points[i].time) : 0;
}

/** Set one handle of a point: the demo seconds its ease takes on that side, as far as the
 *  neighbour at most. Returns whether it changed. */
export function setPointEase(line: SpeedLine, id: string, side: 'in' | 'out', seconds: number): boolean {
  const p = line.points.find((x) => x.id === id);
  if (!p || !finite(seconds)) return false;
  const to = round3(Math.min(easeRoom(line, id, side), Math.max(0, seconds)));
  const key = side === 'in' ? 'easeIn' : 'easeOut';
  if (to === p[key]) return false;
  p[key] = to;
  return true;
}

export function removePoint(line: SpeedLine, id: string): boolean {
  const n = line.points.length;
  line.points = line.points.filter((p) => p.id !== id);
  return line.points.length !== n;
}

/** Multiply the speed of some points by `factor` (each kept inside the range, two decimals). */
export function scalePoints(line: SpeedLine, ids: readonly string[], factor: number): boolean {
  let changed = false;
  for (const p of line.points) {
    if (!ids.includes(p.id)) continue;
    const to = roundSpeed(p.speed * factor);
    if (to !== p.speed) { p.speed = to; changed = true; }
  }
  return changed;
}

/**
 * Make [start, end] a slow stretch: the speed eases from what it is at `start` down to `factor`
 * times the slower of the two ends, holds, and eases back to what it is at `end`. Points that were
 * inside the range go. Returns the points of the stretch (four, three when the eases meet in the
 * middle).
 */
export function slowStretch(line: SpeedLine, start: number, end: number, factor = SLOW_FACTOR, ease = SLOW_EASE): SpeedPoint[] {
  const a = round3(Math.min(start, end)), b = round3(Math.max(start, end));
  const before = speedAt(line, a - 1e-6), after = speedAt(line, b);
  const slow = roundSpeed(Math.min(before, after) * factor);
  const e = Math.min(Math.max(0, ease), (b - a) / 2);
  line.points = line.points.filter((p) => p.time < a || p.time > b);
  const half = round3(e / 2);
  const point = (time: number, speed: number, easeIn: number, easeOut: number): SpeedPoint => (
    { id: pointId(), time: round3(time), speed, easeIn, easeOut });
  const made = [point(a, round3(before), DEFAULT_EASE, half)];
  if (b - a - 2 * e > 1e-3) made.push(point(a + e, slow, half, DEFAULT_EASE), point(b - e, slow, DEFAULT_EASE, half));
  else made.push(point((a + b) / 2, slow, half, half));
  made.push(point(b, round3(after), half, DEFAULT_EASE));
  let i = 0;
  while (i < line.points.length && line.points[i].time < a) i++;
  line.points.splice(i, 0, ...made);
  return made;
}

/**
 * Divide a line at demo time `at` (an item is split there): the first half keeps the points
 * before the cut and the first one at or after it, the second half the last one at or before it
 * and the points after. The point across the cut is what shapes the stretch that is cut, so each
 * half plays its part exactly as the whole line did. The second half's points get new ids.
 */
export function splitSpeedLine(line: SpeedLine, at: number): [SpeedLine, SpeedLine] {
  const pts = line.points;
  let n = 0;
  while (n < pts.length && pts[n].time < at) n++;
  let m = pts.length;
  while (m > 0 && pts[m - 1].time > at) m--;
  const first = pts.slice(0, Math.min(pts.length, n + 1)).map((p) => ({ ...p }));
  const second = pts.slice(Math.max(0, m - 1)).map((p) => ({ ...p, id: pointId() }));
  return [{ points: first, keepLength: !!line.keepLength }, { points: second, keepLength: !!line.keepLength }];
}

/**
 * The rule behind "keep the clip's length". After an edit of the line, the item should still take
 * `length` seconds of video over its demo range [start, end]. The points in `fixed` are the ones
 * being edited and stay as they are; the speed of every other point is multiplied by one common
 * factor, each kept inside 0.1 .. 4, and the factor is the one that gives the length back.
 *
 * Returns false when no factor can: there is no other point, the others have no say inside the
 * item, or they reach the limits first. Then they go as far as they can (to the limit that comes
 * closest) and the item's length is what is left.
 */
export function keepLength(line: SpeedLine, start: number, end: number, length: number, fixed: ReadonlySet<string>): boolean {
  const close = (len: number): boolean => Math.abs(len - length) <= 1e-6;
  if (close(outputLength(line, start, end))) return true;
  const free = line.points.filter((p) => !fixed.has(p.id));
  if (!free.length || !(length > 0)) return false;
  const base = free.map((p) => p.speed);
  const set = (k: number, digits: number): number => {
    const unit = 10 ** digits;
    free.forEach((p, i) => { p.speed = Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, base[i] * k)) * unit) / unit; });
    return outputLength(line, start, end);
  };
  // a larger factor is a faster item: the length falls as the factor grows
  let lo = SPEED_MIN / SPEED_MAX, hi = SPEED_MAX / SPEED_MIN;
  const longest = set(lo, 9), shortest = set(hi, 9);
  if (Math.abs(longest - shortest) < 1e-9) {
    free.forEach((p, i) => { p.speed = base[i]; });
    return false;
  }
  if (length >= longest || length <= shortest) {
    const len = set(length >= longest ? lo : hi, 5);
    return close(len);
  }
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(lo * hi);
    if (set(mid, 9) > length) lo = mid; else hi = mid;
  }
  set(Math.sqrt(lo * hi), 5);
  return true;
}

/** "Normal speed", "0.5x", "4 points, 0.25x to 1x" */
export function speedSummary(line: SpeedLine | null | undefined, fmt: (speed: number) => string): string {
  const pts = line?.points ?? [];
  if (!pts.length) return 'Normal speed';
  const low = Math.min(...pts.map((p) => p.speed)), high = Math.max(...pts.map((p) => p.speed));
  const count = `${pts.length} point${pts.length === 1 ? '' : 's'}`;
  if (low === high) return low === 1 ? `Normal speed, ${count}` : `${fmt(low)}, ${count}`;
  return `${count}, ${fmt(low)} to ${fmt(high)}`;
}
