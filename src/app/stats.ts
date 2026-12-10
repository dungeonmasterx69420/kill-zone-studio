// Numbers the UI derives from a timeline: K/D up to a time, kills per round, round lookups.
import type { RoundKills } from '../contract/modules.ts';
import type { DemoTimeline, KillEvent, RoundInfo } from '../contract/types.ts';

/** Round-end messages after which the game restarts and clears the scoreboard. */
const RESTART_REASONS = new Set(['#Game_will_restart_in', '#Game_Commencing']);
/** Round ends that give the bomb planter (explosion) or the defuser 3 points. */
const BOMB_REASONS = new Set(['#Target_Bombed', '#Bomb_Defused']);

/** A slot's first ScoreInfo in the demo. */
interface FirstScore {
  t: number;
  frags: number;
  deaths: number;
  /** points in it that came from the bomb at that moment (not from a kill) */
  bonus: number;
}

export function killLabel(kills: number): string {
  return kills >= 5 ? 'ACE' : kills === 4 ? '4K' : kills === 3 ? '3K' : kills === 2 ? '2K' : '';
}

/** Per-timeline caches (kills sorted by time, per-slot kill lists). */
export class TimelineStats {
  readonly tl: DemoTimeline;
  readonly kills: KillEvent[];
  readonly rounds: RoundInfo[];
  private perSlot = new Map<number, RoundKills[]>();
  private firstScores = new Map<number, FirstScore | null>();

  constructor(tl: DemoTimeline) {
    this.tl = tl;
    this.kills = tl.kills.slice().sort((a, b) => a.time - b.time);
    this.rounds = tl.rounds.slice().sort((a, b) => a.startTime - b.startTime);
  }

  /**
   * Scoreboard kills and deaths of every slot at `time`. The server's own numbers (ScoreInfo) when
   * the demo has them for that slot, so a recording that starts mid-match shows the match totals.
   * Before a slot's first ScoreInfo (it comes at the slot's next kill or death, or the next round
   * start), its first ScoreInfo minus the kills, deaths and bomb points in between, unless the game
   * cleared the scoreboard in between. Otherwise counted like the game does: from the last restart
   * (warmup end, sv_restart, "Game Commencing"), a team kill, suicide or fall costs one kill.
   */
  scoreAt(time: number): Map<number, { k: number; d: number }> {
    const out = new Map<number, { k: number; d: number }>();
    const get = (s: number) => { let e = out.get(s); if (!e) { e = { k: 0, d: 0 }; out.set(s, e); } return e; };
    /** slots with the server's numbers (at `time`, or worked back from the first ScoreInfo) */
    const known = new Set<number>();
    /** slots worked back: time of their first ScoreInfo */
    const back = new Map<number, number>();
    const scoreInfoAt = this.tl.scoreInfoAt?.bind(this.tl);
    if (scoreInfoAt) {
      for (const p of this.tl.players) {
        let si: { frags: number; deaths: number } | null = null;
        try { si = scoreInfoAt(p.slot, time); } catch { si = null; }
        if (si) {
          out.set(p.slot, { k: si.frags, d: si.deaths });
          known.add(p.slot);
          continue;
        }
        const first = this.firstScore(p.slot);
        if (!first || !(first.t > time) || this.lastRestart(first.t) > time) continue;
        out.set(p.slot, { k: first.frags - first.bonus, d: first.deaths });
        known.add(p.slot);
        back.set(p.slot, first.t);
      }
    }
    /** one kill event for the slots `use` accepts: sign 1 counts it, -1 takes it back */
    const apply = (k: KillEvent, sign: number, use: (slot: number) => boolean) => {
      if (k.killer > 0 && k.killer !== k.victim) { if (use(k.killer)) get(k.killer).k += sign * (k.teamKill ? -1 : 1); }
      else if (k.victim > 0 && use(k.victim)) get(k.victim).k -= sign;
      if (k.victim > 0 && use(k.victim)) get(k.victim).d += sign;
    };
    const from = this.lastRestart(time);
    let until = time;
    for (const t of back.values()) until = Math.max(until, t);
    for (const k of this.kills) {
      if (k.time > until) break;
      if (k.time <= time) {
        if (k.time >= from) apply(k, 1, (s) => !known.has(s));
      } else {
        apply(k, -1, (s) => k.time <= (back.get(s) ?? -Infinity));
      }
    }
    for (const s of back.keys()) { const e = out.get(s); if (e && e.d < 0) e.d = 0; }
    return out;
  }

  /**
   * A slot's first ScoreInfo: scoreInfoAt has a value from that message on, so the time is found by
   * halving the demo's time range. Null without ScoreInfo for the slot. A first message at the end
   * of a round won by the bomb, with no kill or death of the slot then, carries the planter's or
   * defuser's 3 points.
   */
  private firstScore(slot: number): FirstScore | null {
    const cached = this.firstScores.get(slot);
    if (cached !== undefined) return cached;
    let res: FirstScore | null = null;
    const scoreInfoAt = this.tl.scoreInfoAt?.bind(this.tl);
    if (scoreInfoAt) {
      const read = (t: number) => { try { return scoreInfoAt(slot, t); } catch { return null; } };
      let lo = this.tl.info.startTime, hi = this.tl.info.endTime;
      const atStart = read(lo);
      if (atStart) res = { t: lo, frags: atStart.frags, deaths: atStart.deaths, bonus: 0 };
      else if (read(hi)) {
        while (hi - lo > 1e-6) {
          const mid = (lo + hi) / 2;
          if (read(mid)) hi = mid; else lo = mid;
        }
        const v = read(hi)!;
        const near = (t: number) => Math.abs(t - hi) <= 0.05;
        const bomb = this.rounds.some((r) => BOMB_REASONS.has(r.reason ?? '') && near(r.endTime));
        const own = this.kills.some((k) => near(k.time) && (k.killer === slot || k.victim === slot));
        res = { t: hi, frags: v.frags, deaths: v.deaths, bonus: bomb && !own && v.frags >= 3 ? 3 : 0 };
      }
    }
    this.firstScores.set(slot, res);
    return res;
  }

  /**
   * Team scores as the game's scoreboard showed them at `time`: the last TeamScore message of each
   * team (the server swaps them at half time and clears them on a restart). Before the demo's first
   * TeamScore (a recording that starts mid-match) or without any, from the rounds: the last ended
   * round's numbers, else the first round's numbers minus its win.
   */
  teamScoresAt(time: number): { T: number; CT: number } {
    let ts: { T: number; CT: number } | null = null;
    try { ts = this.tl.teamScoreAt?.(time) ?? null; } catch { ts = null; }
    if (ts) return ts;
    let last: RoundInfo | null = null;
    for (const r of this.rounds) if (r.endTime <= time && (!last || r.endTime > last.endTime)) last = r;
    if (last) return { T: last.scoreT, CT: last.scoreCT };
    let first: RoundInfo | null = null;
    for (const r of this.rounds) if (!first || r.endTime < first.endTime) first = r;
    if (!first) return { T: 0, CT: 0 };
    return {
      T: Math.max(0, first.scoreT - (first.winner === 'T' ? 1 : 0)),
      CT: Math.max(0, first.scoreCT - (first.winner === 'CT' ? 1 : 0)),
    };
  }

  /** Start time of the round where the game last reset the scoreboard, at or before `time`. */
  lastRestart(time: number): number {
    let from = -Infinity;
    for (let i = 1; i < this.rounds.length; i++) {
      const r = this.rounds[i], prev = this.rounds[i - 1];
      if (r.startTime > time) break;
      if (RESTART_REASONS.has(prev.reason ?? '') || (prev.warmup && !r.warmup)) from = r.startTime;
    }
    return from;
  }

  /** Kills by `slot` in the round containing `time`, up to `time`. */
  roundKillsAt(slot: number, time: number): number {
    const r = this.roundAt(time);
    if (!r) return 0;
    let n = 0;
    for (const k of this.kills) {
      if (k.time > time) break;
      if (k.time >= r.startTime && k.killer === slot && !k.teamKill && k.victim !== slot) n++;
    }
    return n;
  }

  /** The round containing `time` (from its start to the next round's start). */
  roundAt(time: number): RoundInfo | null {
    const rs = this.rounds;
    let hit: RoundInfo | null = null;
    for (const r of rs) {
      if (r.startTime <= time + 1e-6) hit = r;
      else break;
    }
    return hit;
  }

  roundIndexAt(time: number): number {
    const r = this.roundAt(time);
    return r ? this.rounds.indexOf(r) : -1;
  }

  /** Local count, used when src/demo/analysis.ts is not available. */
  killsByRoundLocal(slot: number): RoundKills[] {
    let cached = this.perSlot.get(slot);
    if (cached) return cached;
    cached = this.rounds.map((r, i) => {
      const end = this.rounds[i + 1]?.startTime ?? Infinity;
      const ks = this.kills.filter((k) => k.time >= r.startTime && k.time < end && k.killer === slot && !k.teamKill && k.victim !== slot);
      const died = this.kills.some((k) => k.time >= r.startTime && k.time < end && k.victim === slot);
      return {
        round: r.number,
        liveRound: r.liveNumber,
        kills: ks.length,
        headshots: ks.filter((k) => k.headshot).length,
        died,
        label: killLabel(ks.length),
        killTimes: ks.map((k) => k.time),
      };
    });
    this.perSlot.set(slot, cached);
    return cached;
  }

  /** Kill events of `slot` (team kills excluded) inside round `roundNumber`. */
  killsInRound(slot: number, roundNumber: number): KillEvent[] {
    const i = this.rounds.findIndex((r) => r.number === roundNumber);
    if (i < 0) return [];
    const r = this.rounds[i];
    const end = this.rounds[i + 1]?.startTime ?? Infinity;
    return this.kills.filter((k) => k.time >= r.startTime && k.time < end && k.killer === slot && !k.teamKill && k.victim !== slot);
  }

  killsOf(slot: number): KillEvent[] {
    return this.kills.filter((k) => k.killer === slot && !k.teamKill && k.victim !== slot);
  }
}
