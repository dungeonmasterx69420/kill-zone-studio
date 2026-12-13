// Other players as the game draws them: on the line between server updates and a little behind,
// with the legs' own running state and a blend from the sequence they just left.
//   node test/other-players.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timeline } from '../src/demo/timeline.ts';
import type { TLData, TrackData } from '../src/demo/data.ts';
import { buildGaitTable, gaitAt, gaitStep, newGaitState } from '../src/render/gait.ts';
import type { GaitPose, GaitSeq } from '../src/render/gait.ts';
import { interpFromCvars } from '../src/app/netcvars.ts';

const near = (a: number, b: number, eps = 1e-3): boolean => Math.abs(a - b) <= eps;

// ---------------------------------------------------------------- the legs

// the sequences of a CS player model that matter here: 1 idle, 3 walk, 4 run, 6 jump
const SEQS: GaitSeq[] = [
  { n: 61, lm: 0, fps: 24 }, { n: 61, lm: 0, fps: 15 }, { n: 31, lm: 0, fps: 10 }, { n: 33, lm: 64, fps: 30 },
  { n: 37, lm: 150, fps: 60 }, { n: 31, lm: 75, fps: 30 }, { n: 61, lm: 0, fps: 36 },
];
const pose = (): GaitPose => ({ bodyYaw: 0, blendYaw: 0, frame: 0 });

test('running: the legs face the way he moves and the cycle follows the distance', () => {
  const st = newGaitState();
  const out = pose();
  gaitStep(st, SEQS, 100, 0, 0, 0, 4, 1, 0.01);            // first sight: the step is the whole way from the map's origin
  const f0 = st.frame;
  gaitStep(st, SEQS, 100, 2.5, 0, 90, 4, 1, 0.01, out);    // 2.5 units north in 0.01 s = 250 units a second, looking north
  assert.ok(near(out.bodyYaw, 90), 'legs face north');
  assert.equal(out.blendYaw, 128, 'upper body straight over the legs');
  assert.ok(near(st.frame - f0, (2.5 / 150) * 37), 'run cycle: 37 frames per 150 units');
  gaitStep(st, SEQS, 100, 2.5, 3, 90, 4, 1, 0.01, out);    // straight up (a jump on the spot): no way to face
  assert.ok(near(out.frame, f0 + (2.5 / 150) * 37), 'a move without a direction does not advance the cycle');
});

test('standing: the legs turn towards the view, a share of the way each frame', () => {
  const st = newGaitState();
  const out = pose();
  gaitStep(st, SEQS, 0, 0, 0, 80, 1, 1, 0.05, out);        // 0.05 s: 0.05 * 4 = a fifth of the 80 degrees
  assert.ok(near(out.bodyYaw, 16));
  gaitStep(st, SEQS, 0, 0, 0, 80, 1, 1, 0.5, out);         // a long frame: half of what is left
  assert.ok(near(out.bodyYaw, 16 + 32));
  assert.ok(near(st.frame, 15 * 0.55), 'the idle legs run on time: 15 frames a second');
  gaitStep(st, SEQS, 0.02, 0, 0, 80, 1, 1, 0.01, out);     // 2 units a second: still standing
  assert.ok(st.frame > 15 * 0.55 && out.bodyYaw > 48 && out.bodyYaw < 50);
});

test('moving backwards: the legs turn around and the cycle runs backwards', () => {
  const st = newGaitState();
  const out = pose();
  gaitStep(st, SEQS, 0, 0, 0, 0, 4, 1, 0.01);
  st.frame = 10;
  gaitStep(st, SEQS, -2.5, 0, 0, 0, 4, 1, 0.01, out);      // looking east, moving west
  assert.ok(near(out.bodyYaw, 0) || near(out.bodyYaw, 360), 'legs under the body, not turned to the back');
  assert.ok(near(st.frame, 10 - (2.5 / 150) * 37), 'cycle played backwards');
  gaitStep(st, SEQS, -2.5, 2.5, 0, 0, 4, 1, 0.01, out);    // sideways (90 degrees): no turning around
  assert.ok(near(out.bodyYaw, 90));
  assert.equal(out.blendYaw, 255, 'upper body turned all the way to the side');
});

test('the cycle is never reset: it wraps at the length of the sequence in use', () => {
  const st = newGaitState();
  st.frame = 36.5;
  gaitStep(st, SEQS, 0, 0, 0, 0, 6, 1, 0.1);               // jump: 36 frames a second, 61 frames long
  assert.ok(near(st.frame, 36.5 + 3.6));
  gaitStep(st, SEQS, 2.5, 0, 0, 0, 4, 1, 0.01);            // back to the run (37 frames): wraps
  assert.ok(near(st.frame, 36.5 + 3.6 + (2.5 / 150) * 37 - 37));
  const before = st.frame;
  gaitStep(st, SEQS, 2.5, 0, 0, 0, 0, 1, 0.01);            // no leg sequence (dying): the cycle waits
  assert.equal(st.frame, before);
});

test('a look-up between two frames of the clock goes on from the frame before', () => {
  const times = Float64Array.from({ length: 200 }, (_, i) => i * 0.01);
  const sample = (t: number, o: Float64Array): boolean => {
    if (t > 0.8 && t < 1.2) return false;                  // out of sight for a while
    o[0] = 500 + 250 * t; o[1] = 0; o[2] = 0; o[3] = 0; o[4] = 4; o[5] = 1;
    return true;
  };
  const table = buildGaitTable(times, sample, SEQS);
  const a = pose(), b = pose();
  assert.ok(gaitAt(table, sample, SEQS, 0.5, a));
  assert.ok(near(a.frame, table.frame[50], 1e-4), 'on a frame: the state of that frame');
  assert.ok(gaitAt(table, sample, SEQS, 0.505, b));
  let d = b.frame - a.frame;
  if (d < 0) d += 37;
  assert.ok(near(d, (1.25 / 150) * 37, 1e-3), 'half a frame later: half a frame of running further');
  assert.equal(gaitAt(table, sample, SEQS, 1.0, a), false, 'not there: no legs');
  // back in sight: the first step is the whole way from where he was seen last (100 units)
  let back = table.frame[120] - table.frame[80];
  back -= Math.floor(back / 37) * 37;
  let want = (100 / 150) * 37;
  want -= Math.floor(want / 37) * 37;
  assert.ok(near(back, want, 0.02));
});

// ---------------------------------------------------------------- between updates

/** A demo of one other player (slot 2) who runs along x; an update of him arrives every second frame. */
function runner(opts: { hltv?: boolean; jumpAt?: number; from?: number } = {}): Timeline {
  const N = 200, dt = 0.01;
  const ft = Float64Array.from({ length: N }, (_, i) => i * dt);
  const tr = {
    slot: 2, present: new Uint8Array(N), ox: new Float32Array(N), oy: new Float32Array(N), oz: new Float32Array(N),
    pitch: new Float32Array(N), yaw: new Float32Array(N), roll: new Float32Array(N), dist: new Float32Array(N),
    seq: new Uint16Array(N), gait: new Uint16Array(N), frame: new Float32Array(N), framerate: new Float32Array(N),
    animtime: new Float32Array(N), blend: new Uint8Array(N * 2), ctrl: new Uint8Array(N * 4),
    model: new Uint16Array(N), wmodel: new Uint16Array(N), effects: new Int32Array(N),
    rmode: new Uint8Array(N), ramt: new Uint8Array(N), rfx: new Uint8Array(N),
    skin: new Int16Array(N), body: new Int16Array(N), flags: new Uint8Array(N),
  } as unknown as TrackData;
  for (let f = opts.from ?? 0; f < N; f++) {
    const u = f - (f % 2);                                  // the update shown in this frame
    tr.present[f] = 1;
    tr.ox[f] = 250 * u * dt + (opts.jumpAt !== undefined && u >= opts.jumpAt ? 1000 : 0);
    tr.animtime[f] = u * dt - 0.011;                        // stamped a little before it arrives
    tr.gait[f] = 4; tr.framerate[f] = 1;
    tr.seq[f] = f >= 100 ? 20 : 19;
    tr.frame[f] = 128;
  }
  const series = { t: new Float64Array(0), v: new Float64Array(0) };
  const data = {
    __timelineData: true, version: 1,
    info: { recorderSlot: 1, hltv: !!opts.hltv, startTime: 0, endTime: N * dt, mapName: 'test', fileName: 'test.dem' },
    players: [{ slot: 2, name: 'runner', teams: [{ time: 0, team: 'T' }], model: 'leet' }],
    rounds: [], kills: [], shots: [], sounds: [], effects: [], chat: [], screenFades: [], bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    frameTime: ft, tracks: [tr], alive: [], attrib: [], roundClock: [],
    pov: { obsMode: new Uint8Array(N), yaw: new Float32Array(N), pitch: new Float32Array(N), eyeHeight: new Float32Array(N) },
    ents: { blockStart: new Int32Array(0) }, specHealth: { t: new Float64Array(0), slot: new Uint8Array(0), v: new Int16Array(0) },
    playerHealth: [], teamScore: { T: series, CT: series },
  } as unknown as TLData;
  const tl = new Timeline(data);
  tl.setInterp(0.01);
  return tl;
}

test('another player moves evenly between updates, as far behind as the game draws him', () => {
  const tl = runner();
  // one update interval (0.02) + ex_interp (0.01) - the age of the stamp (0.011) = 0.019 s behind
  const x = (t: number): number => tl.playerAt(2, t)!.origin[0];
  for (const t of [0.5, 0.503, 0.5071, 0.512, 0.5199, 0.9]) assert.ok(near(x(t), 250 * (t - 0.019), 0.01), `at ${t}`);
  // sixty pictures a second: the same step every time, no stop and go
  const steps: number[] = [];
  for (let i = 0; i < 30; i++) steps.push(x(0.4 + (i + 1) / 60) - x(0.4 + i / 60));
  assert.ok(Math.max(...steps) - Math.min(...steps) < 0.01);
});

test('through HLTV and for the recording player nothing is added: on the line, not behind', () => {
  const tl = runner({ hltv: true });
  for (const t of [0.5, 0.503, 0.5071, 0.512]) assert.ok(near(tl.playerAt(2, t)!.origin[0], 250 * t, 0.01), `at ${t}`);
});

test('a teleport has no in-between, and a player who comes into view starts at his first place', () => {
  const tp = runner({ jumpAt: 100 });
  const x = (tl: Timeline, t: number): number => tl.playerAt(2, t)!.origin[0];
  assert.ok(near(x(tp, 1.005), 250 * 0.98, 0.01), 'still at the last place before the jump');
  assert.ok(near(x(tp, 1.03), 1000 + 250 * (1.03 - 0.019), 0.01), 'then on the far side, moving on');
  const late = runner({ from: 100 });
  assert.equal(late.playerAt(2, 0.9)!.present, false);
  assert.ok(near(x(late, 1.0), 250, 0.01), 'first seen: where the first update put him');
  assert.ok(near(x(late, 1.019), 250, 0.01), 'and there until the delay has passed');
  assert.ok(near(x(late, 1.05), 250 * (1.05 - 0.019), 0.01));
});

test('the last change of sequence is found for the blend, and only for a moment', () => {
  const tl = runner();
  const out = new Float64Array(5);
  assert.equal(tl.sequenceChange(2, 0.99, 0.2, out), false, 'before the change');
  assert.ok(tl.sequenceChange(2, 1.05, 0.2, out));
  assert.equal(out[0], 19, 'the sequence he left');
  assert.ok(near(out[4], 1.0 - 0.011), 'changed at the animation time of the new state');
  assert.equal(tl.sequenceChange(2, 1.25, 0.2, out), false, 'more than 0.2 s later: over');
});

test('ex_interp as the game takes it: at least one update interval, 0.1 at most', () => {
  assert.ok(near(interpFromCvars(0.009803, 102), 1 / 102, 1e-6));
  assert.equal(interpFromCvars(0.01, 20), 0.05, 'raised to one interval');
  assert.equal(interpFromCvars(0.5, 100), 0.1);
  assert.equal(interpFromCvars(0.1, 60), 0.1, 'the defaults');
  assert.equal(interpFromCvars(0, 5), 0.1, 'never fewer than 10 updates a second');
});
