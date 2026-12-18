// The Trainer's engine: runs every rule over every live round of one player and returns the review.
// The same demo and map always give the same review. `analyze` runs in one go (Node, tests, a
// worker); `analyzeInSlices` gives the event loop back after every round and reports progress, so
// it can run on the page without freezing it.
import type { RoundInfo } from '../contract/types.ts';
import { TrainerContext, type TrainerInput } from './context.ts';
import type { Rule } from './rule.ts';
import { RULES } from './rules/index.ts';
import type { Cost, DataQuality, Finding, RawFinding, Review, RoundSummary, RuleCheck, Severity } from './types.ts';

/** Same rule within this many seconds in one round: shown once with a count. */
const MERGE_GAP = 3;

const SEVERITY_OF: Record<Cost, Severity> = { round: 'high', death: 'medium', fight: 'medium', none: 'low' };
const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

export interface Progress { done: number; total: number; label: string }

/** Analyse the whole demo for the player in `input.slot`. */
export function analyze(input: TrainerInput, rules: readonly Rule[] = RULES): Review {
  const run = start(input, rules);
  while (!run.step()) { /* next round */ }
  return run.result();
}

/** The same, a round at a time, yielding to the event loop in between. */
export async function analyzeInSlices(
  input: TrainerInput, onProgress?: (p: Progress) => void, signal?: AbortSignal, rules: readonly Rule[] = RULES,
): Promise<Review> {
  const run = start(input, rules);
  for (;;) {
    if (signal?.aborted) throw new DOMException('The review was stopped.', 'AbortError');
    const done = run.step();
    onProgress?.(run.progress());
    if (done) break;
    await new Promise<void>((res) => setTimeout(res, 0));
  }
  return run.result();
}

function start(input: TrainerInput, rules: readonly Rule[]) {
  const ctx = new TrainerContext(input);
  const checks: RuleCheck[] = rules.map((r) => {
    const missing = r.needs.map((n) => ctx.needs[n]).find((s) => !s.ok)?.reason ?? r.unavailable?.(ctx) ?? null;
    return { rule: r.id, group: r.group, title: r.title, checked: !missing, reason: missing ?? r.limits?.(ctx) ?? null, findings: 0 };
  });
  const active = rules.filter((_, i) => checks[i].checked);
  const findings: Finding[] = [];
  let i = 0;
  const total = ctx.live.length + 1;
  return {
    progress: (): { done: number; total: number; label: string } => ({ done: Math.min(i, total), total, label: i < ctx.live.length ? `Round ${ctx.live[i]?.liveNumber ?? ''}` : 'Match' }),
    /** One round (or the match-wide rules last); true when everything is done. */
    step(): boolean {
      if (i < ctx.live.length) {
        const r = ctx.live[i];
        if (playedIn(ctx, r)) {
          for (const rule of active) if (rule.round) findings.push(...merge(rule.round(ctx, r).map((f) => finish(ctx, rule, f, r))));
        }
      } else if (i === ctx.live.length) {
        for (const rule of active) if (rule.match) findings.push(...rule.match(ctx).map((f) => finish(ctx, rule, f, null)));
      }
      i++;
      return i >= total;
    },
    result(): Review {
      for (const c of checks) c.findings = findings.filter((f) => f.rule === c.rule).length;
      const byRound = new Map<number, Finding[]>();
      for (const f of findings) {
        const l = byRound.get(f.round) ?? [];
        l.push(f);
        byRound.set(f.round, l);
      }
      const order = (a: Finding, b: Finding) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.at - b.at || a.rule.localeCompare(b.rule);
      const rounds: RoundSummary[] = ctx.live.filter((r) => playedIn(ctx, r)).map((r) => {
        const death = ctx.deathOf(ctx.slot, r);
        return {
          round: r.number, liveRound: r.liveNumber, side: ctx.side(r), won: ctx.won(r), reason: r.reason,
          kills: ctx.kills(r).filter((k) => k.killer === ctx.slot && k.victim !== ctx.slot && !k.teamKill).length,
          died: !!death, deathTime: death?.time ?? null,
          findingIds: (byRound.get(r.number) ?? []).sort(order).map((f) => f.id),
        };
      });
      const sorted = [
        ...ctx.live.flatMap((r) => (byRound.get(r.number) ?? []).sort(order)),
        ...(byRound.get(0) ?? []).sort(order),
      ];
      return {
        version: 1,
        player: { slot: ctx.slot, name: ctx.me.name, steamId: ctx.me.steamId },
        map: ctx.tl.info.mapName,
        rounds, findings: sorted, checks, quality: quality(ctx),
      };
    },
  };
}

/** The player was on a side in that round. */
function playedIn(ctx: TrainerContext, r: RoundInfo): boolean {
  const s = ctx.side(r);
  return s === 'T' || s === 'CT';
}

function finish(ctx: TrainerContext, rule: Rule, f: RawFinding, r: RoundInfo | null): Finding {
  const who = ctx.me.steamId ?? `slot${ctx.slot}`;
  const live = r?.liveNumber ?? 0;
  return {
    ...f,
    id: `${rule.id}:${live}:${who}:${f.at.toFixed(1)}`,
    rule: rule.id, group: rule.group, scope: r ? 'moment' : 'match',
    round: r?.number ?? 0, liveRound: live, severity: SEVERITY_OF[f.cost],
  };
}

/** One rule's findings of a round: close ones become one, the most costly kept, with a count. */
function merge(list: Finding[]): Finding[] {
  list.sort((a, b) => a.at - b.at);
  const out: Finding[] = [];
  for (const f of list) {
    const last = out[out.length - 1];
    if (last && f.at - last.end <= MERGE_GAP) {
      const keep = SEVERITY_RANK[f.severity] < SEVERITY_RANK[last.severity] ? { ...f, start: last.start } : { ...last, end: Math.max(last.end, f.end) };
      keep.count = (last.count ?? 1) + 1;
      out[out.length - 1] = keep;
    } else out.push(f);
  }
  return out;
}

function quality(ctx: TrainerContext): DataQuality {
  const notes: string[] = [];
  const ft = ctx.tl.frameTimes;
  const dts: number[] = [];
  if (ft) {
    for (let i = 1; i < ft.length; i++) {
      const t = ft[i];
      if (ctx.live.some((r) => t >= r.freezeEndTime && t <= r.endTime)) dts.push(ft[i] - ft[i - 1]);
    }
  }
  dts.sort((a, b) => a - b);
  const med = dts.length ? dts[dts.length >> 1] : 0;
  const fps = med > 0 ? Math.round(1 / med) : 0;
  if (fps && fps < 50) notes.push(`The demo has ${fps} frames a second: times are known to about ${Math.round(1000 / fps)} ms.`);
  const shotEvents = ctx.tl.shots.filter((s) => s.slot === ctx.slot && ctx.live.some((r) => s.time >= r.freezeEndTime && s.time <= r.endTime)).length;
  const anims = ctx.shootAnimations(ctx.slot);
  const shootAnimations = anims ? anims.filter((t) => ctx.live.some((r) => t >= r.freezeEndTime && t <= r.endTime)).length : null;
  if (shootAnimations && shotEvents < shootAnimations * 0.8) {
    notes.push(`The demo has shot details for ${shotEvents} of about ${shootAnimations} of your shots; the rest are known from the animation only (no spread or recoil).`);
  }
  if (!ctx.hltv) notes.push(ctx.own ? 'This is your own recording: enemies are only known while in your view.' : 'This is another player\'s recording.');
  let n = 0, present = 0;
  for (const r of ctx.live) for (let t = r.freezeEndTime + 1; t < r.endTime; t += 2) {
    const p = ctx.tl.playerAt(ctx.slot, t);
    if (!p || !p.alive) continue;
    n++;
    if (p.present) present++;
  }
  return { hltv: ctx.hltv, fps, shotEvents, shootAnimations, presence: n ? present / n : 0, notes };
}
