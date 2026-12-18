// Grenades the demo never shows. A server (and an HLTV proxy) sends at most 256 entities in one
// packet, lowest numbers first; on maps full of props a new grenade (a high entity number) never
// gets in, so the game plays its sounds but draws nothing. What the demo still has is enough to put
// it back: the thrower's throw animation, every bounce sound with the grenade's position at that
// moment, and where it went off. The flight is drawn through those points: from the thrower's eye
// (16 units ahead, as the game throws it) along a falling arc to each recorded bounce in turn.

import type { EffectEvent, SoundEvent, Vec3 } from '../contract/types.ts';

export type LostKind = 'flash' | 'he' | 'smoke';

export interface LostGrenade {
  /** The grenade's entity number (as its sounds say). */
  index: number;
  kind: LostKind;
  model: string;
  /** Who threw it (0 = not found: then it shows from its first bounce on). */
  thrower: number;
  /** When it is drawn: from the throw to the moment it went off (smoke: as long as it smokes). */
  start: number;
  end: number;
  /** Known places in time order: the throw, every bounce, where it went off. */
  points: { time: number; pos: Vec3 }[];
  /** Falling speed (units / s²) of the arcs between the points. */
  gravity: number;
  /** Direction it was thrown (yaw, degrees) and how fast it tumbles (degrees a second, pitch). */
  yaw: number;
  spin: number;
}

export interface LostGrenadeInput {
  sounds: readonly SoundEvent[];
  effects: readonly EffectEvent[];
  maxClients: number;
  models: readonly string[];
  /** Whether the stream has entity `index` at any time in [from, to]. */
  inStream(index: number, from: number, to: number): boolean;
  /** Times a player's model sequence changed, with the weapon model held. */
  animEvents(slot: number): readonly { time: number; sequence: number; weaponModel: string | null }[];
  /** A player's place and eye angles at a time. */
  player(slot: number, time: number): { origin: Vec3; viewAngles: Vec3; ducking: boolean; alive: boolean } | null;
  slots: readonly number[];
  /** sv_gravity (800 unless the demo says otherwise). */
  svGravity?: number;
}

const BOUNCE = /^weapons\/(grenade_hit\d|he_bounce-\d)\.wav$/;
const DETONATE: Record<string, LostKind> = {
  'weapons/flashbang-1.wav': 'flash', 'weapons/flashbang-2.wav': 'flash',
  'weapons/explode3.wav': 'he', 'weapons/explode4.wav': 'he', 'weapons/explode5.wav': 'he',
  'weapons/sg_explode.wav': 'smoke',
};
const MODEL: Record<LostKind, string> = { flash: 'models/w_flashbang.mdl', he: 'models/w_hegrenade.mdl', smoke: 'models/w_smokegrenade.mdl' };
const HELD: Record<LostKind, RegExp> = { flash: /flashbang/, he: /hegrenade/, smoke: /smokegrenade/ };
/** CS grenades: pev->gravity 0.5 (the HE grenade 0.55). */
const GRAVITY_SCALE: Record<LostKind, number> = { flash: 0.5, he: 0.55, smoke: 0.5 };
/** The fuse: flash and HE go off 1.5 s after the throw (checked every 0.1 s). */
const FUSE = 1.5;
/** Player model sequences of a grenade throw (crouch_shoot_grenade, ref_shoot_grenade). */
const THROW_SEQ = new Set([55, 57]);
/** Sounds of one entity number further apart than this belong to different grenades. */
const GAP = 6;

/** Grenades the stream left out, worked out from their sounds. */
export function findLostGrenades(inp: LostGrenadeInput): LostGrenade[] {
  // the grenade sounds of each entity number, split where they are far apart in time
  const groups = new Map<number, SoundEvent[][]>();
  for (const s of inp.sounds) {
    if (s.entity <= inp.maxClients || !s.origin || s.stop) continue;
    if (!BOUNCE.test(s.sample) && !DETONATE[s.sample]) continue;
    let list = groups.get(s.entity);
    if (!list) groups.set(s.entity, list = []);
    const last = list[list.length - 1];
    if (last && s.time - last[last.length - 1].time < GAP && !DETONATE[last[last.length - 1].sample]) last.push(s);
    else list.push([s]);
  }
  const out: LostGrenade[] = [];
  const g0 = inp.svGravity && inp.svGravity > 0 ? inp.svGravity : 800;
  for (const [index, list] of groups) {
    for (const snd of list) {
      const det = snd.find((s) => DETONATE[s.sample]);
      const kind: LostKind | null = det ? DETONATE[det.sample] : snd.some((s) => s.sample.startsWith('weapons/he_bounce')) ? 'he' : null;
      if (!kind) continue;
      const first = snd[0].time, last = snd[snd.length - 1].time;
      if (inp.inStream(index, first - 2, last)) continue;
      const model = MODEL[kind];
      if (!inp.models.includes(model)) continue;
      const points = snd.map((s) => ({ time: s.time, pos: [s.origin![0], s.origin![1], s.origin![2]] as Vec3 }));
      // the throw: a player whose throw animation started with this kind of grenade in hand,
      // long enough before it went off (flash, HE) or before its first bounce
      const goesOff = det ? det.time : null;
      let best: { slot: number; time: number; score: number } | null = null;
      for (const slot of inp.slots) {
        for (const a of inp.animEvents(slot)) {
          if (!THROW_SEQ.has(a.sequence) || !a.weaponModel || !HELD[kind].test(a.weaponModel)) continue;
          if (a.time >= first) continue;
          if (goesOff !== null && kind !== 'smoke') {
            const fuse = goesOff - a.time;
            if (fuse < FUSE - 0.3 || fuse > FUSE + 0.6) continue;
          } else if (first - a.time > 4) continue;
          const p = inp.player(slot, a.time);
          if (!p) continue;
          const d = Math.hypot(p.origin[0] - points[0].pos[0], p.origin[1] - points[0].pos[1], p.origin[2] - points[0].pos[2]);
          // how far it would have to fly in the time it had: a thrown grenade does not pass 1000 u/s
          const speed = d / Math.max(0.05, first - a.time);
          if (speed > 1100) continue;
          const score = Math.abs((goesOff ?? first) - a.time - (goesOff !== null ? FUSE + 0.1 : 0.6)) + d / 5000;
          if (!best || score < best.score) best = { slot, time: a.time, score };
        }
      }
      let yaw = 0;
      if (best) {
        const p = inp.player(best.slot, best.time)!;
        // CS: the throw angle is the eye angle with its pitch drawn towards 10 degrees up
        const ang = p.viewAngles;
        const pitch = ang[0] < 0 ? -10 + ang[0] * (80 / 90) : -10 + ang[0] * (100 / 90);
        const pr = (pitch * Math.PI) / 180, yr = (ang[1] * Math.PI) / 180;
        const fwd: Vec3 = [Math.cos(pr) * Math.cos(yr), Math.cos(pr) * Math.sin(yr), -Math.sin(pr)];
        const eye: Vec3 = [p.origin[0], p.origin[1], p.origin[2] + (p.ducking ? 12 : 17)];
        points.unshift({ time: best.time, pos: [eye[0] + fwd[0] * 16, eye[1] + fwd[1] * 16, eye[2] + fwd[2] * 16] });
        yaw = ang[1];
      } else if (points.length > 1) {
        yaw = (Math.atan2(points[1].pos[1] - points[0].pos[1], points[1].pos[0] - points[0].pos[0]) * 180) / Math.PI;
      }
      let end = goesOff ?? last;
      if (kind === 'he' && goesOff === null) {
        // the explosion itself (TE_EXPLOSION) where it lay
        const at = points[points.length - 1].pos;
        for (const e of inp.effects) {
          if (e.type !== 'explosion' || e.time < last || e.time > last + 2) continue;
          if (Math.hypot(e.origin[0] - at[0], e.origin[1] - at[1]) < 160) { end = e.time; break; }
        }
      }
      if (kind === 'smoke') {
        // it lies there while it smokes: the smoke events near where it stopped
        const at = points[points.length - 1].pos;
        for (const e of inp.effects) {
          if (e.type !== 'smoke' || e.time < end || e.time > end + 30) continue;
          if (Math.hypot(e.origin[0] - at[0], e.origin[1] - at[1]) < 96) end = e.time;
        }
      }
      out.push({
        index, kind, model, thrower: best?.slot ?? 0, start: points[0].time, end, points,
        gravity: g0 * GRAVITY_SCALE[kind], yaw, spin: -300,
      });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Where a rebuilt grenade is at a time, and how it is turned; null outside its life. */
export function lostGrenadeAt(g: LostGrenade, time: number): { origin: Vec3; angles: Vec3 } | null {
  if (time < g.start || time > g.end) return null;
  const pts = g.points;
  let i = 0;
  while (i + 1 < pts.length && pts[i + 1].time <= time) i++;
  const a = pts[i];
  const flying = i + 1 < pts.length;
  let origin: Vec3;
  if (!flying) origin = [a.pos[0], a.pos[1], a.pos[2]];
  else {
    const b = pts[i + 1];
    const dt = b.time - a.time, t = time - a.time;
    if (dt < 1e-3) origin = [b.pos[0], b.pos[1], b.pos[2]];
    else {
      // a falling arc that leaves a and lands on b at their times
      const k = t / dt;
      const vz = (b.pos[2] - a.pos[2] + 0.5 * g.gravity * dt * dt) / dt;
      origin = [a.pos[0] + (b.pos[0] - a.pos[0]) * k, a.pos[1] + (b.pos[1] - a.pos[1]) * k, a.pos[2] + vz * t - 0.5 * g.gravity * t * t];
    }
  }
  // it tumbles while it flies and lies flat once it has stopped
  const lastMove = pts[pts.length - 1].time;
  const spinT = Math.min(time, lastMove) - g.start;
  return { origin, angles: [((g.spin * spinT) % 360 + 360) % 360, g.yaw, 0] };
}
