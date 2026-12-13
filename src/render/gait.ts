// Legs of other players, the way the game's client works them out (StudioEstimateGait and
// StudioProcessGait of CS 1.6's player renderer).
//
// The game keeps a small state per player: the yaw his legs face, the frame of the leg cycle and
// the place he was drawn at last. Every drawn frame it moves that state on:
//  - the step from the last place gives the speed (all three axes); below 5 units a second it
//    counts as standing;
//  - moving: the legs face the way he moves; standing: they turn towards the view, a quarter of
//    the way every 1/16 s;
//  - legs more than 120 degrees away from the view turn around and the cycle runs backwards;
//  - the cycle advances by distance / the sequence's stride length when the leg sequence has one
//    (walk, run, crouch run), by time otherwise (idle, jump), and wraps at the sequence's length.
// The state is never reset: not when the leg sequence changes, and not while the player is out of
// sight, so the first step after he comes back is the whole way from where he was last seen.
//
// To keep the picture a function of demo time, the state is worked out once per player along the
// demo's own frames (the frames the recording player's game drew) and looked up from there.
import type { DemoTimeline } from '../contract/types.ts';
import type { StudioModel } from '../formats/mdl.ts';

/** What the leg cycle needs to know of a sequence. */
export interface GaitSeq { n: number; lm: number; fps: number }

export interface GaitState { yaw: number; frame: number; px: number; py: number; pz: number }

/** Result for one drawn frame. */
export interface GaitPose {
  /** Yaw the model is drawn at (the legs). */
  bodyYaw: number;
  /** Aim blend column, 0..255. */
  blendYaw: number;
  /** Frame of the leg sequence. */
  frame: number;
}

export function newGaitState(): GaitState {
  return { yaw: 0, frame: 0, px: 0, py: 0, pz: 0 };
}

/**
 * One drawn frame. `dt` is the time since the last drawn frame (of anything, not of this player).
 * Changes `st` and fills `out`.
 */
export function gaitStep(
  st: GaitState, seqs: readonly GaitSeq[], ox: number, oy: number, oz: number, viewYaw: number,
  gaitSequence: number, frameRate: number, dt: number, out?: GaitPose,
): void {
  dt = Math.min(1, Math.max(0, dt));
  let movement = 0;
  if (dt > 0) {
    let ex = ox - st.px, ey = oy - st.py;
    const ez = oz - st.pz;
    st.px = ox; st.py = oy; st.pz = oz;
    movement = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (movement / dt < 5) { movement = 0; ex = 0; ey = 0; }
    if (ex === 0 && ey === 0) {
      let d = viewYaw - st.yaw;
      d -= Math.trunc(d / 360) * 360;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      d *= dt < 0.25 ? dt * 4 : dt;
      st.yaw += d;
      st.yaw -= Math.trunc(st.yaw / 360) * 360;
      movement = 0;
    } else {
      st.yaw = (Math.atan2(ey, ex) * 180) / Math.PI;
      if (st.yaw > 180) st.yaw = 180;
      if (st.yaw < -180) st.yaw = -180;
    }
  }

  // side to side turning of the upper body
  let fl = (viewYaw - st.yaw) % 360;
  if (fl < -180) fl += 360; else if (fl > 180) fl -= 360;
  if (fl > 120) { st.yaw -= 180; movement = -movement; fl -= 180; }
  else if (fl < -120) { st.yaw += 180; movement = -movement; fl += 180; }

  const g = gaitSequence > 0 && gaitSequence < seqs.length ? seqs[gaitSequence] : null;
  if (g) {
    if (g.lm > 0) st.frame += (movement / g.lm) * g.n;
    else st.frame += g.fps * dt * frameRate;
    st.frame -= Math.trunc(st.frame / g.n) * g.n;
    if (st.frame < 0) st.frame += g.n;
  }

  if (out) {
    const by = Math.max(0, Math.min(255, (fl / 90) * 128 + 127));
    out.blendYaw = Math.trunc(255 - by);
    out.bodyYaw = st.yaw < 0 ? st.yaw + 360 : st.yaw;
    out.frame = st.frame;
  }
}

/** The state after every frame of a clock. */
export interface GaitTable {
  times: Float64Array;
  yaw: Float32Array;
  frame: Float32Array;
  px: Float32Array; py: Float32Array; pz: Float32Array;
}

/** out: origin x y z, view yaw, gait sequence, frame rate. Returns false when the player is not there. */
export type GaitSampler = (time: number, out: Float64Array) => boolean;

export function buildGaitTable(times: Float64Array, sample: GaitSampler, seqs: readonly GaitSeq[]): GaitTable {
  const n = times.length;
  const t: GaitTable = {
    times, yaw: new Float32Array(n), frame: new Float32Array(n),
    px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
  };
  const st = newGaitState();
  const s = new Float64Array(6);
  for (let i = 0; i < n; i++) {
    const dt = i > 0 ? times[i] - times[i - 1] : n > 1 ? times[1] - times[0] : 0.01;
    if (sample(times[i], s)) gaitStep(st, seqs, s[0], s[1], s[2], s[3], s[4], s[5], dt);
    t.yaw[i] = st.yaw; t.frame[i] = st.frame; t.px[i] = st.px; t.py[i] = st.py; t.pz[i] = st.pz;
  }
  return t;
}

function lastAtOrBefore(a: Float64Array, v: number): number {
  let lo = 0, hi = a.length - 1, r = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (a[m] <= v) { r = m; lo = m + 1; } else hi = m - 1;
  }
  return r;
}

const work = newGaitState();
const cur = new Float64Array(6);

/** Legs at `time`: the state after the last frame of the clock, moved on to `time`. */
export function gaitAt(table: GaitTable, sample: GaitSampler, seqs: readonly GaitSeq[], time: number, out: GaitPose): boolean {
  if (!sample(time, cur)) return false;
  const i = lastAtOrBefore(table.times, time);
  if (i < 0) { work.yaw = 0; work.frame = 0; work.px = 0; work.py = 0; work.pz = 0; }
  else { work.yaw = table.yaw[i]; work.frame = table.frame[i]; work.px = table.px[i]; work.py = table.py[i]; work.pz = table.pz[i]; }
  const dt = i < 0 ? 0.01 : time - table.times[i];
  gaitStep(work, seqs, cur[0], cur[1], cur[2], cur[3], cur[4], cur[5], dt, out);
  return true;
}

// ---------------------------------------------------------------- per demo

const seqLists = new WeakMap<StudioModel, { key: string; seqs: GaitSeq[] }>();
function gaitSeqs(model: StudioModel): { key: string; seqs: GaitSeq[] } {
  let s = seqLists.get(model);
  if (!s) {
    const seqs = model.sequences.map((q) => ({ n: Math.max(1, q.numFrames), lm: q.linearMovement[0], fps: q.fps }));
    s = { key: seqs.map((q) => `${q.n},${q.lm},${q.fps}`).join(';'), seqs };
    seqLists.set(model, s);
  }
  return s;
}

interface DemoGait { tables: Map<string, GaitTable>; samplers: Map<number, GaitSampler>; clock: Float64Array | null }
const demos = new WeakMap<DemoTimeline, DemoGait>();
let clockOverride: Float64Array | null = null;

/**
 * Work the leg state out along other frame times than the demo's own. The comparison rig uses it
 * to follow the frames of one particular recording of the game (which skipped ahead in large
 * steps before the clip); null goes back to the demo's frames.
 */
export function setGaitClock(times: Float64Array | null): void {
  clockOverride = times;
}

/** Legs of a player of this demo at `time`, or false when the timeline cannot tell. */
export function playerGait(tl: DemoTimeline, slot: number, model: StudioModel, time: number, out: GaitPose): boolean {
  if (!tl.gaitSample || !tl.frameTimes) return false;
  let d = demos.get(tl);
  if (!d || d.clock !== clockOverride) {
    d = { tables: new Map(), samplers: new Map(), clock: clockOverride };
    demos.set(tl, d);
  }
  let sample = d.samplers.get(slot);
  if (!sample) {
    sample = (t, o) => tl.gaitSample!(slot, t, o);
    d.samplers.set(slot, sample);
  }
  const { key, seqs } = gaitSeqs(model);
  const id = `${slot}|${key}`;
  let table = d.tables.get(id);
  if (!table) {
    table = buildGaitTable(clockOverride ?? tl.frameTimes, sample, seqs);
    d.tables.set(id, table);
  }
  return gaitAt(table, sample, seqs, time, out);
}
