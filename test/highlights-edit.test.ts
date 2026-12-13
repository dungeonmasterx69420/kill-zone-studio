// Edits as data (src/highlights/edit.ts): a clip's rough cut, movie items (add, remove, split,
// trim, reorder), markers, effects and render jobs.  node test/highlights-edit.test.ts
import assert from 'node:assert/strict';
import {
  addClip, addMarker, cameraKey, cloneEffect, emptyMovie, fitKeys, followRoughCut, fovKey, inMovie, isEditedItem, isPath, isTrimmed,
  itemsOfClip, jobForClip, jobForItems, keyAt, makeEffect, MIN_KEY_GAP, moveEffect, moveItem, moveKey, newFov, newItem, newPath,
  putCameraKey, putFovKey, removeClip, removeEffect, removeItem, removeKey, removeMarker, resetClip, resizeEffect, shiftEffect, splitItem,
  trimClip, trimItem, validEffect, victimsOf,
} from '../src/highlights/edit.ts';
import { evalPath } from '../src/clips/campath.ts';
import { planJob } from '../src/clips/plan.ts';
import { DEFAULT_OUTPUT, TRANSITION_SECONDS, type Highlight, type HighlightEffect } from '../src/highlights/types.ts';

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
  it.effects.push(makeEffect('fov', h, 99, 104, null), makeEffect('xray', h, 97.5, 98.5, null), makeEffect('hud', h, 104.5, 105.5, null));
  const mk = addMarker(m, it.id, 103)!;
  assert.equal(splitItem(m, it.id, 97.05), null, 'too close to the start');
  assert.equal(splitItem(m, it.id, 105.95), null, 'too close to the end');
  assert.equal(splitItem(m, 'nope', 100), null);
  const second = splitItem(m, it.id, 101)!;
  assert.deepEqual(m.items.map((x) => [x.start, x.end]), [[97, 101], [101, 106]]);
  assert.deepEqual(it.effects.map((e) => e.type), ['fov', 'xray']);
  assert.deepEqual(second.effects.map((e) => e.type), ['fov', 'hud']);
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
  const z = makeEffect('fov', h, 99, 101, null);
  assert.ok(z.type === 'fov');
  assert.deepEqual(z.keys.map((k) => [k.time, k.fov]), [[99, 90], [99.3, 60], [100.7, 60], [101, 90]], 'in, hold, out');
  assert.ok(validEffect(z));
  const u = makeEffect('hud', h, 99, 101, null);
  assert.ok(u.type === 'hud' && !u.hud && !u.killFeed && !u.crosshair);
  const c = makeEffect('camera', h, 103, 105, null);
  assert.ok(c.type === 'camera' && c.mode === 'victim' && c.slot === 8, 'victim of the kill in the range');
  const still = makeEffect('camera', hl({ kills: [] }), 99, 101, null, { origin: [1, 2, 3], angles: [4, 5, 0], fov: 70 });
  assert.ok(isPath(still) && still.keys.length === 1, 'nobody killed: a still camera, a path with one key');
  assert.deepEqual([still.keys[0].time, still.keys[0].origin, still.keys[0].angles, still.keys[0].fov], [99, [1, 2, 3], [4, 5, 0], 70]);
  assert.deepEqual([still.start, still.end], [99, 101]);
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
  ib.effects.push(makeEffect('fov', b, 201, 203, null));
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
  const fx = makeEffect('xray', h, 99, 100, null);
  const line = { points: [{ id: 'p', time: 98, speed: 0.5, easeIn: 0, easeOut: 0 }], keepLength: false };
  const cut = jobForClip(h, [{ start: 98, end: 100, effects: [fx], speed: line }, { start: 103, end: 105, effects: [] }], DEFAULT_OUTPUT, 'x.dem');
  assert.deepEqual(cut.clips.map((c) => [c.demoStart, c.demoEnd, c.effects.length, c.transitionIn.type]), [[98, 100, 1, 'cut'], [103, 105, 0, 'cut']]);
  assert.equal(new Set(cut.clips.map((c) => c.id)).size, 2);
  assert.deepEqual(cut.clips.map((c) => c.speed), [line, undefined], 'a piece takes its speed line along');
  assert.notEqual(cut.clips[0].speed, line, 'as a copy');
  near(planJob(cut).duration, 4 + 2);
});

// ------------------------------------------------------------------ keys

const pose = (x: number, yaw = 0, fov = 90) => ({ origin: [x, 0, 64] as [number, number, number], angles: [0, yaw, 0] as [number, number, number], fov });
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

test('camera keys: the first makes a still camera, more make a path from the first key to the last', () => {
  const e = newPath(3, 100, 106, cameraKey(100, pose(0)));
  assert.ok(validEffect(e) && isPath(e));
  assert.deepEqual([e.start, e.end, e.keys.length], [100, 106, 1], 'one key holds over the span it was given');
  const k2 = putCameraKey(e, 103, pose(300, 90, 60));
  assert.deepEqual([e.start, e.end], [100, 103], 'two keys: the span is first key to last');
  const k0 = putCameraKey(e, 98.5, pose(-50));
  assert.deepEqual(e.keys.map((k) => k.time), [98.5, 100, 103], 'kept in time order');
  assert.deepEqual([e.start, e.end], [98.5, 103]);
  assert.equal(new Set(e.keys.map((k) => k.id)).size, 3);
  assert.equal(keyAt(e, 103.004), k2);
  assert.equal(keyAt(e, 98.5), k0);
  assert.equal(keyAt(e, 101), null);
});

test('camera keys: a key at the playhead is replaced, keeping its id and time', () => {
  const e = newPath(3, 100, 106, cameraKey(100, pose(0)));
  const k = putCameraKey(e, 103, pose(300, 90, 60));
  const again = putCameraKey(e, 103 + MIN_KEY_GAP / 2, pose(999, 10, 120));
  assert.equal(again, k, 'the same key');
  assert.equal(e.keys.length, 2);
  assert.deepEqual([k.time, k.origin, k.angles, k.fov], [103, [999, 0, 64], [0, 10, 0], 120]);
  // a field of view outside the limits is held to them
  assert.equal(putCameraKey(e, 104, pose(0, 0, 500)).fov, 150);
  assert.equal(putCameraKey(e, 105, pose(0, 0, 1)).fov, 10);
});

test('keys move in time as far as their neighbours and no further', () => {
  const e = newPath(3, 100, 106, cameraKey(100, pose(0)));
  const b = putCameraKey(e, 102, pose(100)), c = putCameraKey(e, 104, pose(200));
  assert.equal(moveKey(e, b.id, 103, 90, 110), true);
  assert.equal(b.time, 103);
  assert.equal(moveKey(e, b.id, 200, 90, 110), true);
  near(b.time, 104 - MIN_KEY_GAP, 1e-9);
  assert.equal(moveKey(e, b.id, 0, 90, 110), true);
  near(b.time, 100 + MIN_KEY_GAP, 1e-9);
  assert.deepEqual(e.keys.map((k) => k.id), [e.keys[0].id, b.id, c.id], 'the order never changes');
  // the last key is the end of the span, and the limits hold it
  assert.equal(moveKey(e, c.id, 500, 90, 110), true);
  assert.deepEqual([c.time, e.end], [110, 110]);
  assert.equal(moveKey(e, e.keys[0].id, 0, 90, 110), true);
  assert.deepEqual([e.keys[0].time, e.start], [90, 90]);
  assert.equal(moveKey(e, c.id, 110, 90, 110), false, 'already there');
  assert.equal(moveKey(e, 'nope', 100, 90, 110), false);
  // a single key stays inside its span
  const one = newFov(100, 104, fovKey(101, 50));
  assert.equal(moveKey(one, one.keys[0].id, 200, 90, 110), true);
  assert.deepEqual([one.keys[0].time, one.start, one.end], [104, 100, 104]);
});

test('keys can be taken out: the path closes up, the last key leaves a still camera', () => {
  const e = newPath(3, 100, 106, cameraKey(100, pose(0)));
  const b = putCameraKey(e, 102, pose(100)), c = putCameraKey(e, 104, pose(200));
  assert.equal(removeKey(e, c.id), true);
  assert.deepEqual([e.start, e.end, e.keys.length], [100, 102, 2]);
  assert.equal(removeKey(e, 'nope'), false);
  assert.equal(removeKey(e, b.id), true);
  assert.deepEqual([e.start, e.end, e.keys.length], [100, 102, 1], 'one key holds over the span the two had');
  assert.ok(validEffect(e));
  assert.equal(removeKey(e, e.keys[0].id), true);
  assert.equal(e.keys.length, 0);
  assert.equal(validEffect(e), false, 'an effect without keys has nothing to show');
});

test('field of view keys: put, replace, order and span', () => {
  const e = newFov(100, 106, fovKey(100, 90));
  const k = putFovKey(e, 101, 40);
  putFovKey(e, 103, 40);
  putFovKey(e, 104, 90);
  assert.deepEqual(e.keys.map((x) => [x.time, x.fov]), [[100, 90], [101, 40], [103, 40], [104, 90]]);
  assert.deepEqual([e.start, e.end], [100, 104]);
  assert.equal(putFovKey(e, 101.003, 55), k, 'on a key: that key gets the value');
  assert.equal(k.fov, 55);
  assert.equal(e.keys.length, 4);
});

test('moving or resizing an effect takes its keys along', () => {
  const e = newPath(3, 100, 106, cameraKey(100, pose(0)));
  putCameraKey(e, 102, pose(100));
  putCameraKey(e, 104, pose(200));
  moveEffect(e, 101.5, 97, 110);
  assert.deepEqual([e.start, e.end, e.keys.map((k) => k.time)], [101.5, 105.5, [101.5, 103.5, 105.5]]);
  moveEffect(e, 200, 97, 110);
  assert.deepEqual([e.start, e.end], [106, 110], 'kept inside the limits');
  // an edge of a path is its first or last key
  resizeEffect(e, 'end', 109, 97, 110);
  assert.deepEqual(e.keys.map((k) => k.time), [106, 108, 109]);
  resizeEffect(e, 'start', 107.999, 97, 110);
  near(e.keys[0].time, 108 - MIN_KEY_GAP, 1e-9);
  // a one-key effect is resized like any other, and the key stays inside
  const one = newFov(100, 104, fovKey(103.5, 50));
  resizeEffect(one, 'end', 102, 97, 110);
  assert.deepEqual([one.end, one.keys[0].time], [102, 102]);
  // a shifted copy (a demo file export) shares nothing with the effect
  const moved = shiftEffect(e, -100);
  assert.deepEqual([moved.start, moved.keys.map((k) => k.time)], [round3(e.start - 100), e.keys.map((k) => round3(k.time - 100))]);
  moved.keys[0].origin[0] = 12345;
  assert.notEqual(e.keys[0].origin[0], 12345);
});

test('split: a path across the split is in both halves with every key, one before or after it stays there', () => {
  const m = emptyMovie();
  const h = hl();
  const [it] = addClip(m, h);
  const across = newPath(3, 99, 106, cameraKey(99, pose(0)));
  putCameraKey(across, 101, pose(100, 45, 70));
  putCameraKey(across, 104, pose(300, 90, 50));
  const early = newPath(3, 97.2, 98, cameraKey(97.2, pose(-100)));
  putCameraKey(early, 98, pose(-50));
  const late = newFov(104.5, 105.5, fovKey(104.5, 90));
  putFovKey(late, 105.5, 40);
  it.effects.push(across, early, late);
  const at102 = evalPath(across.keys, 102), at100 = evalPath(across.keys, 100);

  const second = splitItem(m, it.id, 102)!;
  assert.deepEqual(it.effects.map((e) => e.id), [across.id, early.id], 'the first half keeps what starts before the split');
  assert.equal(second.effects.length, 2);
  const [copy, lateCopy] = second.effects;
  assert.ok(isPath(copy) && copy.id !== across.id, 'the second half has its own copy of the path');
  assert.deepEqual(copy.keys.map((k) => [k.time, k.origin, k.angles, k.fov]), across.keys.map((k) => [k.time, k.origin, k.angles, k.fov]), 'with every key');
  assert.notEqual(copy.keys[0], across.keys[0], 'copies, not the same objects');
  assert.ok(lateCopy.type === 'fov' && lateCopy.keys.length === 2);
  // each half shows its part of the same motion
  assert.deepEqual(evalPath(across.keys, 100), at100);
  assert.deepEqual(evalPath(copy.keys, 102), at102);
  const plan = planJob(jobForItems(m.items, byId(h), DEFAULT_OUTPUT, 'x.dem', 'x'));
  const a = plan.at(plan.outAt(0, 101.999)).layers[0].camera, b = plan.at(plan.outAt(1, 102)).layers[0].camera;
  assert.ok(a.mode === 'free' && b.mode === 'free');
  near(a.origin[0], b.origin[0], 0.5);
  // changing a key of one half leaves the other alone
  copy.keys[2].origin = [0, 0, 0];
  assert.deepEqual(across.keys[2].origin, [300, 0, 64]);
});

test('trim and reorder: the keys stay with their item and keep their demo times', () => {
  const m = emptyMovie();
  const a = hl({ id: 'a' }), b = hl({ id: 'b', start: 200, end: 206, autoStart: 200, autoEnd: 206 });
  const [ia] = addClip(m, a), [ib] = addClip(m, b);
  const path = newPath(3, 99, 106, cameraKey(99, pose(0)));
  putCameraKey(path, 103, pose(400));
  ia.effects.push(path);
  const times = () => path.keys.map((k) => k.time);
  trimItem(ia, 'start', 100, 0, 900);
  trimItem(ia, 'end', 102, 0, 900);
  assert.deepEqual(times(), [99, 103], 'a trim does not move the keys');
  assert.deepEqual([path.start, path.end], [99, 103]);
  // only the part inside the item shows, and it is the same part of the same motion
  const job = () => jobForItems(m.items, byId(a, b), DEFAULT_OUTPUT, 'x.dem', 'x');
  let plan = planJob(job());
  assert.deepEqual(plan.pieces[0].cameras.map((w) => [w.demoStart, w.demoEnd]), [[100, 102]]);
  assert.deepEqual(plan.at(0.5).layers[0].camera, { mode: 'free', ...evalPath(path.keys, 100.5)! });
  // moved behind the other clip, the path is still on the same item at the same demo times
  assert.ok(moveItem(m, 0, 1));
  assert.deepEqual(m.items.map((it) => it.id), [ib.id, ia.id]);
  assert.equal(ia.effects[0], path);
  assert.deepEqual(times(), [99, 103]);
  plan = planJob(job());
  assert.equal(plan.pieces[0].cameras.length, 0);
  assert.deepEqual(plan.at(6 + 0.5).layers[0].camera, { mode: 'free', ...evalPath(path.keys, 100.5)! });
  // deleting the other clip closes the movie up; the path's item now starts at 0
  assert.ok(removeItem(m, ib.id));
  plan = planJob(job());
  assert.deepEqual(plan.at(0.5).layers[0].camera, { mode: 'free', ...evalPath(path.keys, 100.5)! });
});

test('a copy of an effect shares nothing; keys are put in order when an effect is read', () => {
  const e = newPath(3, 100, 106, cameraKey(100, pose(0)));
  putCameraKey(e, 104, pose(200));
  const copy = cloneEffect(e);
  copy.keys[0].angles[1] = 77;
  copy.keys.pop();
  assert.equal(e.keys.length, 2);
  assert.equal(e.keys[0].angles[1], 0);
  const mixed: HighlightEffect = { id: 'x', type: 'fov', start: 0, end: 1, keys: [fovKey(105, 40), fovKey(101, 90), fovKey(103, 60)] };
  assert.ok(mixed.type === 'fov');
  fitKeys(mixed);
  assert.deepEqual([mixed.start, mixed.end, mixed.keys.map((k) => k.time)], [101, 105, [101, 103, 105]]);
  // what is not an effect of today is turned away
  assert.equal(validEffect({ id: 'z', type: 'zoom', start: 1, end: 2, amount: 2, x: 0.5, y: 0.5, ease: 0 } as unknown as HighlightEffect), false);
  assert.equal(validEffect({ id: 'f', type: 'camera', mode: 'free', start: 1, end: 2, slot: 0 } as unknown as HighlightEffect), false);
  assert.equal(validEffect({ id: 'p', type: 'camera', mode: 'path', start: 1, end: 2, slot: 0, keys: [{ id: 'k', time: 1, origin: [0, 0], angles: [0, 0, 0], fov: 90 }] } as unknown as HighlightEffect), false);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
