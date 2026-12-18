// The HUD rules read from the game's client library for the 2.0 release: the kill feed's names,
// the money after a change, the round clock's colour and when it hides, the status line about the
// player under the crosshair, the pickup list, the weapon menu, and the demo side that feeds them
// (src/demo/hudextra.ts, src/demo/finalize.ts). Run with:
//   node test/hud-game-rules.test.ts
import assert from 'node:assert/strict';
import type { MoneyChangeEvent, WeaponMenuData } from '../src/contract/types.ts';
import type { GameMsg } from '../src/demo/parser.ts';
import { clockHiddenSpans, moneyChanges, statusBarEvents, statusIconList } from '../src/demo/hudextra.ts';
import { deathNoticeNames, feedName, finalize } from '../src/demo/finalize.ts';
import { DemoParser } from '../src/demo/parser.ts';
import { Timeline } from '../src/demo/timeline.ts';
import { existsSync, readFileSync } from 'node:fs';
import {
  clockHiddenAt, clockRedAt, historyRows, moneyLookAt, pickupHistoryAt, statusLine, weaponMenuAt, weaponMenuSteps, type MenuTimeline,
} from '../src/hud/hudlogic.ts';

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

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

// ------------------------------------------------------------------ kill feed names

test('kill feed: the names at the moment of the kill message, a kill-assist name included', () => {
  const user = (t: number, slot: number, name: string): GameMsg => ({ t, k: 'userinfo', slot, userId: slot, info: { name } });
  const death: GameMsg = { t: 157.978, k: 'death', killer: 10, victim: 3, hs: false, weapon: 'deagle' };
  const msgs: GameMsg[] = [
    user(0, 10, 'jean'), user(0, 3, 'zywoo'), user(0, 4, 'arc'),
    // the plugin renames the killer for the kill message and back, all in one frame
    user(157.978, 10, 'jean + arc'), death, user(157.978, 10, 'jean'),
  ];
  const names = deathNoticeNames(msgs).get(death);
  assert.deepEqual(names, { killer: 'jean + arc', victim: 'zywoo' });
});

test('kill feed: a name is kept to 31 bytes without cutting a letter in two', () => {
  assert.equal(feedName('short'), 'short');
  const long = 'a'.repeat(30) + 'é';   // 30 + 2 bytes
  assert.equal(feedName(long), 'a'.repeat(30));
  assert.equal(feedName('b'.repeat(40)), 'b'.repeat(31));
});

// ------------------------------------------------------------------ money

test('money: the change counts from 0 after ResetHUD, as the HUD forgets the old amount', () => {
  const msgs: GameMsg[] = [
    { t: 1, k: 'money', money: 800, showDelta: false },
    { t: 5, k: 'money', money: 1100, showDelta: true },
    { t: 10, k: 'resethud' },
    { t: 10, k: 'money', money: 1100, showDelta: false },
    { t: 12, k: 'money', money: 400, showDelta: true },
  ];
  assert.deepEqual(moneyChanges(msgs).map((m) => m.delta), [800, 300, 1100, -700]);
});

test('money: green after a gain, red after spending, fading back to orange over 5 s', () => {
  const changes: MoneyChangeEvent[] = [
    { time: 10, money: 1100, delta: 300, showDelta: true },
    { time: 20, money: 400, delta: -700, showDelta: true },
  ];
  assert.deepEqual(moneyLookAt(changes, 9), { rgb: [255, 160, 0], alpha: 100, delta: null });
  const gain = moneyLookAt(changes, 10);
  assert.deepEqual(gain.rgb, [0, 255, 0]);
  assert.equal(gain.alpha, 228);
  assert.deepEqual(gain.delta, { amount: 300, scale: 256 });
  const half = moneyLookAt(changes, 12.5);
  assert.deepEqual(half.rgb, [127, 207, 0]);
  assert.equal(half.alpha, 164);
  assert.equal(half.delta, null);   // the amount above shows for 2.5 s only
  assert.deepEqual(moneyLookAt(changes, 15.01).rgb, [255, 160, 0]);
  const spent = moneyLookAt(changes, 20);
  assert.deepEqual(spent.rgb, [255, 0, 0]);
  assert.equal(spent.delta?.amount, -700);
});

test('money: without the flag no amount is shown, and a message that changes nothing keeps the fade in orange', () => {
  const changes: MoneyChangeEvent[] = [
    { time: 10, money: 1100, delta: 300, showDelta: false },
    { time: 11, money: 1100, delta: 0, showDelta: true },
  ];
  assert.equal(moneyLookAt(changes, 10.5).delta, null);
  const after = moneyLookAt(changes, 12);
  assert.deepEqual(after.rgb, [255, 160, 0]);
  assert.equal(after.alpha, Math.trunc(100 + 128 * 3 / 5));
  assert.equal(after.delta, null);
});

// ------------------------------------------------------------------ round clock

test('round clock: hidden from a planted bomb to the next ShowTimer, and only then', () => {
  const msgs: GameMsg[] = [
    { t: 50, k: 'bombdrop', origin: [0, 0, 0], planted: 0 },
    { t: 61, k: 'bombdrop', origin: [0, 0, 0], planted: 1 },
    { t: 100, k: 'roundtime', seconds: 15 },
    { t: 100, k: 'showtimer' },
  ];
  const spans = clockHiddenSpans(msgs, 200);
  assert.deepEqual(spans, [{ from: 61, to: 100 }]);
  assert.equal(clockHiddenAt(spans, 60.9), false);
  assert.equal(clockHiddenAt(spans, 61), true);
  assert.equal(clockHiddenAt(spans, 99.9), true);
  assert.equal(clockHiddenAt(spans, 100), false);
  // a player's demo without any ShowTimer: no clock again, as in the game
  assert.deepEqual(clockHiddenSpans(msgs.slice(0, 3), 200), [{ from: 61, to: 200 }]);
  // an HLTV demo: back at the next RoundTime
  assert.deepEqual(clockHiddenSpans(msgs.slice(0, 3), 200, true), [{ from: 61, to: 100 }]);
});

test('round clock: orange above 30 s, then red and orange by turns, faster as time runs out, red at 0', () => {
  const end = 100;   // 0:00 at t = 100
  assert.equal(clockRedAt(end, 0, 60), false);          // 40 s left
  assert.equal(clockRedAt(end, 0, 68.99), false);       // 0:31
  assert.equal(clockRedAt(end, 0, 69.01), true);        // 0:30 on the clock: the first flip is to red
  assert.equal(clockRedAt(end, 0, 69.79), true);
  assert.equal(clockRedAt(end, 0, 69.81), false);       // 0.8 s each while 30 to 21 are shown
  assert.equal(clockRedAt(end, 0, 70.61), true);
  assert.equal(clockRedAt(end, 0, end), true);
  assert.equal(clockRedAt(end, 0, end + 5), true);
  // near the end the flips come every 0.05 s
  let flips = 0, last = clockRedAt(end, 0, end - 2.5);
  for (let t = end - 2.5; t < end - 1.5; t += 0.005) { const r = clockRedAt(end, 0, t); if (r !== last) flips++; last = r; }
  assert.ok(flips >= 19 && flips <= 21, `${flips} flips while 0:02 and 0:01 are shown`);
  // the last second shows 0:00 (the seconds are cut, not rounded): red throughout
  assert.equal(clockRedAt(end, 0, end - 0.95), true);
  assert.equal(clockRedAt(end, 0, end - 0.5), true);
  // a RoundTime with 15 s (the freeze time) starts flipping at once, 0.4 s each
  assert.equal(clockRedAt(15, 0, 0.01), true);
  assert.equal(clockRedAt(15, 0, 0.5), false);
  assert.equal(clockRedAt(15, 0, 0.85), true);
});

// ------------------------------------------------------------------ status icons

test('status icons: in the order the game lists them, a freed place taken by the next icon, with colour and blinking', () => {
  const ev = [
    { t: 24.136, name: 'buyzone', status: 1, rgb: 0x00a000 },
    { t: 24.136, name: 'suithelmet_full', status: 2, rgb: 0xff0000 },
    { t: 24.826, name: 'defuser', status: 1, rgb: 0x00a000 },
    { t: 25.086, name: 'suithelmet_full', status: 0, rgb: -1 },
    { t: 30, name: 'buyzone', status: 0, rgb: -1 },
    { t: 31, name: 'c4', status: 2, rgb: 0x00a000 },
  ];
  assert.deepEqual(statusIconList(ev, 24.5), [
    { name: 'buyzone', rgb: [0, 160, 0], flashing: false },
    { name: 'suithelmet_full', rgb: [255, 0, 0], flashing: true },
  ]);
  assert.deepEqual(statusIconList(ev, 26).map((i) => i.name), ['buyzone', 'defuser']);
  // the C4 takes the first free place, below the defuse kit
  assert.deepEqual(statusIconList(ev, 31).map((i) => i.name), ['c4', 'defuser']);
  assert.equal(statusIconList(ev, 31)[0].flashing, true);
});

// ------------------------------------------------------------------ status line

test('status line: the server\'s text with the values it reads', () => {
  const names = (slot: number) => (slot === 2 ? 'arc' : slot === 5 ? 'jean' : null);
  // an enemy under the crosshair (the server leaves the health out for enemies)
  assert.deepEqual(statusLine('1 %c1: %p2', [1, 2, 2, 0, 0, 0, 0, 0], names), { text: ' Enemy: arc', colorSlot: 2 });
  // a team mate with his health
  assert.deepEqual(statusLine('1 %c1: %p2\n2  %h: %i3%%', [1, 1, 5, 87, 0, 0, 0, 0], names), { text: ' Friend: jean  Health: 87%', colorSlot: 5 });
  // nothing under the crosshair
  assert.deepEqual(statusLine('1 %c1: %p2', [1, 0, 0, 0, 0, 0, 0, 0], names), { text: '', colorSlot: 0 });
  assert.equal(statusLine('1 %c1: %p2', [1, 3, 7, 0, 0, 0, 0, 0], names).text, ' Hostage: ******');
});

test('status line: text and values after every change, emptied by ResetHUD', () => {
  const msgs: GameMsg[] = [
    { t: 1, k: 'statustext', line: 0, text: '1 %c1: %p2' },
    { t: 2, k: 'statusvalue', index: 1, value: 2 },
    { t: 2, k: 'statusvalue', index: 2, value: 4 },
    { t: 3, k: 'statustext', line: 1, text: 'ignored' },
    { t: 4, k: 'resethud' },
  ];
  const ev = statusBarEvents(msgs);
  assert.equal(ev.length, 4);
  assert.deepEqual(ev[2], { time: 2, text: '1 %c1: %p2', values: [1, 2, 4, 0, 0, 0, 0, 0] });
  assert.deepEqual(ev[3], { time: 4, text: '', values: [1, 0, 0, 0, 0, 0, 0, 0] });
  assert.deepEqual(ev[0].values, [1, 0, 0, 0, 0, 0, 0, 0]);   // the first event is not changed by later ones
});

// ------------------------------------------------------------------ pickup list

test('pickup list: rows up from the bottom, 5 s each, fading for the last 3.2 s, back to the bottom once empty', () => {
  const p = (time: number, kind: string, count = 0) => ({ time, kind, count });
  const items = [p(95.17, 'weapon'), p(95.73, 'item'), p(95.87, 'ammo', 12), p(95.99, 'ammo', 0), p(96.34, 'ammo', 1), p(110, 'weapon')];
  const rows = historyRows(600, 45);
  assert.equal(rows, 7);
  const at = pickupHistoryAt(items, 96.5, 5, rows);
  assert.deepEqual(at.map((l) => l.row), [0, 1, 2, 3]);   // the ammo of 0 rounds is left out
  assert.equal(at[0].alpha, 255);
  assert.equal(pickupHistoryAt(items, 98.17, 5, rows)[0].alpha, 160);   // 2 s left x 80
  assert.equal(pickupHistoryAt(items, 100.2, 5, rows).length, 3);   // the first is gone
  // all gone by 110: the next pickup takes the bottom row again
  assert.deepEqual(pickupHistoryAt(items, 110.5, 5, rows).map((l) => l.row), [0]);
  // more pickups than rows: back to the bottom row
  const many = Array.from({ length: 9 }, (_, i) => p(i * 0.1, 'weapon'));
  assert.deepEqual(pickupHistoryAt(many, 1, 5, rows).map((l) => l.row), [0, 1, 2, 3, 4, 5, 6]);
});

// ------------------------------------------------------------------ weapon menu

function menuTimeline(keys: [number, string][], fastSwitch: boolean) {
  const weaponMenu: WeaponMenuData = {
    keys: keys.map(([time, command]) => ({ time, command })),
    textMenus: [],
    carried: [{ time: 0, bits: (1 << 29) | (1 << 26) | (1 << 4) | (1 << 25) | (1 << 9) | 0x80000000 }],
    weapons: [
      { id: 29, slot: 2, position: 1, name: 'weapon_knife' },
      { id: 26, slot: 1, position: 4, name: 'weapon_deagle' },
      { id: 4, slot: 3, position: 1, name: 'weapon_hegrenade' },
      { id: 25, slot: 3, position: 2, name: 'weapon_flashbang' },
      { id: 9, slot: 3, position: 3, name: 'weapon_smokegrenade' },
    ],
  };
  const tl: MenuTimeline = {
    info: { recorderSlot: 1 },
    rounds: [{ startTime: 0 }, { startTime: 50 }],
    weaponMenu,
    recorderHudAt: () => ({ health: 100, weapon: 'deagle' }),
  };
  return { tl, steps: weaponMenuSteps(tl, fastSwitch) };
}

test('weapon menu: a row of grenades opens the menu, the same key steps, fire closes it', () => {
  const { tl, steps } = menuTimeline([[103.0, 'slot4'], [103.2, 'slot4'], [103.67, '+attack']], true);
  assert.deepEqual(weaponMenuAt(steps, 102.9, tl.rounds, true), null);
  assert.deepEqual(weaponMenuAt(steps, 103.1, tl.rounds, true), { slot: 3, position: 1 });
  assert.deepEqual(weaponMenuAt(steps, 103.4, tl.rounds, true), { slot: 3, position: 2 });
  assert.equal(weaponMenuAt(steps, 103.4, tl.rounds, false), null);   // not while dead
  assert.equal(weaponMenuAt(steps, 103.7, tl.rounds, true), null);
  assert.deepEqual(steps.map((s) => s.sound), ['row', 'step', 'chosen']);
});

test('weapon menu: with fast switch a row of one weapon leaves the menu as it was, a new round closes it', () => {
  const { tl, steps } = menuTimeline([[10, 'slot4'], [11, 'slot3']], true);
  assert.deepEqual(weaponMenuAt(steps, 11.5, tl.rounds, true), { slot: 3, position: 1 });
  assert.equal(weaponMenuAt(steps, 50.1, tl.rounds, true), null);
  // without fast switch the knife's row opens
  const slow = menuTimeline([[10, 'slot4'], [11, 'slot3']], false);
  assert.deepEqual(weaponMenuAt(slow.steps, 11.5, slow.tl.rounds, true), { slot: 2, position: 1 });
});

test('weapon menu: next weapon switches at once with fast switch, else opens on the weapon after the one in hand', () => {
  const fast = menuTimeline([[10, 'invnext']], true);
  assert.deepEqual(fast.steps, [{ time: 10, sound: 'row', open: null }]);
  const slow = menuTimeline([[10, 'invnext'], [10.5, 'invnext']], false);
  // deagle (row 2) -> knife (row 3) -> HE grenade (row 4)
  assert.deepEqual(weaponMenuAt(slow.steps, 10.1, slow.tl.rounds, true), { slot: 2, position: 1 });
  assert.deepEqual(weaponMenuAt(slow.steps, 10.6, slow.tl.rounds, true), { slot: 3, position: 1 });
  assert.equal(slow.steps[0].sound, null);
});

// ------------------------------------------------------------------ freeze time clock (a real demo)

// A recording where the round start sends RoundTime 15 and then, with the player's ResetHUD, 14:
// the game's clock (filmed) shows 0:13 at 203.5 s and turns 0:12 at about 204.3 s.
const FREEZE_DEMO = 'C:/Program Files (x86)/Steam/steamapps/common/Half-Life/cstrike/DG_Pug_-_Scrim_5v5_29-11-2026_22-5_de_dust2.dem';
if (existsSync(FREEZE_DEMO)) {
  test('freeze time clock: runs to the last RoundTime of the round start, as the game counts', () => {
    const raw = new DemoParser(new Uint8Array(readFileSync(FREEZE_DEMO)), { fileName: 'freeze.dem' }).run();
    const tl = new Timeline(finalize(raw, 0));
    const at = (t: number) => tl.roundClockAt(t);
    assert.equal(at(203.5).phase, 'freeze');
    assert.equal(Math.trunc(at(203.5).secondsLeft), 13);
    assert.equal(Math.trunc(at(204.4).secondsLeft), 12);
    // the live clock still starts at the freeze end's RoundTime (105)
    assert.equal(at(218.4).phase, 'live');
    assert.equal(Math.trunc(at(218.4).secondsLeft), 104);
  });
} else console.log('skip  freeze time clock: demo not on this PC');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
