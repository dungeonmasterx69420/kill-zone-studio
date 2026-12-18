// The shape of a Trainer rule. A rule declares the data it needs; when the demo, the map or the
// player's presence does not provide it, the engine reports the rule as "not checked" with the
// reason instead of running it.
import type { RoundInfo } from '../contract/types.ts';
import type { TrainerContext } from './context.ts';
import type { NeedId, RawFinding, RuleGroup, RuleId } from './types.ts';

export interface Rule {
  id: RuleId;
  group: RuleGroup;
  /** Plain name shown in lists ("Shooting while moving"). */
  title: string;
  needs: NeedId[];
  /** Runs once per live round (after freeze time). */
  round?(ctx: TrainerContext, r: RoundInfo): RawFinding[];
  /** Runs once for the whole match (habits). */
  match?(ctx: TrainerContext): RawFinding[];
  /** Why this rule cannot run on this demo or map beyond its needs ("the map has no bomb sites"),
   *  or null when it can. The rule is then reported as not checked. */
  unavailable?(ctx: TrainerContext): string | null;
  /** What the rule could not check with this data even though it ran, or null. */
  limits?(ctx: TrainerContext): string | null;
}
