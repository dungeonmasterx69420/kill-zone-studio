// The practice plan (src/trainer/practice.ts), the drills (src/trainer/drills.ts), the practice
// config (src/trainer/practicecfg.ts) and the server's writer (server/practice.ts).
//   node test/trainer-practice.test.ts
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { practiceFile, practiceState, writePractice } from '../server/practice.ts';
import { DRILLS } from '../src/trainer/drills.ts';
import { costText, drillMinutes, practicePlan } from '../src/trainer/practice.ts';
import { checkPracticeCfg, echoSafe, PRACTICE_MARKER, PRACTICE_SETTINGS, practiceCfg, startCommands, writtenByUs } from '../src/trainer/practicecfg.ts';
import { RULES } from '../src/trainer/rules/index.ts';
import type { Finding, Review } from '../src/trainer/types.ts';
import { done, test } from './trainer-fake.ts';

function finding(id: string, at: number, over: Partial<Finding> = {}): Finding {
  return {
    id, rule: 'shot-moving', group: 'aim', scope: 'moment', round: 1, liveRound: 1, start: at, end: at, at,
    severity: 'medium', cost: 'death', costNote: '', confidence: 'measured', measures: [], others: [],
    happened: '', instead: '', drill: 'counter-strafe', ...over,
  };
}

/** test() does not wait for promises: an async test is awaited here and then reported through it. */
async function testAsync(name: string, fn: () => Promise<void>): Promise<void> {
  let err: unknown = null;
  try { await fn(); } catch (e) { err = e; }
  test(name, () => { if (err) throw err; });
}

const review = (findings: Finding[], rounds = 30): Review => ({
  version: 1, player: { slot: 6, name: 'me', steamId: null }, map: 'de_nuke',
  rounds: Array.from({ length: rounds }, (_, i) => ({ round: i + 1, liveRound: i + 1, side: 'T', won: null, reason: '', kills: 0, died: false, deathTime: null, findingIds: [] })),
  findings,
  checks: RULES.map((r) => ({ rule: r.id, group: r.group, title: r.title, checked: true, reason: null, findings: 0 })),
  quality: { hltv: true, fps: 100, shotEvents: 0, shootAnimations: null, presence: 1, notes: [] },
});

// ------------------------------------------------------------------ drills

test('every drill a rule leads to is written, and its text can be printed by the console', () => {
  for (const [id, d] of Object.entries(DRILLS)) {
    assert.equal(d.id, id);
    assert.ok(d.steps.length >= 2 && d.steps.length <= 4, `${id}: 2 to 4 steps`);
    assert.ok(d.steps.every((s) => s.minutes > 0), `${id}: minutes`);
    assert.ok(drillMinutes(d) <= 20, `${id}: at most 20 minutes`);
    for (const t of [d.habit, d.why, d.pass, d.next, ...d.steps.map((s) => s.text)]) {
      assert.ok(!/[;"]|\/\//.test(t), `${id}: no ; " or // in "${t}"`);
      assert.ok(!/[\u2013\u2014]/.test(t), `${id}: plain hyphens only`);
      assert.equal(echoSafe(t), t, `${id}: printable as it is: "${t}"`);
    }
  }
});

await testAsync('the rules only lead to drills that exist', async () => {
  const src = await Promise.all(['aim', 'duels', 'team', 'utility'].map((g) => fsp.readFile(new URL(`../src/trainer/rules/${g}.ts`, import.meta.url), 'utf8')));
  const named = new Set([...src.join('\n').matchAll(/drill: '([a-z-]+)'/g)].map((m) => m[1]));
  assert.ok(named.size >= 10);
  for (const id of named) assert.ok(id in DRILLS, `drill ${id}`);
});

// ------------------------------------------------------------------ the plan

test('habits are ranked by cost times how often, team notes left out', () => {
  const plan = practicePlan(review([
    // counter-strafe: 4 with no cost seen = 2
    ...[10, 20, 30, 40].map((t, i) => finding(`m${i}`, t, { cost: 'none', severity: 'low', liveRound: i + 1 })),
    // reaction: 1 lost round = 3
    finding('r', 50, { rule: 'slow-reaction', drill: 'reaction', cost: 'round', severity: 'high', liveRound: 5 }),
    // trade spacing: 2 deaths = 4, plus a team note that does not count
    finding('t1', 60, { rule: 'untraded-death', group: 'team', drill: 'trade-spacing', liveRound: 6 }),
    finding('t2', 70, { rule: 'missed-trade', group: 'team', drill: 'trade-spacing', liveRound: 6 }),
    finding('t3', 80, { rule: 'untraded-death', group: 'team', drill: 'trade-spacing', teamNote: true, cost: 'round' }),
    // economy: one match habit with no cost = 0.5
    finding('e', 0, { rule: 'bad-buy', group: 'utility', drill: 'economy', scope: 'match', cost: 'none', liveRound: 0, round: 0 }),
  ]));
  assert.deepEqual(plan.habits.map((h) => [h.drill.id, h.score, h.count]), [
    ['trade-spacing', 4, 2], ['reaction', 3, 1], ['counter-strafe', 2, 4], ['economy', 0.5, 1],
  ]);
  assert.deepEqual(plan.top.map((h) => h.drill.id), ['trade-spacing', 'reaction', 'counter-strafe']);
  assert.equal(plan.teamNotes, 1);
  assert.equal(plan.rounds, 30);
  const trade = plan.habits[0];
  assert.equal(trade.rounds, 1, 'both in round 6');
  assert.deepEqual(trade.rules.map((r) => r.title), ['Death nobody traded', 'Missed trade']);
  assert.equal(trade.target, 1);
  assert.equal(costText(trade.costs), '2 deaths');
  assert.equal(costText({ round: 1, death: 0, fight: 2, none: 1 }), '1 lost round, 2 lost fights, 1 with no cost seen');
  // the match habit has no moment to show
  assert.deepEqual(plan.habits[3].moments, []);
});

test('a drill card shows at most three moments: the most costly, then the earliest', () => {
  const plan = practicePlan(review([
    finding('a', 10, { severity: 'low', cost: 'none' }), finding('b', 20, { severity: 'high', cost: 'round' }),
    finding('c', 30), finding('d', 5), finding('e', 40, { severity: 'high', cost: 'round' }),
  ]));
  assert.deepEqual(plan.top[0].moments.map((f) => f.id), ['b', 'e', 'd']);
});

test('the moments come from different rounds while there are enough', () => {
  const plan = practicePlan(review([
    finding('a', 10, { severity: 'high', cost: 'round', liveRound: 6 }), finding('b', 11, { severity: 'high', cost: 'round', liveRound: 6 }),
    finding('c', 300, { liveRound: 20 }), finding('d', 400, { severity: 'low', cost: 'none', liveRound: 25 }),
  ]));
  assert.deepEqual(plan.top[0].moments.map((f) => f.id), ['a', 'c', 'd']);
  const one = practicePlan(review([finding('a', 10, { liveRound: 6 }), finding('b', 11, { liveRound: 6 })]));
  assert.deepEqual(one.top[0].moments.map((f) => f.id), ['a', 'b'], 'one round only: both');
});

test('equal scores: the more frequent habit first, then the order of the drills', () => {
  const plan = practicePlan(review([
    finding('a', 10, { rule: 'long-spray', drill: 'burst-control', cost: 'fight' }),
    finding('b', 11, { rule: 'long-spray', drill: 'burst-control', cost: 'fight' }),
    finding('c', 12, { rule: 'slow-reaction', drill: 'reaction', cost: 'death' }),
    finding('d', 13, { cost: 'death' }),
  ]));
  assert.deepEqual(plan.habits.map((h) => h.drill.id), ['burst-control', 'counter-strafe', 'reaction']);
});

test('no findings: no habits', () => {
  const plan = practicePlan(review([]));
  assert.deepEqual(plan.top, []);
});

// ------------------------------------------------------------------ the config file

// Each command was found in the game's own files (Steam CS 1.6): the settings and sv_restart in
// cstrike\dlls\mp.dll, the console commands in hw.dll and swds.dll.
const GAME_COMMANDS = new Set(['echo', 'exec', 'map', 'maxplayers', 'sv_lan', 'disconnect', 'sv_restart',
  'mp_freezetime', 'mp_roundtime', 'mp_buytime', 'mp_startmoney', 'mp_timelimit', 'mp_limitteams', 'mp_autoteambalance', 'mp_autokick']);

test('the practice config: marker first, only game commands, each with a comment, drills printed', () => {
  const text = practiceCfg('de_nuke', [DRILLS['counter-strafe'], DRILLS.reaction, DRILLS.economy]);
  const lines = text.split('\r\n');
  assert.equal(lines[0], PRACTICE_MARKER);
  assert.ok(writtenByUs(text));
  assert.equal(checkPracticeCfg(text), null);
  assert.ok(lines.at(-1) === '' && !/[^\r]\n/.test(text), 'CRLF line ends');
  let commands = 0;
  lines.forEach((l, i) => {
    if (!l || l.startsWith('//')) return;
    commands++;
    const word = l.split(' ')[0];
    assert.ok(GAME_COMMANDS.has(word), `game command: ${word}`);
    assert.ok(!/^(bind|alias|unbind|sensitivity|m_|gl_|vid_|volume|cl_|exec|name)/.test(word), `no key, mouse, video or sound change: ${l}`);
    if (word !== 'echo') assert.ok(lines[i - 1].startsWith('// '), `comment above ${l}`);
  });
  assert.ok(commands > PRACTICE_SETTINGS.length);
  assert.ok(text.includes('echo "Drill 1: Shooting before you have stopped"'));
  assert.ok(text.includes('echo "Drill 3: Buys out of step with the team"'));
  assert.ok(text.includes('Practice on de_nuke.'));
  for (const s of PRACTICE_SETTINGS) assert.ok(text.includes(`\r\n${s.command} ${s.value}\r\n`));
});

test('the console commands start the map that was played', () => {
  const cmds = startCommands('de_nuke').map((c) => c.command);
  assert.deepEqual(cmds, ['disconnect', 'maxplayers 2', 'sv_lan 1', 'map de_nuke', 'exec kz_practice.cfg']);
  for (const c of cmds) assert.ok(GAME_COMMANDS.has(c.split(' ')[0]));
  // a map name that is not one: not put in the command
  assert.equal(startCommands('de_x; quit')[3].command, 'map <map>');
  assert.ok(!practiceCfg('de_x\r\nquit', []).includes('quit'));
});

test('the check refuses anything but the practice settings and echo', () => {
  const good = practiceCfg('de_dust2', [DRILLS.rotation]);
  const bad = (extra: string) => checkPracticeCfg(good + extra + '\r\n');
  assert.ok(checkPracticeCfg('echo "hi"\r\n'), 'no marker');
  assert.ok(bad('bind mouse1 +attack'));
  assert.ok(bad('exec config.cfg'));
  assert.ok(bad('sensitivity 3'));
  assert.ok(bad('mp_startmoney 800'), 'other values');
  assert.ok(bad('echo hi'), 'echo without quotes');
  assert.ok(bad('echo "a"; quit'));
  assert.ok(bad('echo "a" "b"'));
  assert.ok(bad('echo "see //x"'));
  assert.ok(bad('mp_freezetime 0;quit'));
  assert.equal(bad('// a comment with bind in it'), null);
  assert.ok(checkPracticeCfg(good + 'x'.repeat(20000)));
});

test('echo text: quotes, semicolons and // made harmless', () => {
  assert.equal(echoSafe('a "b"; c // d\u2013e'), 'a ,b,, c / de');
});

// ------------------------------------------------------------------ the writer

await testAsync('the writer: new file, its own file again, never someone else\'s', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kzds-practice-'));
  try {
    await fsp.mkdir(path.join(dir, 'cstrike'));
    const file = practiceFile(dir);
    assert.equal(path.basename(file), 'kz_practice.cfg');
    assert.equal(await practiceState(file), 'none');
    const text = practiceCfg('de_nuke', [DRILLS.reaction]);
    assert.equal((await writePractice(dir, text)).path, file);
    assert.equal(await fsp.readFile(file, 'utf8'), text);
    assert.equal(await practiceState(file), 'ours');
    // again: replaced
    const text2 = practiceCfg('de_dust2', [DRILLS.rotation]);
    await writePractice(dir, text2);
    assert.equal(await fsp.readFile(file, 'utf8'), text2);
    // a file the program did not write: left as it is
    await fsp.writeFile(file, 'bind f1 "say hi"\r\n');
    assert.equal(await practiceState(file), 'other');
    await assert.rejects(writePractice(dir, text), (e: Error & { status?: number }) => e.status === 409);
    assert.equal(await fsp.readFile(file, 'utf8'), 'bind f1 "say hi"\r\n');
    // a text that fails the check is never written
    await fsp.rm(file);
    await assert.rejects(writePractice(dir, text + 'bind x quit\r\n'), (e: Error & { status?: number }) => e.status === 400);
    assert.equal(await practiceState(file), 'none');
    // no cstrike folder
    await assert.rejects(writePractice(path.join(dir, 'nothing'), text), (e: Error & { status?: number }) => e.status === 404);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

done();
