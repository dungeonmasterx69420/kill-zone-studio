// Tests for the app shell's numbers and jumps (src/app/stats.ts, src/app/nav.ts). Run with:
//   node test/ui-stats.test.ts
import assert from 'node:assert/strict';
import type { DemoTimeline, KillEvent, RoundInfo } from '../src/contract/types.ts';
import { TimelineStats } from '../src/app/stats.ts';
import { isLiveRound, nextRound, prevRound, roundPlayStart } from '../src/app/nav.ts';
import type { StudioApp } from '../src/app/app.ts';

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

function round(number: number, liveNumber: number, startTime: number, len = 60, warmup = false): RoundInfo {
  return {
    number, liveNumber, warmup, startTime, freezeEndTime: startTime + 5, endTime: startTime + len, bombPlantTime: null,
    winner: warmup ? null : 'T', reason: null, scoreT: 0, scoreCT: 0,
  } as unknown as RoundInfo;
}

/** The parts of StudioApp that nav.ts uses. */
function fakeApp(tl: DemoTimeline, time: number): StudioApp & { state: { time: number } } {
  const app = {
    timeline: tl,
    stats: new TimelineStats(tl),
    frameSource: null,
    state: { time, watched: 0 },
    seek(t: number) { app.state.time = t; },
  };
  return app as unknown as StudioApp & { state: { time: number } };
}

function timelineOf(rounds: RoundInfo[], kills: KillEvent[] = []): DemoTimeline {
  return { info: { startTime: 0, endTime: 10000 }, players: [], rounds, kills } as unknown as DemoTimeline;
}

/** Live round number at the app's time ("w" for warmup). */
function at(app: ReturnType<typeof fakeApp>): string {
  const r = app.stats!.roundAt(app.state.time)!;
  return isLiveRound(r) ? String(r.liveNumber) : 'w';
}

// match 12's shape: two warmups, rounds 1-15, three restart rounds at half time, rounds 16-23
function match12(): RoundInfo[] {
  const rs: RoundInfo[] = [];
  let t = 10, n = 1;
  rs.push(round(n++, 0, t, 20, true)); t += 20;
  rs.push(round(n++, 0, t, 10, true)); t += 10;
  for (let live = 1; live <= 15; live++) { rs.push(round(n++, live, t)); t += 60; }
  for (const len of [13, 4, 1]) { rs.push(round(n++, 0, t, len, true)); t += len; }
  for (let live = 16; live <= 23; live++) { rs.push(round(n++, live, t)); t += 60; }
  return rs;
}

test('Page Down from round 15 goes to round 16, skipping the half-time restarts', () => {
  const tl = timelineOf(match12());
  const r15 = tl.rounds.find((r) => r.liveNumber === 15)!;
  const app = fakeApp(tl, roundPlayStart(r15) + 1);
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) { nextRound(app); seen.push(at(app)); }
  assert.deepEqual(seen, ['16', '17', '18']);
});

test('Page Up from the start of round 16 goes to round 15', () => {
  const tl = timelineOf(match12());
  const r16 = tl.rounds.find((r) => r.liveNumber === 16)!;
  const app = fakeApp(tl, roundPlayStart(r16) + 0.5);
  prevRound(app);
  assert.equal(at(app), '15');
  assert.equal(app.state.time, roundPlayStart(tl.rounds.find((r) => r.liveNumber === 15)!));
});

test('Page Up well into a round goes to its own start first', () => {
  const tl = timelineOf(match12());
  const r16 = tl.rounds.find((r) => r.liveNumber === 16)!;
  const app = fakeApp(tl, roundPlayStart(r16) + 20);
  prevRound(app);
  assert.equal(app.state.time, roundPlayStart(r16));
});

test('Page Up inside a half-time restart round goes to round 15', () => {
  const tl = timelineOf(match12());
  const restart = tl.rounds.filter((r) => r.warmup)[3];
  const app = fakeApp(tl, roundPlayStart(restart) + 3);
  prevRound(app);
  assert.equal(at(app), '15');
});

test('Page Down before the match goes to round 1; in its freeze time to its own start', () => {
  const tl = timelineOf(match12());
  const app = fakeApp(tl, 12);
  nextRound(app);
  assert.equal(at(app), '1');
  const r2 = tl.rounds.find((r) => r.liveNumber === 2)!;
  app.state.time = r2.startTime + 1;
  nextRound(app);
  assert.equal(app.state.time, roundPlayStart(r2));
});

test('Page Up from round 1 still reaches the warmups (no live round before it)', () => {
  const tl = timelineOf(match12());
  const r1 = tl.rounds.find((r) => r.liveNumber === 1)!;
  const app = fakeApp(tl, roundPlayStart(r1) + 0.5);
  prevRound(app);
  assert.equal(app.state.time, roundPlayStart(tl.rounds[1]));
  prevRound(app);
  assert.equal(app.state.time, roundPlayStart(tl.rounds[0]));
});

test('a demo with only warmup rounds still steps through them', () => {
  const tl = timelineOf([round(1, 0, 0, 30, true), round(2, 0, 30, 30, true), round(3, 0, 60, 30, true)]);
  const app = fakeApp(tl, 6);
  nextRound(app);
  assert.equal(app.state.time, roundPlayStart(tl.rounds[1]));
  nextRound(app);
  assert.equal(app.state.time, roundPlayStart(tl.rounds[2]));
});

test('scoreAt uses the server scoreboard (ScoreInfo) when the timeline has it', () => {
  const rs = [round(1, 20, 0, 100)];
  const kills = [{ time: 50, killer: 2, victim: 3, teamKill: false, headshot: false } as unknown as KillEvent];
  const tl = timelineOf(rs, kills) as DemoTimeline & { players: { slot: number }[] };
  (tl as unknown as { players: { slot: number }[] }).players = [{ slot: 2 }, { slot: 3 }, { slot: 4 }];
  // slot 2 and 3 have ScoreInfo from t=0, slot 4 has none
  (tl as unknown as { scoreInfoAt: DemoTimeline['scoreInfoAt'] }).scoreInfoAt = (slot, t) =>
    slot === 2 ? { frags: t >= 50 ? 26 : 25, deaths: 17 } : slot === 3 ? { frags: 3, deaths: t >= 50 ? 5 : 4 } : null;
  const st = new TimelineStats(tl);
  const s = st.scoreAt(60);
  assert.deepEqual(s.get(2), { k: 26, d: 17 });
  assert.deepEqual(s.get(3), { k: 3, d: 5 });
  assert.equal(s.get(4), undefined);
  // without ScoreInfo the kill feed is counted
  delete (tl as unknown as { scoreInfoAt?: unknown }).scoreInfoAt;
  const c = new TimelineStats(tl).scoreAt(60);
  assert.deepEqual(c.get(2), { k: 1, d: 0 });
  assert.deepEqual(c.get(3), { k: 0, d: 1 });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
