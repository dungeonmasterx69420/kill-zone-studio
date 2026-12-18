// Unit tests for the Trainer's aim and movement rules (src/trainer/rules/aim.ts): shot-in-air,
// crosshair-off, long-spray, slow-reaction. Run with:
//   node test/trainer-aim.test.ts
import assert from 'node:assert/strict';
import type { PlayerState, Vec3 } from '../src/contract/types.ts';
import { analyze } from '../src/trainer/analyze.ts';
import { RULES } from '../src/trainer/rules/index.ts';
import type { TrainerMap } from '../src/trainer/context.ts';
import type { Review, RuleId } from '../src/trainer/types.ts';
import * as C from '../src/trainer/config.ts';
import { done, fakeTimeline, openMap, round, shot, test, type Fake } from './trainer-fake.ts';

const R1 = round({ number: 1 }); // 200 .. 320, freeze ends 205
const ME = 6;                     // a CT at x = 600 looking at -X, toward slot 1 at x = 100

/** The open map, but anything farther than 2000 units to the side (|y| > 2000) is out of sight. */
const hiddenMap: TrainerMap = {
  traceLine(a: Vec3, b: Vec3) {
    if (Math.abs(a[1]) > 2000 || Math.abs(b[1]) > 2000) return { fraction: 0.5, endPos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], normal: null };
    return openMap.traceLine(a, b);
  },
};
const PARKED: Partial<PlayerState> = { origin: [0, 5000, 0] };

const rule = (id: RuleId) => RULES.find((r) => r.id === id)!;
function run(f: Fake, id: RuleId, map: TrainerMap | null = hiddenMap, labels: (() => string[]) | null = () => []): Review {
  return analyze({ tl: fakeTimeline(f), slot: ME, map, labels }, [rule(id)]);
}
const found = (rv: Review, id: RuleId) => rv.findings.filter((f) => f.rule === id);
const check = (rv: Review, id: RuleId) => rv.checks.find((c) => c.rule === id)!;

/** Only slot 1 is on the field among the enemies; `me` and `one` override ME's and slot 1's state. */
function scene(me: (t: number) => Partial<PlayerState> = () => ({}), one: (t: number) => Partial<PlayerState> = () => ({})) {
  return (slot: number, t: number): Partial<PlayerState> => {
    if (slot === ME) return { viewAngles: [0, 180, 0], ...me(t) };
    if (slot === 1) return one(t);
    if (slot <= 5) return PARKED;
    return {};
  };
}
const aimAtOne = (t: number, over = {}) => shot(t, ME, { angles: [0, 180, 0], origin: [600, 0, 0], ...over });

// ---------------------------------------------------------------- shot-in-air

/** A jump: gait 6 and a height that falls like gravity around t = 210. */
const jumping = (t: number): Partial<PlayerState> => ({ gaitSequence: 6, origin: [600, 0, 50 - 400 * (t - 210) ** 2] });

test('shot-in-air: a shot in the middle of a jump at an enemy 500 units away fires', () => {
  const rv = run({ rounds: [R1], shots: [aimAtOne(210)], state: scene(jumping) }, 'shot-in-air');
  const f = found(rv, 'shot-in-air')[0];
  assert.ok(f);
  assert.equal(f.others[0].slot, 1);
  assert.equal(f.confidence, 'measured');
});

test('shot-in-air: on the ground, or at point-blank, it does not fire', () => {
  assert.equal(found(run({ rounds: [R1], shots: [aimAtOne(210)], state: scene() }, 'shot-in-air'), 'shot-in-air').length, 0);
  const close = scene(jumping, () => ({ origin: [500, 0, 0] }));
  assert.equal(found(run({ rounds: [R1], shots: [aimAtOne(210)], state: close }, 'shot-in-air'), 'shot-in-air').length, 0);
});

test('shot-in-air: the player missing from the data is "not checked"', () => {
  const rv = run({ rounds: [R1], shots: [aimAtOne(210)], state: (s) => (s === ME ? { present: false } : {}) }, 'shot-in-air');
  assert.equal(check(rv, 'shot-in-air').checked, false);
});

// ---------------------------------------------------------------- crosshair-off

/** Slot 1 stays hidden until t = 210, then stands at x = 100. */
const appears = (t: number): Partial<PlayerState> => (t < 210 ? PARKED : {});

test('crosshair-off: 20 degrees to the side when the enemy appears, then a fight: fires with the side named', () => {
  const rv = run({ rounds: [R1], shots: [aimAtOne(210.5)], state: scene(() => ({ viewAngles: [0, 200, 0] }), appears) }, 'crosshair-off');
  const f = found(rv, 'crosshair-off')[0];
  assert.ok(f);
  assert.ok(Math.abs(f.at - 210) < 0.05);
  assert.ok((f.measures[0].value as number) > C.CROSSHAIR_OFF_TOTAL);
  assert.match(f.happened, /left of it/);
  assert.equal(f.confidence, 'estimated');
});

test('crosshair-off: crosshair on the head, or no fight after the spot, does not fire', () => {
  const on = run({ rounds: [R1], shots: [aimAtOne(210.5)], state: scene(() => ({}), appears) }, 'crosshair-off');
  assert.equal(found(on, 'crosshair-off').length, 0);
  const noFight = run({ rounds: [R1], shots: [], state: scene(() => ({ viewAngles: [0, 200, 0] }), appears) }, 'crosshair-off');
  assert.equal(found(noFight, 'crosshair-off').length, 0);
});

test('crosshair-off: an enemy far to the side is judged on height only', () => {
  const side = C.CROSSHAIR_SIDE_MAX + 10;
  const level = run({ rounds: [R1], shots: [aimAtOne(210.5)], state: scene(() => ({ viewAngles: [0, 180 + side, 0] }), appears) }, 'crosshair-off');
  assert.equal(found(level, 'crosshair-off').length, 0);
  const low = run({ rounds: [R1], shots: [aimAtOne(210.5)], state: scene(() => ({ viewAngles: [C.CROSSHAIR_OFF_HEIGHT + 5, 180 + side, 0] }), appears) }, 'crosshair-off');
  const f = found(low, 'crosshair-off')[0];
  assert.ok(f);
  assert.match(f.happened, /below/);
});

test('crosshair-off: without the map it is "not checked"', () => {
  const rv = run({ rounds: [R1], shots: [aimAtOne(210.5)], state: scene(() => ({ viewAngles: [0, 200, 0] }), appears) }, 'crosshair-off', null);
  assert.equal(check(rv, 'crosshair-off').checked, false);
});

// ---------------------------------------------------------------- long-spray

const far = () => ({ origin: [-900, 0, 0] as Vec3 });
const spray = (n: number, weapon = 'ak47') => Array.from({ length: n }, (_, i) => aimAtOne(210 + i * 0.1, { weapon, punch: i ? [2, 0] : [0, 0] }));

test('long-spray: 10 AK bullets in one spray at an enemy 1500 units away fires', () => {
  const rv = run({ rounds: [R1], shots: spray(10), state: scene(() => ({}), far) }, 'long-spray');
  const f = found(rv, 'long-spray')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 10);
  assert.equal(f.confidence, 'measured');
});

test('long-spray: 5 bullets, an enemy 500 units away, or an SMG does not fire', () => {
  assert.equal(found(run({ rounds: [R1], shots: spray(5), state: scene(() => ({}), far) }, 'long-spray'), 'long-spray').length, 0);
  assert.equal(found(run({ rounds: [R1], shots: spray(10), state: scene() }, 'long-spray'), 'long-spray').length, 0);
  assert.equal(found(run({ rounds: [R1], shots: spray(10, 'mp5navy'), state: scene(() => ({}), far) }, 'long-spray'), 'long-spray').length, 0);
});

test('long-spray: no shots and no player models is "not checked"', () => {
  const rv = run({ rounds: [R1], shots: [], state: scene(() => ({}), far) }, 'long-spray', hiddenMap, null);
  assert.equal(check(rv, 'long-spray').checked, false);
});

// ---------------------------------------------------------------- slow-reaction

/** Slot 1 shoots at ME (yaw 0 looks along +X, at ME). */
const enemyShot = (t: number) => shot(t, 1, { angles: [0, 0, 0], origin: [100, 0, 0] });

test('slow-reaction: 800 ms to the first aimed shot while the enemy fired first: fires', () => {
  const rv = run({ rounds: [R1], shots: [enemyShot(210.3), aimAtOne(210.8)], state: scene(() => ({}), appears) }, 'slow-reaction');
  const f = found(rv, 'slow-reaction')[0];
  assert.ok(f);
  assert.ok(Math.abs((f.measures[0].value as number) - 800) <= 40);
  assert.equal(f.measures[1].value, 'yes');
});

test('slow-reaction: a fast shot, or a slow one that cost nothing, does not fire', () => {
  const fast = run({ rounds: [R1], shots: [enemyShot(210.3), aimAtOne(210.3)], state: scene(() => ({}), appears) }, 'slow-reaction');
  assert.equal(found(fast, 'slow-reaction').length, 0);
  const free = run({ rounds: [R1], shots: [aimAtOne(210.8)], state: scene(() => ({}), appears) }, 'slow-reaction');
  assert.equal(found(free, 'slow-reaction').length, 0);
});

test('slow-reaction: while blind it does not fire; without the map it is "not checked"', () => {
  const fades = [{ time: 209.9, duration: 3, hold: 1, flags: 0, color: [255, 255, 255, 255] as [number, number, number, number] }];
  const blind = run({ rounds: [R1], shots: [enemyShot(210.3), aimAtOne(210.8)], screenFades: fades, hltv: false, recorderSlot: ME, state: scene(() => ({}), appears) }, 'slow-reaction');
  // in a player's own recording the screen fades are real: blind, no spot, no finding
  assert.equal(found(blind, 'slow-reaction').length, 0);
  const seeing = run({ rounds: [R1], shots: [enemyShot(210.3), aimAtOne(210.8)], hltv: false, recorderSlot: ME, state: scene(() => ({}), appears) }, 'slow-reaction');
  assert.equal(found(seeing, 'slow-reaction').length, 1);
  const noMap = run({ rounds: [R1], shots: [enemyShot(210.3), aimAtOne(210.8)], state: scene(() => ({}), appears) }, 'slow-reaction', null);
  assert.equal(check(noMap, 'slow-reaction').checked, false);
});

done();
