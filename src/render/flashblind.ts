// How long a flashbang blinds each player, worked out the way the game server does it
// (RadiusFlash): for demos that do not carry the player's own screen fade, which is every player
// of an HLTV demo and everyone but the recorder (and whoever he watches) in a player's recording.
//
// A flashbang reaches 1500 units. A living player is blinded when nothing stands between the
// grenade and a point a little under his eyes (walls, doors, glass and other players block it).
// Strength = 4 at the grenade, 0 at 1500 units. Facing it: full white, held strength / 1.5 seconds,
// clearing over strength * 3. Looking away: four fifths white, held strength / 3.5, clearing over
// strength * 1.75. A second flash while still blind adds to the hold and keeps the longer clearing
// time. The server rolls the height of the point it checks (0.5 to 1.1 of the eye height); 0.8 is
// used here, so a flash that only just reaches around a corner can differ from what the player saw.
import type { DemoTimeline, ScreenFadeEvent, Snapshot, Vec3 } from '../contract/types.ts';
import { angleVectors } from '../core/angles.ts';
import type { BulletWorld } from './bullets.ts';

/** What the flash needs to trace through: the timeline and the world at a moment (ShotSim, or
 *  bulletWorld from ./bulletworld.ts in plain Node). */
export interface FlashWorld {
  readonly tl: DemoTimeline;
  world(snap: Snapshot, skip: number): Pick<BulletWorld, 'trace'>;
}

const RADIUS = 1500;
const DAMAGE = 4;

export class FlashBlind {
  private tl: DemoTimeline;
  private sim: FlashWorld;
  private flashes: { time: number; origin: Vec3 }[];
  private cache = new Map<number, ScreenFadeEvent[]>();

  constructor(sim: FlashWorld) {
    this.sim = sim;
    this.tl = sim.tl;
    this.flashes = sim.tl.effects.filter((e) => e.type === 'flashbang').map((e) => ({ time: e.time, origin: e.origin }));
  }

  /** The screen fades the server would have sent this player, in time order. */
  fades(slot: number): ScreenFadeEvent[] {
    const hit = this.cache.get(slot);
    if (hit) return hit;
    const tl = this.tl;
    const out: ScreenFadeEvent[] = [];
    // the server's memory of the player's last flash (m_blindStartTime and friends)
    let start = 0, hold = 0, fade = 0, lastAlpha = 0;
    for (const f of this.flashes) {
      const p = tl.playerAt(slot, f.time);
      if (!p || !p.present || !p.alive) continue;
      const o = p.origin;
      if (Math.hypot(o[0] - f.origin[0], o[1] - f.origin[1], o[2] - f.origin[2]) > RADIUS) continue;
      const view = p.ducking ? 12 : 17;
      const spot: Vec3 = [o[0], o[1], o[2] + view * 0.8];
      const snap = tl.sample(f.time);
      const there = this.sim.world(snap, 0).trace(f.origin, spot);
      if (there && !(there.kind === 'player' && there.ent === slot)) continue;
      if (this.sim.world(snap, slot).trace(spot, f.origin)) continue;
      const end = there ? there.endPos : spot;
      const dist = Math.hypot(end[0] - f.origin[0], end[1] - f.origin[1], end[2] - f.origin[2]);
      const dmg = Math.max(0, DAMAGE - dist * (DAMAGE / RADIUS));
      const fwd = angleVectors(p.viewAngles).forward;
      const facing = fwd[0] * (f.origin[0] - o[0]) + fwd[1] * (f.origin[1] - o[1]) + fwd[2] * (f.origin[2] - o[2] - view) >= 0;
      let alpha = facing ? 255 : 200;
      let fadeTime = facing ? dmg * 3 : dmg * 1.75;
      let fadeHold = facing ? dmg / 1.5 : dmg / 3.5;
      const holdLeft = start + hold - f.time;
      if (holdLeft > 0 && alpha === 255) fadeHold += holdLeft;
      if (start !== 0 && fade !== 0 && start + fade + hold > f.time) {
        if (fade > fadeTime) fadeTime = fade;
        if (lastAlpha >= alpha) alpha = lastAlpha;
      }
      out.push({ time: f.time, duration: fadeTime, hold: fadeHold, flags: 0, color: [255, 255, 255, alpha] });
      start = f.time; hold = fadeHold; fade = fadeTime; lastAlpha = alpha;
    }
    this.cache.set(slot, out);
    return out;
  }
}
