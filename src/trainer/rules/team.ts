// Teamplay: untraded-death, missed-trade, stacked, late-rotate.
import * as C from '../config.ts';
import type { Rule } from '../rule.ts';
import { u } from '../words.ts';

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

export const TEAM_RULES: Rule[] = [untradedDeath];
