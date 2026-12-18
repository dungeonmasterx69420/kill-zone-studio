// Aim and movement: shot-moving, late-stop, shot-in-air, crosshair-off, long-spray, slow-reaction.
import type { RoundInfo } from '../../contract/types.ts';
import { isJumpShot } from '../../highlights/detect.ts';
import * as C from '../config.ts';
import type { Shot, Spot, TrainerContext } from '../context.ts';
import type { Rule } from '../rule.ts';
import type { RawFinding } from '../types.ts';
import { d1, ms, u, weaponName } from '../words.ts';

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
    const floor = ctx.hltv ? C.ZERO_LIMIT_MIN_SPEED_HLTV : C.ZERO_LIMIT_MIN_SPEED_OWN;
    const min = Math.max(limit, floor);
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
  const limitText = limit >= min ? `${limit} u/s or less (${w})` : `${limit > 0 ? `${limit} u/s or less` : 'standing still'} (${w}); counted from ${min} u/s in this demo`;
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

const shotInAir: Rule = {
  id: 'shot-in-air', group: 'aim', title: 'Shooting in the air', needs: ['player-present', 'shots'],
  round(ctx, r) {
    const out: RawFinding[] = [];
    for (const s of ctx.shots(ctx.slot)) {
      if (s.time < r.freezeEndTime || s.time > r.endTime || C.SHOTGUNS.includes(s.weapon)) continue;
      if (!isJumpShot(ctx.tl, ctx.slot, s.time, ctx.map)) continue;
      const target = shotTarget(ctx, s);
      if (!target || target.dist < C.POINT_BLANK) continue;
      const w = weaponName(s.weapon);
      const { cost, note } = ctx.costAfter(s.time, r);
      out.push({
        start: s.time - 1, end: s.time + 0.5, at: s.time, cost, costNote: note,
        confidence: ctx.map && !s.fromAnim ? 'measured' : 'estimated',
        measures: [
          { label: 'Weapon', value: w },
          { label: 'Distance to the enemy', value: u(target.dist), unit: 'units', limit: `more than ${C.POINT_BLANK} (closer is point-blank and not counted)` },
        ],
        others: [ctx.involved(target.slot, s.time)],
        happened: `You fired your ${w} at ${ctx.name(target.slot, s.time)} in the middle of a jump.`,
        instead: 'Land and stop before you shoot: in the air every gun in CS 1.6 gets its widest spread.',
        drill: 'counter-strafe',
      });
    }
    return out;
  },
  limits: (ctx) => (ctx.map ? null : 'Without the map, only clear jumps are counted (the ground under the player cannot be checked).'),
};

/** The spot led to a fight: the player fired within REACTION_WINDOW, or that enemy hurt or killed
 *  him within FIGHT_WINDOW. */
function ledToFight(ctx: TrainerContext, r: RoundInfo, spot: Spot): boolean {
  if (ctx.shots(ctx.slot).some((s) => s.time >= spot.start && s.time <= spot.start + C.REACTION_WINDOW)) return true;
  if (ctx.healthDrops(ctx.slot, r).some((d) => d.by === spot.target && d.time >= spot.start && d.time <= spot.start + C.FIGHT_WINDOW)) return true;
  const d = ctx.deathOf(ctx.slot, r);
  return !!d && d.killer === spot.target && d.time >= spot.start && d.time <= spot.start + C.FIGHT_WINDOW;
}

/** Crosshair limits in degrees at a distance: the fixed limits, widened close up. */
export function crosshairLimits(dist: number): { total: number; height: number } {
  const deg = (units: number) => (Math.atan2(units, Math.max(1, dist)) * 180) / Math.PI;
  return { total: Math.max(C.CROSSHAIR_OFF_TOTAL, deg(C.CROSSHAIR_OFF_UNITS)), height: Math.max(C.CROSSHAIR_OFF_HEIGHT, deg(C.CROSSHAIR_OFF_HEIGHT_UNITS)) };
}

const crosshairOff: Rule = {
  id: 'crosshair-off', group: 'aim', title: 'Crosshair away from the enemy', needs: ['player-present', 'map', 'enemy-positions'],
  round(ctx, r) {
    const out: RawFinding[] = [];
    for (const spot of ctx.mySpots(r)) {
      const height = Math.abs(spot.errPitch);
      const { total: limTotal, height: limHeight } = crosshairLimits(spot.dist);
      // far to the side he came from a direction the player was not watching: only the height counts
      const aside = Math.abs(spot.errYaw) > C.CROSSHAIR_SIDE_MAX;
      if ((aside || spot.err <= limTotal) && height <= limHeight) continue;
      if (!ledToFight(ctx, r, spot)) continue;
      const enemy = ctx.name(spot.target, spot.start);
      // pitch > 0 looks down; yaw grows to the left
      const vert = spot.errPitch > 0 ? 'below' : 'above';
      const side = spot.errYaw > 0 ? 'left of' : 'right of';
      const heightOff = height > limHeight;
      const { cost, note } = ctx.costAfter(spot.start, r);
      out.push({
        start: spot.start - 1.5, end: spot.start + 1, at: spot.start, cost, costNote: note, confidence: 'estimated',
        measures: [
          { label: 'Crosshair to head', value: d1(spot.err), unit: 'degrees', limit: `${d1(limTotal)} or less at this distance` },
          { label: `Height (${vert} the head)`, value: d1(height), unit: 'degrees', limit: `${d1(limHeight)} or less at this distance` },
          { label: `Sideways (${side} the head)`, value: d1(Math.abs(spot.errYaw)), unit: 'degrees' },
          { label: 'Distance', value: u(spot.dist), unit: 'units' },
        ],
        others: [ctx.involved(spot.target, spot.start)],
        happened: `When ${enemy} came into view your crosshair was ${d1(spot.err)} degrees from his head: ${d1(height)} ${vert} and ${d1(Math.abs(spot.errYaw))} ${side} it.`,
        instead: heightOff
          ? 'Keep the crosshair at head height for where enemies can appear, so the first move is only sideways.'
          : 'Aim at the spot where an enemy can appear next (the corner edge at head height) while you move and wait.',
        drill: 'crosshair-height',
      });
    }
    return out;
  },
  limits: () => 'The head point comes from the player models\' measured hitbox heights, not each frame\'s pose.',
};

const longSpray: Rule = {
  id: 'long-spray', group: 'aim', title: 'Long spray at range', needs: ['player-present', 'shots'],
  round(ctx, r) {
    const shots = ctx.shots(ctx.slot).filter((s) => s.time >= r.freezeEndTime && s.time <= r.endTime);
    const sprays = new Map<number, Shot[]>();
    for (const s of shots) {
      const l = sprays.get(s.spray) ?? [];
      l.push(s);
      sprays.set(s.spray, l);
    }
    const out: RawFinding[] = [];
    for (const l of sprays.values()) {
      if (l.length < C.LONG_SPRAY_BULLETS || !C.RIFLES.includes(l[0].weapon)) continue;
      const target = shotTarget(ctx, l[0]) ?? shotTarget(ctx, l[Math.min(l.length - 1, 3)]);
      if (!target || target.dist <= C.LONG_SPRAY_RANGE) continue;
      const first = l[0], last = l[l.length - 1];
      const w = weaponName(first.weapon);
      const dmg = ctx.healthDrops(target.slot, r).filter((d) => d.by === ctx.slot && d.time >= first.time && d.time <= last.time + 0.3)
        .reduce((a, d) => a + d.before - d.after, 0);
      const { cost, note } = ctx.costAfter(first.time, r);
      out.push({
        start: first.time - 1, end: last.time + 0.5, at: first.time, cost, costNote: note,
        confidence: l.some((s) => s.fromAnim) ? 'estimated' : 'measured',
        measures: [
          { label: 'Bullets in the spray', value: l.length, limit: `under ${C.LONG_SPRAY_BULLETS} at this range` },
          { label: 'Distance to the enemy', value: u(target.dist), unit: 'units', limit: `sprays are counted from ${C.LONG_SPRAY_RANGE}` },
          { label: 'Damage to him during the spray', value: ctx.needs['enemy-health'].ok ? dmg : null, unit: 'HP' },
        ],
        others: [ctx.involved(target.slot, first.time)],
        happened: `You fired ${l.length} ${w} bullets in one spray at ${ctx.name(target.slot, first.time)} ${u(target.dist)} units away.`,
        instead: `At this range fire bursts of 2 to 4 bullets and let the recoil reset in between: after about ${C.LONG_SPRAY_BULLETS} bullets the ${w} recoil is far off the head.`,
        drill: 'burst-control',
      });
    }
    return out;
  },
};

const slowReaction: Rule = {
  id: 'slow-reaction', group: 'aim', title: 'Slow reaction', needs: ['player-present', 'map', 'shots', 'enemy-positions'],
  round(ctx, r) {
    const out: RawFinding[] = [];
    for (const spot of ctx.mySpots(r)) {
      const e = spot.target;
      const shot = ctx.shots(ctx.slot).find((s) => s.time >= spot.start && s.time <= spot.start + C.REACTION_WINDOW
        && (ctx.aimError(s, e) ?? Infinity) <= C.AIMED_AT);
      if (!shot) continue;
      const took = shot.time - spot.start;
      if (took <= C.SLOW_REACTION) continue;
      const held = ctx.weapon(ctx.slot, spot.start);
      if (!held || C.NOT_GUNS.includes(held)) continue;
      let excused = false;
      for (let t = spot.start; t <= shot.time; t += C.SIGHT_STEP) {
        if (ctx.blind(ctx.slot, t) > C.BLIND_ALPHA || ctx.reloadAt(ctx.slot, t)) { excused = true; break; }
      }
      if (excused) continue;
      // only when it cost something: he fired at the player first, hurt him or killed him
      const enemyFirst = ctx.tl.shots.some((s) => s.slot === e && s.time >= spot.start - 0.2 && s.time < shot.time
        && (ctx.aimError({ angles: s.angles, time: s.time, slot: e }, ctx.slot) ?? Infinity) <= C.AIMED_AT * 2);
      const hurt = ctx.healthDrops(ctx.slot, r).find((d) => d.by === e && d.time >= spot.start && d.time <= shot.time + C.FIGHT_WINDOW);
      const death = ctx.deathOf(ctx.slot, r);
      const killed = !!death && death.killer === e && death.time >= spot.start && death.time <= spot.start + C.FIGHT_WINDOW;
      if (!enemyFirst && !hurt && !killed) continue;
      let { cost, note } = ctx.costAfter(spot.start, r);
      if (cost === 'none' && hurt) { cost = 'fight'; note = `${ctx.name(e, spot.start)} hit you for ${hurt.before - hurt.after} HP.`; }
      const enemy = ctx.name(e, spot.start);
      out.push({
        start: spot.start - 1.5, end: shot.time + 1, at: spot.start, cost, costNote: note, confidence: 'estimated',
        measures: [
          { label: 'From seeing him to your first aimed shot', value: ms(took), unit: 'ms', limit: `${ms(C.SLOW_REACTION)} or less` },
          { label: 'He fired first', value: enemyFirst ? 'yes' : 'no' },
          { label: 'Crosshair to head when he came into view', value: d1(spot.err), unit: 'degrees' },
        ],
        others: [ctx.involved(e, spot.start)],
        happened: `${enemy} came into view and your first shot aimed at him came ${ms(took)} ms later${enemyFirst ? '; he fired before you' : ''}.`,
        instead: spot.err > C.CROSSHAIR_OFF_TOTAL
          ? 'Hold your crosshair where he can appear, so you only have to click, not move your aim far.'
          : 'Expect the enemy where you are aiming and fire as soon as he shows: your crosshair was already close.',
        drill: 'reaction',
      });
    }
    return out;
  },
  limits: () => 'Sight times come from line traces every 0.03 s and the measured hitbox heights; a frame or two either way is possible.',
};

export const AIM_RULES: Rule[] = [shotMoving, lateStop, shotInAir, crosshairOff, longSpray, slowReaction];
