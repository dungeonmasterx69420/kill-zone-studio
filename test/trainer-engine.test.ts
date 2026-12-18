// Unit tests for the Trainer's engine and its first rules (src/trainer/). Run with:
//   node test/trainer-engine.test.ts
import assert from 'node:assert/strict';
import { analyze } from '../src/trainer/analyze.ts';
import { RULES } from '../src/trainer/rules/index.ts';
import type { Rule } from '../src/trainer/rule.ts';
import type { Review, RuleId } from '../src/trainer/types.ts';
import * as C from '../src/trainer/config.ts';
import { done, fakeTimeline, grenadeEntity, kill, openMap, round, shot, test, wallMap, type Fake } from './trainer-fake.ts';
import type { TrainerMap } from '../src/trainer/context.ts';

const R1 = round({ number: 1 }); // 200 .. 320, freeze ends 205
const ME = 6;                     // a CT at x = 600

const rule = (id: RuleId): Rule => RULES.find((r) => r.id === id)!;
function run(f: Fake, id: RuleId, map: TrainerMap | null = openMap, slot = ME): Review {
  return analyze({ tl: fakeTimeline(f), slot, map, labels: () => [] }, [rule(id)]);
}
const found = (rv: Review, id: RuleId) => rv.findings.filter((f) => f.rule === id);
const check = (rv: Review, id: RuleId) => rv.checks.find((c) => c.rule === id)!;

// ME looks at slot 1 (x = 100, 500 units away) and fires an AK.
const facing = (slot: number) => (slot === ME ? { viewAngles: [0, 180, 0] as [number, number, number] } : {});
const atEnemy = (t: number) => shot(t, ME, { angles: [0, 180, 0], origin: [600, 0, 0] });

// ---------------------------------------------------------------- engine

test('ids are rule:liveRound:steamId:time and the same on every run', () => {
  const f: Fake = { rounds: [R1], shots: [atEnemy(210)], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [200, 0, 0] } : {}) }) };
  const a = run(f, 'shot-moving'), b = run(f, 'shot-moving');
  assert.equal(found(a, 'shot-moving').length, 1);
  assert.equal(found(a, 'shot-moving')[0].id, 'shot-moving:1:STEAM_0:0:6:210.0');
  assert.deepEqual(a.findings.map((x) => x.id), b.findings.map((x) => x.id));
});

test('warmup and knife rounds are skipped', () => {
  const warm = round({ number: 1, warmup: true, liveNumber: 0 });
  const rv = run({ rounds: [warm], shots: [atEnemy(210)], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [200, 0, 0] } : {}) }) }, 'shot-moving');
  assert.equal(rv.findings.length, 0);
  assert.equal(rv.rounds.length, 0);
});

test('the same mistake within a few seconds is shown once with a count', () => {
  const rv = run({ rounds: [R1], shots: [atEnemy(210), atEnemy(211), atEnemy(220)], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [200, 0, 0] } : {}) }) }, 'shot-moving');
  const l = found(rv, 'shot-moving');
  assert.equal(l.length, 2);
  assert.equal(l[0].count, 2);
  assert.equal(l[1].count, undefined);
});

test('a round with no finding is listed with none, and severity follows the cost', () => {
  const R2 = round({ number: 2 });
  const rv = run({
    rounds: [R1, R2], shots: [atEnemy(210)], kills: [kill(212, 1, ME)],
    state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [200, 0, 0] } : {}) }),
  }, 'shot-moving');
  assert.equal(rv.rounds.length, 2);
  assert.equal(rv.rounds[1].findingIds.length, 0);
  const f = found(rv, 'shot-moving')[0];
  // died 2 s later, team 5 against 5 before the death, round lost (winner T): the round
  assert.equal(f.cost, 'round');
  assert.equal(f.severity, 'high');
});

test('a rule whose data is missing is "not checked" with the reason, never "no mistakes"', () => {
  const rv = run({ rounds: [R1], state: (s) => (s === ME ? { present: false } : {}) }, 'shot-moving');
  const c = check(rv, 'shot-moving');
  assert.equal(c.checked, false);
  assert.match(c.reason!, /in the demo's data only 0%/);
});

// ---------------------------------------------------------------- shot-moving / late-stop

test('shot-moving: first bullet at 200 u/s with an AK fires; measured', () => {
  const rv = run({ rounds: [R1], shots: [atEnemy(210)], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [200, 0, 0] } : {}) }) }, 'shot-moving');
  const f = found(rv, 'shot-moving')[0];
  assert.ok(f);
  assert.equal(f.confidence, 'measured');
  assert.equal(f.measures[0].value, 200);
  assert.equal(f.others[0].slot, 1);
  assert.equal(f.drill, 'counter-strafe');
});

test('shot-moving: at 100 u/s, at point-blank, or with a knife it does not fire', () => {
  const slow = run({ rounds: [R1], shots: [atEnemy(210)], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [100, 0, 0] } : {}) }) }, 'shot-moving');
  assert.equal(found(slow, 'shot-moving').length, 0);
  const close = run({ rounds: [R1], shots: [atEnemy(210)], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [200, 0, 0], origin: [250, 0, 0] } : {}) }) }, 'shot-moving');
  assert.equal(found(close, 'shot-moving').length, 0);
  const knife = run({ rounds: [R1], shots: [shot(210, ME, { weapon: 'knife', angles: [0, 180, 0] })], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [200, 0, 0] } : {}) }) }, 'shot-moving');
  assert.equal(found(knife, 'shot-moving').length, 0);
});

test('shot-moving: a pistol counts from the HLTV floor, an SMG never', () => {
  const pistol = (v: number) => run({ rounds: [R1], shots: [shot(210, ME, { weapon: 'usp', angles: [0, 180, 0] })], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [v, 0, 0] } : {}) }) }, 'shot-moving');
  assert.equal(found(pistol(C.ZERO_LIMIT_MIN_SPEED_HLTV - 5), 'shot-moving').length, 0);
  assert.equal(found(pistol(C.ZERO_LIMIT_MIN_SPEED_HLTV + 60), 'shot-moving').length, 1);
  const smg = run({ rounds: [R1], shots: [shot(210, ME, { weapon: 'mp5navy', angles: [0, 180, 0] })], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [240, 0, 0] } : {}) }) }, 'shot-moving');
  assert.equal(found(smg, 'shot-moving').length, 0);
});

test('shot-moving: limits under the HLTV speed floor (AWP 10 u/s) count from the floor', () => {
  const awp = (v: number) => run({ rounds: [R1], shots: [shot(210, ME, { weapon: 'awp', angles: [0, 180, 0] })], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [v, 0, 0] } : {}) }) }, 'shot-moving');
  assert.equal(found(awp(C.ZERO_LIMIT_MIN_SPEED_HLTV - 10), 'shot-moving').length, 0);
  const f = found(awp(C.ZERO_LIMIT_MIN_SPEED_HLTV + 60), 'shot-moving')[0];
  assert.ok(f);
  assert.match(f.measures[0].limit!, /10 u\/s or less \(AWP\); counted from 40 u\/s/);
});

test('shot-moving: no shot events and no player models to read shots from is "not checked"', () => {
  const rv = analyze({ tl: fakeTimeline({ rounds: [R1], shots: [] }), slot: ME, map: openMap, labels: null }, [rule('shot-moving')]);
  assert.equal(check(rv, 'shot-moving').checked, false);
  assert.match(check(rv, 'shot-moving').reason!, /no shots/);
});

test('late-stop: slowing from 260 to 180 u/s at the first bullet fires; shot-moving does not', () => {
  const f: Fake = { rounds: [R1], shots: [atEnemy(210)], state: (s, t) => ({ ...facing(s), ...(s === ME ? { velocity: [t < 209.9 ? 260 : 180, 0, 0] } : {}) }) };
  assert.equal(found(run(f, 'late-stop'), 'late-stop').length, 1);
  assert.equal(found(run(f, 'shot-moving'), 'shot-moving').length, 0);
});

test('late-stop: a steady 180 u/s is shot-moving, not late-stop; missing presence is "not checked"', () => {
  const f: Fake = { rounds: [R1], shots: [atEnemy(210)], state: (s) => ({ ...facing(s), ...(s === ME ? { velocity: [180, 0, 0] } : {}) }) };
  assert.equal(found(run(f, 'late-stop'), 'late-stop').length, 0);
  const gone = run({ rounds: [R1], shots: [atEnemy(210)], state: (s) => (s === ME ? { present: false } : {}) }, 'late-stop');
  assert.equal(check(gone, 'late-stop').checked, false);
});

// ---------------------------------------------------------------- untraded-death

test('untraded-death: killed far from the group, nobody traded: the player\'s finding', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, ME)], state: (s) => (s === ME ? { origin: [5000, 0, 0] } : {}) }, 'untraded-death');
  const f = found(rv, 'untraded-death')[0];
  assert.ok(f);
  assert.equal(f.teamNote, false);
  assert.equal(f.measures[0].value, 4000); // slot 10 stands at x = 1000
});

test('untraded-death: close to the group it is a team note; traded or last alive it does not fire', () => {
  const close = run({ rounds: [R1], kills: [kill(220, 1, ME)] }, 'untraded-death');
  assert.equal(found(close, 'untraded-death')[0].teamNote, true);
  const traded = run({ rounds: [R1], kills: [kill(220, 1, ME), kill(220 + C.TRADE_WINDOW - 0.5, 7, 1)] }, 'untraded-death');
  assert.equal(found(traded, 'untraded-death').length, 0);
  const last = run({ rounds: [R1], kills: [kill(210, 1, 7), kill(211, 1, 8), kill(212, 1, 9), kill(213, 1, 10), kill(220, 1, ME)] }, 'untraded-death');
  assert.equal(found(last, 'untraded-death').length, 0);
});

test('untraded-death: missing presence is "not checked"', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, ME)], state: (s) => (s === ME ? { present: false } : {}) }, 'untraded-death');
  assert.equal(check(rv, 'untraded-death').checked, false);
});

// ---------------------------------------------------------------- team-flash

const flashAt = (t: number, x: number) => ({ time: t, type: 'flashbang' as const, origin: [x, 0, 10] as [number, number, number], data: { entity: 50 } });
const thrownBy = (owner: number, x: number) => (t: number) => (t > 219 && t < 220 ? [grenadeEntity(50, 'flashbang', [x, 0, 10], owner)] : []);

test('team-flash: a flash popping in front of teammates who look at it fires', () => {
  const rv = run({
    rounds: [R1], effects: [flashAt(220, 650)], entities: thrownBy(ME, 650),
    state: (s) => (s >= 7 ? { viewAngles: [0, 180, 0] } : {}),
  }, 'team-flash');
  const f = found(rv, 'team-flash')[0];
  assert.ok(f);
  assert.equal(f.confidence, 'estimated');
  assert.ok((f.measures[0].value as number) >= 1);
});

test('team-flash: a flash behind a wall from the team does not fire; a teammate\'s flash is not ours', () => {
  const walled = run({ rounds: [R1], effects: [flashAt(220, 100)], entities: thrownBy(ME, 100) }, 'team-flash', wallMap(300));
  assert.equal(found(walled, 'team-flash').length, 0);
  const theirs = run({ rounds: [R1], effects: [flashAt(220, 650)], entities: thrownBy(7, 650), state: (s) => (s >= 7 ? { viewAngles: [0, 180, 0] } : {}) }, 'team-flash');
  assert.equal(found(theirs, 'team-flash').length, 0);
});

test('team-flash: without the map it is "not checked"', () => {
  const rv = run({ rounds: [R1], effects: [flashAt(220, 650)], entities: thrownBy(ME, 650) }, 'team-flash', null);
  assert.equal(check(rv, 'team-flash').checked, false);
  assert.match(check(rv, 'team-flash').reason!, /map file was not found/);
});

done();
