// Tuning for automatic highlights. Change the numbers here; nothing else hard-codes them.
import type { KillTag } from './types.ts';

/** Kills of one player in the same round with at most this many seconds between one kill and the
 *  next become one multi-kill clip (2K, 3K, 4K, ACE). */
export const MULTIKILL_GAP = 12;

/** Seconds of demo kept before the first kill and after the last kill of an automatic clip. */
export const CLIP_PAD_BEFORE = 3;
export const CLIP_PAD_AFTER = 2;

/** A won round counts as a clutch when the player was the last one alive on the team against at
 *  least this many enemies (1 = 1v1 counts). */
export const CLUTCH_MIN_ENEMIES = 1;

/** A clutch clip starts at the moment the player was left alone, but never more than this many
 *  seconds before his first kill after that moment (so a long wait for the enemy is not kept). */
export const CLUTCH_MAX_LEAD = 10;

/** A single kill that is not part of a multi-kill or a clutch becomes a highlight only when it has
 *  one of these tags. Remove a tag here to stop that kind of kill from making clips. */
export const SPECIAL_KILLS: KillTag[] = ['headshot', 'wallbang', 'noscope', 'smoke', 'jump'];

/** Badge text of each special-kill tag. */
export const KILL_TAG_LABEL: Record<KillTag, string> = {
  headshot: 'Headshot',
  wallbang: 'Wallbang',
  noscope: 'Noscope',
  smoke: 'Through smoke',
  jump: 'Jump shot',
};
