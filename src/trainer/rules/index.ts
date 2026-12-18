// Every Trainer rule, in the order they are listed.
import type { Rule } from '../rule.ts';
import { AIM_RULES } from './aim.ts';
import { DUEL_RULES } from './duels.ts';
import { TEAM_RULES } from './team.ts';
import { UTILITY_RULES } from './utility.ts';

export const RULES: readonly Rule[] = [...AIM_RULES, ...DUEL_RULES, ...TEAM_RULES, ...UTILITY_RULES];
