// How the Trainer screen plays a finding: the stretch of demo it shows, the next and previous finding
// from where the playhead is, the enemy whose view a finding can be watched from, and where a player
// is on the picture for the proof overlay. Pure, so the tests run it in Node.
import type { RoundInfo, Vec3 } from '../contract/types.ts';
import { angleVectors } from '../core/angles.ts';
import type { Finding, Review, RuleGroup } from './types.ts';

/** Seconds shown before a finding's key moment (or its start, when that is earlier). */
export const LEAD = 3;
/** Seconds played after the key moment (or the end, when that is later) before stopping. */
export const TAIL = 1.5;
/** Speed of the "Slow motion" button. */
export const SLOW = 0.25;

export interface PlayWindow { from: number; to: number; at: number }

/** The stretch a finding plays: about 3 s before it, until shortly after, inside its round.
 *  null for a habit over the whole match, which has no one moment. */
export function playWindow(f: Finding, round?: Pick<RoundInfo, 'startTime' | 'endTime'> | null): PlayWindow | null {
  if (f.scope !== 'moment') return null;
  let from = Math.min(f.start, f.at) - LEAD;
  let to = Math.max(f.end, f.at) + TAIL;
  if (round) {
    from = Math.max(from, round.startTime);
    to = Math.min(to, round.endTime + 5);
  }
  return { from, to: Math.max(to, f.at + 0.5), at: f.at };
}

/** Findings that can be played, in demo order, within the groups shown. */
export function playable(review: Review, groups?: ReadonlySet<RuleGroup>): Finding[] {
  return review.findings
    .filter((f) => f.scope === 'moment' && (!groups || groups.has(f.group)))
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/**
 * The finding after (dir 1) or before (dir -1) the current one, or, with none picked, the first one
 * after or before demo time `time`. null at either end.
 */
export function stepFinding(list: readonly Finding[], current: Finding | null, time: number, dir: 1 | -1): Finding | null {
  if (!list.length) return null;
  if (current) {
    const i = list.findIndex((f) => f.id === current.id);
    if (i >= 0) return list[i + dir] ?? null;
  }
  if (dir > 0) return list.find((f) => f.at > time + 0.05) ?? null;
  for (let i = list.length - 1; i >= 0; i--) if (list[i].at < time - 0.05) return list[i];
  return null;
}

/** The enemy a finding is about, whose view the "Enemy's view" button shows. */
export function enemyOf(f: Finding): number | null {
  return f.others.find((o) => o.role === 'enemy')?.slot ?? null;
}

/** Where a point is on the picture, from the camera of the frame (null behind the camera or far
 *  off the picture). `scale`: pixels per unit at that distance. */
export function project(origin: Vec3, angles: Vec3, fovY: number, w: number, hh: number, p: Vec3): { x: number; y: number; scale: number } | null {
  const { forward, right, up } = angleVectors(angles);
  const d: Vec3 = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
  const z = d[0] * forward[0] + d[1] * forward[1] + d[2] * forward[2];
  if (z < 4) return null;
  const x = d[0] * right[0] + d[1] * right[1] + d[2] * right[2];
  const y = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
  const ty = Math.tan((fovY * Math.PI) / 360);
  const tx = ty * (w / hh);
  const sx = w / 2 + (x / z / tx) * (w / 2);
  const sy = hh / 2 - (y / z / ty) * (hh / 2);
  if (sx < -50 || sx > w + 50 || sy < -50 || sy > hh + 50) return null;
  return { x: sx, y: sy, scale: (hh / 2) / (z * ty) };
}
