// The practice plan (docs/DESIGN.md, "The practice plan"): the review's findings grouped by habit,
// ranked by cost times how often, and the worst three turned into drill cards. A habit is one
// drill and the rules that lead to it (shooting while moving and stopping too late are one habit).
// Team notes are left out: they are about how the team played, not a habit of the player.
import { PRACTICE_DRILLS, PRACTICE_MOMENTS, PRACTICE_WEIGHT } from './config.ts';
import { DRILLS, type Drill } from './drills.ts';
import type { Cost, DrillId, Finding, Review, RuleId } from './types.ts';

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 } as const;
const DRILL_ORDER = Object.keys(DRILLS) as DrillId[];

export interface Habit {
  drill: Drill;
  /** Findings of this habit (each as listed in the Rounds tab). */
  count: number;
  /** Sum of PRACTICE_WEIGHT over them. */
  score: number;
  /** Findings by what they cost. */
  costs: Record<Cost, number>;
  /** Which rules found it, most first. */
  rules: { rule: RuleId; title: string; count: number }[];
  /** Live rounds with at least one of them. */
  rounds: number;
  /** The player's own moments to show: the most costly, then the earliest, from different rounds
   *  while there are enough. */
  moments: Finding[];
  /** At most this many in a match of the same length next time: half as many. */
  target: number;
}

export interface PracticePlan {
  /** Every habit with at least one finding, worst first. */
  habits: Habit[];
  /** The ones with a drill card (the first PRACTICE_DRILLS). */
  top: Habit[];
  /** Live rounds reviewed. */
  rounds: number;
  /** Team notes, not counted. */
  teamNotes: number;
}

export function practicePlan(review: Review): PracticePlan {
  const title = (rule: RuleId) => review.checks.find((c) => c.rule === rule)?.title ?? rule;
  const by = new Map<DrillId, Finding[]>();
  let teamNotes = 0;
  for (const f of review.findings) {
    if (f.teamNote) { teamNotes++; continue; }
    const list = by.get(f.drill);
    if (list) list.push(f); else by.set(f.drill, [f]);
  }
  const habits: Habit[] = [];
  for (const [id, list] of by) {
    const costs: Record<Cost, number> = { round: 0, death: 0, fight: 0, none: 0 };
    const rules = new Map<RuleId, number>();
    const rounds = new Set<number>();
    for (const f of list) {
      costs[f.cost]++;
      rules.set(f.rule, (rules.get(f.rule) ?? 0) + 1);
      if (f.scope === 'moment') rounds.add(f.liveRound);
    }
    const score = (Object.keys(costs) as Cost[]).reduce((s, c) => s + costs[c] * PRACTICE_WEIGHT[c], 0);
    const moments = pickMoments(list.filter((f) => f.scope === 'moment')
      .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.at - b.at));
    habits.push({
      drill: DRILLS[id], count: list.length, score, costs, rounds: rounds.size, moments,
      rules: [...rules].map(([rule, count]) => ({ rule, title: title(rule), count })).sort((a, b) => b.count - a.count || a.title.localeCompare(b.title)),
      target: Math.floor(list.length / 2),
    });
  }
  habits.sort((a, b) => b.score - a.score || b.count - a.count || DRILL_ORDER.indexOf(a.drill.id) - DRILL_ORDER.indexOf(b.drill.id));
  return { habits, top: habits.slice(0, PRACTICE_DRILLS), rounds: review.rounds.length, teamNotes };
}

/** Up to PRACTICE_MOMENTS of the sorted findings, one per round first (two moments of one fight
 *  show the same thing), then the rest in order. */
function pickMoments(sorted: Finding[]): Finding[] {
  const out: Finding[] = [];
  const rounds = new Set<number>();
  for (const f of sorted) if (out.length < PRACTICE_MOMENTS && !rounds.has(f.liveRound)) { out.push(f); rounds.add(f.liveRound); }
  for (const f of sorted) if (out.length < PRACTICE_MOMENTS && !out.includes(f)) out.push(f);
  return out.sort((a, b) => sorted.indexOf(a) - sorted.indexOf(b));
}

/** "2 lost rounds, 3 deaths, 1 lost fight, 4 with no cost seen" (only the kinds there are). */
export function costText(c: Record<Cost, number>): string {
  const part = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : '');
  return [
    part(c.round, 'lost round', 'lost rounds'), part(c.death, 'death', 'deaths'),
    part(c.fight, 'lost fight', 'lost fights'), part(c.none, 'with no cost seen', 'with no cost seen'),
  ].filter(Boolean).join(', ');
}

/** Minutes of a drill's steps. */
export const drillMinutes = (d: Drill): number => d.steps.reduce((s, x) => s + x.minutes, 0);
