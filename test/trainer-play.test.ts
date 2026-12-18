// How the Trainer screen plays findings (src/trainer/play.ts): the stretch played, next and previous
// finding, the enemy's view, and where a player is on the picture for the proof overlay.
//   node test/trainer-play.test.ts
import assert from 'node:assert/strict';
import { enemyOf, LEAD, playable, playWindow, project, stepFinding, TAIL } from '../src/trainer/play.ts';
import type { Finding, Review } from '../src/trainer/types.ts';
import { done, near, test } from './trainer-fake.ts';

function finding(id: string, at: number, over: Partial<Finding> = {}): Finding {
  return {
    id, rule: 'shot-moving', group: 'aim', scope: 'moment', round: 1, liveRound: 1, start: at, end: at, at,
    severity: 'medium', cost: 'death', costNote: '', confidence: 'measured', measures: [], others: [],
    happened: '', instead: '', drill: 'counter-strafe', ...over,
  };
}

const review = (findings: Finding[]): Review => ({
  version: 1, player: { slot: 6, name: 'me', steamId: null }, map: 'de_dust2', rounds: [], findings, checks: [],
  quality: { hltv: true, fps: 100, shotEvents: 0, shootAnimations: null, presence: 1, notes: [] },
});

test('a finding plays from about 3 s before it until shortly after, inside its round', () => {
  const w = playWindow(finding('a', 230, { start: 229, end: 232 }), { startTime: 200, endTime: 320 })!;
  assert.deepEqual(w, { from: 229 - LEAD, to: 232 + TAIL, at: 230 });
  // near the start of the round: not before it
  assert.equal(playWindow(finding('b', 201), { startTime: 200, endTime: 320 })!.from, 200);
  // a habit over the whole match has no moment to play
  assert.equal(playWindow(finding('c', 0, { scope: 'match' })), null);
});

test('next and previous finding: from the picked one, or from the playhead', () => {
  const list = playable(review([finding('c', 300), finding('a', 100), finding('m', 0, { scope: 'match' }), finding('b', 200, { group: 'team' })]));
  assert.deepEqual(list.map((f) => f.id), ['a', 'b', 'c'], 'in demo order, without the match habits');
  assert.equal(stepFinding(list, list[0], 0, 1)?.id, 'b');
  assert.equal(stepFinding(list, list[0], 0, -1), null);
  assert.equal(stepFinding(list, null, 150, 1)?.id, 'b');
  assert.equal(stepFinding(list, null, 150, -1)?.id, 'a');
  assert.equal(stepFinding(list, null, 400, 1), null);
  // the group filter: the team finding is skipped
  const aim = playable(review(list), new Set(['aim']));
  assert.equal(stepFinding(aim, aim[0], 0, 1)?.id, 'c');
});

test('the enemy\'s view shows the enemy the finding is about, and none without one', () => {
  const others = [{ slot: 3, name: 'mate', steamId: null, role: 'teammate' as const }, { slot: 1, name: 'foe', steamId: null, role: 'enemy' as const }];
  assert.equal(enemyOf(finding('a', 1, { others })), 1);
  assert.equal(enemyOf(finding('b', 1, { others: [others[0]] })), null);
});

test('proof overlay: a point ahead is in the middle, one to the right and above is there, one behind is not drawn', () => {
  const w = 800, hgt = 600, fovY = 73.74;   // the game's 90 degrees at 4:3
  const mid = project([0, 0, 0], [0, 0, 0], fovY, w, hgt, [500, 0, 0])!;
  near(mid.x, 400, 1e-6);
  near(mid.y, 300, 1e-6);
  // 45 degrees to the right at 4:3 is the right edge (yaw 0 looks along +X, right is -Y)
  near(project([0, 0, 0], [0, 0, 0], fovY, w, hgt, [500, -500, 0])!.x, 800, 1);
  assert.ok(project([0, 0, 0], [0, 0, 0], fovY, w, hgt, [500, 0, 100])!.y < 300, 'higher is up on the picture');
  assert.equal(project([0, 0, 0], [0, 0, 0], fovY, w, hgt, [-500, 0, 0]), null);
  // looking down (pitch > 0) puts a point straight ahead above the middle
  assert.ok(project([0, 0, 0], [20, 0, 0], fovY, w, hgt, [500, 0, 0])!.y < 300);
});

done();
