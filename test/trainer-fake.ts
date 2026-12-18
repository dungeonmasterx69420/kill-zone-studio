// A small made-up timeline for the Trainer's rule tests (not a test file itself: run-all only runs
// *.test.ts). Slots 1..5 are T, 6..10 CT. Everyone stands still at x = slot * 100 looking along +X
// unless `state` says otherwise; everyone is alive from the round start until a kill names them.
import assert from 'node:assert/strict';
import type {
  DemoTimeline, EffectEvent, EntityState, KillEvent, PlayerAnimEvent, PlayerState, RoundInfo, ScreenFadeEvent, ShotEvent, Team, Vec3,
} from '../src/contract/types.ts';
import type { TrainerMap } from '../src/trainer/context.ts';

let passed = 0;
let failed = 0;
export function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${((e as Error).stack ?? (e as Error).message).split('\n').slice(0, 4).join('\n      ')}`);
  }
}
/** Print the totals and fail the process when a test failed. Call once at the end of a test file. */
export function done() {
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
export const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a}`);

export const teamOf = (slot: number): Team => (slot <= 5 ? 'T' : 'CT');

export function round(over: Partial<RoundInfo> & { number: number }): RoundInfo {
  const start = over.startTime ?? over.number * 200;
  return {
    liveNumber: over.number, warmup: false, startTime: start, freezeEndTime: start + 5, endTime: start + 120,
    winner: 'T', reason: '#Terrorists_Win', scoreT: 0, scoreCT: 0, bombPlantTime: null, ...over,
  };
}

export function kill(time: number, killer: number, victim: number, over: Partial<KillEvent> = {}): KillEvent {
  return {
    time, round: 0, killer, victim, headshot: false, weapon: 'ak47', teamKill: teamOf(killer) === teamOf(victim) && killer !== victim,
    killerTeam: teamOf(killer), victimTeam: teamOf(victim), killerOrigin: null, victimOrigin: null, ...over,
  };
}

export function shot(time: number, slot: number, over: Partial<ShotEvent> = {}): ShotEvent {
  return { time, slot, weapon: 'ak47', origin: [slot * 100, 0, 0], angles: [0, 0, 0], spread: [0, 0], punch: [0, 0], ...over };
}

export interface Fake {
  rounds: RoundInfo[];
  kills?: KillEvent[];
  shots?: ShotEvent[];
  effects?: EffectEvent[];
  screenFades?: ScreenFadeEvent[];
  /** Grenades and other entities at a time. */
  entities?: (t: number) => EntityState[];
  /** Model animation events per slot (sequence index into `labels`). */
  anims?: Record<number, PlayerAnimEvent[]>;
  hltv?: boolean;
  recorderSlot?: number;
  endTime?: number;
  /** Per player state overrides (origin, viewAngles, velocity, health, weapon, ...). Return
   *  { present: false } for a player missing from the data. */
  state?: (slot: number, t: number) => Partial<PlayerState> | null;
  fovAt?: (slot: number, t: number) => number | null;
  steamIds?: Record<number, string>;
}

/** Sequence names of the fake player model: index = sequence number. */
export const LABELS = ['idle', 'ref_shoot_ak47', 'ref_reload_ak47', 'ref_shoot_grenade', 'ref_aim_ak47', 'ref_shoot_knife'];
export const labels = () => LABELS;
export function anim(time: number, sequence: number, weaponModel = 'models/p_ak47.mdl'): PlayerAnimEvent {
  return { time, sequence, model: 'models/player/fake/fake.mdl', weaponModel, seen: true };
}

export function grenadeEntity(index: number, kind: 'flashbang' | 'hegrenade' | 'smokegrenade', origin: Vec3, owner: number): EntityState {
  return {
    index, modelIndex: 1, model: `models/w_${kind}.mdl`, kind: 'studio', origin, angles: [0, 0, 0], sequence: 0, frame: 0, frameRate: 1,
    animTime: 0, skin: 0, body: 0, scale: 1, effects: 0, renderMode: 0, renderAmt: 255, renderColor: [0, 0, 0], renderFx: 0, movetype: 0,
    owner, aiment: 0,
  };
}

export function fakeTimeline(f: Fake): DemoTimeline {
  const kills = f.kills ?? [];
  const roundAt = (t: number) => {
    let cur: RoundInfo | null = null;
    for (const r of f.rounds) if (r.startTime <= t) cur = r;
    return cur;
  };
  for (const k of kills) if (!k.round) k.round = roundAt(k.time)?.number ?? 0;
  const alive = (slot: number, t: number) => {
    const r = roundAt(t);
    if (!r) return false;
    return !kills.some((k) => k.victim === slot && k.round === r.number && k.time <= t);
  };
  const slots = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const playerAt = (slot: number, t: number): PlayerState => {
    const over = f.state?.(slot, t) ?? {};
    const a = alive(slot, t);
    return {
      slot, present: true, alive: a, team: teamOf(slot), origin: [slot * 100, 0, 0], viewAngles: [0, 0, 0],
      velocity: [0, 0, 0], ducking: false, distance: 0, modelIndex: 0, model: 'models/player/fake/fake.mdl', sequence: 0, gaitSequence: 1, frame: 0,
      frameRate: 1, animTime: 0, blending: [0, 0], controller: [0, 0, 0, 0], weaponModel: 'models/p_ak47.mdl', weapon: 'ak47', effects: 0,
      renderMode: 0, renderAmt: 0, renderFx: 0, skin: 0, body: 0, health: a ? 100 : 0, armor: null, money: 800,
      hasBomb: false, hasDefuser: false, ...over,
    };
  };
  const endTime = f.endTime ?? Math.max(...f.rounds.map((r) => r.endTime)) + 10;
  const frames: number[] = [];
  for (let t = 0; t <= endTime; t += 0.01) frames.push(t);
  const tl = {
    info: {
      fileName: 'fake.dem', mapName: 'de_fake', gameDir: 'cstrike', demoProtocol: 5, netProtocol: 48, serverName: '',
      maxClients: 32, recorderSlot: f.recorderSlot ?? 0, hltv: f.hltv ?? true, startTime: 0, endTime, frameCount: frames.length, skyName: '',
    },
    players: slots.map((slot) => ({
      slot, userId: slot, name: `p${slot}`, steamId: f.steamIds?.[slot] ?? `STEAM_0:0:${slot}`, team: teamOf(slot), isRecorder: false, isBot: false, model: 'fake',
      names: [{ time: 0, name: `p${slot}` }], teams: [{ time: 0, team: teamOf(slot) }], coverage: 1,
    })),
    rounds: f.rounds,
    kills,
    shots: f.shots ?? [],
    sounds: [],
    effects: f.effects ?? [],
    chat: [],
    screenFades: f.screenFades ?? [],
    bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    frameTimes: new Float64Array(frames),
    sample: (time: number) => ({ time, frameIndex: 0, players: slots.map((s) => playerAt(s, time)), entities: f.entities?.(time) ?? [], pov: null }),
    playerAt,
    roundAt,
    roundClockAt: (t: number) => {
      const r = roundAt(t);
      return { round: r, phase: 'live' as const, secondsLeft: r ? Math.max(0, r.freezeEndTime + 115 - t) : 0 };
    },
    teamAt: (slot: number) => teamOf(slot),
    nameAt: (slot: number) => `p${slot}`,
    aliveAt: (team: Team, t: number) => slots.filter((s) => teamOf(s) === team && alive(s, t)),
    recorderHudAt: () => null,
    healthAt: (slot: number, t: number) => playerAt(slot, t).health,
    scoreboardInfoAt: (slot: number, t: number) => ({ health: playerAt(slot, t).health, money: playerAt(slot, t).money }),
    fovAt: f.fovAt ?? (() => 90),
    playerAnimEvents: (slot: number) => f.anims?.[slot] ?? [],
  };
  return tl as unknown as DemoTimeline;
}

/** A flat open map: a floor at z = -36 and nothing else, so every line above the floor is clear. */
export const openMap: TrainerMap = {
  traceLine(a: Vec3, b: Vec3) {
    const floor = -36;
    if (a[2] >= floor && b[2] >= floor) return { fraction: 1, endPos: [b[0], b[1], b[2]], normal: null };
    const f = (a[2] - floor) / (a[2] - b[2]);
    const k = Math.max(0, Math.min(1, f));
    return { fraction: k, endPos: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, floor], normal: [0, 0, 1] };
  },
};

/** The open map with a wall: the plane x = wallX blocks every line that crosses it. */
export function wallMap(wallX: number): TrainerMap {
  return {
    traceLine(a: Vec3, b: Vec3) {
      if ((a[0] - wallX) * (b[0] - wallX) < 0) {
        const k = (wallX - a[0]) / (b[0] - a[0]);
        return { fraction: k, endPos: [wallX, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k], normal: [Math.sign(a[0] - wallX), 0, 0] };
      }
      return openMap.traceLine(a, b);
    },
  };
}
