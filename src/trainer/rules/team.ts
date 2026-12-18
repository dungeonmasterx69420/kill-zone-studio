// Teamplay: untraded-death, missed-trade, stacked, late-rotate.
import type { RoundInfo, Vec3 } from '../../contract/types.ts';
import type { MapBox } from '../../render/map/tracemap.ts';
import * as C from '../config.ts';
import type { TrainerContext } from '../context.ts';
import type { Rule } from '../rule.ts';
import type { RawFinding } from '../types.ts';
import { d1, u } from '../words.ts';

const untradedDeath: Rule = {
  id: 'untraded-death', group: 'team', title: 'Death nobody traded', needs: ['player-present'],
  round(ctx, r) {
    const d = ctx.deathOf(ctx.slot, r);
    if (!d || d.killer <= 0 || d.killer === ctx.slot || d.teamKill) return [];
    const before = d.time - 0.05;
    const mates = ctx.teammates(before);
    if (!mates.length) return []; // last alive: nobody to trade
    const side = ctx.side(r);
    const traded = ctx.kills(r).some((k) => k.victim === d.killer && k.time > d.time && k.time <= d.time + C.TRADE_WINDOW
      && ctx.team(k.killer, k.time) === side && !k.teamKill);
    if (traded) return [];
    const me = ctx.state(ctx.slot, before) ?? ctx.tl.playerAt(ctx.slot, before);
    let nearest = Infinity, who = 0;
    for (const m of mates) {
      const p = ctx.state(m, before);
      if (!me || !p) continue;
      const dd = ctx.dist(me.origin, p.origin);
      if (dd < nearest) { nearest = dd; who = m; }
    }
    const known = Number.isFinite(nearest);
    const left = known && nearest > C.GROUP_DISTANCE;
    const { cost, note } = ctx.costAfter(d.time, r, 0.1);
    const killer = ctx.name(d.killer, d.time);
    return [{
      start: d.time - 3, end: d.time + C.TRADE_WINDOW, at: d.time, cost, costNote: note,
      confidence: known ? 'measured' : 'estimated',
      measures: [
        { label: 'Nearest living teammate', value: known ? u(nearest) : null, unit: 'units', limit: `${C.GROUP_DISTANCE} or less counts as with the group` },
        { label: 'Teammates alive', value: mates.length },
        { label: 'Trade window', value: C.TRADE_WINDOW, unit: 's' },
      ],
      others: [ctx.involved(d.killer, d.time), ...(who ? [ctx.involved(who, before)] : [])],
      happened: `${killer} killed you and no teammate killed ${killer} within ${C.TRADE_WINDOW} s.${known ? ` Your nearest teammate was ${u(nearest)} units away.` : ''}`,
      instead: left
        ? 'Fight where a teammate can see your killer: stay within about 1200 units of the group, or fall back to them before you take a fight.'
        : 'Your team was close but did not trade. Say where you are fighting and peek together, so the second player can swing right after you.',
      drill: 'trade-spacing',
      teamNote: known && !left,
    }];
  },
};


/** The player shot at or was hurt by an enemy other than `not` between from and to. */
function busyWithOther(ctx: TrainerContext, r: RoundInfo, not: number, from: number, to: number): number | null {
  for (const s of ctx.shots(ctx.slot)) {
    if (s.time < from || s.time > to) continue;
    const t = ctx.targetOf(s);
    if (t && t.slot !== not) return t.slot;
  }
  for (const h of ctx.healthDrops(ctx.slot, r)) {
    if (h.time >= from && h.time <= to && h.by !== null && h.by !== not && ctx.team(h.by, h.time) !== ctx.side(r)) return h.by;
  }
  return null;
}

const missedTrade: Rule = {
  id: 'missed-trade', group: 'team', title: 'Missed trade', needs: ['player-present', 'map'],
  round(ctx, r) {
    const out: RawFinding[] = [];
    const side = ctx.side(r);
    const myDeath = ctx.deathOf(ctx.slot, r);
    for (const k of ctx.kills(r)) {
      if (k.victim === ctx.slot || k.killer <= 0 || k.teamKill || k.killer === k.victim) continue;
      if (ctx.team(k.victim, k.time - 0.05) !== side || ctx.team(k.killer, k.time - 0.05) === side) continue;
      const me = ctx.state(ctx.slot, k.time - 0.05);
      const victim = ctx.tl.playerAt(k.victim, k.time - 0.05);
      if (!me || !victim) continue;
      const dist = ctx.dist(me.origin, victim.origin);
      if (dist > C.TRADE_DISTANCE) continue;
      const until = k.time + C.TRADE_WINDOW;
      const traded = ctx.kills(r).some((x) => x.victim === k.killer && x.time > k.time && x.time <= until && ctx.team(x.killer, x.time) === side && !x.teamKill);
      if (traded) continue;
      // the player died in the window: that is his own fight (untraded-death, lost duels)
      if (myDeath && myDeath.time > k.time && myDeath.time <= until) continue;
      if (busyWithOther(ctx, r, k.killer, k.time - 1, until)) continue;
      const seen = ctx.spots(ctx.slot, k.killer, r).find((s) => s.end >= k.time - 0.5 && s.start <= until) ?? null;
      // nothing he could act on: the killer never in view and no clear line to the teammate (another floor, behind a wall)
      const lineToMate = ctx.clearLine(ctx.eye(me), [victim.origin[0], victim.origin[1], victim.origin[2] + 17], k.time - 0.05);
      if (!seen && !lineToMate) continue;
      const shots = ctx.shots(ctx.slot).filter((s) => s.time >= k.time - 0.5 && s.time <= until && (ctx.aimError(s, k.killer) ?? 99) <= C.AIMED_AT).length;
      const killer = ctx.name(k.killer, k.time), mate = ctx.name(k.victim, k.time);
      const { cost, note } = ctx.costAfter(k.time, r);
      out.push({
        start: k.time - 2, end: until, at: k.time, cost, costNote: note, confidence: 'estimated',
        measures: [
          { label: `Distance to ${mate}`, value: u(dist), unit: 'units', limit: `${C.TRADE_DISTANCE} or less (the site's trade distance)` },
          { label: `${killer} in your view`, value: seen ? `yes, ${d1(Math.max(0, seen.start - k.time))} s after the death` : 'no' },
          { label: `Shots at ${killer}`, value: shots },
          { label: `Clear line to ${mate} when he died`, value: lineToMate ? 'yes' : 'no' },
          { label: 'Trade window', value: C.TRADE_WINDOW, unit: 's' },
        ],
        others: [ctx.involved(k.killer, k.time), ctx.involved(k.victim, k.time - 0.05)],
        happened: `${killer} killed ${mate} ${u(dist)} units from you and nobody killed ${killer} within ${C.TRADE_WINDOW} s. `
          + (seen ? (shots ? `${killer} came into your view and you fired ${shots} shot${shots === 1 ? '' : 's'} at him without killing him.` : `${killer} came into your view and you did not shoot at him.`)
            : `${killer} did not come into your view.`),
        instead: seen
          ? 'When a teammate dies next to you, the killer is often still aiming at that spot: swing at once, before he moves or reloads, and commit to the shot.'
          : 'Stay close enough that you can see the angle your teammate is peeking, so that when he dies you can swing on the killer right away.',
        drill: 'trade-spacing',
      });
    }
    return out;
  },
};

/** Units from a point to a box (0 inside). */
function toBox(p: Vec3, b: MapBox): number {
  const dx = Math.max(b.mins[0] - p[0], 0, p[0] - b.maxs[0]);
  const dy = Math.max(b.mins[1] - p[1], 0, p[1] - b.maxs[1]);
  const dz = Math.max(b.mins[2] - p[2], 0, p[2] - b.maxs[2]);
  return Math.hypot(dx, dy, dz);
}
const centre = (b: MapBox): Vec3 => [(b.mins[0] + b.maxs[0]) / 2, (b.mins[1] + b.maxs[1]) / 2, (b.mins[2] + b.maxs[2]) / 2];
const plantOf = (ctx: TrainerContext, r: RoundInfo): { time: number; origin: Vec3 | null } | null => {
  const e = ctx.tl.bombEvents.find((b) => b.type === 'planted' && b.time >= r.freezeEndTime && b.time <= r.endTime);
  if (e) return { time: e.time, origin: e.origin };
  return r.bombPlantTime !== null ? { time: r.bombPlantTime, origin: null } : null;
};
const STACK_STEP = 0.5;
/** Ts seen near a site (or a kill there): the CTs had reason to go there. */
const STACK_THREAT = 1500;

const stacked: Rule = {
  id: 'stacked', group: 'team', title: 'Stacking one bomb site', needs: ['player-present', 'map'],
  round(ctx, r) {
    if (ctx.side(r) !== 'CT') return [];
    const sites = ctx.map?.bombTargets ?? [];
    if (sites.length < 2) return [];
    const plant = plantOf(ctx, r);
    const stop = Math.min(r.freezeEndTime + C.STACK_EARLY, plant ? plant.time : Infinity, ctx.deathOf(ctx.slot, r)?.time ?? Infinity, r.endTime);
    const kills = ctx.kills(r);
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i];
      const arrived = new Map<number, number>();
      let since: number | null = null, count = 0, members: number[] = [];
      for (let t = r.freezeEndTime; t <= stop; t += STACK_STEP) {
        const cts = ctx.tl.aliveAt('CT', t);
        const near = cts.filter((s) => { const p = ctx.state(s, t); return p ? toBox(p.origin, site) <= C.STACK_RADIUS : false; });
        for (const s of cts) if (!near.includes(s)) arrived.delete(s);
        for (const s of near) if (!arrived.has(s)) arrived.set(s, t);
        // a reason to be there: a T seen by the player near the site, or a kill near it
        const threat = ctx.enemies(t).some((e) => { const p = ctx.state(e, t); return p && toBox(p.origin, site) <= STACK_THREAT && ctx.sees(ctx.slot, e, t); })
          || kills.some((k) => k.time <= t && k.time >= r.freezeEndTime && k.victimOrigin && toBox(k.victimOrigin, site) <= STACK_THREAT);
        if (threat) break;
        if (near.length >= C.STACK_COUNT && near.includes(ctx.slot)) {
          if (since === null) { since = t; members = near; }
          count = near.length;
          if (t - since >= C.STACK_TIME) {
            const order = [...arrived].filter(([s]) => near.includes(s)).sort((a, b) => a[1] - b[1]);
            const last = order[order.length - 1]?.[0] === ctx.slot && order.length > 1 && order[order.length - 1][1] > order[order.length - 2][1];
            const at = since;
            return [{
              start: at - 3, end: t, at, cost: 'none', costNote: '', confidence: 'estimated',
              measures: [
                { label: 'CTs at one bomb site', value: count, limit: `${C.STACK_COUNT} or more within ${C.STACK_RADIUS} units` },
                { label: 'Time there', value: d1(t - since), unit: 's', limit: `${C.STACK_TIME} s or more in the first ${C.STACK_EARLY} s` },
                { label: 'Bomb sites on the map', value: sites.length },
              ],
              others: members.filter((s) => s !== ctx.slot).map((s) => ctx.involved(s, at)),
              happened: `${count} of your team, you included, held the same bomb site for ${d1(t - since)} s early in the round, with no Terrorist seen near it.`,
              instead: last
                ? 'You were the last to join: check where your teammates are on the radar and hold the other site or the middle when one site already has enough players.'
                : 'Agree on a setup before the round: about two players per site and one in between, then move only on information.',
              drill: 'rotation',
              teamNote: !last,
            }];
          }
        } else since = null;
      }
    }
    return [];
  },
  unavailable: (ctx) => ((ctx.map?.bombTargets?.length ?? 0) < 2 ? 'This map has fewer than two bomb sites in its map file, so stacking cannot be checked.' : null),
};

const lateRotate: Rule = {
  id: 'late-rotate', group: 'team', title: 'Late rotation', needs: ['player-present'],
  round(ctx, r) {
    if (ctx.side(r) !== 'CT') return [];
    const plant = plantOf(ctx, r);
    if (!plant || !plant.origin) return [];
    const bomb = plant.origin;
    const at0 = ctx.state(ctx.slot, plant.time);
    if (!at0) return [];
    const d0 = ctx.dist(at0.origin, bomb);
    if (d0 < C.ROTATE_FAR) return [];
    // a save is the right call when the odds are bad: not late, just not going
    const mates = ctx.tl.aliveAt('CT', plant.time).length, foes = ctx.tl.aliveAt('T', plant.time).length;
    if (foes - mates >= C.SAVE_ODDS) return [];
    const death = ctx.deathOf(ctx.slot, r);
    const stop = Math.min(r.endTime, death ? death.time : Infinity, plant.time + C.C4_TIMER);
    let moved: number | null = null;
    for (let t = plant.time; t + 0.5 <= stop; t += 0.25) {
      const a = ctx.state(ctx.slot, t), b = ctx.state(ctx.slot, t + 0.5);
      if (!a || !b) continue;
      if (ctx.dist(a.origin, bomb) - ctx.dist(b.origin, bomb) >= 50) { moved = t; break; }
    }
    const delay = (moved ?? stop) - plant.time;
    if (delay <= C.LATE_ROTATE) return [];
    // fighting in that time: he could not leave
    if (ctx.mySpots(r).some((s) => s.end >= plant.time && s.start <= plant.time + delay)) return [];
    return [{
      start: plant.time - 1, end: plant.time + delay + 1, at: plant.time, cost: 'none', costNote: '', confidence: 'estimated',
      measures: [
        { label: 'Distance to the bomb at the plant', value: u(d0), unit: 'units', limit: `${C.ROTATE_FAR} or more counts as far` },
        { label: 'Time until you moved toward it', value: moved === null ? `${d1(delay)} s or more (never)` : d1(delay), unit: moved === null ? undefined : 's', limit: `${C.LATE_ROTATE} s or less` },
        { label: 'CTs and Ts alive at the plant', value: `${mates} against ${foes}` },
      ],
      others: [],
      happened: moved === null
        ? `The bomb was planted ${u(d0)} units from you and you did not move toward it${death ? ' before you died' : ''}.`
        : `The bomb was planted ${u(d0)} units from you and you started moving toward it ${d1(delay)} s later.`,
      instead: `When you hear the plant and are far away, start the rotation at once: from ${u(d0)} units the walk takes most of the ${C.C4_TIMER} s bomb timer, and the defuse takes ${C.DEFUSE_TIME} s (${C.DEFUSE_TIME_KIT} s with a kit).`,
      drill: 'rotation',
    }];
  },
};

export const TEAM_RULES: Rule[] = [untradedDeath, missedTrade, stacked, lateRotate];
