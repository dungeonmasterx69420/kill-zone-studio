// Ready-made camera moves (src/clips/moves.ts and the makers in src/highlights/edit.ts): the orbit
// and follow cameras, the wall pull-in, turning a move into a camera path, the push in on a kill,
// how the planner and the sound use them, and saved records. Run with:
//   node test/camera-moves.test.ts
import assert from 'node:assert/strict';
import type { MapModel } from '../src/contract/modules.ts';
import type { DemoTimeline, KillEvent, PlayerState, RoundInfo, Snapshot, Vec3 } from '../src/contract/types.ts';
import { buildAudioPlan } from '../src/clips/audioplan.ts';
import { makeFovCurve, makePath } from '../src/clips/campath.ts';
import {
  BAKE_STEP, bakeMove, bakeTimes, FOLLOW_LOOK_OVER, FOLLOW_SMOOTH, followPose, MOVE_DEFAULTS, MOVE_LIMITS, movePose, moveSettings, moveSpec,
  orbitAngle, orbitPose, pullIn, PUSH_IN, pushInKeys, smoothYaw, WALL_GAP, wrap180, type MoveSpec, type MoveWorld,
} from '../src/clips/moves.ts';
import { planJob } from '../src/clips/plan.ts';
import { makeSidecar, demoRangeOf, readSidecar } from '../src/highlights/demoexport.ts';
import {
  cloneEffect, effectSummary, isMove, isPath, makeMove, MIN_PIECE, MOVE_LABEL, MOVE_ORDER, moveToPath, nearestKill, NEW_MOVE_SECONDS, newMove,
  splitItem, validEffect, VICTIM_VIEW,
} from '../src/highlights/edit.ts';
import { backupDbFor, checkProject, needsUpgrade } from '../src/highlights/store.ts';
import type { EffectOf, Highlight, HighlightEffect, Movie, RenderClip, RenderJob } from '../src/highlights/types.ts';
import { moveWorld } from '../src/render/camera.ts';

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
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** The direction GoldSrc angles look in. */
const forward = (a: Vec3): Vec3 => [Math.cos(a[0] * DEG) * Math.cos(a[1] * DEG), Math.cos(a[0] * DEG) * Math.sin(a[1] * DEG), -Math.sin(a[0] * DEG)];
/** Smallest difference between two angles in degrees. */
const turnBetween = (a: number, b: number) => Math.abs(wrap180(a - b));

// ------------------------------------------------------------------ a made-up world

interface Track { head(t: number): Vec3; yaw(t: number): number }

/** Players by slot, and (optionally) a wall: everything with x above `wallX` is solid. */
function worldOf(tracks: Record<number, Track>, wallX?: number): MoveWorld & { asked: number[] } {
  const asked: number[] = [];
  return {
    asked,
    headAt: (slot, t) => tracks[slot]?.head(t) ?? null,
    yawAt: (slot, t) => { asked.push(t); return tracks[slot] ? tracks[slot].yaw(t) : null; },
    trace: (from, to) => (wallX !== undefined && from[0] < wallX && to[0] > wallX ? (wallX - from[0]) / (to[0] - from[0]) : 1),
  };
}

/** A player who runs in a line and turns all the time. */
const RUNNER: Track = { head: (t) => [100 + 50 * t, 200 - 20 * t, 64 + 3 * Math.sin(t)], yaw: (t) => wrap180(30 + 140 * t) };
/** A player who stands at (0, 0, 64) and looks along +X. */
const STILL: Track = { head: () => [0, 0, 64], yaw: () => 0 };

const spec = (over: Partial<MoveSpec> = {}): MoveSpec => ({ mode: 'orbit', slot: 3, start: 10, end: 13, ...MOVE_DEFAULTS.orbit, ...over });

// ------------------------------------------------------------------ orbit

test('orbit: the camera keeps its distance and height from the head and looks at it, all the way round', () => {
  const w = worldOf({ 3: RUNNER });
  const m = spec();
  for (let t = 10; t <= 13.0001; t += 0.05) {
    const pose = orbitPose(w, m, t)!;
    const head = RUNNER.head(t);
    near(Math.hypot(pose.origin[0] - head[0], pose.origin[1] - head[1]), m.distance, 1e-9, `distance along the ground at ${t}`);
    near(pose.origin[2] - head[2], m.height, 1e-9, `height at ${t}`);
    // the way it looks is the way to the head
    const f = forward(pose.angles);
    const d = dist(pose.origin, head);
    for (let k = 0; k < 3; k++) near(f[k], (head[k] - pose.origin[k]) / d, 1e-9, `looks at the head at ${t}`);
    assert.equal(pose.angles[2], 0);
    assert.equal(pose.fov, 90);
  }
});

test('orbit: it starts behind the player as the player faces at the start, and turns its degrees over the span', () => {
  const w = worldOf({ 3: RUNNER });
  const m = spec();
  const facing = forward([0, RUNNER.yaw(10), 0]);
  const right: Vec3 = [facing[1], -facing[0], 0];
  /** Where the camera is from the head, along the ground, as (forward, right) of the starting facing. */
  const place = (mv: MoveSpec, t: number): [number, number] => {
    const pose = orbitPose(w, mv, t)!, head = RUNNER.head(t);
    const dx = pose.origin[0] - head[0], dy = pose.origin[1] - head[1];
    return [dx * facing[0] + dy * facing[1], dx * right[0] + dy * right[1]];
  };
  const at = (got: [number, number], want: [number, number], msg: string) => { near(got[0], want[0], 1e-9, msg); near(got[1], want[1], 1e-9, msg); };
  at(place(m, 10), [-110, 0], 'behind at the start');
  at(place(m, 11.5), [0, 110], 'at the right half way (counter-clockwise from behind)');
  at(place(m, 13), [110, 0], 'in front at the end');
  // the player turning later does not move the circle: only the facing at the start counts
  at(place(m, 12), [-110 * Math.cos(120 * DEG), 110 * Math.sin(120 * DEG)], 'two thirds of the way');
  at(place(spec({ turn: -180 }), 11.5), [0, -110], 'a negative turn goes clockwise: at the left half way');
  at(place(spec({ startAngle: 90, turn: 90 }), 10), [0, 110], 'a starting angle of 90 is at the right');
  at(place(spec({ startAngle: 90, turn: 90 }), 13), [110, 0], 'and 90 degrees on it is in front');
  // outside the span the angle holds
  assert.equal(orbitAngle(m, 5), 0);
  assert.equal(orbitAngle(m, 99), 180);
  near(orbitAngle(m, 11), 60, 1e-9);
  assert.equal(orbitPose(w, spec({ slot: 9 }), 11), null, 'a player the demo does not know');
});

// ------------------------------------------------------------------ follow

test('follow: behind the player along the way they look, above the head, looking over it', () => {
  const steady: Track = { head: (t) => [10 * t, 5 * t, 64], yaw: () => 40 };
  const w = worldOf({ 3: steady });
  const m = spec({ mode: 'follow', distance: 90, height: 24 });
  for (const t of [10, 10.7, 12.3]) {
    const pose = followPose(w, m, t)!;
    const head = steady.head(t), f = forward([0, 40, 0]);
    near(pose.origin[0], head[0] - f[0] * 90, 1e-9);
    near(pose.origin[1], head[1] - f[1] * 90, 1e-9);
    near(pose.origin[2], head[2] + 24, 1e-9);
    near(pose.angles[1], 40, 1e-9, 'yaw');
    near(pose.angles[0], Math.atan2(24 - FOLLOW_LOOK_OVER, 90) / DEG, 1e-9, 'pitch');
    // the line it looks along passes FOLLOW_LOOK_OVER above the head
    const d = forward(pose.angles);
    const reach = 90 / Math.hypot(d[0], d[1]);
    near(pose.origin[2] + d[2] * reach, head[2] + FOLLOW_LOOK_OVER, 1e-9);
  }
  assert.deepEqual(movePose(w, m, 11), followPose(w, m, 11));
  assert.equal(followPose(w, spec({ mode: 'follow', slot: 9 }), 11), null);
});

test('follow: a flick turns the camera over half a second, gently at both ends', () => {
  const flick: Track = { head: () => [0, 0, 64], yaw: (t) => (t < 20 ? 0 : 90) };
  const w = worldOf({ 3: flick });
  near(smoothYaw(w, 3, 19.99)!, 0, 1e-9, 'before the flick');
  assert.ok(smoothYaw(w, 3, 20.001)! < 1, 'the camera has barely started when the player has already turned');
  near(smoothYaw(w, 3, 20 + FOLLOW_SMOOTH.window / 2)!, 45, 2, 'half way after half the window');
  near(smoothYaw(w, 3, 20 + FOLLOW_SMOOTH.window + 0.01)!, 90, 1e-9, 'there once the window has passed');
  let last = -1;
  for (let t = 19.9; t < 20.7; t += 0.002) {
    const y = smoothYaw(w, 3, t)!;
    assert.ok(y >= last - 1e-9, `never turns back (${t})`);
    // (a turn made in no time at all is the worst there is: 90 degrees over the window's steps)
    assert.ok(y - Math.max(0, last) < 4, `no jump from one frame to the next (${t}: ${last} to ${y})`);
    last = y;
  }
});

test('follow: the smoothing goes the short way across 180 degrees and keeps up with a steady spin', () => {
  const across: Track = { head: () => [0, 0, 64], yaw: (t) => (t < 20 ? 170 : -170) };
  const w = worldOf({ 3: across });
  for (let t = 19.9; t < 20.7; t += 0.02) {
    assert.ok(turnBetween(smoothYaw(w, 3, t)!, 180) <= 10 + 1e-9, `stays between 170 and -170 through 180 (${t})`);
  }
  near(turnBetween(smoothYaw(w, 3, 20.25)!, 180), 0, 1.5, 'at 180 half way');
  // two turns a second: the camera is the half window behind, not confused by the wraps
  const spin: Track = { head: () => [0, 0, 64], yaw: (t) => wrap180(720 * t) };
  const ws = worldOf({ 3: spin });
  for (const t of [3.01, 3.2, 3.77]) near(turnBetween(smoothYaw(ws, 3, t)!, wrap180(720 * (t - FOLLOW_SMOOTH.window / 2))), 0, 1e-6);
});

test('follow: the camera of a moment is the same whatever was asked before it', () => {
  const w = worldOf({ 3: RUNNER });
  const m = spec({ mode: 'follow', ...MOVE_DEFAULTS.follow });
  const times: number[] = [];
  for (let i = 0; i < 90; i++) times.push(10 + i / 30);
  const inOrder = times.map((t) => followPose(w, m, t));
  const backwards = [...times].reverse().map((t) => followPose(w, m, t)).reverse();
  // every 7th frame first, as an exporter that renders out of order would ask
  const order = times.map((_, i) => (i * 7) % times.length);
  const scattered: (ReturnType<typeof followPose>)[] = [];
  for (const i of order) scattered[i] = followPose(w, m, times[i]);
  assert.deepEqual(backwards, inOrder);
  assert.deepEqual(scattered, inOrder);
  // it only ever reads the window before the frame
  w.asked.length = 0;
  smoothYaw(w, 3, 12);
  assert.equal(w.asked.length, FOLLOW_SMOOTH.steps + 1);
  near(Math.min(...w.asked), 12 - FOLLOW_SMOOTH.window, 1e-9);
  near(Math.max(...w.asked), 12, 1e-9);
});

// ------------------------------------------------------------------ walls

test('a wall on the way pulls the camera in front of it', () => {
  const free = () => 1;
  assert.deepEqual(pullIn([0, 0, 0], [100, 0, 0], free), [100, 0, 0]);
  assert.deepEqual(pullIn([0, 0, 0], [100, 0, 0], () => 0.5), [50 - WALL_GAP, 0, 0]);
  assert.deepEqual(pullIn([0, 0, 0], [100, 0, 0], () => 0.05), [0, 0, 0], 'a wall nearer than the gap: at the head, never behind it');
  assert.deepEqual(pullIn([0, 0, 0], [100, 0, 0], () => 0), [0, 0, 0]);
  assert.deepEqual(pullIn([1, 2, 3], [1, 2, 3], () => 0.5), [1, 2, 3]);
  const slant = pullIn([0, 0, 0], [60, 0, 80], () => 0.5);
  near(dist([0, 0, 0], slant), 50 - WALL_GAP, 1e-9, 'the gap is counted along the line');
  near(slant[2] / slant[0], 80 / 60, 1e-9, 'and the camera stays on the line');
});

test('orbit and follow stay out of a wall, and look the same way as without it', () => {
  // the player at x = 0 looks along -X, so behind is +X, where the wall is at x = 60
  const back: Track = { head: () => [0, 0, 64], yaw: () => 180 };
  const open = worldOf({ 3: back }), walled = worldOf({ 3: back }, 60);
  for (const m of [spec({ turn: 0 }), spec({ mode: 'follow', ...MOVE_DEFAULTS.follow })]) {
    const a = movePose(open, m, 11)!, b = movePose(walled, m, 11)!;
    near(a.origin[0], m.distance, 1e-9, 'without the wall it is at its distance');
    assert.ok(b.origin[0] < 60, 'in front of the wall');
    const full = Math.hypot(m.distance, m.height);
    near(dist([0, 0, 64], b.origin), (60 / m.distance) * full - WALL_GAP, 1e-9, 'the gap in front of where the line hits');
    // on the line from the head to where it wanted to be
    near((b.origin[2] - 64) / b.origin[0], m.height / m.distance, 1e-9);
    assert.deepEqual(b.angles, a.angles);
  }
  // round the other side nothing is in the way
  const front = orbitPose(walled, spec({ startAngle: 180, turn: 0 }), 11)!;
  near(front.origin[0], -110, 1e-9);
});

// ------------------------------------------------------------------ settings

test('settings: missing ones are the defaults, the rest stay inside their limits', () => {
  assert.deepEqual(moveSettings('orbit'), MOVE_DEFAULTS.orbit);
  assert.deepEqual(moveSettings('follow', {}), MOVE_DEFAULTS.follow);
  assert.deepEqual(moveSettings('orbit', { distance: 5, height: 9999, startAngle: 270, turn: -5000 }),
    { distance: MOVE_LIMITS.distance.min, height: MOVE_LIMITS.height.max, startAngle: -90, turn: -MOVE_LIMITS.turn });
  assert.deepEqual(moveSettings('orbit', { distance: NaN, height: 'x' as never, turn: 90 }), { ...MOVE_DEFAULTS.orbit, turn: 90 });
  // a follow camera that was an orbit before keeps what it has and uses what it needs
  assert.equal(moveSettings('follow', { distance: 150 }).distance, 150);
  assert.equal(moveSpec({ mode: 'pov', slot: 3, start: 1, end: 2 }), null);
  assert.equal(moveSpec({ mode: 'orbit', slot: 0, start: 1, end: 2 }), null);
  assert.deepEqual(moveSpec({ mode: 'orbit', slot: 3, start: 1, end: 2, move: { turn: 90 } }), { mode: 'orbit', slot: 3, start: 1, end: 2, ...MOVE_DEFAULTS.orbit, turn: 90 });
});

// ------------------------------------------------------------------ turning a move into a path

test('bake: a key at the start, at the end and about every 0.4 seconds between', () => {
  const t3 = bakeTimes(spec());
  assert.equal(t3.length, 9);
  assert.equal(t3[0], 10);
  assert.equal(t3[8], 13);
  for (let i = 1; i < t3.length; i++) {
    const gap = t3[i] - t3[i - 1];
    assert.ok(gap >= 0.25 - 1e-9 && gap <= 0.5 + 1e-9 && gap <= BAKE_STEP + 1e-9, `gap ${gap}`);
  }
  for (const len of [0.8, 1, 2.5, 7.3, 20]) {
    const times = bakeTimes(spec({ mode: 'follow', end: 10 + len }));
    const gap = len / (times.length - 1);
    assert.ok(gap >= 0.25 - 1e-9 && gap <= 0.5 + 1e-9, `a ${len} s move has a key every ${gap} s`);
  }
  assert.deepEqual(bakeTimes(spec({ end: 10.3, turn: 45 })), [10, 10.3], 'a short move: its two ends');
  // an orbit that turns fast gets a key at least every 90 degrees, so the path goes the same way round
  assert.equal(bakeTimes(spec({ end: 11, turn: 720 })).length, 9);
  assert.equal(bakeTimes(spec({ mode: 'follow', end: 11, turn: 720 })).length, 4, 'a follow camera does not turn by it');
});

test('bake: the keys are the move at those moments, and the path through them is the same flight', () => {
  const w = worldOf({ 3: RUNNER }, 320);
  for (const m of [spec(), spec({ mode: 'follow', ...MOVE_DEFAULTS.follow })]) {
    const keys = bakeMove(w, m);
    assert.deepEqual(keys.map((k) => k.time), bakeTimes(m));
    for (const k of keys) assert.deepEqual({ origin: k.origin, angles: k.angles, fov: k.fov }, movePose(w, m, k.time));
    const path = makePath(keys)!;
    assert.deepEqual([path.start, path.end], [m.start, m.end]);
    for (const k of keys) {
      const p = path.at(k.time);
      near(dist(p.origin, k.origin), 0, 1e-6, `on the key at ${k.time}`);
      near(turnBetween(p.angles[1], k.angles[1]), 0, 1e-6);
    }
  }
  // in the open, between the keys the path stays close to the circle (it eases in and out at its two ends)
  const open = worldOf({ 3: STILL });
  const keys = bakeMove(open, spec());
  const path = makePath(keys)!;
  for (let t = keys[1].time; t <= keys[keys.length - 2].time; t += 0.02) {
    const p = path.at(t);
    near(Math.hypot(p.origin[0], p.origin[1]), 110, 1.5, `distance from the player at ${t}`);
    assert.ok(dist(p.origin, orbitPose(open, spec(), t)!.origin) < 6, `near the orbit at ${t}`);
  }
});

test('bake: moveToPath makes the effect a camera path over the same span', () => {
  const w = worldOf({ 3: RUNNER });
  const e = newMove('orbit', 3, 10, 13);
  assert.deepEqual([isMove(e), isPath(e)], [true, false]);
  const before = bakeMove(w, moveSpec(e)!);
  assert.equal(moveToPath(e, w), true);
  assert.deepEqual([isMove(e), isPath(e)], [false, true]);
  assert.equal(e.mode, 'path');
  assert.equal(e.move, undefined);
  assert.deepEqual([e.start, e.end], [10, 13]);
  assert.equal(e.keys!.length, before.length);
  assert.equal(new Set(e.keys!.map((k) => k.id)).size, e.keys!.length, 'every key has its own id');
  e.keys!.forEach((k, i) => {
    near(k.time, before[i].time, 0.0005);
    near(dist(k.origin, before[i].origin), 0, 0.002, 'the place, to a thousandth of a unit');
    near(turnBetween(k.angles[1], before[i].angles[1]), 0, 0.001);
    assert.equal(k.fov, 90);
  });
  assert.ok(validEffect(e));
  // nothing to turn: a first person camera, a move again, a player the demo does not know
  assert.equal(moveToPath({ id: 'p', type: 'camera', mode: 'pov', slot: 3, start: 1, end: 2 }, w), false);
  assert.equal(moveToPath(e, w), false);
  const lost = newMove('follow', 9, 10, 13);
  assert.equal(moveToPath(lost, w), false);
  assert.equal(lost.mode, 'follow');
});

// ------------------------------------------------------------------ the makers of the Edit screen

function hl(over: Partial<Highlight> = {}): Highlight {
  return {
    id: 'a', kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 4, liveRound: 3,
    kills: [
      { time: 102, victim: 7, weapon: 'ak47', headshot: false, tags: [] },
      { time: 106.5, victim: 8, weapon: 'ak47', headshot: true, tags: ['headshot'] },
      { time: 130, victim: 9, weapon: 'ak47', headshot: false, tags: [] },
    ],
    autoStart: 97, autoEnd: 110, start: 97, end: 110, coverage: 1, ...over,
  };
}
const ITEM = { start: 97, end: 110 };

test('push in on a kill: three field of view keys, normal before, closest at the kill, normal after', () => {
  assert.deepEqual(pushInKeys(105, 100, 110), [{ time: 105 - PUSH_IN.lead, fov: 90 }, { time: 105, fov: PUSH_IN.fov }, { time: 105 + PUSH_IN.tail, fov: 90 }]);
  assert.deepEqual(pushInKeys(100.5, 100, 110).map((k) => [k.time, k.fov]), [[100, 90], [100.5, 60], [101.1, 90]], 'the item starts sooner: a shorter way in');
  assert.deepEqual(pushInKeys(100.02, 100, 110).map((k) => k.fov), [60, 90], 'a kill at the very start: no key before it');
  assert.deepEqual(pushInKeys(109.99, 100, 110).map((k) => k.fov), [90, 60], 'a kill at the very end: no key after it');
  assert.deepEqual(pushInKeys(150, 100, 110).map((k) => [k.time, k.fov]), [[108.5, 90], [110, 60]], 'a moment outside the item: its edge');

  const e = makeMove('push', hl(), ITEM, 105.9)!;
  assert.ok(e.type === 'fov' && validEffect(e));
  assert.deepEqual(e.keys.map((k) => [k.time, k.fov]), [[105, 90], [106.5, 60], [107.1, 90]], 'the kill nearest the playhead');
  assert.deepEqual([e.start, e.end], [105, 107.1]);
  assert.equal(new Set(e.keys.map((k) => k.id)).size, 3);
  const curve = makeFovCurve(e.keys)!;
  near(curve.at(106.5), 60);
  let last = 91;
  for (let t = 105; t <= 106.5; t += 0.05) {
    const f = curve.at(t);
    assert.ok(f <= last + 1e-9 && f >= 60 - 1e-9, `closing in all the way (${t}: ${f})`);
    last = f;
  }
  near(curve.at(107.1), 90);
  // it plays as an ordinary field of view effect
  const plan = planJob(job([clip({ slot: 3, demoStart: 97, demoEnd: 110, effects: [e] })]));
  near(plan.at(106.5 - 97).layers[0].fov, 60);
  near(plan.at(104 - 97).layers[0].fov, 90);
  assert.equal(plan.at(106.5 - 97).layers[0].firstPerson, true);
  // no kill in the item: it closes in on the playhead
  const none = makeMove('push', hl({ kills: [] }), ITEM, 103)!;
  assert.ok(none.type === 'fov');
  assert.deepEqual(none.keys.map((k) => [k.time, k.fov]), [[101.5, 90], [103, 60], [103.6, 90]]);
});

test('orbit and follow are added from the playhead for three seconds or to the end of the clip', () => {
  for (const kind of ['orbit', 'follow'] as const) {
    const e = makeMove(kind, hl(), ITEM, 100.2504)!;
    assert.ok(isMove(e) && validEffect(e));
    assert.equal(e.mode, kind);
    assert.equal(e.slot, 3, 'on the clip\'s player');
    assert.deepEqual([e.start, e.end], [100.25, 100.25 + NEW_MOVE_SECONDS]);
    assert.deepEqual(moveSettings(kind, e.move), MOVE_DEFAULTS[kind]);
    const late = makeMove(kind, hl(), ITEM, 108.5)!;
    assert.deepEqual([late.start, late.end], [108.5, 110]);
    const atEnd = makeMove(kind, hl(), ITEM, 110)!;
    near(atEnd.end - atEnd.start, MIN_PIECE, 1e-9);
    assert.equal(atEnd.end, 110);
    const outside = makeMove(kind, hl(), ITEM, 50)!;
    assert.equal(outside.start, 97);
  }
  assert.deepEqual(MOVE_ORDER.map((k) => MOVE_LABEL[k]), ['Orbit', 'Follow from behind', 'Push in on a kill', 'Victim\'s view']);
});

test('victim\'s view: the nearest kill of the clip, from the eyes of the player who is killed', () => {
  assert.equal(nearestKill(hl(), ITEM, 103)!.victim, 7);
  assert.equal(nearestKill(hl(), ITEM, 105)!.victim, 8);
  assert.equal(nearestKill(hl(), ITEM, 129)!.victim, 8, 'the kill at 130 is not in the item');
  assert.equal(nearestKill(hl(), { start: 103, end: 105 }, 104), null);
  const e = makeMove('victim', hl(), ITEM, 105)!;
  assert.deepEqual(e, { id: e.id, type: 'camera', mode: 'victim', slot: 8, start: 106.5 - VICTIM_VIEW.lead, end: 106.5 + VICTIM_VIEW.tail });
  assert.ok(validEffect(e));
  const early = makeMove('victim', hl(), { start: 101.5, end: 110 }, 101.6)!;
  assert.deepEqual([early.start, early.end, (early as EffectOf<'camera'>).slot], [101.5, 102.3, 7]);
  assert.equal(makeMove('victim', hl({ kills: [] }), ITEM, 105), null);
});

test('effects: a move is valid, copies share nothing, and the list says what it is', () => {
  const e = newMove('orbit', 3, 10, 13);
  assert.ok(validEffect(e));
  const copy = cloneEffect(e);
  assert.deepEqual(copy, e);
  assert.notEqual(copy.move, e.move);
  assert.ok(validEffect({ id: 'x', type: 'camera', mode: 'follow', slot: 3, start: 1, end: 2 }), 'settings left out are the defaults');
  assert.equal(validEffect({ id: 'x', type: 'camera', mode: 'orbit', slot: 3, start: 1, end: 2, move: [] as never }), false);
  assert.equal(validEffect({ id: 'x', type: 'camera', mode: 'orbit', slot: 'a' as never, start: 1, end: 2 }), false);
  assert.equal(validEffect({ id: 'x', type: 'camera', mode: 'spin' as never, slot: 3, start: 1, end: 2 }), false);
  const name = (s: number) => `p${s}`;
  assert.equal(effectSummary(e, name), 'Orbit: p3, 180°');
  assert.equal(effectSummary({ ...e, move: { turn: -90 } }, name), 'Orbit: p3, 90°');
  assert.equal(effectSummary(newMove('follow', 7, 10, 13), name), 'Follow: p7');
  // a split leaves the move in both halves with its span, so the orbit goes on where it was
  const movie: Movie = { items: [{ id: 'it', clipId: 'a', start: 9, end: 14, effects: [e], transitionIn: 'cut' }], markers: [] };
  const second = splitItem(movie, 'it', 11.5)!;
  assert.deepEqual([second.effects[0].start, second.effects[0].end], [10, 13]);
  assert.deepEqual((second.effects[0] as EffectOf<'camera'>).move, e.move);
});

// ------------------------------------------------------------------ the planner and the sound

function clip(over: Partial<RenderClip> = {}): RenderClip {
  return { id: 'it#0', highlightId: 'a', slot: 1, demoStart: 100, demoEnd: 110, killTimes: [], effects: [], transitionIn: { type: 'cut', duration: 0 }, ...over };
}
function job(clips: RenderClip[]): RenderJob {
  return { name: 'x', demoPath: 'x.dem', clips, output: { width: 1280, height: 720, fps: 30, crf: 18 } };
}
const orbitFx = (over: Partial<EffectOf<'camera'>> = {}): HighlightEffect => (
  { id: 'o', type: 'camera', mode: 'orbit', slot: 3, start: 102, end: 105, move: { ...MOVE_DEFAULTS.orbit }, ...over });

test('plan: an orbit or follow camera is a free camera at the move\'s place, with nothing of the first person view', () => {
  const w = worldOf({ 3: RUNNER });
  for (const mode of ['orbit', 'follow'] as const) {
    const e = orbitFx({ mode, move: { ...MOVE_DEFAULTS[mode] } });
    const m = moveSpec(e as EffectOf<'camera'>)!;
    const plan = planJob(job([clip({ slot: 1, effects: [e] })]), w);
    for (const t of [2, 3.3, 4.99]) {
      const layer = plan.at(t).layers[0];
      const pose = movePose(w, m, 100 + t)!;
      assert.deepEqual(layer.camera, { mode: 'free', origin: pose.origin, angles: pose.angles, fov: 90 });
      assert.equal(layer.firstPerson, false, 'no weapon in hand');
      assert.equal(layer.hud.crosshair, false, 'no crosshair');
      assert.equal(layer.fov, 90);
      assert.equal(layer.hudSlot, 1);
    }
    // before and after it: the clip's first person
    assert.deepEqual(plan.at(1).layers[0].camera, { mode: 'pov', slot: 1 });
    assert.equal(plan.at(1).layers[0].firstPerson, true);
    assert.deepEqual(plan.at(5.5).layers[0].camera, { mode: 'pov', slot: 1 });
    assert.deepEqual(plan.pieces[0].cameraAt(103), plan.at(3).layers[0].camera);
  }
});

test('plan: the same camera at the same demo time through slow motion, a cut and a later effect', () => {
  const w = worldOf({ 3: RUNNER });
  const e = orbitFx();
  const whole = planJob(job([clip({ effects: [e] })]), w);
  const cam = (t: number) => whole.pieces[0].cameraAt(t);
  // half speed over the orbit: twice the frames, each the camera of its demo time
  const slow = planJob(job([clip({ effects: [e], speed: {
    keepLength: false, points: [[102, 1], [102, 0.5], [105, 0.5], [105, 1]].map(([time, speed], i) => ({ id: `p${i}`, time, speed, easeIn: 0, easeOut: 0 })),
  } })]), w);
  const layer = slow.at(2 + 2).layers[0];
  near(layer.demoTime, 103, 1e-9);
  assert.deepEqual(layer.camera, cam(103));
  // an item cut out of the middle of the orbit: the orbit is where it was, not started again
  const cut = planJob(job([clip({ demoStart: 103.5, demoEnd: 104.5, effects: [e] })]), w);
  assert.deepEqual(cut.at(0.25).layers[0].camera, cam(103.75));
  // a later camera effect over part of it wins there
  const two = planJob(job([clip({ effects: [e, { id: 'v', type: 'camera', mode: 'victim', slot: 5, start: 103, end: 104 }] })]), w);
  assert.deepEqual(two.at(3.5).layers[0].camera, { mode: 'pov', slot: 5 });
  assert.deepEqual(two.at(4.5).layers[0].camera, cam(104.5));
  // a field of view effect does nothing under the move, as under a path
  const fov = planJob(job([clip({ effects: [e, { id: 'f', type: 'fov', start: 100, end: 110, keys: [{ id: 'k', time: 100, fov: 40 }] }] })]), w);
  assert.equal(fov.at(3).layers[0].fov, 90);
  assert.equal(fov.at(1).layers[0].fov, 40);
});

test('plan: without the demo, or for a player it does not know, a move shows the clip\'s first person', () => {
  const e = orbitFx();
  const bare = planJob(job([clip({ slot: 1, effects: [e] })]));
  assert.deepEqual(bare.at(3).layers[0].camera, { mode: 'pov', slot: 1 });
  near(bare.duration, 10, 1e-9, 'the layout is the same');
  const lost = planJob(job([clip({ slot: 1, effects: [orbitFx({ slot: 9 })] })]), worldOf({ 3: RUNNER }));
  assert.deepEqual(lost.at(3).layers[0].camera, { mode: 'pov', slot: 1 });
  const bad = planJob(job([clip({ slot: 1, effects: [orbitFx({ slot: 0 })] })]), worldOf({ 3: RUNNER }));
  assert.deepEqual(bad.at(3).layers[0].camera, { mode: 'pov', slot: 1 });
});

test('audio plan: the sound is heard from where the move\'s camera is', () => {
  const w = worldOf({ 3: RUNNER });
  const e = orbitFx();
  const j = job([clip({ effects: [e] })]);
  const plan = planJob(j, w);
  const ap = buildAudioPlan(j, plan, null);
  const pose = movePose(w, moveSpec(e as EffectOf<'camera'>)!, 103.5)!;
  assert.deepEqual(ap.segments[0].listenerAt(3.5), { origin: pose.origin, angles: pose.angles, slot: null });
});

// ------------------------------------------------------------------ the real world: a timeline and a map

/** One player (slot 3) of a made-up HLTV demo: stands at (10, 20, 100) looking along yaw 90, dies at `death`. */
function fakeTimeline(death = Infinity): DemoTimeline {
  const playerAt = (slot: number, time: number): PlayerState | null => (slot !== 3 ? null : {
    slot, present: true, alive: time < death, team: 'CT', origin: [10, 20, 100], viewAngles: [5, 90, 0], velocity: [0, 0, 0], ducking: false,
  } as unknown as PlayerState);
  const round = { number: 1, liveNumber: 1, warmup: false, startTime: 0, freezeEndTime: 0, endTime: 1e9 } as unknown as RoundInfo;
  const kills = Number.isFinite(death) ? [{ time: death, killer: 4, victim: 3, weapon: 'ak47', headshot: false, teamKill: false } as unknown as KillEvent] : [];
  return {
    info: { hltv: true, recorderSlot: 0, maxClients: 32, startTime: 0, endTime: 100 },
    players: [], rounds: [round], kills, shots: [], sounds: [], effects: [], chat: [], screenFades: [], bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    playerAt,
    roundAt: () => round,
    sample: (time: number): Snapshot => ({ time, frameIndex: 0, players: [playerAt(3, time)!], entities: [], pov: null }),
  } as unknown as DemoTimeline;
}

test('the demo as the moves read it: the head is the eye point, the yaw the view\'s, walls come from the map', () => {
  const w = moveWorld(fakeTimeline(), null);
  assert.deepEqual(w.headAt(3, 5), [10, 20, 117]);
  assert.equal(w.yawAt(3, 5), 90);
  assert.equal(w.headAt(8, 5), null);
  assert.equal(w.yawAt(8, 5), null);
  assert.equal(w.trace([0, 0, 0], [100, 0, 0]), 1, 'no map: nothing in the way');
  const calls: Vec3[][] = [];
  const map = { traceLine: (a: Vec3, b: Vec3) => { calls.push([a, b]); return { fraction: 0.25, endPos: a, normal: null }; } } as unknown as MapModel;
  const walled = moveWorld(fakeTimeline(), map);
  assert.equal(walled.trace([0, 0, 0], [100, 0, 0]), 0.25);
  assert.deepEqual(calls, [[[0, 0, 0], [100, 0, 0]]]);
  // the whole way: an orbit round the real player, pulled in by the map
  const pose = orbitPose(walled, spec({ turn: 0 }), 11)!;
  const full = Math.hypot(110, 20);
  near(dist([10, 20, 117], pose.origin), 0.25 * full - WALL_GAP, 1e-9);
  near(pose.angles[1], 90, 1e-9, 'behind a player who looks along yaw 90, looking the same way');
});

test('the demo as the moves read it: after a death the head sinks to the body, without a jump', () => {
  const w = moveWorld(fakeTimeline(50), null);
  near(w.headAt(3, 49.9)![2], 117, 1e-9, 'alive: the eyes');
  near(w.headAt(3, 50)![2], 117, 1e-9, 'at the kill it is still there');
  near(w.headAt(3, 50.5)![2], 92, 1e-9, 'half a second later: the dead view\'s height at the body');
  near(w.headAt(3, 70)![2], 92, 1e-9);
  let last = 117;
  for (let t = 50; t <= 50.6; t += 0.01) {
    const z = w.headAt(3, t)![2];
    assert.ok(z <= last + 1e-9 && last - z < 1.5, `sinks evenly (${t}: ${last} to ${z})`);
    last = z;
  }
});

// ------------------------------------------------------------------ saved records

test('saved records: a 1.4 record loads unchanged, goes to its backup, and is today\'s version from then on', () => {
  const xray: HighlightEffect = { id: 'x', type: 'xray', start: 101, end: 103, strength: 0.8, look: 'flash' };
  const path: HighlightEffect = { id: 'p', type: 'camera', mode: 'path', slot: 3, start: 104, end: 106, keys: [
    { id: 'k1', time: 104, origin: [1, 2, 3], angles: [4, 5, 0], fov: 90 }, { id: 'k2', time: 106, origin: [7, 8, 9], angles: [0, 50, 0], fov: 70 },
  ] };
  const raw = {
    version: 4, fileName: 'match.dem', endTime: 900, trims: { a: { start: 96, end: 107 } }, manual: [hl({ id: 'manual:1', kind: 'manual' })], discarded: ['b'],
    movie: {
      items: [{
        id: 'it-1', clipId: 'a', start: 100, end: 110, effects: [xray, path], transitionIn: 'fade',
        speed: { keepLength: true, points: [{ id: 'sp-1', time: 103, speed: 0.5, easeIn: 0.1, easeOut: 0.2 }] },
      }],
      markers: [{ id: 'mk-1', itemId: 'it-1', time: 104 }],
    },
    drafts: { c: [{ start: 300, end: 305, effects: [xray] }] },
  };
  const before = JSON.stringify(raw);
  const p = checkProject(raw)!;
  assert.equal(JSON.stringify(raw), before, 'the record as 1.4 wrote it is not touched');
  assert.deepEqual(p, { ...raw, version: 6 }, 'everything in it is as it was');
  assert.equal(needsUpgrade(raw), true, 'it is saved again in today\'s version');
  assert.equal(backupDbFor(raw), 'kzds-projects-1.4');
  // saved again: nothing left to do
  const saved = JSON.parse(JSON.stringify(p));
  assert.equal(needsUpgrade(saved), false);
  assert.equal(backupDbFor(saved), null);
  assert.deepEqual(checkProject(saved), p);
  // older records keep their own backups
  assert.equal(backupDbFor({ ...raw, version: 3 }), 'kzds-projects-1.3');
  assert.equal(backupDbFor({ ...raw, version: 2 }), 'kzds-projects-1.2');
  assert.equal(needsUpgrade({ version: 4 }), false, 'not a project at all');
  assert.equal(checkProject({ ...raw, version: 7 }), null, 'a record of a later version is left alone');
});

test('saved records: orbit and follow cameras come back as they were saved', () => {
  const orbit = newMove('orbit', 3, 101, 104);
  orbit.move = { distance: 150, height: 40, startAngle: 90, turn: -270 };
  const follow = newMove('follow', 7, 105, 108);
  const rec = {
    version: 5, fileName: 'match.dem', endTime: 900, trims: {}, manual: [], discarded: [],
    movie: { items: [{ id: 'it-1', clipId: 'a', start: 100, end: 110, effects: [orbit, follow], transitionIn: 'cut' }], markers: [] },
    drafts: {},
  };
  const back = checkProject(JSON.parse(JSON.stringify(rec)))!;
  assert.deepEqual(back.movie.items[0].effects, [orbit, follow]);
  assert.ok(back.movie.items[0].effects.every(validEffect));
  // and in the sidecar of an exported demo, shifted to the new demo's times
  const part = { clip: hl(), items: [{ start: 100, end: 110, effects: [orbit, follow] }] };
  const s = makeSidecar(part, 'match.dem', demoRangeOf(part.items), 99);
  assert.equal(s.version, 6);
  const read = readSidecar(JSON.parse(JSON.stringify(s)))!;
  const [o, f] = read.items[0].effects as EffectOf<'camera'>[];
  assert.deepEqual([o.mode, o.slot, o.start, o.end, o.move], ['orbit', 3, 2, 5, orbit.move]);
  assert.deepEqual([f.mode, f.slot, f.start, f.end, f.move], ['follow', 7, 6, 9, follow.move]);
  // a sidecar written by 1.4 or 1.5 is read as it is
  for (const version of [4, 5]) {
    const old = readSidecar({ ...JSON.parse(JSON.stringify(s)), version })!;
    assert.deepEqual(old.items, read.items);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
