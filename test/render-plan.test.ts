// Unit tests for the render planner (src/clips/plan.ts) and the sound plan (src/clips/audioplan.ts).
// Run with:  node test/render-plan.test.ts
import assert from 'node:assert/strict';
import type { DemoTimeline, Vec3 } from '../src/contract/types.ts';
import type { CameraKey, FovKey, HighlightEffect, RenderClip, RenderJob, SpeedLine, StitchTransition } from '../src/highlights/types.ts';
import { TRANSITION_SECONDS } from '../src/highlights/types.ts';
import { evalPath } from '../src/clips/campath.ts';
import { buildSegments, clipOutputDuration, planJob, PLAN_DEFAULTS, xrayLevel, type FrameSpec } from '../src/clips/plan.ts';
import { SPEED_MAX, SPEED_MIN } from '../src/clips/speed.ts';
import { buildAudioPlan, CROSSFADE_GAIN } from '../src/clips/audioplan.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`);
  }
}
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a} (diff ${a - b})`);

let ids = 0;
function clip(over: Partial<RenderClip> = {}): RenderClip {
  const n = ids++;
  return {
    id: over.id ?? `h${n}#0`,
    highlightId: over.highlightId ?? `h${n}`,
    slot: 1,
    demoStart: 100,
    demoEnd: 110,
    killTimes: [],
    effects: [],
    transitionIn: { type: 'cut', duration: 0 },
    ...over,
  };
}

function job(clips: RenderClip[]): RenderJob {
  return { name: 'rook round 14 3K', demoPath: 'x.dem', clips, output: { width: 1280, height: 720, fps: 30, crf: 18 } };
}

const tr = (type: StitchTransition, duration = TRANSITION_SECONDS[type]) => ({ type, duration });
/** A speed line: normal speed, then `s` from start + ramp to end - ramp, with a straight ramp of
 *  `ramp` demo seconds on both sides (0: hard changes), normal speed again after `end`. */
const speed = (start: number, end: number, s: number, ramp = 0): SpeedLine => ({
  keepLength: false,
  points: [[start, 1], [start + ramp, s], [end - ramp, s], [end, 1]].map(([time, v], i) => ({ id: `p${i}`, time, speed: v, easeIn: 0, easeOut: 0 })),
});
const fk = (time: number, fov: number): FovKey => ({ id: `k${time}`, time, fov });
const ck = (time: number, origin: Vec3, angles: Vec3 = [0, 0, 0], fov = 90): CameraKey => ({ id: `k${time}`, time, origin, angles, fov });
/** A field of view effect over its keys (one key: over [start, end]). */
const fovFx = (id: string, keys: FovKey[], start = keys[0].time, end = keys[keys.length - 1].time): HighlightEffect => ({ id, type: 'fov', start, end, keys });
/** A camera path over its keys (one key: over [start, end]). */
const pathFx = (id: string, keys: CameraKey[], start = keys[0].time, end = keys[keys.length - 1].time): HighlightEffect => (
  { id, type: 'camera', mode: 'path', slot: 0, start, end, keys });

// ------------------------------------------------------------------ pieces and output length

test('plain clip: output length = demo length, demo time = start + t, one layer', () => {
  const c = clip();
  near(clipOutputDuration(c), 10);
  const plan = planJob(job([c]));
  near(plan.duration, 10);
  assert.equal(plan.pieces.length, 1);
  near(plan.at(0).layers[0].demoTime, 100);
  near(plan.at(4.25).layers[0].demoTime, 104.25);
  assert.equal(plan.at(4.25).layers.length, 1);
  assert.equal(plan.at(4.25).transition, null);
});

test('one piece per clip with a positive range; empty and bad clips are left out', () => {
  const plan = planJob(job([clip(), clip({ demoStart: 200, demoEnd: 200 }), clip({ demoStart: 300, demoEnd: 290 }), clip({ demoStart: NaN }), clip({ demoStart: 400, demoEnd: 402 })]));
  assert.deepEqual(plan.pieces.map((p) => p.clipIndex), [0, 4]);
  assert.deepEqual(plan.pieces.map((p) => p.index), [0, 1]);
  near(plan.duration, 12);
  const empty = planJob(job([]));
  assert.equal(empty.duration, 0);
  assert.deepEqual(empty.at(3).layers, []);
  assert.equal(empty.demoAt(1), null);
  assert.equal(empty.outAt(0, 100), 0);
});

test('raw: the first clip starts on a hard cut and the video ends on one', () => {
  const plan = planJob(job([clip({ transitionIn: tr('fade') }), clip({ demoStart: 200, demoEnd: 205 })]));
  assert.deepEqual(plan.pieces[0].transitionIn, { type: 'cut', duration: 0 });
  near(plan.duration, 15);
  const first = plan.at(0);
  assert.equal(first.layers.length, 1);
  assert.equal(first.transition, null);
  const last = plan.at(plan.duration);
  assert.equal(last.layers.length, 1);
  near(last.layers[0].demoTime, 205, 1e-5);
  assert.deepEqual(Object.keys(last).sort(), ['layers', 't', 'transition']);
});

test('cuts do not overlap: clips follow each other, one layer at the joint', () => {
  // two pieces of one highlight, joined the way the editor joins them
  const a = clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 104 });
  const b = clip({ id: 'h#1', highlightId: 'h', demoStart: 106, demoEnd: 110, transitionIn: tr('cut', 0) });
  const plan = planJob(job([a, b]));
  near(plan.duration, 8);
  near(plan.pieces[1].outStart, 4);
  assert.equal(plan.at(4).layers.length, 1);
  near(plan.at(4).layers[0].demoTime, 106);
  near(plan.at(3.999).layers[0].demoTime, 103.999, 1e-9);
});

test('each transition overlaps the clips by its length; two layers mid-transition', () => {
  for (const type of ['fade', 'dip_black', 'whip', 'zoom', 'glitch'] as StitchTransition[]) {
    const d = TRANSITION_SECONDS[type];
    const plan = planJob(job([clip(), clip({ demoStart: 200, demoEnd: 206, transitionIn: tr(type) })]));
    const [, p1] = plan.pieces;
    assert.deepEqual(p1.transitionIn, { type, duration: d }, type);
    near(p1.outStart, 10 - d, 1e-9, type);
    near(plan.duration, 16 - d, 1e-9, type);
    const mid = plan.at(10 - d / 2);
    assert.equal(mid.layers.length, 2, type);
    assert.ok(mid.transition, type);
    assert.equal(mid.transition.type, type);
    near(mid.transition.progress, 0.5, 1e-9, type);
    near(mid.transition.duration, d, 1e-9, type);
    assert.equal(mid.transition.from, mid.layers[0]);
    assert.equal(mid.transition.to, mid.layers[1]);
    near(mid.layers[0].demoTime, 110 - d / 2, 1e-9, `${type} outgoing runs on`);
    near(mid.layers[1].demoTime, 200 + d / 2, 1e-9, `${type} incoming has started`);
    assert.equal(plan.at(10 + 0.01).layers.length, 1, `${type} over after the outgoing clip ends`);
    assert.equal(plan.at(10 - d - 0.01).layers.length, 1, type);
  }
});

test('fade to black: the overlap is its length; out before half, in after', () => {
  const plan = planJob(job([clip(), clip({ demoStart: 200, demoEnd: 206, transitionIn: tr('dip_black', 0.8) })]));
  const s = plan.at(9.4);
  assert.equal(s.transition?.type, 'dip_black');
  near(s.transition!.progress, 0.25, 1e-9);
  assert.equal(plan.demoAt(9.4)!.clip, 0);
  assert.equal(plan.demoAt(9.7)!.clip, 1);
});

test('transition lengths are clamped to fit both neighbours; zero length is a cut', () => {
  const short = clip({ demoStart: 200, demoEnd: 201, transitionIn: tr('fade', 3) });
  const plan = planJob(job([clip(), short, clip({ demoStart: 300, demoEnd: 310, transitionIn: tr('whip', 5) })]));
  near(plan.pieces[1].transitionIn.duration, 1 * PLAN_DEFAULTS.maxTransitionShare, 1e-9, 'into the short clip');
  near(plan.pieces[2].transitionIn.duration, 1 * PLAN_DEFAULTS.maxTransitionShare, 1e-9, 'out of the short clip');
  // the short clip is never covered by both of its transitions at once
  const p1 = plan.pieces[1];
  assert.ok(plan.pieces[2].outStart >= p1.outStart + p1.transitionIn.duration - 1e-9);
  for (let t = 0; t < plan.duration; t += 0.01) assert.ok(plan.at(t).layers.length <= 2);
  const zero = planJob(job([clip(), clip({ demoStart: 200, demoEnd: 205, transitionIn: tr('glitch', 0) })]));
  assert.deepEqual(zero.pieces[1].transitionIn, { type: 'cut', duration: 0 });
  const cutWithLength = planJob(job([clip(), clip({ demoStart: 200, demoEnd: 205, transitionIn: tr('cut', 2) })]));
  assert.deepEqual(cutWithLength.pieces[1].transitionIn, { type: 'cut', duration: 0 });
  near(cutWithLength.duration, 15);
  const bad = planJob(job([clip(), clip({ demoStart: 200, demoEnd: 205, transitionIn: { type: 'fade', duration: NaN } })]));
  assert.deepEqual(bad.pieces[1].transitionIn, { type: 'cut', duration: 0 });
});

// ------------------------------------------------------------------ speed

test('speed line with hard changes: the span plays at the set speed, exact length', () => {
  const c = clip({ speed: speed(104, 106, 0.5) });
  near(clipOutputDuration(c), 4 + 4 + 4);
  const segs = buildSegments(c);
  assert.deepEqual(segs.map((s) => [s.speed, s.speedEnd]), [[1, 1], [0.5, 0.5], [1, 1]]);
  for (let i = 1; i < segs.length; i++) near(segs[i].outStart, segs[i - 1].outEnd, 1e-12);
  const fast = clip({ speed: speed(104, 108, 2) });
  near(clipOutputDuration(fast), 4 + 2 + 2);
  const plan = planJob(job([c]));
  near(plan.at(5).layers[0].speed, 0.5);
  near(plan.at(5).layers[0].demoTime, 104.5);
  // a clip without a line, or with a line without points, plays at normal speed
  near(clipOutputDuration(clip({ speed: { points: [], keepLength: true } })), 10);
  assert.deepEqual(buildSegments(clip()).map((s) => [s.demoStart, s.demoEnd, s.speed, s.speedEnd]), [[100, 110, 1, 1]]);
});

test('speed line with ramps: the speed runs straight from point to point, exact length', () => {
  const s = 0.25, ramp = 0.4;
  const c = clip({ speed: speed(104, 107, s, ramp) });
  const segs = buildSegments(c);
  assert.deepEqual(segs.map((x) => [x.demoStart, x.demoEnd, x.speed, x.speedEnd]), [
    [100, 104, 1, 1], [104, 104.4, 1, 0.25], [104.4, 106.6, 0.25, 0.25], [106.6, 107, 0.25, 1], [107, 110, 1, 1],
  ]);
  // a straight ramp from v0 to v1 over d demo seconds takes d ln(v1 / v0) / (v1 - v0) on screen
  const rampOut = (ramp * Math.log(1 / s)) / (1 - s);
  near(clipOutputDuration(c), 4 + rampOut + 2.2 / s + rampOut + 3, 1e-9);
  const plan = planJob(job([c]));
  // the speed on screen falls through the ramp, holds, and rises back
  const p = plan.pieces[0];
  let prev = 1;
  for (let d = 104; d <= 104.4; d += 0.02) {
    const v = p.speedAt(p.outAt(d));
    assert.ok(v <= prev + 1e-9 && v >= s - 1e-9, `slowing down at ${d}`);
    near(v, 1 + ((s - 1) * (d - 104)) / ramp, 1e-9, 'straight in demo time');
    prev = v;
  }
  near(p.speedAt(p.outAt(105.5)), s, 1e-12);
  near(p.speedAt(p.outAt(106.8)), (1 + s) / 2, 1e-9);
});

test('speed line: before the first point and after the last the clip plays at their speed', () => {
  const pt = (time: number, v: number) => ({ id: `p${time}`, time, speed: v, easeIn: 0, easeOut: 0 });
  // one point: the whole clip at its speed, wherever the point is
  for (const time of [90, 100, 104, 110, 150]) near(clipOutputDuration(clip({ speed: { points: [pt(time, 0.5)], keepLength: false } })), 20);
  // 2x until 102, a ramp to 0.5x at 104, then 0.5x to the end
  const c = clip({ speed: { points: [pt(102, 2), pt(104, 0.5)], keepLength: false } });
  near(clipOutputDuration(c), 2 / 2 + (2 * Math.log(0.5 / 2)) / (0.5 - 2) + 6 / 0.5, 1e-9);
});

test('speed line: clipped to the clip; bad values ignored; kept inside the allowed range', () => {
  const part = clip({ speed: speed(90, 102, 0.5) });
  near(clipOutputDuration(part), 4 + 8);
  const outside = clip({ speed: speed(50, 60, 0.5) });
  near(clipOutputDuration(outside), 10);
  const pt = (time: number, v: number) => ({ id: `p${time}`, time, speed: v, easeIn: 0, easeOut: 0 });
  const bad = clip({ speed: { points: [pt(NaN, 0.5), null as never, { id: 'x' } as never], keepLength: false } });
  near(clipOutputDuration(bad), 10);
  const noSpeed = clip({ speed: { points: [pt(100, 0), pt(105, NaN), pt(105, -3)], keepLength: false } });
  near(clipOutputDuration(noSpeed), 10, 1e-9, 'a speed that is not one is normal speed');
  const slow = clip({ speed: { points: [pt(100, 1), pt(100, 0.001), pt(101, 0.001), pt(101, 1)], keepLength: false } });
  near(clipOutputDuration(slow), 1 / SPEED_MIN + 9);
  const fast = clip({ speed: { points: [pt(100, 100), pt(108, 100), pt(108, 1)], keepLength: false } });
  near(clipOutputDuration(fast), 8 / SPEED_MAX + 2);
  // points out of order are put in order; a hard change keeps the order of its two points
  const mixed = clip({ speed: { points: [pt(106, 0.5), pt(104, 1), pt(104, 0.5), pt(106, 1)], keepLength: false } });
  near(clipOutputDuration(mixed), 4 + 4 + 4);
});

test('the speed line carries across a cut inside a highlight (it follows the demo)', () => {
  const line = speed(103, 108, 0.5, 0.5);
  const a = clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, speed: line });
  const b = clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, speed: line });
  const whole = clip({ demoStart: 100, demoEnd: 110, speed: line });
  near(planJob(job([a, b])).duration, clipOutputDuration(whole), 1e-9);
  const plan = planJob(job([a, b]));
  near(plan.at(plan.pieces[1].outStart).layers[0].speed, 0.5, 1e-9, 'no ramp at the cut');
  // a cut in the middle of a ramp: both halves play their part of it
  const c = clip({ demoStart: 100, demoEnd: 103.3, speed: line }), d = clip({ demoStart: 103.3, demoEnd: 110, speed: line });
  near(clipOutputDuration(c) + clipOutputDuration(d), clipOutputDuration(whole), 1e-9);
  near(planJob(job([c, d])).pieces[1].speedAt(0), 0.7, 1e-9, 'the second half starts at the speed the ramp has at the cut');
});

// ------------------------------------------------------------------ demoAt / outAt

test('demoAt / outAt round trip, monotonic inside clips, incoming clip past half a transition', () => {
  const plan = planJob(job([
    clip({ speed: speed(103, 105, 0.3, 0.2) }),
    clip({ demoStart: 200, demoEnd: 206, transitionIn: tr('fade') }),
    clip({ demoStart: 300, demoEnd: 305, transitionIn: tr('cut', 0) }),
    clip({ demoStart: 400, demoEnd: 404, transitionIn: tr('whip'), speed: speed(401, 402, 2) }),
  ]));
  let prev: { clip: number; demo: number } | null = null;
  for (let t = 0; t < plan.duration; t += 0.013) {
    const d = plan.demoAt(t)!;
    near(plan.outAt(d.clip, d.demo), t, 1e-6, `outAt(demoAt(${t}))`);
    if (prev && prev.clip === d.clip) assert.ok(d.demo >= prev.demo - 1e-9, 'monotonic');
    if (prev) assert.ok(d.clip >= prev.clip, 'clips in order');
    prev = d;
  }
  // inside a clip (away from transitions) demoAt(outAt) is the identity
  for (const [c, d] of [[0, 101], [0, 103.5], [0, 104.95], [1, 203], [2, 302], [3, 401.5]] as [number, number][]) {
    const r = plan.demoAt(plan.outAt(c, d))!;
    assert.equal(r.clip, c);
    near(r.demo, d, 1e-9);
  }
  // during the fade into clip 1: the outgoing clip until half way, then the incoming one
  const p1 = plan.pieces[1];
  const half = p1.transitionIn.duration / 2;
  assert.equal(plan.demoAt(p1.outStart + half * 0.9)!.clip, 0);
  assert.equal(plan.demoAt(p1.outStart + half * 1.1)!.clip, 1);
  near(plan.outAt(1, 200), p1.outStart, 1e-9, 'first frame of a clip is where its transition starts');
  // clamped to the clip
  near(plan.outAt(1, 150), p1.outStart, 1e-9);
  near(plan.outAt(1, 999), p1.outEnd, 1e-9);
  near(plan.outAt(9, 0), plan.duration, 1e-9, 'unknown clip: the end');
});

test('outAt of a clip with nothing to show is where the next clip starts', () => {
  const plan = planJob(job([clip(), clip({ demoStart: 200, demoEnd: 200 }), clip({ demoStart: 300, demoEnd: 303 })]));
  near(plan.outAt(1, 200), plan.pieces[1].outStart);
  assert.equal(plan.pieces[1].clipIndex, 2);
});

// ------------------------------------------------------------------ field of view

test('field of view: eased from key to key, 90 outside, the first person view only', () => {
  const f = fovFx('f', [fk(102, 90), fk(102.5, 45), fk(105.5, 45), fk(106, 90)]);
  const plan = planJob(job([clip({ effects: [f] })]));
  const at = (t: number) => plan.at(t).layers[0];
  near(at(1.9).fov, 90);
  near(at(2).fov, 90, 1e-9, 'starts at 90');
  const q = at(2.25).fov;
  near(q, 67.5, 1e-6, 'half way in');
  assert.ok(at(2.1).fov > at(2.2).fov && at(2.2).fov > at(2.4).fov, 'falls on the way in');
  near(at(2.5).fov, 45, 1e-9);
  near(at(4).fov, 45, 1e-9, 'holds between two equal keys');
  near(at(5.5).fov, 45, 1e-9);
  assert.ok(at(5.8).fov > 45 && at(5.8).fov < 90);
  near(at(6).fov, 90, 1e-9, 'back to 90 after the last key');
  for (let t = 0; t < 10; t += 0.01) assert.ok(at(t).fov >= 45 - 1e-9 && at(t).fov <= 90 + 1e-9, `never past a key's value (${t})`);
  // keys are demo times: under slow motion the ease takes longer on screen
  const slow = planJob(job([clip({ speed: speed(100, 110, 0.5), effects: [f] })]));
  near(slow.at(slow.outAt(0, 102.5)).layers[0].fov, 45, 1e-6);
  near(slow.outAt(0, 102.5) - slow.outAt(0, 102), 1, 1e-9);
  // one key: that value over the effect's span, hard at its edges
  const one = planJob(job([clip({ effects: [fovFx('o', [fk(103, 30)], 103, 105)] })]));
  near(one.at(2.99).layers[0].fov, 90);
  near(one.at(3).layers[0].fov, 30);
  near(one.at(4.99).layers[0].fov, 30);
  near(one.at(5).layers[0].fov, 90);
  near(plan.pieces[0].fovAt(104), 45);
  near(plan.pieces[0].fovAt(101), 90);
});

test('field of view: later effect wins, bad effects ignored, a cut effect keeps its shape', () => {
  const a = fovFx('a', [fk(101, 60)], 101, 109);
  const b = fovFx('b', [fk(104, 30)], 104, 106);
  const plan = planJob(job([clip({ effects: [a, b] })]));
  near(plan.at(3).layers[0].fov, 60);
  near(plan.at(5).layers[0].fov, 30);
  near(planJob(job([clip({ effects: [b, a] })])).at(5).layers[0].fov, 60, 1e-9, 'order decides');
  const bad = planJob(job([clip({ effects: [
    { id: 'n', type: 'fov', start: 104, end: 106, keys: [] },
    { id: 'm', type: 'fov', start: 104, end: 106, keys: [fk(NaN, 30)] },
    fovFx('r', [fk(104, 30)], 107, 106),
  ] })]));
  near(bad.at(5).layers[0].fov, 90);
  // values outside the limits are held to them
  near(planJob(job([clip({ effects: [fovFx('w', [fk(104, 500)], 104, 106)] })])).at(5).layers[0].fov, 150);
  // an effect across the cut between two pieces of a clip: both pieces have all its keys, so the
  // picture goes on over the cut as if there were none
  const z = fovFx('z', [fk(103, 90), fk(104, 40), fk(107, 40), fk(108, 90)]);
  const whole = planJob(job([clip({ effects: [z] })]));
  const cut = planJob(job([
    clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, effects: [z] }),
    clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, effects: [z] }),
  ]));
  for (let t = 0; t < 10; t += 0.07) near(cut.at(t).layers[0].fov, whole.at(t).layers[0].fov, 1e-9, `t ${t}`);
});

test('field of view: a camera of another player keeps it, a path camera has its own', () => {
  const effects: HighlightEffect[] = [
    fovFx('f', [fk(100, 50)], 100, 110),
    { id: 'v', type: 'camera', start: 102, end: 104, mode: 'victim', slot: 4 },
    pathFx('p', [ck(105, [0, 0, 0], [0, 0, 0], 70), ck(107, [100, 0, 0], [0, 0, 0], 110)]),
  ];
  const plan = planJob(job([clip({ effects })]));
  near(plan.at(1).layers[0].fov, 50);
  near(plan.at(3).layers[0].fov, 50, 1e-9, 'first person of the victim');
  near(plan.at(5).layers[0].fov, 70, 1e-9, 'the path key, not the effect');
  near(plan.at(6).layers[0].fov, 90, 1e-9, 'half way between the path keys');
  near(plan.at(8).layers[0].fov, 50);
});

// ------------------------------------------------------------------ x-ray

test('x-ray: no base x-ray; strength scales the effect; steady has soft edges', () => {
  const plain = planJob(job([clip()]));
  for (let t = 0; t < 10; t += 0.5) assert.equal(plain.at(t).layers[0].xray, false);
  const x: HighlightEffect = { id: 'x', type: 'xray', start: 102, end: 106, strength: 0.6, look: 'steady' };
  const plan = planJob(job([clip({ effects: [x] })]));
  const l = plan.at(4).layers[0];
  assert.equal(l.xray, true);
  near(l.xrayStrength, 0.6, 1e-9);
  near(l.xrayGlow, 0);
  assert.ok(plan.at(2.02).layers[0].xrayStrength < 0.6, 'fades in');
  assert.equal(plan.at(1.9).layers[0].xray, false);
  assert.equal(plan.at(6.1).layers[0].xray, false);
  const off = planJob(job([clip({ effects: [{ ...x, strength: 0 }] })]));
  assert.equal(off.at(4).layers[0].xray, false);
  const bad = planJob(job([clip({ effects: [{ ...x, strength: 7 }] })]));
  near(bad.at(4).layers[0].xrayStrength, 1, 1e-9, 'clamped to 1');
});

test('x-ray flash: pops in bright, holds, fades out by its end; strength scales it', () => {
  const x: HighlightEffect = { id: 'x', type: 'xray', start: 102, end: 104, strength: 0.5, look: 'flash' };
  const plan = planJob(job([clip({ effects: [x] })]));
  const at = (t: number) => plan.at(t).layers[0];
  assert.ok(at(2.01).xrayGlow > 0.5, 'bright start');
  near(at(2.3).xrayStrength, 0.5, 1e-9, 'held at the effect strength');
  assert.ok(at(3.5).xrayStrength < 0.5 && at(3.5).xrayStrength > 0, 'fading');
  assert.ok(at(3.99).xrayStrength < 0.01, 'almost gone at the end');
  // same envelope as xrayLevel
  const lv = xrayLevel({ start: 2, end: 4, look: 'flash' }, 2.7);
  near(at(2.7).xrayStrength, lv.strength * 0.5, 1e-9);
});

test('x-ray: the later effect wins where they overlap; a cut one keeps its shape', () => {
  const a: HighlightEffect = { id: 'a', type: 'xray', start: 101, end: 109, strength: 1, look: 'steady' };
  const b: HighlightEffect = { id: 'b', type: 'xray', start: 104, end: 106, strength: 0.3, look: 'steady' };
  near(planJob(job([clip({ effects: [a, b] })])).at(5).layers[0].xrayStrength, 0.3, 1e-9);
  near(planJob(job([clip({ effects: [b, a] })])).at(5).layers[0].xrayStrength, 1, 1e-9);
  const f: HighlightEffect = { id: 'f', type: 'xray', start: 103, end: 107, strength: 1, look: 'flash' };
  const cut = planJob(job([
    clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, effects: [f] }),
    clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, effects: [f] }),
  ]));
  const whole = planJob(job([clip({ effects: [f] })]));
  for (const t of [3.1, 4.5, 5, 5.5, 6.5]) near(cut.at(t).layers[0].xrayStrength, whole.at(t).layers[0].xrayStrength, 1e-9, `t ${t}`);
  assert.equal(cut.at(5.01).layers[0].xrayGlow, 0, 'no second flash after the cut');
});

// ------------------------------------------------------------------ hud and camera

test('hud: status, kill feed and crosshair on by default; a hud effect sets them for its span', () => {
  const h: HighlightEffect = { id: 'h', type: 'hud', start: 103, end: 105, hud: false, killFeed: true, crosshair: false };
  const plan = planJob(job([clip({ effects: [h] })]));
  assert.deepEqual(plan.at(1).layers[0].hud, { status: true, killFeed: true, crosshair: true });
  assert.deepEqual(plan.at(4).layers[0].hud, { status: false, killFeed: true, crosshair: false });
  assert.deepEqual(plan.at(5.01).layers[0].hud, { status: true, killFeed: true, crosshair: true });
  const later: HighlightEffect = { id: 'h2', type: 'hud', start: 104, end: 106, hud: true, killFeed: false, crosshair: true };
  const both = planJob(job([clip({ effects: [h, later] })]));
  assert.deepEqual(both.at(4.5).layers[0].hud, { status: true, killFeed: false, crosshair: true }, 'later wins');
  assert.deepEqual(both.at(3.5).layers[0].hud, { status: false, killFeed: true, crosshair: false });
  // under slow motion the window follows the demo span
  const slow = planJob(job([clip({ speed: speed(102, 106, 0.5), effects: [h] })]));
  assert.equal(slow.at(slow.outAt(0, 103) + 0.01).layers[0].hud.status, false);
  assert.equal(slow.at(slow.outAt(0, 105) + 0.01).layers[0].hud.status, true);
});

test('camera: pov / victim show another player, a one-key path a still camera; HUD stays the clip player\'s', () => {
  const origin: Vec3 = [10, 20, 30], angles: Vec3 = [5, 90, 0];
  const effects: HighlightEffect[] = [
    { id: 'v', type: 'camera', start: 102, end: 104, mode: 'victim', slot: 4 },
    pathFx('f', [ck(105, origin, angles)], 105, 107),
    { id: 'p', type: 'camera', start: 108, end: 109, mode: 'pov', slot: 2 },
    { id: 'bad', type: 'camera', start: 109, end: 110, mode: 'path', slot: 0 },
  ];
  const plan = planJob(job([clip({ slot: 3, effects })]));
  const at = (t: number) => plan.at(t).layers[0];
  assert.deepEqual(at(1).camera, { mode: 'pov', slot: 3 });
  assert.equal(at(1).firstPerson, true);
  assert.deepEqual(at(3).camera, { mode: 'pov', slot: 4 });
  assert.equal(at(3).hudSlot, 3);
  assert.equal(at(3).hud.crosshair, true, 'first person keeps the crosshair');
  assert.deepEqual(at(6).camera, { mode: 'free', origin, angles, fov: 90 });
  assert.deepEqual(at(5).camera, at(6.99).camera, 'still for the whole span');
  assert.equal(at(6).firstPerson, false);
  assert.equal(at(6).hud.crosshair, false, 'no crosshair from a path camera');
  assert.equal(at(6).hud.status, true);
  assert.equal(at(6).hudSlot, 3);
  assert.deepEqual(at(8.5).camera, { mode: 'pov', slot: 2 });
  assert.deepEqual(at(9.5).camera, { mode: 'pov', slot: 3 }, 'a path without keys is ignored');
  // later wins
  const two = planJob(job([clip({ effects: [effects[0], { id: 'x', type: 'camera', start: 103, end: 104, mode: 'pov', slot: 7 }] })]));
  assert.deepEqual(two.at(3.5).layers[0].camera, { mode: 'pov', slot: 7 });
  assert.deepEqual(two.at(2.5).layers[0].camera, { mode: 'pov', slot: 4 });
});

test('camera path: every frame gets the path camera of its demo time', () => {
  const keys = [ck(102, [0, 0, 64], [0, 0, 0], 90), ck(104, [200, 0, 64], [10, 90, 0], 60), ck(107, [200, 300, 128], [20, 180, 0], 100)];
  const p = pathFx('p', keys);
  const plan = planJob(job([clip({ slot: 3, effects: [p] })]));
  const at = (t: number) => plan.at(t).layers[0];
  assert.deepEqual(at(1.99).camera, { mode: 'pov', slot: 3 }, 'first person before the first key');
  assert.deepEqual(at(7).camera, { mode: 'pov', slot: 3 }, 'and after the last');
  // on the keys
  const first = at(2).camera, mid = at(4).camera;
  assert.ok(first.mode === 'free' && mid.mode === 'free');
  assert.deepEqual(first.origin, [0, 0, 64]);
  near(mid.origin[0], 200, 1e-6); near(mid.origin[1], 0, 1e-6); near(mid.angles[1], 90, 1e-6); near(mid.fov!, 60, 1e-9);
  // between them: exactly what the path gives at that demo time, frame by frame at 30 fps
  for (let f = 2 * 30; f < 7 * 30; f++) {
    const t = f / 30;
    const l = at(t);
    const pose = evalPath(keys, l.demoTime)!;
    assert.deepEqual(l.camera, { mode: 'free', origin: pose.origin, angles: pose.angles, fov: pose.fov }, `frame ${f}`);
    near(l.fov, pose.fov, 1e-12);
    assert.equal(l.firstPerson, false);
  }
  // the camera moves from frame to frame
  const a = at(2.5).camera, b = at(2.5 + 1 / 30).camera;
  assert.ok(a.mode === 'free' && b.mode === 'free' && b.origin[0] > a.origin[0]);
  // under slow motion the same demo time gives the same camera, later on screen
  const slow = planJob(job([clip({ slot: 3, speed: speed(100, 110, 0.5), effects: [p] })]));
  assert.deepEqual(slow.at(slow.outAt(0, 103)).layers[0].camera, plan.at(plan.outAt(0, 103)).layers[0].camera);
  near(slow.outAt(0, 103), 6, 1e-9);
  // the plan's own camera function, used for the sound's listener too
  assert.deepEqual(plan.pieces[0].cameraAt(103), plan.at(3).layers[0].camera);
  // a later camera effect inside the path wins while it lasts
  const two = planJob(job([clip({ slot: 3, effects: [p, { id: 'v', type: 'camera', start: 103, end: 104, mode: 'victim', slot: 5 }] })]));
  assert.deepEqual(two.at(3.5).layers[0].camera, { mode: 'pov', slot: 5 });
  assert.equal(two.at(4.5).layers[0].camera.mode, 'free');
});

test('camera path: a path cut by a split shows its part in each piece', () => {
  const keys = [ck(103, [0, 0, 0]), ck(108, [500, 0, 0])];
  const p = pathFx('p', keys);
  const whole = planJob(job([clip({ effects: [p] })]));
  const cut = planJob(job([
    clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, effects: [p] }),
    clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, effects: [p] }),
  ]));
  for (let t = 0; t < 10; t += 0.07) assert.deepEqual(cut.at(t).layers[0].camera, whole.at(t).layers[0].camera, `t ${t}`);
  assert.deepEqual(cut.pieces.map((x) => x.cameras.map((w) => [w.demoStart, w.demoEnd])), [[[103, 105]], [[105, 108]]]);
});

test('effects outside the clip are left out; spans are clipped to it', () => {
  const effects: HighlightEffect[] = [
    { id: 'x', type: 'xray', start: 50, end: 60, strength: 1, look: 'steady' },
    { id: 'h', type: 'hud', start: 90, end: 101, hud: false, killFeed: false, crosshair: false },
    { id: 'c', type: 'camera', start: 109, end: 200, mode: 'pov', slot: 5 },
  ];
  const plan = planJob(job([clip({ effects })]));
  const p = plan.pieces[0];
  assert.equal(p.xray.length, 0);
  assert.deepEqual(p.huds.map((w) => [w.demoStart, w.demoEnd]), [[100, 101]]);
  assert.deepEqual(p.cameras.map((w) => [w.demoStart, w.demoEnd]), [[109, 110]]);
  assert.equal(plan.at(0.5).layers[0].hud.status, false);
  assert.equal(plan.at(1.5).layers[0].hud.status, true);
  assert.deepEqual(plan.at(9.5).layers[0].camera, { mode: 'pov', slot: 5 });
});

test('kills inside the clip get output times', () => {
  const plan = planJob(job([clip({ killTimes: [95, 104, 102, 112], speed: speed(101, 103, 0.5) })]));
  const p = plan.pieces[0];
  assert.deepEqual(p.killDemo, [102, 104]);
  near(p.killOut[0], 1 + 2);
  near(p.killOut[1], 1 + 4 + 1);
});

test('frame spec is a pure function of t', () => {
  const effects: HighlightEffect[] = [
    fovFx('z', [fk(103, 90), fk(103.4, 50), fk(105.6, 50), fk(106, 90)]),
    pathFx('p', [ck(107, [0, 0, 0], [0, 350, 0]), ck(108, [50, 60, 70], [10, 20, 0], 70), ck(109.5, [90, 0, 0], [0, 100, 5])]),
    { id: 'x', type: 'xray', start: 101, end: 103, strength: 0.8, look: 'flash' },
  ];
  const j = job([clip({ effects, speed: speed(102, 104, 0.3, 0.3) }), clip({ demoStart: 200, demoEnd: 206, transitionIn: tr('glitch') })]);
  const a = planJob(j), b = planJob(j);
  for (let t = 0; t < a.duration; t += 0.37) {
    const sa: FrameSpec = a.at(t), sb: FrameSpec = b.at(t);
    assert.deepEqual(JSON.parse(JSON.stringify(sa)), JSON.parse(JSON.stringify(sb)));
    assert.deepEqual(JSON.parse(JSON.stringify(a.at(t))), JSON.parse(JSON.stringify(sa)));
  }
});

// ------------------------------------------------------------------ sound plan

function fakeTimeline(): DemoTimeline {
  return {
    info: { recorderSlot: 1 },
    sample: () => ({ time: 0, frameIndex: 0, players: [], entities: [], pov: { origin: [1, 1, 1], angles: [0, 0, 0], viewEntity: 1 } }),
    playerAt: (slot: number) => ({ slot, origin: [slot * 100, 0, 0], viewAngles: [0, slot, 0], ducking: false }),
  } as unknown as DemoTimeline;
}

/** The grouping rule of GameAudio.renderOffline: a segment joins the run started last when it
 *  continues it in output and demo time, otherwise it starts a new run (sounds re-triggered). */
function mixerRuns(segments: ReturnType<typeof buildAudioPlan>['segments']) {
  const segs = [...segments].filter((s) => s.outEnd > s.outStart).sort((x, y) => x.outStart - y.outStart);
  const runs: (typeof segs)[] = [];
  for (const s of segs) {
    const run = runs[runs.length - 1];
    const prev = run ? run[run.length - 1] : null;
    if (prev && Math.abs(s.outStart - prev.outEnd) < 1e-3 && Math.abs(s.demoAt(s.outStart) - prev.demoAt(prev.outEnd)) < 0.05) run.push(s);
    else runs.push([s]);
  }
  return runs;
}

test('audio plan: each clip covered, crossfades equal power, hard start and end, no music', () => {
  const j = job([clip(), clip({ demoStart: 200, demoEnd: 206, transitionIn: tr('fade') }), clip({ demoStart: 300, demoEnd: 304, transitionIn: tr('dip_black') })]);
  const plan = planJob(j);
  const ap = buildAudioPlan(j, plan, null, 48000);
  near(ap.duration, plan.duration);
  assert.equal(ap.sampleRate, 48000);
  for (const p of plan.pieces) {
    const own = ap.segments.filter((s) => { const d = s.demoAt((s.outStart + s.outEnd) / 2); return d >= p.clip.demoStart && d <= p.clip.demoEnd; }).sort((x, y) => x.outStart - y.outStart);
    near(own[0].outStart, p.outStart, 1e-9);
    near(own[own.length - 1].outEnd, p.outEnd, 1e-9);
    for (let i = 1; i < own.length; i++) near(own[i].outStart, own[i - 1].outEnd, 1e-9);
  }
  const gains = (t: number) => ap.segments.filter((s) => t >= s.outStart && t < s.outEnd).map((s) => s.gain);
  assert.deepEqual(gains(0), [1], 'full from the first frame');
  assert.deepEqual(gains(plan.duration - 1e-3), [1], 'full to the last frame');
  for (const p of plan.pieces.slice(1)) {
    const g = gains(p.outStart + p.transitionIn.duration / 2);
    assert.equal(g.length, 2);
    near(g[0] ** 2 + g[1] ** 2, 1, 1e-9, 'equal power');
    near(g[0], CROSSFADE_GAIN);
  }
  assert.equal(mixerRuns(ap.segments).length, 3, 'one run per clip: sounds are not restarted in crossfades');
});

test('audio plan: follows the clip speed, and a cut inside a highlight keeps one run', () => {
  const line = speed(103, 107, 0.5, 0.3);
  const a = clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, speed: line });
  const b = clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, speed: line });
  const j = job([a, b]);
  const plan = planJob(j);
  const ap = buildAudioPlan(j, plan, null);
  for (let t = 0; t < plan.duration; t += 0.05) {
    const seg = ap.segments.find((s) => t >= s.outStart && t < s.outEnd)!;
    near(seg.demoAt(t), plan.demoAt(t)!.demo, 1e-9, `t ${t}`);
  }
  assert.equal(mixerRuns(ap.segments).length, 1, 'continuous demo time: the sounds carry on over the cut');
  near(ap.segments[0].demoAt(plan.outAt(0, 104)), 104, 1e-9);
});

test('audio plan: the listener is the camera in use', () => {
  const tl = fakeTimeline();
  const origin: Vec3 = [5, 6, 7], angles: Vec3 = [1, 2, 3];
  const j = job([clip({ slot: 2, effects: [
    { id: 'v', type: 'camera', start: 102, end: 104, mode: 'victim', slot: 3 },
    pathFx('f', [ck(105, origin, angles)], 105, 107),
    { id: 'r', type: 'camera', start: 108, end: 109, mode: 'pov', slot: 1 },
  ] })]);
  const plan = planJob(j);
  const ap = buildAudioPlan(j, plan, tl);
  const listener = (t: number) => ap.segments.find((s) => t >= s.outStart && t < s.outEnd)!.listenerAt(t);
  assert.deepEqual(listener(1), { origin: [200, 0, 17], angles: [0, 2, 0], slot: 2 });
  assert.deepEqual(listener(3), { origin: [300, 0, 17], angles: [0, 3, 0], slot: 3 });
  assert.deepEqual(listener(6), { origin, angles, slot: null });
  assert.deepEqual(listener(8.5), { origin: [1, 1, 1], angles: [0, 0, 0], slot: 1 }, 'the recorder hears from the exact demo camera');
  assert.deepEqual(buildAudioPlan(j, plan, null).segments[0].listenerAt(1), { origin: [0, 0, 0], angles: [0, 0, 0], slot: null });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
