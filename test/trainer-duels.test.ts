// Unit tests for the Trainer's deaths and duels rules (src/trainer/rules/duels.ts): multi-peek,
// repeek-hurt, died-reloading, died-holding, lost-advantage, dry-peek. Run with:
//   node test/trainer-duels.test.ts
import assert from 'node:assert/strict';
import type { PlayerState, Vec3 } from '../src/contract/types.ts';
import { analyze } from '../src/trainer/analyze.ts';
import { RULES } from '../src/trainer/rules/index.ts';
import type { TrainerMap } from '../src/trainer/context.ts';
import type { Review, RuleId } from '../src/trainer/types.ts';
import { anim, done, fakeTimeline, grenadeEntity, kill, labels, openMap, round, shot, test, type Fake } from './trainer-fake.ts';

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
function run(f: Fake, id: RuleId, map: TrainerMap | null = hiddenMap, lb: (() => string[]) | null = labels): Review {
  return analyze({ tl: fakeTimeline(f), slot: ME, map, labels: lb }, [rule(id)]);
}
const found = (rv: Review, id: RuleId) => rv.findings.filter((f) => f.rule === id);
const check = (rv: Review, id: RuleId) => rv.checks.find((c) => c.rule === id)!;

/** Enemies 1 and 2 may be on the field, 3 to 5 are parked out of sight. */
function scene(over: Record<number, (t: number) => Partial<PlayerState>>) {
  return (slot: number, t: number): Partial<PlayerState> => {
    const base: Partial<PlayerState> = slot === ME ? { viewAngles: [0, 180, 0] } : slot >= 3 && slot <= 5 ? PARKED : {};
    return { ...base, ...(over[slot]?.(t) ?? {}) };
  };
}
/** ME out of sight until `t0`, then running in at x = 600. */
const runsIn = (t0: number) => (t: number): Partial<PlayerState> => (t < t0 ? { origin: [600, 5000, 0], velocity: [0, -250, 0] } : { velocity: [0, -250, 0] });

// ---------------------------------------------------------------- multi-peek

test('multi-peek: running into the lines of two enemies and dying: fires', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, ME)], state: scene({ [ME]: runsIn(219.5) }) }, 'multi-peek');
  const f = found(rv, 'multi-peek')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 2);
  assert.match(f.happened, /p1 and p2/);
});

test('multi-peek: only one enemy with a line, or the enemies walked into a still player: does not fire', () => {
  const one = run({ rounds: [R1], kills: [kill(220, 1, ME)], state: scene({ [ME]: runsIn(219.5), 2: () => PARKED }) }, 'multi-peek');
  assert.equal(found(one, 'multi-peek').length, 0);
  const still = run({ rounds: [R1], kills: [kill(220, 1, ME)], state: scene({ 1: (t) => (t < 219.5 ? PARKED : {}), 2: (t) => (t < 219.5 ? PARKED : {}) }) }, 'multi-peek');
  assert.equal(found(still, 'multi-peek').length, 0);
});

test('multi-peek: without the map it is "not checked"', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, ME)], state: scene({ [ME]: runsIn(219.5) }) }, 'multi-peek', null);
  assert.equal(check(rv, 'multi-peek').checked, false);
});

// ---------------------------------------------------------------- repeek-hurt

/** Slot 1 hits ME to `hp` at 212; ME steps out of sight 212.5 to 214, comes back, dies at 215. */
function repeek(hp: number): Fake {
  return {
    rounds: [R1], kills: [kill(215, 1, ME)],
    shots: [shot(211.95, 1, { angles: [0, 0, 0], origin: [100, 0, 0] })],
    state: scene({
      [ME]: (t) => ({
        health: t < 212 ? 100 : t < 215 ? hp : 0,
        ...(t >= 212.5 && t < 214 ? { origin: [600, 5000, 0] } : {}),
        velocity: t >= 212.3 && t < 214.3 ? [0, 200, 0] : [0, 0, 0],
      }),
      2: () => PARKED,
    }),
  };
}

test('repeek-hurt: hit to 40 HP, out of the line, back into it and killed: fires', () => {
  const f = found(run(repeek(40), 'repeek-hurt'), 'repeek-hurt')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 40);
  assert.equal(f.others[0].slot, 1);
});

test('repeek-hurt: still at 60 HP after the hit does not fire', () => {
  assert.equal(found(run(repeek(60), 'repeek-hurt'), 'repeek-hurt').length, 0);
});

test('repeek-hurt: without the player\'s health it is "not checked"', () => {
  const f = repeek(40);
  const inner = f.state!;
  f.state = (s, t) => ({ ...inner(s, t), ...(s === ME ? { health: null } : {}) });
  const rv = run(f, 'repeek-hurt');
  assert.equal(check(rv, 'repeek-hurt').checked, false);
});

// ---------------------------------------------------------------- died-reloading

const reloadAnims = (t: number) => ({ [ME]: [anim(205, 0), anim(t, 2)] });

test('died-reloading: killed 1 s into an AK reload: fires with the bullets left counted', () => {
  const rv = run({ rounds: [R1], kills: [kill(219, 1, ME)], anims: reloadAnims(218) }, 'died-reloading');
  const f = found(rv, 'died-reloading')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 30);
  assert.equal(f.confidence, 'estimated');
  assert.match(f.instead, /You still had bullets/);
});

test('died-reloading: a reload long over at the death does not fire', () => {
  const rv = run({ rounds: [R1], kills: [kill(219, 1, ME)], anims: reloadAnims(210) }, 'died-reloading');
  assert.equal(found(rv, 'died-reloading').length, 0);
});

test('died-reloading: without the player models it is "not checked"', () => {
  const rv = run({ rounds: [R1], kills: [kill(219, 1, ME)], anims: reloadAnims(218) }, 'died-reloading', hiddenMap, null);
  assert.equal(check(rv, 'died-reloading').checked, false);
});

// ---------------------------------------------------------------- died-holding

test('died-holding: killed with a flashbang in hand: fires', () => {
  const rv = run({ rounds: [R1], kills: [kill(218, 1, ME)], state: scene({ [ME]: (t) => (t >= 215 ? { weapon: 'flashbang' } : {}) }) }, 'died-holding');
  const f = found(rv, 'died-holding')[0];
  assert.ok(f);
  assert.ok(Math.abs((f.measures[1].value as number) - 3) < 0.15);
});

test('died-holding: killed with the rifle in hand does not fire', () => {
  const rv = run({ rounds: [R1], kills: [kill(218, 1, ME)] }, 'died-holding');
  assert.equal(found(rv, 'died-holding').length, 0);
});

test('died-holding: the player missing from the data is "not checked"', () => {
  const rv = run({ rounds: [R1], kills: [kill(218, 1, ME)], state: (s) => (s === ME ? { present: false } : {}) }, 'died-holding');
  assert.equal(check(rv, 'died-holding').checked, false);
});

// ---------------------------------------------------------------- lost-advantage

/** Slot 1 appears at 210; looking away (yaw 90) until `turns`, then at ME; kills ME at 211.5. */
const duel = (turns: number): Fake => ({
  rounds: [R1], kills: [kill(211.5, 1, ME)],
  state: scene({ 1: (t) => (t < 210 ? PARKED : { viewAngles: [0, t < turns ? 90 : 0, 0] }), 2: () => PARKED }),
});

test('lost-advantage: saw him a second before he saw you and still died: fires', () => {
  const f = found(run(duel(211), 'lost-advantage'), 'lost-advantage')[0];
  assert.ok(f);
  assert.ok((f.measures[0].value as number) >= 900);
  assert.match(f.happened, /before he saw you/);
});

test('lost-advantage: both saw each other at once does not fire', () => {
  assert.equal(found(run(duel(0), 'lost-advantage'), 'lost-advantage').length, 0);
});

test('lost-advantage: without the map it is "not checked"', () => {
  assert.equal(check(run(duel(211), 'lost-advantage', null), 'lost-advantage').checked, false);
});

// ---------------------------------------------------------------- dry-peek

/** Slot 1 holds still at x = 100 aiming at ME's spot; ME runs into his view at 219.5 and dies at 220.5. */
const peek = (extra: Partial<Fake> = {}): Fake => ({
  rounds: [R1], kills: [kill(220.5, 1, ME)], state: scene({ [ME]: runsIn(219.5), 2: () => PARKED }), ...extra,
});

test('dry-peek: running into an enemy who holds the angle, no utility, dead a second later: fires', () => {
  const f = found(run(peek(), 'dry-peek'), 'dry-peek')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 0);
  assert.equal(f.others[0].slot, 1);
});

test('dry-peek: a teammate\'s flash just before the peek does not fire', () => {
  const rv = run(peek({
    effects: [{ time: 219, type: 'flashbang', origin: [300, 0, 10], data: { entity: 50 } }],
    entities: (t) => (t > 218.5 && t < 219 ? [grenadeEntity(50, 'flashbang', [300, 0, 10], 7)] : []),
  }), 'dry-peek');
  assert.equal(found(rv, 'dry-peek').length, 0);
});

test('dry-peek: without the map it is "not checked"', () => {
  assert.equal(check(run(peek(), 'dry-peek', null), 'dry-peek').checked, false);
});

done();
