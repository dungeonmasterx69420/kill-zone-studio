// Tests for what a shot's bullets do (src/render/bullets.ts), shell flights (src/render/shells.ts)
// and the map's face lookups for bullets and decals (src/render/map/surfaces.ts). Run with:
//   node test/viewer.bullets.test.ts            made-up walls only
//   node test/viewer.bullets.test.ts --maps     also the installed game's de_dust2.bsp
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import type { MapModel } from '../src/contract/modules.ts';
import type { Vec3 } from '../src/contract/types.ts';
import { fireBullets, TextureTypes, WEAPON_SHOTS } from '../src/render/bullets.ts';
import type { BulletTrace, BulletWorld } from '../src/render/bullets.ts';
import { flyShell, shellAt } from '../src/render/shells.ts';
import { screenFadeAt } from '../src/render/screenfade.ts';
import { parseBsp } from '../src/formats/bsp.ts';
import { WorldTracer } from '../src/render/map/trace.ts';
import { SurfaceQueries } from '../src/render/map/surfaces.ts';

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

// ------------------------------------------------------------------ made-up world: walls across the X axis

interface Slab { x0: number; x1: number; tex: string }

/** Walls as slabs of X. A trace that starts inside a wall leaves it and stops at the next one, as the engine's does. */
function slabWorld(slabs: Slab[], opts: { playerAt?: number; types?: Record<string, string> } = {}): BulletWorld {
  const trace = (a: Vec3, b: Vec3): BulletTrace | null => {
    const dx = b[0] - a[0];
    if (!dx) return null;
    let best: { t: number; tex: string; player: boolean } | null = null;
    for (const s of slabs) {
      const face = dx > 0 ? s.x0 : s.x1;
      if (dx > 0 ? a[0] >= face : a[0] <= face) continue;
      const t = (face - a[0]) / dx;
      if (t > 0 && t <= 1 && (!best || t < best.t)) best = { t, tex: s.tex, player: false };
    }
    if (opts.playerAt !== undefined && dx > 0 && a[0] < opts.playerAt) {
      const t = (opts.playerAt - a[0]) / dx;
      if (t <= 1 && (!best || t < best.t)) best = { t, tex: '', player: true };
    }
    if (!best) return null;
    const t = best.t;
    return {
      fraction: t, endPos: [a[0] + dx * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], normal: [dx > 0 ? -1 : 1, 0, 0],
      kind: best.player ? 'player' : 'world', model: 0, ent: best.player ? 7 : 0, texture: best.tex, renderMode: 0, classname: best.player ? 'player' : 'worldspawn',
    };
  };
  return {
    trace,
    solid: (p) => slabs.some((s) => p[0] > s.x0 && p[0] < s.x1),
    textureType: (name) => opts.types?.[name] ?? 'C',
  };
}

const THIN_AND_BACK: Slab[] = [{ x0: 100, x1: 108, tex: 'wall1' }, { x0: 300, x1: 1e9, tex: 'wall2' }];
const EYE: Vec3 = [0, 0, 0];
const xs = (path: { impacts: { pos: Vec3; exit: boolean }[] }) => path.impacts.map((i) => `${Math.round(i.pos[0])}${i.exit ? 'x' : ''}`).join(' ');

test('a rifle bullet goes through a thin wall: hole in front, hole behind, hole in the next wall', () => {
  const [path] = fireBullets(slabWorld(THIN_AND_BACK), 'ak47', EYE, [0, 0, 0], undefined, undefined, 1);
  assert.equal(xs(path), '100 108x 300');
  assert.deepEqual(path.end.map(Math.round), [100, 0, 0], 'the tracer ends at the first wall');
});

test('a pistol bullet with one penetration stops at the first wall', () => {
  const [path] = fireBullets(slabWorld(THIN_AND_BACK), 'usp', EYE, [0, 0, 0], undefined, undefined, 1);
  assert.equal(xs(path), '100');
});

test('a wall thicker than the bullet reaches gets no exit hole, and the bullet still comes out the far side', () => {
  const [path] = fireBullets(slabWorld([{ x0: 100, x1: 200, tex: 'wall1' }, { x0: 300, x1: 1e9, tex: 'wall2' }]), 'ak47', EYE, [0, 0, 0], undefined, undefined, 1);
  assert.equal(xs(path), '100 300');
});

test('metal takes more of the bullet than wood: no exit hole behind 8 units of metal', () => {
  const metal = fireBullets(slabWorld(THIN_AND_BACK, { types: { wall1: 'M' } }), 'ak47', EYE, [0, 0, 0], undefined, undefined, 1)[0];
  const wood = fireBullets(slabWorld(THIN_AND_BACK, { types: { wall1: 'W' } }), 'ak47', EYE, [0, 0, 0], undefined, undefined, 1)[0];
  assert.equal(xs(metal), '100 300');
  assert.equal(xs(wood), '100 108x 300');
  assert.deepEqual(wood.impacts[0].puff, [75, 42, 15]);
  assert.equal(wood.impacts[0].sparks, false);
  assert.equal(metal.impacts[0].sparks, true);
});

test('a player in the way uses up a penetration and leaves no hole', () => {
  const [path] = fireBullets(slabWorld(THIN_AND_BACK, { playerAt: 50 }), 'ak47', EYE, [0, 0, 0], undefined, undefined, 1);
  assert.equal(xs(path), '100');
  assert.deepEqual(path.end.map(Math.round), [50, 0, 0], 'the tracer ends at the player');
  const [pistol] = fireBullets(slabWorld(THIN_AND_BACK, { playerAt: 50 }), 'usp', EYE, [0, 0, 0], undefined, undefined, 1);
  assert.equal(xs(pistol), '', 'one penetration: the bullet stops in the player');
});

test('the sky takes no hole', () => {
  const [path] = fireBullets(slabWorld([{ x0: 100, x1: 1e9, tex: 'sky' }]), 'ak47', EYE, [0, 0, 0], undefined, undefined, 1);
  assert.equal(path.impacts.length, 0);
});

test('spread moves the bullet along the shooter\'s right and up, punch tilts it', () => {
  const far: Slab[] = [{ x0: 1000, x1: 1e9, tex: 'w' }];
  const right = fireBullets(slabWorld(far), 'ak47', EYE, [0, 0, 0], undefined, [0.1, 0], 1)[0].impacts[0].pos;
  assert.ok(Math.abs(right[1] + 100) < 0.5 && Math.abs(right[2]) < 0.5, `right of yaw 0 is -Y: ${right}`);
  const up = fireBullets(slabWorld(far), 'ak47', EYE, [0, 0, 0], undefined, [0, 0.1], 1)[0].impacts[0].pos;
  assert.ok(Math.abs(up[2] - 100) < 0.5, `up: ${up}`);
  const punched = fireBullets(slabWorld(far), 'ak47', EYE, [0, 0, 0], [-10, 0], undefined, 1)[0].impacts[0].pos;
  assert.ok(Math.abs(punched[2] - 1000 * Math.tan((10 * Math.PI) / 180)) < 1, `punch pitch -10 looks up: ${punched}`);
});

test('shotguns fire their pellets inside the cone, the same way every time', () => {
  const far: Slab[] = [{ x0: 1000, x1: 1e9, tex: 'w' }];
  const a = fireBullets(slabWorld(far), 'm3', EYE, [0, 0, 0], undefined, [0, 0], 42);
  const b = fireBullets(slabWorld(far), 'm3', EYE, [0, 0, 0], undefined, [0, 0], 42);
  const c = fireBullets(slabWorld(far), 'm3', EYE, [0, 0, 0], undefined, [0, 0], 43);
  assert.equal(a.length, 9);
  assert.equal(fireBullets(slabWorld(far), 'xm1014', EYE, [0, 0, 0], undefined, undefined, 1).length, 6);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.map((p) => p.end), c.map((p) => p.end));
  for (const p of a) {
    const hit = p.impacts[0].pos;
    assert.ok(Math.hypot(hit[1], hit[2]) <= 1000 * WEAPON_SHOTS.m3.cone + 0.5, `pellet at ${hit}`);
  }
  assert.ok(new Set(a.map((p) => p.end.map((v) => v.toFixed(2)).join())).size > 5, 'the pellets differ');
});

test('the knife and unknown weapons fire nothing', () => {
  assert.equal(fireBullets(slabWorld(THIN_AND_BACK), 'knife', EYE, [0, 0, 0], undefined, undefined, 1).length, 0);
});

test('materials.txt lookup: prefixes dropped, 12 characters, case ignored, concrete when unlisted', () => {
  const t = new TextureTypes('// comment\nM METALWALL\nW   woodcrate_long_name_here\n\nY glass01\r\nM metalwall_second\n');
  assert.equal(t.type('metalwall'), 'M');
  assert.equal(t.type('-0metalwall'), 'M');
  assert.equal(t.type('{glass01'), 'Y');
  assert.equal(t.type('+0~glass01'), 'Y');
  assert.equal(t.type('woodcrate_lo'), 'W');
  assert.equal(t.type('woodcrate_long_other'), 'W');
  assert.equal(t.type('sandwlldoor'), 'C');
  assert.equal(new TextureTypes(null).type('anything'), 'C');
});

// ------------------------------------------------------------------ shells

const floorMap = (z: number): MapModel => ({
  traceLine(a: Vec3, b: Vec3) {
    if (a[2] > z && b[2] <= z) {
      const f = (a[2] - z) / (a[2] - b[2]);
      return { fraction: f, endPos: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z + 0.03], normal: [0, 0, 1] };
    }
    return { fraction: 1, endPos: b, normal: null };
  },
} as unknown as MapModel);

test('a shell rises, falls, bounces and comes to rest on the floor before its life is over', () => {
  const f = flyShell(floorMap(0), 'models/rshell.mdl', [0, 0, 40], [60, 0, 120], 90, 2.5, 5);
  assert.ok(f.rest < 2.5, `rest at ${f.rest}`);
  const top = Math.max(...Array.from({ length: f.keys.length / 4 }, (_, i) => f.keys[i * 4 + 3]));
  assert.ok(top > 44 && top < 52, `top of the arc ${top}`);
  const lying = shellAt(f, 2.4)!;
  assert.ok(Math.abs(lying.origin[2]) < 0.5, `lies on the floor: z ${lying.origin[2]}`);
  assert.equal(lying.angles[0], 0);
  assert.equal(lying.angles[2], 0);
  assert.ok(lying.origin[0] > 20, 'it moved away from the gun');
  const flying = shellAt(f, 0.1)!;
  assert.ok(flying.origin[2] > 40 && flying.angles[0] !== 0, 'in the air it spins');
  assert.equal(shellAt(f, 2.5), null);
  assert.equal(shellAt(f, -0.1), null);
  assert.deepEqual(flyShell(floorMap(0), 'models/rshell.mdl', [0, 0, 40], [60, 0, 120], 90, 2.5, 5).keys, f.keys, 'the same every time');
});

test('without a map a shell just falls for its life', () => {
  const f = flyShell(null, 'models/pshell.mdl', [0, 0, 0], [0, 0, 0], 0, 1, 1);
  assert.equal(f.rest, Infinity);
  assert.ok(shellAt(f, 0.9)!.origin[2] < -250);
});

// ------------------------------------------------------------------ screen fade

test('a flashbang fade holds its white, then clears over its duration; a later message replaces it', () => {
  const flash = { time: 10, duration: 4, hold: 1, flags: 0, color: [255, 255, 255, 200] as [number, number, number, number] };
  assert.equal(screenFadeAt([flash], 9.9), null);
  assert.ok(Math.abs(screenFadeAt([flash], 10.5)!.strength - 200 / 255) < 1e-9, 'held at full strength');
  assert.ok(Math.abs(screenFadeAt([flash], 13)!.strength - 100 / 255) < 1e-9, 'half way through the clearing');
  assert.equal(screenFadeAt([flash], 15.01), null);
  assert.deepEqual(screenFadeAt([flash], 11)!.color, [1, 1, 1]);
  const reset = { time: 12, duration: 1 / 1024, hold: 0, flags: 0, color: [0, 0, 0, 0] as [number, number, number, number] };
  assert.equal(screenFadeAt([flash, reset], 12.5), null, 'the empty fade the game sends at a respawn clears it');
});

test('a fade out goes from clear to the colour and stays for its hold', () => {
  const black = { time: 0, duration: 2, hold: 3, flags: 1, color: [0, 0, 0, 255] as [number, number, number, number] };
  assert.ok(Math.abs(screenFadeAt([black], 1)!.strength - 0.5) < 1e-9);
  assert.equal(screenFadeAt([black], 4)!.strength, 1);
  assert.equal(screenFadeAt([black], 5.1), null);
  const stay = { ...black, flags: 1 | 4 };
  assert.equal(screenFadeAt([stay], 100)!.strength, 1, 'stay-out keeps the colour');
  assert.equal(screenFadeAt([{ ...black, flags: 2 }], 0.5)!.modulate, true);
});

// ------------------------------------------------------------------ the real map

if (process.argv.includes('--maps')) {
  const file = ['C:/Program Files (x86)/Steam/steamapps/common/Half-Life/cstrike/maps/de_dust2.bsp', 'C:/Program Files/Steam/steamapps/common/Half-Life/cstrike/maps/de_dust2.bsp'].find((f) => existsSync(f));
  if (file) {
    const bsp = parseBsp(new Uint8Array(readFileSync(file)));
    const tracer = new WorldTracer(bsp);
    const surf = new SurfaceQueries(bsp, (f) => {
      const name = bsp.textures[bsp.texinfoMiptex[bsp.faceTexinfo[f]]]?.name ?? '';
      return name.startsWith('sky') ? 'sky' : name.startsWith('!') || name === 'aaatrigger' ? 'none' : 'solid';
    });
    // T spawn area looking around: every wall hit has a texture and takes a 16 x 16 decal
    const eye: Vec3 = [-1362, 2114, 53];
    let hits = 0, decals = 0;
    test('de_dust2: bullets from the B doors find a texture and a place for their hole', () => {
      for (let yaw = 0; yaw < 360; yaw += 7) {
        const r = (yaw * Math.PI) / 180;
        const dir: Vec3 = [Math.cos(r), Math.sin(r), -0.05];
        const end: Vec3 = [eye[0] + dir[0] * 4096, eye[1] + dir[1] * 4096, eye[2] + dir[2] * 4096];
        const tr = tracer.trace(eye, end);
        if (tr.fraction >= 1 || !tr.normal) continue;
        hits++;
        const p = tr.endPos;
        const face = surf.faceAt(0, [p[0] - dir[0] * 4, p[1] - dir[1] * 4, p[2] - dir[2] * 4], [p[0] + dir[0] * 4, p[1] + dir[1] * 4, p[2] + dir[2] * 4]);
        assert.ok(face >= 0, `yaw ${yaw}: a face at ${p.map(Math.round)}`);
        const name = surf.textureName(face);
        assert.ok(name.length > 0, `yaw ${yaw}: texture name`);
        if (name.startsWith('sky')) continue;
        const polys = surf.decalPolys(0, p, 16, 16, tr.normal);
        assert.ok(polys.length >= 1, `yaw ${yaw}: decal on ${name} at ${p.map(Math.round)}`);
        // the wall that was hit carries it (a neighbouring face at an angle may get a part too, as in the game)
        assert.ok(polys.some((poly) => {
          for (let k = 0; k < poly.length; k += 5) {
            const off = (poly[k] - p[0]) * tr.normal![0] + (poly[k + 1] - p[1]) * tr.normal![1] + (poly[k + 2] - p[2]) * tr.normal![2];
            if (Math.abs(off) > 0.5) return false;
          }
          return true;
        }), `yaw ${yaw}: no part of the decal lies on the wall that was hit`);
        decals++;
        for (const poly of polys) {
          assert.ok(poly.length >= 15 && poly.length % 5 === 0);
          for (let k = 0; k < poly.length; k += 5) {
            assert.ok(poly[k + 3] >= -1e-4 && poly[k + 3] <= 1.0001 && poly[k + 4] >= -1e-4 && poly[k + 4] <= 1.0001, `yaw ${yaw}: uv ${poly[k + 3]}, ${poly[k + 4]}`);
            assert.ok(Math.hypot(poly[k] - p[0], poly[k + 1] - p[1], poly[k + 2] - p[2]) < 32, `yaw ${yaw}: decal corner far from the hit`);
          }
        }
      }
      assert.ok(hits > 40 && decals > 30, `${hits} hits, ${decals} decals`);
    });
    test('de_dust2: a decal in mid-air lands on nothing', () => {
      assert.equal(surf.decalPolys(0, [eye[0], eye[1], eye[2] + 20], 48, 48, null).length, 0);
    });
  } else console.log('skip  de_dust2.bsp not found');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
