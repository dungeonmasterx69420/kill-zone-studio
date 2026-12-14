// Motion blur and depth of field: the samples of a frame (src/clips/blur.ts), the focus and the
// lens (src/clips/focus.ts), how the planner hands them out (src/clips/plan.ts), the effects as
// data (src/highlights/edit.ts) and saved records. Run with:
//   node test/blur-focus.test.ts
import assert from 'node:assert/strict';
import type { Vec3 } from '../src/contract/types.ts';
import {
  BLUR_SAMPLES_DEFAULT, BLUR_SAMPLES_MAX, BLUR_SAMPLES_MIN, blurSamples, clampSamples, clampShutter, MOTION_NEAR, MOTION_SAMPLES_MIN, motionSamples,
  sampleTime, SHUTTER_DEFAULT,
} from '../src/clips/blur.ts';
import {
  blurCircle, FOCUS_BLUR_FAR, FOCUS_DEFAULTS, FOCUS_MAX, FOCUS_MIN, focusDepth, LENS_MAX, LENS_WALL_GAP, lensRadius, lensRoom, lensShift,
  makeFocusCurve, resolveFocus, type FocusSpec,
} from '../src/clips/focus.ts';
import type { MoveWorld } from '../src/clips/moves.ts';
import { planJob } from '../src/clips/plan.ts';
import { demoRangeOf, makeSidecar, readSidecar } from '../src/highlights/demoexport.ts';
import {
  cloneEffect, EFFECT_ORDER, effectSummary, fitKeys, focusKey, focusValuesAt, isFocus, isKeyed, keysOf, makeEffect, MIN_PIECE, moveEffect, moveKey,
  newFocus, newItem, putFocusKey, removeKey, resizeEffect, shiftEffect, splitItem, validEffect,
} from '../src/highlights/edit.ts';
import { backupDbFor, checkProject, needsUpgrade } from '../src/highlights/store.ts';
import type { EffectOf, FocusKey, Highlight, HighlightEffect, Movie, RenderClip, RenderJob, SpeedLine } from '../src/highlights/types.ts';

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
const DEG = Math.PI / 180;

function hl(over: Partial<Highlight> = {}): Highlight {
  return {
    id: 'auto:3:5:multi:100.00', kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 5, liveRound: 4,
    kills: [{ time: 100, victim: 7, weapon: 'ak47', headshot: true, tags: ['headshot'] }, { time: 104, victim: 8, weapon: 'ak47', headshot: false, tags: [] }],
    autoStart: 97, autoEnd: 106, start: 97, end: 106, coverage: 1, ...over,
  };
}
function clip(over: Partial<RenderClip> = {}): RenderClip {
  return { id: 'it-1', highlightId: 'h', slot: 3, demoStart: 100, demoEnd: 110, killTimes: [], effects: [], transitionIn: { type: 'cut', duration: 0 }, ...over };
}
function job(clips: RenderClip[], fps = 60): RenderJob {
  return { name: 'x', demoPath: 'x.dem', clips, output: { width: 1280, height: 720, fps, crf: 18 } };
}
const blurFx = (start: number, end: number, shutter: number, id = 'b'): HighlightEffect => ({ id, type: 'blur', start, end, shutter });
const fk = (time: number, slot: number, distance: number, strength: number): FocusKey => ({ id: `k${time}`, time, slot, distance, strength });
const focusFx = (start: number, end: number, keys: FocusKey[], id = 'f'): EffectOf<'focus'> => ({ id, type: 'focus', start, end, keys });
/** A speed line: `s` from `from` on, normal speed before (a hard change). */
const slowFrom = (from: number, s: number): SpeedLine => ({
  keepLength: false,
  points: [{ id: 'p0', time: from, speed: 1, easeIn: 0, easeOut: 0 }, { id: 'p1', time: from, speed: s, easeIn: 0, easeOut: 0 }],
});
/** A world where player `slot` stands `slot * 100` units along +X at height 64 and walks 10 units a second along +Y. */
const world: MoveWorld = {
  headAt: (slot, t) => (slot > 0 && slot < 20 ? [slot * 100, 10 * t, 64] : null),
  yawAt: () => 0,
  trace: () => 1,
};

// ------------------------------------------------------------------ the samples of a frame

test('samples: every step of the shutter time is used once, the frame\'s own moment first', () => {
  for (const n of [1, 2, 8, 16, 24, 32, 64]) {
    const s = blurSamples(n);
    assert.equal(s.length, n);
    assert.equal(s[0].back, 0, 'the first sample is the frame itself');
    assert.deepEqual([...s.map((x) => x.back)].sort((a, b) => a - b), [...Array(n).keys()].map((k) => k / n), `${n}: the steps`);
    assert.ok(s.every((x) => x.back >= 0 && x.back < 1));
  }
  assert.equal(blurSamples(16), blurSamples(16), 'the same samples every time');
});

test('samples: any first few are spread over the shutter time', () => {
  const s = blurSamples(32);
  assert.deepEqual(s.slice(0, 4).map((x) => x.back), [0, 0.5, 0.25, 0.75]);
  // the first eight have one sample in every eighth
  assert.deepEqual([...s.slice(0, 8).map((x) => Math.floor(x.back * 8))].sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('samples: the lens points fill the unit disc evenly around its middle', () => {
  for (const n of [8, 16, 32, 64]) {
    const s = blurSamples(n);
    let cx = 0, cy = 0, r2 = 0;
    for (const { lens } of s) {
      assert.ok(Math.hypot(lens[0], lens[1]) <= 1 + 1e-9, 'inside the lens');
      cx += lens[0] / n;
      cy += lens[1] / n;
      r2 += (lens[0] ** 2 + lens[1] ** 2) / n;
    }
    near(cx, 0, 1e-9, `${n}: middle x`);
    near(cy, 0, 1e-9, `${n}: middle y`);
    // an evenly filled unit disc has a mean squared radius of one half
    near(r2, 0.5, 0.06, `${n}: mean squared radius`);
    // no two points on top of each other
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(Math.hypot(s[i].lens[0] - s[j].lens[0], s[i].lens[1] - s[j].lens[1]) > 0.5 / Math.sqrt(n));
    // every quarter of the disc has its share
    const quarters = [0, 0, 0, 0];
    for (const { lens } of s) quarters[(lens[0] >= 0 ? 0 : 1) + (lens[1] >= 0 ? 0 : 2)]++;
    assert.ok(quarters.every((q) => q >= n / 8), `${n}: quarters ${quarters}`);
  }
  assert.deepEqual(blurSamples(1), [{ back: 0, lens: [0, 0] }], 'one sample is the picture itself');
});

test('samples: where a sample is on the lens says nothing about when it is', () => {
  const s = blurSamples(64);
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const corr = (a: number[], b: number[]) => {
    const ma = mean(a), mb = mean(b);
    const cov = mean(a.map((x, i) => (x - ma) * (b[i] - mb)));
    return cov / Math.sqrt(mean(a.map((x) => (x - ma) ** 2)) * mean(b.map((x) => (x - mb) ** 2)));
  };
  const back = s.map((x) => x.back);
  for (const [name, v] of [['x', s.map((x) => x.lens[0])], ['y', s.map((x) => x.lens[1])], ['radius', s.map((x) => Math.hypot(...x.lens))]] as const) {
    assert.ok(Math.abs(corr(back, v)) < 0.25, `${name}: ${corr(back, v)}`);
  }
});

test('sample counts and shutters are kept inside their limits', () => {
  assert.equal(clampSamples(undefined), BLUR_SAMPLES_DEFAULT);
  assert.equal(clampSamples(NaN), BLUR_SAMPLES_DEFAULT);
  assert.equal(clampSamples(0), BLUR_SAMPLES_MIN);
  assert.equal(clampSamples(1e6), BLUR_SAMPLES_MAX);
  assert.equal(clampSamples(15.6), 16);
  assert.deepEqual([clampShutter(-1), clampShutter(0.3), clampShutter(7), clampShutter('x'), clampShutter(NaN)], [0, 0.3, 1, 0, 0]);
});

test('sample times: a share of one frame before the frame, in video time', () => {
  near(sampleTime(2, 1, 60, 0), 2);
  near(sampleTime(2, 1, 60, 0.5), 2 - 0.5 / 60);
  near(sampleTime(2, 0.5, 60, 0.5), 2 - 0.25 / 60);
  near(sampleTime(2, 0.5, 30, 0.5), 2 - 0.25 / 30);
  near(sampleTime(2, 0, 60, 0.9), 2, 0, 'a closed shutter: every sample is the frame');
  near(sampleTime(2, 5, 60, 0.5), 2 - 0.5 / 60, 1e-12, 'the shutter is never open longer than the frame');
  // with the shutter open for the whole frame the samples of two frames follow each other evenly
  const n = 8, times: number[] = [];
  for (const frame of [10, 11]) for (const s of blurSamples(n)) times.push(sampleTime(frame / 60, 1, 60, s.back));
  times.sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) near(times[i] - times[i - 1], 1 / 60 / n, 1e-12);
});

test('motion blur alone takes as many samples as the picture moves', () => {
  const fovY = 73.74, h = 720;
  assert.equal(motionSamples(32, 0, 0, fovY, h), MOTION_SAMPLES_MIN, 'a still camera: the fewest');
  // 480 pixels of focal length: a turn of 0.1 radians moves the picture 48 pixels, a sample every 2
  assert.equal(motionSamples(32, 0.1, 0, fovY, h), 24);
  assert.equal(motionSamples(32, -0.1, 0, fovY, h), 24, 'either way round');
  assert.equal(motionSamples(32, 0.5, 0, fovY, h), 32, 'a flick: all of them');
  assert.equal(motionSamples(64, 0.5, 0, fovY, h), 64);
  // moving sideways counts as a turn past something MOTION_NEAR units away
  assert.equal(motionSamples(32, 0, 0.1 * MOTION_NEAR, fovY, h), 24);
  // the same turn is as many samples at any picture size, and more when zoomed in
  assert.equal(motionSamples(32, 0.1, 0, fovY, 1080), 24);
  assert.ok(motionSamples(64, 0.05, 0, 20, h) > motionSamples(64, 0.05, 0, fovY, h));
  assert.equal(motionSamples(4, 0, 0, fovY, h), 4, 'never more than the most');
  assert.equal(motionSamples(32, NaN, 0, fovY, h), 32, 'when in doubt: all of them');
});

// ------------------------------------------------------------------ the planner

test('plan: a motion blur effect gives its frames a shutter, the later effect wins', () => {
  const plan = planJob(job([clip({ effects: [blurFx(102, 106, 0.5), blurFx(104, 105, 1, 'b2'), blurFx(108, 109, 7, 'b3')] })]));
  const at = (demo: number) => plan.at(demo - 100).layers[0];
  assert.equal(at(101).shutter, 0);
  assert.equal(at(103).shutter, 0.5);
  assert.equal(at(104.5).shutter, 1);
  assert.equal(at(105.5).shutter, 0.5);
  assert.equal(at(107).shutter, 0);
  assert.equal(at(108.5).shutter, 1, 'a shutter is at most the whole frame');
  assert.equal(at(103).focus, null);
});

test('plan: the samples of a frame are at normal speed a share of a frame apart in the demo', () => {
  const plan = planJob(job([clip({ effects: [blurFx(100, 110, 1)] })]));
  const frame = plan.at(3);
  near(frame.layers[0].demoTime, 103);
  for (const s of blurSamples(16)) {
    const lay = plan.sampleLayer(frame.layers[0], sampleTime(3, frame.layers[0].shutter, 60, s.back));
    near(lay.demoTime, 103 - s.back / 60, 1e-9);
    assert.equal(lay.piece, frame.layers[0].piece);
  }
});

test('plan: through slow motion the samples cover less of the demo, exactly as the speed line says', () => {
  // normal speed to demo 104, a quarter of it from there on
  const plan = planJob(job([clip({ speed: slowFrom(104, 0.25), effects: [blurFx(100, 110, 1)] })]));
  // video second 4 is demo 104; one video second later the demo is at 104.25
  const slow = plan.at(5).layers[0];
  near(slow.demoTime, 104.25);
  near(slow.speed, 0.25);
  for (const back of [0.25, 0.5, 0.9]) near(plan.sampleLayer(slow, sampleTime(5, 1, 60, back)).demoTime, 104.25 - (0.25 * back) / 60, 1e-9, `slow, ${back}`);
  const fast = plan.at(2).layers[0];
  for (const back of [0.25, 0.5, 0.9]) near(plan.sampleLayer(fast, sampleTime(2, 1, 60, back)).demoTime, 102 - back / 60, 1e-9, `normal, ${back}`);
  // a frame right after the change: its samples reach back across it, each at its own speed
  const t = 4 + 0.5 / 60;
  const across = plan.at(t).layers[0];
  near(across.demoTime, 104 + 0.125 / 60, 1e-9);
  near(plan.sampleLayer(across, sampleTime(t, 1, 60, 0.25)).demoTime, 104 + 0.0625 / 60, 1e-9, 'still in the slow part');
  near(plan.sampleLayer(across, sampleTime(t, 1, 60, 0.75)).demoTime, 104 - 0.25 / 60, 1e-9, 'back in the normal part');
});

test('plan: an eased speed ramp: every sample is where the plan has that video time', () => {
  const line: SpeedLine = { keepLength: false, points: [
    { id: 'a', time: 102, speed: 1, easeIn: 0, easeOut: 0.3 }, { id: 'b', time: 104, speed: 0.2, easeIn: 0.3, easeOut: 0 },
  ] };
  const plan = planJob(job([clip({ speed: line, effects: [blurFx(100, 110, 0.5)] })]));
  for (const t of [1.5, 2.4, 3.3, 5, 9]) {
    const layer = plan.at(t).layers[0];
    let last = layer.demoTime;
    for (const back of [0.2, 0.4, 0.6, 0.8]) {
      const st = sampleTime(t, layer.shutter, 60, back);
      const lay = plan.sampleLayer(layer, st);
      near(lay.demoTime, plan.at(st).layers[0].demoTime, 1e-9, `${t}, ${back}`);
      assert.ok(lay.demoTime < last, 'earlier samples are earlier in the demo');
      // never more of the demo than at normal speed, never less than at the slowest
      const span = layer.demoTime - lay.demoTime, video = t - st;
      assert.ok(span <= video + 1e-9 && span >= video * 0.2 - 1e-9, `${t}, ${back}: ${span} of ${video}`);
      last = lay.demoTime;
    }
  }
});

test('plan: samples stay inside their clip and do not look back past a switch of camera', () => {
  const victim: HighlightEffect = { id: 'v', type: 'camera', mode: 'victim', slot: 7, start: 103, end: 105 };
  const second = clip({ id: 'it-2', demoStart: 200, demoEnd: 205, effects: [blurFx(200, 205, 1)] });
  const plan = planJob(job([clip({ effects: [blurFx(100, 110, 1), victim] }), second]));
  // the first frame of the movie and of the second clip: nothing before the clip is mixed in
  const first = plan.at(0).layers[0];
  near(plan.sampleLayer(first, sampleTime(0, 1, 60, 0.9)).demoTime, 100);
  const cut = plan.at(10).layers[0];
  near(cut.demoTime, 200);
  const back = plan.sampleLayer(cut, sampleTime(10, 1, 60, 0.9));
  near(back.demoTime, 200);
  assert.equal(back.clip.id, 'it-2');
  // the frame right after the victim's view starts: every sample is the victim's view
  const t = 3 + 0.2 / 60;
  const layer = plan.at(t).layers[0];
  assert.deepEqual(layer.camera, { mode: 'pov', slot: 7 });
  for (const s of blurSamples(8)) {
    const lay = plan.sampleLayer(layer, sampleTime(t, 1, 60, s.back));
    assert.deepEqual(lay.camera, { mode: 'pov', slot: 7 }, `sample ${s.back}`);
    assert.ok(lay.demoTime >= 103);
  }
  // and right after it ends: every sample is the clip's own player again
  const after = plan.at(5 + 0.2 / 60).layers[0];
  for (const s of blurSamples(8)) {
    const lay = plan.sampleLayer(after, sampleTime(5 + 0.2 / 60, 1, 60, s.back));
    assert.deepEqual(lay.camera, { mode: 'pov', slot: 3 });
    assert.ok(lay.demoTime >= 105);
  }
  const piece = plan.pieces[0];
  assert.deepEqual([piece.cameraSince(101), piece.cameraSince(104), piece.cameraSince(107)], [100, 103, 105]);
});

test('plan: a focus effect gives its frames a focus, with the players looked up at the frame\'s time', () => {
  const fx = focusFx(102, 108, [fk(103, 7, 400, 0.6), fk(105, 8, 400, 0.6), fk(106, 0, 250, 0.6)]);
  const plan = planJob(job([clip({ effects: [fx] })]), world);
  const at = (demo: number) => plan.at(demo - 100).layers[0].focus;
  assert.equal(at(101), null, 'before the effect');
  assert.equal(at(109), null, 'after it');
  // the effect keeps its own span: the first key holds from its start, the last to its end
  assert.deepEqual(at(102.5), { strength: 0.6, targets: [{ weight: 1, point: [700, 1025, 64], distance: 400 }] });
  assert.deepEqual(at(107.5), { strength: 0.6, targets: [{ weight: 1, point: null, distance: 250 }] });
  // half way through the pull both players are in it, each where they are at that moment
  const mid = at(104)!;
  assert.deepEqual(mid.targets.map((t) => [t.weight, t.point]), [[0.5, [700, 1040, 64]], [0.5, [800, 1040, 64]]]);
  // a plan made without the demo, and a player the demo does not know: the key's distance
  assert.deepEqual(planJob(job([clip({ effects: [fx] })])).at(2.5).layers[0].focus!.targets[0], { weight: 1, point: null, distance: 400 });
  const unknown = planJob(job([clip({ effects: [focusFx(100, 110, [fk(100, 99, 300, 1)])] })]), world).at(1).layers[0].focus!;
  assert.deepEqual(unknown.targets[0], { weight: 1, point: null, distance: 300 });
  // strength 0 is no focus at all, so such a frame is drawn once
  assert.equal(planJob(job([clip({ effects: [focusFx(100, 110, [fk(100, 7, 400, 0)])] })]), world).at(1).layers[0].focus, null);
  assert.equal(plan.at(3).layers[0].shutter, 0);
});

test('plan: with motion blur a sample has the focus of its own moment', () => {
  const plan = planJob(job([clip({ effects: [blurFx(100, 110, 1), focusFx(100, 110, [fk(100, 7, 400, 1)])] })]), world);
  const layer = plan.at(3).layers[0];
  const lay = plan.sampleLayer(layer, sampleTime(3, 1, 60, 0.5));
  near(lay.focus!.targets[0].point![1], 10 * (103 - 0.5 / 60), 1e-9);
  near(layer.focus!.targets[0].point![1], 1030, 1e-9);
});

// ------------------------------------------------------------------ the focus over time

test('focus keys: one key holds, the focus is on each key at its time', () => {
  assert.equal(makeFocusCurve([]), null);
  assert.equal(makeFocusCurve(null), null);
  const one = makeFocusCurve([fk(5, 7, 400, 0.5)])!;
  for (const t of [-10, 5, 99]) assert.deepEqual(one.at(t), { strength: 0.5, aims: [{ slot: 7, distance: 400, weight: 1 }] });
  const c = makeFocusCurve([fk(12, 8, 300, 1), fk(10, 7, 400, 0.2), fk(14, 0, 9e9, 0.6)])!;
  assert.deepEqual([c.start, c.end], [10, 14], 'in time order');
  assert.deepEqual(c.at(10), { strength: 0.2, aims: [{ slot: 7, distance: 400, weight: 1 }] });
  assert.deepEqual(c.at(12).aims, [{ slot: 8, distance: 300, weight: 1 }, { slot: 0, distance: FOCUS_MAX, weight: 0 }]);
  near(c.at(12).strength, 1);
  assert.deepEqual(c.at(9), c.at(10), 'before the first key: the first key');
  assert.deepEqual(c.at(20), { strength: 0.6, aims: [{ slot: 0, distance: FOCUS_MAX, weight: 1 }] });
});

test('focus keys: a pull starts and ends at rest and never goes back', () => {
  const c = makeFocusCurve([fk(10, 7, 400, 0.5), fk(12, 8, 400, 0.5)])!;
  let last = -1;
  for (let t = 10; t <= 12.0001; t += 0.05) {
    const s = c.at(t);
    const w = s.aims.length === 2 ? s.aims[1].weight : t >= 12 ? 1 : 0;
    if (s.aims.length === 2) near(s.aims[0].weight + s.aims[1].weight, 1, 1e-12);
    assert.ok(w >= last - 1e-12, `never back at ${t}`);
    last = w;
  }
  near(c.at(11).aims[1].weight, 0.5, 1e-12, 'half way at half time');
  // at rest: a twentieth of the way in time is under a hundredth of the way in focus
  assert.ok(c.at(10.1).aims[1].weight < 0.01);
  assert.ok(c.at(11.9).aims[1].weight > 0.99);
  // the same eased move as the rest of the keyed effects: a cubic that is flat at both keys
  near(c.at(10.5).aims[1].weight, 3 * 0.25 ** 2 - 2 * 0.25 ** 3, 1e-12);
});

test('focus keys: two keys on the same thing keep the focus on it, the strength eases between them', () => {
  const c = makeFocusCurve([fk(10, 7, 400, 0), fk(11, 7, 900, 1), fk(13, 7, 400, 1), fk(14, 7, 400, 0.4)])!;
  let last = 0;
  for (let t = 10; t <= 11.0001; t += 0.05) {
    const s = c.at(t);
    assert.deepEqual(s.aims.map((a) => [a.slot, a.weight]), [[7, 1]], 'one aim all the way');
    assert.ok(s.strength >= last - 1e-12 && s.strength <= 1, `strength rises at ${t}`);
    last = s.strength;
  }
  near(c.at(10.5).strength, 0.5, 0.2);
  for (let t = 11; t <= 13; t += 0.1) near(c.at(t).strength, 1, 1e-12, 'no overshoot between two equal keys');
  assert.ok(c.at(13.5).strength < 1 && c.at(13.5).strength > 0.4);
  // two fixed distances that are the same are one aim as well
  assert.equal(makeFocusCurve([fk(1, 0, 300, 1), fk(2, 0, 300, 1)])!.at(1.5).aims.length, 1);
  assert.equal(makeFocusCurve([fk(1, 0, 300, 1), fk(2, 0, 600, 1)])!.at(1.5).aims.length, 2);
});

test('focus distance: the depth of the target along the way the camera looks, mixed in 1 / distance', () => {
  const spec = (targets: FocusSpec['targets']): FocusSpec => ({ strength: 1, targets });
  const origin: Vec3 = [10, 20, 30], fwd: Vec3 = [1, 0, 0];
  near(focusDepth(spec([{ weight: 1, point: [510, 20, 30], distance: 400 }]), origin, fwd), 500);
  // off to the side and above: the plane of focus goes through it, so the depth is the same
  near(focusDepth(spec([{ weight: 1, point: [510, 300, -80], distance: 400 }]), origin, fwd), 500);
  near(focusDepth(spec([{ weight: 1, point: null, distance: 400 }]), origin, fwd), 400);
  // looking along a diagonal
  const diag: Vec3 = [Math.SQRT1_2, Math.SQRT1_2, 0];
  near(focusDepth(spec([{ weight: 1, point: [110, 120, 30], distance: 400 }]), origin, diag), 100 * Math.SQRT2, 1e-9);
  // half way between 200 and 600 units in 1 / distance is 300
  near(focusDepth(spec([{ weight: 0.5, point: null, distance: 200 }, { weight: 0.5, point: [610, 20, 30], distance: 400 }]), origin, fwd), 300, 1e-9);
  // a target behind the camera or on top of it: as near as the focus goes; nothing to aim at: the default
  assert.equal(focusDepth(spec([{ weight: 1, point: [-500, 20, 30], distance: 400 }]), origin, fwd), FOCUS_MIN);
  assert.equal(focusDepth(spec([{ weight: 1, point: null, distance: 1e9 }]), origin, fwd), FOCUS_MAX);
  assert.equal(focusDepth(spec([]), origin, fwd), FOCUS_DEFAULTS.distance);
  // resolveFocus looks the players up
  const r = resolveFocus({ strength: 0.7, aims: [{ slot: 7, distance: 400, weight: 0.25 }, { slot: 0, distance: 250, weight: 0.75 }] }, (slot) => [slot, 0, 0]);
  assert.deepEqual(r, { strength: 0.7, targets: [{ weight: 0.25, point: [7, 0, 0], distance: 400 }, { weight: 0.75, point: null, distance: 250 }] });
});

// ------------------------------------------------------------------ the lens

test('lens: far things blur by a set share of the picture, until the lens is as wide as it gets', () => {
  const fovY = 73.74;
  // a near focus: the lens is as wide as it takes to blur the far distance by FOCUS_BLUR_FAR
  for (const depth of [60, 120, 240]) {
    const r = lensRadius(1, depth, fovY);
    assert.ok(r < LENS_MAX);
    near(blurCircle(r, depth, 1e12, fovY), FOCUS_BLUR_FAR, 1e-9, `far blur with the focus at ${depth}`);
    near(lensRadius(0.5, depth, fovY), r / 2, 1e-12, 'half the strength, half the lens');
    // whatever the field of view: a narrower view has a narrower lens for the same blur
    near(blurCircle(lensRadius(1, depth, 20), depth, 1e12, 20), FOCUS_BLUR_FAR, 1e-9);
  }
  // a far focus: the lens stops growing, so the far distance blurs less
  assert.equal(lensRadius(1, 2000, fovY), LENS_MAX);
  assert.ok(blurCircle(LENS_MAX, 2000, 1e12, fovY) < FOCUS_BLUR_FAR / 2);
  assert.equal(lensRadius(0, 300, fovY), 0);
  assert.equal(lensRadius(9, 2000, fovY), LENS_MAX, 'strength is at most 1');
  // what is in focus is sharp, half the focus distance is as blurred as the far distance
  assert.equal(blurCircle(5, 300, 300, fovY), 0);
  near(blurCircle(5, 300, 150, fovY), blurCircle(5, 300, 1e12, fovY), 1e-9);
  // a player (32 units wide) out of focus is spread by at most a quarter of their own width
  for (const z of [50, 200, 1000]) assert.ok(blurCircle(LENS_MAX, FOCUS_MAX, z, fovY) <= (0.25 * 32) / z / (2 * Math.tan((fovY * DEG) / 2)) + 1e-12);
});

test('lens: the shear keeps the focus plane where it is and spreads the rest over the blur circle', () => {
  const fovY = 73.74, aspect = 16 / 9, depth = 400;
  // the projection of a camera looking down -z, as Three.js builds it
  const p11 = 1 / Math.tan((fovY * DEG) / 2), p00 = p11 / aspect;
  /** Screen place (-1..1) of a point at view x, y and depth z from a camera moved by the shift. */
  const project = (x: number, y: number, z: number, s = lensShift([0, 0], 0, depth)): [number, number] => {
    const p02 = -p00 * s.slopeX, p12 = -p11 * s.slopeY;
    return [(p00 * (x - s.right) - p02 * z) / z, (p11 * (y - s.up) - p12 * z) / z];
  };
  const radius = lensRadius(1, depth, fovY);
  for (const lens of [[1, 0], [0, -1], [0.6, 0.3], [-0.2, 0.9]] as [number, number][]) {
    const s = lensShift(lens, radius, depth);
    near(s.right, lens[0] * radius, 1e-12);
    near(s.up, lens[1] * radius, 1e-12);
    for (const [x, y] of [[0, 0], [120, -40], [-300, 200]]) {
      const a = project(x, y, depth), b = project(x, y, depth, s);
      near(b[0], a[0], 1e-12, 'in focus: x stays');
      near(b[1], a[1], 1e-12, 'in focus: y stays');
    }
    // out of focus: moved by its place on the lens times the blur circle (the picture is 2 high)
    for (const z of [100, 900, 1e9]) {
      const a = project(50, 20, z), b = project(50, 20, z, s);
      const circle = blurCircle(radius, depth, z, fovY) * 2;
      const side = z < depth ? -1 : 1;
      near((b[1] - a[1]) * side, lens[1] * circle, 1e-9, `y at ${z}`);
      near((b[0] - a[0]) * side * aspect, lens[0] * circle, 1e-9, `x at ${z}`);
    }
  }
});

test('lens: next to a wall the camera stops short of it', () => {
  assert.equal(lensRoom(8, 1), 1, 'nothing in the way');
  // a wall 6 units away on the way to a point 8 units away: the camera goes 1 unit (6 - the gap)
  const free = 6 / (8 + LENS_WALL_GAP);
  near(lensRoom(8, free), (6 - LENS_WALL_GAP) / 8, 1e-12);
  assert.equal(lensRoom(8, 2 / (8 + LENS_WALL_GAP)), 0, 'a wall nearer than the gap: the camera stays');
  assert.equal(lensRoom(0, 0.5), 1);
  const s = lensShift([1, 0], 8, 400, lensRoom(8, free));
  near(s.right, 6 - LENS_WALL_GAP, 1e-12);
  near(s.slopeX, (6 - LENS_WALL_GAP) / 400, 1e-12, 'the shear goes with the camera');
});

// ------------------------------------------------------------------ the effects as data

test('new effects: motion blur with a film camera\'s shutter, focus on the player killed in the range', () => {
  const h = hl();
  assert.ok(EFFECT_ORDER.includes('blur') && EFFECT_ORDER.includes('focus'));
  const b = makeEffect('blur', h, 99, 103, null);
  assert.ok(b.type === 'blur' && b.shutter === SHUTTER_DEFAULT && b.start === 99 && b.end === 103);
  assert.ok(validEffect(b));
  const f = makeEffect('focus', h, 99, 103, null);
  assert.ok(isFocus(f) && isKeyed(f));
  assert.deepEqual(f.keys.map((k) => [k.time, k.slot, k.distance, k.strength]), [[99, 7, FOCUS_DEFAULTS.distance, FOCUS_DEFAULTS.strength]]);
  assert.deepEqual([f.start, f.end], [99, 103], 'one key holds over the range');
  assert.ok(validEffect(f));
  // no kill in the range: the last one before it; none at all: a fixed distance
  assert.equal((makeEffect('focus', h, 104.8, 106, null) as EffectOf<'focus'>).keys[0].slot, 8);
  assert.equal((makeEffect('focus', hl({ kills: [] }), 99, 103, null) as EffectOf<'focus'>).keys[0].slot, 0);
  // values are checked on the way in
  const k = focusKey(5.00049, { slot: -3, distance: 1, strength: 7 });
  assert.deepEqual([k.time, k.slot, k.distance, k.strength], [5, 0, FOCUS_MIN, 1]);
  assert.ok(k.id.startsWith('ok-'));
});

test('effects are checked and copied whole', () => {
  const f = focusFx(100, 105, [fk(101, 7, 400, 0.5), fk(103, 8, 400, 0.5)]);
  const copy = cloneEffect(f);
  copy.keys[0].slot = 9;
  assert.equal(f.keys[0].slot, 7, 'the copy has keys of its own');
  assert.equal(validEffect({ ...f, keys: [] }), false);
  assert.equal(validEffect({ ...f, keys: [{ ...f.keys[0], strength: NaN }] }), false);
  assert.equal(validEffect({ ...f, keys: [{ id: 'k', time: 1 } as never] }), false);
  assert.equal(validEffect({ id: 'b', type: 'blur', start: 1, end: 2, shutter: 'x' as never }), false);
  assert.equal(validEffect(blurFx(1, 2, 0.5)), true);
  const moved = shiftEffect(f, -96.5);
  assert.deepEqual([moved.start, moved.end, moved.keys.map((k) => k.time)], [3.5, 8.5, [4.5, 6.5]]);
  const names = (slot: number) => `p${slot}`;
  assert.equal(effectSummary(blurFx(1, 2, 0.5), names), '50%');
  assert.equal(effectSummary(focusFx(1, 2, [fk(1, 7, 400, 0.5)]), names), 'p7, 50%');
  assert.equal(effectSummary(focusFx(1, 2, [fk(1, 0, 250, 1)]), names), '250 units, 100%');
  assert.equal(effectSummary(f, names), '2 keys, 2 targets');
  assert.equal(effectSummary(focusFx(1, 3, [fk(1, 7, 400, 0), fk(2, 7, 400, 1)]), names), '2 keys, p7');
});

test('a focus effect keeps its span: keys live inside it and its edges stop at them', () => {
  const f = newFocus(100, 106, focusKey(100, { slot: 7, distance: 400, strength: 0.5 }));
  assert.deepEqual([f.start, f.end], [100, 106]);
  // a second and a third key: the span stays as it was (a field of view effect would shrink to its keys)
  const second = putFocusKey(f, 102, focusValuesAt(f, 102));
  assert.deepEqual([second.slot, second.strength], [7, 0.5], 'a new key is on what the focus is on there');
  const third = putFocusKey(f, 103, { slot: 8, distance: 400, strength: 1 });
  assert.deepEqual([f.start, f.end, f.keys.map((k) => k.time)], [100, 106, [100, 102, 103]]);
  // a key on a key replaces its values and keeps its id
  const again = putFocusKey(f, 103.004, { slot: 0, distance: 300, strength: 0.25 });
  assert.equal(again.id, third.id);
  assert.deepEqual([again.slot, again.distance, again.strength, f.keys.length], [0, 300, 0.25, 3]);
  // during the pull a new key is on the nearer of the two
  assert.equal(focusValuesAt(f, 102.2).slot, 7);
  assert.deepEqual([focusValuesAt(f, 102.8).slot, focusValuesAt(f, 102.8).distance], [0, 300]);
  // a key moves as far as its neighbours and the effect's edges
  assert.equal(moveKey(f, third.id, 110, 0, 900), true);
  assert.equal(third.time, 106);
  assert.equal(moveKey(f, f.keys[0].id, 50, 0, 900), false, 'the first key is on the start already');
  moveKey(f, second.id, 0, 0, 900);
  near(second.time, 100.01, 1e-9);
  assert.deepEqual([f.start, f.end], [100, 106]);
  // the edges move by themselves and stop at the outermost keys
  moveKey(f, third.id, 104, 0, 900);
  resizeEffect(f, 'end', 105, 0, 900);
  assert.equal(f.end, 105);
  resizeEffect(f, 'end', 101, 0, 900);
  assert.equal(f.end, 104, 'not past the last key');
  resizeEffect(f, 'start', 98, 0, 900);
  assert.equal(f.start, 98);
  resizeEffect(f, 'start', 103, 0, 900);
  assert.equal(f.start, 100, 'not past the first key');
  // a key put outside the span takes the span with it
  putFocusKey(f, 108, { slot: 7, distance: 400, strength: 1 });
  assert.equal(f.end, 108);
  // moving the effect moves its keys
  const before = f.keys.map((k) => k.time - f.start);
  moveEffect(f, 120, 0, 900);
  assert.equal(f.start, 120);
  f.keys.forEach((k, i) => near(k.time - f.start, before[i], 1e-9));
  // down to one key the span still stays
  const span = [f.start, f.end];
  while (f.keys.length > 1) removeKey(f, f.keys[f.keys.length - 1].id);
  assert.deepEqual([f.start, f.end], span);
  fitKeys(f);
  assert.deepEqual(keysOf(f).length, 1);
});

test('a split gives both halves the whole focus effect, so the pull goes on over the cut', () => {
  const h = hl();
  const it = newItem(h);
  it.effects.push(focusFx(98, 105, [fk(99, 7, 400, 0.5), fk(103, 8, 400, 1)]), blurFx(98, 105, 0.5));
  const movie: Movie = { items: [it], markers: [] };
  const second = splitItem(movie, it.id, 101)!;
  assert.ok(second.end - second.start >= MIN_PIECE);
  for (const half of movie.items) {
    assert.deepEqual(half.effects.map((e) => e.type), ['focus', 'blur']);
    assert.deepEqual((half.effects[0] as EffectOf<'focus'>).keys.map((k) => k.time), [99, 103]);
  }
  assert.notEqual(second.effects[0].id, it.effects[0].id);
  // both halves plan the same focus at the cut
  const plan = planJob(job(movie.items.map((m, i) => clip({ id: `c${i}`, demoStart: m.start, demoEnd: m.end, effects: m.effects }))), world);
  const a = plan.pieces[0].focusAt(101 - 1e-6)!, b = plan.pieces[1].focusAt(101)!;
  near(a.targets[1].weight, b.targets[1].weight, 1e-5);
  near(a.strength, b.strength, 1e-5);
});

// ------------------------------------------------------------------ saved records

test('saved records: a 1.5 record loads unchanged, goes to its backup, and is version 6 from then on', () => {
  const orbit: HighlightEffect = { id: 'o', type: 'camera', mode: 'orbit', slot: 3, start: 101, end: 104, move: { distance: 150, height: 40, startAngle: 90, turn: -270 } };
  const raw = {
    version: 5, fileName: 'match.dem', endTime: 900, trims: { a: { start: 96, end: 107 } }, manual: [hl({ id: 'manual:1', kind: 'manual' })], discarded: ['b'],
    movie: {
      items: [{
        id: 'it-1', clipId: 'a', start: 100, end: 110, effects: [orbit], transitionIn: 'fade',
        speed: { keepLength: true, points: [{ id: 'sp-1', time: 103, speed: 0.5, easeIn: 0.1, easeOut: 0.2 }] },
      }],
      markers: [{ id: 'mk-1', itemId: 'it-1', time: 104 }],
    },
    drafts: { c: [{ start: 300, end: 305, effects: [orbit] }] },
  };
  const before = JSON.stringify(raw);
  const p = checkProject(raw)!;
  assert.equal(JSON.stringify(raw), before, 'the record as 1.5 wrote it is not touched');
  assert.deepEqual(p, { ...raw, version: 6 }, 'everything in it is as it was');
  assert.equal(needsUpgrade(raw), true, 'it is saved again as version 6: 1.5 could not read a blur or a focus added to it');
  assert.equal(backupDbFor(raw), 'kzds-projects-1.5');
  // saved again: nothing left to do
  const saved = JSON.parse(JSON.stringify(p));
  assert.equal(needsUpgrade(saved), false);
  assert.equal(backupDbFor(saved), null);
  assert.deepEqual(checkProject(saved), p);
  // older records keep their own backups
  assert.equal(backupDbFor({ ...raw, version: 4 }), 'kzds-projects-1.4');
  assert.equal(needsUpgrade({ ...raw, version: 4 }), true);
  assert.equal(needsUpgrade({ version: 5 }), false, 'not a project at all');
  assert.equal(checkProject({ ...raw, version: 7 }), null, 'a record of a later version is left alone');
});

test('saved records: motion blur and focus effects come back as they were saved', () => {
  const blur = blurFx(101, 104, 0.75);
  const focus = focusFx(102, 108, [fk(103, 7, 400, 0.6), fk(105, 0, 250, 1)]);
  const rec = {
    version: 6, fileName: 'match.dem', endTime: 900, trims: {}, manual: [], discarded: [],
    movie: { items: [{ id: 'it-1', clipId: 'a', start: 100, end: 110, effects: [blur, focus], transitionIn: 'cut' }], markers: [] },
    drafts: { c: [{ start: 300, end: 305, effects: [blur] }] },
  };
  const back = checkProject(JSON.parse(JSON.stringify(rec)))!;
  assert.equal(back.version, 6);
  assert.deepEqual(back.movie.items[0].effects, [blur, focus]);
  assert.deepEqual(back.drafts.c[0].effects, [blur]);
  assert.ok(back.movie.items[0].effects.every(validEffect));
  assert.equal(needsUpgrade(rec), false);
  // and in the sidecar of an exported demo, shifted to the new demo's times
  const part = { clip: hl(), items: [{ start: 100, end: 110, effects: [blur, focus] }] };
  const s = makeSidecar(part, 'match.dem', demoRangeOf(part.items), 99);
  assert.equal(s.version, 6);
  assert.deepEqual(s.effectsList, ['blur', 'focus']);
  const read = readSidecar(JSON.parse(JSON.stringify(s)))!;
  const [b, f] = read.items[0].effects;
  assert.ok(b.type === 'blur' && b.shutter === 0.75 && b.start === 2 && b.end === 5);
  assert.ok(f.type === 'focus');
  assert.deepEqual([f.start, f.end, f.keys.map((k) => [k.time, k.slot, k.distance, k.strength])], [3, 9, [[4, 7, 400, 0.6], [6, 0, 250, 1]]]);
  // a sidecar written by 1.5 is read as it is
  const old = readSidecar({ ...JSON.parse(JSON.stringify(s)), version: 5, items: [{ start: 1, end: 11, effects: [] }] })!;
  assert.deepEqual(old.items, [{ start: 1, end: 11, effects: [] }]);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
