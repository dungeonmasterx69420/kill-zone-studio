// Automatic highlights for every player: multi-kills, clutches and special single kills
// (headshot, wallbang, noscope, through smoke, jump shot). Pure functions of the timeline and,
// when given, the map (for line traces). Tuning lives in ./config.ts.
import type { DemoTimeline, KillEvent, PlayerState, RoundInfo, ShotEvent, Team, Vec3 } from '../contract/types.ts';
import type { MapModel } from '../contract/modules.ts';
import type { Highlight, HighlightKill, HighlightKind, KillTag } from './types.ts';
import {
  CLIP_PAD_AFTER, CLIP_PAD_BEFORE, CLUTCH_MAX_LEAD, CLUTCH_MIN_ENEMIES, KILL_TAG_LABEL, MULTIKILL_GAP, SPECIAL_KILLS,
} from './config.ts';
import { coverageOf, multiKillLabel } from '../demo/analysis.ts';

type Tracer = Pick<MapModel, 'traceLine'>;

// ---------------------------------------------------------------- kill tags

/** Guns that fire bullets (DeathMsg weapon names). Knife, grenade and world kills are not here. */
const GUNS = new Set([
  'p228', 'scout', 'xm1014', 'mac10', 'aug', 'elite', 'fiveseven', 'ump45', 'sg550', 'galil', 'famas', 'usp',
  'glock18', 'glock', 'awp', 'mp5navy', 'm249', 'm3', 'm4a1', 'tmp', 'g3sg1', 'deagle', 'sg552', 'ak47', 'p90',
]);
const SNIPERS = new Set(['awp', 'scout', 'g3sg1', 'sg550']);
const ALL_TAGS: KillTag[] = ['headshot', 'wallbang', 'noscope', 'smoke', 'jump'];

/** Eye height above the entity origin (the hull centre). */
const EYE_STAND = 17;
const EYE_DUCK = 12;
/** CS player models: gait sequences 6 "jump" and 7 "longjump" are only played after a real jump. */
const GAIT_JUMP = 6, GAIT_LONGJUMP = 7;

/** Look for the killer's shot this long before the kill message. */
const SHOT_WINDOW = 0.5;
/** A trace that stops this close to the victim point still counts as reaching it. */
const WALL_TOLERANCE = 6;
/** The victim is checked at these times before the kill: lag compensation lets a shooter hit a
 *  player who has just stepped behind cover, so he must be hidden at all of them. */
const WALL_LOOKBACK = [0.02, 0.12, 0.25];
/** How far a bullet of each gun gets through the world (the game's penetration power per bullet
 *  type: .45 15, 9 mm 21, .357 25, .50 and 5.7 mm 30, 5.56 mm 35, 7.62 mm 39, .338 45). Shotguns do
 *  not go through walls. Thicker world between the two means the positions are off: no tag. */
const PENETRATION: Record<string, number> = {
  usp: 15, mac10: 15, ump45: 15,
  glock18: 21, glock: 21, mp5navy: 21, tmp: 21, elite: 21,
  p228: 25,
  deagle: 30, p90: 30, fiveseven: 30,
  m4a1: 35, famas: 35, galil: 35, sg552: 35, aug: 35, sg550: 35, m249: 35,
  ak47: 39, scout: 39, g3sg1: 39,
  awp: 45,
};
/** Allowance on top of the penetration power for positions that are a few units off. */
const WALL_SLACK = 6;
/** The killer's eye is also tried this many units up, down and to each side. */
const EYE_SLACK = 4;

/** Noscope: the fov must be 90 from this long before the shot to this long after the kill. HLTV fov
 *  messages can arrive a frame late (a scope in shows up in the kill's own frame). */
const SCOPE_BEFORE = 0.4;
const SCOPE_AFTER = 0.15;

/** Smoke as the renderer draws it (src/render/effects.ts, the game's own layout): a ring of puffs
 *  90..110 units around the grenade at 45..60 units up lasts 30.2 s from its first smoke event, each
 *  175..225 across; the thrown puffs further out are thinner and not counted. */
const SMOKE_LIFE = 30.2;
const SMOKE_ANCHOR_SPAN = 3.5;
/** The dense part of a cloud: a cylinder around the grenade. Smaller than the drawn puffs on purpose. */
const SMOKE_RADIUS = 150;
const SMOKE_BOTTOM = -30;
const SMOKE_TOP = 150;
/** Count a cloud only once it has grown (seconds after its first event) and before it thins out. */
const SMOKE_GROWN = 1;
const SMOKE_THIN = 5;
/** The line must run at least this far inside the smoke. */
const SMOKE_MIN_INSIDE = 32;

/** Jump shot: no ground within this far below the standing feet (origin - 36), under the hull centre
 *  and its four corners. */
const GROUND_GAP = 4;
const HULL_HALF = 15;
/** Jump shot: height is sampled this long before and after the shot; in the air the three heights
 *  bend down (gravity 800: z(-h) + z(+h) - 2 z(0) = -800 h^2 = -8). On the ground, landing, or on a
 *  ladder they do not. */
const ARC_STEP = 0.1;
const ARC_BEND = -4;
const ARC_BEND_NO_MAP = -6;

interface SmokeCloud { start: number; anchors: { t: number; o: Vec3 }[]; grounded: { t: number; o: Vec3 }[] | null }

interface TlCache {
  shots: Map<number, ShotEvent[]>;
  clouds: SmokeCloud[];
  groundedFor: Tracer | null;
}
const caches = new WeakMap<DemoTimeline, TlCache>();

function cacheOf(tl: DemoTimeline): TlCache {
  let c = caches.get(tl);
  if (c) return c;
  const shots = new Map<number, ShotEvent[]>();
  for (const s of tl.shots) {
    let l = shots.get(s.slot);
    if (!l) shots.set(s.slot, (l = []));
    l.push(s);
  }
  for (const l of shots.values()) l.sort((a, b) => a.time - b.time);
  c = { shots, clouds: smokeClouds(tl), groundedFor: null };
  caches.set(tl, c);
  return c;
}

/** Smoke grenades from the smoke events, grouped the same way the renderer groups them. */
function smokeClouds(tl: DemoTimeline): SmokeCloud[] {
  const clouds: (SmokeCloud & { lastT: number; lastO: Vec3 })[] = [];
  const events = tl.effects.filter((e) => e.type === 'smoke').sort((a, b) => a.time - b.time);
  for (const e of events) {
    const d = e.data ?? {};
    const first = Number(d.bparam2 ?? 1) === 0;
    let c = first ? undefined : clouds.find((k) => e.time - k.lastT <= 1.6
      && Math.hypot(e.origin[0] - k.lastO[0], e.origin[1] - k.lastO[1]) <= 400);
    if (!c) {
      c = { start: e.time, anchors: [], grounded: null, lastT: e.time, lastO: e.origin };
      clouds.push(c);
    }
    c.lastT = e.time;
    c.lastO = e.origin;
    if (e.time - c.start <= SMOKE_ANCHOR_SPAN || c.anchors.length === 0) {
      const ox = Number(d.fparam1 ?? 0) || 0, oy = Number(d.fparam2 ?? 0) || 0;
      c.anchors.push({ t: e.time, o: [e.origin[0] + ox, e.origin[1] + oy, e.origin[2]] });
    }
  }
  return clouds.map(({ start, anchors }) => ({ start, anchors, grounded: null }));
}

/** The killer's last shot in the SHOT_WINDOW before the kill (any weapon), or null. */
function lastShot(c: TlCache, kill: KillEvent): ShotEvent | null {
  const l = c.shots.get(kill.killer);
  if (!l) return null;
  for (let i = l.length - 1; i >= 0; i--) {
    const s = l[i];
    if (s.time > kill.time + 0.02) continue;
    if (s.time < kill.time - SHOT_WINDOW) break;
    return s;
  }
  return null;
}

function add(a: Vec3, x: number, y: number, z: number): Vec3 {
  return [a[0] + x, a[1] + y, a[2] + z];
}

/** Player state only when the entity was in the demo at that moment (else positions are stale). */
function presentAt(tl: DemoTimeline, slot: number, t: number): PlayerState | null {
  const p = tl.playerAt(slot, t);
  return p && p.present ? p : null;
}

/** The killer's eye at the shot: the shot event's origin (the shooter's origin as the server sent it)
 *  when there is one, else his interpolated origin. */
function killerEye(tl: DemoTimeline, kill: KillEvent, shot: ShotEvent | null, at: number): Vec3 | null {
  const p = presentAt(tl, kill.killer, at);
  if (!p) return null;
  const o = shot ? shot.origin : p.origin;
  return add(o, 0, 0, p.ducking ? EYE_DUCK : EYE_STAND);
}

/** Points on the victim's body: legs, pelvis, chest, neck, head, top of the head, and both shoulders. */
function bodyPoints(p: PlayerState, from: Vec3): Vec3[] {
  const o = p.origin;
  const zs = p.ducking ? [-10, 0, 6, 12, 16] : [-18, 0, 10, 20, 28, 33];
  const pts = zs.map((z) => add(o, 0, 0, z));
  // shoulders: sideways to the line of fire
  const dx = o[0] - from[0], dy = o[1] - from[1];
  const len = Math.hypot(dx, dy) || 1;
  const sx = (-dy / len) * 10, sy = (dx / len) * 10;
  const zc = p.ducking ? 6 : 10;
  pts.push(add(o, sx, sy, zc), add(o, -sx, -sy, zc));
  return pts;
}

/** true = the world hides the point, false = a clear line, null = cannot tell (eye inside a wall). */
function hidden(map: Tracer, eye: Vec3, pt: Vec3): boolean | null {
  const r = map.traceLine(eye, pt);
  if (r.fraction >= 1) return false;
  if (r.fraction <= 0) return null;
  const left = Math.hypot(pt[0] - r.endPos[0], pt[1] - r.endPos[1], pt[2] - r.endPos[2]);
  return left > WALL_TOLERANCE;
}

/** Wallbang: every point of the victim's body is behind the world, seen from the killer's eye, at the
 *  kill and a little before it, and the world in between is thin enough for that gun. The eye is
 *  also tried a few units off each way, so a line that only grazes a corner or a box top does not
 *  count. Doors, glass and other brush entities are not checked (only the world),
 *  so a kill through those is not tagged. */
function isWallbang(tl: DemoTimeline, kill: KillEvent, map: Tracer, eye: Vec3, shotTime: number): boolean {
  const power = PENETRATION[kill.weapon] ?? 0;
  if (!power) return false;
  const victim = presentAt(tl, kill.victim, kill.time - WALL_LOOKBACK[0]);
  if (!victim) return false;
  // all the world between them (first wall in front to last wall behind) must be thin
  const chest = add(victim.origin, 0, 0, victim.ducking ? 6 : 10);
  const len = Math.hypot(chest[0] - eye[0], chest[1] - eye[1], chest[2] - eye[2]);
  const front = map.traceLine(eye, chest).fraction, behind = map.traceLine(chest, eye).fraction;
  if ((1 - behind - front) * len > power + WALL_SLACK) return false;
  // the eye a few units off each way, and where the killer's interpolated origin puts it
  const dx = chest[0] - eye[0], dy = chest[1] - eye[1];
  const h = Math.hypot(dx, dy) || 1;
  const sx = (-dy / h) * EYE_SLACK, sy = (dx / h) * EYE_SLACK;
  const eyes = [eye, add(eye, 0, 0, EYE_SLACK), add(eye, 0, 0, -EYE_SLACK), add(eye, sx, sy, 0), add(eye, -sx, -sy, 0)];
  const k = presentAt(tl, kill.killer, shotTime);
  if (k) eyes.push(add(k.origin, 0, 0, k.ducking ? EYE_DUCK : EYE_STAND));
  for (const back of WALL_LOOKBACK) {
    const v = presentAt(tl, kill.victim, kill.time - back);
    if (!v || !v.alive) {
      if (back === WALL_LOOKBACK[0]) return false;
      continue;
    }
    for (const e of eyes) {
      for (const pt of bodyPoints(v, e)) {
        if (hidden(map, e, pt) !== true) return false;
      }
    }
  }
  return true;
}

/** Noscope: a sniper rifle fired at field of view 90. Only known from HLTV fov messages, or from the
 *  recorder's own camera when the recorder is the killer; otherwise unknown and not tagged. */
function isNoscope(tl: DemoTimeline, kill: KillEvent, shotTime: number): boolean {
  if (!SNIPERS.has(kill.weapon)) return false;
  if (tl.fovAt && tl.fovAt(kill.killer, shotTime - SCOPE_BEFORE) !== null) {
    for (let t = shotTime - SCOPE_BEFORE; t <= kill.time + SCOPE_AFTER; t += 0.01) {
      const f = tl.fovAt(kill.killer, t);
      if (f === null || f < 90) return false;
    }
    return true;
  }
  // The recorder's own camera. Its fov is the server's, on the server's clock like the kill message
  // (the recorder's own shot events run ahead by his ping), and the shot sets it back to 90 (AWP,
  // Scout): look before the kill.
  for (let t = kill.time - SCOPE_BEFORE; t <= kill.time - 0.02; t += 0.03) {
    const pov = tl.sample(t).pov;
    if (!pov || pov.spectating || pov.viewEntity !== kill.killer) return false;
    if (pov.fov < 90) return false;
  }
  return true;
}

/** Through smoke: the line from the killer's eye to the victim's chest runs at least SMOKE_MIN_INSIDE
 *  units through the dense part of a smoke cloud that was up at the kill. */
function isThroughSmoke(tl: DemoTimeline, c: TlCache, kill: KillEvent, map: Tracer | null, eye: Vec3, victim: Vec3): boolean {
  const t = kill.time;
  const active = c.clouds.filter((s) => t >= s.start + SMOKE_GROWN && t <= s.start + SMOKE_LIFE - SMOKE_THIN);
  if (!active.length) return false;
  if (map && c.groundedFor !== map) {
    for (const s of c.clouds) s.grounded = null;
    c.groundedFor = map;
  }
  const anchors: Vec3[] = [];
  for (const s of active) {
    if (map && !s.grounded) {
      // like the renderer: puffs do not start in mid-air
      const g = s.anchors.filter((a) => map.traceLine(add(a.o, 0, 0, 8), add(a.o, 0, 0, -48)).fraction < 1);
      s.grounded = g.length ? g : [s.anchors[s.anchors.length - 1]];
    }
    anchors.push((s.grounded ?? s.anchors)[0].o); // the cloud centres on the grenade where it went off
  }
  if (!anchors.length) return false;
  const len = Math.hypot(victim[0] - eye[0], victim[1] - eye[1], victim[2] - eye[2]);
  const step = 4;
  const n = Math.max(1, Math.ceil(len / step));
  let inside = 0;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const x = eye[0] + (victim[0] - eye[0]) * f, y = eye[1] + (victim[1] - eye[1]) * f, z = eye[2] + (victim[2] - eye[2]) * f;
    for (const a of anchors) {
      const dz = z - a[2];
      if (dz < SMOKE_BOTTOM || dz > SMOKE_TOP) continue;
      if ((x - a[0]) ** 2 + (y - a[1]) ** 2 <= SMOKE_RADIUS * SMOKE_RADIUS) { inside++; break; }
    }
  }
  return inside * (len / n) >= SMOKE_MIN_INSIDE;
}

/** Jump shot: the killer was in the air at the shot. He shows the jump animation (CS plays it only
 *  after a real jump, never on a ladder or when walking off a ledge) and his height bends down like a
 *  fall over the shot. With a map also no ground under the hull centre or any corner within
 *  GROUND_GAP below the standing feet (so a ducked player on the ground never counts). The trace sees
 *  only the world, so standing on a box that is a brush entity looks like air: the bend rules that out. */
function isJumpShot(tl: DemoTimeline, slot: number, t: number, map: Tracer | null): boolean {
  const p = presentAt(tl, slot, t);
  if (!p || (p.gaitSequence !== GAIT_JUMP && p.gaitSequence !== GAIT_LONGJUMP)) return false;
  const a = presentAt(tl, slot, t - ARC_STEP), b = presentAt(tl, slot, t + ARC_STEP);
  if (!a || !b) return false;
  const bend = a.origin[2] + b.origin[2] - 2 * p.origin[2];
  if (bend > (map ? ARC_BEND : ARC_BEND_NO_MAP)) return false;
  if (!map) return true;
  const o = p.origin;
  const depth = 36 + GROUND_GAP;
  for (const [x, y] of [[0, 0], [HULL_HALF, HULL_HALF], [HULL_HALF, -HULL_HALF], [-HULL_HALF, HULL_HALF], [-HULL_HALF, -HULL_HALF]]) {
    if (map.traceLine(add(o, x, y, 0), add(o, x, y, -depth)).fraction < 1) return false;
  }
  return true;
}

/** Special-kill tags of one kill, in the order headshot, wallbang, noscope, smoke, jump.
 *  Conservative: a tag the data cannot show is left off. */
export function killTags(tl: DemoTimeline, kill: KillEvent, map?: Tracer | null): KillTag[] {
  const tags = new Set<KillTag>();
  if (kill.headshot) tags.add('headshot');
  if (GUNS.has(kill.weapon) && kill.killer > 0 && kill.victim > 0 && kill.killer !== kill.victim) {
    const c = cacheOf(tl);
    const shot = lastShot(c, kill);
    const shotTime = shot ? Math.min(shot.time, kill.time) : kill.time - 0.02;
    const eye = killerEye(tl, kill, shot, shotTime);
    const victim = presentAt(tl, kill.victim, kill.time - 0.02);
    if (map && eye && victim && isWallbang(tl, kill, map, eye, shotTime)) tags.add('wallbang');
    if (isNoscope(tl, kill, shotTime)) tags.add('noscope');
    if (eye && victim && isThroughSmoke(tl, c, kill, map ?? null, eye, add(victim.origin, 0, 0, victim.ducking ? 6 : 10))) tags.add('smoke');
    if (isJumpShot(tl, kill.killer, shotTime, map ?? null)) tags.add('jump');
  }
  return ALL_TAGS.filter((t) => tags.has(t));
}

// ---------------------------------------------------------------- highlights

/** Same rule as countsAsKill in src/demo/analysis.ts: no suicides, world kills or team kills. */
function countsAsKill(k: KillEvent): boolean {
  return k.killer > 0 && k.victim > 0 && k.killer !== k.victim && !k.teamKill;
}

function enemyOf(team: Team): Team | null {
  return team === 'T' ? 'CT' : team === 'CT' ? 'T' : null;
}

interface Clutch { slot: number; moment: number; enemies: number }

/** Clutches of a won round: the moment a teammate's death left one player alone on the winning team
 *  against CLUTCH_MIN_ENEMIES or more, and he did not die before the round was decided. */
function clutchesOf(tl: DemoTimeline, round: RoundInfo, deaths: KillEvent[]): Clutch[] {
  const team = round.winner;
  const enemy = team ? enemyOf(team) : null;
  if (!team || !enemy) return [];
  const dead = new Set<number>();
  for (let i = 0; i < deaths.length; i++) {
    const k = deaths[i];
    dead.add(k.victim);
    // take every death at the same moment together
    if (i + 1 < deaths.length && deaths[i + 1].time === k.time) continue;
    if (k.time > round.endTime) break;
    const victimTeam = k.victimTeam === 'T' || k.victimTeam === 'CT' ? k.victimTeam : tl.teamAt(k.victim, k.time - 0.01);
    if (victimTeam !== team) continue;
    const at = k.time + 0.01;
    const mates = tl.aliveAt(team, at).filter((s) => !dead.has(s));
    if (mates.length > 1) continue;
    if (mates.length === 0) return [];
    const enemies = tl.aliveAt(enemy, at).filter((s) => !dead.has(s)).length;
    if (enemies < CLUTCH_MIN_ENEMIES) return [];
    const slot = mates[0];
    const diedLater = deaths.some((d) => d.victim === slot && d.time > k.time && d.time <= round.endTime);
    return diedLater ? [] : [{ slot, moment: k.time, enemies }];
  }
  return [];
}

function toHighlightKill(tl: DemoTimeline, k: KillEvent, map: Tracer | null | undefined): HighlightKill {
  return { time: k.time, victim: k.victim, weapon: k.weapon, headshot: k.headshot, tags: killTags(tl, k, map) };
}

/**
 * Automatic highlights of every player in the live rounds: multi-kills (kills with at most
 * MULTIKILL_GAP between them), clutches in won rounds, and single kills with a SPECIAL_KILLS tag.
 * Sorted by start, then slot.
 */
export function detectHighlights(tl: DemoTimeline, map?: Tracer | null): Highlight[] {
  const t0 = tl.info.startTime, t1 = tl.info.endTime;
  const clamp = (t: number) => Math.min(t1, Math.max(t0, t));
  const out: Highlight[] = [];
  const tagCache = new Map<KillEvent, HighlightKill>();
  const hk = (k: KillEvent) => {
    let h = tagCache.get(k);
    if (!h) tagCache.set(k, (h = toHighlightKill(tl, k, map)));
    return h;
  };

  const kills = tl.kills.slice().sort((a, b) => a.time - b.time);
  for (const round of tl.rounds) {
    if (round.warmup) continue;
    const inRound = kills.filter((k) => k.round === round.number);
    const minStart = round.freezeEndTime - 1;
    const clutches = clutchesOf(tl, round, inRound);
    const slots = new Set<number>();
    for (const k of inRound) if (countsAsKill(k)) slots.add(k.killer);
    for (const c of clutches) slots.add(c.slot);

    for (const slot of slots) {
      const mine = inRound.filter((k) => k.killer === slot && countsAsKill(k));
      const make = (kind: HighlightKind, badges: string[], ks: KillEvent[], start: number, end: number, idTime: number): Highlight => {
        const s = clamp(start), e = Math.max(clamp(end), s);
        const first = ks.length ? ks[0].time : idTime;
        return {
          id: `auto:${slot}:${round.number}:${kind}:${idTime.toFixed(2)}`,
          kind, badges, slot,
          playerName: tl.nameAt(slot, round.freezeEndTime) || tl.nameAt(slot, first),
          round: round.number, liveRound: round.liveNumber,
          kills: ks.map(hk),
          autoStart: s, autoEnd: e, start: s, end: e,
          cuts: [], removed: [], effects: [],
          coverage: coverageOf(tl, slot, s, e),
        };
      };

      // multi-kill groups
      const groups: KillEvent[][] = [];
      for (const k of mine) {
        const g = groups[groups.length - 1];
        if (g && k.time - g[g.length - 1].time <= MULTIKILL_GAP) g.push(k);
        else groups.push([k]);
      }
      const range = (g: KillEvent[]): [number, number] =>
        [Math.max(minStart, g[0].time - CLIP_PAD_BEFORE), g[g.length - 1].time + CLIP_PAD_AFTER];
      const used = new Set<KillEvent>();

      // clutch, with the multi-kills and kills it overlaps
      const clutch = clutches.find((c) => c.slot === slot);
      if (clutch) {
        const after = mine.filter((k) => k.time >= clutch.moment);
        const lead = after.length ? Math.max(clutch.moment, after[0].time - CLUTCH_MAX_LEAD) : clutch.moment;
        let start = Math.max(minStart, lead - CLIP_PAD_BEFORE);
        let end = round.endTime + CLIP_PAD_AFTER;
        for (let grew = true; grew;) {
          grew = false;
          for (const g of groups) {
            if (g.every((k) => used.has(k))) continue;
            const [gs, ge] = g.length >= 2 ? range(g) : [g[0].time, g[0].time];
            if (ge < start || gs > end) continue;
            for (const k of g) used.add(k);
            if (gs < start || ge > end) { start = Math.min(start, gs); end = Math.max(end, ge); grew = true; }
          }
        }
        const ks = mine.filter((k) => used.has(k));
        const badges = [`1v${clutch.enemies} clutch`];
        if (ks.length >= 2) badges.push(multiKillLabel(ks.length));
        out.push(make('clutch', badges, ks, start, end, ks.length ? ks[0].time : clutch.moment));
      }

      for (const g of groups) {
        if (g.length < 2 || g.some((k) => used.has(k))) continue;
        const [s, e] = range(g);
        for (const k of g) used.add(k);
        out.push(make('multi', [multiKillLabel(g.length)], g, s, e, g[0].time));
      }

      for (const k of mine) {
        if (used.has(k)) continue;
        const tags = hk(k).tags.filter((t) => SPECIAL_KILLS.includes(t));
        if (!tags.length) continue;
        const badges = SPECIAL_KILLS.filter((t) => tags.includes(t)).map((t) => KILL_TAG_LABEL[t]);
        out.push(make('special', badges, [k], Math.max(minStart, k.time - CLIP_PAD_BEFORE), k.time + CLIP_PAD_AFTER, k.time));
      }
    }
  }
  out.sort((a, b) => a.start - b.start || a.slot - b.slot);
  return out;
}
