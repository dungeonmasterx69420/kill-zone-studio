// Unit tests for the Trainer's teamplay rules (src/trainer/rules/team.ts). Run with:
//   node test/trainer-team.test.ts
import assert from 'node:assert/strict';
import type { BombEvent, DemoTimeline } from '../src/contract/types.ts';
import { analyze } from '../src/trainer/analyze.ts';
import type { TrainerMap } from '../src/trainer/context.ts';
import { RULES } from '../src/trainer/rules/index.ts';
import type { Review, RuleId } from '../src/trainer/types.ts';
import * as C from '../src/trainer/config.ts';
import { done, fakeTimeline, kill, openMap, round, shot, test, type Fake } from './trainer-fake.ts';

const R1 = round({ number: 1 }); // 200 .. 320, freeze ends 205
const ME = 6;                     // a CT at x = 600

function run(f: Fake, id: RuleId, map: TrainerMap | null = openMap, extra?: (tl: DemoTimeline) => void): Review {
  const tl = fakeTimeline(f);
  extra?.(tl);
  return analyze({ tl, slot: ME, map, labels: () => [] }, [RULES.find((r) => r.id === id)!]);
}
const found = (rv: Review, id: RuleId) => rv.findings.filter((f) => f.rule === id);
const check = (rv: Review, id: RuleId) => rv.checks.find((c) => c.rule === id)!;
const gone = (s: number) => (s === ME ? { present: false } : {});

// ---------------------------------------------------------------- missed-trade

// p7 (CT, x = 700) dies to p1 (T, x = 100); ME at x = 600 looks toward p1.
const lookWest = (s: number) => (s === ME ? { viewAngles: [0, 180, 0] as [number, number, number] } : {});

test('missed-trade: a teammate 100 units away dies, the killer is in view, nobody trades', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, 7)], state: lookWest }, 'missed-trade');
  const f = found(rv, 'missed-trade')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 100);
  assert.match(String(f.measures[1].value), /^yes/);
  assert.match(f.happened, /did not shoot at him/);
  assert.equal(f.others[0].slot, 1);
});

test('missed-trade: traded by anyone, too far away, or busy with another enemy: no finding', () => {
  const traded = run({ rounds: [R1], kills: [kill(220, 1, 7), kill(223, 8, 1)], state: lookWest }, 'missed-trade');
  assert.equal(found(traded, 'missed-trade').length, 0);
  const far = run({ rounds: [R1], kills: [kill(220, 1, 7)], state: (s) => (s === ME ? { origin: [600, C.TRADE_DISTANCE + 200, 0] } : {}) }, 'missed-trade');
  assert.equal(found(far, 'missed-trade').length, 0);
  // ME is shooting at p2 (x = 200) at the time
  const busy = run({ rounds: [R1], kills: [kill(220, 1, 7)], shots: [shot(221, ME, { angles: [0, 180, 0] })], state: (s) => (s === ME ? { viewAngles: [0, 180, 0] } : s === 1 ? { origin: [100, 400, 0] } : {}) }, 'missed-trade');
  assert.equal(found(busy, 'missed-trade').length, 0);
});

test('missed-trade: the killer never in view and a wall between the player and the teammate: no finding', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, 7)], state: (s) => (s === 7 ? { origin: [600, 300, 0] } : {}) }, 'missed-trade', { traceLine: (a, b) => ((a[1] - 150) * (b[1] - 150) < 0 ? { fraction: 0.5, endPos: b, normal: null } : openMap.traceLine(a, b)) });
  assert.equal(found(rv, 'missed-trade').length, 0);
});

test('missed-trade: without the map (no sight lines) it is "not checked"', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, 7)], state: lookWest }, 'missed-trade', null);
  assert.equal(check(rv, 'missed-trade').checked, false);
});

// ---------------------------------------------------------------- stacked

// Every CT stands at x = 600..1000, y = 0: inside site A. Site B is far away.
const sites: TrainerMap = { ...openMap, bombTargets: [{ mins: [500, -100, -50], maxs: [1000, 100, 50] }, { mins: [5000, 5000, -50], maxs: [5200, 5200, 50] }] };

test('stacked: five CTs on one site for the first 45 s with no T seen: a team note', () => {
  const rv = run({ rounds: [R1] }, 'stacked', sites);
  const f = found(rv, 'stacked')[0];
  assert.ok(f);
  assert.equal(f.teamNote, true);
  assert.equal(f.measures[0].value, 5);
  assert.equal(f.confidence, 'estimated');
});

test('stacked: three CTs, the T side, or a T seen near the site: no finding', () => {
  const three = run({ rounds: [R1], state: (s) => (s === 9 || s === 10 ? { origin: [5100, 5100, 0] } : {}) }, 'stacked', sites);
  assert.equal(found(three, 'stacked').length, 0);
  const asT = analyze({ tl: fakeTimeline({ rounds: [R1] }), slot: 1, map: sites, labels: () => [] }, [RULES.find((r) => r.id === 'stacked')!]);
  assert.equal(found(asT, 'stacked').length, 0);
  const seen = run({ rounds: [R1], state: lookWest }, 'stacked', sites);
  assert.equal(found(seen, 'stacked').length, 0);
});

test('stacked: without the map it is "not checked"; a map without bomb sites says so', () => {
  assert.equal(check(run({ rounds: [R1] }, 'stacked', null), 'stacked').checked, false);
  assert.match(check(run({ rounds: [R1] }, 'stacked', openMap), 'stacked').reason!, /fewer than two bomb sites/);
});

// ---------------------------------------------------------------- late-rotate

const planted = (t: number, x: number): BombEvent => ({ time: t, type: 'planted', slot: 1, origin: [x, 0, 0] });
const withPlant = (t: number, x: number) => (tl: DemoTimeline) => { (tl as { bombEvents: BombEvent[] }).bombEvents = [planted(t, x)]; };

test('late-rotate: bomb planted 3600 units away and the player never moves toward it', () => {
  const rv = run({ rounds: [R1] }, 'late-rotate', openMap, withPlant(230, -3000));
  const f = found(rv, 'late-rotate')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 3600);
  assert.match(f.happened, /did not move toward it/);
});

test('late-rotate: moving toward the bomb at once, being close, or saving 2 against 5: no finding', () => {
  const moving = run({ rounds: [R1], state: (s, t) => (s === ME && t > 230 ? { origin: [600 - (t - 230) * 200, 0, 0] } : {}) }, 'late-rotate', openMap, withPlant(230, -3000));
  assert.equal(found(moving, 'late-rotate').length, 0);
  const close = run({ rounds: [R1] }, 'late-rotate', openMap, withPlant(230, 0));
  assert.equal(found(close, 'late-rotate').length, 0);
  const save = run({ rounds: [R1], kills: [kill(210, 1, 7), kill(211, 1, 8), kill(212, 1, 9)] }, 'late-rotate', openMap, withPlant(230, -3000));
  assert.equal(found(save, 'late-rotate').length, 0);
});

test('late-rotate: missing presence is "not checked"', () => {
  assert.equal(check(run({ rounds: [R1], state: gone }, 'late-rotate', openMap, withPlant(230, -3000)), 'late-rotate').checked, false);
});

done();
