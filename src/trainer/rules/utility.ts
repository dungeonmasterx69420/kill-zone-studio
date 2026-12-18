// Utility and economy: team-flash, wasted-flash, unused-utility, he-no-damage, bad-buy, lost-save.
import type { RoundInfo } from '../../contract/types.ts';
import * as C from '../config.ts';
import type { TrainerContext } from '../context.ts';
import type { Rule } from '../rule.ts';
import type { Cost, RawFinding } from '../types.ts';
import { d1, weaponName } from '../words.ts';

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
  limits: (ctx) => 'Blind times follow the game server\'s flash formula with a fixed eye height; a flash that only just reaches around a corner can differ.'
    + (ctx.hltv ? '' : ' Teammates out of the recording\'s data are not counted, so a team flash can be missed.'),
};

/** Seconds of blindness of the teammates and enemies from one flash. */
function flashEffect(ctx: TrainerContext, t: number) {
  const mates = ctx.teammates(t).map((s) => ({ s, secs: ctx.blindSecondsFrom(s, t) })).filter((x) => x.secs > 0);
  const foes = ctx.enemies(t).map((s) => ({ s, secs: ctx.blindSecondsFrom(s, t) })).filter((x) => x.secs > 0);
  return { mates, foes, mateTotal: mates.reduce((a, x) => a + x.secs, 0), foeBest: Math.max(0, ...foes.map((x) => x.secs)) };
}

const wastedFlash: Rule = {
  id: 'wasted-flash', group: 'utility', title: 'Flash that blinded nobody', needs: ['player-present', 'map', 'grenade-owners'],
  round(ctx, r) {
    const out: RawFinding[] = [];
    for (const g of ctx.myGrenades(r, 'flashbang')) {
      const e = flashEffect(ctx, g.time);
      if (e.mateTotal >= C.TEAM_FLASH_SECONDS) continue; // team-flash reports it
      if (e.foeBest >= C.FLASH_USEFUL_SECONDS) continue;
      // an enemy missing from the demo's data (a player's own recording) may have been blinded
      if (ctx.enemies(g.time).some((s) => !ctx.tl.playerAt(s, g.time)?.present)) continue;
      // cost: he peeked after it and died to an enemy the flash did not blind
      let cost: Cost = 'none', note = '';
      const c = ctx.costAfter(g.time, r);
      const d = ctx.deathOf(ctx.slot, r);
      if (c.cost !== 'none' && d && d.killer > 0 && ctx.team(d.killer, d.time) !== ctx.side(r)) { cost = c.cost; note = c.note; }
      out.push({
        start: (g.thrown ?? g.time - 1.5) - 0.5, end: g.time + 1.5, at: g.time, cost, costNote: note, confidence: 'estimated',
        measures: [
          { label: 'Longest enemy blind time', value: d1(e.foeBest), unit: 's', limit: `${C.FLASH_USEFUL_SECONDS} s or more counts as a useful flash` },
          { label: 'Enemies alive', value: ctx.enemies(g.time).length },
        ],
        others: e.foes.map((f) => ctx.involved(f.s, g.time)),
        happened: e.foes.length
          ? `Your flashbang blinded ${e.foes.length === 1 ? 'an enemy' : `${e.foes.length} enemies`} for at most ${d1(e.foeBest)} s.`
          : 'Your flashbang blinded no enemy.',
        instead: 'Throw a flash where the enemy will be looking when it pops: over the wall or around the corner he holds, so it goes off in his view and not behind him or in the open.',
        drill: 'flash-lineups',
      });
    }
    return out;
  },
  limits: (ctx) => 'Blind times follow the game server\'s flash formula with a fixed eye height; a flash also makes enemies turn away, which is not counted.'
    + (ctx.hltv ? '' : ' Flashes that went off while an enemy was out of the recording\'s data are not judged.'),
};

/** CS weapon ids of the grenades (the WeaponList message, weapon_* ids). */
const GRENADE_IDS: { id: number; name: string }[] = [{ id: 25, name: 'flashbang' }, { id: 4, name: 'HE grenade' }, { id: 9, name: 'smoke grenade' }];

const unusedUtility: Rule = {
  id: 'unused-utility', group: 'utility', title: 'Died with grenades unused', needs: ['player-present', 'own-inventory'],
  round(ctx, r) {
    const d = ctx.deathOf(ctx.slot, r);
    if (!d || d.killer <= 0 || d.killer === ctx.slot || d.teamKill) return [];
    const menu = ctx.tl.weaponMenu;
    if (!menu) return [];
    const t = d.time - 0.05;
    let bits = -1;
    for (const c of menu.carried) { if (c.time <= t) bits = c.bits; else break; }
    if (bits === -1) return [];
    const held: string[] = [];
    for (const g of GRENADE_IDS) {
      if (!(bits & (1 << g.id))) continue;
      const w = menu.weapons.find((x) => x.id === g.id);
      const n = w && w.ammo1 !== undefined && w.ammo1 >= 0 ? ctx.tl.ammoCountAt?.(w.ammo1, t) ?? 1 : 1;
      if (n > 0) held.push(n > 1 ? `${n} ${g.name}s` : `${g.name.startsWith('HE') ? 'an' : 'a'} ${g.name}`);
    }
    if (!held.length) return [];
    const list = held.length > 1 ? `${held.slice(0, -1).join(', ')} and ${held[held.length - 1]}` : held[0];
    return [{
      start: d.time - 4, end: d.time + 1, at: d.time, cost: 'none', costNote: '', confidence: 'measured',
      measures: [{ label: 'Grenades carried at death', value: list }],
      others: [ctx.involved(d.killer, d.time)],
      happened: `${ctx.name(d.killer, d.time)} killed you while you still carried ${list}.`,
      instead: 'Use grenades before the fight they are for: flash before you peek, smoke off the angle you cross. A grenade you die with is money lost.',
      drill: 'utility-first',
    }];
  },
};

const heNoDamage: Rule = {
  id: 'he-no-damage', group: 'utility', title: 'HE grenades that did no damage', needs: ['player-present', 'enemy-health', 'grenade-owners'],
  match(ctx) {
    // one HE sends two explosion effects at the same moment (the game's fexplo and eexplo sprites)
    const mine = ctx.grenades().filter((g) => g.kind === 'hegrenade' && g.owner === ctx.slot && ctx.roundOf(g.time))
      .filter((g, i, all) => !all.slice(0, i).some((x) => Math.abs(x.time - g.time) < 0.1));
    if (mine.length < C.HE_MIN_THROWN) return [];
    const missed = mine.filter((g) => {
      const r = ctx.roundOf(g.time)!;
      const foes = ctx.tl.players.filter((p) => { const tm = ctx.team(p.slot, g.time); return (tm === 'T' || tm === 'CT') && tm !== ctx.team(ctx.slot, g.time); });
      return !foes.some((p) => ctx.healthDrops(p.slot, r).some((h) => h.time >= g.time - 0.05 && h.time <= g.time + C.HE_DAMAGE_DELAY
        && ((h.how === 'grenade' && h.by === ctx.slot) || (() => { const s = ctx.tl.playerAt(p.slot, h.time - C.SIGHT_STEP); return !!s && ctx.dist(s.origin, g.origin) <= C.HE_DAMAGE_RADIUS; })())));
    });
    const share = missed.length / mine.length;
    if (share < C.HE_NO_DAMAGE_SHARE) return [];
    const first = missed[0];
    return [{
      start: (first.thrown ?? first.time - 1.5) - 0.5, end: first.time + 1, at: first.time, cost: 'none', costNote: '', confidence: 'estimated',
      measures: [
        { label: 'HE grenades thrown', value: mine.length, limit: `${C.HE_MIN_THROWN} or more to count as a habit` },
        { label: 'With no damage to an enemy', value: `${missed.length} (${Math.round(share * 100)}%)`, n: mine.length, limit: `${Math.round(C.HE_NO_DAMAGE_SHARE * 100)}% or more` },
      ],
      others: [],
      happened: `${missed.length} of your ${mine.length} HE grenades in this match did no damage to an enemy.`,
      instead: 'Throw HE grenades where enemies stand still or must walk through: at a known hiding spot, at the end of a smoke, or at players stacked on a site. Bounce them so they land at their feet.',
      drill: 'grenade-lineups',
    }];
  },
};

/** Live rounds that start a half (pistol rounds): the first, and the first after the sides swap. */
function pistolRounds(ctx: TrainerContext): Set<number> {
  const out = new Set<number>();
  let prev: string | null = null;
  for (const r of ctx.live) {
    const s = ctx.side(r);
    if (prev === null || s !== prev) out.add(r.number);
    prev = s;
  }
  return out;
}

/** Money spent on the buy (decreases from the round start until BUY_WINDOW after freeze time),
 *  the money left, the best gun seen in hand, and the equipment value worked out from them. */
function buyOf(ctx: TrainerContext, slot: number, r: RoundInfo) {
  let spent = 0, prev: number | null = ctx.money(slot, r.startTime + 0.1);
  const startMoney = prev;
  const end = Math.min(r.freezeEndTime + C.BUY_WINDOW, r.endTime);
  for (let t = r.startTime + 0.35; t <= end; t += 0.25) {
    const m = ctx.money(slot, t);
    if (m !== null && prev !== null && m < prev) spent += prev - m;
    if (m !== null) prev = m;
  }
  let gun = 0, gunName: string | null = null;
  for (let t = r.freezeEndTime; t <= end; t += 0.5) {
    const w = ctx.state(slot, t)?.weapon;
    if (w && (C.PRICE[w] ?? 0) > gun && !C.GRENADES.includes(w)) { gun = C.PRICE[w]; gunName = w; }
  }
  return { spent, left: prev, startMoney, gun, gunName, equip: Math.max(spent, gun) };
}

const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

const badBuy: Rule = {
  id: 'bad-buy', group: 'utility', title: 'Buy out of step with the team', needs: ['player-present', 'money'],
  round(ctx, r) {
    if (pistolRounds(ctx).has(r.number)) return [];
    const side = ctx.side(r);
    const mates = ctx.tl.aliveAt(side, r.freezeEndTime + 0.1).filter((s) => s !== ctx.slot);
    if (mates.length < 2) return [];
    const me = buyOf(ctx, ctx.slot, r);
    if (me.startMoney === null) return [];
    const team = mates.map((s) => buyOf(ctx, s, r).equip);
    const med = median(team);
    const at = r.freezeEndTime;
    const base = {
      start: r.startTime, end: r.freezeEndTime + 3, at, cost: 'none' as const, costNote: '', confidence: 'estimated' as const,
      others: [], drill: 'economy' as const,
    };
    const measures = [
      { label: 'Your money at the round start', value: `$${me.startMoney}` },
      { label: 'Your equipment (estimated)', value: `$${me.equip}`, limit: `eco under $${C.ECO_BELOW}, full from $${C.FULL_FROM}` },
      { label: "Teammates' median equipment (estimated)", value: `$${med}`, n: mates.length },
    ];
    if (me.equip >= C.ECO_BELOW && med < C.ECO_BELOW && me.left !== null && me.left < C.MONEY_FOR_FULL) {
      return [{
        ...base, measures: [...measures, { label: 'Money left after the buy', value: `$${me.left}`, limit: `under $${C.MONEY_FOR_FULL} (not enough for a full buy next round)` }],
        happened: `You bought for about $${me.equip} while your teammates saved (median $${med}), and kept $${me.left}.`,
        instead: 'Buy with the team: when they save, save too, so all of you can buy fully together next round. One player with a rifle rarely wins against five.',
      }];
    }
    if (me.equip < C.ECO_BELOW && med >= C.FULL_FROM && me.startMoney >= C.MONEY_FOR_FULL) {
      return [{
        ...base, measures,
        happened: `Your team bought fully (median about $${med}) and you had $${me.startMoney}, but your equipment was about $${me.equip}.`,
        instead: 'When the team buys fully and you have the money, buy rifle, armour and grenades with them: the round is played five against five.',
      }];
    }
    return [];
  },
  limits: (ctx) => (ctx.own ? 'Teammates\' purchases are worked out from their money and the guns seen in their hands.' : 'Equipment is worked out from money spent and the guns seen in hand: armour and grenades bought in an earlier round are not seen.'),
};

const lostSave: Rule = {
  id: 'lost-save', group: 'utility', title: 'Weapon lost in a lost round', needs: ['player-present'],
  round(ctx, r) {
    if (ctx.won(r) !== false) return [];
    const d = ctx.deathOf(ctx.slot, r);
    if (!d || d.teamKill) return [];
    const side = ctx.side(r), foeSide = side === 'T' ? 'CT' : 'T';
    // the most valuable gun seen in his hand this round, still held shortly before the death
    let gun: string | null = null;
    for (let t = d.time - 3; t <= d.time - 0.05; t += 0.25) {
      const w = ctx.tl.playerAt(ctx.slot, t)?.weapon;
      if (w && (C.PRICE[w] ?? 0) > (gun ? C.PRICE[gun] : 0) && !C.GRENADES.includes(w)) gun = w;
    }
    if (!gun || (C.PRICE[gun] ?? 0) < C.SAVE_WEAPON_VALUE) return [];
    // the first moment the round was lost by what he could know: the scoreboard and the bomb clock
    const plant = ctx.tl.bombEvents.find((b) => b.type === 'planted' && b.time >= r.freezeEndTime && b.time <= r.endTime)?.time ?? r.bombPlantTime;
    // a Terrorist whose bomb went down before he died was playing for it, not throwing a save away
    if (side === 'T' && plant !== null && plant < d.time) return [];
    let lostAt: number | null = null, why = '';
    for (let t = r.freezeEndTime; t <= d.time - C.SAVE_DECIDE; t += 0.25) {
      const mine = ctx.tl.aliveAt(side, t).length, theirs = ctx.tl.aliveAt(foeSide, t).length;
      // after the plant the Terrorists play for the bomb clock: not a lost round for them
      const tHoldsBomb = side === 'T' && plant !== null && t >= plant;
      if (!tHoldsBomb && mine <= C.SAVE_MAX_ALIVE && theirs - mine >= C.SAVE_ODDS) { lostAt = t; why = `${mine} against ${theirs}`; break; }
      if (side === 'CT' && plant !== null && t >= plant) {
        const kit = ctx.tl.playerAt(ctx.slot, t)?.hasDefuser ?? false;
        const left = C.C4_TIMER - (t - plant);
        if (left < (kit ? C.DEFUSE_TIME_KIT : C.DEFUSE_TIME)) { lostAt = t; why = `${d1(Math.max(0, left))} s left on the bomb, a defuse takes ${kit ? C.DEFUSE_TIME_KIT : C.DEFUSE_TIME} s`; break; }
      }
    }
    if (lostAt === null) return [];
    const killer = d.killer > 0 && d.killer !== ctx.slot ? ctx.name(d.killer, d.time) : null;
    return [{
      start: lostAt - 1, end: d.time + 1, at: d.time, cost: 'none', costNote: `You lost a $${C.PRICE[gun]} ${weaponName(gun)}.`, confidence: 'measured',
      measures: [
        { label: 'Weapon', value: weaponName(gun), unit: undefined, limit: `worth $${C.SAVE_WEAPON_VALUE} or more` },
        { label: 'When the round was lost', value: why, limit: side === 'CT' ? `${C.SAVE_MAX_ALIVE} or fewer alive and ${C.SAVE_ODDS} or more down, or no time to defuse` : `${C.SAVE_MAX_ALIVE} or fewer alive and ${C.SAVE_ODDS} or more down` },
        { label: 'Time from then to your death', value: d1(d.time - lostAt), unit: 's' },
      ],
      others: d.killer > 0 && d.killer !== ctx.slot ? [ctx.involved(d.killer, d.time)] : [],
      happened: `${d1(d.time - lostAt)} s after the round was lost (${why}) you ${killer ? `were killed by ${killer}` : 'died'} and lost your ${weaponName(gun)}.`,
      instead: 'When the round cannot be won, save: hide away from where the enemies are, and keep the weapon for the next round.',
      drill: 'economy',
    }];
  },
};

export const UTILITY_RULES: Rule[] = [teamFlash, wastedFlash, unusedUtility, heNoDamage, badBuy, lostSave];
