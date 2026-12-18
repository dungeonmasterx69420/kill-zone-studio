// The Trainer run a round at a time (src/trainer/analyze.ts analyzeInSlices): progress is reported,
// the result is the same as the run in one go, and it can be stopped. Run with:
//   node test/trainer-slices.test.ts
import assert from 'node:assert/strict';
import { analyze, analyzeInSlices, type Progress } from '../src/trainer/analyze.ts';
import { fakeTimeline, kill, openMap, round, shot } from './trainer-fake.ts';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${(e as Error).message}`); }
}

const input = () => ({
  tl: fakeTimeline({
    rounds: [round({ number: 1 }), round({ number: 2 }), round({ number: 3 })],
    shots: [shot(210, 6, { angles: [0, 180, 0] }), shot(410, 6, { angles: [0, 180, 0] })],
    kills: [kill(220, 1, 6), kill(620, 1, 6)],
    state: (s) => (s === 6 ? { viewAngles: [0, 180, 0], velocity: [200, 0, 0] } : {}),
  }),
  slot: 6, map: openMap, labels: () => [],
});

await test('progress goes round by round to the end and the review matches the one-go run', async () => {
  const seen: Progress[] = [];
  const sliced = await analyzeInSlices(input(), (p) => seen.push({ ...p }));
  const whole = analyze(input());
  assert.deepEqual(sliced, whole);
  assert.equal(seen.length, 4); // three rounds and the match-wide rules
  assert.deepEqual(seen.map((p) => p.done), [1, 2, 3, 4]);
  assert.ok(seen.every((p) => p.total === 4));
});

await test('a stopped run throws AbortError and gives no review', async () => {
  const ac = new AbortController();
  let rejected: unknown = null;
  try {
    await analyzeInSlices(input(), (p) => { if (p.done === 1) ac.abort(); }, ac.signal);
  } catch (e) { rejected = e; }
  assert.ok(rejected instanceof Error && rejected.name === 'AbortError');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
