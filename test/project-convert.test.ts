// Edits saved by 1.x turned into a project (src/highlights/convert.ts) and the saved project's
// checks (src/highlights/store.ts).  node test/project-convert.test.ts
import assert from 'node:assert/strict';
import { convertOldRecord, draftOf, keptRanges, type OldSavedHighlights } from '../src/highlights/convert.ts';
import { checkProject, projectIsEmpty } from '../src/highlights/store.ts';
import type { Highlight, HighlightEffect } from '../src/highlights/types.ts';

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
const speed = (id: string, start: number, end: number): HighlightEffect => ({ id, type: 'speed', start, end, speed: 0.5, ramp: 0.1 });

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
  assert.deepEqual(d.map((p) => [p.start, p.end, p.effects.map((e) => e.id)]), [[97, 100, ['e1']], [103, 106, ['e1-2', 'e2-2']]]);
  assert.deepEqual([d[1].effects[0].start, d[1].effects[0].end], [99, 104], 'the effect keeps its span');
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
  assert.equal(p.version, 2);
  assert.equal(p.convertedFrom, 1);
  assert.deepEqual(p.trims, { a: { start: 96, end: 106 } }, 'only a range that differs from the detected one is a rough cut');
  assert.deepEqual(p.movie.items.map((it) => [it.clipId, it.start, it.end, it.transitionIn, it.effects.map((e) => e.id)]), [
    ['b', 200, 208, 'cut', []],
    ['a', 96, 100, 'fade', ['e1']],
    ['a', 103, 106, 'cut', ['e1-2']],
  ]);
  assert.equal(new Set(p.movie.items.map((it) => it.id)).size, 3);
  assert.deepEqual(Object.keys(p.drafts), ['c'], 'edited but not ticked: the edit waits with the clip');
  assert.deepEqual(p.drafts.c.map((d) => [d.start, d.end, d.effects.length]), [[300, 305, 1]]);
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

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
