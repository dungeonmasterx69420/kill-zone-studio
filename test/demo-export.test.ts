// Demo file export helpers (src/highlights/demoexport.ts, src/clips/zip.ts): range of a highlight,
// the .studio.json sidecar and the zip.   node test/demo-export.test.ts
import assert from 'node:assert/strict';
import { demoRangeOf, highlightFromSidecar, makeSidecar, numberedName, readSidecar } from '../src/highlights/demoexport.ts';
import { crc32, makeZip } from '../src/clips/zip.ts';
import type { Highlight } from '../src/highlights/types.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`); }
}

function hl(over: Partial<Highlight> = {}): Highlight {
  return {
    id: 'auto:3:5:multi:100.00', kind: 'multi', badges: ['2K'], slot: 3, playerName: 'rook', round: 5, liveRound: 4,
    kills: [{ time: 100, victim: 7, weapon: 'ak47', headshot: true, tags: ['headshot'] }, { time: 104, victim: 8, weapon: 'ak47', headshot: false, tags: [] }],
    autoStart: 97, autoEnd: 106, start: 97, end: 106, cuts: [], removed: [], effects: [], coverage: 1, ...over,
  };
}

test('range: a plain clip is its trimmed range, without cuts', () => {
  assert.deepEqual(demoRangeOf(hl()), { start: 97, end: 106, hasCuts: false });
});

test('range: deleted pieces at the edges shorten it, a split without a deletion is no cut', () => {
  const h = hl({ cuts: [99, 102, 104.5], removed: [[97, 99], [104.5, 106]] });
  assert.deepEqual(demoRangeOf(h), { start: 99, end: 104.5, hasCuts: false });
});

test('range: a deleted piece in the middle is an internal cut', () => {
  const h = hl({ cuts: [99, 102, 104.5], removed: [[99.5, 101.5]] });
  assert.deepEqual(demoRangeOf(h), { start: 97, end: 106, hasCuts: true });
});

test('sidecar: times move to the new demo and come back as a highlight', () => {
  const h = hl({
    cuts: [99, 102], removed: [[99.2, 101.8]],
    effects: [{ id: 'e1', type: 'xray', start: 100, end: 101, strength: 1, look: 'flash' }, { id: 'e2', type: 'speed', start: 103, end: 104, speed: 0.5, ramp: 0.2 }],
  });
  const range = demoRangeOf(h);
  const s = makeSidecar(h, 'match.dem', range, 96.5);
  assert.equal(s.sourceDemo, 'match.dem');
  assert.deepEqual(s.sourceRange, [97, 106]);
  assert.equal(s.highlight.start, 0.5);
  assert.deepEqual(s.highlight.cuts, [2.5, 5.5]);
  assert.deepEqual(s.effectsList, ['xray', 'speed']);
  const back = readSidecar(JSON.parse(JSON.stringify(s)));
  assert.ok(back, 'reads back from JSON');
  const h2 = highlightFromSidecar(back, 0, 20);
  assert.equal(h2.kind, 'manual');
  assert.deepEqual(h2.badges, ['2K']);
  assert.equal(h2.start, 0.5);
  assert.equal(h2.end, 9.5);
  assert.deepEqual(h2.removed, [[2.7, 5.3]]);
  assert.deepEqual(h2.effects.map((e) => [e.type, e.start, e.end]), [['xray', 3.5, 4.5], ['speed', 6.5, 7.5]]);
  assert.deepEqual(h2.kills.map((k) => k.time), [3.5, 7.5]);
});

test('sidecar: other JSON is not taken for one', () => {
  assert.equal(readSidecar(null), null);
  assert.equal(readSidecar({ format: 'something else' }), null);
  const s = makeSidecar(hl(), 'a.dem', demoRangeOf(hl()), 90);
  assert.equal(readSidecar({ ...s, highlight: { ...s.highlight, end: -1 } }), null);
});

test('numbered names keep the stitch order when sorted', () => {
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
