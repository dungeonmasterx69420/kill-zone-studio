// A small hand-made DemoTimeline for the HUD and audio test pages (test/hud.html, test/audio.html),
// used when no real demo is loaded. It reproduces the moment shown in a real CS 1.6 frame (1280x960).
// Test data only; nothing in the app imports it.
import type {
  DemoTimeline, KillEvent, PlayerInfo, PlayerState, RecorderHud, RoundClock, RoundInfo, ShotEvent, Snapshot, SoundEvent, Team, Vec3,
} from '../contract/types.ts';

export interface FakeOptions {
  health?: number; armor?: number; money?: number; clip?: number; reserve?: number; weapon?: string;
  clockSeconds?: number; fov?: number; bombPlanted?: boolean; helmet?: boolean; inBuyZone?: boolean;
}

const NAMES: [number, string, Team, Vec3][] = [
  [1, 'rook', 'T', [0, 0, 36]],
  [2, 'Vex', 'T', [300, 120, 36]],
  [3, 'kestrel', 'CT', [900, -200, 36]],
  [4, 'moss', 'T', [-250, 80, 36]],
  [5, 'Wiz', 'CT', [1200, 600, 36]],
  [6, 'kRYSTAL', 'CT', [700, 900, 36]],
  [7, 'z0rn', 'T', [-600, -300, 36]],
];

function player(slot: number, team: Team, origin: Vec3, alive: boolean): PlayerState {
  return {
    slot, present: true, alive, team, origin, viewAngles: [0, 0, 0], velocity: [0, 0, 0], ducking: false, distance: 0,
    modelIndex: 0, model: '', sequence: 0, gaitSequence: 0, frame: 0, frameRate: 1, animTime: 0, blending: [0, 0],
    controller: [0, 0, 0, 0], weaponModel: 'models/p_ak47.mdl', weapon: 'ak47', effects: 0, renderMode: 0, renderAmt: 0,
    renderFx: 0, skin: 0, body: 0, health: null, armor: null, money: null, hasBomb: slot === 4, hasDefuser: slot === 5,
  };
}

export function makeFakeTimeline(now: number, o: FakeOptions = {}): DemoTimeline {
  const round: RoundInfo = {
    number: 7, liveNumber: 6, warmup: false, startTime: now - 60, freezeEndTime: now - 54, endTime: now + 60,
    winner: null, reason: '', scoreT: 3, scoreCT: 2, bombPlantTime: o.bombPlanted ? now - 3.2 : null,
  };
  const prev: RoundInfo = {
    number: 6, liveNumber: 5, warmup: false, startTime: now - 200, freezeEndTime: now - 194, endTime: now - 65,
    winner: 'T', reason: '#Terrorists_Win', scoreT: 3, scoreCT: 2, bombPlantTime: null,
  };
  const first: RoundInfo = { ...prev, number: 2, liveNumber: 1, startTime: now - 900, freezeEndTime: now - 894, endTime: now - 800, scoreT: 1, scoreCT: 0 };
  const kills: KillEvent[] = [
    { time: now - 7, round: 7, killer: 6, victim: 7, headshot: true, weapon: 'm4a1', teamKill: false, killerTeam: 'CT', victimTeam: 'T', killerOrigin: null, victimOrigin: null },
    { time: now - 2.4, round: 7, killer: 2, victim: 3, headshot: false, weapon: 'ak47', teamKill: false, killerTeam: 'T', victimTeam: 'CT', killerOrigin: null, victimOrigin: null },
    { time: now - 1.1, round: 7, killer: 1, victim: 5, headshot: true, weapon: 'ak47', teamKill: false, killerTeam: 'T', victimTeam: 'CT', killerOrigin: null, victimOrigin: null },
  ];
  const shots: ShotEvent[] = [];
  for (let i = 0; i < 4; i++) shots.push({ time: now - 1.4 + i * 0.1, slot: 1, weapon: 'ak47', origin: [0, 0, 36], angles: [0, 0, 0] });
  const sounds: SoundEvent[] = [];
  const hud: RecorderHud = {
    health: o.health ?? 100, armor: o.armor ?? 86, helmet: o.helmet ?? true, money: o.money ?? 4080, weapon: o.weapon ?? 'ak47',
    clip: o.clip ?? 17, reserve: o.reserve ?? 61, fov: o.fov ?? 90, hasDefuser: false, hasBomb: false, inBuyZone: o.inBuyZone ?? false,
  };
  const dead = new Set(kills.filter((k) => k.time <= now).map((k) => k.victim));
  const players = NAMES.map(([slot, , team, origin]) => player(slot, team, origin, !dead.has(slot)));
  const infos: PlayerInfo[] = NAMES.map(([slot, name, team]) => ({
    slot, userId: slot + 100, name, steamId: null, team, isRecorder: slot === 1, isBot: false, model: team === 'T' ? 'leet' : 'gign',
    names: [{ time: 0, name }], teams: [{ time: 0, team }], coverage: 1,
  }));
  const clock = (t: number): RoundClock => {
    if (o.bombPlanted) return { round, phase: 'bomb', secondsLeft: 35 - (t - (now - 3.2)) };
    return { round, phase: 'live', secondsLeft: (o.clockSeconds ?? 61.5) - (t - now) };
  };
  const snap = (t: number): Snapshot => ({
    time: t, frameIndex: 0, players, entities: [],
    pov: { origin: [0, 0, 53], angles: [0, 0, 0], punchAngle: [0, 0, 0], fov: o.fov ?? 90, viewEntity: 1, viewModel: 'models/v_ak47.mdl', weaponAnim: null, spectating: false },
  });
  return {
    info: {
      fileName: 'fake.dem', mapName: 'de_inferno', gameDir: 'cstrike', demoProtocol: 5, netProtocol: 48,
      serverName: 'TopFrag.org | Pug #1', maxClients: 32, recorderSlot: 1, startTime: 0, endTime: now + 100, frameCount: 0, skyName: '',
    },
    players: infos,
    rounds: [first, prev, round],
    kills, shots, sounds, effects: [],
    chat: [
      { time: now - 3, slot: 4, text: 'nice one', teamOnly: true, dead: false },
      { time: now - 1.5, slot: 3, text: 'ns', teamOnly: false, dead: true },
    ],
    screenFades: [], bombEvents: o.bombPlanted ? [{ time: now - 3.2, type: 'planted', slot: 4, origin: null }] : [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    sample: snap,
    playerAt: (slot) => players.find((p) => p.slot === slot) ?? null,
    roundAt: () => round,
    roundClockAt: clock,
    teamAt: (slot) => NAMES.find((n) => n[0] === slot)?.[2] ?? 'NONE',
    nameAt: (slot) => NAMES.find((n) => n[0] === slot)?.[1] ?? `#${slot}`,
    aliveAt: (team) => players.filter((p) => p.team === team && p.alive).map((p) => p.slot),
    recorderHudAt: () => hud,
    healthAt: (slot) => (slot === 1 ? hud.health : null),
  };
}
