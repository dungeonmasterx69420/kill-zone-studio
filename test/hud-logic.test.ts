// The HUD's timing and text rules (src/hud/hudlogic.ts) and the demo side that feeds them
// (src/demo/hudextra.ts). Run with:
//   node test/hud-logic.test.ts
import assert from 'node:assert/strict';
import type { DamageEvent, HudHintEvent, ProgressBarEvent, SpectatorUpdateEvent, TextMessageEvent } from '../src/contract/types.ts';
import type { GameMsg } from '../src/demo/parser.ts';
import { chatSenderColours, scoreboardSpans } from '../src/demo/hudextra.ts';
import {
  centreMessageAt, chatScroll, damageSides, formatTextMessage, hintAt, killFeedLines, painAt, progressBarAt, recentDamages,
  scoreboardOpenAt, spectatorLabelAt,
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

const STRINGS: Record<string, string> = {
  '#Game_radio': '%s1 (RADIO): %s2',
  '#Fire_in_the_hole': 'Fire in the hole!',
  '#Game_bomb_drop': '%s1 dropped the bomb',
  '#C4_Plant_Must_Be_On_Ground': 'You must be standing on\nthe ground to plant the C4!',
  '#Bomb_Planted': 'The bomb has been planted!',
};
const localize = (t: string) => STRINGS[t] ?? t.slice(1).replace(/_/g, ' ');
const centre = (time: number, ...args: string[]): TextMessageEvent => ({ time, place: 'center', args, slot: 0 });

// ------------------------------------------------------------------ text

test('text message: the game\'s strings and their arguments', () => {
  assert.equal(formatTextMessage(['#Game_radio', 'jean', '#Fire_in_the_hole'], localize), 'jean (RADIO): Fire in the hole!');
  assert.equal(formatTextMessage(['#Game_bomb_drop', 'darkk'], localize), 'darkk dropped the bomb');
  assert.equal(formatTextMessage(['#C4_Plant_Must_Be_On_Ground'], localize), 'You must be standing on\nthe ground to plant the C4!');
});

test('text message: a plugin\'s own line with %s, line ends dropped', () => {
  assert.equal(formatTextMessage(['%s', 'Knife round\n'], localize), 'Knife round');
  assert.equal(formatTextMessage(['[AMXX] 100%% ready\n'], localize), '[AMXX] 100% ready');
  assert.equal(formatTextMessage(['%s and %s', 'one', 'two'], localize), 'one and two');
});

// ------------------------------------------------------------------ middle of the screen

test('centre message: stays two seconds, a newer one takes its place', () => {
  const list = [centre(56.979, '#C4_Plant_Must_Be_On_Ground'), centre(61.062, '#Bomb_Planted')];
  assert.equal(centreMessageAt(list, 56.9, 2, true), null);
  assert.equal(centreMessageAt(list, 56.98, 2, true), list[0]);
  assert.equal(centreMessageAt(list, 58.97, 2, true), list[0]);
  assert.equal(centreMessageAt(list, 58.98, 2, true), null);
  assert.equal(centreMessageAt(list, 61.1, 2, true), list[1]);
  const quick = [centre(10, '#Bomb_Planted'), centre(10.5, '#Game_bomb_drop', 'x')];
  assert.equal(centreMessageAt(quick, 11, 2, true), quick[1]);
});

test('centre message: another player\'s view only gets the lines for everybody', () => {
  const list = [centre(10, '#Bomb_Planted'), centre(10.5, '#C4_Plant_Must_Be_On_Ground')];
  assert.equal(centreMessageAt(list, 11, 2, false), list[0]);
  assert.equal(centreMessageAt(list, 11, 2, true), list[1]);
});

test('centre message: a server\'s own text takes the place but is not drawn', () => {
  const list = [centre(10, '#Bomb_Planted'), centre(10.5, '%s', 'MVP: jean')];
  assert.equal(centreMessageAt(list, 10.4, 2, true), list[0]);
  assert.equal(centreMessageAt(list, 10.6, 2, true), null);
});

// ------------------------------------------------------------------ chat lines

test('chat: a line alone on the screen stays for the hold time', () => {
  const st = chatScroll([{ time: 448.103, lines: 1 }], 5);
  assert.deepEqual(st, [{ time: 448.103, first: 0, count: 1 }, { time: 453.103, first: 1, count: 0 }]);
});

test('chat: the top line goes every hold seconds, counted from the first line on an empty screen', () => {
  // radio lines of a real demo: the one printed at 52.6 s is still on screen 9 s later
  const times = [6.521, 7.121, 7.771, 8.501, 9.111, 10.631, 11.833, 26.388, 29.039, 36.915, 38.425, 44.072, 52.618];
  const st = chatScroll(times.map((time) => ({ time, lines: 1 })), 5);
  const at = (t: number) => { let s = { first: 0, count: 0 }; for (const e of st) { if (e.time <= t) s = e; else break; } return s; };
  // five on screen, the sixth pushes the first out without waiting
  assert.deepEqual(at(10.7), { time: 10.631, first: 1, count: 5 });
  // the chain started at 6.521 scrolls at 11.521, 16.521, ... 56.521, 61.521
  assert.equal(at(55.4).count, 3);
  assert.equal(at(56.6).count, 2);
  assert.deepEqual(at(61.6), { time: 61.521, first: 12, count: 1 });
  assert.equal(at(66.6).count, 0);
});

test('chat: a wrapped message takes one line per row', () => {
  const st = chatScroll([{ time: 1, lines: 3 }, { time: 2, lines: 4 }], 5);
  assert.deepEqual(st[0], { time: 1, first: 0, count: 3 });
  assert.deepEqual(st[1], { time: 2, first: 2, count: 5 });
});

test('chat: sender numbers above the players are coloured by the team the server gave them', () => {
  const msgs = [
    { t: 5, k: 'teaminfo', slot: 34, team: 'TERRORIST' },
    { t: 9, k: 'teaminfo', slot: 34, team: 'CT' },
  ] as GameMsg[];
  const colour = chatSenderColours(msgs, 32);
  assert.equal(colour(7, 1), 7);
  assert.equal(colour(34, 1), 33);   // no team yet: grey
  assert.equal(colour(34, 6), 34);   // red
  assert.equal(colour(34, 10), 35);  // blue
  assert.equal(colour(59, 10), 33);  // never given a team: grey
});

// ------------------------------------------------------------------ kill feed

test('kill feed: lines stay for the player\'s own time, four at most, oldest on top', () => {
  const kills = [0, 2, 9, 11, 12, 13];
  assert.deepEqual(killFeedLines(kills, 14, 6), [2, 3, 4, 5]);
  assert.deepEqual(killFeedLines(kills, 14, 15), [2, 3, 4, 5]);
  assert.deepEqual(killFeedLines(kills, 10, 15), [0, 1, 2]);
  assert.deepEqual(killFeedLines(kills, 10, 6), [2]);
  assert.deepEqual(killFeedLines(kills, 17, 15), [2, 3, 4, 5]);
  assert.deepEqual(killFeedLines(kills, 27.5, 15), [5]);
  assert.deepEqual(killFeedLines(kills, 28, 15), []);
});

// ------------------------------------------------------------------ plant / defuse bar

test('progress bar: fills over its time, is taken away by a zero', () => {
  const bars: ProgressBarEvent[] = [{ time: 57.989, duration: 3, startPercent: 0 }, { time: 70, duration: 5, startPercent: 0 }, { time: 72, duration: 0, startPercent: 0 }];
  assert.equal(progressBarAt(bars, 57), null);
  assert.ok(Math.abs((progressBarAt(bars, 59.489) ?? 0) - 0.5) < 1e-9);
  assert.equal(progressBarAt(bars, 61), null);
  assert.ok(Math.abs((progressBarAt(bars, 71) ?? 0) - 0.2) < 1e-9);
  assert.equal(progressBarAt(bars, 72.5), null);
});

test('progress bar: a bar that starts part done', () => {
  const bars: ProgressBarEvent[] = [{ time: 10, duration: 10, startPercent: 40 }];
  assert.ok(Math.abs((progressBarAt(bars, 10) ?? 0) - 0.4) < 1e-9);
  assert.ok(Math.abs((progressBarAt(bars, 13) ?? 0) - 0.7) < 1e-9);
  assert.equal(progressBarAt(bars, 16.1), null);
});

// ------------------------------------------------------------------ damage marks

test('damage direction: front, rear, left, right of the view', () => {
  const eye: [number, number, number] = [0, 0, 0];
  const look: [number, number, number] = [0, 0, 0];          // looking along +x, +y is to the left
  assert.deepEqual(damageSides([200, 0, 0], eye, look), [1, 0, 0, 0]);
  assert.deepEqual(damageSides([-200, 0, 0], eye, look), [0, 1, 0, 0]);
  assert.deepEqual(damageSides([0, 200, 0], eye, look), [0, 0, 1, 0]);
  assert.deepEqual(damageSides([0, -200, 0], eye, look), [0, 0, 0, 1]);
  const diag = damageSides([200, 200, 0], eye, look);
  assert.ok(diag && Math.abs(diag[0] - Math.SQRT1_2) < 1e-9 && Math.abs(diag[2] - Math.SQRT1_2) < 1e-9 && diag[1] === 0 && diag[3] === 0);
  // a side below 0.3 does not count; turned around, front becomes rear
  const slight = damageSides([200, 40, 0], eye, look);
  assert.ok(slight && slight[2] === 0 && slight[0] > 0.9);
  assert.deepEqual(damageSides([200, 0, 0], eye, [0, 180, 0])?.map((v) => Math.round(v)), [0, 1, 0, 0]);
});

test('damage direction: near damage lights all four, damage without a place clears', () => {
  assert.deepEqual(damageSides([30, 0, 0], [0, 0, 0], [0, 0, 0]), [1, 1, 1, 1]);
  assert.equal(damageSides([0, 0, 0], [50, 50, 0], [0, 0, 0]), null);
});

test('damage marks: fade at 2 a second and are gone at 0.4', () => {
  const hits = [{ time: 10, sides: [1, 0, 0.7, 0] as [number, number, number, number] }];
  assert.deepEqual(painAt(hits, 9.9), [0, 0, 0, 0]);
  const a = painAt(hits, 10.1);
  assert.ok(Math.abs(a[0] - 0.8) < 1e-9 && Math.abs(a[2] - 0.5) < 1e-9);
  const b = painAt(hits, 10.2);
  assert.ok(Math.abs(b[0] - 0.6) < 1e-9 && b[2] === 0);      // 0.7 - 0.4 = 0.3: gone
  assert.deepEqual(painAt(hits, 10.31), [0, 0, 0, 0]);       // the strongest mark lives 0.3 s
});

test('damage marks: a second hit raises a side, a hit without a place clears', () => {
  const hits = [
    { time: 10, sides: [0.6, 0, 0, 0] as [number, number, number, number] },
    { time: 10.05, sides: [1, 0, 0, 0] as [number, number, number, number] },
    { time: 10.1, sides: null },
  ];
  assert.equal(painAt(hits, 10.06)[0] > 0.9, true);
  assert.deepEqual(painAt(hits, 10.11), [0, 0, 0, 0]);
});

test('damage marks: only the last half second is looked at', () => {
  const d = (time: number): DamageEvent => ({ time, armor: 0, damage: 10, from: [1, 2, 3] });
  const all = [d(1), d(9.6), d(9.9), d(10.2)];
  assert.deepEqual(recentDamages(all, 10).map((e) => e.time), [9.6, 9.9]);
});

// ------------------------------------------------------------------ hint line

test('hint: letter by letter, six seconds for the spectator menu hint, then fades', () => {
  const hints: HudHintEvent[] = [{ time: 67.444, token: '#Spec_Duck', args: [] }];
  const len = () => 29;
  assert.equal(hintAt(hints, 67.4, len), null);
  assert.equal(hintAt(hints, 67.444 + 0.105, len)?.letters, 11);
  const hold = hintAt(hints, 71, len);
  assert.ok(hold && hold.letters === 29 && hold.alpha === 1);
  const fading = hintAt(hints, 67.444 + 0.29 + 6 + 0.35, len);
  assert.ok(fading && Math.abs(fading.alpha - 0.5) < 1e-6);
  assert.equal(hintAt(hints, 67.444 + 0.29 + 6 + 0.71, len), null);
  // any other hint holds five seconds
  assert.equal(hintAt([{ time: 0, token: '#Hint_other', args: [] }], 5.9, () => 10), null);
});

// ------------------------------------------------------------------ spectator name line

test('spectator name line: follows the health reports', () => {
  const ups: SpectatorUpdateEvent[] = [{ time: 123.987, slot: 9, health: 61 }, { time: 126.768, slot: 10, health: 100 }];
  const deaths = [121.927];
  // dead, and the game never had a report before: the recorder's own name in the panel's text colour
  assert.deepEqual(spectatorLabelAt(ups, deaths, 9, 122.5), { slot: 9, health: 0, plain: true });
  assert.deepEqual(spectatorLabelAt(ups, deaths, 9, 124), { slot: 9, health: 61, plain: false });
  assert.deepEqual(spectatorLabelAt(ups, deaths, 9, 127), { slot: 10, health: 100, plain: false });
});

test('spectator name line: empty after a new death until the next report', () => {
  const ups: SpectatorUpdateEvent[] = [{ time: 68.679, slot: 5, health: 100 }, { time: 123.987, slot: 9, health: 61 }];
  const deaths = [50.2, 121.927];
  assert.equal(spectatorLabelAt(ups, deaths, 9, 122.5), null);
  assert.deepEqual(spectatorLabelAt(ups, deaths, 9, 124), { slot: 9, health: 61, plain: false });
  assert.deepEqual(spectatorLabelAt(ups, deaths, 9, 70), { slot: 5, health: 100, plain: false });
});

// ------------------------------------------------------------------ scoreboard key

test('scoreboard: open from each key press to its release', () => {
  const keys = [
    { time: 68.744, down: true }, { time: 69.984, down: false },
    { time: 71.685, down: true }, { time: 71.9, down: true }, { time: 72.005, down: false },
    { time: 73, down: false },
    { time: 90, down: true },
  ];
  const spans = scoreboardSpans(keys, 100);
  assert.deepEqual(spans, [{ from: 68.744, to: 69.984 }, { from: 71.685, to: 72.005 }, { from: 90, to: 100 }]);
  const tl = { scoreboardSpans: spans };
  assert.equal(scoreboardOpenAt(tl, 68.7), false);
  assert.equal(scoreboardOpenAt(tl, 68.744), true);
  assert.equal(scoreboardOpenAt(tl, 69.9), true);
  assert.equal(scoreboardOpenAt(tl, 69.984), false);
  assert.equal(scoreboardOpenAt(tl, 71.95), true);
  assert.equal(scoreboardOpenAt(tl, 80), false);
  assert.equal(scoreboardOpenAt(tl, 95), true);
  assert.equal(scoreboardOpenAt({}, 95), false);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
