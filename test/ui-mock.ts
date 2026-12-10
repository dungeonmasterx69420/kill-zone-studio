// Made-up DemoTimeline for testing the app shell (module D) while the real parser is not there.
// Only for test pages / the browser console:
//   const m = await import('/test/ui-mock.ts'); studio.setDemo(m.mockTimeline(), null, null, 'mock.dem')
import type {
  DemoInfo, DemoTimeline, KillEvent, PlayerInfo, PlayerState, RecorderHud, RoundClock, RoundInfo, Snapshot, Team, Vec3,
} from '../src/contract/types.ts';

const NAMES_T = ['rook', 'moss', 'Vex', 'Ash', 'Dune'];
const NAMES_CT = ['kestrel', 'Wren', 'Flint', 'sable', 'Quill'];

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export function mockTimeline(seed = 7): DemoTimeline {
  const rand = rng(seed);
  const players: PlayerInfo[] = [];
  const all = [...NAMES_T.map((n) => [n, 'T'] as const), ...NAMES_CT.map((n) => [n, 'CT'] as const)];
  all.forEach(([name, team], i) => players.push({
    slot: i + 1, userId: 100 + i, name, steamId: `STEAM_0:1:${1000 + i}`, team, isRecorder: i === 0, isBot: false,
    model: team === 'T' ? 'leet' : 'gign', names: [{ time: 0, name }], teams: [{ time: 0, team }], coverage: i === 0 ? 1 : 0.4 + rand() * 0.5,
  }));
  const rounds: RoundInfo[] = [];
  const kills: KillEvent[] = [];
  let t = 10, sT = 0, sCT = 0;
  for (let n = 1; n <= 25; n++) {
    const warm = n === 1;
    const start = t, freezeEnd = t + 6, len = 40 + rand() * 70, end = freezeEnd + len;
    // kills: each round 3-9 kills spread over the round
    const alive: Record<Team, number[]> = { T: [1, 2, 3, 4, 5], CT: [6, 7, 8, 9, 10], SPEC: [], NONE: [] };
    const nk = 3 + Math.floor(rand() * 7);
    let kt = freezeEnd + 5;
    // round 9: rook aces, round 14: rook 4K, round 18: rook 3K
    const forced = n === 9 ? 5 : n === 14 ? 4 : n === 18 ? 3 : 0;
    for (let k = 0; k < Math.max(nk, forced) && alive.T.length && alive.CT.length; k++) {
      kt += 2 + rand() * (len / 9);
      if (kt > end - 1) break;
      let killer: number, victim: number;
      if (k < forced && alive.T.includes(1)) { killer = 1; victim = alive.CT[Math.floor(rand() * alive.CT.length)]; }
      else if (rand() < 0.5) { killer = alive.T[Math.floor(rand() * alive.T.length)]; victim = alive.CT[Math.floor(rand() * alive.CT.length)]; }
      else { killer = alive.CT[Math.floor(rand() * alive.CT.length)]; victim = alive.T[Math.floor(rand() * alive.T.length)]; }
      const vt: Team = victim <= 5 ? 'T' : 'CT', ktm: Team = killer <= 5 ? 'T' : 'CT';
      alive[vt] = alive[vt].filter((x) => x !== victim);
      kills.push({ time: kt, round: n, killer, victim, headshot: rand() < 0.4, weapon: rand() < 0.5 ? 'ak47' : 'm4a1', teamKill: false, killerTeam: ktm, victimTeam: vt, killerOrigin: null, victimOrigin: null });
    }
    const winner: Team = alive.CT.length === 0 ? 'T' : alive.T.length === 0 ? 'CT' : rand() < 0.5 ? 'T' : 'CT';
    if (!warm) { if (winner === 'T') sT++; else sCT++; }
    rounds.push({
      number: n, liveNumber: warm ? 0 : n - 1, warmup: warm, startTime: start, freezeEndTime: freezeEnd, endTime: end,
      winner: warm ? null : winner, reason: warm ? '#Game_Commencing' : winner === 'T' ? (rand() < 0.3 ? '#Target_Bombed' : '#Terrorists_Win') : (rand() < 0.3 ? '#Bomb_Defused' : '#CTs_Win'),
      scoreT: sT, scoreCT: sCT, bombPlantTime: rand() < 0.4 ? freezeEnd + len * 0.6 : null,
    });
    t = end + 5;
  }
  const info: DemoInfo = {
    fileName: 'mock_de_inferno.dem', mapName: 'de_inferno', gameDir: 'cstrike', demoProtocol: 5, netProtocol: 48,
    serverName: 'Test server (made-up data)', maxClients: 32, recorderSlot: 1, startTime: 0, endTime: t, frameCount: Math.round(t * 100), skyName: 'des',
  };
  const roundAt = (time: number) => { let r: RoundInfo | null = null; for (const x of rounds) if (x.startTime <= time) r = x; return r; };
  const isDead = (slot: number, time: number) => {
    const r = roundAt(time);
    return !!r && kills.some((k) => k.victim === slot && k.time >= r.startTime && k.time <= time);
  };
  const state = (slot: number, time: number): PlayerState => {
    const a = time * 0.3 + slot;
    const origin: Vec3 = [Math.cos(a) * 400 + slot * 50, Math.sin(a) * 400, 100];
    return {
      slot, present: slot === 1 || Math.sin(time * 0.05 + slot) > -0.4, alive: !isDead(slot, time), team: slot <= 5 ? 'T' : 'CT', origin,
      viewAngles: [0, (a * 57.3 + 90) % 360, 0], velocity: [0, 0, 0], ducking: false, distance: time * 200,
      modelIndex: 1, model: slot <= 5 ? 'models/player/leet/leet.mdl' : 'models/player/gign/gign.mdl', sequence: 0, gaitSequence: 0, frame: 0, frameRate: 1, animTime: time,
      blending: [0, 0], controller: [0, 0, 0, 0], weaponModel: 'models/p_ak47.mdl', weapon: 'ak47', effects: 0, renderMode: 0, renderAmt: 0, renderFx: 0, skin: 0, body: 0,
      health: slot === 1 ? 100 : null, armor: null, money: null, hasBomb: false, hasDefuser: false,
    };
  };
  const tl: DemoTimeline = {
    info, players, rounds, kills, shots: [], sounds: [], effects: [], chat: [], screenFades: [], bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    sample(time: number): Snapshot {
      const ps = players.map((p) => state(p.slot, time));
      const me = ps[0];
      return { time, frameIndex: Math.floor(time * 100), players: ps, entities: [], pov: { origin: [me.origin[0], me.origin[1], me.origin[2] + 17], angles: me.viewAngles, punchAngle: [0, 0, 0], fov: 90, viewEntity: 1, viewModel: 'models/v_ak47.mdl', weaponAnim: null, spectating: false } };
    },
    playerAt: (slot, time) => (slot >= 1 && slot <= 10 ? state(slot, time) : null),
    roundAt,
    roundClockAt(time: number): RoundClock {
      const r = roundAt(time);
      if (!r) return { round: null, phase: 'none', secondsLeft: 0 };
      if (time < r.freezeEndTime) return { round: r, phase: 'freeze', secondsLeft: r.freezeEndTime - time };
      if (time > r.endTime) return { round: r, phase: 'over', secondsLeft: 0 };
      return { round: r, phase: 'live', secondsLeft: Math.max(0, 115 - (time - r.freezeEndTime)) };
    },
    teamAt: (slot) => (slot <= 5 ? 'T' : 'CT'),
    nameAt: (slot) => players[slot - 1]?.name ?? '',
    aliveAt: (team, time) => players.filter((p) => p.team === team && !isDead(p.slot, time)).map((p) => p.slot),
    recorderHudAt: (time): RecorderHud => ({ health: isDead(1, time) ? 0 : 100, armor: 100, helmet: true, money: 4000, weapon: 'ak47', clip: 30, reserve: 90, fov: 90, hasDefuser: false, hasBomb: false, inBuyZone: false }),
    healthAt: (slot, time) => (slot === 1 ? (isDead(1, time) ? 0 : 100) : null),
  };
  return tl;
}
