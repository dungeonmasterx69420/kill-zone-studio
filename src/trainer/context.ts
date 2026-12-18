// Everything the Trainer's rules share about one player in one demo: the player's shots (shot
// events plus shots only the model animation shows), reloads and throws, what each side could see,
// blindness, health, grenades and their throwers, and what a mistake cost. Pure functions of the
// timeline and, when given, the map's line traces: no DOM, no Three.js, runs in Node and workers.
import type { DemoTimeline, KillEvent, PlayerInfo, PlayerState, RoundInfo, ScreenFadeEvent, Snapshot, Team, Vec3 } from '../contract/types.ts';
import { angleBetween, anglesTo, angleVectors, wrapDegrees } from '../core/angles.ts';
import { SMOKE_LIFE, SmokeIndex } from '../demo/smoke.ts';
import { isLiveRound } from '../app/nav.ts';
import { bulletWorld, type BulletMap } from '../render/bulletworld.ts';
import { FlashBlind } from '../render/flashblind.ts';
import type { MapBox } from '../render/map/tracemap.ts';
import { buildVmActions, type SequenceLabels, type VmAction } from '../render/vmactions.ts';
import * as C from './config.ts';
import type { Cost, Involved, NeedId, NeedState } from './types.ts';

/** The map as the Trainer needs it: line traces, and the bomb sites when known. */
export type TrainerMap = BulletMap & { bombTargets?: MapBox[] };

export interface TrainerInput {
  tl: DemoTimeline;
  /** The player under review. */
  slot: number;
  map?: TrainerMap | null;
  /** Player model sequence names (reloads, throws, shots only the animation shows). */
  labels?: SequenceLabels | null;
}

/** One shot of a player. From the demo's shot event, or (fromAnim) only from the model's shoot
 *  animation: then the spread and punch are unknown and the angles are the view at that moment. */
export interface Shot {
  time: number;
  slot: number;
  weapon: string;
  angles: Vec3;
  fromAnim: boolean;
  punch: [number, number] | null;
  /** First bullet: the recoil had reset (punch 0 0, or FIRST_BULLET_GAP without one). */
  first: boolean;
  /** Spray number of this player and place in it (0 = first bullet of the spray). */
  spray: number;
  inSpray: number;
}

/** An enemy coming into the player's view (or the player into an enemy's). */
export interface Spot {
  viewer: number;
  target: number;
  start: number;
  /** Last sample he was still in view. */
  end: number;
  /** Crosshair to head at the start: total, height (+ = aim above), sideways (degrees). */
  err: number;
  errPitch: number;
  errYaw: number;
  dist: number;
}

/** A health drop of a player, with who most likely did it. */
export interface HealthDrop { time: number; slot: number; before: number; after: number; by: number | null; how: 'shot' | 'grenade' | 'unknown' }

export interface Grenade {
  kind: 'flashbang' | 'hegrenade' | 'smokegrenade';
  /** When it went off and where. */
  time: number;
  origin: Vec3;
  owner: number | null;
  /** The owner's throw animation, when found. */
  thrown: number | null;
}

const GRENADE_MODEL = /w_(flashbang|hegrenade|smokegrenade)\.mdl$/;

export class TrainerContext {
  readonly tl: DemoTimeline;
  readonly slot: number;
  readonly map: TrainerMap | null;
  readonly me: PlayerInfo;
  readonly hltv: boolean;
  /** The demo is the reviewed player's own recording. */
  readonly own: boolean;
  readonly live: RoundInfo[];
  readonly needs: Record<NeedId, NeedState>;
  private labels: SequenceLabels | null;
  private smoke: SmokeIndex;
  private flash: FlashBlind | null;
  private actionCache = new Map<number, VmAction[] | null>();
  private shotCache = new Map<number, Shot[]>();
  private spotCache = new Map<string, Spot[]>();
  private dropCache = new Map<string, HealthDrop[]>();
  private snapCache = new Map<number, { snap: Snapshot; world: ReturnType<typeof bulletWorld> | null }>();
  private grenadeList: Grenade[] | null = null;

  constructor(input: TrainerInput) {
    const { tl, slot } = input;
    const me = tl.players.find((p) => p.slot === slot);
    if (!me) throw new Error(`No player in slot ${slot} in this demo.`);
    this.tl = tl;
    this.slot = slot;
    this.me = me;
    this.map = input.map ?? null;
    this.labels = input.labels ?? null;
    this.hltv = tl.info.hltv === true || tl.info.recorderSlot === 0;
    this.own = !this.hltv && tl.info.recorderSlot === slot;
    this.live = tl.rounds.filter(isLiveRound);
    this.smoke = new SmokeIndex(tl);
    const map = this.map;
    this.flash = map ? new FlashBlind({ tl, world: (snap, skip) => bulletWorld(map, snap, skip) }) : null;
    this.needs = this.workOutNeeds();
  }

  // ------------------------------------------------------------------ players

  name(slot: number, t = Infinity): string {
    return Number.isFinite(t) ? this.tl.nameAt(slot, t) : this.tl.players.find((p) => p.slot === slot)?.name ?? `slot ${slot}`;
  }

  involved(slot: number, t: number): Involved {
    const p = this.tl.players.find((x) => x.slot === slot);
    return { slot, name: this.name(slot, t), steamId: p?.steamId ?? null, role: this.team(slot, t) === this.team(this.slot, t) ? 'teammate' : 'enemy' };
  }

  team(slot: number, t: number): Team {
    return this.tl.teamAt(slot, t);
  }

  enemyTeam(t: number): Team | null {
    const m = this.team(this.slot, t);
    return m === 'T' ? 'CT' : m === 'CT' ? 'T' : null;
  }

  /** Living enemies of the player at t. */
  enemies(t: number): number[] {
    const e = this.enemyTeam(t);
    return e ? this.tl.aliveAt(e, t) : [];
  }

  /** Living teammates of the player at t, the player not included. */
  teammates(t: number): number[] {
    return this.tl.aliveAt(this.team(this.slot, t), t).filter((s) => s !== this.slot);
  }

  /** State of a living player in the demo's packets, else null. */
  state(slot: number, t: number): PlayerState | null {
    const p = this.tl.playerAt(slot, t);
    return p && p.present && p.alive ? p : null;
  }

  speed(p: PlayerState): number {
    return Math.hypot(p.velocity[0], p.velocity[1]);
  }

  eye(p: PlayerState): Vec3 {
    return [p.origin[0], p.origin[1], p.origin[2] + (p.ducking ? 12 : 17)];
  }

  head(p: PlayerState): Vec3 {
    return this.bodyPoint(p, p.ducking ? C.HEAD_UP_DUCKED : C.HEAD_UP, p.ducking ? C.HEAD_AHEAD_DUCKED : C.HEAD_AHEAD);
  }

  chest(p: PlayerState): Vec3 {
    return this.bodyPoint(p, p.ducking ? C.CHEST_UP_DUCKED : C.CHEST_UP, p.ducking ? C.CHEST_AHEAD_DUCKED : C.CHEST_AHEAD);
  }

  private bodyPoint(p: PlayerState, up: number, ahead: number): Vec3 {
    const y = (p.viewAngles[1] * Math.PI) / 180;
    return [p.origin[0] + Math.cos(y) * ahead, p.origin[1] + Math.sin(y) * ahead, p.origin[2] + up];
  }

  dist(a: Vec3, b: Vec3): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  health(slot: number, t: number): number | null {
    return this.tl.healthAt(slot, t);
  }

  money(slot: number, t: number): number | null {
    const p = this.tl.playerAt(slot, t);
    if (p?.money != null) return p.money;
    return this.tl.scoreboardInfoAt?.(slot, t)?.money ?? null;
  }

  // ------------------------------------------------------------------ rounds, kills, cost

  roundOf(t: number): RoundInfo | null {
    return this.live.find((r) => t >= r.startTime && t <= r.endTime) ?? null;
  }

  /** Kills of a live round, in time order (team kills and suicides included). */
  kills(r: RoundInfo): KillEvent[] {
    return this.tl.kills.filter((k) => k.time >= r.startTime && k.time <= r.endTime + 0.5);
  }

  deathOf(slot: number, r: RoundInfo): KillEvent | null {
    return this.kills(r).find((k) => k.victim === slot) ?? null;
  }

  /** The player's side in a round (at freeze end). */
  side(r: RoundInfo): Team {
    return this.team(this.slot, r.freezeEndTime + 0.1);
  }

  won(r: RoundInfo): boolean | null {
    return r.winner ? r.winner === this.side(r) : null;
  }

  /** Seconds left on the round clock, or on the bomb when planted. */
  clockLeft(t: number): number {
    return this.tl.roundClockAt(t).secondsLeft;
  }

  /** What the player's mistake at t cost: his death within DEATH_LINK, and the round when the team
   *  lost it after the death left it short from an even or better count. */
  costAfter(t: number, r: RoundInfo, link = C.DEATH_LINK): { cost: Cost; note: string } {
    const d = this.deathOf(this.slot, r);
    if (!d || d.time < t - 0.05 || d.time - t > link) return { cost: 'none', note: '' };
    const secs = Math.max(0, d.time - t);
    const died = secs < 0.05 ? 'You died' : `You died ${secs.toFixed(1)} s later`;
    const mine = this.tl.aliveAt(this.side(r), d.time - 0.05).length;
    const theirs = this.enemies(d.time - 0.05).length;
    if (this.won(r) === false && (!C.ROUND_COST_NEEDS_EVEN || mine >= theirs)) {
      return { cost: 'round', note: `${died} when your team was ${mine} against ${theirs}, and the round was lost.` };
    }
    return { cost: 'death', note: `${died}.` };
  }

  // ------------------------------------------------------------------ actions and shots

  /** Draws, reloads, throws and shots of a player from the model animation; null without labels. */
  actions(slot: number): VmAction[] | null {
    if (this.actionCache.has(slot)) return this.actionCache.get(slot)!;
    let a: VmAction[] | null = null;
    if (this.labels && this.tl.playerAnimEvents) {
      a = buildVmActions(slot, this.tl.playerAnimEvents(slot), this.tl.shots, this.tl.sounds, this.labels);
    }
    this.actionCache.set(slot, a);
    return a;
  }

  /** Shoot animations of a player's model (the start of a *_shoot_* sequence that is not a grenade,
   *  knife or bomb), or null without labels. */
  shootAnimations(slot: number): number[] | null {
    if (!this.labels || !this.tl.playerAnimEvents) return null;
    const out: number[] = [];
    for (const a of this.tl.playerAnimEvents(slot)) {
      const names = this.labels(a.model);
      if (!names) return null;
      const label = (names[a.sequence] ?? '').toLowerCase();
      if (/_shoot_/.test(label) && !/(grenade|knife|c4)$/.test(label)) out.push(a.time);
    }
    return out;
  }

  /** Every gun shot of a player in live rounds: shot events, plus shoot animations no event matches. */
  shots(slot: number): Shot[] {
    const hit = this.shotCache.get(slot);
    if (hit) return hit;
    const inLive = (t: number) => this.live.some((r) => t >= r.freezeEndTime && t <= r.endTime + 0.5);
    const raw: Omit<Shot, 'first' | 'spray' | 'inSpray'>[] = [];
    const events = this.tl.shots.filter((s) => s.slot === slot && !C.NOT_GUNS.includes(s.weapon) && inLive(s.time));
    for (const s of events) raw.push({ time: s.time, slot, weapon: s.weapon, angles: s.angles, fromAnim: false, punch: s.punch ?? null });
    const anims = this.shootAnimations(slot) ?? [];
    let j = 0;
    for (const t of anims) {
      if (!inLive(t)) continue;
      while (j < events.length && events[j].time < t - C.ANIM_SHOT_MATCH) j++;
      if (j < events.length && Math.abs(events[j].time - t) <= C.ANIM_SHOT_MATCH) continue;
      const p = this.state(slot, t);
      if (!p || !p.weapon || C.NOT_GUNS.includes(p.weapon)) continue;
      raw.push({ time: t, slot, weapon: p.weapon, angles: [...p.viewAngles], fromAnim: true, punch: null });
    }
    raw.sort((a, b) => a.time - b.time);
    const out: Shot[] = [];
    let spray = -1, inSpray = 0;
    for (let i = 0; i < raw.length; i++) {
      const s = raw[i], prev = raw[i - 1];
      const gap = prev ? s.time - prev.time : Infinity;
      const sameGun = prev && prev.weapon === s.weapon;
      const first = s.punch ? s.punch[0] === 0 && s.punch[1] === 0 : !sameGun || gap > C.FIRST_BULLET_GAP;
      // HLTV frame times jitter by up to a frame, so a spray allows half a gap more
      if (!sameGun || gap > C.SPRAY_GAP * 1.5) { spray++; inSpray = 0; } else inSpray++;
      out.push({ ...s, first: first || !sameGun, spray, inSpray });
    }
    this.shotCache.set(slot, out);
    return out;
  }

  /** The reload in progress at t: start, the weapon and when it would end (cut short by a shot,
   *  a weapon switch or a throw), or null. */
  reloadAt(slot: number, t: number): { start: number; end: number; weapon: string; firedBefore: number } | null {
    const acts = this.actions(slot);
    if (!acts) return null;
    for (let i = acts.length - 1; i >= 0; i--) {
      const a = acts[i];
      if (a.time > t) continue;
      if (a.kind !== 'reload') {
        if (a.kind === 'shoot' || a.kind === 'draw' || a.kind === 'throw' || a.kind === 'knife' || a.kind === 'stab') return null;
        continue;
      }
      const weapon = (a.weaponModel ?? '').replace(/^models\/p_/, '').replace(/\.mdl$/, '');
      const full = C.RELOAD_TIME[weapon] ?? (C.SHOTGUNS.includes(weapon) ? C.SHOTGUN_RELOAD_START + C.SHOTGUN_RELOAD_SHELL * Math.max(1, a.n) : 2.5);
      const end = a.time + full;
      return t <= end ? { start: a.time, end, weapon, firedBefore: a.n } : null;
    }
    return null;
  }

  /** The weapon in hand at t. */
  weapon(slot: number, t: number): string | null {
    return this.tl.playerAt(slot, t)?.weapon ?? null;
  }

  // ------------------------------------------------------------------ sight

  /** The moment's doors and crates (no players), sampled every 0.25 s, and the world built from them. */
  private worldAt(t: number): ReturnType<typeof bulletWorld> | null {
    const key = Math.round(t * 4);
    let s = this.snapCache.get(key);
    if (!s) {
      if (this.snapCache.size > 64) this.snapCache.clear();
      const snap = { ...this.tl.sample(key / 4), players: [] };
      s = { snap, world: this.map?.traceModel ? bulletWorld(this.map, snap, 0) : null };
      this.snapCache.set(key, s);
    }
    return s.world;
  }

  /** Nothing solid (world, doors, crates) and no dense smoke on the line a -> b. Without a map only
   *  the smoke is checked. */
  clearLine(a: Vec3, b: Vec3, t: number): boolean {
    if (this.map) {
      const world = this.map.traceModel ? this.worldAt(t) : null;
      const hit = world ? world.trace(a, b) : this.map.traceLine(a, b).fraction < 1 ? true : null;
      if (hit) return false;
    }
    return this.smoke.insideLength(a, b, t, this.map) < C.SMOKE_BLOCKS;
  }

  /** Field of view of a player at t (zoomed rifles see less). */
  fov(slot: number, t: number): number {
    const own = this.own && slot === this.slot ? this.tl.recorderViewAt?.(t)?.fov : null;
    return own ?? this.tl.fovAt?.(slot, t) ?? 90;
  }

  /** The target's head or chest is inside the viewer's view and on a clear line from his eye;
   *  the viewer is not blind. Returns the point seen or null. */
  sees(viewer: number, target: number, t: number): Vec3 | null {
    const v = this.state(viewer, t), p = this.state(target, t);
    if (!v || !p) return null;
    if (this.blind(viewer, t) > C.BLIND_ALPHA) return null;
    const eye = this.eye(v);
    const fov = this.fov(viewer, t);
    const halfW = fov >= 90 ? C.VIEW_HALF_WIDTH : (Math.atan(Math.tan((fov * Math.PI) / 360)) * 180) / Math.PI;
    const halfH = (Math.atan(Math.tan((halfW * Math.PI) / 180) * 0.75) * 180) / Math.PI;
    for (const pt of [this.head(p), this.chest(p)]) {
      const [pitch, yaw] = anglesTo(eye, pt);
      if (Math.abs(wrapDegrees(yaw - v.viewAngles[1])) > halfW || Math.abs(pitch - v.viewAngles[0]) > halfH) continue;
      if (this.clearLine(eye, pt, t)) return pt;
    }
    return null;
  }

  /** A clear line from the target's eye to the player's head or chest, wherever either looks
   *  (the player is exposed to the target). */
  exposed(slot: number, to: number, t: number): boolean {
    const p = this.state(slot, t), e = this.state(to, t);
    if (!p || !e) return false;
    const eye = this.eye(e);
    return this.clearLine(eye, this.head(p), t) || this.clearLine(eye, this.chest(p), t);
  }

  /** Every time a target came into a viewer's view in a round (after freeze time, until either died). */
  spots(viewer: number, target: number, r: RoundInfo): Spot[] {
    const key = `${viewer}:${target}:${r.number}`;
    const hit = this.spotCache.get(key);
    if (hit) return hit;
    const out: Spot[] = [];
    let cur: Spot | null = null;
    let lastSeen = -Infinity;
    for (let t = r.freezeEndTime; t <= r.endTime; t += C.SIGHT_STEP) {
      const pt = this.sees(viewer, target, t);
      if (pt) {
        if (!cur || t - lastSeen > C.SPOT_GAP) {
          const v = this.state(viewer, t)!, p = this.state(target, t)!;
          const eye = this.eye(v), head = this.head(p);
          const [pitch, yaw] = anglesTo(eye, head);
          cur = {
            viewer, target, start: t, end: t, err: angleBetween(v.viewAngles[0], v.viewAngles[1], pitch, yaw),
            errPitch: v.viewAngles[0] - pitch, errYaw: wrapDegrees(v.viewAngles[1] - yaw), dist: this.dist(eye, head),
          };
          out.push(cur);
        }
        cur.end = t;
        lastSeen = t;
      }
    }
    this.spotCache.set(key, out);
    return out;
  }

  /** All enemies' spots by the player in a round, in time order. */
  mySpots(r: RoundInfo): Spot[] {
    const enemies = this.tl.players.filter((p) => this.team(p.slot, r.freezeEndTime + 0.1) !== this.side(r)
      && (this.team(p.slot, r.freezeEndTime + 0.1) === 'T' || this.team(p.slot, r.freezeEndTime + 0.1) === 'CT'));
    return enemies.flatMap((e) => this.spots(this.slot, e.slot, r)).sort((a, b) => a.start - b.start);
  }

  /** Angle in degrees from a shot's line to the target's head or chest, whichever is nearer. */
  aimError(shot: { angles: Vec3; time: number; slot: number }, target: number): number | null {
    const v = this.state(shot.slot, shot.time), p = this.state(target, shot.time);
    if (!v || !p) return null;
    const eye = this.eye(v);
    let best = Infinity;
    for (const pt of [this.head(p), this.chest(p)]) {
      const [pitch, yaw] = anglesTo(eye, pt);
      best = Math.min(best, angleBetween(shot.angles[0], shot.angles[1], pitch, yaw));
    }
    return best;
  }

  /** The enemy a shot was aimed at (within AIMED_AT of head or chest, nearest first), or null. */
  targetOf(shot: Shot): { slot: number; err: number; dist: number } | null {
    let best: { slot: number; err: number; dist: number } | null = null;
    const v = this.state(shot.slot, shot.time);
    if (!v) return null;
    const enemyTeam = this.team(shot.slot, shot.time) === 'T' ? 'CT' : 'T';
    for (const e of this.tl.aliveAt(enemyTeam, shot.time)) {
      const err = this.aimError(shot, e);
      const p = this.state(e, shot.time);
      if (err === null || !p || err > C.AIMED_AT) continue;
      if (!best || err < best.err) best = { slot: e, err, dist: this.dist(this.eye(v), p.origin) };
    }
    return best;
  }

  // ------------------------------------------------------------------ blindness

  private fadesOf(slot: number): ScreenFadeEvent[] {
    if (this.own && slot === this.slot) return this.tl.screenFades.filter((f) => f.color[0] > 200 && f.color[1] > 200 && f.color[2] > 200);
    return this.flash ? this.flash.fades(slot) : [];
  }

  /** How white a player's screen was at t from flashes (0..1). */
  blind(slot: number, t: number): number {
    let a = 0;
    for (const f of this.fadesOf(slot)) {
      if (f.time > t) break;
      const k = f.color[3] / 255;
      const into = t - f.time;
      if (into <= f.hold) a = Math.max(a, k);
      else if (into <= f.hold + f.duration) a = Math.max(a, k * (1 - (into - f.hold) / f.duration));
    }
    return a;
  }

  /** Seconds a player's screen stayed whiter than BLIND_ALPHA from a flash that went off at t. */
  blindSecondsFrom(slot: number, t: number): number {
    const f = this.fadesOf(slot).find((x) => x.time >= t - 0.02 && x.time <= t + 0.15);
    if (!f) return 0;
    const k = f.color[3] / 255;
    if (k <= C.BLIND_ALPHA) return 0;
    return f.hold + f.duration * (1 - C.BLIND_ALPHA / k);
  }

  // ------------------------------------------------------------------ health and damage

  /** Health drops of a player in a round (sampled every SIGHT_STEP), with the likely cause. */
  healthDrops(slot: number, r: RoundInfo): HealthDrop[] {
    const key = `${slot}:${r.number}`;
    const hit = this.dropCache.get(key);
    if (hit) return hit;
    const out: HealthDrop[] = [];
    let prev = this.health(slot, r.freezeEndTime);
    for (let t = r.freezeEndTime + C.SIGHT_STEP; t <= r.endTime + 0.5; t += C.SIGHT_STEP) {
      const h = this.health(slot, t);
      if (h !== null && prev !== null && h < prev) out.push({ time: t, slot, before: prev, after: h, ...this.causeOf(slot, t) });
      if (h !== null) prev = h;
      if (h === 0) break;
    }
    this.dropCache.set(key, out);
    return out;
  }

  private causeOf(slot: number, t: number): { by: number | null; how: HealthDrop['how'] } {
    const team = this.team(slot, t);
    const g = this.grenades().find((x) => x.kind === 'hegrenade' && x.time >= t - 0.15 && x.time <= t + 0.02);
    if (g) return { by: g.owner, how: 'grenade' };
    let best: { by: number; err: number } | null = null;
    for (const s of this.tl.shots) {
      if (s.time < t - 0.3 || s.time > t + 0.02 || s.slot === slot || this.team(s.slot, s.time) === team) continue;
      const err = this.aimError({ angles: s.angles, time: s.time, slot: s.slot }, slot);
      if (err !== null && (!best || err < best.err)) best = { by: s.slot, err };
    }
    return best ? { by: best.by, how: 'shot' } : { by: null, how: 'unknown' };
  }

  // ------------------------------------------------------------------ grenades

  /** Every grenade that went off in a live round, with its thrower when the demo tells. */
  grenades(): Grenade[] {
    if (this.grenadeList) return this.grenadeList;
    const out: Grenade[] = [];
    const inLive = (t: number) => this.live.some((r) => t >= r.freezeEndTime && t <= r.endTime + 3);
    for (const e of this.tl.effects) {
      if (!inLive(e.time)) continue;
      // an HE sends two explosions at once (the fireball fexplo.spr, then eexplo.spr): count the fireball
      if (e.type === 'flashbang' || (e.type === 'explosion' && /fexplo/i.test(String(e.data?.sprite ?? '')))) {
        const kind = e.type === 'flashbang' ? 'flashbang' : 'hegrenade';
        out.push({ kind, time: e.time, origin: e.origin, owner: this.ownerAt(e.time, e.origin, Number(e.data?.entity ?? 0), kind), thrown: null });
      }
    }
    // one smoke grenade sends several first puffs and can make several clouds: one grenade per
    // grenade entity (or, without one, per place and smoke lifetime)
    const smokes: { g: Grenade; entity: number | null }[] = [];
    for (const c of this.smoke.clouds) {
      if (!inLive(c.start)) continue;
      const o = c.anchors[0].o;
      const ent = this.grenadeEntityAt(c.start, o, 0, 'smokegrenade');
      const same = smokes.find((k) => c.start - k.g.time < SMOKE_LIFE
        && (ent && k.entity !== null ? k.entity === ent.index : this.dist(k.g.origin, o) < 150));
      if (same) continue;
      const g: Grenade = { kind: 'smokegrenade', time: c.start, origin: o, owner: ent?.owner ?? null, thrown: null };
      smokes.push({ g, entity: ent?.index ?? null });
      out.push(g);
    }
    out.sort((a, b) => a.time - b.time);
    // the thrower's throw animation: the last throw of that kind before it went off
    for (const g of out) {
      const cands: { slot: number; t: number }[] = [];
      for (const p of this.tl.players) {
        const acts = g.owner === null || g.owner === p.slot ? this.actions(p.slot) : null;
        for (const a of acts ?? []) {
          if (a.kind === 'throw' && (a.weaponModel ?? '').includes(g.kind) && a.time <= g.time && g.time - a.time <= 5) cands.push({ slot: p.slot, t: a.time });
        }
      }
      cands.sort((a, b) => b.t - a.t);
      if (g.owner === null && cands.length) g.owner = cands[0].slot;
      g.thrown = cands.find((c) => c.slot === g.owner)?.t ?? null;
    }
    this.grenadeList = out;
    return out;
  }

  private ownerAt(t: number, origin: Vec3, entity: number, kind: string): number | null {
    return this.grenadeEntityAt(t, origin, entity, kind)?.owner ?? null;
  }

  /** The grenade entity just before it went off, and the player who threw it. */
  private grenadeEntityAt(t: number, origin: Vec3, entity: number, kind: string): { index: number; owner: number } | null {
    for (const dt of [0.02, 0.06, 0.12]) {
      const ents = this.tl.sample(t - dt).entities;
      const g = ents.find((e) => entity > 0 && e.index === entity && GRENADE_MODEL.test(e.model))
        ?? ents.find((e) => e.model.includes(kind) && this.dist(e.origin, origin) < 120);
      if (g && g.owner >= 1 && g.owner <= this.tl.info.maxClients) return { index: g.index, owner: g.owner };
    }
    return null;
  }

  /** Grenades the player threw in a round. */
  myGrenades(r: RoundInfo, kind?: Grenade['kind']): Grenade[] {
    return this.grenades().filter((g) => g.owner === this.slot && g.time >= r.freezeEndTime && g.time <= r.endTime + 3 && (!kind || g.kind === kind));
  }

  // ------------------------------------------------------------------ data needs

  private workOutNeeds(): Record<NeedId, NeedState> {
    const tl = this.tl;
    const ok = (reason = ''): NeedState => ({ ok: true, reason });
    const no = (reason: string): NeedState => ({ ok: false, reason });
    // share of the player's live time with a known value
    const share = (slots: number[], get: (s: number, t: number) => unknown): number => {
      let n = 0, known = 0;
      for (const r of this.live) {
        for (let t = r.freezeEndTime + 1; t < r.endTime; t += 2) {
          for (const s of slots) {
            const p = tl.playerAt(s, t);
            if (!p || !p.alive) continue;
            n++;
            if (get(s, t) !== null && get(s, t) !== undefined) known++;
          }
        }
      }
      return n ? known / n : 0;
    };
    const myTeam = this.me.team;
    const mates = tl.players.filter((p) => p.team === myTeam && p.slot !== this.slot).map((p) => p.slot);
    const foes = tl.players.filter((p) => (p.team === 'T' || p.team === 'CT') && p.team !== myTeam).map((p) => p.slot);
    const presence = share([this.slot], (s, t) => (tl.playerAt(s, t)?.present ? true : null));
    const labelsOk = this.actions(this.slot) !== null;
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const ownHealth = share([this.slot], (s, t) => this.health(s, t));
    const foeHealth = share(foes, (s, t) => this.health(s, t));
    const mateHealth = share(mates, (s, t) => this.health(s, t));
    const money = share([this.slot, ...mates], (s, t) => this.money(s, t));
    const shotsOk = tl.shots.some((s) => s.slot === this.slot) || labelsOk;
    return {
      'map': this.map ? ok() : no('The map file was not found, so lines of sight and flashes cannot be traced.'),
      'animations': labelsOk ? ok() : no('The player models were not found, so reloads, throws and weapon switches are unknown.'),
      'player-present': presence >= 0.9 ? ok() : no(`You are in the demo's data only ${pct(presence)} of your live time.`),
      'enemy-positions': this.hltv || this.own ? ok() : no('This is another player\'s recording: enemies out of that player\'s view are missing.'),
      'own-health': ownHealth >= 0.9 ? ok() : no(`Your health is known only ${pct(ownHealth)} of the time.`),
      'enemy-health': foeHealth >= 0.9 ? ok() : no(this.hltv ? `Enemy health is known only ${pct(foeHealth)} of the time.` : 'A player\'s own recording does not show enemy health.'),
      'teammate-health': mateHealth >= 0.9 ? ok() : no(`Teammates' health is known only ${pct(mateHealth)} of the time.`),
      'money': money >= 0.9 ? ok() : no(`Money of your team is known only ${pct(money)} of the time.`),
      'own-inventory': this.own && tl.weaponMenu ? ok() : no('Which grenades you carried is only in your own recording (an HLTV demo shows only the weapon in hand). The site\'s Unused rate will be shown as a match total instead.'),
      'grenade-owners': ok(),
      'shots': shotsOk ? ok() : no('The demo has no shots for you.'),
    };
  }

  /** Direction a player looks (unit vector). */
  forward(p: PlayerState): Vec3 {
    return angleVectors(p.viewAngles).forward;
  }
}
