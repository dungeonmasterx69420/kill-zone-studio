// The speed line of a movie item: how fast the demo plays at each of its moments, and the two
// clocks that follow from it (demo time <-> seconds of video).
//
// A line is a list of points, each a demo time and a speed (demo seconds per second of video).
// The item plays at the first point's speed before it and at the last point's after it; a line
// without points is normal speed. Between two neighbours the speed goes from one to the other:
// it eases out of the first over that point's easeOut seconds, runs straight, and eases into the
// second over that point's easeIn seconds (the rate of change rises from nothing, holds, and
// falls back to nothing). Handles of 0 give a straight ramp; when the two do not fit between the
// points they are shortened together. Two points at the same time are a hard change. The speed
// never leaves the range between the two points, so it stays inside 0.1 .. 4.
//
// For the clocks the line is cut into short straight pieces (speedKnots): on a straight piece the
// speed is linear in demo time, so the seconds of video it takes are a logarithm and the way back
// is an exponential. Both directions are exact for those pieces, continuous and never run
// backwards. The planner (./plan.ts), the preview and the export all use these same pieces.
//
// Pure functions of the line (no clock, no state, no DOM): the tests run them in Node.
import type { SpeedLine, SpeedPoint } from '../highlights/types.ts';

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 4;

/** An ease is cut into one straight piece per this many demo seconds, at least EASE_MIN_STEPS and
 *  at most EASE_MAX_STEPS. */
const EASE_STEP_LENGTH = 0.004;
const EASE_MIN_STEPS = 8;
const EASE_MAX_STEPS = 96;

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** A speed inside the allowed range; anything that is not a speed is normal speed. */
export function clampSpeed(s: unknown): number {
  if (!finite(s) || s <= 0) return 1;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, s));
}

/** The points of a line that can be used, in time order (points at the same time keep the order
 *  of the list), speeds inside the range and handles not negative. The line is not changed. */
export function usablePoints(line: SpeedLine | null | undefined): SpeedPoint[] {
  const list = Array.isArray(line?.points) ? line.points : [];
  const out: SpeedPoint[] = [];
  for (const p of list) {
    if (!p || typeof p !== 'object' || !finite(p.time)) continue;
    out.push({
      id: String(p.id), time: p.time, speed: clampSpeed(p.speed),
      easeIn: finite(p.easeIn) && p.easeIn > 0 ? p.easeIn : 0,
      easeOut: finite(p.easeOut) && p.easeOut > 0 ? p.easeOut : 0,
    });
  }
  // Array.prototype.sort is stable: a hard change keeps its two points in order
  return out.sort((a, b) => a.time - b.time);
}

/** The line changes nothing: every point is at normal speed (or there are none). */
export function isNormalSpeed(line: SpeedLine | null | undefined): boolean {
  return usablePoints(line).every((p) => p.speed === 1);
}

/** The handles in use between two neighbours: a's easeOut and b's easeIn, shortened together when
 *  they do not fit between the two points. */
export function easesBetween(a: SpeedPoint, b: SpeedPoint): { out: number; in: number } {
  const gap = b.time - a.time;
  if (!(gap > 0)) return { out: 0, in: 0 };
  let out = Math.max(0, a.easeOut), into = Math.max(0, b.easeIn);
  const sum = out + into;
  if (sum > gap) { out *= gap / sum; into *= gap / sum; }
  return { out, in: into };
}

/** The speed at demo time t between two neighbours a and b (a.time <= t <= b.time). */
function speedBetween(a: SpeedPoint, b: SpeedPoint, t: number): number {
  const gap = b.time - a.time;
  if (!(gap > 0) || a.speed === b.speed) return b.speed;
  const e = easesBetween(a, b);
  // the steepest the speed changes: on the straight part between the two eases
  const slope = (b.speed - a.speed) / (gap - (e.out + e.in) / 2);
  const x = t - a.time;
  if (x < e.out) return a.speed + (slope * x * x) / (2 * e.out);
  if (x > gap - e.in) return b.speed - (slope * (gap - x) * (gap - x)) / (2 * e.in);
  return a.speed + slope * (x - e.out / 2);
}

/** The speed of a line at demo time t (at a hard change: the speed after it). */
export function speedAt(line: SpeedLine | null | undefined, t: number): number {
  const pts = usablePoints(line);
  if (!pts.length) return 1;
  if (t < pts[0].time) return pts[0].speed;
  let i = pts.length - 1;
  while (i > 0 && pts[i].time > t) i--;
  if (i === pts.length - 1) return pts[i].speed;
  return speedBetween(pts[i], pts[i + 1], t);
}

/** A corner of the line as straight pieces. */
export interface SpeedKnot { time: number; speed: number }

/**
 * The line as straight pieces: the speed at each knot, straight from one knot to the next, flat
 * before the first and after the last. Eases are cut into short pieces; a hard change is two
 * knots at one time. No points: no knots (normal speed).
 */
export function speedKnots(line: SpeedLine | null | undefined): SpeedKnot[] {
  const pts = usablePoints(line);
  const out: SpeedKnot[] = [];
  const steps = (len: number): number => Math.min(EASE_MAX_STEPS, Math.max(EASE_MIN_STEPS, Math.ceil(len / EASE_STEP_LENGTH)));
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    out.push({ time: a.time, speed: a.speed });
    if (!b) break;
    const gap = b.time - a.time;
    if (!(gap > 0) || a.speed === b.speed) continue;
    const e = easesBetween(a, b);
    if (e.out > 1e-9) {
      const n = steps(e.out);
      for (let j = 1; j <= n; j++) {
        const t = a.time + (e.out * j) / n;
        out.push({ time: t, speed: speedBetween(a, b, t) });
      }
    }
    if (e.in > 1e-9) {
      const n = steps(e.in);
      const from = b.time - e.in;
      // the straight part ends where the ease in begins
      if (from - a.time - e.out > 1e-9) out.push({ time: from, speed: speedBetween(a, b, from) });
      for (let j = 1; j < n; j++) {
        const t = from + (e.in * j) / n;
        out.push({ time: t, speed: speedBetween(a, b, t) });
      }
    }
  }
  return out;
}

/**
 * One stretch of an item where the speed is straight in demo time, from `speed` at its start to
 * `speedEnd` at its end (the same number on a flat stretch). Out times are seconds of video from
 * the start of the item.
 */
export interface SpeedSegment {
  outStart: number;
  outEnd: number;
  demoStart: number;
  demoEnd: number;
  /** demo seconds per second of video at demoStart */
  speed: number;
  /** and at demoEnd */
  speedEnd: number;
}

/** Seconds of video a stretch of `len` demo seconds takes while the speed goes straight from v0 to v1. */
function stretchOut(len: number, v0: number, v1: number): number {
  const d = v1 - v0;
  if (Math.abs(d) < 1e-12) return len / v0;
  return (len * Math.log1p(d / v0)) / d;
}

/** Seconds of video from the start of a segment to demo time `demo` inside it. */
export function segmentOutAt(s: SpeedSegment, demo: number): number {
  const len = s.demoEnd - s.demoStart;
  const x = Math.min(len, Math.max(0, demo - s.demoStart));
  const d = s.speedEnd - s.speed;
  const o = Math.abs(d) < 1e-12 ? x / s.speed : (len * Math.log1p((d * x) / (len * s.speed))) / d;
  return Math.min(s.outEnd - s.outStart, Math.max(0, o));
}

/** Demo time `o` seconds of video after the start of a segment. */
export function segmentDemoAt(s: SpeedSegment, o: number): number {
  const len = s.demoEnd - s.demoStart;
  const d = s.speedEnd - s.speed;
  const x = Math.abs(d) < 1e-12 ? o * s.speed : (s.speed * len * Math.expm1((d * o) / len)) / d;
  return s.demoStart + Math.min(len, Math.max(0, x));
}

/** The speed `o` seconds of video after the start of a segment. */
export function segmentSpeedAt(s: SpeedSegment, o: number): number {
  const d = s.speedEnd - s.speed;
  if (Math.abs(d) < 1e-12) return s.speed;
  const v = s.speed * Math.exp((d * o) / (s.demoEnd - s.demoStart));
  return Math.min(Math.max(s.speed, s.speedEnd), Math.max(Math.min(s.speed, s.speedEnd), v));
}

/**
 * The stretches of the demo range [start, end] played with `line`, in order and without gaps;
 * out times start at 0. Neighbouring flat stretches of one speed are one stretch.
 */
export function speedSegments(line: SpeedLine | null | undefined, start: number, end: number): SpeedSegment[] {
  if (!finite(start) || !finite(end) || !(end > start)) return [];
  const knots = speedKnots(line);
  // the corners inside the range, with the speed on both sides of each
  const cuts: { a: number; b: number; v0: number; v1: number }[] = [];
  const add = (a: number, b: number, v0: number, v1: number): void => {
    if (b - a < 1e-9) return;
    const last = cuts[cuts.length - 1];
    const flat = Math.abs(v1 - v0) < 1e-12;
    if (last && flat && Math.abs(last.v1 - last.v0) < 1e-12 && Math.abs(last.v0 - v0) < 1e-12) { last.b = b; return; }
    cuts.push({ a, b, v0, v1: flat ? v0 : v1 });
  };
  if (!knots.length) add(start, end, 1, 1);
  else {
    const first = knots[0], last = knots[knots.length - 1];
    if (start < first.time) add(start, Math.min(end, first.time), first.speed, first.speed);
    for (let i = 0; i + 1 < knots.length; i++) {
      const k0 = knots[i], k1 = knots[i + 1];
      const len = k1.time - k0.time;
      const a = Math.max(start, k0.time), b = Math.min(end, k1.time);
      if (!(len > 0) || b <= a) continue;
      const at = (t: number): number => k0.speed + ((k1.speed - k0.speed) * (t - k0.time)) / len;
      add(a, b, a === k0.time ? k0.speed : at(a), b === k1.time ? k1.speed : at(b));
    }
    if (end > last.time) add(Math.max(start, last.time), end, last.speed, last.speed);
  }
  // what tiny gaps were left out: stretch the pieces over the whole range
  const segs: SpeedSegment[] = [];
  let out = 0;
  cuts.forEach((c, i) => {
    const a = i === 0 ? start : segs[i - 1].demoEnd;
    const b = i === cuts.length - 1 ? end : c.b;
    const dur = stretchOut(b - a, c.v0, c.v1);
    segs.push({ outStart: out, outEnd: out + dur, demoStart: a, demoEnd: b, speed: c.v0, speedEnd: c.v1 });
    out += dur;
  });
  return segs;
}

/** The segment holding `local` seconds of video (segments are in order and without gaps). */
export function segmentAtOut(segs: SpeedSegment[], local: number): SpeedSegment {
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].outStart <= local) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo];
}

/** The segment holding demo time `demo`. */
export function segmentAtDemo(segs: SpeedSegment[], demo: number): SpeedSegment {
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].demoStart <= demo) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo];
}

/** Seconds of video -> demo time; `fallback` when there are no segments. */
export function demoAtSegments(segs: SpeedSegment[], local: number, fallback: number): number {
  if (segs.length === 0) return fallback;
  const first = segs[0], last = segs[segs.length - 1];
  if (local <= first.outStart) return first.demoStart;
  if (local >= last.outEnd) return last.demoEnd;
  const s = segmentAtOut(segs, local);
  return segmentDemoAt(s, local - s.outStart);
}

/** Demo time -> seconds of video (clamped to the segments). */
export function outAtSegments(segs: SpeedSegment[], demo: number): number {
  if (segs.length === 0) return 0;
  const last = segs[segs.length - 1];
  if (demo <= segs[0].demoStart) return 0;
  if (demo >= last.demoEnd) return last.outEnd;
  const s = segmentAtDemo(segs, demo);
  return s.outStart + segmentOutAt(s, demo);
}

/** Seconds of video the demo range [start, end] takes with `line`. */
export function outputLength(line: SpeedLine | null | undefined, start: number, end: number): number {
  const segs = speedSegments(line, start, end);
  return segs.length ? segs[segs.length - 1].outEnd : 0;
}
