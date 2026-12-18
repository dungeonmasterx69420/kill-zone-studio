// Utility and economy: team-flash, wasted-flash, unused-utility, he-no-damage, bad-buy, lost-save.
import * as C from '../config.ts';
import type { Rule } from '../rule.ts';
import type { Cost } from '../types.ts';
import { d1 } from '../words.ts';

const teamFlash: Rule = {
  id: 'team-flash', group: 'utility', title: 'Flashing your team', needs: ['player-present', 'map', 'grenade-owners'],
  round(ctx, r) {
    const out = [];
    for (const g of ctx.myGrenades(r, 'flashbang')) {
      const mates = ctx.teammates(g.time).map((s) => ({ s, secs: ctx.blindSecondsFrom(s, g.time) })).filter((x) => x.secs > 0);
      const total = mates.reduce((a, x) => a + x.secs, 0);
      if (total < C.TEAM_FLASH_SECONDS) continue;
      const foes = ctx.enemies(g.time).map((s) => ({ s, secs: ctx.blindSecondsFrom(s, g.time) })).filter((x) => x.secs > 0);
      const foeTotal = foes.reduce((a, x) => a + x.secs, 0);
      // a blinded teammate who died while still blind
      let cost: Cost = 'none', note = '';
      for (const m of mates) {
        const d = ctx.deathOf(m.s, r);
        if (d && d.time >= g.time && d.time <= g.time + m.secs && ctx.team(d.killer, d.time) !== ctx.side(r)) {
          cost = 'death';
          note = `${ctx.name(m.s, d.time)} died ${d1(d.time - g.time)} s later while still blind.`;
          break;
        }
      }
      out.push({
        start: (g.thrown ?? g.time - 1.5) - 0.5, end: g.time + Math.max(1, ...mates.map((m) => m.secs)), at: g.time, cost, costNote: note,
        confidence: 'estimated' as const,
        measures: [
          { label: 'Teammates blind', value: mates.length, limit: `${C.TEAM_FLASH_SECONDS} s in total or more counts` },
          { label: 'Teammate blind time', value: d1(total), unit: 's' },
          { label: 'Enemies blind', value: foes.length },
          { label: 'Enemy blind time', value: d1(foeTotal), unit: 's' },
        ],
        others: [...mates.map((m) => ctx.involved(m.s, g.time)), ...foes.map((f) => ctx.involved(f.s, g.time))],
        happened: `Your flashbang blinded ${mates.length === 1 ? 'a teammate' : `${mates.length} teammates`} for ${d1(total)} s in total`
          + (foes.length ? ` and ${foes.length === 1 ? 'an enemy' : `${foes.length} enemies`} for ${d1(foeTotal)} s.` : ' and no enemy.'),
        instead: 'Throw flashes so they pop on the enemy side of the wall, and say "flashing" first so teammates turn away.',
        drill: 'flash-lineups' as const,
      });
    }
    return out;
  },
  limits: () => 'Blind times follow the game server\'s flash formula with a fixed eye height; a flash that only just reaches around a corner can differ.',
};

export const UTILITY_RULES: Rule[] = [teamFlash];
