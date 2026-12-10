// Edits on highlights (src/highlights/edit.ts): pieces, split, delete / restore, trim, reset to
// raw, saved edits, effects and render jobs.  node test/highlights-edit.test.ts
import assert from 'node:assert/strict';
import {
  applyEdit, clipsOf, deletePiece, editOf, isEdited, jobFor, keptLength, keptPieces, makeEffect, moveEffect, pieceAt, pieces,
  removeCut, removeEffect, resetToRaw, resizeEffect, restorePiece, splitAt, trimTo, victimsOf,
} from '../src/highlights/edit.ts';
import { DEFAULT_OUTPUT, TRANSITION_SECONDS, type Highlight } from '../src/highlights/types.ts';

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
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `expected ${b}, got ${a}`);

function hl(over: Partial<Highlight> = {}): Highlight {
  return {
    id: 'auto:3:5:multi:100.00', kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 5, liveRound: 4,
    kills: [{ time: 100, victim: 7, weapon: 'ak47', headshot: true, tags: ['headshot'] }, { time: 104, victim: 8, weapon: 'ak47', headshot: false, tags: [] }],
    autoStart: 97, autoEnd: 106, start: 97, end: 106, cuts: [], removed: [], effects: [], coverage: 1, ...over,
  };
}

test('a fresh highlight is one kept piece and not edited', () => {
  const h = hl();
  assert.deepEqual(pieces(h), [{ start: 97, end: 106, removed: false }]);
  near(keptLength(h), 9);
  assert.equal(isEdited(h), false);
});

test('split makes pieces; too close to an edge or a cut does nothing', () => {
  const h = hl();
  assert.ok(splitAt(h, 100));
  assert.ok(splitAt(h, 103));
  assert.equal(splitAt(h, 97.01), false);
  assert.equal(splitAt(h, 103.02), false);
  assert.equal(splitAt(h, 120), false);
  assert.deepEqual(h.cuts, [100, 103]);
  assert.equal(pieces(h).length, 3);
  assert.equal(pieceAt(h, 101), 1);
  assert.equal(pieceAt(h, 200), 2);
});

test('delete and restore a piece between two cuts', () => {
  const h = hl();
  splitAt(h, 100); splitAt(h, 103);
  assert.ok(deletePiece(h, 1));
  assert.deepEqual(pieces(h).map((p) => p.removed), [false, true, false]);
  near(keptLength(h), 6);
  assert.deepEqual(keptPieces(h).map((p) => [p.start, p.end]), [[97, 100], [103, 106]]);
  assert.equal(deletePiece(h, 1), false, 'already deleted');
  assert.ok(restorePiece(h, 1));
  near(keptLength(h), 9);
});

test('the last kept piece cannot be deleted', () => {
  const h = hl();
  assert.equal(deletePiece(h, 0), false);
  splitAt(h, 100);
  assert.ok(deletePiece(h, 0));
  assert.equal(deletePiece(h, 1), false);
});

test('removing a cut joins pieces; a kept piece joined with a deleted one is kept', () => {
  const h = hl();
  splitAt(h, 100); splitAt(h, 103);
  deletePiece(h, 1);
  assert.ok(removeCut(h, 103.2));
  assert.deepEqual(h.cuts, [100]);
  assert.deepEqual(pieces(h).map((p) => p.removed), [false, false]);
  // both deleted stay deleted
  const g = hl();
  splitAt(g, 99); splitAt(g, 101); splitAt(g, 104);
  deletePiece(g, 1); deletePiece(g, 2);
  removeCut(g, 101);
  assert.deepEqual(pieces(g).map((p) => p.removed), [false, true, false]);
});

test('trim can go past the detected range, is clamped to the demo and drops cuts outside', () => {
  const h = hl();
  splitAt(h, 98); splitAt(h, 104);
  trimTo(h, 90, 110, 0, 200);
  assert.equal(h.start, 90);
  assert.equal(h.end, 110);
  trimTo(h, 99, 110, 0, 200);
  assert.deepEqual(h.cuts, [104]);
  trimTo(h, -5, 300, 0, 200);
  assert.equal(h.start, 0);
  assert.equal(h.end, 200);
  trimTo(h, 150, 150, 0, 200);
  assert.ok(h.end - h.start >= 0.1 - 1e-9);
});

test('trimming every kept piece away brings the deleted ones back', () => {
  const h = hl();
  splitAt(h, 100);
  deletePiece(h, 1);
  trimTo(h, 101, 106, 0, 200);
  assert.equal(keptPieces(h).length, 1);
});

test('reset to raw clears every edit', () => {
  const h = hl();
  splitAt(h, 100); deletePiece(h, 0); trimTo(h, 95, 108, 0, 200);
  h.effects.push(makeEffect('xray', h, 99, 101, null));
  assert.ok(isEdited(h));
  resetToRaw(h);
  assert.equal(isEdited(h), false);
  assert.deepEqual([h.start, h.end, h.cuts, h.removed, h.effects], [97, 106, [], [], []]);
});

test('saved edits go back on a fresh highlight; bad values are dropped', () => {
  const h = hl();
  splitAt(h, 100); deletePiece(h, 0); trimTo(h, 96, 107, 0, 200);
  h.effects.push(makeEffect('speed', h, 100, 102, null));
  const saved = JSON.parse(JSON.stringify(editOf(h)));
  const fresh = hl();
  applyEdit(fresh, saved, 0, 200);
  assert.deepEqual(editOf(fresh), editOf(h));
  const bad = hl();
  applyEdit(bad, { start: 5, end: 1, cuts: [NaN, 101], removed: [[3, 2]], effects: [{ id: 'x', type: 'nope', start: 1, end: 2 }] } as never, 0, 200);
  assert.deepEqual([bad.start, bad.end, bad.cuts, bad.removed, bad.effects], [97, 106, [101], [], []]);
});

test('new effects start with their settings and nothing is on before that', () => {
  const h = hl();
  assert.equal(h.effects.length, 0);
  const x = makeEffect('xray', h, 99, 101, null);
  assert.equal(x.type === 'xray' && x.strength === 1 && x.look, 'steady');
  const z = makeEffect('zoom', h, 99, 101, null);
  assert.ok(z.type === 'zoom' && z.x === 0.5 && z.y === 0.5 && z.amount > 1);
  const s = makeEffect('speed', h, 99, 101, null);
  assert.ok(s.type === 'speed' && s.speed < 1);
  const u = makeEffect('hud', h, 99, 101, null);
  assert.ok(u.type === 'hud' && !u.hud && !u.killFeed && !u.crosshair);
  const c = makeEffect('camera', h, 103, 105, null);
  assert.ok(c.type === 'camera' && c.mode === 'victim' && c.slot === 8, 'victim of the kill in the range');
  const free = makeEffect('camera', hl({ kills: [] }), 99, 101, null, { origin: [1, 2, 3], angles: [4, 5, 0] });
  assert.ok(free.type === 'camera' && free.mode === 'free' && free.origin?.[2] === 3);
  assert.deepEqual(victimsOf(h), [7, 8]);
  const tiny = makeEffect('xray', h, 100, 100, null);
  assert.ok(tiny.end - tiny.start >= 0.1 - 1e-9);
});

test('effects move and resize inside limits and can be removed', () => {
  const h = hl();
  const e = makeEffect('xray', h, 99, 101, null);
  h.effects.push(e);
  moveEffect(e, 105, 97, 106);
  assert.deepEqual([e.start, e.end], [104, 106]);
  resizeEffect(e, 'start', 90, 97, 106);
  assert.equal(e.start, 97);
  resizeEffect(e, 'end', 97, 97, 106);
  near(e.end, 97.1);
  assert.ok(removeEffect(h, e.id));
  assert.equal(h.effects.length, 0);
});

test('a highlight becomes one render clip per kept piece, joined by hard cuts', () => {
  const h = hl();
  splitAt(h, 100); splitAt(h, 103); deletePiece(h, 1);
  h.effects.push(makeEffect('zoom', h, 99, 104, null));
  const clips = clipsOf(h, { type: 'fade', duration: 0.6 });
  assert.equal(clips.length, 2);
  assert.deepEqual(clips.map((c) => [c.demoStart, c.demoEnd]), [[97, 100], [103, 106]]);
  assert.deepEqual(clips.map((c) => c.transitionIn.type), ['fade', 'cut']);
  assert.equal(clips[1].effects.length, 1);
  assert.notEqual(clips[1].effects[0], h.effects[0], 'the job has its own copy');
});

test('a stitched job uses the chosen transitions, hard cut by default', () => {
  const a = hl(), b = hl({ id: 'b', start: 200, end: 205, autoStart: 200, autoEnd: 205 }), c = hl({ id: 'c', start: 300, end: 305, autoStart: 300, autoEnd: 305 });
  const job = jobFor([a, b, c], ['glitch'], DEFAULT_OUTPUT, 'x.dem');
  assert.deepEqual(job.clips.map((x) => x.transitionIn.type), ['cut', 'glitch', 'cut']);
  assert.equal(job.clips[1].transitionIn.duration, TRANSITION_SECONDS.glitch);
  assert.equal(job.name, '3 highlights');
  assert.equal(jobFor([a], [], DEFAULT_OUTPUT, 'x.dem').name, 'rook round 4 2K');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
