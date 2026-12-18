// Grenades the demo stream left out (more than 256 entities), rebuilt from their sounds and the
// thrower's throw animation (src/demo/lostgrenades.ts). Run with:
//   node test/lostgrenades.test.ts
import assert from 'node:assert/strict';
import type { SoundEvent, Vec3 } from '../src/contract/types.ts';
import { findLostGrenades, lostGrenadeAt, type LostGrenadeInput } from '../src/demo/lostgrenades.ts';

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

const snd = (time: number, entity: number, sample: string, origin: Vec3): SoundEvent => ({
  time, entity, channel: 1, sample, volume: 1, attenuation: 1, pitch: 100, origin, stop: false, local: false,
});

// The flash of the anubis HLTV demo: thrown at 557.76 by slot 10, rolls, goes off at 559.46.
const sounds: SoundEvent[] = [
  snd(558.51, 482, 'weapons/grenade_hit3.wav', [140, -573, 124]),
  snd(558.68, 482, 'weapons/grenade_hit1.wav', [154, -633, 124]),
  snd(558.74, 482, 'weapons/grenade_hit1.wav', [158, -647, 124]),
  snd(559.46, 482, 'weapons/flashbang-1.wav', [159, -649, 130]),
];
const base = (over: Partial<LostGrenadeInput> = {}): LostGrenadeInput => ({
  sounds, effects: [], maxClients: 13, models: ['', 'models/w_flashbang.mdl'],
  inStream: () => false,
  animEvents: (slot) => slot === 10
    ? [{ time: 557.2, sequence: 56, weaponModel: 'models/p_flashbang.mdl' }, { time: 557.76, sequence: 57, weaponModel: 'models/p_flashbang.mdl' }]
    : slot === 4 ? [{ time: 557.8, sequence: 57, weaponModel: 'models/p_hegrenade.mdl' }] : [],
  player: (slot) => slot === 10 ? { origin: [504, -325, 122], viewAngles: [10, -120, 0], ducking: false, alive: true }
    : slot === 4 ? { origin: [150, -600, 122], viewAngles: [0, 0, 0], ducking: false, alive: true } : null,
  slots: [4, 10],
  ...over,
});

test('a grenade only its sounds show is rebuilt, thrown by the player who threw that kind', () => {
  const g = findLostGrenades(base());
  assert.equal(g.length, 1);
  assert.equal(g[0].kind, 'flash');
  assert.equal(g[0].thrower, 10);           // slot 4 threw an HE grenade, not a flash
  assert.equal(g[0].start, 557.76);
  assert.equal(g[0].end, 559.46);
  assert.equal(g[0].model, 'models/w_flashbang.mdl');
});

test('it leaves 16 units ahead of the eye and passes every recorded bounce', () => {
  const g = findLostGrenades(base())[0];
  const p0 = lostGrenadeAt(g, 557.76)!.origin;
  const eye = [504, -325, 139];
  assert.ok(Math.abs(Math.hypot(p0[0] - eye[0], p0[1] - eye[1], p0[2] - eye[2]) - 16) < 1e-6);
  for (const s of sounds) {
    const at = lostGrenadeAt(g, s.time)!.origin;
    assert.ok(Math.hypot(at[0] - s.origin![0], at[1] - s.origin![1], at[2] - s.origin![2]) < 1e-6, `at ${s.time}`);
  }
  // between the throw and the first bounce it flies above the straight line (a falling arc)
  const mid = lostGrenadeAt(g, (557.76 + 558.51) / 2)!.origin;
  assert.ok(mid[2] > (p0[2] + 124) / 2);
  assert.equal(lostGrenadeAt(g, 557.7), null);
  assert.equal(lostGrenadeAt(g, 559.5), null);
});

test('a grenade the stream has is left to the stream', () => {
  assert.equal(findLostGrenades(base({ inStream: () => true })).length, 0);
});

test('without a matching throw it shows from its first bounce', () => {
  const g = findLostGrenades(base({ animEvents: () => [] }))[0];
  assert.equal(g.thrower, 0);
  assert.equal(g.start, 558.51);
});

test('a throw too long before it went off is not its throw (the fuse is 1.5 s)', () => {
  const g = findLostGrenades(base({
    animEvents: (slot) => slot === 10 ? [{ time: 556.0, sequence: 57, weaponModel: 'models/p_flashbang.mdl' }] : [],
  }))[0];
  assert.equal(g.thrower, 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
