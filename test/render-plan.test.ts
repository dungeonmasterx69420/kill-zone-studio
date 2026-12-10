// Unit tests for the render planner (src/clips/plan.ts) and the sound plan (src/clips/audioplan.ts).
// Run with:  node test/render-plan.test.ts
import assert from 'node:assert/strict';
import type { DemoTimeline, Vec3 } from '../src/contract/types.ts';
import type { HighlightEffect, RenderClip, RenderJob, StitchTransition } from '../src/highlights/types.ts';
import { TRANSITION_SECONDS } from '../src/highlights/types.ts';
import { buildSegments, clipOutputDuration, planJob, PLAN_DEFAULTS, xrayLevel, zoomLevel, type FrameSpec } from '../src/clips/plan.ts';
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
const speed = (start: number, end: number, s: number, ramp = 0, id = 's'): HighlightEffect => ({ id, type: 'speed', start, end, speed: s, ramp });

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

test('speed without ramp: the span plays at the set speed, exact length', () => {
  const c = clip({ effects: [speed(104, 106, 0.5)] });
  near(clipOutputDuration(c), 4 + 4 + 4);
  const segs = buildSegments(c);
  assert.deepEqual(segs.map((s) => s.speed), [1, 0.5, 1]);
  for (let i = 1; i < segs.length; i++) near(segs[i].outStart, segs[i - 1].outEnd, 1e-12);
  const fast = clip({ effects: [speed(104, 108, 2)] });
  near(clipOutputDuration(fast), 4 + 2 + 2);
  const plan = planJob(job([c]));
  near(plan.at(5).layers[0].speed, 0.5);
  near(plan.at(5).layers[0].demoTime, 104.5);
});

test('speed with ramp: eases from 1 to the speed and back in steps, exact length', () => {
  const s = 0.25, ramp = 0.4;
  const c = clip({ effects: [speed(104, 107, s, ramp)] });
  const segs = buildSegments(c);
  // expected length: the sum of each demo stretch over its speed
  near(clipOutputDuration(c), segs.reduce((n, x) => n + (x.demoEnd - x.demoStart) / x.speed, 0), 1e-9);
  const k = segs.length;
  assert.ok(k >= 2 + 2 * PLAN_DEFAULTS.rampMinSteps + 1, `stepped ramps (${k} segments)`);
  const inside = segs.filter((x) => x.demoStart >= 104 - 1e-9 && x.demoEnd <= 107 + 1e-9);
  // steps fall towards the speed, hold, then rise back
  const speeds = inside.map((x) => x.speed);
  const lowest = speeds.indexOf(Math.min(...speeds));
  for (let i = 1; i <= lowest; i++) assert.ok(speeds[i] < speeds[i - 1], 'slowing down');
  for (let i = lowest + 1; i < speeds.length; i++) assert.ok(speeds[i] > speeds[i - 1], 'speeding up');
  near(Math.min(...speeds), s);
  for (const x of speeds) assert.ok(x >= s - 1e-12 && x < 1);
  near(inside[0].demoStart, 104, 1e-9);
  near(inside[lowest].demoStart, 104 + ramp, 1e-9, 'ramp in takes `ramp` demo seconds');
  near(inside[lowest].demoEnd, 107 - ramp, 1e-9);
  // a ramp longer than half the span is shortened so both fit
  const tight = buildSegments(clip({ effects: [speed(104, 105, 0.5, 3)] }));
  near(tight.filter((x) => x.speed < 1).reduce((n, x) => n + x.demoEnd - x.demoStart, 0), 1, 1e-9);
});

test('speed: where speed effects overlap the slowest wins, no double counting', () => {
  const c = clip({ effects: [speed(102, 106, 0.5, 0, 'a'), speed(104, 108, 0.25, 0, 'b'), speed(101, 109, 2, 0, 'c')] });
  const segs = buildSegments(c);
  assert.deepEqual(segs.map((x) => [x.demoStart, x.demoEnd, x.speed]), [
    [100, 101, 1], [101, 102, 2], [102, 104, 0.5], [104, 108, 0.25], [108, 109, 2], [109, 110, 1],
  ]);
  near(clipOutputDuration(c), 1 + 0.5 + 4 + 16 + 0.5 + 1);
});

test('speed: clipped to the clip; bad values ignored; clamped to the allowed range', () => {
  const part = clip({ effects: [speed(90, 102, 0.5)] });
  near(clipOutputDuration(part), 4 + 8);
  const outside = clip({ effects: [speed(50, 60, 0.5)] });
  near(clipOutputDuration(outside), 10);
  const bad = clip({ effects: [speed(102, 104, 0), speed(102, 104, NaN), speed(104, 102, 0.5), speed(102, 104, 1), speed(NaN, 104, 0.5)] });
  near(clipOutputDuration(bad), 10);
  const slow = clip({ effects: [speed(100, 101, 0.001)] });
  near(clipOutputDuration(slow), 1 / PLAN_DEFAULTS.minSpeed + 9);
  const fast = clip({ effects: [speed(100, 108, 100)] });
  near(clipOutputDuration(fast), 8 / PLAN_DEFAULTS.maxSpeed + 2);
});

test('speed ramps carry across a cut inside a highlight (they follow the demo span)', () => {
  const eff = speed(103, 108, 0.5, 0.5);
  const a = clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, effects: [eff] });
  const b = clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, effects: [eff] });
  const whole = clip({ demoStart: 100, demoEnd: 110, effects: [eff] });
  near(planJob(job([a, b])).duration, clipOutputDuration(whole), 1e-9);
  const plan = planJob(job([a, b]));
  near(plan.at(plan.pieces[1].outStart).layers[0].speed, 0.5, 1e-9, 'no ramp at the cut');
});

// ------------------------------------------------------------------ demoAt / outAt

test('demoAt / outAt round trip, monotonic inside clips, incoming clip past half a transition', () => {
  const plan = planJob(job([
    clip({ effects: [speed(103, 105, 0.3, 0.2)] }),
    clip({ demoStart: 200, demoEnd: 206, transitionIn: tr('fade') }),
    clip({ demoStart: 300, demoEnd: 305, transitionIn: tr('cut', 0) }),
    clip({ demoStart: 400, demoEnd: 404, transitionIn: tr('whip'), effects: [speed(401, 402, 2)] }),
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

// ------------------------------------------------------------------ zoom

test('zoom: eases in over `ease` output seconds, holds `amount`, eases out', () => {
  const z: HighlightEffect = { id: 'z', type: 'zoom', start: 102, end: 106, amount: 2, x: 0.5, y: 0.5, ease: 0.5 };
  const plan = planJob(job([clip({ effects: [z] })]));
  const at = (t: number) => plan.at(t).layers[0];
  near(at(1.9).zoom, 1);
  near(at(2).zoom, 1, 1e-9, 'starts at 1');
  const q = at(2.25).zoom;
  assert.ok(q > 1 && q < 2, `half way in (${q})`);
  near(at(2.5).zoom, 2, 1e-9);
  near(at(4).zoom, 2, 1e-9);
  near(at(5.5).zoom, 2, 1e-9);
  assert.ok(at(5.8).zoom < 2 && at(5.8).zoom > 1);
  near(at(6).zoom, 1);
  for (let t = 2; t < 6; t += 0.05) assert.deepEqual(at(t).focus, [0.5, 0.5], 'centre stays centre');
  // ease covers output seconds: under slow motion the ease takes the same output time
  const slow = planJob(job([clip({ effects: [speed(100, 110, 0.5), z] })]));
  const s0 = slow.outAt(0, 102);
  near(slow.at(s0 + 0.5).layers[0].zoom, 2, 1e-9);
  assert.ok(slow.at(s0 + 0.25).layers[0].zoom < 2);
  // ease clamped to a third of the window
  const short = planJob(job([clip({ effects: [{ ...z, start: 102, end: 102.6, ease: 5 }] })]));
  near(short.at(2.2).layers[0].zoom, 2, 1e-9, 'full at a third');
  near(short.at(2.3).layers[0].zoom, 2, 1e-9);
});

test('zoom: moves towards its point and never shows an edge of the picture', () => {
  const plan = planJob(job([clip({ effects: [{ id: 'z', type: 'zoom', start: 102, end: 106, amount: 2, x: 0.7, y: 0.4, ease: 0.5 }] })]));
  const full = plan.at(4).layers[0];
  near(full.focus[0], 0.7, 1e-9);
  near(full.focus[1], 0.4, 1e-9);
  const halfway = plan.at(2.25).layers[0];
  assert.ok(halfway.focus[0] > 0.5 && halfway.focus[0] < 0.7, 'on the way');
  // a corner: the pan is clamped so the zoomed picture still covers the frame
  const corner = planJob(job([clip({ effects: [{ id: 'z', type: 'zoom', start: 102, end: 106, amount: 2.5, x: 1, y: 0, ease: 0.5 }] })]));
  for (let t = 2; t < 6; t += 0.01) {
    const l = corner.at(t).layers[0];
    const half = 0.5 / l.zoom;
    assert.ok(l.focus[0] + half <= 1 + 1e-9 && l.focus[0] - half >= -1e-9, `x edge at ${t}`);
    assert.ok(l.focus[1] - half >= -1e-9 && l.focus[1] + half <= 1 + 1e-9, `y edge at ${t}`);
  }
  near(corner.at(4).layers[0].focus[0], 1 - 0.5 / 2.5, 1e-9);
  near(corner.at(4).layers[0].focus[1], 0.5 / 2.5, 1e-9);
});

test('zoom: later effect wins, bad values ignored, a cut zoom keeps its shape', () => {
  const a: HighlightEffect = { id: 'a', type: 'zoom', start: 101, end: 109, amount: 1.5, x: 0.5, y: 0.5, ease: 0 };
  const b: HighlightEffect = { id: 'b', type: 'zoom', start: 104, end: 106, amount: 3, x: 0.5, y: 0.5, ease: 0 };
  const plan = planJob(job([clip({ effects: [a, b] })]));
  near(plan.at(3).layers[0].zoom, 1.5);
  near(plan.at(5).layers[0].zoom, 3);
  near(planJob(job([clip({ effects: [b, a] })])).at(5).layers[0].zoom, 1.5, 1e-9, 'order decides');
  const bad = planJob(job([clip({ effects: [{ ...b, amount: NaN }, { ...b, id: 'c', amount: 0.5 }, { ...b, id: 'd', start: 107, end: 106 }] })]));
  near(bad.at(5).layers[0].zoom, 1);
  // a zoom running across the cut between two pieces of a highlight: no ease at the cut
  const z: HighlightEffect = { id: 'z', type: 'zoom', start: 103, end: 108, amount: 2, x: 0.5, y: 0.5, ease: 0.5 };
  const cut = planJob(job([
    clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, effects: [z] }),
    clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, effects: [z] }),
  ]));
  near(cut.at(4.99).layers[0].zoom, 2, 1e-9, 'end of the first piece');
  near(cut.at(5).layers[0].zoom, 2, 1e-9, 'start of the second piece');
  const w = zoomLevel({ start: 0, end: 1, amount: 2, x: 0.5, y: 0.5, ease: 0.3, fullStart: -2 }, 0);
  near(w!.zoom, 2, 1e-9, 'zoomLevel counts the cut-off part');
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
  const slow = planJob(job([clip({ effects: [speed(102, 106, 0.5), h] })]));
  assert.equal(slow.at(slow.outAt(0, 103) + 0.01).layers[0].hud.status, false);
  assert.equal(slow.at(slow.outAt(0, 105) + 0.01).layers[0].hud.status, true);
});

test('camera: pov / victim show another player, free a still camera; HUD stays the clip player\'s', () => {
  const origin: Vec3 = [10, 20, 30], angles: Vec3 = [5, 90, 0];
  const effects: HighlightEffect[] = [
    { id: 'v', type: 'camera', start: 102, end: 104, mode: 'victim', slot: 4 },
    { id: 'f', type: 'camera', start: 105, end: 107, mode: 'free', slot: 0, origin, angles },
    { id: 'p', type: 'camera', start: 108, end: 109, mode: 'pov', slot: 2 },
    { id: 'bad', type: 'camera', start: 109, end: 110, mode: 'free', slot: 0 },
  ];
  const plan = planJob(job([clip({ slot: 3, effects })]));
  const at = (t: number) => plan.at(t).layers[0];
  assert.deepEqual(at(1).camera, { mode: 'pov', slot: 3 });
  assert.equal(at(1).firstPerson, true);
  assert.deepEqual(at(3).camera, { mode: 'pov', slot: 4 });
  assert.equal(at(3).hudSlot, 3);
  assert.equal(at(3).hud.crosshair, true, 'first person keeps the crosshair');
  assert.deepEqual(at(6).camera, { mode: 'free', origin, angles });
  assert.equal(at(6).firstPerson, false);
  assert.equal(at(6).hud.crosshair, false, 'no crosshair from a free camera');
  assert.equal(at(6).hud.status, true);
  assert.equal(at(6).hudSlot, 3);
  assert.deepEqual(at(8.5).camera, { mode: 'pov', slot: 2 });
  assert.deepEqual(at(9.5).camera, { mode: 'pov', slot: 3 }, 'a free camera without a place is ignored');
  // later wins
  const two = planJob(job([clip({ effects: [effects[0], { id: 'x', type: 'camera', start: 103, end: 104, mode: 'pov', slot: 7 }] })]));
  assert.deepEqual(two.at(3.5).layers[0].camera, { mode: 'pov', slot: 7 });
  assert.deepEqual(two.at(2.5).layers[0].camera, { mode: 'pov', slot: 4 });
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
  const plan = planJob(job([clip({ killTimes: [95, 104, 102, 112], effects: [speed(101, 103, 0.5)] })]));
  const p = plan.pieces[0];
  assert.deepEqual(p.killDemo, [102, 104]);
  near(p.killOut[0], 1 + 2);
  near(p.killOut[1], 1 + 4 + 1);
});

test('frame spec is a pure function of t', () => {
  const effects: HighlightEffect[] = [
    speed(102, 104, 0.3, 0.3),
    { id: 'z', type: 'zoom', start: 103, end: 106, amount: 2, x: 0.3, y: 0.6, ease: 0.3 },
    { id: 'x', type: 'xray', start: 101, end: 103, strength: 0.8, look: 'flash' },
  ];
  const j = job([clip({ effects }), clip({ demoStart: 200, demoEnd: 206, transitionIn: tr('glitch') })]);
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
  const eff = speed(103, 107, 0.5, 0.3);
  const a = clip({ id: 'h#0', highlightId: 'h', demoStart: 100, demoEnd: 105, effects: [eff] });
  const b = clip({ id: 'h#1', highlightId: 'h', demoStart: 105, demoEnd: 110, effects: [eff] });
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
    { id: 'f', type: 'camera', start: 105, end: 107, mode: 'free', slot: 0, origin, angles },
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
