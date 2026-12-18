// Tests for the effects the game's client adds on its own: pieces of broken things
// (src/render/shells.ts), explosion light on models (src/render/dlights.ts), the stored spray
// logos (src/formats/hpk.ts), the flashbang whiteout worked out from the grenades
// (src/render/flashblind.ts) and the client-made sounds (src/audio/worldsounds.ts). Run with:
//   node test/viewer.extras.test.ts
import assert from 'node:assert/strict';
import type { MapModel } from '../src/contract/modules.ts';
import type { DemoTimeline, EffectEvent, PlayerState, ShotEvent, Snapshot, Vec3 } from '../src/contract/types.ts';
import { TextureTypes } from '../src/render/bullets.ts';
import { breakPieces, BREAK_GLASS, BREAK_METAL, flyShell, shellAt } from '../src/render/shells.ts';
import { addDlightsToModel } from '../src/render/dlights.ts';
import { parseHpk } from '../src/formats/hpk.ts';
import { ShotSim } from '../src/render/shotsim.ts';
import { FlashBlind } from '../src/render/flashblind.ts';
import { screenFadeAt } from '../src/render/screenfade.ts';
import { worldSounds } from '../src/audio/worldsounds.ts';

let passed = 0;
let failed = 0;
const pending: Promise<void>[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  const done = (e?: unknown) => {
    if (e === undefined) { passed++; console.log(`ok    ${name}`); return; }
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`);
  };
  try {
    const r = fn();
    if (r) pending.push(r.then(() => done(), (e) => done(e)));
    else done();
  } catch (e) { done(e); }
}

/** A floor at z and, optionally, a wall across X between x0 and x1. */
function roomMap(z: number, wall?: { x0: number; x1: number }): MapModel {
  return {
    traceLine(a: Vec3, b: Vec3) {
      let best = 1;
      let normal: Vec3 | null = null;
      if (a[2] > z && b[2] <= z) { best = (a[2] - z) / (a[2] - b[2]); normal = [0, 0, 1]; }
      if (wall) {
        const dx = b[0] - a[0];
        const face = dx > 0 ? wall.x0 : wall.x1;
        if (dx !== 0 && (dx > 0 ? a[0] < face : a[0] > face)) {
          const t = (face - a[0]) / dx;
          if (t > 0 && t < best) { best = t; normal = [dx > 0 ? -1 : 1, 0, 0]; }
        }
      }
      if (best >= 1) return { fraction: 1, endPos: b, normal: null };
      return { fraction: best, endPos: [a[0] + (b[0] - a[0]) * best, a[1] + (b[1] - a[1]) * best, a[2] + (b[2] - a[2]) * best + (normal![2] ? 0.03 : 0)], normal };
    },
  } as unknown as MapModel;
}

// ------------------------------------------------------------------ pieces of broken things

const breakEvent = (data: Record<string, number | string>): EffectEvent => ({ time: 10, type: 'other', origin: [0, 0, 60], data: { te: 'breakmodel', model: 'models/glassgibs.mdl', ...data } });

test('a broken pane gives one piece per 12 x 12 units of its surface, see-through, and they end up on the floor', () => {
  const e = breakEvent({ sx: 66, sy: 10, sz: 66, random: 100, count: 0, life: 2.5, flags: BREAK_GLASS });
  const list = breakPieces(roomMap(0), e, 3, 4);
  assert.equal(list.length, Math.floor((66 * 10 + 10 * 66 + 66 * 66) / 432));
  for (const f of list) {
    assert.ok(f.life >= 2.5 && f.life < 3.5, `life ${f.life}`);
    assert.ok(Math.abs(f.alpha - 128 / 255) < 1e-9, 'glass is half see-through');
    assert.ok(f.body >= 0 && f.body < 4);
    const start = shellAt(f, 0)!;
    assert.ok(Math.abs(start.origin[0]) <= 33 && Math.abs(start.origin[1]) <= 5 && Math.abs(start.origin[2] - 60) <= 33, 'starts inside the pane');
    const late = shellAt(f, f.life - 0.01)!;
    assert.ok(late.origin[2] < 1, `on the floor at the end: z ${late.origin[2]}`);
  }
  assert.ok(new Set(list.map((f) => f.body)).size > 1, 'different submodels');
  assert.ok(list.some((f) => f.spin[0] === 0 && f.spin[1] === 0) && list.some((f) => f.spin[0] !== 0), 'most spin, some do not');
  assert.deepEqual(breakPieces(roomMap(0), e, 3, 4).map((f) => Array.from(f.keys)), list.map((f) => Array.from(f.keys)), 'the same every time');
});

test('a piece fades for two seconds after its life; a big crate stops at 100 pieces; a sent count wins', () => {
  const f = breakPieces(roomMap(0), breakEvent({ sx: 66, sy: 10, sz: 66, random: 100, life: 2.5, flags: BREAK_METAL }), 1, 1)[0];
  assert.equal(shellAt(f, f.life - 0.1)!.alpha, 1);
  assert.ok(Math.abs(shellAt(f, f.life + 1)!.alpha - 0.5) < 1e-9, 'half gone a second after its life');
  assert.equal(shellAt(f, f.life + 2.01), null);
  assert.equal(breakPieces(null, breakEvent({ sx: 400, sy: 400, sz: 400, random: 10, life: 1, flags: 8 }), 1, 1).length, 100);
  assert.equal(breakPieces(null, breakEvent({ sx: 400, sy: 400, sz: 400, random: 10, life: 1, flags: 8, count: 7 }), 1, 1).length, 7);
});

test('pieces fall at half the speed shells do, and every bounce is written down', () => {
  const shell = flyShell(roomMap(0), 'x', [0, 0, 100], [0, 0, 0], 0, 2.5, 1);
  const piece = flyShell(roomMap(0), 'x', [0, 0, 100], [0, 0, 0], 0, 2.5, 1, { gravity: 0.5 });
  assert.ok(shell.bounces.length >= 1 && piece.bounces.length >= 1);
  assert.ok(piece.bounces[0].t > shell.bounces[0].t * 1.3, `piece lands at ${piece.bounces[0].t}, shell at ${shell.bounces[0].t}`);
  assert.ok(shell.bounces[0].zvel > 350, `the shell hits the floor at ${shell.bounces[0].zvel} units a second`);
  for (let i = 1; i < shell.bounces.length; i++) assert.ok(shell.bounces[i].zvel < shell.bounces[i - 1].zvel, 'each bounce is slower');
});

// ------------------------------------------------------------------ explosion light on models

test('a dynamic light adds its reach to a model and pulls the light vector its way', () => {
  const light: Vec3 = [20, 20, 20];
  const vec: Vec3 = [0, 0, -20];
  const added = addDlightsToModel([{ origin: [100, 0, 0], radius: 150, color: [255, 190, 40] }], [0, 0, 0], light, vec);
  assert.equal(added, 50);
  assert.ok(Math.abs(light[0] - (20 + 50 * 255 / 256)) < 1e-9 && Math.abs(light[1] - (20 + 50 * 190 / 256)) < 1e-9, `light ${light}`);
  assert.ok(Math.abs(vec[0] + 50) < 1e-9 && vec[2] === -20, `the light now comes from +X too: ${vec}`);
  const far: Vec3 = [20, 20, 20];
  assert.equal(addDlightsToModel([{ origin: [400, 0, 0], radius: 150, color: [255, 255, 255] }], [0, 0, 0], far, [0, 0, -20]), 0);
  assert.deepEqual(far, [20, 20, 20]);
});

// ------------------------------------------------------------------ stored spray logos

test('custom.hpk: files are found by the MD5 in their directory entry', () => {
  const files = [new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([9, 8, 7])];
  const md5s = ['00112233445566778899aabbccddeeff', 'ffeeddccbbaa99887766554433221100'];
  const dir = 12 + 5 + 3;
  const bytes = new Uint8Array(dir + 4 + 2 * 144);
  const dv = new DataView(bytes.buffer);
  bytes.set([0x48, 0x50, 0x41, 0x4b]);
  dv.setInt32(4, 1, true);
  dv.setInt32(8, dir, true);
  bytes.set(files[0], 12);
  bytes.set(files[1], 17);
  dv.setInt32(dir, 2, true);
  [[12, 5], [17, 3]].forEach(([off, len], i) => {
    const o = dir + 4 + i * 144;
    for (let k = 0; k < 16; k++) bytes[o + 77 + k] = parseInt(md5s[i].slice(k * 2, k * 2 + 2), 16);
    dv.setInt32(o + 136, off, true);
    dv.setInt32(o + 140, len, true);
  });
  const hpk = parseHpk(bytes);
  assert.equal(hpk.count, 2);
  assert.deepEqual(Array.from(hpk.get(md5s[0])!), [1, 2, 3, 4, 5]);
  assert.deepEqual(Array.from(hpk.get(md5s[1].toUpperCase())!), [9, 8, 7]);
  assert.equal(hpk.get('0'.repeat(32)), null);
  assert.throws(() => parseHpk(new Uint8Array(20)));
});

// ------------------------------------------------------------------ flashbang whiteout from the grenades

const player = (slot: number, origin: Vec3, yaw: number, more: Partial<PlayerState> = {}): PlayerState =>
  ({ slot, origin, viewAngles: [0, yaw, 0], velocity: [0, 0, 0], present: true, alive: true, ducking: false, ...more } as PlayerState);

function fakeTimeline(players: PlayerState[], effects: EffectEvent[], shots: ShotEvent[] = []): DemoTimeline {
  return {
    info: { maxClients: 32, recorderSlot: 0 },
    effects, shots, sounds: [], screenFades: [],
    sample: () => ({ players, entities: [] } as unknown as Snapshot),
    playerAt: (slot: number) => players.find((p) => p.slot === slot) ?? null,
  } as unknown as DemoTimeline;
}

const flash = (time: number, origin: Vec3): EffectEvent => ({ time, type: 'flashbang', origin });
const blind = (players: PlayerState[], effects: EffectEvent[], map: MapModel) =>
  new FlashBlind(new ShotSim(fakeTimeline(players, effects), map, new TextureTypes(null)));

test('a flashbang in front blinds fully and for longer than one behind; strength falls with distance', () => {
  // grenade 300 units along +X: player 1 looks at it, player 2 looks away, player 3 is over 1200 units off
  const b = blind([player(1, [0, 0, 36], 0), player(2, [0, 100, 36], 180), player(3, [-900, 300, 36], 0)], [flash(50, [300, 0, 36])], roomMap(0));
  const [front] = b.fades(1), [back] = b.fades(2), [far] = b.fades(3);
  const dmg = 4 - (300 - 16) * 4 / 1500;   // the distance ends at the player's box
  assert.equal(front.color[3], 255);
  assert.ok(Math.abs(front.duration - dmg * 3) < 0.05 && Math.abs(front.hold - dmg / 1.5) < 0.02, `front ${front.duration} / ${front.hold}`);
  assert.equal(back.color[3], 200);
  assert.ok(back.duration < front.duration * 0.62 && back.hold < front.hold * 0.5, 'looking away: shorter');
  assert.ok(far.duration < front.duration * 0.3, `over 1200 units away: ${far.duration}`);
  assert.equal(screenFadeAt(b.fades(1), 50.5)!.strength, 1, 'white while it holds');
  assert.equal(screenFadeAt(b.fades(1), 50 + front.hold + front.duration + 0.1), null);
});

test('a wall, a dead player or more than 1500 units: no whiteout; another player in the way blocks it', () => {
  const wall = roomMap(0, { x0: 100, x1: 110 });
  assert.equal(blind([player(1, [0, 0, 36], 0)], [flash(50, [300, 0, 36])], wall).fades(1).length, 0, 'behind a wall');
  assert.equal(blind([player(1, [0, 0, 36], 0, { alive: false })], [flash(50, [300, 0, 36])], roomMap(0)).fades(1).length, 0, 'dead');
  assert.equal(blind([player(1, [0, 0, 36], 0)], [flash(50, [1600, 0, 36])], roomMap(0)).fades(1).length, 0, 'too far');
  const two = blind([player(1, [0, 0, 36], 0), player(2, [150, 0, 36], 0)], [flash(50, [300, 0, 36])], roomMap(0));
  assert.equal(two.fades(1).length, 0, 'player 2 stands between');
  assert.equal(two.fades(2).length, 1);
});

test('a second flashbang while still blind adds the hold that was left and keeps the longer clearing time', () => {
  const b = blind([player(1, [0, 0, 36], 0)], [flash(50, [200, 0, 36]), flash(50.5, [1000, 0, 36])], roomMap(0));
  const [first, second] = b.fades(1);
  const alone = blind([player(1, [0, 0, 36], 0)], [flash(50.5, [1000, 0, 36])], roomMap(0)).fades(1)[0];
  assert.ok(Math.abs(second.hold - (alone.hold + first.hold - 0.5)) < 1e-6, `hold ${second.hold}`);
  assert.equal(second.duration, first.duration);
});

// ------------------------------------------------------------------ client-made sounds

test('an explosion bangs once for its two fireballs; shells clink where they land; a breaking grate rattles', async () => {
  const shots: ShotEvent[] = Array.from({ length: 40 }, (_, i) => ({ time: 20 + i * 0.1, slot: 1, weapon: 'ak47', origin: [0, 0, 36], angles: [0, 0, 0] } as ShotEvent));
  const effects: EffectEvent[] = [
    { time: 5, type: 'explosion', origin: [10, 0, 20], data: { sprite: 'sprites/fexplo.spr', flags: 0 } },
    { time: 5, type: 'explosion', origin: [30, 0, 30], data: { sprite: 'sprites/eexplo.spr', flags: 0 } },
    { time: 8, type: 'explosion', origin: [0, 0, 0], data: { sprite: 'sprites/fexplo.spr', flags: 4 } },
    { time: 30, type: 'other', origin: [0, 0, 60], data: { te: 'breakmodel', model: 'models/metalplategibs.mdl', sx: 130, sy: 66, sz: 66, random: 100, count: 0, life: 2.5, flags: BREAK_METAL } },
  ];
  const tl = fakeTimeline([player(1, [0, 0, 36], 0)], effects, shots);
  const list = await worldSounds(tl, roomMap(0, { x0: 500, x1: 600 }), new TextureTypes('M WALL1'));
  const of = (re: RegExp) => list.filter((s) => re.test(s.sample));
  assert.equal(of(/^weapons\/explode[345]\.wav$/).length, 1, 'one bang, none for the silent explosion');
  assert.equal(of(/explode/)[0].attenuation, 0.3);
  const clinks = of(/^player\/pl_shell[123]\.wav$/);
  assert.ok(clinks.length >= 40, `${clinks.length} shell sounds for 40 shots`);
  for (const s of clinks) assert.ok(s.origin![2] < 1 && s.time > 20.2 && s.volume > 0 && s.volume <= 0.8, `clink at z ${s.origin![2]}, volume ${s.volume}`);
  // every bullet lands on the wall at x = 500: the material's sound each time, a ricochet about every second time
  const thuds = of(/^player\/pl_step[12]\.wav$/);
  assert.equal(thuds.length, 40);
  assert.ok(thuds.every((s) => Math.abs(s.origin![0] - 500) < 1 && s.volume === 0.9 && s.pitch >= 96 && s.pitch <= 111));
  const rics = of(/^weapons\/ric/);
  assert.ok(rics.length > 10 && rics.length < 30, `${rics.length} ricochets for 40 bullets`);
  assert.ok(of(/^debris\/metal[1-6]\.wav$/).length >= 1, 'pieces of the grate make metal sounds');
  assert.ok(list.every((s) => s.source === 'world' && s.entity === 0 && !s.local && !s.global));
  const again = await worldSounds(tl, roomMap(0, { x0: 500, x1: 600 }), new TextureTypes('M WALL1'));
  assert.deepEqual(again, list, 'the same every time');
});

await Promise.all(pending);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
