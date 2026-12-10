// Kills per round and how much of a time span a player is in the demo. Automatic highlights are
// found by src/highlights/detect.ts.
import type { DemoTimeline, KillEvent } from '../contract/types.ts';
import type { RoundKills } from '../contract/modules.ts';
import { bsearchLE } from './util.ts';

/** "", "2K", "3K", "4K", "ACE" (5 or more). A single kill has no label. */
export function multiKillLabel(kills: number): string {
  if (kills >= 5) return 'ACE';
  if (kills >= 2) return `${kills}K`;
  return '';
}

/** Kills that count for a player: real enemy kills (no suicides, no world kills, no team kills). */
function countsAsKill(k: KillEvent, slot: number): boolean {
  return k.killer === slot && k.victim !== slot && k.killer > 0 && !k.teamKill;
}

/** One entry per round of the demo (warmup rounds included, liveRound 0) for one player. */
export function killsByRound(tl: DemoTimeline, slot: number): RoundKills[] {
  const byRound = new Map<number, KillEvent[]>();
  const died = new Set<number>();
  for (const k of tl.kills) {
    if (k.victim === slot) died.add(k.round);
    if (!countsAsKill(k, slot)) continue;
    let l = byRound.get(k.round);
    if (!l) byRound.set(k.round, (l = []));
    l.push(k);
  }
  return tl.rounds.map((r) => {
    const ks = byRound.get(r.number) ?? [];
    return {
      round: r.number,
      liveRound: r.liveNumber,
      kills: ks.length,
      headshots: ks.filter((k) => k.headshot).length,
      died: died.has(r.number),
      label: multiKillLabel(ks.length),
      killTimes: ks.map((k) => k.time),
    };
  });
}

interface PresenceSource {
  frameTimes: Float64Array;
  presentAtFrame(slot: number, f: number): boolean;
}

function hasPresence(tl: unknown): tl is PresenceSource {
  return !!tl && typeof (tl as PresenceSource).presentAtFrame === 'function' && (tl as PresenceSource).frameTimes instanceof Float64Array;
}

/** Fraction of [start, end] during which the player's entity is in the demo. */
export function coverageOf(tl: DemoTimeline, slot: number, start: number, end: number): number {
  if (end <= start) return 0;
  if (hasPresence(tl)) {
    const ft = tl.frameTimes;
    let f = Math.max(0, bsearchLE(ft, start));
    let seen = 0;
    for (; f < ft.length && ft[f] < end; f++) {
      const a = Math.max(start, ft[f]);
      const b = Math.min(end, f + 1 < ft.length ? ft[f + 1] : end);
      if (b > a && tl.presentAtFrame(slot, f)) seen += b - a;
    }
    return Math.min(1, seen / (end - start));
  }
  // any other DemoTimeline: sample every 0.1 s
  let n = 0, seen = 0;
  for (let t = start; t < end; t += 0.1) {
    n++;
    if (tl.playerAt(slot, t)?.present) seen++;
  }
  return n ? seen / n : 0;
}

