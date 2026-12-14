// The blood of a hit (src/render/blood.ts): the engine's counts, speeds, sizes, colours, and what
// a drop does when it meets the world.
import assert from 'node:assert/strict';
import type { Vec3 } from '../src/contract/types.ts';
import { bloodColours, bloodDrops, dropAt, dropCount, sprayScale } from '../src/render/blood.ts';
import type { BloodTracer } from '../src/render/blood.ts';

let checks = 0;
const ok = (cond: unknown, what: string): void => { assert.ok(cond, what); checks++; };

/** A floor at z = 0 and, when asked for, a wall at x = wallX facing the origin. */
function room(wallX: number | null): BloodTracer {
  return {
    traceLine(a: Vec3, b: Vec3) {
      let best = 1;
      let normal: Vec3 | null = null;
      if (a[2] > 0 && b[2] <= 0) { const f = a[2] / (a[2] - b[2]); if (f < best) { best = f; normal = [0, 0, 1]; } }
      if (wallX !== null && a[0] < wallX && b[0] >= wallX) { const f = (wallX - a[0]) / (b[0] - a[0]); if (f < best) { best = f; normal = [-1, 0, 0]; } }
      return { fraction: best, endPos: [a[0] + (b[0] - a[0]) * best, a[1] + (b[1] - a[1]) * best, a[2] + (b[2] - a[2]) * best], normal };
    },
  };
}

const origin: Vec3 = [0, 0, 40];

// how many, how fast, how large, how long
for (const size of [3, 8, 16]) {
  let lo = Infinity, hi = -Infinity;
  for (let id = 1; id <= 400; id++) {
    const n = dropCount(size, id);
    lo = Math.min(lo, n); hi = Math.max(hi, n);
    const drops = bloodDrops(id, origin, size, 9, null);
    assert.equal(drops.length, n);
    for (const d of drops) {
      assert.ok(d.v0[0] >= -96 && d.v0[0] <= 95 && d.v0[1] >= -96 && d.v0[1] <= 95, 'sideways speed');
      assert.ok(d.v0[2] >= -32 && d.v0[2] <= 95, 'upward speed');
      assert.ok(d.scale >= size / 25 - 1e-9 && d.scale <= size / 15 + 1e-9, 'size of a drop');
      assert.ok(d.die >= 1 && d.die <= 2, 'life');
      assert.ok(Number.isInteger(d.frame) && d.frame >= 1 && d.frame <= 8, 'picture');
      assert.deepEqual(d.p0, origin);
    }
    const s = sprayScale(size, id);
    assert.ok(s >= size / 35 - 1e-9 && s <= size / 25 + 1e-9, 'size of the spray');
  }
  ok(lo === size + 2 && hi === size + 16, `a size ${size} hit throws ${size + 2} to ${size + 16} drops`);
}

// colours: one roll of 1 to 3, the drops one palette entry under the spray
{
  const seen = new Set<number>();
  for (let id = 1; id <= 200; id++) {
    const c = bloodColours(247, id);
    assert.equal(c.drops, c.spray - 1);
    seen.add(c.spray);
  }
  ok(seen.size === 3 && seen.has(248) && seen.has(249) && seen.has(250), 'the spray takes the sent colour plus 1 to 3');
}

// the same hit gives the same drops
ok(JSON.stringify(bloodDrops(77, origin, 6, 9, room(null))) === JSON.stringify(bloodDrops(77, origin, 6, 9, room(null))), 'a hit throws the same drops every time');

// in the open a drop follows its arc, falling at half gravity
{
  const d = bloodDrops(5, origin, 6, 9, null)[0];
  const p = dropAt(d, 0.2)!;
  ok(Math.abs(p[2] - (40 + d.v0[2] * 0.2 - 200 * 0.04)) < 1e-9 && Math.abs(p[0] - d.v0[0] * 0.2) < 1e-9, 'a drop flies its arc at half gravity');
  ok(dropAt(d, d.die) === null && dropAt(d, d.die - 0.001) !== null, 'a drop is gone when its life is over');
}

// on a floor it stays where it lands
{
  let landed = 0;
  for (let id = 1; id <= 40; id++) {
    for (const d of bloodDrops(id, origin, 6, 9, room(null))) {
      if (d.hit === Infinity) continue;
      landed++;
      assert.ok(!d.falls, 'a floor does not make a drop fall on');
      assert.ok(Math.abs(d.at[2]) < 1e-6, 'it lies on the floor');
      const a = dropAt(d, Math.min(d.die - 0.001, d.hit + 0.3));
      if (a) assert.deepEqual(a, d.at);
    }
  }
  ok(landed > 100, 'drops land on the floor and stay');
}

// at a wall it loses its speed and drops straight down to the floor
{
  let walls = 0;
  for (let id = 1; id <= 60; id++) {
    for (const d of bloodDrops(id, origin, 6, 9, room(12))) {
      if (!d.falls) continue;
      walls++;
      assert.ok(Math.abs(d.at[0] - 11.75) < 1e-6, 'it stops just off the wall');
      const mid = (d.hit + Math.min(d.land, d.die)) / 2;
      const p = dropAt(d, mid);
      if (p) {
        assert.ok(Math.abs(p[0] - d.at[0]) < 1e-9 && Math.abs(p[1] - d.at[1]) < 1e-9, 'it falls straight down');
        assert.ok(p[2] <= d.at[2] + 1e-9);
      }
      if (d.land < d.die) assert.ok(Math.abs(d.rest[2]) < 1e-6, 'it ends on the floor');
    }
  }
  ok(walls > 50, 'drops that reach a wall fall down along it');
}

console.log(`blood: ${checks} checks passed`);
