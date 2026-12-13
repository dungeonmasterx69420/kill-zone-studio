// Edits as data (src/highlights/edit.ts): a clip's rough cut, movie items (add, remove, split,
// trim, reorder), markers, effects and render jobs.  node test/highlights-edit.test.ts
import assert from 'node:assert/strict';
import {
  addClip, addMarker, emptyMovie, followRoughCut, inMovie, isEditedItem, isTrimmed, itemsOfClip, jobForClip, jobForItems, makeEffect,
  moveEffect, moveItem, newItem, removeClip, removeEffect, removeItem, removeMarker, resetClip, resizeEffect, splitItem, trimClip,
  trimItem, victimsOf,
} from '../src/highlights/edit.ts';
import { planJob } from '../src/clips/plan.ts';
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
    autoStart: 97, autoEnd: 106, start: 97, end: 106, coverage: 1, ...over,
  };
}
const byId = (...hs: Highlight[]) => (id: string) => hs.find((h) => h.id === id) ?? null;

test('rough cut: trim stays inside the demo, keeps a minimum length and resets', () => {
  const h = hl();
  assert.equal(isTrimmed(h), false);
  trimClip(h, 95.5, 110, 0, 108);
  assert.deepEqual([h.start, h.end], [95.5, 108]);
  assert.equal(isTrimmed(h), true);
  trimClip(h, 107.99, 108, 0, 108);
  near(h.end - h.start, 0.1);
  trimClip(h, -5, 3, 0, 108);
  assert.deepEqual([h.start, h.end], [0, 3]);
  resetClip(h);
  assert.deepEqual([h.start, h.end], [97, 106]);
});

test('a clip goes on the timeline as one raw item over its rough cut', () => {
  const m = emptyMovie();
  const h = hl({ start: 98, end: 105 });
  const [it] = addClip(m, h);
  assert.deepEqual([it.clipId, it.start, it.end, it.effects, it.transitionIn], [h.id, 98, 105, [], 'cut']);
  assert.equal(inMovie(m, h.id), true);
  assert.equal(isEditedItem(it), false);
  assert.equal(removeClip(m, h.id), 1);
  assert.equal(m.items.length, 0);
});

test('a clip with a draft goes on as the items of the draft, with its own copies', () => {
  const m = emptyMovie();
  const h = hl();
  addClip(m, hl({ id: 'first' }));
  const fx = makeEffect('xray', h, 103, 104, null);
  const draft = [{ start: 97, end: 100, effects: [] }, { start: 102, end: 106, effects: [fx] }];
  const made = addClip(m, h, draft, 0);
  assert.deepEqual(m.items.map((it) => it.clipId), [h.id, h.id, 'first']);
  assert.deepEqual(made.map((it) => [it.start, it.end]), [[97, 100], [102, 106]]);
  assert.notEqual(made[1].effects[0], fx);
  assert.equal(new Set(m.items.map((it) => it.id)).size, 3);
});

test('split makes two items; both keep an effect that crosses the split', () => {
  const m = emptyMovie();
  const h = hl();
  const [it] = addClip(m, h);
  it.effects.push(makeEffect('zoom', h, 99, 104, null), makeEffect('xray', h, 97.5, 98.5, null), makeEffect('speed', h, 104.5, 105.5, null));
  const mk = addMarker(m, it.id, 103)!;
  assert.equal(splitItem(m, it.id, 97.05), null, 'too close to the start');
  assert.equal(splitItem(m, it.id, 105.95), null, 'too close to the end');
  assert.equal(splitItem(m, 'nope', 100), null);
  const second = splitItem(m, it.id, 101)!;
  assert.deepEqual(m.items.map((x) => [x.start, x.end]), [[97, 101], [101, 106]]);
  assert.deepEqual(it.effects.map((e) => e.type), ['zoom', 'xray']);
  assert.deepEqual(second.effects.map((e) => e.type), ['zoom', 'speed']);
  assert.notEqual(second.effects[0].id, it.effects[0].id, 'the copy has its own id');
  assert.deepEqual([second.effects[0].start, second.effects[0].end], [99, 104], 'the effect keeps its span');
  assert.equal(second.transitionIn, 'cut');
  assert.equal(mk.itemId, second.id, 'a marker after the split moves to the second half');
});

test('trim an item edge: inside the demo, never shorter than the minimum', () => {
  const it = newItem(hl());
  trimItem(it, 'start', 90, 95, 120);
  assert.equal(it.start, 95);
  trimItem(it, 'end', 130, 95, 120);
  assert.equal(it.end, 120);
  trimItem(it, 'start', 200, 95, 120);
  near(it.start, 119.9);
  trimItem(it, 'end', 0, 95, 120);
  near(it.end, 120);
});

test('delete closes up, reorder moves, markers go with their item', () => {
  const m = emptyMovie();
  const a = hl({ id: 'a' }), b = hl({ id: 'b' }), c = hl({ id: 'c' });
  const [ia] = addClip(m, a), [ib] = addClip(m, b), [ic] = addClip(m, c);
  addMarker(m, ib.id, 100);
  assert.equal(addMarker(m, ib.id, 100.01), m.markers[0], 'no second marker on the same spot');
  assert.equal(addMarker(m, ib.id, 500)!.time, 106, 'clamped to the item');
  assert.equal(moveItem(m, 0, 2), true);
  assert.deepEqual(m.items.map((x) => x.id), [ib.id, ic.id, ia.id]);
  assert.equal(moveItem(m, 1, 1), false);
  assert.equal(removeItem(m, ib.id), true);
  assert.deepEqual(m.items.map((x) => x.id), [ic.id, ia.id]);
  assert.equal(m.markers.length, 0);
  assert.equal(removeItem(m, ib.id), false);
  const mk = addMarker(m, ia.id, 99)!;
  assert.equal(removeMarker(m, mk.id), true);
  assert.equal(removeMarker(m, mk.id), false);
});

test('a rough cut change moves the item edges that sat on the old edges', () => {
  const m = emptyMovie();
  const h = hl();
  const [it] = addClip(m, h);
  const second = splitItem(m, it.id, 101)!;
  trimClip(h, 96, 105, 0, 200);
  assert.equal(followRoughCut(m, h, 97, 106), true);
  assert.deepEqual(m.items.map((x) => [x.start, x.end]), [[96, 101], [101, 105]]);
  // an edge the user moved on the timeline stays where it is
  trimItem(second, 'end', 103, 0, 200);
  trimClip(h, 96, 110, 0, 200);
  followRoughCut(m, h, 96, 105);
  assert.equal(second.end, 103);
  assert.equal(itemsOfClip(m, h.id).length, 2);
});

test('new effects start with their settings; the camera picks the victim in range', () => {
  const h = hl();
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
  const it = newItem(h);
  const e = makeEffect('xray', h, 99, 101, null);
  it.effects.push(e);
  moveEffect(e, 105, 97, 106);
  assert.deepEqual([e.start, e.end], [104, 106]);
  resizeEffect(e, 'start', 90, 97, 106);
  assert.equal(e.start, 97);
  resizeEffect(e, 'end', 97, 97, 106);
  near(e.end, 97.1);
  assert.ok(removeEffect(it, e.id));
  assert.equal(it.effects.length, 0);
  assert.equal(isEditedItem(it), false);
});

test('the movie job has one render clip per item with the item transitions', () => {
  const m = emptyMovie();
  const a = hl({ id: 'a' }), b = hl({ id: 'b', start: 200, end: 205, autoStart: 200, autoEnd: 205 });
  const [ia] = addClip(m, a), [ib] = addClip(m, b);
  ia.transitionIn = 'fade';
  ib.transitionIn = 'glitch';
  ib.effects.push(makeEffect('zoom', b, 201, 203, null));
  addClip(m, hl({ id: 'gone' }));
  const job = jobForItems(m.items, byId(a, b), DEFAULT_OUTPUT, 'x.dem', 'x movie');
  assert.deepEqual(job.clips.map((c) => c.id), [ia.id, ib.id], 'an item whose clip is gone is left out');
  assert.deepEqual(job.clips.map((c) => c.transitionIn.type), ['cut', 'glitch'], 'the first item comes in on a hard cut');
  assert.equal(job.clips[1].transitionIn.duration, TRANSITION_SECONDS.glitch);
  assert.deepEqual([job.clips[1].slot, job.clips[1].demoStart, job.clips[1].demoEnd], [3, 200, 205]);
  assert.notEqual(job.clips[1].effects[0], ib.effects[0], 'the job has its own copy');
  assert.equal(job.name, 'x movie');
  const plan = planJob(job);
  assert.equal(plan.pieces.length, 2);
  near(plan.duration, 9 + 5 - TRANSITION_SECONDS.glitch);
});

test('a clip by itself is its rough cut raw, or the items of its edit', () => {
  const h = hl({ start: 98, end: 105 });
  const raw = jobForClip(h, null, DEFAULT_OUTPUT, 'x.dem');
  assert.equal(raw.name, 'rook round 4 2K');
  assert.deepEqual(raw.clips.map((c) => [c.demoStart, c.demoEnd, c.effects.length]), [[98, 105, 0]]);
  const fx = makeEffect('speed', h, 99, 100, null);
  const cut = jobForClip(h, [{ start: 98, end: 100, effects: [fx] }, { start: 103, end: 105, effects: [] }], DEFAULT_OUTPUT, 'x.dem');
  assert.deepEqual(cut.clips.map((c) => [c.demoStart, c.demoEnd, c.effects.length, c.transitionIn.type]), [[98, 100, 1, 'cut'], [103, 105, 0, 'cut']]);
  assert.equal(new Set(cut.clips.map((c) => c.id)).size, 2);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
