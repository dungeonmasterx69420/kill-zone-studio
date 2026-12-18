// What the Trainer finds in a demo. A finding states facts (what happened, with the measured
// numbers and their limits) apart from advice (what to do instead), and says how sure it is.
import type { RoundInfo, Team } from '../contract/types.ts';

export type RuleGroup = 'aim' | 'duels' | 'team' | 'utility';

export const RULE_GROUPS: readonly { id: RuleGroup; label: string }[] = [
  { id: 'aim', label: 'Aim and movement' },
  { id: 'duels', label: 'Deaths and duels' },
  { id: 'team', label: 'Teamplay' },
  { id: 'utility', label: 'Utility and economy' },
];

export type RuleId =
  | 'shot-moving' | 'late-stop' | 'shot-in-air' | 'crosshair-off' | 'long-spray' | 'slow-reaction'
  | 'multi-peek' | 'repeek-hurt' | 'died-reloading' | 'died-holding' | 'lost-advantage' | 'dry-peek'
  | 'untraded-death' | 'missed-trade' | 'stacked' | 'late-rotate'
  | 'team-flash' | 'wasted-flash' | 'unused-utility' | 'he-no-damage' | 'bad-buy' | 'lost-save';

/** What a mistake cost: the round, the player's life within a few seconds, a fight they had the
 *  advantage in, or nothing that can be tied to it. */
export type Cost = 'round' | 'death' | 'fight' | 'none';
export type Severity = 'high' | 'medium' | 'low';
/** measured: the numbers come straight from the demo. estimated: they rest on a model (sight lines,
 *  hitbox heights, the server's flash formula) or on data the demo only has in part. */
export type Confidence = 'measured' | 'estimated';

/** One number of a finding, with the limit it was held against. */
export interface Measure {
  label: string;
  value: number | string | null;
  unit?: string;
  /** The limit in words: "140 u/s or less (AK-47 accurate speed)". */
  limit?: string;
  /** How many cases a share is out of (shown next to every percentage). */
  n?: number;
}

export interface Involved { slot: number; name: string; steamId: string | null; role: 'enemy' | 'teammate' }

/** Practice drill a finding leads to (drills are written by hand in Phase 5). */
export type DrillId =
  | 'counter-strafe' | 'first-bullet' | 'crosshair-height' | 'burst-control' | 'reaction'
  | 'one-angle' | 'reposition' | 'reload-cover' | 'utility-first' | 'trade-spacing' | 'rotation'
  | 'flash-lineups' | 'grenade-lineups' | 'economy';

export interface Finding {
  /** rule:liveRound:steamId:time (0.1 s); the same on every run. */
  id: string;
  rule: RuleId;
  group: RuleGroup;
  /** moment: one place in a round. match: a habit over the whole match (round fields are 0). */
  scope: 'moment' | 'match';
  round: number;
  liveRound: number;
  /** Demo seconds: what to play (about 3 s before the key moment is added by the player). */
  start: number;
  end: number;
  /** The key moment. */
  at: number;
  severity: Severity;
  cost: Cost;
  /** Why this cost, in words ("You died 1.4 s later."). */
  costNote: string;
  confidence: Confidence;
  measures: Measure[];
  others: Involved[];
  /** Facts only. */
  happened: string;
  /** Advice only. */
  instead: string;
  drill: DrillId;
  /** The mistake belongs to the team rather than to the player (shown as a team note). */
  teamNote?: boolean;
  /** Same mistake this many times in a few seconds, shown once. */
  count?: number;
}

/** Data a rule needs. A rule whose need is not met reports "not checked" with the reason. */
export type NeedId =
  | 'map' | 'animations' | 'player-present' | 'enemy-positions' | 'own-health' | 'enemy-health'
  | 'teammate-health' | 'money' | 'own-inventory' | 'grenade-owners' | 'shots';

export interface NeedState { ok: boolean; reason: string }

export interface RuleCheck {
  rule: RuleId;
  group: RuleGroup;
  title: string;
  checked: boolean;
  /** Why it was not checked, or what part of it could not be checked. */
  reason: string | null;
  findings: number;
}

export interface RoundSummary {
  round: number;
  liveRound: number;
  side: Team;
  won: boolean | null;
  reason: string;
  kills: number;
  died: boolean;
  deathTime: number | null;
  findingIds: string[];
}

export interface DataQuality {
  hltv: boolean;
  /** Frames per second in live rounds (median). */
  fps: number;
  /** Shot events of the player against the shoot animations of their model. */
  shotEvents: number;
  shootAnimations: number | null;
  /** Share of the player's live time they were in the demo's packets. */
  presence: number;
  notes: string[];
}

export interface Review {
  version: 1;
  player: { slot: number; name: string; steamId: string | null };
  map: string;
  rounds: RoundSummary[];
  /** Most costly first within each round; rounds in order; match habits last. */
  findings: Finding[];
  checks: RuleCheck[];
  quality: DataQuality;
}

/** What a rule returns before the engine fills in the id, group, round and severity. */
export type RawFinding = Omit<Finding, 'id' | 'group' | 'round' | 'liveRound' | 'severity' | 'scope' | 'rule'> & { rule?: RuleId };

export interface RuleRound { round: RoundInfo }
