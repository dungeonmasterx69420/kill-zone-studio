// Entity keyframes grouped per life (groupKeysByLife in src/demo/parser.ts): two entities moving in
// the same frames must not read each other's keys.  node test/entity-keys.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupKeysByLife, type EntRaw } from '../src/demo/parser.ts';

function ents(kLife: number[], z: number[]): EntRaw {
  const n = kLife.length;
  const lives = Math.max(...kLife) + 1;
  const keyN = new Uint32Array(lives), key0 = new Uint32Array(lives);
  for (let k = n - 1; k >= 0; k--) { keyN[kLife[k]]++; key0[kLife[k]] = k; }
  const f32 = () => new Float32Array(n);
  const koz = Float32Array.from(z);
  const kColor = new Uint8Array(n * 3);
  for (let k = 0; k < n; k++) kColor[k * 3] = z[k];
  return {
    lifeIndex: new Uint16Array(lives), lifeStart: new Uint32Array(lives), lifeEnd: new Uint32Array(lives),
    lifeKey0: key0, lifeKeyN: keyN, lifeCustom: new Uint8Array(lives),
    kFrame: Uint32Array.from(kLife.map((_, k) => k)), kox: f32(), koy: f32(), koz, kax: f32(), kay: f32(), kaz: f32(),
    kModel: new Uint16Array(n), kSeq: new Uint16Array(n), kFrameNo: f32(), kFramerate: f32(), kAnimtime: f32(),
    kSkin: new Int16Array(n), kBody: new Int16Array(n), kScale: f32(), kEffects: new Int32Array(n),
    kRmode: new Uint8Array(n), kRamt: new Uint8Array(n), kRfx: new Uint8Array(n), kColor,
    kMovetype: new Uint8Array(n), kOwner: new Uint16Array(n), kAiment: new Uint16Array(n),
  };
}

test('two guns falling in the same frames keep their own keys', () => {
  // life 0 falls 30 -> 10, life 1 falls 50 -> 40, keys interleaved as they arrive
  const kLife = [0, 1, 0, 1, 0, 1];
  const e = groupKeysByLife(Uint32Array.from(kLife), ents(kLife, [30, 50, 20, 45, 10, 40]));
  const run = (l: number) => Array.from(e.koz.subarray(e.lifeKey0[l], e.lifeKey0[l] + e.lifeKeyN[l]));
  assert.deepEqual(run(0), [30, 20, 10]);
  assert.deepEqual(run(1), [50, 45, 40]);
  assert.deepEqual(Array.from(e.kFrame.subarray(e.lifeKey0[1], e.lifeKey0[1] + 3)), [1, 3, 5], 'frames move with their keys');
  assert.deepEqual([e.kColor[e.lifeKey0[1] * 3], e.kColor[(e.lifeKey0[1] + 2) * 3]], [50, 40], 'colour triples move too');
});

test('keys already grouped are returned as they are', () => {
  const kLife = [0, 0, 1, 1];
  const raw = ents(kLife, [1, 2, 3, 4]);
  assert.equal(groupKeysByLife(Uint32Array.from(kLife), raw), raw);
});
