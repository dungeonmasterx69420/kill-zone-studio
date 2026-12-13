// Tests for the camera of players without camera data (src/render/camera.ts): the eye height derived
// from the demo's frames (ducks, ducktaps, stairs, ladders, jumps) and the dead view. Run with:
//   node test/viewer.camera.test.ts
import assert from 'node:assert/strict';
import type { DemoTimeline, EffectEvent, KillEvent, PlayerState, RoundInfo, Snapshot, Vec3 } from '../src/contract/types.ts';
import type { RenderOptions } from '../src/contract/modules.ts';
import { CameraController, derivedEyeZ } from '../src/render/camera.ts';
import { fovToZoom, zoomToFov } from '../src/clips/campath.ts';
import { verticalFov } from '../src/core/goldsrc.ts';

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

// ------------------------------------------------------------------ made-up timeline

interface Frame { t: number; z: number; duck?: boolean; present?: boolean; alive?: boolean; xy?: [number, number] }

/** One player (slot 3) over made-up frames, read like the real timeline: origin blended between frames. */
function fakeTimeline(frames: Frame[], opts: { hltv?: boolean; kills?: KillEvent[]; effects?: EffectEvent[]; frameTimes?: boolean } = {}) {
  const ft = Float64Array.from(frames.map((f) => f.t));
  const frameAt = (time: number) => {
    let f = 0;
    while (f + 1 < frames.length && frames[f + 1].t <= time) f++;
    return f;
  };
  const playerAt = (slot: number, time: number): PlayerState | null => {
    if (slot !== 3) return null;
    const f = frameAt(time);
    const a = frames[f], b = frames[Math.min(f + 1, frames.length - 1)];
    const present = a.present !== false;
    let z = a.z;
    if (b !== a && present && b.present !== false && time > a.t) z += (b.z - a.z) * Math.min(1, (time - a.t) / (b.t - a.t));
    const xy = a.xy ?? [0, 0];
    return {
      slot, present, alive: a.alive !== false, team: 'CT', origin: [xy[0], xy[1], z], viewAngles: [0, 90, 0], velocity: [0, 0, 0],
      ducking: !!a.duck, weapon: 'ak47', weaponModel: 'models/p_ak47.mdl', sequence: 0, gaitSequence: 0,
    } as unknown as PlayerState;
  };
  const round = { number: 1, liveNumber: 1, warmup: false, startTime: 0, freezeEndTime: 0, endTime: 1e9 } as unknown as RoundInfo;
  const tl = {
    info: { hltv: !!opts.hltv, recorderSlot: opts.hltv ? 0 : 1, maxClients: 32, startTime: 0, endTime: frames[frames.length - 1].t },
    players: [], rounds: [round], kills: opts.kills ?? [], shots: [], sounds: [], effects: opts.effects ?? [], chat: [], screenFades: [], bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    playerAt,
    roundAt: () => round,
    sample: (time: number): Snapshot => ({ time, frameIndex: frameAt(time), players: [playerAt(3, time)!], entities: [], pov: null }),
  } as unknown as DemoTimeline;
  if (opts.frameTimes !== false) (tl as unknown as { frameTimes: Float64Array }).frameTimes = ft;
  return tl;
}

const DT = 1 / 90;
/** Frames every DT from 0 to `end`, z and hull from a function of time. */
function framesOf(end: number, at: (t: number) => { z: number; duck?: boolean }): Frame[] {
  const out: Frame[] = [];
  for (let i = 0; i * DT <= end + 1e-9; i++) out.push({ t: i * DT, ...at(i * DT) });
  return out;
}
/** derivedEyeZ at a time. */
function eye(tl: DemoTimeline, t: number): number {
  return derivedEyeZ(tl, tl.playerAt(3, t)!, t);
}
/** origin + 17 (12 ducked) at a time. */
function plain(tl: DemoTimeline, t: number): number {
  const p = tl.playerAt(3, t)!;
  return p.origin[2] + (p.ducking ? 12 : 17);
}
/** Largest |eye - expected| over [from, to] in steps of 1/240 s. */
function worst(tl: DemoTimeline, from: number, to: number, expected: (t: number) => number): { err: number; at: number } {
  let err = 0, at = from;
  for (let t = from; t <= to; t += 1 / 240) {
    const e = Math.abs(eye(tl, t) - expected(t));
    if (e > err) { err = e; at = t; }
  }
  return { err, at };
}
const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a.toFixed(3)}, expected ${b.toFixed(3)}`);

test('standing still: origin + 17 at every time', () => {
  const tl = fakeTimeline(framesOf(1, () => ({ z: 100 })));
  const w = worst(tl, 0, 1, () => 117);
  assert.ok(w.err < 1e-6, `off by ${w.err} at ${w.at}`);
});

test('ducktap: the 18-unit hop and the duck in the air are followed at once, no duck spline before them', () => {
  // flat until the hop at 0.5 s, then a free fall from 118 (in-air duck for three frames), landing at 100
  const hop = 0.5, land = hop + Math.sqrt(18 / 400);
  const tl = fakeTimeline(framesOf(1.2, (t) => {
    if (t < hop - 1e-9) return { z: 100 };
    if (t >= land) return { z: 100 };
    const k = Math.round((t - hop) / DT);
    return { z: 118 - 400 * (t - hop) ** 2, duck: k >= 3 && k <= 5 };
  }));
  const w = worst(tl, 0, 1.2, (t) => plain(tl, t));
  assert.ok(w.err < 1e-6, `off origin + 17 / 12 by ${w.err.toFixed(2)} at ${w.at.toFixed(3)}`);
});

test('ducktap hop, a lag in the recording, then a one-frame duck in the air: followed at once', () => {
  // hop at 0.5 s, one frame 0.01 s later, then no frame for 0.16 s; ducked in the air on the frame after the gap
  const hop = 0.5, gap = hop + 0.17;
  const fall = (t: number) => Math.max(100, 118 - 400 * (t - hop) ** 2);
  const frames: Frame[] = [];
  for (let i = 0; i * 0.01 < hop - 1e-9; i++) frames.push({ t: i * 0.01, z: 100 });
  frames.push({ t: hop, z: 118 }, { t: hop + 0.01, z: fall(hop + 0.01) }, { t: gap, z: fall(gap), duck: true });
  for (let i = 1; gap + i * 0.01 <= 1.2; i++) frames.push({ t: gap + i * 0.01, z: fall(gap + i * 0.01) });
  const tl = fakeTimeline(frames);
  const w = worst(tl, 0, 1.2, (t) => plain(tl, t));
  assert.ok(w.err < 1e-6, `off origin + 17 / 12 by ${w.err.toFixed(2)} at ${w.at.toFixed(3)}`);
});

test('ground duck: the view lowers along the duck spline over 0.4 s and meets the ducked eye', () => {
  const sw = 61 * DT; // first ducked frame (origin 18 lower)
  const tl = fakeTimeline(framesOf(1.2, (t) => (t < sw - 1e-9 ? { z: 100 } : { z: 82, duck: true })));
  near(eye(tl, sw - 0.45), 117, 1e-6, 'before the duck starts');
  near(eye(tl, sw - 0.2), 100 + 5.5, 1e-6, 'half way (spline 0.5: 17 * 0.5 - 6 * 0.5)');
  near(eye(tl, sw), 94, 1e-6, 'at the hull switch');
  let prev = eye(tl, sw - 0.5), maxStep = 0;
  for (let t = sw - 0.5; t <= sw + 0.3; t += 1 / 240) { const e = eye(tl, t); maxStep = Math.max(maxStep, Math.abs(e - prev)); prev = e; }
  assert.ok(maxStep < 0.6, `largest step ${maxStep.toFixed(2)} in 1/240 s`);
});

test('ground duck at 30 fps frames: same spline, no jump at the switch', () => {
  const frames: Frame[] = [];
  for (let i = 0; i <= 36; i++) frames.push({ t: i / 30, z: i < 24 ? 50 : 32, duck: i >= 24 });
  const tl = fakeTimeline(frames);
  near(eye(tl, 24 / 30 - 0.2), 55.5, 1e-6, 'half way');
  near(eye(tl, 24 / 30 - 1e-4), 44, 0.01, 'just before the switch');
});

test('a duck in the air while falling fast is not taken for a duck on the ground', () => {
  const tl = fakeTimeline(framesOf(1, (t) => ({ z: 1000 - 900 * t, duck: t >= 40 * DT - 1e-9 })));
  const w = worst(tl, 0, 40 * DT - 1e-3, (t) => plain(tl, t));
  assert.ok(w.err < 1e-6, `off origin + 17 by ${w.err.toFixed(2)} at ${w.at.toFixed(3)}`);
});

test('stair step on the ground: the view follows at 150 units/s', () => {
  const step = 30 * DT;
  const tl = fakeTimeline(framesOf(1, (t) => ({ z: t < step - 1e-9 ? 100 : 116 })));
  const w = worst(tl, 0, 1, (t) => 117 + Math.max(0, Math.min(16, 150 * (t - (step - DT)))));
  assert.ok(w.err < 1e-6, `off by ${w.err.toFixed(3)} at ${w.at.toFixed(3)}`);
});

test('unduck on the ground: the view rises 5, then follows the 18-unit rise at 150 units/s', () => {
  const sw = 31 * DT;
  const tl = fakeTimeline(framesOf(1, (t) => (t < sw - 1e-9 ? { z: 82, duck: true } : { z: 100 })));
  near(eye(tl, sw - DT), 94, 1e-6, 'ducked');
  near(eye(tl, sw - DT / 2), 94, 1e-6, 'between the frames of the switch');
  const w = worst(tl, sw, 1, (t) => 17 + Math.min(100, 82 + 150 * (t - (sw - DT))));
  assert.ok(w.err < 1e-6, `off by ${w.err.toFixed(3)} at ${w.at.toFixed(3)}`);
});

test('ladder (fast steady rise): the view stays at origin + 17', () => {
  const a = 30 * DT, b = 90 * DT;
  const tl = fakeTimeline(framesOf(1.5, (t) => ({ z: 100 + 300 * Math.min(b - a, Math.max(0, t - a)) })));
  const w = worst(tl, 0, 1.5, (t) => plain(tl, t));
  assert.ok(w.err < 1e-6, `off by ${w.err.toFixed(2)} at ${w.at.toFixed(3)}`);
});

test('jump: the view stays at origin + 17', () => {
  const a = 30 * DT, air = 268 / 400;
  const tl = fakeTimeline(framesOf(1.5, (t) => {
    const s = t - a;
    return { z: s > 0 && s < air ? 100 + 268 * s - 400 * s * s : 100 };
  }));
  const w = worst(tl, 0, 1.5, (t) => plain(tl, t));
  assert.ok(w.err < 1e-6, `off by ${w.err.toFixed(2)} at ${w.at.toFixed(3)}`);
});

test('timeline without frame times: origin + 17 / 12', () => {
  const tl = fakeTimeline(framesOf(1, (t) => ({ z: t < 0.5 ? 100 : 82, duck: t >= 0.5 })), { frameTimes: false });
  near(eye(tl, 0.3), 117, 1e-9, 'standing');
  near(eye(tl, 0.7), 94, 1e-9, 'ducked');
});

// ------------------------------------------------------------------ dead view

const OPTS = { time: 0, xray: false, showViewModel: true, fov: 90 } as unknown as RenderOptions;
function kill(time: number): KillEvent {
  return { time, round: 1, killer: 2, victim: 3, headshot: false, weapon: 'ak47', teamKill: false, killerTeam: 'T', victimTeam: 'CT', killerOrigin: null, victimOrigin: null };
}
const CORPSE: EffectEvent = { time: 24.8, type: 'corpse', origin: [500, 600, 36], slot: 3, data: { model: 'models/player/gign/gign.mdl', sequence: 101, yaw: 0, slot: 3, team: 2 } };
/** Client recording: slot 3 last in the recorder's view until `seenUntil` at (100, 200), killed at 20 s. */
function deathFrames(seenUntil: number): Frame[] {
  const out: Frame[] = [];
  for (let t = 0; t <= 30 + 1e-9; t += 0.05) out.push({ t, z: 36, xy: [100, 200], present: t <= seenUntil, alive: t < 20 });
  return out;
}
function camAt(tl: DemoTimeline, t: number, mode: 'pov' | 'chase') {
  return new CameraController().compute(tl.sample(t), { mode, slot: 3 }, { ...OPTS, time: t }, tl, null);
}

test('client recording, death out of view: the dead view is at the ClCorpse spot', () => {
  const tl = fakeTimeline(deathFrames(10), { kills: [kill(20)], effects: [CORPSE] });
  for (const t of [20.5, 23, 27]) {
    const c = camAt(tl, t, 'pov');
    assert.equal(c.present, true, `present at ${t}`);
    assert.equal(c.dead, true, `dead at ${t}`);
    assert.deepEqual(c.origin, [500, 600, 28], `origin at ${t}`);
    assert.equal(c.angles[2], 80, 'roll');
    const ch = camAt(tl, t, 'chase');
    assert.equal(ch.present, true);
    assert.ok(Math.hypot(ch.origin[0] - 500, ch.origin[1] - 600) <= 120.01, 'chase near the corpse');
  }
});

test('client recording, death out of view and no corpse message: not in the demo', () => {
  const tl = fakeTimeline(deathFrames(10), { kills: [kill(20)] });
  const c = camAt(tl, 23, 'pov');
  assert.equal(c.present, false);
  assert.equal(c.dead, false);
  assert.equal(c.firstPerson, null);
  assert.equal(camAt(tl, 23, 'chase').present, false);
});

test('client recording, death in view: the body while in view, then the corpse spot or the last known origin', () => {
  const effects: EffectEvent[] = [{ ...CORPSE, origin: [130, 200, 36] }];
  const tl = fakeTimeline(deathFrames(22), { kills: [kill(20)], effects });
  const c = camAt(tl, 21, 'pov');
  assert.equal(c.present, true);
  assert.equal(c.dead, true);
  assert.deepEqual(c.origin, [100, 200, 28], 'in view');
  assert.deepEqual(camAt(tl, 26, 'pov').origin, [130, 200, 28], 'out of view, corpse');
  const noCorpse = fakeTimeline(deathFrames(22), { kills: [kill(20)] });
  const d = camAt(noCorpse, 26, 'pov');
  assert.ok(d.present && d.dead, 'out of view, no corpse');
  assert.deepEqual(d.origin, [100, 200, 28], 'out of view, no corpse');
});

test('a corpse goes with the last death before it (respawn and death within the corpse wait)', () => {
  const frames: Frame[] = [];
  for (let t = 0; t <= 40 + 1e-9; t += 0.05) frames.push({ t, z: 36, xy: [0, 0], present: t < 5, alive: t < 20 || (t >= 24.5 && t < 25) });
  const tl = fakeTimeline(frames, {
    kills: [kill(20), kill(25)],
    effects: [{ ...CORPSE, time: 25.2, origin: [500, 600, 36] }, { ...CORPSE, time: 30.1, origin: [700, 800, 36] }],
  });
  assert.deepEqual(camAt(tl, 22, 'pov').origin, [500, 600, 28], 'first death');
  assert.deepEqual(camAt(tl, 27, 'pov').origin, [700, 800, 28], 'second death');
});

test('HLTV demo: the dead view is at the last known origin', () => {
  const tl = fakeTimeline(deathFrames(22), { hltv: true, kills: [kill(20)] });
  const c = camAt(tl, 26, 'pov');
  assert.equal(c.present, true);
  assert.equal(c.dead, true);
  assert.deepEqual(c.origin, [100, 200, 28]);
});

// ------------------------------------------------------------------ field of view

test('field of view: RenderOptions.fov multiplies with a scope in first person; a free camera has its own', () => {
  const frames: Frame[] = [{ t: 0, z: 36 }, { t: 10, z: 36 }];
  const cams = new CameraController();
  const key = zoomToFov(2);
  const at = (tl: DemoTimeline, fov: number) => cams.compute(tl.sample(1), { mode: 'pov', slot: 3 }, { ...OPTS, time: 1, fov }, tl, null);

  // not scoped: the key's field of view as it is
  const plainTl = fakeTimeline(frames, { hltv: true });
  assert.equal(at(plainTl, 90).csFov, 90);
  assert.equal(at(plainTl, 60).csFov, 60);
  near(at(plainTl, 60).fovY, verticalFov(60), 1e-9, 'vertical fov');
  assert.equal(at(plainTl, 60).demoFov, 90);

  // scoped (the demo says fov 40): the key zooms the scoped picture, it does not replace the scope
  const scoped = fakeTimeline(frames, { hltv: true });
  (scoped as unknown as { fovAt: () => number }).fovAt = () => 40;
  assert.equal(at(scoped, 90).csFov, 40, 'a key of 90 leaves the scope as it is');
  const both = at(scoped, key);
  near(fovToZoom(both.csFov), fovToZoom(40) * 2, 1e-9, 'the two enlargements multiply');
  assert.equal(both.demoFov, 40, 'the demo\'s own fov is kept apart (the weapon model hides by it)');
  near(both.fovY, verticalFov(both.csFov), 1e-9, 'vertical fov');
  assert.ok(at(scoped, 120).csFov > 40 && at(scoped, 120).csFov < 120, 'a wide key widens the scoped picture');

  // the recorder's own camera carries its fov in the demo
  const rec = fakeTimeline(frames);
  const snap = { ...rec.sample(1), pov: { origin: [1, 2, 3] as Vec3, angles: [0, 0, 0] as Vec3, viewEntity: 1, fov: 40 } } as unknown as Snapshot;
  const own = (fov: number) => cams.compute(snap, { mode: 'pov', slot: 1 }, { ...OPTS, time: 1, fov }, rec, null);
  assert.equal(own(90).csFov, 40);
  near(fovToZoom(own(key).csFov), fovToZoom(40) * 2, 1e-9, 'recorder');
  assert.equal(own(key).exact, true);

  // a free camera: its own fov, else RenderOptions.fov; a chase camera: RenderOptions.fov
  const free = (fov: number | undefined, opt: number) => cams.compute(plainTl.sample(1), { mode: 'free', origin: [0, 0, 0], angles: [0, 0, 0], fov }, { ...OPTS, time: 1, fov: opt }, plainTl, null);
  assert.equal(free(70, 90).csFov, 70);
  assert.equal(free(undefined, 55).csFov, 55);
  near(free(70, 90).fovY, verticalFov(70), 1e-9, 'free camera');
  assert.equal(cams.compute(plainTl.sample(1), { mode: 'chase', slot: 3 }, { ...OPTS, time: 1, fov: 80 }, plainTl, null).csFov, 80);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
