// Camera placement for the three camera modes.
//  pov   - the recorder (or whoever the recorder's camera follows): the demo's own camera exactly;
//          other players: eye position (origin + view offset) and view angles, CS fov 90, with the
//          client's stair smoothing and duck transition (see derivedEyeZ); a dead player's eye is the
//          game's dead view (HLTV in-eye view, V_GetInEyePos: origin - 8, roll 80).
//          The fov is the demo's (90, or less through a scope) with opts.fov on top: the two
//          enlargements multiply (combineFov), so opts.fov 90 changes nothing.
//  chase - orbit behind and above the player, pulled in by a world trace so it stays out of walls.
//  free  - given origin and angles, and its own fov when it has one (else opts.fov). Camera paths
//          and the ready-made moves (orbit, follow) come in as free cameras; moveWorld below is
//          what the moves read the demo and the map through.
// When the watched player is not in the demo at the time, the camera stays at the player's last
// known position (the timeline keeps last known values in PlayerState), with present = false.
// A dead player whose body position is known (see deathSpot) gets the dead view with present = true
// and `dead` set; when it is not known the player counts as not in the demo.
import type { CameraResult, CameraSpec, MapModel, RenderOptions } from '../contract/modules.ts';
import type { DemoTimeline, PlayerState, Snapshot, Vec3 } from '../contract/types.ts';
import { combineFov } from '../clips/campath.ts';
import type { MoveWorld } from '../clips/moves.ts';
import { angleVectors, eyeOrigin, verticalFov } from '../core/goldsrc.ts';
import { zoomFovAt } from './zoom.ts';

export interface CameraPlan extends CameraResult {
  /** Slot whose eyes the camera is in (hide its body, show its weapon), or null. */
  firstPerson: number | null;
  /** True when the camera uses the demo's own POV data (exact recorder camera). */
  exact: boolean;
  csFov: number;
  /** The fov the demo itself has for this view (90, or less through a scope), before opts.fov. */
  demoFov?: number;
}

// Player movement constants (pm_shared.c / CS): eye heights above the hull origin, the hull drop of
// a duck, the time a duck takes, and V_CalcRefdef's stair smoothing (on the ground the view follows a
// rise at 150 units/s and never more than 18 units behind; in the air it follows at once).
const VIEW = 17;
const DUCK_VIEW = 12;
const DUCK_DROP = 18;
const TIME_TO_DUCK = 0.4;
const DEAD_VIEW = -8;
const DEAD_ROLL = 80;
const STEP_SPEED = 150;
const STEP_MAX = 18;
/** How far back the stair smoothing is replayed (more than STEP_MAX / STEP_SPEED). */
const SMOOTH_BACK = 0.3;
/** A rise followed by a fall within this time was made in the air (ducktap hop, top of a jump). */
const FALL_WINDOW = 0.07;
/** Rise rates around a frame are measured over at least this time (HLTV frames repeat values). */
const RATE_SPAN = 0.02;
/** Most demo frames read on either side of a time (demos recorded at a very high fps). */
const MAX_FRAMES = 400;

/** PM_SplineFraction: 3x^2 - 2x^3. */
function spline(x: number): number {
  const v = Math.min(1, Math.max(0, x));
  return 3 * v * v - 2 * v * v * v;
}

/** One player's origin z and hull at one demo frame; ok = alive and in the demo. */
interface HullFrame { z: number; duck: boolean; ok: boolean }
const NO_FRAME: HullFrame = { z: 0, duck: false, ok: false };
const hullFrameCache = new WeakMap<DemoTimeline, Map<number, HullFrame>>();

/** The demo's frame times, from timelines that expose them (src/demo's Timeline does). */
function frameTimesOf(tl: DemoTimeline): Float64Array | null {
  const ft = (tl as { frameTimes?: unknown }).frameTimes;
  return ft instanceof Float64Array && ft.length > 1 ? ft : null;
}

/** Last index with a[i] <= t, -1 when none. */
function lastAtOrBefore(a: Float64Array, t: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] <= t) lo = m + 1; else hi = m;
  }
  return lo - 1;
}

/** A player's frames as the demo has them (read through playerAt at each frame time, cached). */
class HullTrack {
  private tl: DemoTimeline;
  private slot: number;
  private ft: Float64Array;
  private cache: Map<number, HullFrame>;

  constructor(tl: DemoTimeline, slot: number, ft: Float64Array) {
    this.tl = tl;
    this.slot = slot;
    this.ft = ft;
    let c = hullFrameCache.get(tl);
    if (!c) hullFrameCache.set(tl, (c = new Map()));
    this.cache = c;
  }

  t(i: number): number {
    return this.ft[Math.max(0, Math.min(this.ft.length - 1, i))];
  }

  at(i: number): HullFrame {
    if (i < 0 || i >= this.ft.length) return NO_FRAME;
    const key = i * 256 + this.slot;
    let h = this.cache.get(key);
    if (!h) {
      if (this.cache.size > 50000) this.cache.clear();
      const q = this.tl.playerAt(this.slot, this.ft[i]);
      h = q ? { z: q.origin[2], duck: q.ducking, ok: q.alive && q.present } : NO_FRAME;
      this.cache.set(key, h);
    }
    return h;
  }

  /**
   * Rise of the origin in units/s over about RATE_SPAN, before frame i (dir -1, ending at i) or after
   * it (dir 1, starting at i), on frame i's hull (anyHull: across hull switches too). null when there
   * is no such frame (the player leaves the demo, or the hull switches again at once).
   */
  riseRate(i: number, dir: 1 | -1, anyHull = false): number | null {
    const a = this.at(i);
    let k = i;
    for (let n = 0; n < MAX_FRAMES; n++) {
      const q = this.at(k + dir);
      if (!q.ok || (!anyHull && q.duck !== a.duck)) break;
      k += dir;
      if (Math.abs(this.t(k) - this.t(i)) >= RATE_SPAN) break;
    }
    const dt = (this.t(k) - this.t(i)) * dir;
    return dt > 0 ? ((this.at(k).z - a.z) * dir) / dt : null;
  }

  /**
   * The hull switch between frames i-1 and i happened on the ground: there the origin moves by the
   * hull difference (down 18 for a duck, up 18 for an unduck, PM_Duck / PM_UnDuck); in the air it stays.
   */
  groundSwitch(i: number): boolean {
    const a = this.at(i - 1), b = this.at(i);
    if (!a.ok || !b.ok || a.duck === b.duck) return false;
    // what is left of the move once the origin's own motion is taken out: the slower of the motions
    // before and after the switch (a hop just before it or a landing just after it is not motion).
    // A side with no frame on the same hull (a one-frame duck in the air) is measured across the
    // switches: a duck in the air does not move the origin.
    const before = this.riseRate(i - 1, -1) ?? this.riseRate(i - 1, -1, true);
    const after = this.riseRate(i, 1) ?? this.riseRate(i, 1, true);
    const v = before === null ? (after ?? 0) : after === null ? before : Math.abs(before) < Math.abs(after) ? before : after;
    const r = b.z - a.z - v * (this.t(i) - this.t(i - 1));
    const d = b.duck ? -r : r;
    return d > DUCK_DROP / 2 && d < DUCK_DROP * 1.5;
  }

  /**
   * The origin falls within FALL_WINDOW after frame i (the player is in the air). Frames further apart
   * than that (a lag in the recording): the next two frame times.
   */
  fallsAfter(i: number): boolean {
    const z = this.at(i).z;
    for (let k = i + 1, later = 0; k <= i + MAX_FRAMES; k++) {
      if (this.t(k) - this.t(i) > FALL_WINDOW && later >= 2) break;
      const q = this.at(k);
      if (!q.ok) return false;
      // a duck on the ground lowers the origin without a fall; one in the air does not move it
      if (q.duck !== this.at(k - 1).duck && this.groundSwitch(k)) return false;
      if (q.z < z - 0.3) return true;
      if (this.t(k) > this.t(k - 1)) later++;
    }
    return false;
  }

  /**
   * The origin's rise into frame i happened on the ground, where the view follows it at STEP_SPEED:
   * a step, a slope, an unduck. False in the air, where the view follows at once: a jump, a ladder, the
   * 18-unit hop of a ducktap, any rise that is followed by a fall.
   */
  groundRise(i: number): boolean {
    const a = this.at(i - 1), b = this.at(i);
    if (!a.ok || !b.ok) return false;
    if (a.duck !== b.duck) return this.groundSwitch(i);
    const rise = b.z - a.z;
    if (rise > STEP_MAX + 1) return false;
    // level, or slow enough for the view to keep up (a slope)
    if (rise <= STEP_SPEED * (this.t(i) - this.t(i - 1))) return true;
    if (this.fallsAfter(i)) return false;
    // a step: the origin does not rise fast before or after it (a jump or a ladder does)
    return (this.riseRate(i - 1, -1) ?? 0) < STEP_SPEED && (this.riseRate(i, 1) ?? 0) < STEP_SPEED;
  }
}

/** V_CalcRefdef's stair smoothing for one step of `dt` seconds towards origin z. */
function smoothTowards(oldz: number, z: number, dt: number, ground: () => boolean): number {
  if (z <= oldz || !ground()) return z;
  return Math.max(z - STEP_MAX, Math.min(z, oldz + STEP_SPEED * dt));
}

/**
 * Eye height of a player at `time` as the player's own view shows it, from the demo's frames alone (a
 * pure function of time, so exports match playback):
 *  - a duck that finishes on the ground (the origin drops 18 when the hull switches) lowers the view
 *    over the TIME_TO_DUCK before the switch, along PM_Duck's spline from VEC_VIEW to VEC_DUCK_VIEW - 18
 *    above the standing origin; a duck in the air (ducktap, jump) switches the view at once;
 *  - on the ground the view follows rises of the origin (stairs, unduck) at 150 units/s, at most 18
 *    behind (V_CalcRefdef); drops and rises in the air (jumps, hops, ladders) are followed at once.
 * Between the two demo frames of a ground hull switch the timeline blends the standing and the ducked
 * origin while the duck flag is still the old one; that origin is put back on the flag's hull.
 * Timelines without frame times get origin + 17 (12 ducked).
 */
export function derivedEyeZ(tl: DemoTimeline, p: PlayerState, time: number): number {
  const plain = p.origin[2] + (p.ducking ? DUCK_VIEW : VIEW);
  const ft = frameTimesOf(tl);
  if (!ft) return plain;
  const f = lastAtOrBefore(ft, time);
  if (f < 0) return plain;
  const tr = new HullTrack(tl, p.slot, ft);
  const cur = tr.at(f);
  if (!cur.ok) return plain;

  // view offset: 12 ducked; along the spline before a duck that finishes on the ground
  let ofs = cur.duck ? DUCK_VIEW : VIEW;
  if (!cur.duck) {
    for (let j = f + 1; j <= f + MAX_FRAMES && j < ft.length && ft[j] < time + TIME_TO_DUCK; j++) {
      const q = tr.at(j);
      if (!q.ok) break;
      if (!q.duck) continue;
      if (tr.groundSwitch(j)) {
        const x = spline(1 - (ft[j] - time) / TIME_TO_DUCK);
        ofs = (DUCK_VIEW - DUCK_DROP) * x + VIEW * (1 - x);
      }
      break;
    }
  }

  // the origin at `time` on frame f's hull
  const next = tr.at(f + 1);
  const between = next.ok && time > ft[f] && ft[f + 1] > ft[f];
  let z = p.origin[2];
  if (between && next.duck !== cur.duck && tr.groundSwitch(f + 1)) {
    const a = Math.min(1, (time - ft[f]) / (ft[f + 1] - ft[f]));
    const other = next.z + (next.duck ? DUCK_DROP : -DUCK_DROP);
    z = cur.z + (other - cur.z) * a;
  }

  // stair smoothing, replayed over the frames of the last SMOOTH_BACK seconds
  let s = f;
  while (s > 0 && f - s < MAX_FRAMES && ft[s - 1] >= time - SMOOTH_BACK && tr.at(s - 1).ok) s--;
  let oldz = tr.at(s).z;
  for (let i = s + 1; i <= f; i++) oldz = smoothTowards(oldz, tr.at(i).z, ft[i] - ft[i - 1], () => tr.groundRise(i));
  if (time > ft[f]) oldz = smoothTowards(oldz, z, time - ft[f], () => !between || tr.groundRise(f + 1));
  return oldz + ofs;
}

/** A death of one player: whether the demo had the player's entity at it, and the ClCorpse origin. */
interface Death { time: number; seen: boolean; corpse: Vec3 | null }
const deathCache = new WeakMap<DemoTimeline, Map<number, Death[]>>();
/** The entity counts as seen at a death when it is in the demo this close before the kill. */
const DEATH_SEEN = 0.05;
/** The game sends ClCorpse when the death animation is over, about 4 to 5.5 s after the kill. */
const CORPSE_MIN = 2, CORPSE_WAIT = 8;

function deathsOf(tl: DemoTimeline, slot: number): Death[] {
  let bySlot = deathCache.get(tl);
  if (!bySlot) {
    bySlot = new Map();
    for (const k of tl.kills) {
      if (k.victim <= 0) continue;
      const seen = !!tl.playerAt(k.victim, k.time - DEATH_SEEN)?.present || !!tl.playerAt(k.victim, k.time)?.present;
      let l = bySlot.get(k.victim);
      if (!l) bySlot.set(k.victim, (l = []));
      l.push({ time: k.time, seen, corpse: null });
    }
    for (const l of bySlot.values()) l.sort((a, b) => a.time - b.time);
    // a corpse goes with the player's earliest death without one that is CORPSE_MIN..CORPSE_WAIT before it
    for (const e of tl.effects) {
      if (e.type !== 'corpse') continue;
      const d = bySlot.get(Number(e.slot ?? e.data?.slot))?.find((x) => !x.corpse && e.time - x.time >= CORPSE_MIN && e.time - x.time <= CORPSE_WAIT);
      if (d) d.corpse = e.origin;
    }
    deathCache.set(tl, bySlot);
  }
  return bySlot.get(slot) ?? [];
}

/**
 * Where a dead player's body is, or null when the demo does not know: HLTV demos carry every player
 * all the time, and so does a client recording while the player's entity is in it. Otherwise the game's
 * corpse message (ClCorpse) gives the spot where the body ended; without one the entity's last known
 * origin is only right when the death happened in the recorder's view.
 */
function deathSpot(tl: DemoTimeline | null, p: PlayerState, time: number): Vec3 | null {
  if (!tl || tl.info.hltv || p.present) return p.origin;
  const deaths = deathsOf(tl, p.slot);
  // (the dead flag can come a moment before the death message)
  let i = deaths.length - 1;
  while (i >= 0 && deaths[i].time > time + 0.2) i--;
  const d = i >= 0 ? deaths[i] : null;
  // a death from before this round is not this one (the player joined late or never spawned)
  const round = tl.roundAt(time);
  if (!d || (round && d.time < round.startTime)) return null;
  return d.corpse ?? (d.seen ? p.origin : null);
}

/** Seconds the point an orbit or follow camera looks at takes to sink from a player's eyes to the
 *  body after a death, so the camera does not jump down at the kill. */
const DEATH_SINK = 0.5;

/**
 * What the ready-made camera moves (src/clips/moves.ts) ask about a demo and its map. The head is
 * the eye point the first person view of that player has (derivedEyeZ, so ducks and stairs are as
 * smooth as there); after a death it sinks over DEATH_SINK seconds to the dead view's height at
 * the body. A player outside the recorder's view stays at the last known place. Everything is read
 * from the timeline at the asked time: a pure function of demo time.
 */
export function moveWorld(tl: DemoTimeline, map: MapModel | null): MoveWorld {
  return {
    headAt(slot, time) {
      const p = tl.playerAt(slot, time);
      if (!p) return null;
      if (!p.alive && (p.team === 'T' || p.team === 'CT')) {
        const at = deathSpot(tl, p, time) ?? p.origin;
        // (the dead flag can come a moment before the death message)
        const deaths = deathsOf(tl, slot);
        let i = deaths.length - 1;
        while (i >= 0 && deaths[i].time > time + 0.2) i--;
        const since = i >= 0 ? time - deaths[i].time : Infinity;
        const k = since >= DEATH_SINK ? 1 : spline(since / DEATH_SINK);
        const eye = p.ducking ? DUCK_VIEW : VIEW;
        return [at[0], at[1], at[2] + eye + (DEAD_VIEW - eye) * k];
      }
      return [p.origin[0], p.origin[1], p.present ? derivedEyeZ(tl, p, time) : eyeOrigin(p.origin, p.ducking)[2]];
    },
    yawAt(slot, time) {
      return tl.playerAt(slot, time)?.viewAngles[1] ?? null;
    },
    trace(from, to) {
      return map ? map.traceLine(from, to).fraction : 1;
    },
  };
}

export class CameraController {
  private last = new Map<number, CameraPlan>();

  compute(snap: Snapshot, spec: CameraSpec, opts: RenderOptions, tl: DemoTimeline | null, map: MapModel | null): CameraPlan {
    if (spec.mode === 'free') {
      const fov = typeof spec.fov === 'number' && Number.isFinite(spec.fov) ? spec.fov : opts.fov;
      return { origin: spec.origin, angles: spec.angles, fovY: verticalFov(fov), slot: null, present: true, firstPerson: null, exact: false, csFov: fov };
    }
    const slot = spec.slot;
    const p = snap.players.find((x) => x.slot === slot) ?? null;
    const pov = snap.pov;
    const recorder = tl?.info.recorderSlot ?? 0;
    // Dead (on a team, not alive) with the body's position known: the entity is hidden a few seconds
    // after death, but the player is not missing from the demo. HLTV demos carry every player all the time.
    const deadAt = p && !p.alive && (p.team === 'T' || p.team === 'CT') ? deathSpot(tl, p, snap.time) : null;
    const dead = deadAt !== null;
    const present = !!p && (p.present || dead || !!tl?.info.hltv);

    if (spec.mode === 'pov') {
      if (pov && (slot === recorder || slot === pov.viewEntity)) {
        const demoFov = pov.fov > 0 ? pov.fov : 90;
        const fov = combineFov(demoFov, opts.fov);
        const maxClients = tl?.info.maxClients ?? 32;
        const watched = pov.viewEntity > 0 && pov.viewEntity <= maxClients ? pov.viewEntity : slot;
        // The recorder's own death: the game's camera looks at his body from where he stood, so the
        // body is drawn (nobody's first person). Watching a team mate afterwards is that mate's.
        const ownDeath = watched === slot && !!p && !p.alive && (p.team === 'T' || p.team === 'CT');
        const plan: CameraPlan = {
          origin: pov.origin, angles: pov.angles, fovY: verticalFov(fov), slot, present: true,
          firstPerson: ownDeath ? null : watched, exact: true, csFov: fov, demoFov, dead,
        };
        this.last.set(slot, plan);
        return plan;
      }
      if (p) {
        let origin: Vec3, angles: Vec3;
        if (deadAt) {
          origin = [deadAt[0], deadAt[1], deadAt[2] + DEAD_VIEW];
          angles = [p.viewAngles[0], p.viewAngles[1], DEAD_ROLL];
        } else {
          origin = [p.origin[0], p.origin[1], tl && p.present ? derivedEyeZ(tl, p, snap.time) : eyeOrigin(p.origin, p.ducking)[2]];
          angles = [p.viewAngles[0], p.viewAngles[1], 0];
        }
        // sniper zoom replayed from the demo (the game's fov 90 is opts.fov's default)
        const zoom = tl && p.alive ? zoomFovAt(tl, slot, snap.time) : 90;
        const demoFov = zoom < 90 ? zoom : 90;
        const fov = combineFov(demoFov, opts.fov);
        const plan: CameraPlan = {
          origin, angles, fovY: verticalFov(fov), slot, present,
          firstPerson: present ? slot : null, exact: false, csFov: fov, demoFov, dead,
        };
        this.last.set(slot, plan);
        return plan;
      }
      return this.unknown(slot, opts);
    }

    // chase
    if (!p) return this.unknown(slot, opts);
    const dist = spec.distance ?? 120;
    const yaw = spec.yaw ?? p.viewAngles[1];
    const pitch = spec.pitch ?? 15;
    const target: Vec3 = deadAt ? [deadAt[0], deadAt[1], deadAt[2] + DEAD_VIEW]
      : [p.origin[0], p.origin[1], tl && p.present ? derivedEyeZ(tl, p, snap.time) : eyeOrigin(p.origin, p.ducking)[2]];
    const fwd = angleVectors([pitch, yaw, 0]).forward;
    let origin: Vec3 = [target[0] - fwd[0] * dist, target[1] - fwd[1] * dist, target[2] - fwd[2] * dist];
    if (map) {
      const tr = map.traceLine(target, origin);
      if (tr.fraction < 1) {
        // Stop a few units in front of the wall.
        const f = Math.max(0, tr.fraction * dist - 6) / dist;
        origin = [target[0] - fwd[0] * dist * f, target[1] - fwd[1] * dist * f, target[2] - fwd[2] * dist * f];
      }
    }
    const plan: CameraPlan = {
      origin, angles: [pitch, yaw, 0], fovY: verticalFov(opts.fov), slot, present,
      firstPerson: null, exact: false, csFov: opts.fov, dead,
    };
    this.last.set(slot, plan);
    return plan;
  }

  /** No state at all for the slot at this time: keep the last camera used for it. */
  private unknown(slot: number, opts: RenderOptions): CameraPlan {
    const last = this.last.get(slot);
    if (last) return { ...last, present: false, firstPerson: null, dead: false };
    return { origin: [0, 0, 0], angles: [0, 0, 0], fovY: verticalFov(opts.fov), slot, present: false, firstPerson: null, exact: false, csFov: opts.fov, dead: false };
  }

  reset(): void {
    this.last.clear();
  }
}
