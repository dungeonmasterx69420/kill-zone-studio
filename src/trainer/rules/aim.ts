// Aim and movement: shot-moving, late-stop, shot-in-air, crosshair-off, long-spray, slow-reaction.
import type { RoundInfo } from '../../contract/types.ts';
import { isJumpShot } from '../../highlights/detect.ts';
import * as C from '../config.ts';
import type { Shot, TrainerContext } from '../context.ts';
import type { Rule } from '../rule.ts';
import type { RawFinding } from '../types.ts';
import { u, weaponName } from '../words.ts';

/** The enemy a shot was at: the one it was aimed at, else the visible enemy nearest the crosshair. */
export function shotTarget(ctx: TrainerContext, s: Shot): { slot: number; dist: number } | null {
  const aimed = ctx.targetOf(s);
  if (aimed) return aimed;
  let best: { slot: number; dist: number; err: number } | null = null;
  const me = ctx.state(s.slot, s.time);
  if (!me) return null;
  for (const e of ctx.enemies(s.time)) {
    if (!ctx.sees(s.slot, e, s.time)) continue;
    const err = ctx.aimError(s, e);
    const p = ctx.state(e, s.time);
    if (err === null || !p) continue;
    if (!best || err < best.err) best = { slot: e, err, dist: ctx.dist(ctx.eye(me), p.origin) };
  }
  return best;
}

/** First bullets on the ground over the weapon's accurate speed, at an enemy, not point-blank. */
function fastFirstBullets(ctx: TrainerContext, r: RoundInfo) {
  const out: { s: Shot; speed: number; before: number; limit: number; min: number; target: { slot: number; dist: number } }[] = [];
  for (const s of ctx.shots(ctx.slot)) {
    if (s.time < r.freezeEndTime || s.time > r.endTime || !s.first) continue;
    const limit = C.ACCURATE_SPEED[s.weapon];
    if (limit === null || limit === undefined) continue;
    const p = ctx.state(ctx.slot, s.time);
    if (!p) continue;
    const speed = ctx.speed(p);
    const min = limit > 0 ? limit : ctx.hltv ? C.ZERO_LIMIT_MIN_SPEED_HLTV : C.ZERO_LIMIT_MIN_SPEED_OWN;
    if (speed <= min) continue;
    if (isJumpShot(ctx.tl, ctx.slot, s.time, ctx.map)) continue; // shot-in-air
    const target = shotTarget(ctx, s);
    if (!target || target.dist < C.POINT_BLANK) continue;
    const b = ctx.state(ctx.slot, s.time - C.LATE_STOP_LOOKBACK);
    out.push({ s, speed, before: b ? ctx.speed(b) : speed, limit, min, target });
  }
  return out;
}

function speedFinding(ctx: TrainerContext, r: RoundInfo, x: ReturnType<typeof fastFirstBullets>[number], late: boolean): RawFinding {
  const { s, speed, before, limit, min, target } = x;
  const err = ctx.hltv ? C.SPEED_ERROR_HLTV : C.SPEED_ERROR_OWN;
  const w = weaponName(s.weapon);
  const enemy = ctx.name(target.slot, s.time);
  const { cost, note } = ctx.costAfter(s.time, r);
  const limitText = limit > 0 ? `${limit} u/s or less (${w})` : `standing still (${w}); counted from ${min} u/s in this demo`;
  const measures: RawFinding['measures'] = [
    { label: 'Speed at the first bullet', value: u(speed), unit: 'u/s', limit: limitText },
    { label: 'Distance to the enemy', value: u(target.dist), unit: 'units', limit: `more than ${C.POINT_BLANK} (closer is point-blank and not counted)` },
  ];
  if (late) measures.splice(1, 0, { label: `Speed ${C.LATE_STOP_LOOKBACK} s before`, value: u(before), unit: 'u/s' });
  if (s.fromAnim) measures.push({ label: 'Shot known from', value: 'the model animation only (no recoil data)' });
  return {
    start: s.time - 1, end: s.time + 0.5, at: s.time, cost, costNote: note,
    confidence: speed - min > err && !s.fromAnim ? 'measured' : 'estimated',
    measures, others: [ctx.involved(target.slot, s.time)],
    happened: late
      ? `You were slowing down (${u(before)} to ${u(speed)} u/s) but fired your first ${w} bullet at ${enemy} before you stood still.`
      : `You fired your first ${w} bullet at ${enemy} while moving at ${u(speed)} u/s.`,
    instead: late
      ? 'Start the stop as the enemy comes into view and fire once it is done: a counter-strafe takes about 0.1 s.'
      : 'Stop before the first bullet: tap the opposite movement key (counter-strafe) so you stand still when you fire.',
    drill: 'counter-strafe',
  };
}

const shotMoving: Rule = {
  id: 'shot-moving', group: 'aim', title: 'Shooting while moving', needs: ['player-present', 'shots'],
  round(ctx, r) {
    return fastFirstBullets(ctx, r)
      .filter((x) => !(x.speed <= x.before * (1 - C.LATE_STOP_DROP)))
      .map((x) => speedFinding(ctx, r, x, false));
  },
  limits: (ctx) => (ctx.map ? null : 'Without the map, jump shots cannot be told apart from shots on the ground.'),
};

const lateStop: Rule = {
  id: 'late-stop', group: 'aim', title: 'Stopping too late', needs: ['player-present', 'shots'],
  round(ctx, r) {
    return fastFirstBullets(ctx, r)
      .filter((x) => x.speed <= x.before * (1 - C.LATE_STOP_DROP))
      .map((x) => speedFinding(ctx, r, x, true));
  },
};

export const AIM_RULES: Rule[] = [shotMoving, lateStop];
