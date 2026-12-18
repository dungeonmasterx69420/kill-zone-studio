// Unit tests for the Trainer's utility and economy rules (src/trainer/rules/utility.ts). Run with:
//   node test/trainer-utility.test.ts
import assert from 'node:assert/strict';
import type { DemoTimeline, EffectEvent, EntityState, Vec3, WeaponMenuData } from '../src/contract/types.ts';
import { analyze } from '../src/trainer/analyze.ts';
import type { TrainerMap } from '../src/trainer/context.ts';
import { RULES } from '../src/trainer/rules/index.ts';
import type { Review, RuleId } from '../src/trainer/types.ts';
import { done, fakeTimeline, grenadeEntity, kill, openMap, round, test, wallMap, type Fake } from './trainer-fake.ts';

const R1 = round({ number: 1 }); // 200 .. 320, freeze ends 205
const R2 = round({ number: 2 }); // 400 .. 520, freeze ends 405
const ME = 6;                     // a CT at x = 600

function run(f: Fake, id: RuleId, map: TrainerMap | null = openMap, extra?: (tl: DemoTimeline) => void): Review {
  const tl = fakeTimeline(f);
  extra?.(tl);
  return analyze({ tl, slot: ME, map, labels: () => [] }, [RULES.find((r) => r.id === id)!]);
}
const found = (rv: Review, id: RuleId) => rv.findings.filter((f) => f.rule === id);
const check = (rv: Review, id: RuleId) => rv.checks.find((c) => c.rule === id)!;
const gone = (s: number) => (s === ME ? { present: false } : {});

/** Grenades going off at the given times and places, thrown by `owner` (entity seen just before).
 *  An HE sends two explosion effects at once, as the game does: the fireball, then eexplo. */
function grenades(kind: 'flashbang' | 'hegrenade', owner: number, list: { t: number; o: Vec3 }[]) {
  const effects: EffectEvent[] = list.flatMap((g, i): EffectEvent[] => (kind === 'flashbang'
    ? [{ time: g.t, type: 'flashbang', origin: g.o, data: { entity: 50 + i } }]
    : [{ time: g.t, type: 'explosion', origin: g.o, data: { entity: 50 + i, sprite: 'sprites/fexplo.spr' } },
      { time: g.t, type: 'explosion', origin: g.o, data: { entity: 50 + i, sprite: 'sprites/eexplo.spr' } }]));
  const entities = (t: number): EntityState[] => list.flatMap((g, i) => (t > g.t - 1 && t < g.t ? [grenadeEntity(50 + i, kind, g.o, owner)] : []));
  return { effects, entities };
}

// ---------------------------------------------------------------- wasted-flash

test('wasted-flash: a flash that pops far from everybody blinds nobody', () => {
  const rv = run({ rounds: [R1], ...grenades('flashbang', ME, [{ t: 220, o: [3000, 3000, 10] }]) }, 'wasted-flash');
  const f = found(rv, 'wasted-flash')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, 0);
  assert.equal(f.severity, 'low');
});

test('wasted-flash: a flash that blinds the Ts, or one team-flash reports, is not wasted', () => {
  const useful = run({ rounds: [R1], ...grenades('flashbang', ME, [{ t: 220, o: [50, 0, 10] }]) }, 'wasted-flash', wallMap(550));
  assert.equal(found(useful, 'wasted-flash').length, 0);
  const team = run({ rounds: [R1], ...grenades('flashbang', ME, [{ t: 220, o: [650, 0, 10] }]), state: (s) => (s >= 7 ? { viewAngles: [0, 180, 0] } : {}) }, 'wasted-flash', wallMap(550));
  assert.equal(found(team, 'wasted-flash').length, 0);
});

test('wasted-flash: without the map it is "not checked"', () => {
  assert.equal(check(run({ rounds: [R1], ...grenades('flashbang', ME, [{ t: 220, o: [3000, 3000, 10] }]) }, 'wasted-flash', null), 'wasted-flash').checked, false);
});

test('wasted-flash: in a player\'s own recording, an enemy missing from the data means no verdict', () => {
  const rv = run({ rounds: [R1], hltv: false, recorderSlot: ME, ...grenades('flashbang', ME, [{ t: 220, o: [3000, 3000, 10] }]), state: (s) => (s === 1 ? { present: false } : {}) }, 'wasted-flash');
  assert.equal(found(rv, 'wasted-flash').length, 0);
});

// ---------------------------------------------------------------- unused-utility

const own: Partial<Fake> = { hltv: false, recorderSlot: ME };
function inventory(bits: number, flashes = 2) {
  return (tl: DemoTimeline) => {
    const menu: WeaponMenuData = { keys: [], textMenus: [], carried: [{ time: 0, bits }], weapons: [{ id: 25, slot: 3, position: 2, ammo1: 11 }] };
    Object.assign(tl, { weaponMenu: menu, ammoCountAt: (type: number) => (type === 11 ? flashes : null) });
  };
}

test('unused-utility: killed while carrying two flashbangs (own recording)', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, ME)], ...own }, 'unused-utility', openMap, inventory((1 << 25) | (1 << 22)));
  const f = found(rv, 'unused-utility')[0];
  assert.ok(f);
  assert.equal(f.measures[0].value, '2 flashbangs');
  assert.equal(f.confidence, 'measured');
});

test('unused-utility: no grenades carried, or survived: no finding', () => {
  const none = run({ rounds: [R1], kills: [kill(220, 1, ME)], ...own }, 'unused-utility', openMap, inventory(1 << 22));
  assert.equal(found(none, 'unused-utility').length, 0);
  const alive = run({ rounds: [R1], ...own }, 'unused-utility', openMap, inventory(1 << 25));
  assert.equal(found(alive, 'unused-utility').length, 0);
});

test('unused-utility: in an HLTV demo it is "not checked"', () => {
  const rv = run({ rounds: [R1], kills: [kill(220, 1, ME)] }, 'unused-utility', openMap, inventory(1 << 25));
  assert.equal(check(rv, 'unused-utility').checked, false);
  assert.match(check(rv, 'unused-utility').reason!, /own recording/);
});

// ---------------------------------------------------------------- he-no-damage

const three = [{ t: 220, o: [100, 0, 0] as Vec3 }, { t: 240, o: [100, 0, 0] as Vec3 }, { t: 260, o: [100, 0, 0] as Vec3 }];

test('he-no-damage: three HE grenades and none hurt an enemy: a match habit', () => {
  const rv = run({ rounds: [R1], ...grenades('hegrenade', ME, three) }, 'he-no-damage');
  const f = found(rv, 'he-no-damage')[0];
  assert.ok(f);
  assert.equal(f.scope, 'match');
  assert.equal(f.measures[1].n, 3);
  assert.equal(f.measures[1].value, '3 (100%)');
});

test('he-no-damage: two of three hurt p1: no finding; two thrown are too few', () => {
  const hurt = (s: number, t: number) => (s === 1 ? { health: t < 220.05 ? 100 : t < 240.05 ? 60 : 30 } : {});
  const rv = run({ rounds: [R1], ...grenades('hegrenade', ME, three), state: hurt }, 'he-no-damage');
  assert.equal(found(rv, 'he-no-damage').length, 0);
  const two = run({ rounds: [R1], ...grenades('hegrenade', ME, three.slice(0, 2)) }, 'he-no-damage');
  assert.equal(found(two, 'he-no-damage').length, 0);
});

test('he-no-damage: the two explosion effects of one HE count as one grenade', () => {
  const g = grenades('hegrenade', ME, three); // each HE above sends fexplo and eexplo
  assert.equal(g.effects.length, 6);
  const rv = run({ rounds: [R1], ...g }, 'he-no-damage');
  assert.equal(found(rv, 'he-no-damage')[0].measures[0].value, 3);
});

test('he-no-damage: unknown enemy health is "not checked"', () => {
  const rv = run({ rounds: [R1], ...grenades('hegrenade', ME, three), state: (s) => (s <= 5 ? { health: null } : {}) }, 'he-no-damage');
  assert.equal(check(rv, 'he-no-damage').checked, false);
});

// ---------------------------------------------------------------- bad-buy

/** Round 2: ME has $5000 and buys an M4A1 ($3100) just before freeze end; the teammates `mates`. */
function buys(mates: 'save' | 'buy') {
  return (s: number, t: number) => {
    if (s < 6) return {};
    const buyer = s === ME || mates === 'buy';
    if (t < 400) return { money: buyer ? 5000 : 1000 };
    return buyer ? { money: t < 403 ? 5000 : 1900, weapon: 'm4a1' } : { money: 1000, weapon: 'usp' };
  };
}

test('bad-buy: a rifle bought alone while the team saves', () => {
  const rv = run({ rounds: [R1, R2], state: buys('save') }, 'bad-buy');
  const f = found(rv, 'bad-buy')[0];
  assert.ok(f);
  assert.equal(f.liveRound, 2);
  assert.match(f.happened, /while your teammates saved/);
});

test('bad-buy: buying with the team, or a pistol round: no finding', () => {
  const together = run({ rounds: [R1, R2], state: buys('buy') }, 'bad-buy');
  assert.equal(found(together, 'bad-buy').length, 0);
  const pistol = run({ rounds: [R2], state: buys('save') }, 'bad-buy');
  assert.equal(found(pistol, 'bad-buy').length, 0);
});

test('bad-buy: unknown money is "not checked"', () => {
  const rv = run({ rounds: [R1, R2], state: (s) => (s >= 6 ? { money: null } : {}) }, 'bad-buy');
  assert.equal(check(rv, 'bad-buy').checked, false);
});

// ---------------------------------------------------------------- lost-save

// Four CTs die at 210..213: 1 against 5. ME dies at 220 with an M4A1.
const wiped = [kill(210, 1, 7), kill(211, 1, 8), kill(212, 1, 9), kill(213, 1, 10), kill(220, 1, ME)];
const m4 = (s: number) => (s === ME ? { weapon: 'm4a1' } : {});

test('lost-save: died with an M4A1 after his team was down to 2 against 5', () => {
  const rv = run({ rounds: [R1], kills: wiped, state: m4 }, 'lost-save');
  const f = found(rv, 'lost-save')[0];
  assert.ok(f);
  assert.equal(f.measures[1].value, '2 against 5');
  assert.match(f.costNote, /\$3100 M4A1/);
});

test('lost-save: a pistol, a won round, or an even fight: no finding', () => {
  assert.equal(found(run({ rounds: [R1], kills: wiped, state: (s) => (s === ME ? { weapon: 'usp' } : {}) }, 'lost-save'), 'lost-save').length, 0);
  assert.equal(found(run({ rounds: [round({ number: 1, winner: 'CT' })], kills: wiped, state: m4 }, 'lost-save'), 'lost-save').length, 0);
  assert.equal(found(run({ rounds: [R1], kills: [kill(220, 1, ME)], state: m4 }, 'lost-save'), 'lost-save').length, 0);
});

test('lost-save: a Terrorist fighting for a planted bomb is not saving', () => {
  const ct = round({ number: 1, winner: 'CT' });
  const tSide = analyze({
    tl: Object.assign(fakeTimeline({ rounds: [ct], kills: [kill(210, 6, 2), kill(211, 6, 3), kill(212, 6, 4), kill(213, 6, 5), kill(230, 7, 1)], state: (s) => (s === 1 ? { weapon: 'ak47' } : {}) }),
      { bombEvents: [{ time: 208, type: 'planted', slot: 1, origin: [0, 0, 0] }] }),
    slot: 1, map: openMap, labels: () => [],
  }, [RULES.find((r) => r.id === 'lost-save')!]);
  assert.equal(found(tSide, 'lost-save').length, 0);
});

test('lost-save: missing presence is "not checked"', () => {
  assert.equal(check(run({ rounds: [R1], kills: wiped, state: gone }, 'lost-save'), 'lost-save').checked, false);
});

done();
