// Edits saved by 1.x turned into a project (src/highlights/convert.ts) and the saved project's
// checks (src/highlights/store.ts). Speed effects turned into speed lines have their own tests in
// test/speed-line.test.ts.  node test/project-convert.test.ts
import assert from 'node:assert/strict';
import { fovToZoom } from '../src/clips/campath.ts';
import { planJob } from '../src/clips/plan.ts';
import {
  convertOldRecord, draftOf, hasOldEffects, keptRanges, speedLineOf, upgradeEffects, zoomToFovEffect,
  type OldSavedHighlights, type OldSpeedEffect, type OldZoomEffect, type SavedEffect,
} from '../src/highlights/convert.ts';
import { checkProject, needsUpgrade, projectIsEmpty } from '../src/highlights/store.ts';
import type { Highlight, HighlightEffect, RenderClip } from '../src/highlights/types.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`); }
}

function hl(id: string, start: number, end: number, over: Partial<Highlight> = {}): Highlight {
  return {
    id, kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 5, liveRound: 4,
    kills: [{ time: start + 3, victim: 7, weapon: 'ak47', headshot: true, tags: ['headshot'] }],
    autoStart: start, autoEnd: end, start, end, coverage: 1, ...over,
  };
}
const xray = (id: string, start: number, end: number): HighlightEffect => ({ id, type: 'xray', start, end, strength: 1, look: 'steady' });
const speed = (id: string, start: number, end: number): OldSpeedEffect => ({ id, type: 'speed', start, end, speed: 0.5, ramp: 0.1 });
const zoom = (id: string, start: number, end: number, amount = 2, ease = 0.5, x = 0.5, y = 0.5): OldZoomEffect => ({ id, type: 'zoom', start, end, amount, x, y, ease });
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a}`);

function record(over: Partial<OldSavedHighlights> = {}): OldSavedHighlights {
  return { version: 1, fileName: 'match.dem', endTime: 900, edits: {}, manual: [], checked: [], transitions: {}, ...over };
}

test('kept pieces: cuts split, deleted pieces go, a fully deleted edit plays whole', () => {
  assert.deepEqual(keptRanges({ start: 97, end: 106, cuts: [100, 103], removed: [[100, 103]] }, 0, 900), [{ start: 97, end: 100 }, { start: 103, end: 106 }]);
  assert.deepEqual(keptRanges({ start: 97, end: 106, cuts: [], removed: [] }, 0, 900), [{ start: 97, end: 106 }]);
  assert.deepEqual(keptRanges({ start: 97, end: 106, cuts: [100], removed: [[97, 100], [100, 106]] }, 0, 900), [{ start: 97, end: 106 }]);
  assert.deepEqual(keptRanges({ start: -5, end: 10, cuts: [200], removed: [] }, 0, 900), [{ start: 0, end: 10 }], 'clamped to the demo, cuts outside dropped');
  assert.deepEqual(keptRanges({ start: 5 }, 0, 900), []);
});

test('a draft gives each piece the effects that reach into it, each copy with its own id', () => {
  const d = draftOf({ start: 97, end: 106, cuts: [100, 103], removed: [[100, 103]], effects: [xray('e1', 99, 104), speed('e2', 104, 105)] }, 0, 900);
  assert.deepEqual(d.map((p) => [p.start, p.end, p.effects.map((e) => e.id)]), [[97, 100, ['e1']], [103, 106, ['e1-2']]]);
  assert.deepEqual([d[1].effects[0].start, d[1].effects[0].end], [99, 104], 'the effect keeps its span');
  // the speed effect is the second piece's speed line; the first piece, which it does not reach, has none
  assert.equal(d[0].speed, undefined);
  assert.deepEqual(d[1].speed!.points.map((p) => [p.time, p.speed]), [[104, 1], [104.1, 0.5], [104.9, 0.5], [105, 1]]);
});

test('the ticked highlights become the movie in order, with pieces, effects and transitions', () => {
  const a = hl('a', 97, 106), b = hl('b', 200, 208), c = hl('c', 300, 305);
  const old = record({
    edits: {
      a: { start: 96, end: 106, cuts: [100, 103], removed: [[100, 103]], effects: [xray('e1', 99, 104)] },
      c: { start: 300, end: 305, cuts: [], removed: [], effects: [speed('e9', 301, 302)] },
    },
    checked: ['b', 'a', 'gone'],
    transitions: { 'b>a': 'fade', 'a>gone': 'glitch' },
  });
  const p = convertOldRecord(old, [a, b, c], 0, 900);
  assert.equal(p.version, 6);
  assert.equal(p.convertedFrom, 1);
  assert.deepEqual(p.trims, { a: { start: 96, end: 106 } }, 'only a range that differs from the detected one is a rough cut');
  assert.deepEqual(p.movie.items.map((it) => [it.clipId, it.start, it.end, it.transitionIn, it.effects.map((e) => e.id)]), [
    ['b', 200, 208, 'cut', []],
    ['a', 96, 100, 'fade', ['e1']],
    ['a', 103, 106, 'cut', ['e1-2']],
  ]);
  assert.equal(new Set(p.movie.items.map((it) => it.id)).size, 3);
  assert.deepEqual(Object.keys(p.drafts), ['c'], 'edited but not ticked: the edit waits with the clip');
  assert.deepEqual(p.drafts.c.map((d) => [d.start, d.end, d.effects.length, d.speed?.points.length]), [[300, 305, 0, 4]], 'a speed effect alone is an edit: the speed line');
  assert.deepEqual(p.discarded, []);
});

test('highlights added by hand keep their range; only a real edit becomes a draft', () => {
  const man = (id: string, extra: object) => ({ ...hl(id, 400, 410, { kind: 'manual', badges: ['Manual'] }), cuts: [], removed: [], effects: [], ...extra });
  const old = record({
    manual: [
      man('manual:1', { start: 401, end: 409 }),
      man('manual:2', { cuts: [405], removed: [[405, 410]] }),
      { id: 5 } as never,
    ],
    checked: ['manual:1'],
  });
  const p = convertOldRecord(old, [], 0, 900);
  assert.deepEqual(p.manual.map((m) => [m.id, m.start, m.end, m.autoStart, m.autoEnd]), [['manual:1', 401, 409, 400, 410], ['manual:2', 400, 410, 400, 410]]);
  assert.ok(!('cuts' in p.manual[0]) && !('effects' in p.manual[0]), 'the old edit fields are gone');
  assert.deepEqual(p.movie.items.map((it) => [it.clipId, it.start, it.end]), [['manual:1', 401, 409]]);
  assert.deepEqual(p.drafts, { 'manual:2': [{ start: 400, end: 405, effects: [] }] });
});

test('an empty 1.x record becomes an empty project; damaged fields do not throw', () => {
  const p = convertOldRecord(record(), [hl('a', 97, 106)], 0, 900);
  assert.equal(projectIsEmpty(p), true);
  const bad = convertOldRecord({ version: 1, fileName: 'x.dem', endTime: 5, edits: { a: null as never }, manual: null as never, checked: null as never, transitions: null as never }, [hl('a', 97, 106)], 0, 900);
  assert.equal(projectIsEmpty(bad), true);
});

test('a saved project is read back with every field in place', () => {
  assert.equal(checkProject(null), null);
  assert.equal(checkProject({ version: 1, fileName: 'x.dem' }), null);
  const p = checkProject({ version: 2, fileName: 'x.dem', endTime: 12, movie: { items: [{ id: 'it-1' }] }, discarded: ['a', 4] })!;
  assert.deepEqual([p.trims, p.manual, p.discarded, p.movie.items.length, p.movie.markers, p.drafts], [{}, [], ['a'], 1, [], {}]);
  assert.ok(!('convertedFrom' in p));
  const round = checkProject(JSON.parse(JSON.stringify(convertOldRecord(record({ checked: ['a'] }), [hl('a', 97, 106)], 0, 900))))!;
  assert.equal(round.convertedFrom, 1);
  assert.equal(round.movie.items.length, 1);
});

// ------------------------------------------------------------------ zooms and free cameras from before 1.3

/** The enlargement of the picture's middle the plan gives at output time t of one clip. */
function zoomOnScreen(item: { start: number; end: number; effects: SavedEffect[] }, t: number): number {
  const speed = speedLineOf(item.effects, item);
  const clip: RenderClip = {
    id: 'c', highlightId: 'h', slot: 1, demoStart: item.start, demoEnd: item.end, killTimes: [], effects: upgradeEffects(item.effects, item),
    ...(speed ? { speed } : {}), transitionIn: { type: 'cut', duration: 0 },
  };
  const plan = planJob({ name: 'x', demoPath: 'x.dem', clips: [clip], output: { width: 1280, height: 720, fps: 30, crf: 18 } });
  return fovToZoom(plan.at(t).layers[0].fov);
}

test('a zoom becomes field of view keys with the same enlargement and the same ease on screen', () => {
  const item = { start: 100, end: 110, effects: [] as SavedEffect[] };
  const e = zoomToFovEffect(zoom('z', 102, 106, 2, 0.5), item)!;
  assert.ok(e.type === 'fov');
  assert.deepEqual([e.id, e.start, e.end], ['z', 102, 106]);
  assert.deepEqual(e.keys.map((k) => k.time), [102, 102.5, 105.5, 106], 'normal, zoomed after the ease in, zoomed until the ease out, normal');
  assert.deepEqual(e.keys.map((k) => k.id), ['z-k1', 'z-k2', 'z-k3', 'z-k4']);
  assert.deepEqual([e.keys[0].fov, e.keys[3].fov], [90, 90]);
  near(fovToZoom(e.keys[1].fov), 2, 1e-4, 'the same enlargement');
  near(fovToZoom(e.keys[2].fov), 2, 1e-4);
  // on screen: nothing before, 2x from the end of the ease in to the start of the ease out, nothing after
  const shown = { start: 100, end: 110, effects: [e] };
  near(zoomOnScreen(shown, 1.9), 1, 1e-9);
  near(zoomOnScreen(shown, 2.5), 2, 1e-4);
  near(zoomOnScreen(shown, 4), 2, 1e-4);
  near(zoomOnScreen(shown, 5.5), 2, 1e-4);
  near(zoomOnScreen(shown, 6.1), 1, 1e-9);
  const half = zoomOnScreen(shown, 2.25);
  assert.ok(half > 1.2 && half < 1.8, `on the way in (${half})`);
  // every amount the old slider had
  const hardFov = (amount: number): number => {
    const made = zoomToFovEffect(zoom('a', 102, 106, amount, 0), item)!;
    assert.ok(made.type === 'fov' && made.keys.length === 1);
    return made.keys[0].fov;
  };
  for (const amount of [1.1, 1.5, 2.75, 4]) near(fovToZoom(hardFov(amount)), amount, 2e-4);
  near(fovToZoom(hardFov(9)), 4, 2e-4, 'never more than the old limit');
});

test('a zoom\'s ease was counted on screen: slow motion puts the keys closer in the demo', () => {
  // the clip plays at half speed, so half a second on screen is a quarter of a second of demo
  const slow: SavedEffect[] = [{ id: 's', type: 'speed', start: 100, end: 110, speed: 0.5, ramp: 0 }];
  const e = zoomToFovEffect(zoom('z', 102, 106, 2, 0.5), { start: 100, end: 110, effects: slow })!;
  assert.ok(e.type === 'fov');
  assert.deepEqual(e.keys.map((k) => k.time), [102, 102.25, 105.75, 106]);
  const shown = { start: 100, end: 110, effects: [...slow, e] };
  // 102 is on screen at 4 s; the ease in is over half a second later, as it was
  near(zoomOnScreen(shown, 4), 1, 1e-9);
  near(zoomOnScreen(shown, 4.5), 2, 1e-4);
  assert.ok(zoomOnScreen(shown, 4.25) < 2);
  // a speed change that starts inside the ease
  const part: SavedEffect[] = [{ id: 's', type: 'speed', start: 102.2, end: 104, speed: 0.25, ramp: 0 }];
  const p = zoomToFovEffect(zoom('z', 102, 106, 2, 0.6), { start: 100, end: 110, effects: part })!;
  assert.ok(p.type === 'fov');
  near(p.keys[1].time, 102.2 + 0.4 * 0.25, 1e-9, '0.2 s at full speed, then 0.4 s at a quarter');
});

test('a zoom without ease is one key; an ease longer than a third is cut down; a zoom of nothing is dropped', () => {
  const item = { start: 100, end: 110, effects: [] as SavedEffect[] };
  const hard = zoomToFovEffect(zoom('z', 102, 106, 3, 0), item)!;
  assert.ok(hard.type === 'fov' && hard.keys.length === 1);
  assert.deepEqual([hard.start, hard.end, hard.keys[0].time], [102, 106, 102]);
  near(zoomOnScreen({ ...item, effects: [hard] }, 2.001), 3, 1e-3);
  near(zoomOnScreen({ ...item, effects: [hard] }, 5.999), 3, 1e-3);
  near(zoomOnScreen({ ...item, effects: [hard] }, 6.001), 1, 1e-9);
  const long = zoomToFovEffect(zoom('z', 102, 102.6, 2, 5), item)!;
  assert.ok(long.type === 'fov');
  assert.deepEqual(long.keys.map((k) => k.time), [102, 102.2, 102.4, 102.6]);
  assert.equal(zoomToFovEffect(zoom('z', 102, 106, 1, 0.3), item), null);
  assert.equal(zoomToFovEffect(zoom('z', 102, 106, NaN, 0.3), item), null);
  assert.equal(zoomToFovEffect(zoom('z', 106, 102, 2, 0.3), item), null);
  // an item that cuts the zoom: the ease is counted from where the zoom really starts
  const cut = zoomToFovEffect(zoom('z', 98, 104, 2, 0.5), { start: 100, end: 110, effects: [] })!;
  assert.ok(cut.type === 'fov');
  assert.deepEqual(cut.keys.map((k) => k.time), [98, 98.5, 103.5, 104]);
  near(zoomOnScreen({ start: 100, end: 110, effects: [cut] }, 0), 2, 1e-4, 'already zoomed at the cut, as before');
});

test('old effects are brought up to date: zooms, still free cameras; the rest is kept', () => {
  const list: SavedEffect[] = [
    xray('x', 101, 103),
    zoom('z', 102, 106, 2, 0.5, 0.8, 0.2),
    { id: 'f', type: 'camera', mode: 'free', slot: 0, start: 104, end: 108, origin: [10, 20, 30], angles: [5, 90, 0] },
    { id: 'lost', type: 'camera', mode: 'free', slot: 0, start: 104, end: 108 },
    { id: 'v', type: 'camera', mode: 'victim', slot: 7, start: 100, end: 101 },
    { id: 'p', type: 'camera', mode: 'path', slot: 3, start: 109, end: 110, keys: [{ id: 'k', time: 109, origin: [0, 0, 0], angles: [0, 0, 0], fov: 80 }] },
  ];
  assert.equal(hasOldEffects(list), true);
  const before = JSON.stringify(list);
  const out = upgradeEffects(list, { start: 100, end: 110 });
  assert.equal(JSON.stringify(list), before, 'the saved effects are not changed');
  assert.deepEqual(out.map((e) => [e.id, e.type]), [['x', 'xray'], ['z', 'fov'], ['f', 'camera'], ['v', 'camera'], ['p', 'camera']]);
  const f = out[2];
  assert.ok(f.type === 'camera' && f.mode === 'path');
  assert.deepEqual([f.start, f.end, f.slot], [104, 108, 0]);
  assert.deepEqual(f.keys, [{ id: 'f-k1', time: 104, origin: [10, 20, 30], angles: [5, 90, 0], fov: 90 }], 'a still camera over the same span');
  // a zoom into a point away from the middle becomes the same zoom into the middle
  const z = out[1];
  assert.ok(z.type === 'fov' && !('x' in z) && !('amount' in z));
  // doing it again changes nothing
  assert.deepEqual(upgradeEffects(out, { start: 100, end: 110 }), out);
  assert.equal(hasOldEffects(out), false);
  assert.deepEqual(upgradeEffects(null, { start: 0, end: 1 }), []);
});

test('a project saved by 1.2 is read as one of today, once; the saved record is left as it was', () => {
  const raw = {
    version: 2, fileName: 'x.dem', endTime: 900, trims: {}, manual: [], discarded: [],
    movie: {
      items: [
        { id: 'it-1', clipId: 'a', start: 100, end: 110, transitionIn: 'cut', effects: [zoom('z', 102, 106, 2, 0.5), { ...speed('s', 100, 110), ramp: 0 }] },
        { id: 'it-2', clipId: 'b', start: 200, end: 205, transitionIn: 'fade', effects: [xray('x', 201, 202)] },
      ],
      markers: [],
    },
    drafts: { c: [{ start: 300, end: 305, effects: [{ id: 'f', type: 'camera', mode: 'free', slot: 0, start: 301, end: 303, origin: [1, 2, 3], angles: [0, 0, 0] }] }] },
  };
  const before = JSON.stringify(raw);
  assert.equal(needsUpgrade(raw), true);
  const p = checkProject(raw)!;
  assert.equal(JSON.stringify(raw), before, 'the record as 1.2 wrote it is not touched (it goes to the backup)');
  assert.equal(p.version, 6);
  assert.equal(p.movie.items[0].effects.length, 1, 'the speed effect is not an effect any more');
  const [z] = p.movie.items[0].effects;
  assert.ok(z.type === 'fov');
  assert.deepEqual(z.keys.map((k) => k.time), [102, 102.25, 105.75, 106], 'the item plays at half speed');
  assert.deepEqual(p.movie.items[0].speed!.points.map((x) => [x.time, x.speed]), [[100, 1], [100, 0.5], [110, 0.5], [110, 1]], 'and has it as its speed line');
  assert.deepEqual(p.movie.items[1].effects, raw.movie.items[1].effects);
  const f = p.drafts.c[0].effects[0];
  assert.ok(f.type === 'camera' && f.mode === 'path' && f.keys?.length === 1);
  // saved again it is today's version: nothing left to convert, and reading it changes nothing
  const saved = JSON.parse(JSON.stringify(p));
  assert.equal(needsUpgrade(saved), false);
  assert.deepEqual(checkProject(saved), p);
  // a 1.2 record without zooms or free cameras needs no backup
  assert.equal(needsUpgrade({ ...raw, movie: { items: [raw.movie.items[1]], markers: [] }, drafts: {} }), false);
  assert.equal(needsUpgrade(null), false);
});

test('edits of 1.x with zooms and free cameras come out as keys too', () => {
  const a = hl('a', 97, 106);
  const old = record({
    edits: { a: { start: 97, end: 106, cuts: [101], removed: [], effects: [
      zoom('z', 99, 104, 2, 0.3),
      { id: 'f', type: 'camera', mode: 'free', slot: 0, start: 104.5, end: 105.5, origin: [1, 2, 3], angles: [0, 0, 0] },
    ] } },
    checked: ['a'],
  });
  const p = convertOldRecord(old, [a], 0, 900);
  assert.deepEqual(p.movie.items.map((it) => [it.start, it.end, it.effects.map((e) => [e.id, e.type])]), [
    [97, 101, [['z', 'fov']]],
    [101, 106, [['z-2', 'fov'], ['f-2', 'camera']]],
  ]);
  const [first, second] = p.movie.items.map((it) => it.effects[0]);
  assert.ok(first.type === 'fov' && second.type === 'fov');
  assert.deepEqual(first.keys.map((k) => k.time), [99, 99.3, 103.7, 104], 'both pieces have the whole zoom');
  assert.deepEqual(second.keys.map((k) => k.time), [99, 99.3, 103.7, 104]);
  assert.deepEqual(draftOf({ start: 97, end: 106, effects: [zoom('z', 99, 104, 1, 0.3)] }, 0, 900)[0].effects, [], 'a zoom of nothing is gone');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
