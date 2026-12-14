// The speed line of a movie item: the line itself and its two clocks (src/clips/speed.ts), its
// edits and the rule that keeps an item's length (src/highlights/speedline.ts), what a split and a
// trim do to it (src/highlights/edit.ts), and speed effects saved before 1.4 turned into lines
// (src/highlights/convert.ts, src/highlights/store.ts).   node test/speed-line.test.ts
import assert from 'node:assert/strict';
import { planJob } from '../src/clips/plan.ts';
import {
  demoAtSegments, easesBetween, isNormalSpeed, outAtSegments, outputLength, SPEED_MAX, SPEED_MIN, speedAt, speedKnots, speedSegments,
} from '../src/clips/speed.ts';
import { convertOldRecord, hasOldSpeed, speedLineOf, speedToLine, type OldSavedHighlights, type OldSpeedEffect } from '../src/highlights/convert.ts';
import { addClip, emptyMovie, isEditedItem, jobForItems, splitItem, trimItem } from '../src/highlights/edit.ts';
import {
  addPoint, checkSpeedLine, cloneSpeedLine, DEFAULT_EASE, easeRoom, hasSpeed, keepLength, movePoint, pointAt, removePoint, scalePoints,
  setPointEase, setPointSpeed, shiftSpeedLine, slowStretch, speedSummary, splitSpeedLine,
} from '../src/highlights/speedline.ts';
import { backupDbFor, checkProject, needsUpgrade } from '../src/highlights/store.ts';
import { DEFAULT_OUTPUT, type Highlight, type RenderClip, type SpeedLine, type SpeedPoint } from '../src/highlights/types.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`); }
}
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a} (diff ${a - b})`);

const pt = (time: number, speed: number, easeIn = 0, easeOut = 0, id = `p${time}/${speed}`): SpeedPoint => ({ id, time, speed, easeIn, easeOut });
const line = (...points: SpeedPoint[]): SpeedLine => ({ points, keepLength: false });
/** Normal speed, a ramp of `ramp` seconds down to `s`, `s` until `ramp` before `end`, and back. */
const slow = (start: number, end: number, s: number, ramp: number, ease = 0): SpeedLine => line(
  pt(start, 1, 0, ease), pt(start + ramp, s, ease, 0), pt(end - ramp, s, 0, ease), pt(end, 1, ease, 0));

function hl(over: Partial<Highlight> = {}): Highlight {
  return {
    id: 'auto:3:5:multi:100.00', kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 5, liveRound: 4,
    kills: [{ time: 100, victim: 7, weapon: 'ak47', headshot: true, tags: ['headshot'] }, { time: 104, victim: 8, weapon: 'ak47', headshot: false, tags: [] }],
    autoStart: 97, autoEnd: 106, start: 97, end: 106, coverage: 1, ...over,
  };
}

/** Seconds on screen of [from, to] by adding up 1 / speed in tiny steps: what the clocks must give. */
function addedUp(l: SpeedLine, from: number, to: number, steps = 200000): number {
  let out = 0;
  const h = (to - from) / steps;
  for (let i = 0; i < steps; i++) out += h / speedAt(l, from + (i + 0.5) * h);
  return out;
}

// ------------------------------------------------------------------ the line

test('the line: flat before the first point and after the last, normal speed without points', () => {
  assert.equal(speedAt(null, 5), 1);
  assert.equal(speedAt(line(), 5), 1);
  const one = line(pt(104, 0.5));
  for (const t of [0, 104, 200]) assert.equal(speedAt(one, t), 0.5);
  const two = line(pt(102, 2), pt(104, 0.5));
  assert.equal(speedAt(two, 90), 2);
  assert.equal(speedAt(two, 102), 2);
  near(speedAt(two, 103), 1.25, 1e-12, 'handles of 0: a straight ramp');
  assert.equal(speedAt(two, 104), 0.5);
  assert.equal(speedAt(two, 300), 0.5);
  assert.equal(isNormalSpeed(line()), true);
  assert.equal(isNormalSpeed(line(pt(1, 1), pt(2, 1))), true);
  assert.equal(isNormalSpeed(one), false);
});

test('the line: a hard change is two points at one time, and the speed after it counts there', () => {
  const l = line(pt(104, 1), pt(104, 0.25), pt(106, 0.25), pt(106, 1));
  assert.equal(speedAt(l, 103.999), 1);
  assert.equal(speedAt(l, 104), 0.25);
  assert.equal(speedAt(l, 105.999), 0.25);
  assert.equal(speedAt(l, 106), 1);
  near(outputLength(l, 100, 110), 4 + 2 / 0.25 + 4, 1e-12);
});

test('easing: the speed leaves a point and arrives at the next without a jerk, never past either', () => {
  // 1x at 100, 0.25x at 102: ease out over 0.5 s, straight, ease in over 0.8 s
  const a = pt(100, 1, 0, 0.5), b = pt(102, 0.25, 0.8, 0);
  const l = line(a, b);
  assert.deepEqual(easesBetween(a, b), { out: 0.5, in: 0.8 });
  let prev = 1;
  for (let t = 100; t <= 102.0001; t += 0.001) {
    const v = speedAt(l, t);
    assert.ok(v <= prev + 1e-12, `falling all the way (${t})`);
    assert.ok(v >= 0.25 - 1e-12 && v <= 1 + 1e-12, 'between the two speeds');
    prev = v;
  }
  const slopeAt = (t: number): number => (speedAt(l, t + 1e-5) - speedAt(l, t - 1e-5)) / 2e-5;
  near(slopeAt(100.00001), 0, 1e-3, 'at rest at the first point');
  near(slopeAt(101.99999), 0, 1e-3, 'at rest at the second point');
  // steepest and straight between the two eases: the same slope everywhere there
  const steep = (0.25 - 1) / (2 - (0.5 + 0.8) / 2);
  for (const t of [100.6, 100.8, 101.1]) near(slopeAt(t), steep, 1e-6, `straight part at ${t}`);
  // the slope has no jump where an ease meets the straight part
  near(slopeAt(100.5 - 1e-4), slopeAt(100.5 + 1e-4), 1e-3);
  near(slopeAt(101.2 - 1e-4), slopeAt(101.2 + 1e-4), 1e-3);
  // half way through the ease out the speed has changed a quarter of what the ease changes
  near(1 - speedAt(l, 100.25), (1 - speedAt(l, 100.5)) / 4, 1e-12);
});

test('easing: longer handles ease longer; handles that do not fit are shortened together', () => {
  const at = (easeOut: number, easeIn: number, t: number): number => speedAt(line(pt(100, 1, 0, easeOut), pt(101, 0.5, easeIn, 0)), t);
  // a longer ease out stays near the first point's speed for longer
  assert.ok(at(0.6, 0, 100.2) > at(0.2, 0, 100.2) && at(0.2, 0, 100.2) > at(0, 0, 100.2));
  // and a longer ease in gets near the second point's speed sooner
  assert.ok(at(0, 0.6, 100.8) < at(0, 0.2, 100.8) && at(0, 0.2, 100.8) < at(0, 0, 100.8));
  // 0.9 + 0.6 do not fit in one second: both shortened by the same share, meeting at 100.6
  const fitted = easesBetween(pt(100, 1, 0, 0.9), pt(101, 0.5, 0.6, 0));
  near(fitted.out, 0.6, 1e-12);
  near(fitted.in, 0.4, 1e-12);
  // two full handles are one smooth S through the middle
  near(at(5, 5, 100.5), 0.75, 1e-12);
  near(at(5, 5, 100.25), 1 - 0.5 * 0.125, 1e-12);
  // handles do nothing between two points of one speed
  assert.equal(speedAt(line(pt(100, 0.5, 0.3, 0.3), pt(101, 0.5, 0.3, 0.3)), 100.5), 0.5);
});

test('knots: the line as straight pieces, close to the eased line everywhere', () => {
  assert.deepEqual(speedKnots(line()), []);
  assert.deepEqual(speedKnots(line(pt(100, 1), pt(101, 0.5))), [{ time: 100, speed: 1 }, { time: 101, speed: 0.5 }], 'a straight ramp needs no more');
  const l = line(pt(100, 1, 0, 0.5), pt(102, 0.25, 0.8, 0), pt(102, 2), pt(103, 2, 0, 0.1), pt(103.4, 0.1, 0.1, 0));
  const knots = speedKnots(l);
  for (let i = 1; i < knots.length; i++) assert.ok(knots[i].time >= knots[i - 1].time, 'in time order');
  for (const k of knots) if (k.time !== 102) near(k.speed, speedAt(l, k.time), 1e-12, `knot at ${k.time}`);
  // between knots the straight piece is never far from the curve
  for (let i = 0; i + 1 < knots.length; i++) {
    const a = knots[i], b = knots[i + 1];
    if (!(b.time > a.time)) continue;
    const mid = (a.time + b.time) / 2;
    near((a.speed + b.speed) / 2, speedAt(l, mid), 2e-3, `between ${a.time} and ${b.time}`);
  }
});

// ------------------------------------------------------------------ the two clocks

test('clocks: seconds on screen are the demo seconds over the speed, added up', () => {
  const l = line(pt(100, 1, 0, 0.5), pt(102, 0.25, 0.8, 0.2), pt(104, 0.25, 0, 0.3), pt(104.6, 3, 0.3, 0), pt(107, 3), pt(107, 0.5));
  for (const [from, to] of [[98, 110], [100.3, 101.7], [103.9, 104.7], [106, 108], [90, 99]]) {
    near(outputLength(l, from, to), addedUp(l, from, to), 1e-4, `[${from}, ${to}]`);
  }
  // parts add up to the whole
  near(outputLength(l, 98, 101.234) + outputLength(l, 101.234, 104.25) + outputLength(l, 104.25, 110), outputLength(l, 98, 110), 1e-9);
});

test('clocks: demo time <-> seconds on screen is exact both ways and never runs backwards', () => {
  const l = line(pt(100, 1, 0, 0.5), pt(102, 0.25, 0.8, 0.2), pt(104, 0.25, 0, 0.3), pt(104.6, 3, 0.3, 0), pt(107, 3), pt(107, 0.1), pt(108, 4, 0.5, 0));
  const segs = speedSegments(l, 99, 110);
  near(segs[0].outStart, 0, 0);
  for (let i = 1; i < segs.length; i++) {
    assert.equal(segs[i].outStart, segs[i - 1].outEnd, 'no gaps on screen');
    assert.equal(segs[i].demoStart, segs[i - 1].demoEnd, 'no gaps in the demo');
  }
  near(segs[0].demoStart, 99, 0);
  near(segs[segs.length - 1].demoEnd, 110, 0);
  const total = segs[segs.length - 1].outEnd;
  let prev = -Infinity;
  for (let i = 0; i <= 20000; i++) {
    const out = (total * i) / 20000;
    const demo = demoAtSegments(segs, out, 99);
    assert.ok(demo >= prev, `never backwards (${out})`);
    prev = demo;
    near(outAtSegments(segs, demo), out, 1e-9, `there and back at ${out}`);
  }
  for (let d = 99; d <= 110; d += 0.0137) near(demoAtSegments(segs, outAtSegments(segs, d), 99), d, 1e-9, `back and there at ${d}`);
  // clamped at both ends
  assert.equal(demoAtSegments(segs, -5, 99), 99);
  assert.equal(demoAtSegments(segs, total + 5, 99), 110);
  assert.equal(outAtSegments(segs, 50), 0);
  assert.equal(outAtSegments(segs, 500), total);
  assert.deepEqual(speedSegments(l, 105, 105), []);
  assert.deepEqual(speedSegments(l, NaN, 105), []);
});

test('the plan: every frame is one demo time, and slow motion is more frames of the same demo', () => {
  const clip: RenderClip = {
    id: 'c', highlightId: 'h', slot: 1, demoStart: 100, demoEnd: 110, killTimes: [105], effects: [],
    speed: slow(103, 107, 0.25, 0.5, 0.25), transitionIn: { type: 'cut', duration: 0 },
  };
  const plan = planJob({ name: 'x', demoPath: 'x.dem', clips: [clip], output: { width: 1280, height: 720, fps: 60, crf: 18 } });
  near(plan.duration, outputLength(clip.speed, 100, 110), 1e-12);
  const frames = Math.round(plan.duration * 60);
  const demo: number[] = [];
  for (let n = 0; n < frames; n++) {
    const spec = plan.at(n / 60);
    assert.equal(spec.layers.length, 1, 'one picture per frame, nothing mixed');
    demo.push(spec.layers[0].demoTime);
    near(spec.layers[0].speed, speedAt(clip.speed, spec.layers[0].demoTime), 2e-3, `the speed of frame ${n}`);
  }
  for (let n = 1; n < frames; n++) assert.ok(demo[n] > demo[n - 1], `frame ${n} is later in the demo than the one before`);
  // at normal speed a frame is 1/60 s of the demo; in the slow stretch a quarter of that
  near(demo[61] - demo[60], 1 / 60, 1e-9);
  const inSlow = demo.findIndex((d) => d > 104);
  near(demo[inSlow + 1] - demo[inSlow], 0.25 / 60, 1e-9);
  // the 3 demo seconds of the flat slow stretch take 12 s: 720 frames
  assert.equal(demo.filter((d) => d >= 103.5 && d < 106.5).length, 720);
  near(plan.pieces[0].killOut[0], plan.outAt(0, 105), 1e-12);
});

// ------------------------------------------------------------------ editing the points

test('points: a new point takes the speed the line has, so nothing changes until it moves', () => {
  const l = slow(103, 107, 0.25, 0.5, 0.2);
  const before = outputLength(l, 100, 110);
  const flat = addPoint(l, 105);
  assert.deepEqual([flat.time, flat.speed, flat.easeIn, flat.easeOut], [105, 0.25, DEFAULT_EASE, DEFAULT_EASE]);
  assert.deepEqual(l.points.map((p) => p.time), [103, 103.5, 105, 106.5, 107], 'kept in time order');
  near(outputLength(l, 100, 110), before, 1e-12, 'a point on a flat stretch changes nothing');
  const first = addPoint(line(), 104.0004);
  assert.deepEqual([first.time, first.speed], [104, 1]);
  const set = addPoint(l, 101, 9);
  assert.equal(set.speed, SPEED_MAX, 'a speed that is given is kept inside the range');
  assert.equal(pointAt(l, 105.004), flat);
  assert.equal(pointAt(l, 105.02), null);
  assert.notEqual(flat.id, first.id);
});

test('points: moving stops at the neighbours, speeds stay in range, handles as far as the neighbour', () => {
  const l = slow(103, 107, 0.25, 0.5);
  const [a, b, c, d] = l.points;
  assert.equal(movePoint(l, b.id, 104.2, 100, 110), true);
  assert.equal(b.time, 104.2);
  assert.equal(movePoint(l, b.id, 109, 100, 110), true);
  assert.equal(b.time, 106.5, 'as far as the next point: the two are a hard change');
  assert.equal(movePoint(l, b.id, 90, 100, 110), true);
  assert.equal(b.time, 103, 'as far as the point before');
  assert.equal(movePoint(l, a.id, 90, 100, 110), true);
  assert.equal(a.time, 100, 'inside the limits');
  assert.equal(movePoint(l, a.id, 100, 100, 110), false, 'already there');
  assert.equal(movePoint(l, 'nope', 105, 100, 110), false);
  assert.deepEqual(l.points.map((p) => p.id), [a.id, b.id, c.id, d.id], 'the order never changes');

  assert.equal(setPointSpeed(l, c.id, 0.333), true);
  assert.equal(c.speed, 0.33, 'two decimals');
  setPointSpeed(l, c.id, 0.01);
  assert.equal(c.speed, SPEED_MIN);
  setPointSpeed(l, c.id, 50);
  assert.equal(c.speed, SPEED_MAX);
  assert.equal(setPointSpeed(l, c.id, 4), false);
  assert.equal(setPointSpeed(l, c.id, NaN), false);

  near(easeRoom(l, c.id, 'in'), 3.5, 1e-12);
  near(easeRoom(l, c.id, 'out'), 0.5, 1e-12);
  assert.equal(easeRoom(l, a.id, 'in'), 0, 'nothing before the first point to ease from');
  assert.equal(setPointEase(l, c.id, 'out', 2), true);
  assert.equal(c.easeOut, 0.5);
  assert.equal(setPointEase(l, c.id, 'in', -1), false);
  assert.equal(setPointEase(l, c.id, 'in', 0.12345), true);
  assert.equal(c.easeIn, 0.123);

  assert.equal(scalePoints(l, [a.id, d.id], 0.5), true);
  assert.deepEqual([a.speed, d.speed], [0.5, 0.5]);
  assert.equal(removePoint(l, b.id), true);
  assert.equal(removePoint(l, b.id), false);
  assert.equal(l.points.length, 3);
});

test('a slow stretch: half the speed over the range, eased in and out, in place of what was there', () => {
  const l = line();
  const made = slowStretch(l, 103, 105);
  assert.deepEqual(made.map((p) => [p.time, p.speed]), [[103, 1], [103.15, 0.5], [104.85, 0.5], [105, 1]]);
  assert.equal(l.points.length, 4);
  assert.equal(speedAt(l, 102), 1);
  assert.equal(speedAt(l, 104), 0.5);
  assert.equal(speedAt(l, 106), 1);
  near(speedAt(l, 103.075), 0.75, 1e-9, 'an S through the middle of the ramp');
  // again inside it: half of what it was there
  slowStretch(l, 103.5, 104.5);
  assert.deepEqual(l.points.map((p) => [p.time, p.speed]), [
    [103, 1], [103.15, 0.5], [103.5, 0.5], [103.65, 0.25], [104.35, 0.25], [104.5, 0.5], [104.85, 0.5], [105, 1],
  ]);
  // over points that were there: they go
  slowStretch(l, 103.1, 104.9, 0.5, 0);
  assert.deepEqual(l.points.map((p) => p.time), [103, 103.1, 103.1, 104.9, 104.9, 105], 'no ease: hard changes at both ends');
  // a short range: the two eases meet in one point
  const short = line(pt(100, 2));
  assert.deepEqual(slowStretch(short, 104, 104.2).map((p) => [p.time, p.speed]), [[104, 2], [104.1, 1], [104.2, 2]]);
  assert.equal(speedAt(short, 109), 2, 'the rest of the line is as it was');
});

test('saved lines: checked, copied and moved in time', () => {
  assert.equal(checkSpeedLine(null), undefined);
  assert.equal(checkSpeedLine({ points: [], keepLength: false }), undefined, 'nothing to keep');
  assert.deepEqual(checkSpeedLine({ points: [], keepLength: true }), { points: [], keepLength: true });
  const raw = { keepLength: 'yes', points: [pt(105, 0.5, 0.1, -3, 'b'), pt(101, 9, NaN, 0.2, 'a'), { id: 'x', time: 'soon' }, null, pt(102, 0.5, 0, 0, 'a')] };
  const got = checkSpeedLine(raw)!;
  assert.deepEqual(got, { keepLength: false, points: [pt(101, SPEED_MAX, 0, 0.2, 'a'), pt(105, 0.5, 0.1, 0, 'b')] }, 'in order, in range, no bad points, no id twice');
  const l = slow(103, 107, 0.25, 0.5, 0.2);
  l.keepLength = true;
  const copy = cloneSpeedLine(l);
  assert.deepEqual(copy, l);
  assert.notEqual(copy.points[0], l.points[0]);
  const moved = shiftSpeedLine(l, -96.5);
  assert.deepEqual(moved.points.map((p) => p.time), [6.5, 7, 10, 10.5]);
  assert.equal(moved.keepLength, true);
  near(outputLength(moved, 3.5, 13.5), outputLength(l, 100, 110), 1e-9);
  assert.equal(hasSpeed(l), true);
  assert.equal(hasSpeed(line(pt(1, 1))), false);
  assert.equal(hasSpeed(undefined), false);
  const fmt = (s: number): string => `${s}x`;
  assert.equal(speedSummary(undefined, fmt), 'Normal speed');
  assert.equal(speedSummary(line(pt(1, 0.5)), fmt), '0.5x, 1 point');
  assert.equal(speedSummary(l, fmt), '4 points, 0.25x to 1x');
});

// ------------------------------------------------------------------ keep the clip's length

test('keep length: the points that are not edited change by one factor and the length stays', () => {
  const l = slow(103, 107, 0.5, 0.5, 0.2);
  const length = outputLength(l, 100, 110);
  const [a, b, c, d] = l.points;
  // the slow stretch goes from 0.5x to 0.4x: the rest has to play faster
  setPointSpeed(l, b.id, 0.4);
  setPointSpeed(l, c.id, 0.4);
  assert.ok(outputLength(l, 100, 110) > length + 1);
  assert.equal(keepLength(l, 100, 110, length, new Set([b.id, c.id])), true);
  near(outputLength(l, 100, 110), length, 1e-3);
  assert.deepEqual([b.speed, c.speed], [0.4, 0.4], 'the edited points are left alone');
  assert.equal(a.speed, d.speed, 'the others share one factor');
  assert.ok(a.speed > 1 && a.speed < SPEED_MAX, `faster outside (${a.speed}x)`);
  // nothing to do when the length is right already
  const same = JSON.stringify(l);
  assert.equal(keepLength(l, 100, 110, outputLength(l, 100, 110), new Set()), true);
  assert.equal(JSON.stringify(l), same);
  // one factor, whatever speeds the others have
  const m = line(pt(100, 2), pt(102, 1), pt(104, 0.5, 0, 0, 'edited'), pt(106, 0.4), pt(108, 0.8));
  const was = outputLength(m, 100, 110);
  setPointSpeed(m, 'edited', 1.5);
  assert.equal(keepLength(m, 100, 110, was, new Set(['edited'])), true);
  near(outputLength(m, 100, 110), was, 1e-3);
  const k = m.points[0].speed / 2;
  assert.ok(k < 1, 'the edited point got faster, so the others slow down');
  for (const [i, base] of [[1, 1], [3, 0.4], [4, 0.8]] as const) near(m.points[i].speed, base * k, 1e-4, `point ${i}`);
});

test('keep length: inside the 0.1x to 4x limits, and it says when it cannot be kept', () => {
  // the slow stretch gets so slow that the rest cannot make up for it even at 4x
  const l = slow(103, 107, 0.5, 0.5);
  const length = outputLength(l, 100, 110);
  const [a, b, c, d] = l.points;
  setPointSpeed(l, b.id, 0.1);
  setPointSpeed(l, c.id, 0.1);
  assert.equal(keepLength(l, 100, 110, length, new Set([b.id, c.id])), false);
  assert.deepEqual([a.speed, d.speed], [SPEED_MAX, SPEED_MAX], 'as far as it goes');
  assert.ok(outputLength(l, 100, 110) > length);
  // each point stops at its own limit while the others go on
  const m = line(pt(100, 3), pt(104, 1), pt(107, 0.5, 0, 0, 'edited'));
  const was = outputLength(m, 100, 110);
  setPointSpeed(m, 'edited', 0.4);
  assert.equal(keepLength(m, 100, 110, was, new Set(['edited'])), true);
  near(outputLength(m, 100, 110), was, 1e-3);
  assert.equal(m.points[0].speed, SPEED_MAX, 'this one is at the limit');
  assert.ok(m.points[1].speed > 1.34 && m.points[1].speed < 2, `this one went further than the first could (${m.points[1].speed}x)`);
  // no other point, or none with a say inside the item: nothing changes, and it says so
  const one = line(pt(100, 0.5, 0, 0, 'only'));
  assert.equal(keepLength(one, 100, 110, 10, new Set(['only'])), false);
  assert.equal(one.points[0].speed, 0.5);
  const far = line(pt(50, 2, 0, 0, 'far'), pt(60, 0.5, 0, 0, 'edited'));
  assert.equal(keepLength(far, 100, 110, 10, new Set(['edited'])), false);
  assert.equal(far.points[0].speed, 2, 'a point that plays no part is not touched');
});

test('keep length: a drag is applied to the line it began with, so it can go to a limit and back', () => {
  const start = slow(103, 107, 0.5, 0.5, 0.1);
  const length = outputLength(start, 100, 110);
  const [, b, c] = start.points;
  const step = (speed: number): SpeedLine => {
    const l = cloneSpeedLine(start);
    setPointSpeed(l, b.id, speed);
    setPointSpeed(l, c.id, speed);
    keepLength(l, 100, 110, length, new Set([b.id, c.id]));
    return l;
  };
  // down to the limit (where the length cannot be kept), and back to where it began
  assert.ok(outputLength(step(0.1), 100, 110) > length + 1);
  near(outputLength(step(0.3), 100, 110), length, 1e-3);
  assert.deepEqual(step(0.5), start, 'back where the drag began the line is what it was');
});

// ------------------------------------------------------------------ split, trim, reorder

test('split: the line is divided at the cut and both halves play their part as before', () => {
  const m = emptyMovie();
  const h = hl({ start: 100, end: 110, autoStart: 100, autoEnd: 110 });
  const [it] = addClip(m, h);
  it.speed = slow(103, 107, 0.25, 0.5, 0.2);
  it.speed.keepLength = true;
  const whole = outputLength(it.speed, 100, 110);
  const wholeLine = cloneSpeedLine(it.speed);
  // a split inside the ramp in: the hardest place
  const second = splitItem(m, it.id, 103.2)!;
  assert.deepEqual(it.speed!.points.map((p) => p.time), [103, 103.5], 'the first half: the points before the cut and the one across it');
  assert.deepEqual(second.speed!.points.map((p) => p.time), [103, 103.5, 106.5, 107], 'the second half: the one across the cut and the points after');
  assert.equal(it.speed!.keepLength && second.speed!.keepLength, true);
  near(outputLength(it.speed, 100, 103.2) + outputLength(second.speed, 103.2, 110), whole, 1e-9, 'together as long as the whole was');
  for (const t of [100, 103.1, 103.19]) near(speedAt(it.speed, t), speedAt(wholeLine, t), 1e-12, `first half at ${t}`);
  for (const t of [103.2, 103.4, 105, 106.8, 109]) near(speedAt(second.speed, t), speedAt(wholeLine, t), 1e-12, `second half at ${t}`);
  const ids = [...it.speed!.points, ...second.speed!.points].map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'the second half has points of its own');
  // a split in the flat stretch: each half keeps only what shapes it
  const third = splitItem(m, second.id, 105)!;
  assert.deepEqual(second.speed!.points.map((p) => p.time), [103, 103.5, 106.5]);
  assert.deepEqual(third.speed!.points.map((p) => p.time), [103.5, 106.5, 107]);
  const sum = m.items.reduce((n, x) => n + outputLength(x.speed, x.start, x.end), 0);
  near(sum, whole, 1e-9);
  // the movie plays the three pieces one after another, as long as the one item was
  const plan = planJob(jobForItems(m.items, () => h, DEFAULT_OUTPUT, 'x.dem', 'movie'));
  near(plan.duration, whole, 1e-9);
  assert.equal(plan.pieces.length, 3);
});

test('split: at a hard change and on a line without points', () => {
  const l = line(pt(104, 1), pt(104, 0.25), pt(106, 0.25), pt(106, 1));
  const [first, second] = splitSpeedLine(l, 104);
  assert.deepEqual(first.points.map((p) => [p.time, p.speed]), [[104, 1]]);
  assert.deepEqual(second.points.map((p) => [p.time, p.speed]), [[104, 0.25], [106, 0.25], [106, 1]]);
  near(outputLength(first, 100, 104) + outputLength(second, 104, 110), outputLength(l, 100, 110), 1e-12);
  const [a, b] = splitSpeedLine({ points: [], keepLength: true }, 105);
  assert.deepEqual([a, b], [{ points: [], keepLength: true }, { points: [], keepLength: true }]);
  // an item without a line stays without one
  const m = emptyMovie();
  const [it] = addClip(m, hl());
  const half = splitItem(m, it.id, 101)!;
  assert.equal('speed' in it || 'speed' in half, false);
});

test('trim: the line is cut where the item ends; what is left plays as it did', () => {
  const m = emptyMovie();
  const [it] = addClip(m, hl({ start: 100, end: 110, autoStart: 100, autoEnd: 110 }));
  it.speed = slow(103, 107, 0.25, 0.5, 0.2);
  const before = cloneSpeedLine(it.speed);
  const whole = outputLength(it.speed, 100, 110);
  trimItem(it, 'start', 103.3, 0, 900);
  trimItem(it, 'end', 106.6, 0, 900);
  near(outputLength(it.speed, it.start, it.end), whole - outputLength(before, 100, 103.3) - outputLength(before, 106.6, 110), 1e-9);
  for (const t of [103.3, 104, 106.59]) near(speedAt(it.speed, t), speedAt(before, t), 1e-12);
  // trimmed out again, the item is what it was: the points outside were only out of sight
  trimItem(it, 'start', 100, 0, 900);
  trimItem(it, 'end', 110, 0, 900);
  near(outputLength(it.speed, it.start, it.end), whole, 1e-12);
  assert.deepEqual(it.speed, before);
});

test('an item with a speed change counts as edited; a draft takes its line along', () => {
  const m = emptyMovie();
  const h = hl();
  const [it] = addClip(m, h);
  assert.equal(isEditedItem(it), false);
  it.speed = { points: [], keepLength: true };
  assert.equal(isEditedItem(it), false, 'a line without points changes nothing');
  it.speed = line(pt(100, 0.5));
  assert.equal(isEditedItem(it), true);
  const draft = [{ start: 98, end: 104, effects: [], speed: it.speed }];
  const [made] = addClip(m, h, draft);
  assert.deepEqual(made.speed, it.speed);
  assert.notEqual(made.speed, it.speed, 'a copy');
});

// ------------------------------------------------------------------ speed effects from before 1.4

/** How 1.3 played a demo range with speed effects: stretches of constant speed, stepped ramps,
 *  the slowest wins. A copy of its planner, kept here as the yardstick. */
function plan13(start: number, end: number, effects: OldSpeedEffect[]): { demoStart: number; demoEnd: number; speed: number; outStart: number; outEnd: number }[] {
  const windows: { a: number; b: number; speed: number }[] = [];
  for (const e of effects) {
    const speed = Math.min(4, Math.max(0.1, e.speed));
    const a = e.start, b = e.end;
    if (speed === 1 || !(b > a)) continue;
    const ramp = Math.min(Math.max(0, e.ramp), (b - a) / 2);
    if (ramp <= 1e-9) { windows.push({ a, b, speed }); continue; }
    const k = Math.min(16, Math.max(4, Math.round(ramp / 0.03)));
    for (let j = 0; j < k; j++) {
      const s = Math.pow(speed, (j + 0.5) / (k + 0.5));
      windows.push({ a: a + (j * ramp) / k, b: a + ((j + 1) * ramp) / k, speed: s });
      windows.push({ a: b - ((j + 1) * ramp) / k, b: b - (j * ramp) / k, speed: s });
    }
    if (b - a - 2 * ramp > 1e-9) windows.push({ a: a + ramp, b: b - ramp, speed });
  }
  const pts = new Set<number>([start, end]);
  for (const w of windows) {
    if (w.a > start && w.a < end) pts.add(w.a);
    if (w.b > start && w.b < end) pts.add(w.b);
  }
  const sorted = [...pts].sort((x, y) => x - y);
  const segs: { demoStart: number; demoEnd: number; speed: number; outStart: number; outEnd: number }[] = [];
  let out = 0;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (b - a < 1e-9) continue;
    const mid = (a + b) / 2;
    let speed = Infinity;
    for (const w of windows) if (w.a <= mid && mid < w.b && w.speed < speed) speed = w.speed;
    if (speed === Infinity) speed = 1;
    segs.push({ demoStart: a, demoEnd: b, speed, outStart: out, outEnd: out + (b - a) / speed });
    out += (b - a) / speed;
  }
  return segs;
}
const length13 = (start: number, end: number, effects: OldSpeedEffect[]): number => {
  const segs = plan13(start, end, effects);
  return segs.length ? segs[segs.length - 1].outEnd : 0;
};
/** Seconds on screen at which 1.3 showed demo time d. */
const out13 = (start: number, end: number, effects: OldSpeedEffect[], d: number): number => {
  for (const s of plan13(start, end, effects)) if (d <= s.demoEnd) return s.outStart + (Math.max(d, s.demoStart) - s.demoStart) / s.speed;
  return length13(start, end, effects);
};
const old = (start: number, end: number, speed: number, ramp: number, id = 's'): OldSpeedEffect => ({ id, type: 'speed', start, end, speed, ramp });
const FRAME = 1 / 60;

test('conversion: a speed effect becomes four points, the same speed over the same part of the demo', () => {
  const made = speedLineOf([old(103, 107, 0.25, 0.3)], { start: 100, end: 110 })!;
  assert.deepEqual(made.points.map((p) => [p.id, p.time, p.speed]), [['sp-1', 103, 1], ['sp-2', 103.3, 0.25], ['sp-3', 106.7, 0.25], ['sp-4', 107, 1]]);
  assert.equal(made.keepLength, false);
  // normal speed outside, the effect's speed between the ramps
  for (const t of [100, 102.99, 107, 109]) assert.equal(speedAt(made, t), 1);
  for (const t of [103.3, 105, 106.7]) assert.equal(speedAt(made, t), 0.25);
  // one handle per ramp, on its slow end, inside the ramp
  const [a, b, c, d] = made.points;
  assert.deepEqual([a.easeIn, a.easeOut, b.easeOut, c.easeIn, d.easeIn, d.easeOut], [0, 0, 0, 0, 0, 0]);
  assert.ok(b.easeIn > 0 && b.easeIn <= 0.3 && c.easeOut > 0 && c.easeOut <= 0.3);
  near(b.easeIn, c.easeOut, 1e-9, 'the two ramps were mirror images and still are');
  // a ramp of 0 was a hard change
  const hard = speedLineOf([old(103, 107, 2, 0)], { start: 100, end: 110 })!;
  assert.deepEqual(hard.points.map((p) => [p.time, p.speed, p.easeIn, p.easeOut]), [[103, 1, 0, 0], [103, 2, 0, 0], [107, 2, 0, 0], [107, 1, 0, 0]]);
  near(outputLength(hard, 100, 110), 3 + 2 + 3, 1e-12);
  // two ramps that met in the middle: three points
  const met = speedLineOf([old(103, 103.3, 0.5, 0.15)], { start: 100, end: 110 })!;
  assert.deepEqual(met.points.map((p) => [p.time, p.speed]), [[103, 1], [103.15, 0.5], [103.3, 1]]);
  // nothing to convert
  assert.equal(speedLineOf([], { start: 100, end: 110 }), undefined);
  assert.equal(speedLineOf([old(103, 107, 1, 0.3), old(107, 103, 0.5, 0), old(103, 107, NaN, 0)], { start: 100, end: 110 }), undefined);
  assert.equal(speedLineOf(null, { start: 100, end: 110 }), undefined);
});

test('conversion: every speed and ramp the old controls had plays as long as it did, to well under a frame', () => {
  let worst = 0, count = 0;
  for (const speed of [0.1, 0.2, 0.25, 0.35, 0.5, 0.75, 1.5, 2, 3, 4]) {
    for (let ramp = 0; ramp <= 1.0001; ramp += 0.05) {
      for (const [a, b] of [[103, 107], [102.5, 102.9], [104, 105.37]]) {
        const fx = [old(a, b, speed, ramp)];
        const made = speedLineOf(fx, { start: 100, end: 110 })!;
        const diff = Math.abs(outputLength(made, 100, 110) - length13(100, 110, fx));
        worst = Math.max(worst, diff);
        count++;
        assert.ok(diff < FRAME / 10, `${speed}x, ramp ${ramp.toFixed(2)}, ${a} to ${b}: off by ${diff} s`);
        assert.ok(made.points.length <= 4, `${speed}x, ramp ${ramp.toFixed(2)}: ${made.points.length} points`);
        assert.equal(made.points.some((p) => p.speed === Math.min(4, Math.max(0.1, speed))), true);
      }
    }
  }
  assert.equal(count, 630);
  assert.ok(worst < 1e-3, `worst ${worst} s`);
});

test('conversion: the slow stretch is where it was on screen, start to end', () => {
  const fx = [old(103, 107, 0.25, 0.4)];
  const made = speedLineOf(fx, { start: 100, end: 110 })!;
  const segs = speedSegments(made, 100, 110);
  // outside the ramps every moment of the demo is on screen when it was (the ramps themselves are
  // smooth now where they were stepped, so inside them a moment may be a little earlier or later)
  for (const d of [100, 101.5, 103, 103.4, 104, 105, 106.6, 107, 108.2, 110]) {
    near(outAtSegments(segs, d), out13(100, 110, fx, d), FRAME / 10, `demo time ${d}`);
  }
  for (let d = 103; d <= 103.4; d += 0.02) near(outAtSegments(segs, d), out13(100, 110, fx, d), 0.05, `inside the ramp at ${d}`);
});

test('conversion: an item that cuts an effect keeps its length too', () => {
  const fx = [old(103, 107, 0.2, 0.6)];
  for (const [start, end] of [[100, 105], [105, 110], [103.2, 110], [100, 106.8], [103.45, 106.55], [104, 106]]) {
    const made = speedLineOf(fx, { start, end })!;
    near(outputLength(made, start, end), length13(start, end, fx), FRAME / 10, `item ${start} to ${end}`);
    assert.ok(made.points.length <= 4);
  }
  // an effect the item does not show at all is still converted (the item may be trimmed out later)
  const hidden = speedLineOf(fx, { start: 110, end: 115 })!;
  assert.equal(hidden.points.length, 4);
  near(outputLength(hidden, 110, 115), 5, 1e-12);
});

test('conversion: several effects, back to back and overlapping (the slowest won)', () => {
  // apart, and back to back with ramps: normal speed for a moment between them
  const apart = [old(101, 103, 0.5, 0.2, 'a'), old(105, 108, 2, 0.3, 'b')];
  const madeApart = speedLineOf(apart, { start: 100, end: 110 })!;
  assert.equal(madeApart.points.length, 8);
  near(outputLength(madeApart, 100, 110), length13(100, 110, apart), FRAME / 10);
  const touching = [old(101, 104, 0.5, 0.2, 'a'), old(104, 108, 0.25, 0.3, 'b')];
  const madeTouching = speedLineOf(touching, { start: 100, end: 110 })!;
  assert.deepEqual(madeTouching.points.map((p) => [p.time, p.speed]), [[101, 1], [101.2, 0.5], [103.8, 0.5], [104, 1], [104.3, 0.25], [107.7, 0.25], [108, 1]]);
  near(outputLength(madeTouching, 100, 110), length13(100, 110, touching), FRAME / 10);
  // one inside the other, hard changes: the slowest wins, no double counting
  const nested = [old(102, 106, 0.5, 0, 'a'), old(104, 108, 0.25, 0, 'b'), old(101, 109, 2, 0, 'c')];
  const madeNested = speedLineOf(nested, { start: 100, end: 110 })!;
  near(outputLength(madeNested, 100, 110), 1 + 0.5 + 4 + 16 + 0.5 + 1, 1e-9);
  for (const [t, v] of [[100.5, 1], [101.5, 2], [103, 0.5], [106, 0.25], [108.5, 2], [109.5, 1]]) assert.equal(speedAt(madeNested, t), v, `at ${t}`);
  // a slower effect with ramps inside a slow one: it eases from the outer speed, not from normal
  const inner = [old(101, 109, 0.5, 0, 'a'), old(104, 106, 0.2, 0.4, 'b')];
  const madeInner = speedLineOf(inner, { start: 100, end: 110 })!;
  near(outputLength(madeInner, 100, 110), length13(100, 110, inner), FRAME / 10);
  assert.ok(madeInner.points.length <= 8, `${madeInner.points.length} points`);
  for (const t of [102, 104.05, 107.5]) assert.equal(speedAt(madeInner, t), 0.5, `at ${t}`);
  assert.equal(speedAt(madeInner, 105), 0.2);
  // ramps of two effects crossing each other cannot be told as flat stretches and ramps: the line
  // repeats the old steps, and plays exactly as before
  const crossing = [old(101, 105, 0.5, 1, 'a'), old(104.5, 108, 0.25, 1, 'b')];
  const madeCrossing = speedLineOf(crossing, { start: 100, end: 110 })!;
  near(outputLength(madeCrossing, 100, 110), length13(100, 110, crossing), 1e-9);
  const segs = speedSegments(madeCrossing, 100, 110);
  for (let d = 100; d <= 110; d += 0.0173) near(outAtSegments(segs, d), out13(100, 110, crossing, d), 1e-9, `at ${d}`);
});

test('a project saved by 1.3 gets its speed effects as speed lines, once; the record is left as it was', () => {
  const xray = { id: 'x', type: 'xray', start: 201, end: 202, strength: 1, look: 'steady' };
  const raw = {
    version: 3, fileName: 'x.dem', endTime: 900, trims: {}, manual: [], discarded: [],
    movie: {
      items: [
        { id: 'it-1', clipId: 'a', start: 100, end: 110, transitionIn: 'cut', effects: [old(103, 107, 0.25, 0.3, 's1'), xray, old(108, 109, 2, 0, 's2')] },
        { id: 'it-2', clipId: 'b', start: 200, end: 205, transitionIn: 'fade', effects: [xray] },
      ],
      markers: [{ id: 'mk-1', itemId: 'it-1', time: 105 }],
    },
    drafts: { c: [{ start: 300, end: 305, effects: [old(301, 302, 0.5, 0.1)] }] },
  };
  const before = JSON.stringify(raw);
  assert.equal(needsUpgrade(raw), true);
  assert.equal(backupDbFor(raw), 'kzds-projects-1.3');
  assert.equal(hasOldSpeed(raw.movie.items[0].effects), true);
  const p = checkProject(raw)!;
  assert.equal(JSON.stringify(raw), before, 'the record as 1.3 wrote it is not touched (it goes to the backup)');
  assert.equal(p.version, 6);
  const [first, second] = p.movie.items;
  assert.deepEqual(first.effects, [xray], 'the other effects stay as they are');
  assert.deepEqual(first.speed!.points.map((x) => [x.time, x.speed]), [[103, 1], [103.3, 0.25], [106.7, 0.25], [107, 1], [108, 1], [108, 2], [109, 2], [109, 1]]);
  near(outputLength(first.speed, 100, 110), length13(100, 110, raw.movie.items[0].effects.filter((e): e is OldSpeedEffect => e.type === 'speed')), FRAME / 10);
  assert.equal(second.speed, undefined);
  assert.deepEqual(second.effects, [xray]);
  assert.deepEqual(p.movie.markers, raw.movie.markers);
  assert.equal(p.drafts.c[0].effects.length, 0);
  assert.equal(p.drafts.c[0].speed!.points.length, 4);
  // saved again it is today's version: nothing left to convert, and reading it changes nothing
  const saved = JSON.parse(JSON.stringify(p));
  assert.equal(needsUpgrade(saved), false);
  assert.equal(backupDbFor(saved), null);
  assert.deepEqual(checkProject(saved), p);
  // a 1.3 record without speed effects needs no backup; a 1.2 record goes to the 1.2 backup
  assert.equal(needsUpgrade({ ...raw, movie: { items: [raw.movie.items[1]], markers: [] }, drafts: {} }), false);
  const v2 = { ...raw, version: 2 };
  assert.equal(needsUpgrade(v2), true);
  assert.equal(backupDbFor(v2), 'kzds-projects-1.2');
  assert.deepEqual(checkProject(v2)!.movie.items[0].speed, first.speed, 'a 1.2 record gets the same line');
  // an item that has a line already keeps it
  const kept = speedToLine({ start: 100, end: 110, effects: [xray], speed: { points: [pt(104, 0.5)], keepLength: true } });
  assert.deepEqual(kept.speed, { points: [pt(104, 0.5)], keepLength: true });
});

test('edits of 1.x with speed effects end up as speed lines, piece by piece', () => {
  const a = hl({ id: 'a' });
  const record: OldSavedHighlights = {
    version: 1, fileName: 'match.dem', endTime: 900, manual: [], transitions: {}, checked: ['a'],
    edits: { a: { start: 97, end: 106, cuts: [101], removed: [], effects: [old(99, 104, 0.5, 0.2)] } },
  };
  const p = convertOldRecord(record, [a], 0, 900);
  assert.equal(p.version, 6);
  assert.deepEqual(p.movie.items.map((it) => [it.start, it.end, it.effects.length]), [[97, 101, 0], [101, 106, 0]]);
  const [first, second] = p.movie.items;
  // both pieces have the whole effect as their line, and play their part of it as long as before
  assert.deepEqual(first.speed!.points.map((x) => [x.time, x.speed]), [[99, 1], [99.2, 0.5], [103.8, 0.5], [104, 1]]);
  assert.deepEqual(second.speed!.points.map((x) => [x.time, x.speed]), [[99, 1], [99.2, 0.5], [103.8, 0.5], [104, 1]]);
  const fx = [old(99, 104, 0.5, 0.2)];
  near(outputLength(first.speed, 97, 101), length13(97, 101, fx), FRAME / 10);
  near(outputLength(second.speed, 101, 106), length13(101, 106, fx), FRAME / 10);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
