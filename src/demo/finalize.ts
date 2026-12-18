// Turns the parser's raw per-frame data and game messages into TimelineData:
// rounds (with warmup / live numbering), teams, alive state, players, kills, effects, HUD series.
import type {
  BombEvent, ChatEvent, DemoInfo, EffectEvent, KillEvent, PlayerInfo, RoundInfo, ShotEvent, SoundEvent, Team, Vec3,
} from '../contract/types.ts';
import type { GameMsg, RawDemo } from './parser.ts';
import { ENT_BLOCK } from './data.ts';
import type { EntData, HudData, RoundClockData, Series, TLData, TrackData } from './data.ts';
import { bsearchLE, seriesAt } from './util.ts';
import { buildHudExtra, chatSenderColours } from './hudextra.ts';

// ------------------------------------------------------------------ small helpers

function makeSeries(pairs: [number, number][]): Series {
  const s = pairs.slice().sort((a, b) => a[0] - b[0]);
  const t: number[] = [];
  const v: number[] = [];
  for (const [ti, vi] of s) {
    // NaN (a hidden value) repeats like any other value
    if (v.length && (v[v.length - 1] === vi || (Number.isNaN(vi) && Number.isNaN(v[v.length - 1])))) continue;
    if (t.length && t[t.length - 1] === ti) { v[v.length - 1] = vi; continue; }
    t.push(ti);
    v.push(vi);
  }
  return { t: Float64Array.from(t), v: Float64Array.from(v) };
}

/** A name as the kill feed keeps it: at most 31 bytes (the game copies it into a 32-byte field). */
export function feedName(name: string): string {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length <= 31) return name;
  let n = 31;
  while (n > 0 && (bytes[n] & 0xc0) === 0x80) n--;   // do not cut a letter in two
  return new TextDecoder().decode(bytes.subarray(0, n));
}

/**
 * The names the kill feed shows for each kill message. The game copies both names from its player
 * list the moment the message comes (CHudDeathNotice::MsgFunc_DeathMsg), so a name changed in the
 * same frame just before it (a kill-assist plugin's "killer + assister") is the one shown. A slot
 * the demo never named is left out.
 */
export function deathNoticeNames(msgs: readonly GameMsg[]): Map<GameMsg, { killer: string | undefined; victim: string | undefined }> {
  const out = new Map<GameMsg, { killer: string | undefined; victim: string | undefined }>();
  const now: string[] = [];
  for (const m of msgs) {
    if (m.k === 'userinfo' && m.slot >= 1 && m.slot <= 64 && m.info.name !== undefined) now[m.slot] = m.info.name;
    else if (m.k === 'death') {
      const name = (slot: number) => (now[slot] !== undefined ? feedName(now[slot]) : undefined);
      out.set(m, { killer: name(m.killer), victim: name(m.victim) });
    }
  }
  return out;
}

export function teamFromString(s: string): Team {
  const u = s.toUpperCase();
  if (u === 'TERRORIST' || u === 'T') return 'T';
  if (u === 'CT') return 'CT';
  if (u === 'SPECTATOR') return 'SPEC';
  return 'NONE';
}

const TEAM_CODE: Record<Team, number> = { NONE: 0, T: 1, CT: 2, SPEC: 3 };
const CODE_TEAM: Team[] = ['NONE', 'T', 'CT', 'SPEC'];
/** Units a player entity moves between two demo frames only when the game teleports it (a spawn). */
const SPAWN_JUMP = 64;

/** SteamID64 "7656119xxxxxxxxxx" -> "STEAM_0:Y:Z" (Y = low bit, Z = the rest of the account number). */
function steamIdFrom64(sid: string | undefined): string | null {
  if (!sid || !/^\d{17}$/.test(sid)) return null;
  const base = 76561197960265728n;
  const v = BigInt(sid) - base;
  if (v <= 0n || v > 0xffffffffn) return null;
  return `STEAM_0:${v & 1n}:${v >> 1n}`;
}

const WIN_REASONS: Record<string, Team | null> = {
  '#Terrorists_Win': 'T', '#Target_Bombed': 'T', '#VIP_Assassinated': 'T', '#Terrorists_Escaped': 'T',
  '#Hostages_Not_Rescued': 'T', '#VIP_Not_Escaped': 'T',
  '#CTs_Win': 'CT', '#Bomb_Defused': 'CT', '#Target_Saved': 'CT', '#All_Hostages_Rescued': 'CT', '#VIP_Escaped': 'CT',
  '#CTs_PreventEscape': 'CT', '#Escaping_Terrorists_Neutralized': 'CT', '#Terrorists_Not_Escaped': 'CT',
  '#Round_Draw': null,
};
const AUDIO_WIN: Record<string, Team | null> = { '%!MRAD_terwin': 'T', '%!MRAD_ctwin': 'CT', '%!MRAD_rounddraw': null };

const WEAPON_EVENTS = new Set([
  'usp', 'glock18', 'deagle', 'p228', 'elite_left', 'elite_right', 'fiveseven', 'm3', 'xm1014', 'mac10', 'tmp', 'mp5n',
  'ump45', 'p90', 'galil', 'famas', 'ak47', 'm4a1', 'sg552', 'aug', 'scout', 'awp', 'g3sg1', 'sg550', 'm249', 'knife',
]);

function eventWeapon(script: string): string | null {
  const m = /^events\/(.+)\.sc$/.exec(script);
  if (!m || !WEAPON_EVENTS.has(m[1])) return null;
  if (m[1] === 'elite_left' || m[1] === 'elite_right') return 'elite';
  if (m[1] === 'mp5n') return 'mp5navy';
  return m[1];
}

/**
 * What a weapon event's iparam1 / iparam2 (the shooter's punch angle) are multiplied by. The game's
 * weapon code sends punch * 100, except the Galil and the Famas, which send punch * 10000000
 * (checked against the recorded punch angle of own Galil shots: the two agree to the last digit).
 */
const PUNCH_SCALE: Record<string, number> = { galil: 10000000, famas: 10000000 };
/** The punch angle (degrees, pitch and yaw) a weapon event carries in iparam1 / iparam2. */
export function eventPunch(weapon: string, iparam: readonly [number, number]): [number, number] {
  const scale = PUNCH_SCALE[weapon] ?? 100;
  return [iparam[0] / scale, iparam[1] / scale];
}
/** Pistols whose event says in bparam1 that the shot emptied the clip (the slide stays back). */
const LAST_ROUND_FLAG = new Set(['usp', 'glock18', 'deagle', 'p228', 'fiveseven']);

/** cl_bob, the game's default (nearly everyone's): how much of the ground speed becomes view bob. */
const CL_BOB = 0.01;

/**
 * The view bob (V_CalcBob) in a recorded frame: what the recorded eye sits above the predicted
 * origin plus the view height (`eyeAbove`), less the 1/32 the game adds to every view origin. The
 * game makes the bob from the ground speed, speed * cl_bob * (0.3 + 0.7 * sin), so it stays between
 * -0.4 and 1 times speed * cl_bob (and never above 4). Anything outside that is not bob (a crouch
 * going down, a step up being smoothed, the death camera) and is cut to that range.
 */
export function recordedBob(speed: number, eyeAbove: number): number {
  const most = Math.min(speed * CL_BOB, 4);
  const bob = Math.max(-0.4 * most, Math.min(most, eyeAbove - 1 / 32));
  return bob === 0 ? 0 : bob;
}

const HE_SPRITES = /sprites\/(fexplo|eexplo|zerogxplode|fexplo1)\.spr$/;
/** sounds a player entity makes itself (steps, hits, deaths, weapon handling) */
const PLAYER_SOUND = /^(player\/(pl_|bhit|die|death|headshot)|weapons\/knife_)/;

// ------------------------------------------------------------------ finalize

/** RoundTime messages less than 0.6 s apart, or (reset) one HLTV round reset. */
interface RTGroup { t: number; values: number[]; reset: boolean; lastT: number }
interface WinEv { t: number; winner: Team | null; reason: string }
interface RoundWork {
  start: number;
  startGroup: number;
  freezeEnd: number | null;
  freezeSeconds: number;
  anchorTime: number;
  anchorSeconds: number;
  end: number;
  winner: Team | null;
  reason: string;
  aborted: boolean;
  restartBefore: boolean;
  scoreT: number;
  scoreCT: number;
  plant: number | null;
}

export function finalize(raw: RawDemo, parseMs: number): TLData {
  const N = raw.frameCount;
  const ft = raw.frameTime;
  const t0 = N ? ft[0] : 0;
  const tEnd = N ? ft[N - 1] : 0;
  const msgs: GameMsg[] = raw.msgs.map((m) => (m.t === -Infinity ? { ...m, t: t0 } : m));
  const maxc = raw.maxClients;
  const rec = raw.recorderSlot;
  const models = raw.resources.models;

  // -------------------------------------------------------------- teams and names
  const teamPairs: [number, number][][] = [];
  const userinfo: { t: number; userId: number; info: Record<string, string> }[][] = [];
  for (const m of msgs) {
    if (m.k === 'teaminfo' && m.slot >= 1 && m.slot <= 64) (teamPairs[m.slot] ??= []).push([m.t, TEAM_CODE[teamFromString(m.team)]]);
    if (m.k === 'userinfo' && m.slot >= 1 && m.slot <= 64) (userinfo[m.slot] ??= []).push({ t: m.t, userId: m.userId, info: m.info });
  }
  const teamSeries: (Series | null)[] = [];
  for (let s = 0; s < teamPairs.length; s++) if (teamPairs[s]) teamSeries[s] = makeSeries(teamPairs[s]);
  const teamAt = (slot: number, t: number): Team => {
    const s = teamSeries[slot];
    if (!s) return 'NONE';
    const i = bsearchLE(s.t, t);
    return CODE_TEAM[i < 0 ? s.v[0] : s.v[i]] ?? 'NONE';
  };
  // Kill-assist plugins rename the killer to "killer + assister" for the kill message and rename
  // him back in the same frame. Those names never reach the scoreboard: keep them apart.
  const nameHist: { time: number; name: string }[][] = [];
  const flashNames: { slot: number; time: number; name: string }[] = [];
  for (let s = 1; s < userinfo.length; s++) {
    const list = userinfo[s];
    if (!list) continue;
    const all: { time: number; name: string }[] = [];
    for (const u of list) {
      const n = u.info.name;
      if (n === undefined) continue;
      if (!all.length || all[all.length - 1].name !== n) all.push({ time: u.t, name: n });
    }
    const h: { time: number; name: string }[] = [];
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      if (i > 0 && i + 1 < all.length && all[i + 1].time - e.time < 0.5) { flashNames.push({ slot: s, ...e }); continue; }
      if (!h.length || h[h.length - 1].name !== e.name) h.push(e);
    }
    nameHist[s] = h;
  }
  const nameAt = (slot: number, t: number): string => {
    const h = nameHist[slot];
    if (!h || !h.length) return `#${slot}`;
    let r = h[0].name;
    for (const e of h) { if (e.time <= t) r = e.name; else break; }
    return r;
  };
  const slotByName = (name: string, t: number): number | null => {
    for (let s = 1; s < nameHist.length; s++) if (nameHist[s] && nameAt(s, t) === name) return s;
    return null;
  };

  // -------------------------------------------------------------- scores
  const scoreT: [number, number][] = [];
  const scoreCT: [number, number][] = [];
  for (const m of msgs) {
    if (m.k !== 'teamscore') continue;
    const tm = teamFromString(m.team);
    if (tm === 'T') scoreT.push([m.t, m.score]);
    else if (tm === 'CT') scoreCT.push([m.t, m.score]);
  }
  const scoreAt = (list: [number, number][], t: number): number => {
    let v = 0;
    for (const [ti, vi] of list) { if (ti <= t) v = vi; else break; }
    return v;
  };

  // -------------------------------------------------------------- round detection
  // Players get RoundTime at a round start (the freeze time) and at the freeze end (the round length).
  // HLTV proxies get only the one at the freeze end, plus a timer sync with every restart. Their round
  // start is the game's HLTV round reset, a group of its own: a sync RoundTime sent just before it in
  // the same frame belongs to the old timer, not to the new round.
  const groups: RTGroup[] = [];
  for (const m of msgs) {
    const g = groups[groups.length - 1];
    if (m.k === 'roundreset') {
      if (!(g && g.reset && m.t - g.t <= 0.6)) groups.push({ t: m.t, values: [], reset: true, lastT: m.t });
    } else if (m.k === 'roundtime') {
      if (g && !g.reset && m.t - g.t <= 0.6) { g.values.push(m.seconds); g.lastT = m.t; }
      else groups.push({ t: m.t, values: [m.seconds], reset: false, lastT: m.t });
    }
  }
  const firstReset = groups.findIndex((g) => g.reset);
  const wins: WinEv[] = [];
  for (const m of msgs) {
    let winner: Team | null | undefined;
    let reason = '';
    if (m.k === 'textmsg' && m.dest === 4 && m.text[0] in WIN_REASONS) { winner = WIN_REASONS[m.text[0]]; reason = m.text[0]; }
    else if (m.k === 'sendaudio' && m.code in AUDIO_WIN) { winner = AUDIO_WIN[m.code]; }
    else continue;
    const last = wins[wins.length - 1];
    if (last && m.t - last.t <= 1.0) {
      if (reason && !last.reason) last.reason = reason;
      if (last.winner === null && winner) last.winner = winner;
      continue;
    }
    wins.push({ t: m.t, winner: winner ?? null, reason });
  }
  for (const w of wins) if (!w.reason) w.reason = w.winner === 'T' ? '#Terrorists_Win' : w.winner === 'CT' ? '#CTs_Win' : '#Round_Draw';
  const restarts: number[] = [];
  for (const m of msgs) {
    if (m.k !== 'textmsg' || m.dest !== 4) continue;
    let at = -1;
    if (m.text[0] === '#Game_will_restart_in') at = m.t + (Number(m.text[1]) || 1);
    else if (m.text[0] === '#Game_Commencing') at = m.t + 3;
    if (at < 0) continue;
    if (restarts.length && Math.abs(restarts[restarts.length - 1] - at) < 0.5) continue;
    restarts.push(at);
  }
  const winBetween = (a: number, b: number) => wins.some((w) => w.t > a && w.t <= b);
  const restartBetween = (a: number, b: number) => restarts.some((r) => r > a && r <= b + 0.6);
  /** Group that ends the freeze time started by group gi (RoundTime with the round's length), or -1. */
  const freezeEndOf = (gi: number): { j: number; v: number } => {
    const g = groups[gi];
    for (const v of g.values) {
      if (v <= 0 || v > 60) continue;
      const target = g.t + v;
      for (let j = gi + 1; j < groups.length; j++) {
        const h = groups[j];
        if (h.t > target + 1.5 || h.reset) break;
        if (winBetween(g.t, h.t) || restartBetween(g.t + 0.6, h.t)) break;
        if (Math.abs(h.t - target) <= 1.5) return { j, v };
      }
    }
    return { j: -1, v: 0 };
  };
  /** Group that ends the freeze time after round reset gi: the next RoundTime with a round length
   *  (mp_freezetime is at most 60 s), before another reset, a win or a restart; -1 if none. */
  const resetFreezeEnd = (gi: number): number => {
    const g = groups[gi];
    for (let j = gi + 1; j < groups.length; j++) {
      const h = groups[j];
      if (h.reset || h.t > g.t + 65) break;
      if (winBetween(g.t, h.t) || restartBetween(g.t + 0.6, h.t)) break;
      if (h.values.some((v) => v > 60)) return j;
    }
    return -1;
  };
  const newRound = (start: number, startGroup: number, restartBefore: boolean): RoundWork => ({
    start, startGroup, freezeEnd: null, freezeSeconds: 0, anchorTime: NaN, anchorSeconds: NaN,
    end: 0, winner: null, reason: '', aborted: false, restartBefore, scoreT: 0, scoreCT: 0, plant: null,
  });

  const rw: RoundWork[] = [];
  let lastStart = -Infinity;
  let pendingFreezeEnd = -1;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const cur = rw[rw.length - 1];
    if (cur && cur.freezeEnd === null && gi === pendingFreezeEnd) {
      cur.freezeEnd = g.t;
      cur.anchorTime = g.t;
      cur.anchorSeconds = Math.max(...g.values);
      continue;
    }
    if (g.reset) {
      const r = newRound(g.t, gi, restartBetween(lastStart + 0.05, g.t));
      const j = resetFreezeEnd(gi);
      pendingFreezeEnd = j;
      if (j >= 0) r.freezeSeconds = groups[j].t - g.t;
      rw.push(r);
      lastStart = r.start;
      continue;
    }
    // With resets (HLTV), RoundTime only ends freeze times (above) or syncs the timer. The first one, when
    // it comes well before the first reset, tells the time left in the round the demo starts in.
    if (firstReset >= 0 && !(gi === 0 && groups[firstReset].t - g.t > 0.6)) continue;
    const sinceWin = winBetween(lastStart, g.t + 0.05);
    const sinceRestart = restartBetween(lastStart + 0.05, g.t);
    let isStart = gi === 0 || sinceWin || sinceRestart;
    const fe = freezeEndOf(gi);
    if (!isStart && fe.j >= 0 && Math.min(...g.values) <= 30 && cur && cur.freezeEnd !== null && g.t > cur.freezeEnd + 5) isStart = true;
    if (!isStart) continue;
    const r = newRound(g.t, gi, sinceRestart);
    if (fe.j >= 0) {
      r.freezeSeconds = fe.v;
      pendingFreezeEnd = fe.j;
    } else if (gi === 0) {
      // the demo starts in the middle of a round: the first RoundTime is the time left
      r.start = Math.min(g.t, t0);
      r.freezeEnd = r.start;
      r.anchorTime = g.t;
      r.anchorSeconds = Math.max(...g.values);
      pendingFreezeEnd = -1;
    } else {
      pendingFreezeEnd = -1;
      const v = g.values.find((x) => x > 0 && x <= 60);
      if (v !== undefined) r.freezeSeconds = v;
      else if (g.values.some((x) => x > 60)) {
        // no freeze time paired with it: the round starts live and this RoundTime is its length
        r.freezeEnd = g.t;
        r.anchorTime = g.t;
        r.anchorSeconds = Math.max(...g.values);
      }
    }
    rw.push(r);
    lastStart = r.start;
  }
  // Rounds started by a reset whose freeze-end RoundTime never came (restarted in the freeze, demo
  // ended): the freeze length of the other rounds.
  const isReset = (r: RoundWork) => r.startGroup >= 0 && groups[r.startGroup].reset;
  const freezes = rw.filter((r) => isReset(r) && r.freezeEnd !== null).map((r) => r.freezeSeconds).sort((a, b) => a - b);
  const usualFreeze = freezes.length ? freezes[Math.floor(freezes.length / 2)] : 0;
  for (const r of rw) if (isReset(r) && r.freezeEnd === null) r.freezeSeconds = usualFreeze;
  // A win before the first detected round start: the demo began in a round we saw no RoundTime for.
  // With resets every round start is seen, so time before the first one is the end of an earlier round.
  if ((wins.length && (!rw.length || wins[0].t < rw[0].start)) || (rw.length && isReset(rw[0]) && rw[0].start > t0 + 0.5)) {
    const r = newRound(t0, -1, false);
    r.freezeEnd = t0;
    // HLTV: the timer sync sent in the frame of the first reset tells the time left in this round
    const sync = firstReset > 0 ? groups[firstReset - 1] : null;
    if (sync && !sync.reset && rw.length && rw[0].startGroup === firstReset && groups[firstReset].t - sync.t <= 0.6) {
      r.anchorTime = sync.t;
      r.anchorSeconds = Math.max(...sync.values);
    }
    rw.unshift(r);
  }
  // plants
  const plants: { t: number; origin: Vec3 | null }[] = [];
  for (const m of msgs) {
    let o: Vec3 | null = null;
    if (m.k === 'bombdrop' && m.planted) o = m.origin;
    else if (!(m.k === 'textmsg' && m.dest === 4 && m.text[0] === '#Bomb_Planted') && !(m.k === 'sendaudio' && m.code === '%!MRAD_BOMBPL')) continue;
    const last = plants[plants.length - 1];
    if (last && m.t - last.t <= 1.0) { if (o && !last.origin) last.origin = o; continue; }
    plants.push({ t: m.t, origin: o });
  }
  for (let i = 0; i < rw.length; i++) {
    const r = rw[i];
    const next = i + 1 < rw.length ? rw[i + 1].start : tEnd + 1e-3;
    const win = wins.find((w) => w.t > r.start + 0.1 && w.t < next);
    const restart = restarts.find((x) => x > r.start + 0.6 && x <= next + 0.6);
    if (r.freezeEnd === null) {
      const guess = r.start + r.freezeSeconds;
      r.freezeEnd = Math.min(guess, win ? win.t : next, next);
      if (r.freezeSeconds && !Number.isFinite(r.anchorTime)) { r.anchorTime = r.freezeEnd; r.anchorSeconds = NaN; }
    }
    if (win) { r.end = win.t; r.winner = win.winner; r.reason = win.reason; }
    else if (restart !== undefined) { r.end = Math.min(restart, next); r.reason = '#Game_will_restart_in'; r.aborted = true; }
    else r.end = next;
    const at = Math.min(next - 0.01, r.end + 4);
    r.scoreT = scoreAt(scoreT, at);
    r.scoreCT = scoreAt(scoreCT, at);
    const p = plants.find((x) => x.t >= r.start && x.t <= r.end);
    r.plant = p ? p.t : null;
  }
  // round length: copy from a neighbour when the freeze-end RoundTime was missing
  const knownLen = rw.find((r) => Number.isFinite(r.anchorSeconds) && r.anchorTime === r.freezeEnd)?.anchorSeconds ?? 115;
  for (const r of rw) if (!Number.isFinite(r.anchorSeconds)) { r.anchorTime = r.freezeEnd ?? r.start; r.anchorSeconds = knownLen; }

  // -------------------------------------------------------------- warmup / live
  // Segments are split by restarts. A segment continues the previous chain when the score was restored
  // after the restart (pug plugins at half time) or when most players swapped sides after 3+ rounds.
  const segStart: number[] = [];
  for (let i = 0; i < rw.length; i++) if (i === 0 || rw[i].restartBefore) segStart.push(i);
  const chains: number[][] = [];   // lists of round indices
  const wonIn = (idx: number[]) => idx.filter((i) => rw[i].winner !== null || /Round_Draw/.test(rw[i].reason)).length;
  const sideAt = (t: number): Map<number, Team> => {
    const out = new Map<number, Team>();
    for (let s = 1; s < teamSeries.length; s++) { const tm = teamAt(s, t); if (tm === 'T' || tm === 'CT') out.set(s, tm); }
    return out;
  };
  for (let k = 0; k < segStart.length; k++) {
    const a = segStart[k];
    const b = k + 1 < segStart.length ? segStart[k + 1] : rw.length;
    const idx: number[] = [];
    for (let i = a; i < b; i++) idx.push(i);
    const prev = chains[chains.length - 1];
    let cont = false;
    if (prev && k > 0) {
      const first = rw[a];
      const probe = Math.min(first.start + 1.5, first.end);
      const restored = scoreAt(scoreT, probe) + scoreAt(scoreCT, probe) > 0;
      const prevWon = prev.filter((i) => rw[i].winner !== null);
      if (restored && prevWon.length) cont = true;
      else if (prevWon.length >= 3) {
        const before = sideAt(rw[prevWon[prevWon.length - 1]].freezeEnd ?? rw[prevWon[prevWon.length - 1]].start);
        const after = sideAt(Math.min((first.freezeEnd ?? first.start) + 0.5, first.end));
        let same = 0, swapped = 0;
        for (const [s, tm] of before) { const t2 = after.get(s); if (!t2) continue; if (t2 === tm) same++; else swapped++; }
        if (swapped >= 2 && swapped >= 0.6 * (same + swapped)) cont = true;
      }
    }
    if (cont) prev.push(...idx);
    else chains.push(idx);
  }
  let match: number[] = [];
  for (const c of chains) if (wonIn(c) >= wonIn(match) && wonIn(c) > 0) match = c;
  const live = new Set<number>(match.filter((i) => !rw[i].aborted));
  const rounds: RoundInfo[] = [];
  const roundClock: RoundClockData[] = [];
  // The game's clock in the freeze time runs to the last RoundTime of the round start (CHudRoundTimer
  // keeps only the last value), which can be a second short of the freeze end: a player's ResetHUD
  // syncs the timer with the whole seconds left (15, then 14).
  const freezeClock = (r: RoundWork): { freezeClockEnd?: number } => {
    const g = r.startGroup >= 0 ? groups[r.startGroup] : null;
    if (!g || g.reset || !g.values.length || r.freezeEnd === null || r.freezeEnd <= r.start) return {};
    const last = g.values[g.values.length - 1];
    return last > 0 && last <= 60 ? { freezeClockEnd: g.lastT + last } : {};
  };
  let liveCounter = 0;
  const matchStartsMid = match.length > 0 && !rw[match[0]].restartBefore;
  for (let i = 0; i < rw.length; i++) {
    const r = rw[i];
    let liveNumber = 0;
    if (live.has(i)) {
      if (liveCounter === 0 && matchStartsMid) {
        // demo starts mid-match: number from the score before this round. The first TeamScore may
        // arrive a moment after the demo starts; ignore the one sent with this round's own win.
        const firstT = scoreT.find(([t]) => t >= r.start - 0.01 && t < r.end - 0.01);
        const firstCT = scoreCT.find(([t]) => t >= r.start - 0.01 && t < r.end - 0.01);
        if (firstT && firstCT) liveCounter = firstT[1] + firstCT[1];
        else if (r.winner) liveCounter = Math.max(0, r.scoreT + r.scoreCT - 1);
        else liveCounter = r.scoreT + r.scoreCT;
      }
      liveNumber = ++liveCounter;
    }
    rounds.push({
      number: i + 1, liveNumber, warmup: liveNumber === 0, startTime: r.start, freezeEndTime: Math.min(r.freezeEnd ?? r.start, r.end),
      endTime: r.end, winner: r.winner, reason: r.reason, scoreT: r.scoreT, scoreCT: r.scoreCT, bombPlantTime: r.plant,
    });
    roundClock.push({ freezeSeconds: r.freezeSeconds, anchorTime: r.anchorTime, anchorSeconds: r.anchorSeconds, ...freezeClock(r) });
  }
  const c4Samples = rounds.filter((r) => r.bombPlantTime !== null && r.reason === '#Target_Bombed').map((r) => r.endTime - (r.bombPlantTime ?? 0));
  c4Samples.sort((a, b) => a - b);
  const c4Seconds = c4Samples.length ? c4Samples[Math.floor(c4Samples.length / 2)] : 35;
  const roundIndexAt = (t: number): number => {
    let lo = 0, hi = rounds.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (rounds[mid].startTime <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  };

  // -------------------------------------------------------------- alive
  const aliveEv: { t: number; v: number; o: number }[][] = [];
  let order = 0;
  const pushAlive = (slot: number, t: number, v: number, o = order++) => { if (slot >= 1 && slot <= 64) (aliveEv[slot] ??= []).push({ t, v, o }); };
  const knownSlots = new Set<number>();
  for (let s = 1; s < teamSeries.length; s++) if (teamSeries[s]) knownSlots.add(s);
  for (const r of rounds) for (const s of knownSlots) { const tm = teamAt(s, r.startTime); if (tm === 'T' || tm === 'CT') pushAlive(s, r.startTime, 1, -1); }
  for (const m of msgs) {
    if (m.k === 'scoreattrib') pushAlive(m.slot, m.t, m.flags & 1 ? 0 : 1);
    else if (m.k === 'death') pushAlive(m.victim, m.t, 0);
    else if (m.k === 'teaminfo') { const tm = teamFromString(m.team); if (tm !== 'T' && tm !== 'CT') pushAlive(m.slot, m.t, 0); }
    else if (m.k === 'resethud' && rec) pushAlive(rec, m.t, 1);
    else if (m.k === 'userinfo' && m.info.name === undefined) pushAlive(m.slot, m.t, 0);
  }
  const aliveSeries: (Series | null)[] = [];
  const alive: { slot: number; s: Series }[] = [];
  for (let s = 1; s < aliveEv.length; s++) {
    const ev = aliveEv[s];
    if (!ev) continue;
    ev.sort((a, b) => a.t - b.t || a.o - b.o);
    const ser = makeSeries(ev.map((e) => [e.t, e.v]));
    aliveSeries[s] = ser;
    alive.push({ slot: s, s: ser });
  }
  const isAlive = (slot: number, t: number): boolean => {
    const s = aliveSeries[slot];
    if (!s) return false;
    const tm = teamAt(slot, t);
    if (tm !== 'T' && tm !== 'CT') return false;
    return seriesAt(s, t, 0) === 1;
  };

  // -------------------------------------------------------------- tracks
  const offset = serverOffsets(raw.serverTime, ft);
  const tracks: TrackData[] = [];
  for (const tr of raw.tracks) {
    if (tr.slot > maxc) continue;
    const dist = new Float32Array(N);
    let d = 0;
    for (let f = 1; f < N; f++) {
      if (tr.present[f] && tr.present[f - 1]) {
        const dx = tr.ox[f] - tr.ox[f - 1], dy = tr.oy[f] - tr.oy[f - 1];
        const step = Math.sqrt(dx * dx + dy * dy);
        if (step < 100) d += step;
      }
      dist[f] = d;
    }
    const animtime = new Float32Array(N);
    for (let f = 0; f < N; f++) animtime[f] = tr.animtime[f] ? tr.animtime[f] - offset[f] : 0;
    const flags = tr.flags;
    if (tr.slot === rec) {
      // the recorder's duck state from his eye height (his entity's usehull lags behind)
      for (let f = 0; f < N; f++) {
        if (raw.pov.obsMode[f] !== 0) continue;
        const eye = raw.pov.oz[f] - raw.pov.sz[f];
        flags[f] = eye > 0 && eye < 14.5 ? flags[f] | 1 : flags[f] & ~1;
      }
    }
    tracks.push({
      slot: tr.slot, present: tr.present, ox: tr.ox, oy: tr.oy, oz: tr.oz, pitch: tr.pitch, yaw: tr.yaw, roll: tr.roll,
      dist, seq: tr.seq, gait: tr.gait, frame: tr.frame, framerate: tr.framerate, animtime, blend: tr.blend, ctrl: tr.ctrl,
      model: tr.model, wmodel: tr.wmodel, effects: tr.effects, rmode: tr.rmode, ramt: tr.ramt, rfx: tr.rfx,
      skin: tr.skin, body: tr.body, flags,
    });
  }
  const trackBySlot: (TrackData | null)[] = [];
  for (const t of tracks) trackBySlot[t.slot] = t;
  const posAt = (slot: number, t: number, within: number): Vec3 | null => {
    const tr = trackBySlot[slot];
    if (!tr) return null;
    let f = bsearchLE(ft, t);
    while (f >= 0 && ft[f] >= t - within) {
      if (tr.present[f] && !(tr.flags[f] & 4)) return [tr.ox[f], tr.oy[f], tr.oz[f]];
      f--;
    }
    return null;
  };

  // -------------------------------------------------------------- kills
  const kills: KillEvent[] = [];
  const feedNames = deathNoticeNames(msgs);
  for (const m of msgs) {
    if (m.k !== 'death') continue;
    const names = feedNames.get(m);
    const ri = roundIndexAt(m.t);
    const killerTeam = m.killer ? teamAt(m.killer, m.t - 0.001) : 'NONE';
    const victimTeam = teamAt(m.victim, m.t - 0.001);
    kills.push({
      time: m.t, round: ri >= 0 ? rounds[ri].number : 0, killer: m.killer, victim: m.victim, headshot: m.hs,
      weapon: m.weapon, teamKill: m.killer > 0 && m.killer !== m.victim && killerTeam === victimTeam && (killerTeam === 'T' || killerTeam === 'CT'),
      killerTeam, victimTeam,
      killerOrigin: m.killer > 0 ? posAt(m.killer, m.t, 2) : null,
      victimOrigin: posAt(m.victim, m.t, 2),
      killerName: m.killer > 0 ? names?.killer ?? feedName(nameAt(m.killer, m.t)) : '',
      victimName: names?.victim ?? feedName(nameAt(m.victim, m.t)),
    });
  }

  // assists: the killer's flash name "killer + assister" at the kill. The plugin shortens long
  // names on either side ("term1 living legen.. + karlooo"), and names stop at 31 bytes.
  const stemOf = (n: string): string => n.replace(/\.+$/, '');
  const killAssister = new Uint8Array(kills.length);
  for (let i = 0; i < kills.length; i++) {
    const k = kills[i];
    if (k.killer <= 0) continue;
    const fl = flashNames.find((x) => x.slot === k.killer && Math.abs(x.time - k.time) < 0.05);
    if (!fl) continue;
    const base = nameAt(k.killer, k.time);
    let cut = -1;
    for (let j = fl.name.indexOf(' + '); j > 0; j = fl.name.indexOf(' + ', j + 1)) {
      const left = fl.name.slice(0, j);
      if (left === base || (left.endsWith('..') && base.startsWith(stemOf(left)))) { cut = j; break; }
    }
    if (cut < 0) continue;
    const part = fl.name.slice(cut + 3);
    let other = slotByName(part, k.time);
    if (!other) {
      const stem = stemOf(part);
      const hits: number[] = [];
      for (let s = 1; s < nameHist.length && stem.length >= 3; s++) if (s !== k.killer && nameHist[s] && nameAt(s, k.time).startsWith(stem)) hits.push(s);
      if (hits.length === 1) other = hits[0];
    }
    if (other && other !== k.killer) killAssister[i] = other;
  }

  // -------------------------------------------------------------- players
  const liveIntervals: [number, number][] = rounds.filter((r) => !r.warmup).map((r) => [r.freezeEndTime, r.endTime]);
  const players: PlayerInfo[] = [];
  for (let s = 1; s < userinfo.length; s++) {
    const list = userinfo[s];
    if (!list || s > maxc) continue;
    const named = list.filter((u) => u.info.name !== undefined);
    if (!named.length) continue;
    const last = named[named.length - 1];
    if (last.info['*hltv'] === '1' || named.every((u) => u.info['*hltv'] === '1')) continue;
    const ts = teamSeries[s];
    const teams: { time: number; team: Team }[] = [];
    if (ts) for (let i = 0; i < ts.t.length; i++) teams.push({ time: ts.t[i], team: CODE_TEAM[ts.v[i]] });
    // team for most live rounds
    const count: Record<Team, number> = { T: 0, CT: 0, SPEC: 0, NONE: 0 };
    for (const r of rounds) if (!r.warmup) count[teamAt(s, r.freezeEndTime + 0.01)]++;
    let team: Team = 'NONE';
    if (count.T + count.CT > 0) team = count.T >= count.CT ? 'T' : 'CT';
    else if (teams.length) {
      const all: Record<Team, number> = { T: 0, CT: 0, SPEC: 0, NONE: 0 };
      for (const tm of teams) all[tm.team]++;
      team = (['T', 'CT', 'SPEC', 'NONE'] as Team[]).reduce((a, b) => (all[b] > all[a] ? b : a), 'NONE');
    }
    // userinfo "model" history. Values set while the player is not on T or CT (connecting, spectating,
    // moved out after the match: "urban", the client's own "gordon") are never drawn in a round.
    const modelHist: { time: number; model: string }[] = [];
    for (const u of list) {
      const md = u.info.model;
      if (!md) continue;
      const tm = teamAt(s, u.t);
      if (tm !== 'T' && tm !== 'CT') continue;
      if (!modelHist.length || modelHist[modelHist.length - 1].model !== md) modelHist.push({ time: u.t, model: md });
    }
    players.push({
      slot: s, userId: last.userId, name: last.info.name ?? `#${s}`, steamId: steamIdFrom64(last.info['*sid']),
      team, isRecorder: s === rec, isBot: last.info['*bot'] === '1',
      model: modelHist.length ? modelHist[modelHist.length - 1].model : last.info.model ?? '',
      names: nameHist[s] ?? [], teams, models: modelHist, coverage: 0,
    });
  }
  // coverage: share of live-round time (while alive) the entity was in the demo
  {
    const inLive = new Uint8Array(N);
    let li = 0;
    for (let f = 0; f < N; f++) {
      const t = ft[f];
      while (li < liveIntervals.length && liveIntervals[li][1] < t) li++;
      if (li < liveIntervals.length && t >= liveIntervals[li][0] && t <= liveIntervals[li][1]) inLive[f] = 1;
    }
    for (const p of players) {
      const tr = trackBySlot[p.slot];
      let total = 0, seen = 0;
      for (let f = 0; f + 1 < N; f++) {
        if (!inLive[f]) continue;
        const t = ft[f];
        if (!isAlive(p.slot, t)) continue;
        const dt = ft[f + 1] - t;
        total += dt;
        if (tr && tr.present[f] && !(tr.flags[f] & 4)) seen += dt;
      }
      p.coverage = total > 0 ? seen / total : 0;
    }
  }

  // -------------------------------------------------------------- shots, sounds, effects
  // Anti-wallhack plugins on many pug servers send weapon events and player sounds with a fake
  // entity number above maxclients (one number per player, usually slot + a constant, and the
  // numbers can change during a demo). The event or sound origin is still the player's origin,
  // so learn which player stands at each fake number, per 30 s bucket, and give the shots and
  // player sounds back to that player.
  const playerAt = (t: number, o: Vec3 | null): number => {
    if (!o || (!o[0] && !o[1] && !o[2])) return 0;
    const f = bsearchLE(ft, t);
    if (f < 0) return 0;
    let best = 0, bestD = 64 * 64;
    for (const tr of tracks) {
      if (!tr.present[f] || (tr.flags[f] & 4)) continue;
      const dx = tr.ox[f] - o[0], dy = tr.oy[f] - o[1], dz = tr.oz[f] - o[2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) { bestD = d; best = tr.slot; }
    }
    return best;
  };
  const BUCKET = 30, REACH = 4;     // votes from 4 buckets either side (about +-2 minutes)
  const buckets = new Map<number, Map<number, Map<number, number>>>();   // bucket -> fake id -> slot -> votes
  const vote = (t: number, id: number, slot: number): void => {
    if (!slot) return;
    const b = Math.floor(t / BUCKET);
    let byId = buckets.get(b);
    if (!byId) buckets.set(b, (byId = new Map()));
    let m = byId.get(id);
    if (!m) byId.set(id, (m = new Map()));
    m.set(slot, (m.get(slot) ?? 0) + 1);
  };
  for (const s of raw.shots) if (s.slot > maxc && eventWeapon(s.event)) vote(s.time, s.slot, playerAt(s.time, s.origin));
  for (const s of raw.sounds) if (s.entity > maxc && !s.stop && PLAYER_SOUND.test(s.sample)) vote(s.time, s.entity, playerAt(s.time, s.origin));
  const fakeIds = new Set<number>();
  const resolved = new Map<string, number>();
  /** The player behind a fake number around time t, 0 if unknown. */
  const realSlot = (id: number, t: number): number => {
    const b0 = Math.floor(t / BUCKET);
    const key = id + ':' + b0;
    const hit = resolved.get(key);
    if (hit !== undefined) return hit;
    const forId = new Map<number, number>();
    const offsets = new Map<number, number>();
    let offsetTotal = 0;
    for (let b = b0 - REACH; b <= b0 + REACH; b++) {
      const byId = buckets.get(b);
      if (!byId) continue;
      for (const [fid, m] of byId) {
        for (const [slot, c] of m) {
          if (fid === id) forId.set(slot, (forId.get(slot) ?? 0) + c);
          offsets.set(fid - slot, (offsets.get(fid - slot) ?? 0) + c);
          offsetTotal += c;
        }
      }
    }
    let out = 0, best = 0, n = 0;
    for (const [slot, c] of forId) { n += c; if (c > best) { best = c; out = slot; } }
    if (best < 2 || best < 0.6 * n) {
      // never seen next to a player in this time: use the common offset if one dominates
      out = 0;
      for (const [o, c] of offsets) if (c >= 10 && c >= 0.8 * offsetTotal && id - o >= 1 && id - o <= maxc) out = id - o;
    }
    if (out) fakeIds.add(id);
    resolved.set(key, out);
    return out;
  };
  const shots: ShotEvent[] = [];
  let shotsReassigned = 0, shotsDropped = 0, soundsReassigned = 0;
  for (const s of raw.shots) {
    const w = eventWeapon(s.event);
    if (!w) continue;
    let slot = s.slot;
    if (!slot || slot > maxc) {
      slot = (slot && realSlot(slot, s.time)) || playerAt(s.time, s.origin);
      if (!slot) { shotsDropped++; continue; }
      shotsReassigned++;
    }
    const shot: ShotEvent = { time: s.time, slot, weapon: w, origin: s.origin, angles: s.angles };
    if (s.silenced !== undefined) shot.silenced = s.silenced;
    if (s.fparam) shot.spread = [s.fparam[0], s.fparam[1]];
    if (s.iparam) shot.punch = eventPunch(w, s.iparam);
    if (s.velocity) shot.velocity = s.velocity;
    if (s.bparam && s.bparam[0] && LAST_ROUND_FLAG.has(w)) shot.lastRound = true;
    if (s.event === 'events/elite_left.sc') shot.leftHand = true;
    shots.push(shot);
  }
  shots.sort((a, b) => a.time - b.time);
  const sounds: SoundEvent[] = raw.sounds.map((s) => {
    let entity = s.entity;
    if (entity > maxc && PLAYER_SOUND.test(s.sample)) {
      const r = realSlot(entity, s.time);
      if (r) { entity = r; soundsReassigned++; }
    }
    const ev: SoundEvent = {
      // the map's sounds that came while it loaded play from the first moment of the demo
      time: Number.isFinite(s.time) ? s.time : t0, entity, channel: s.channel, sample: s.sample, volume: s.volume,
      attenuation: s.attenuation, pitch: s.pitch, origin: s.origin, stop: s.stop, local: s.local,
    };
    if (s.ambient) {
      ev.ambient = true;
      if (s.changeVolume) ev.changeVolume = true;
      if (s.changePitch) ev.changePitch = true;
    }
    return ev;
  });
  sounds.sort((a, b) => a.time - b.time);
  const effects: EffectEvent[] = [];
  for (const e of raw.effects) {
    let type = e.type as EffectEvent['type'];
    const data = e.data ? { ...e.data } : undefined;
    if (e.type === 'other' && data && data.te === 'sprite' && typeof data.sprite === 'string' && HE_SPRITES.test(data.sprite)) type = 'bomb_explosion';
    const ev: EffectEvent = { time: e.time, type, origin: e.origin };
    if (e.end) ev.end = e.end;
    if (e.slot !== undefined) ev.slot = e.slot;
    if (data) ev.data = data;
    effects.push(ev);
  }
  for (const s of raw.sounds) {
    if (s.origin && /^weapons\/flashbang-[12]\.wav$/.test(s.sample)) effects.push({ time: s.time, type: 'flashbang', origin: s.origin, data: { entity: s.entity } });
  }
  for (const c of raw.corpses) {
    const mdl = c.model.includes('/') ? c.model : `models/player/${c.model}/${c.model}.mdl`;
    effects.push({ time: c.time, type: 'corpse', origin: c.origin, slot: c.slot, data: { model: mdl, sequence: c.sequence, yaw: c.angles[1], slot: c.slot, team: c.team, body: c.body ?? 0 } });
  }
  effects.sort((a, b) => a.time - b.time);

  // -------------------------------------------------------------- chat, fades
  const chat: ChatEvent[] = [];
  const senderColour = chatSenderColours(msgs, maxc);
  for (const c of raw.chat) {
    if (c.fmt === '#Cstrike_Name_Change' || !c.text.trim()) continue;
    const ev: ChatEvent = { time: c.time, slot: senderColour(c.slot, c.time), text: c.text, teamOnly: /_(CT|T|Spec)(_Dead)?$/.test(c.fmt), dead: /Dead/.test(c.fmt) };
    if (c.raw) ev.raw = true;
    if (c.spans) ev.spans = c.spans;
    else if (c.fmt === '#Cstrike_Chat_AllSpec') {
      // "*SPEC* name :  text" (cstrike_english.txt): no ChatEvent flag says spectator, so the line is
      // built here the way the game prints it
      const name = c.slot >= 1 && c.slot <= maxc && nameHist[c.slot]?.length ? nameAt(c.slot, c.time) : '';
      const spans: { text: string; color: 'default' | 'team' }[] = [{ text: '*SPEC* ', color: 'default' }];
      if (name) spans.push({ text: name, color: 'team' }, { text: ' :  ' + c.text, color: 'default' });
      else spans.push({ text: c.text, color: 'default' });
      ev.raw = true;
      ev.spans = spans;
      ev.text = spans.map((s) => s.text).join('');
    }
    chat.push(ev);
  }
  const screenFades = raw.screenFades.slice();

  // -------------------------------------------------------------- bomb events
  const bombEvents: BombEvent[] = [];
  const attribPairs: [number, number][][] = [];
  for (const m of msgs) if (m.k === 'scoreattrib' && m.slot >= 1 && m.slot <= 64) (attribPairs[m.slot] ??= []).push([m.t, m.flags]);
  const attribSeries: (Series | null)[] = [];
  const attrib: { slot: number; s: Series }[] = [];
  for (let s = 1; s < attribPairs.length; s++) if (attribPairs[s]) { attribSeries[s] = makeSeries(attribPairs[s]); attrib.push({ slot: s, s: attribSeries[s] as Series }); }
  const carrierAt = (t: number): number | null => {
    for (let s = 1; s < attribSeries.length; s++) { const a = attribSeries[s]; if (a && (seriesAt(a, t, 0) & 2)) return s; }
    return null;
  };
  let lastPlant: Vec3 | null = null;
  for (const p of plants) {
    lastPlant = p.origin;
    bombEvents.push({ time: p.t, type: 'planted', slot: carrierAt(p.t - 0.05), origin: p.origin });
  }
  let bombDown = false;
  for (const m of msgs) {
    if (m.k === 'textmsg' && m.dest === 4) {
      const key = m.text[0];
      if (key === '#Bomb_Defused') bombEvents.push({ time: m.t, type: 'defused', slot: null, origin: plantBefore(plants, m.t) });
      else if (key === '#Target_Bombed') bombEvents.push({ time: m.t, type: 'exploded', slot: null, origin: plantBefore(plants, m.t) ?? lastPlant });
      else if (key === '#Game_bomb_drop') { bombEvents.push({ time: m.t, type: 'dropped', slot: slotByName(m.text[1] ?? '', m.t), origin: null }); bombDown = true; }
      else if (key === '#Game_bomb_pickup') { bombEvents.push({ time: m.t, type: 'picked_up', slot: slotByName(m.text[1] ?? '', m.t), origin: null }); bombDown = false; }
      else if (key === '#Got_bomb') { bombEvents.push({ time: m.t, type: 'picked_up', slot: rec || null, origin: null }); bombDown = false; }
      else if (key === '#Defusing_Bomb_With_Defuse_Kit' || key === '#Defusing_Bomb_Without_Defuse_Kit') bombEvents.push({ time: m.t, type: 'begin_defuse', slot: rec || null, origin: null });
    } else if (m.k === 'bombdrop' && !m.planted && bombDown) {
      // first position report after a drop
      const d = bombEvents[bombEvents.length - 1];
      if (d && d.type === 'dropped' && !d.origin) d.origin = m.origin;
    } else if (m.k === 'bartime' && m.seconds === 3 && rec && (seriesAt(attribSeries[rec] ?? EMPTY_SERIES, m.t, 0) & 2)) {
      bombEvents.push({ time: m.t, type: 'begin_plant', slot: rec, origin: null });
    }
  }
  bombEvents.sort((a, b) => a.time - b.time);

  // -------------------------------------------------------------- recorder HUD
  const h = raw.hud;
  const hud: HudData | null = rec ? {
    health: makeSeries(h.health), armor: makeSeries(h.armor), armorType: makeSeries(h.armorType),
    money: makeSeries(h.money), fov: makeSeries(h.fov),
    weaponId: makeSeries(h.curWeapon.map(([t, id]) => [t, id])), clip: makeSeries(h.curWeapon.map(([t, , c]) => [t, c])),
    ammo: [], icons: [], weaponList: h.weaponList.map((w) => ({ name: w.name, id: w.id, ammo1: w.ammo1, ammo2: w.ammo2, slot: w.slot })),
    iconEvents: h.icons.map(([t, name, status, rgb]) => ({ t: t === -Infinity ? t0 : t, name, status, rgb: rgb ?? -1 })),
  } : null;
  if (hud) {
    const byAmmo = new Map<number, [number, number][]>();
    for (const [t, id, v] of h.ammo) { let l = byAmmo.get(id); if (!l) byAmmo.set(id, (l = [])); l.push([t, v]); }
    for (const [id, l] of byAmmo) hud.ammo.push({ id, s: makeSeries(l) });
    const byIcon = new Map<string, [number, number][]>();
    for (const [t, name, st] of h.icons) { let l = byIcon.get(name); if (!l) byIcon.set(name, (l = [])); l.push([t, st]); }
    for (const [name, l] of byIcon) hud.icons.push({ name, s: makeSeries(l) });
  }
  // HealthInfo reports every change; the HLTV message only damage. A slot with HealthInfo uses it alone.
  const healthPairs: [number, number][][] = [], hltvHealth: [number, number][][] = [], moneyPairs: [number, number][][] = [];
  for (const m of msgs) {
    if (m.k === 'playerhealth') ((m.hltv ? hltvHealth : healthPairs)[m.slot] ??= []).push([m.t, m.health]);
    else if (m.k === 'playermoney') (moneyPairs[m.slot] ??= []).push([m.t, m.money]);
  }
  for (let s = 1; s < hltvHealth.length; s++) if (hltvHealth[s] && !healthPairs[s]?.length) healthPairs[s] = hltvHealth[s];
  const perSlot = (pairs: [number, number][][]) => {
    const out: { slot: number; s: Series }[] = [];
    for (let s = 1; s < pairs.length; s++) if (pairs[s]?.length) out.push({ slot: s, s: makeSeries(pairs[s]) });
    return out;
  };
  // the server's scoreboard numbers (ScoreInfo) per slot
  const fragPairs: [number, number][][] = [], deathPairs: [number, number][][] = [];
  for (const m of msgs) {
    if (m.k !== 'scoreinfo' || m.slot < 1 || m.slot > 64) continue;
    (fragPairs[m.slot] ??= []).push([m.t, m.frags]);
    (deathPairs[m.slot] ??= []).push([m.t, m.deaths]);
  }
  const scoreInfo: { slot: number; frags: Series; deaths: Series }[] = [];
  for (let s = 1; s < fragPairs.length; s++) {
    if (fragPairs[s]?.length) scoreInfo.push({ slot: s, frags: makeSeries(fragPairs[s]), deaths: makeSeries(deathPairs[s]) });
  }
  // HLTV demos: field of view per slot from the game's HLTV message. Slot 0 with fov 0 (round
  // restart) puts every player back to the default 90; it goes into the slots that already have a
  // value (in message order, so a value sent later in the same frame wins).
  const fovPairs: [number, number][][] = [];
  for (const m of msgs) {
    if (m.k !== 'hltvfov') continue;
    if (m.slot === 0) { for (const p of fovPairs) if (p) p.push([m.t, 90]); }
    else (fovPairs[m.slot] ??= []).push([m.t, m.fov > 0 ? m.fov : 90]);
  }
  const hltvFov: { slot: number; s: Series }[] = [];
  for (let s = 1; s < fovPairs.length; s++) if (fovPairs[s]?.length) hltvFov.push({ slot: s, s: makeSeries(fovPairs[s]) });
  // SpecHealth2: health of the player the recorder starts watching; SpecHealth: his health after
  // damage, for the player watched at that frame
  const specT: number[] = [], specSlot: number[] = [], specV: number[] = [];
  for (const m of msgs) {
    let slot = 0;
    if (m.k === 'spechealth2') slot = m.slot;
    else if (m.k === 'spechealth') {
      const f = bsearchLE(ft, m.t);
      if (f >= 0 && raw.pov.obsMode[f] !== 0) slot = raw.pov.obsTarget[f];
    } else continue;
    if (slot >= 1 && slot <= 64) { specT.push(m.t); specSlot.push(slot); specV.push(m.health); }
  }
  // spawns: the game sends the player's TeamInfo every time he spawns. In the first second it also
  // sends every player's team to the client that just connected, and plugins send it when they move
  // players to the other team: not spawns. A spawn moves the player's entity to a spawn point in one
  // step (or it appears there) within half a second of the message; an entity in the demo the whole
  // time that does not jump did not spawn.
  const movedToSpawn = (slot: number, t: number): boolean => {
    const tr = trackBySlot[slot];
    if (!tr) return true;
    const f0 = bsearchLE(ft, t - 0.5);
    if (f0 < 0) return true;
    for (let f = f0; f < N && ft[f] <= t + 0.5; f++) {
      if (!tr.present[f] || (tr.flags[f] & 4)) return true;
      if (f > f0 && Math.hypot(tr.ox[f] - tr.ox[f - 1], tr.oy[f] - tr.oy[f - 1], tr.oz[f] - tr.oz[f - 1]) > SPAWN_JUMP) return true;
    }
    return false;
  };
  const spawnTimes: number[][] = [];
  for (const m of msgs) {
    if (m.k !== 'teaminfo' || m.slot < 1 || m.slot > 64 || m.t <= t0 + 1) continue;
    const tm = teamFromString(m.team);
    if (tm !== 'T' && tm !== 'CT') continue;
    const l = (spawnTimes[m.slot] ??= []);
    if (l.length && l[l.length - 1] === m.t) continue;
    if (movedToSpawn(m.slot, m.t)) l.push(m.t);
  }
  const spawns: { slot: number; t: Float64Array }[] = [];
  for (let s = 1; s < spawnTimes.length; s++) if (spawnTimes[s]) spawns.push({ slot: s, t: Float64Array.from(spawnTimes[s]) });

  // -------------------------------------------------------------- POV, weapon anims, entities
  const pv = raw.pov;
  const eyeHeight = new Float32Array(N);
  for (let f = 0; f < N; f++) eyeHeight[f] = pv.oz[f] - pv.sz[f];
  const bob = new Float32Array(N);
  for (let f = 0; f < N; f++) {
    const a = Math.max(0, f - 2), b = Math.min(N - 1, f + 2);
    const dt = ft[b] - ft[a];
    const speed = dt > 0 ? Math.hypot(pv.sx[b] - pv.sx[a], pv.sy[b] - pv.sy[a]) / dt : 0;
    bob[f] = recordedBob(speed, pv.oz[f] - pv.sz[f] - pv.viewHeight[f]);
  }
  const wa = raw.weaponAnims.slice().sort((a, b) => a.time - b.time);
  const ents = buildEnts(raw, offset);

  const info: DemoInfo = {
    fileName: raw.fileName, mapName: raw.mapName || mapFromFile(raw.mapFile), gameDir: raw.gameDir,
    demoProtocol: raw.demoProtocol, netProtocol: raw.netProtocol, serverName: raw.serverName, maxClients: maxc,
    recorderSlot: rec, hltv: raw.hltv, startTime: t0, endTime: tEnd, frameCount: N, skyName: raw.skyName, sky: raw.sky, staticDecals: raw.staticDecals,
    cutOff: raw.cutOff, skippedBytes: raw.skippedBytes,
  };
  void models;
  return {
    __timelineData: true,
    version: 1,
    info,
    players,
    rounds,
    roundClock,
    c4Seconds,
    kills,
    killAssister,
    shots,
    sounds,
    effects,
    chat,
    screenFades,
    lightStyles: raw.lightStyles,
    bombEvents,
    resources: raw.resources,
    frameTime: ft,
    pov: {
      ox: pv.ox, oy: pv.oy, oz: pv.oz, pitch: pv.pitch, yaw: pv.yaw, roll: pv.roll,
      punchP: pv.punchP, punchY: pv.punchY, punchR: pv.punchR, viewEnt: pv.viewEnt, viewModel: pv.viewModel, fov: pv.fov,
      obsMode: pv.obsMode, obsTarget: pv.obsTarget, health: pv.health, flags: pv.flags, eyeHeight, bob,
    },
    weaponAnim: { t: Float64Array.from(wa.map((w) => w.time)), seq: Uint16Array.from(wa.map((w) => w.sequence)), body: Uint16Array.from(wa.map((w) => w.body)) },
    tracks,
    ents,
    alive,
    attrib,
    specHealth: { t: Float64Array.from(specT), slot: Uint8Array.from(specSlot), v: Int16Array.from(specV) },
    spawns,
    playerHealth: perSlot(healthPairs),
    playerMoney: perSlot(moneyPairs),
    scoreInfo,
    hltvFov,
    teamScore: scoreT.length || scoreCT.length ? { T: makeSeries(scoreT), CT: makeSeries(scoreCT) } : null,
    hud,
    hudExtra: buildHudExtra(raw, msgs, t0, tEnd),
    stats: {
      parseMs, errors: raw.errors, userMsgErrors: raw.userMsgErrors, missingDeltaBase: raw.missingDeltaBase,
      shotsReassigned, shotsDropped, soundsReassigned, fakeEntityNumbers: fakeIds.size,
      issues: raw.issues.slice(0, 50).map((i) => ({ frame: i.frame, time: i.time, svc: i.svc, message: i.message })),
    },
  };
}

const EMPTY_SERIES: Series = { t: new Float64Array(0), v: new Float64Array(0) };

function plantBefore(plants: { t: number; origin: Vec3 | null }[], t: number): Vec3 | null {
  let o: Vec3 | null = null;
  for (const p of plants) { if (p.t <= t) o = p.origin; else break; }
  return o;
}

function mapFromFile(f: string): string {
  const m = /([^/\\]+)\.bsp$/i.exec(f);
  return m ? m[1] : '';
}

/** Server time minus demo time per frame, smoothed (packet jitter) and filled where svc_time was missing. */
function serverOffsets(server: Float64Array, ft: Float64Array): Float64Array {
  const n = ft.length;
  const out = new Float64Array(n);
  let first = -1;
  for (let f = 0; f < n; f++) if (server[f]) { first = f; break; }
  if (first < 0) return out;
  let s = server[first] - ft[first];
  for (let f = 0; f < n; f++) {
    if (server[f]) {
      const o = server[f] - ft[f];
      if (Math.abs(o - s) > 0.5) s = o;   // pause / reconnect: jump
      else s += (o - s) * 0.05;
    }
    out[f] = s;
  }
  return out;
}

function buildEnts(raw: RawDemo, offset: Float64Array): EntData {
  const e = raw.ents;
  const N = raw.frameCount;
  const animtime = new Float32Array(e.kAnimtime.length);
  for (let k = 0; k < animtime.length; k++) {
    const a = e.kAnimtime[k];
    animtime[k] = a ? a - offset[Math.min(e.kFrame[k], N - 1)] : 0;
  }
  const blocks = Math.max(1, Math.ceil(N / ENT_BLOCK));
  const counts = new Uint32Array(blocks + 1);
  const L = e.lifeIndex.length;
  for (let i = 0; i < L; i++) {
    const b0 = Math.floor(e.lifeStart[i] / ENT_BLOCK);
    const b1 = Math.min(blocks - 1, Math.floor(Math.max(e.lifeStart[i], e.lifeEnd[i] - 1) / ENT_BLOCK));
    for (let b = b0; b <= b1; b++) counts[b + 1]++;
  }
  for (let b = 0; b < blocks; b++) counts[b + 1] += counts[b];
  const blockStart = counts;
  const fill = blockStart.slice(0, blocks);
  const blockLives = new Uint32Array(blockStart[blocks]);
  for (let i = 0; i < L; i++) {
    const b0 = Math.floor(e.lifeStart[i] / ENT_BLOCK);
    const b1 = Math.min(blocks - 1, Math.floor(Math.max(e.lifeStart[i], e.lifeEnd[i] - 1) / ENT_BLOCK));
    for (let b = b0; b <= b1; b++) blockLives[fill[b]++] = i;
  }
  return { ...e, kAnimtime: animtime, blockStart, blockLives };
}
