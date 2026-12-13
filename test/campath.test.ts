// Camera paths and field of view keys (src/clips/campath.ts): where the camera is at a demo time.
// Run with:  node test/campath.test.ts
import assert from 'node:assert/strict';
import type { Vec3 } from '../src/contract/types.ts';
import {
  anglesFromQuat, combineFov, evalPath, fovToZoom, makeFovCurve, makePath, quatFromAngles, zoomToFov, type PathKey,
} from '../src/clips/campath.ts';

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
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a} (diff ${a - b})`);
const key = (time: number, origin: Vec3, angles: Vec3 = [0, 0, 0], fov = 90): PathKey => ({ time, origin, angles, fov });
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** Smallest difference between two angles in degrees. */
const turn = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
/** Angle in degrees between the directions two GoldSrc angle sets look in. */
function between(a: Vec3, b: Vec3): number {
  const dir = (v: Vec3): Vec3 => {
    const p = (v[0] * Math.PI) / 180, y = (v[1] * Math.PI) / 180;
    return [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), -Math.sin(p)];
  };
  const x = dir(a), y = dir(b);
  return (Math.acos(Math.min(1, Math.max(-1, x[0] * y[0] + x[1] * y[1] + x[2] * y[2]))) * 180) / Math.PI;
}

const KEYS: PathKey[] = [
  key(10, [0, 0, 64], [0, 0, 0], 90),
  key(12, [300, 40, 80], [10, 60, 0], 70),
  key(13, [420, 300, 120], [25, 130, 0], 50),
  key(16.5, [100, 600, 200], [5, 200, 0], 100),
];

test('angles and quaternions agree with GoldSrc: yaw, then pitch (down is positive), then roll', () => {
  for (const a of [[0, 0, 0], [30, 45, 0], [-60, 170, 0], [10, -120, 25], [89, 5, 0], [-45, 359, -30]] as Vec3[]) {
    const back = anglesFromQuat(quatFromAngles(a));
    near(back[0], a[0], 1e-9, 'pitch');
    near(turn(back[1], a[1]), 0, 1e-9, 'yaw');
    near(back[2], a[2], 1e-9, 'roll');
  }
  // pitch 90 looks straight down: forward is -Z
  const q = quatFromAngles([90, 0, 0]);
  const fz = 2 * (q[0] * q[2] - q[3] * q[1]);
  near(fz, -1, 1e-12);
});

test('the camera is on every key at that key\'s time', () => {
  const path = makePath(KEYS)!;
  assert.deepEqual([path.start, path.end], [10, 16.5]);
  for (const k of KEYS) {
    const p = path.at(k.time);
    near(dist(p.origin, k.origin), 0, 1e-6, `place at ${k.time}`);
    near(between(p.angles, k.angles), 0, 1e-6, `direction at ${k.time}`);
    near(p.angles[2], k.angles[2], 1e-6, 'roll');
    near(p.fov, k.fov, 1e-9, 'fov');
  }
  // just before and after a key the camera is next to it (no jump)
  for (const k of KEYS.slice(1, -1)) {
    near(dist(path.at(k.time - 1e-4).origin, k.origin), 0, 0.1);
    near(dist(path.at(k.time + 1e-4).origin, k.origin), 0, 0.1);
  }
  // outside the keys it stays on the first and the last
  assert.deepEqual(path.at(0), { origin: KEYS[0].origin, angles: KEYS[0].angles, fov: 90 });
  assert.deepEqual(path.at(99), { origin: KEYS[3].origin, angles: KEYS[3].angles, fov: 100 });
});

test('ease in at the first key and ease out at the last: it starts and ends at rest', () => {
  const path = makePath(KEYS)!;
  const speedAt = (t: number, dt = 1e-3) => dist(path.at(t).origin, path.at(t + dt).origin) / dt;
  const turnAt = (t: number, dt = 1e-3) => between(path.at(t).angles, path.at(t + dt).angles) / dt;
  const fovAt = (t: number, dt = 1e-3) => Math.abs(path.at(t + dt).fov - path.at(t).fov) / dt;
  const cruise = speedAt(11), cruiseTurn = turnAt(11), cruiseFov = fovAt(11);
  assert.ok(cruise > 50, `moving in the middle (${cruise})`);
  assert.ok(speedAt(10) < cruise * 0.01, `place at rest at the start (${speedAt(10)})`);
  assert.ok(speedAt(16.5 - 1e-3) < cruise * 0.01, `place at rest at the end (${speedAt(16.5 - 1e-3)})`);
  assert.ok(turnAt(10) < cruiseTurn * 0.01, 'direction at rest at the start');
  assert.ok(turnAt(16.5 - 1e-3) < cruiseTurn * 0.02, 'direction at rest at the end');
  assert.ok(fovAt(10) < cruiseFov * 0.01 && fovAt(16.5 - 1e-3) < cruiseFov * 0.05, 'fov at rest at both ends');
  // and it gets faster from the start on
  assert.ok(speedAt(10.1) < speedAt(10.3) && speedAt(10.3) < speedAt(10.6));
});

test('no jerk at a key: speed, heading and turning go through it without a jump', () => {
  const path = makePath(KEYS)!;
  const vel = (t: number, dt = 1e-4): Vec3 => {
    const a = path.at(t).origin, b = path.at(t + dt).origin;
    return [(b[0] - a[0]) / dt, (b[1] - a[1]) / dt, (b[2] - a[2]) / dt];
  };
  for (const k of KEYS.slice(1, -1)) {
    const before = vel(k.time - 2e-4), after = vel(k.time + 1e-4);
    const sb = Math.hypot(...before), sa = Math.hypot(...after);
    assert.ok(sb > 1 && sa > 1, 'moving through the key');
    near(sa / sb, 1, 0.02, `speed through the key at ${k.time}`);
    const cos = (before[0] * after[0] + before[1] * after[1] + before[2] * after[2]) / (sb * sa);
    assert.ok(cos > 0.999, `heading through the key at ${k.time} (${cos})`);
    const tb = between(path.at(k.time - 2e-3).angles, path.at(k.time - 1e-3).angles);
    const ta = between(path.at(k.time + 1e-3).angles, path.at(k.time + 2e-3).angles);
    near(ta / tb, 1, 0.05, `turning through the key at ${k.time}`);
  }
});

test('one key is a still camera; no usable key is no path', () => {
  const k = key(5, [1, 2, 3], [4, 5, 6], 75);
  const path = makePath([k])!;
  for (const t of [0, 5, 100]) assert.deepEqual(path.at(t), { origin: [1, 2, 3], angles: [4, 5, 6], fov: 75 });
  assert.deepEqual([path.start, path.end], [5, 5]);
  assert.equal(makePath([]), null);
  assert.equal(makePath(undefined), null);
  assert.equal(evalPath([{ ...k, time: NaN }], 1), null);
  assert.equal(makePath([{ ...k, origin: [1, 2] as unknown as Vec3 }]), null);
  // the answer is a copy: changing it does not change the key
  path.at(5).origin[0] = 99;
  assert.equal(k.origin[0], 1);
});

test('two keys: a straight line, eased in and out', () => {
  const a = key(0, [0, 0, 0], [0, 0, 0], 90), b = key(2, [100, 200, 0], [0, 90, 0], 30);
  const path = makePath([a, b])!;
  for (let t = 0; t <= 2; t += 0.05) {
    const p = path.at(t).origin;
    near(p[1], p[0] * 2, 1e-6, `on the line at ${t}`);
    near(p[2], 0, 1e-9);
  }
  // half the way at half the time, and the smoothstep share of it at a quarter
  near(path.at(1).origin[0], 50, 1e-3);
  near(path.at(0.5).origin[0], 100 * (3 * 0.25 ** 2 - 2 * 0.25 ** 3), 1e-3);
  near(path.at(1).angles[1], 45, 1e-6);
  near(path.at(1).fov, 60, 1e-9);
  near(path.at(0.5).fov, 90 - 60 * (3 * 0.25 ** 2 - 2 * 0.25 ** 3), 1e-9);
  // the order the keys are given in does not matter
  assert.deepEqual(makePath([b, a])!.at(0.7), path.at(0.7));
});

test('the direction takes the shortest way: 359 to 1 degrees goes through 0, not through 180', () => {
  const path = makePath([key(0, [0, 0, 0], [0, 359, 0]), key(1, [0, 0, 0], [0, 1, 0])])!;
  for (let t = 0; t <= 1; t += 0.02) {
    const yaw = path.at(t).angles[1];
    assert.ok(turn(yaw, 0) <= 1 + 1e-6, `yaw ${yaw} at ${t} stays within a degree of 0`);
    near(path.at(t).angles[0], 0, 1e-6, 'no pitch');
    near(path.at(t).angles[2], 0, 1e-6, 'no roll');
  }
  near(turn(path.at(0.5).angles[1], 0), 0, 1e-6, 'through 0 half way');
  // the same through three keys that go round past 180
  const round = makePath([key(0, [0, 0, 0], [0, 170, 0]), key(1, [0, 0, 0], [0, -170, 0]), key(2, [0, 0, 0], [0, -150, 0])])!;
  for (let t = 0; t <= 2; t += 0.02) assert.ok(turn(round.at(t).angles[1], 180) <= 30 + 1e-6, `yaw ${round.at(t).angles[1]} at ${t}`);
  // and it never turns back on the way from one key to the next
  let last = 0;
  for (let t = 0; t <= 1; t += 0.02) {
    const gone = turn(round.at(t).angles[1], 170);
    assert.ok(gone >= last - 1e-6, `turning on at ${t}`);
    last = gone;
  }
});

test('the place never runs backwards or past a key, however uneven the keys are', () => {
  // three keys on a line: a short step, then a long one in little time
  const path = makePath([key(0, [0, 0, 0]), key(5, [10, 0, 0]), key(5.5, [1000, 0, 0]), key(9, [1010, 0, 0])])!;
  let last = -1;
  for (let t = 0; t <= 9; t += 0.01) {
    const p = path.at(t).origin;
    assert.ok(p[0] >= last - 1e-6, `forwards at ${t} (${p[0]} after ${last})`);
    assert.ok(p[0] >= -1e-6 && p[0] <= 1010 + 1e-6, `between the ends at ${t}`);
    near(p[1], 0, 1e-6); near(p[2], 0, 1e-6);
    last = p[0];
  }
  assert.ok(path.at(4.99).origin[0] <= 10 + 1e-6, 'not past the second key before its time');
  assert.ok(path.at(5.49).origin[0] <= 1000 + 1e-6);
});

test('two keys in the same place and direction hold the camera still between them', () => {
  const path = makePath([key(0, [0, 0, 0], [0, 0, 0], 90), key(2, [100, 0, 0], [0, 40, 0], 60), key(4, [100, 0, 0], [0, 40, 0], 60), key(6, [0, 50, 0], [0, 90, 0], 90)])!;
  for (let t = 2; t <= 4; t += 0.1) {
    const p = path.at(t);
    near(dist(p.origin, [100, 0, 0]), 0, 1e-6, `place at ${t}`);
    near(turn(p.angles[1], 40), 0, 1e-6, `direction at ${t}`);
    near(p.fov, 60, 1e-9);
  }
  assert.ok(dist(path.at(5).origin, [100, 0, 0]) > 10, 'moving again after the hold');
});

test('the curve bends through the keys (it is not a row of straight lines)', () => {
  const path = makePath([key(0, [0, 0, 0]), key(1, [100, 0, 0]), key(2, [100, 100, 0]), key(3, [0, 100, 0])])!;
  // between the second and the third key the path swings outside the square's edge
  let out = 0;
  for (let t = 1; t <= 2; t += 0.02) out = Math.max(out, path.at(t).origin[0] - 100);
  assert.ok(out > 2 && out < 40, `bulges past the corner line by ${out}`);
});

test('field of view inside a path: eased and never past a key\'s value', () => {
  const path = makePath([key(0, [0, 0, 0], [0, 0, 0], 90), key(1, [10, 0, 0], [0, 0, 0], 40), key(3, [20, 0, 0], [0, 0, 0], 45), key(4, [30, 0, 0], [0, 0, 0], 120)])!;
  for (let t = 0; t <= 4; t += 0.01) {
    const f = path.at(t).fov;
    assert.ok(f >= 40 - 1e-9 && f <= 120 + 1e-9, `fov ${f} at ${t}`);
    if (t >= 1 && t <= 3) assert.ok(f >= 40 - 1e-9 && f <= 45 + 1e-9, `between its two keys at ${t}: ${f}`);
  }
  // values outside the limits are held to them
  near(makePath([key(0, [0, 0, 0], [0, 0, 0], 1)])!.at(0).fov, 10);
  near(makePath([key(0, [0, 0, 0], [0, 0, 0], 500)])!.at(0).fov, 150);
});

test('a pure function of time: the same answer every time, in any order of asking', () => {
  const a = makePath(KEYS)!, b = makePath(KEYS.map((k) => ({ ...k })).reverse())!;
  const times = [10.3, 15.9, 12, 11.11, 16.5, 10, 13.7];
  const first = times.map((t) => JSON.stringify(a.at(t)));
  for (const t of [...times].reverse()) a.at(t);
  assert.deepEqual(times.map((t) => JSON.stringify(a.at(t))), first);
  assert.deepEqual(times.map((t) => JSON.stringify(b.at(t))), first);
  assert.deepEqual(times.map((t) => JSON.stringify(evalPath(KEYS, t))), first);
});

test('field of view keys: one key is steady, more are eased with both ends at rest', () => {
  assert.equal(makeFovCurve([]), null);
  const one = makeFovCurve([{ time: 3, fov: 55 }])!;
  assert.deepEqual([one.at(0), one.at(3), one.at(9)], [55, 55, 55]);
  const c = makeFovCurve([{ time: 2, fov: 90 }, { time: 0, fov: 90 }, { time: 1, fov: 30 }])!;
  assert.deepEqual([c.start, c.end], [0, 2]);
  near(c.at(0), 90); near(c.at(1), 30); near(c.at(2), 90);
  near(c.at(0.5), 60, 1e-9, 'half way at half the time');
  assert.ok(Math.abs(c.at(0.01) - 90) < 0.05 && Math.abs(c.at(1.99) - 90) < 0.05, 'at rest at both ends');
  near(c.at(-5), 90); near(c.at(50), 90);
  for (let t = 0; t <= 2; t += 0.01) assert.ok(c.at(t) >= 30 - 1e-9 && c.at(t) <= 90 + 1e-9);
});

test('zoom and field of view: the same enlargement in the middle of the picture', () => {
  near(zoomToFov(1), 90, 1e-9);
  near(zoomToFov(2), 53.13010235, 1e-6);
  near(zoomToFov(4), 28.07248694, 1e-6);
  for (const amount of [1.1, 1.5, 2, 3.3, 4]) near(fovToZoom(zoomToFov(amount)), amount, 1e-9);
  // a scope's own zoom and a key multiply; 90 on either side changes nothing
  assert.equal(combineFov(40, 90), 40);
  assert.equal(combineFov(90, 60), 60);
  near(fovToZoom(combineFov(40, zoomToFov(2))), fovToZoom(40) * 2, 1e-9);
  near(fovToZoom(combineFov(10, 150)), fovToZoom(10) * fovToZoom(150), 1e-9);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
