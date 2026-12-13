// Demo file export helpers (src/highlights/demoexport.ts, src/clips/zip.ts): range of a clip,
// the .studio.json sidecar and the zip.   node test/demo-export.test.ts
import assert from 'node:assert/strict';
import { demoParts, demoRangeOf, makeSidecar, numberedName, partFromSidecar, rawPart, readSidecar } from '../src/highlights/demoexport.ts';
import { crc32, makeZip } from '../src/clips/zip.ts';
import type { Highlight, HighlightEffect, MovieItem } from '../src/highlights/types.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`); }
}

function hl(over: Partial<Highlight> = {}): Highlight {
  return {
    id: 'auto:3:5:multi:100.00', kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 5, liveRound: 4,
    kills: [{ time: 100, victim: 7, weapon: 'ak47', headshot: true, tags: ['headshot'] }, { time: 104, victim: 8, weapon: 'ak47', headshot: false, tags: [] }],
    autoStart: 97, autoEnd: 106, start: 97, end: 106, coverage: 1, ...over,
  };
}
const item = (id: string, clipId: string, start: number, end: number, effects: HighlightEffect[] = []): MovieItem => ({ id, clipId, start, end, effects, transitionIn: 'cut' });

test('range: a raw clip is its rough cut, without cuts', () => {
  assert.deepEqual(demoRangeOf(rawPart(hl()).items), { start: 97, end: 106, hasCuts: false });
});

test('range: items that touch are no cut, whatever their order', () => {
  assert.deepEqual(demoRangeOf([{ start: 102, end: 104.5 }, { start: 99, end: 102 }]), { start: 99, end: 104.5, hasCuts: false });
});

test('range: time between two items is an internal cut', () => {
  assert.deepEqual(demoRangeOf([{ start: 97, end: 99.5 }, { start: 101.5, end: 106 }]), { start: 97, end: 106, hasCuts: true });
  assert.deepEqual(demoRangeOf([]), { start: 0, end: 0, hasCuts: false });
});

test('parts: neighbouring items of one clip share a demo, in timeline order', () => {
  const a = hl({ id: 'a' }), b = hl({ id: 'b' });
  const clipOf = (id: string) => (id === 'a' ? a : id === 'b' ? b : null);
  const parts = demoParts([item('1', 'a', 97, 100), item('2', 'a', 103, 106), item('3', 'gone', 1, 2), item('4', 'b', 97, 106), item('5', 'a', 100, 101)], clipOf);
  assert.deepEqual(parts.map((p) => [p.clip.id, p.items.map((x) => [x.start, x.end])]), [
    ['a', [[97, 100], [103, 106]]],
    ['b', [[97, 106]]],
    ['a', [[100, 101]]],
  ]);
});

test('sidecar: times move to the new demo and come back as a clip with its items', () => {
  const h = hl();
  const part = {
    clip: h,
    items: [
      { start: 97, end: 99, effects: [] },
      { start: 102, end: 106, effects: [
        { id: 'e1', type: 'xray', start: 102.5, end: 103.5, strength: 1, look: 'flash' },
        { id: 'e3', type: 'camera', mode: 'path', slot: 3, start: 104, end: 105.5, keys: [
          { id: 'k1', time: 104, origin: [1, 2, 3], angles: [0, 90, 0], fov: 90 }, { id: 'k2', time: 105.5, origin: [4, 5, 6], angles: [10, 0, 0], fov: 60 },
        ] },
        { id: 'e4', type: 'fov', start: 102, end: 103, keys: [{ id: 'k1', time: 102, fov: 90 }, { id: 'k2', time: 103, fov: 45 }] },
      ] as HighlightEffect[],
      speed: { keepLength: true, points: [
        { id: 'p1', time: 103, speed: 1, easeIn: 0.1, easeOut: 0.05 }, { id: 'p2', time: 103.2, speed: 0.5, easeIn: 0.15, easeOut: 0.1 },
      ] } },
    ],
  };
  const range = demoRangeOf(part.items);
  const s = makeSidecar(part, 'match.dem', range, 96.5);
  assert.equal(s.version, 4);
  assert.equal(s.sourceDemo, 'match.dem');
  assert.deepEqual(s.sourceRange, [97, 106]);
  assert.equal(s.hasCuts, true);
  assert.equal(s.clip.start, 0.5);
  assert.deepEqual(s.items.map((p) => [p.start, p.end]), [[0.5, 2.5], [5.5, 9.5]]);
  assert.deepEqual(s.effectsList, ['xray', 'camera', 'fov', 'speed']);
  assert.equal(part.items[1].effects[1].start, 104, 'the clip itself is not changed');
  assert.equal(part.items[1].speed!.points[0].time, 103);
  const back = readSidecar(JSON.parse(JSON.stringify(s)));
  assert.ok(back, 'reads back from JSON');
  const got = partFromSidecar(back, 0, 20);
  assert.equal(got.clip.kind, 'manual');
  assert.deepEqual(got.clip.badges, ['2K']);
  assert.deepEqual([got.clip.start, got.clip.end], [0.5, 9.5]);
  assert.deepEqual(got.clip.kills.map((k) => k.time), [3.5, 7.5]);
  assert.deepEqual(got.items.map((p) => [p.start, p.end, p.effects.map((e) => [e.type, e.start, e.end])]), [
    [0.5, 2.5, []],
    [5.5, 9.5, [['xray', 6, 7], ['camera', 7.5, 9], ['fov', 5.5, 6.5]]],
  ]);
  // the speed line moves with the item: the same speeds and handles at the new demo's times
  assert.equal(got.items[0].speed, undefined);
  assert.deepEqual(got.items[1].speed, { keepLength: true, points: [
    { id: 'p1', time: 6.5, speed: 1, easeIn: 0.1, easeOut: 0.05 }, { id: 'p2', time: 6.7, speed: 0.5, easeIn: 0.15, easeOut: 0.1 },
  ] });
  // the keys of a path and of a field of view effect move with them; places stay
  const [, path, fov] = got.items[1].effects;
  assert.ok(path.type === 'camera' && path.mode === 'path' && fov.type === 'fov');
  assert.deepEqual(path.keys!.map((k) => [k.time, k.origin, k.fov]), [[7.5, [1, 2, 3], 90], [9, [4, 5, 6], 60]]);
  assert.deepEqual(fov.keys.map((k) => [k.time, k.fov]), [[5.5, 90], [6.5, 45]]);
});

test('sidecar: one written by 1.2 gets its zoom as field of view keys and its free camera as a path', () => {
  const part = rawPart(hl());
  const s = makeSidecar(part, 'a.dem', demoRangeOf(part.items), 90);
  const old = {
    ...s, version: 2,
    items: [{ start: 7, end: 16, effects: [
      { id: 'z', type: 'zoom', start: 8, end: 12, amount: 2, x: 0.5, y: 0.5, ease: 0.5 },
      { id: 'f', type: 'camera', mode: 'free', slot: 0, start: 13, end: 15, origin: [1, 2, 3], angles: [0, 45, 0] },
    ] }],
  };
  const got = partFromSidecar(readSidecar(JSON.parse(JSON.stringify(old)))!, 0, 20);
  const [z, f] = got.items[0].effects;
  assert.ok(z.type === 'fov' && f.type === 'camera' && f.mode === 'path');
  assert.deepEqual(z.keys.map((k) => k.time), [8, 8.5, 11.5, 12]);
  assert.deepEqual([f.start, f.end, f.keys!.length, f.keys![0].origin], [13, 15, 1, [1, 2, 3]]);
});

test('sidecar: one written by 1.3 gets its speed effect as a speed line', () => {
  const part = rawPart(hl());
  const s = makeSidecar(part, 'a.dem', demoRangeOf(part.items), 90);
  const old = {
    ...s, version: 3, effectsList: ['xray', 'speed'],
    items: [{ start: 7, end: 16, effects: [
      { id: 'x', type: 'xray', start: 8, end: 9, strength: 1, look: 'steady' },
      { id: 's', type: 'speed', start: 10, end: 12, speed: 0.25, ramp: 0 },
    ] }],
  };
  const got = partFromSidecar(readSidecar(JSON.parse(JSON.stringify(old)))!, 0, 20);
  assert.deepEqual(got.items[0].effects.map((e) => e.type), ['xray']);
  assert.deepEqual(got.items[0].speed!.points.map((p) => [p.time, p.speed]), [[10, 1], [10, 0.25], [12, 0.25], [12, 1]]);
});

test('sidecar: one written by 1.x comes back with its pieces as items', () => {
  const old = {
    format: 'kill-zone-demo-studio/demo-sidecar', version: 1, sourceDemo: 'match.dem', sourceRange: [97, 106], offset: 96.5, hasCuts: true,
    highlight: {
      id: 'auto:3:5:multi:100.00', kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 5, liveRound: 4,
      kills: [{ time: 3.5, victim: 7, weapon: 'ak47', headshot: true, tags: ['headshot'] }],
      start: 0.5, end: 9.5, cuts: [2.5, 5.5], removed: [[2.7, 5.3]],
      effects: [{ id: 'e1', type: 'xray', start: 3.5, end: 6.5, strength: 1, look: 'flash' }],
    },
    effectsList: ['xray'],
  };
  const back = readSidecar(old);
  assert.ok(back);
  const got = partFromSidecar(back, 0, 20);
  assert.deepEqual(got.items.map((p) => [p.start, p.end, p.effects.length]), [[0.5, 2.5, 0], [5.5, 9.5, 1]]);
  assert.equal(got.clip.id, 'manual:import:auto:3:5:multi:100.00');
});

test('sidecar: other JSON is not taken for one', () => {
  assert.equal(readSidecar(null), null);
  assert.equal(readSidecar({ format: 'something else' }), null);
  const part = rawPart(hl());
  const s = makeSidecar(part, 'a.dem', demoRangeOf(part.items), 90);
  assert.equal(readSidecar({ ...s, clip: { ...s.clip, end: -1 } }), null);
  assert.equal(readSidecar({ ...s, version: 5 }), null);
  assert.deepEqual(partFromSidecar(readSidecar({ ...s, items: [] })!, 0, 20).items.length, 1, 'no items: the clip raw');
});

test('numbered names keep the timeline order when sorted', () => {
  assert.equal(numberedName(0, 3, 'rook round 4 3K'), '01 rook round 4 3K');
  assert.equal(numberedName(11, 12, 'x'), '12 x');
  assert.equal(numberedName(4, 120, 'x'), '005 x');
});

test('zip: stored entries with names, sizes and CRCs a reader can use', () => {
  const a = new TextEncoder().encode('HLDEMO hello');
  const b = new Uint8Array(70000).map((_, i) => i * 7);
  const z = makeZip([{ name: '01 rook round 4.dem', data: a }, { name: '02 é.studio.json', data: b }]);
  const dv = new DataView(z.buffer);
  const eocd = z.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50);
  assert.equal(dv.getUint16(eocd + 10, true), 2);
  let p = dv.getUint32(eocd + 16, true);
  const got: { name: string; data: Uint8Array }[] = [];
  for (let i = 0; i < 2; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50);
    const crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(z.subarray(p + 46, p + 46 + nlen));
    assert.equal(dv.getUint32(off, true), 0x04034b50);
    const lnlen = dv.getUint16(off + 26, true);
    const data = z.subarray(off + 30 + lnlen, off + 30 + lnlen + size);
    assert.equal(crc32(data), crc);
    got.push({ name, data });
    p += 46 + nlen;
  }
  assert.deepEqual(got.map((g) => g.name), ['01 rook round 4.dem', '02 é.studio.json']);
  assert.deepEqual([...got[0].data], [...a]);
  assert.equal(got[1].data.length, b.length);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
