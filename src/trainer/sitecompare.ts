// The same counts from the demo and from kill-zone.net, side by side (docs/DESIGN.md,
// "kill-zone.net stats"). Each side keeps its own number and source; they are never averaged or
// mixed into one. Only counts the site defines the same way as the demo can measure are listed.
// Pure: runs in the page and in Node.
import * as C from './config.ts';
import type { TrainerContext } from './context.ts';
import { statCell, type KzStatsPage } from './sitestats.ts';

export interface SiteComparison {
  what: string;
  /** How both sides count it (the site's own definition when it gives one). */
  definition: string;
  demo: { value: number | null; text: string; note?: string };
  site: { value: number | null; text: string; where: string } | { missing: string };
  /** true when both have a number and they match; null when one side has none. */
  agree: boolean | null;
}

interface Measure {
  what: string;
  section: string;
  column: string;
  definition: string;
  /** A percentage (compared within half a point) rather than a count. */
  percent?: boolean;
  demo: (ctx: TrainerContext) => { value: number | null; note?: string };
}

/** Kills of live rounds, up to the next round's start: the game and the site also count kills
 *  in the seconds after a round was won. */
const live = (ctx: TrainerContext) => ctx.live.flatMap((r) => {
  const next = ctx.tl.rounds.find((x) => x.startTime > r.startTime);
  const end = next ? next.startTime : r.endTime + 10;
  return ctx.tl.kills.filter((k) => k.time >= r.startTime && k.time < end);
});

function myDeathsToEnemies(ctx: TrainerContext) {
  return live(ctx).filter((k) => k.victim === ctx.slot && k.killer > 0 && k.killer !== ctx.slot && !k.teamKill);
}
/** A death to an enemy is traded when a teammate kills the killer within TRADE_WINDOW. */
function traded(ctx: TrainerContext, d: { time: number; killer: number }): boolean {
  return ctx.tl.kills.some((k) => k.victim === d.killer && k.time > d.time && k.time <= d.time + C.TRADE_WINDOW
    && k.killer > 0 && k.killer !== ctx.slot && !k.teamKill && ctx.team(k.killer, k.time) === ctx.team(ctx.slot, d.time));
}
function thrown(ctx: TrainerContext, kind: 'flashbang' | 'hegrenade' | 'smokegrenade') {
  return { value: ctx.live.reduce((n, r) => n + ctx.myGrenades(r, kind).length, 0), note: 'counted from the grenades going off in the demo' };
}

const MEASURES: Measure[] = [
  {
    what: 'Kills', section: 'Scoreboard', column: 'K', definition: 'Enemies killed in live rounds.',
    demo: (ctx) => ({ value: live(ctx).filter((k) => k.killer === ctx.slot && k.victim !== ctx.slot && !k.teamKill).length }),
  },
  {
    what: 'Deaths', section: 'Scoreboard', column: 'D', definition: 'Deaths in live rounds.',
    demo: (ctx) => ({ value: live(ctx).filter((k) => k.victim === ctx.slot).length }),
  },
  {
    what: 'Headshot kills', section: 'Scoreboard', column: 'HS%', percent: true, definition: 'Share of kills that were headshots.',
    demo: (ctx) => {
      const k = live(ctx).filter((x) => x.killer === ctx.slot && x.victim !== ctx.slot && !x.teamKill);
      return k.length ? { value: (100 * k.filter((x) => x.headshot).length) / k.length, note: `of ${k.length} kills` } : { value: null, note: 'no kills' };
    },
  },
  {
    what: 'Untraded deaths', section: 'Duels', column: 'Untraded deaths', definition: 'Deaths to an enemy that no teammate traded within 5 s.',
    demo: (ctx) => ({ value: myDeathsToEnemies(ctx).filter((d) => !traded(ctx, d)).length }),
  },
  {
    what: 'Deaths traded', section: 'Duels', column: 'Deaths traded', definition: 'Deaths a teammate traded: they killed your killer within 5 s.',
    demo: (ctx) => ({ value: myDeathsToEnemies(ctx).filter((d) => traded(ctx, d)).length }),
  },
  { what: 'Flashbangs thrown', section: 'Utility', column: 'Flashes', definition: 'Flashbangs thrown in live rounds.', demo: (ctx) => thrown(ctx, 'flashbang') },
  { what: 'HE grenades thrown', section: 'Utility', column: 'HE', definition: 'HE grenades thrown in live rounds.', demo: (ctx) => thrown(ctx, 'hegrenade') },
  { what: 'Smoke grenades thrown', section: 'Utility', column: 'Smokes', definition: 'Smoke grenades thrown in live rounds.', demo: (ctx) => thrown(ctx, 'smokegrenade') },
  {
    what: 'Died reloading', section: 'Misc', column: 'Died reloading', definition: 'Deaths to an enemy while reloading.',
    demo: (ctx) => {
      if (!ctx.needs.animations.ok) return { value: null, note: 'not checked: the demo has no reload animations for you' };
      return { value: myDeathsToEnemies(ctx).filter((d) => ctx.reloadAt(ctx.slot, d.time - 0.05)).length };
    },
  },
  {
    what: 'Died holding a grenade', section: 'Misc', column: 'Died holding nade', definition: 'Deaths to an enemy with a grenade in hand.',
    demo: (ctx) => {
      const deaths = myDeathsToEnemies(ctx);
      const held = deaths.map((d) => ctx.weapon(ctx.slot, d.time - 0.05));
      if (deaths.length && held.every((w) => w === null)) return { value: null, note: 'not checked: the demo does not say what you held' };
      return { value: held.filter((w) => w !== null && C.GRENADES.includes(w)).length };
    },
  },
];

const fmt = (v: number, percent?: boolean) => (percent ? `${v.toFixed(1)}%` : String(v));

/** The demo's and the site's numbers for the signed-in player of a match page. */
export function compareWithSite(ctx: TrainerContext, page: KzStatsPage, sitePlayerId: number): SiteComparison[] {
  return MEASURES.map((m) => {
    const d = m.demo(ctx);
    const demo = { value: d.value, text: d.value === null ? 'not checked' : fmt(d.value, m.percent), ...(d.note ? { note: d.note } : {}) };
    const c = statCell(page, m.section, m.column, sitePlayerId);
    if ('missing' in c) return { what: m.what, definition: m.definition, demo, site: { missing: c.missing }, agree: null };
    // a "-" cell is no data on the site, never zero
    const value = c.cell.nums ? c.cell.nums[0] : null;
    const site = { value, text: c.cell.nums ? c.cell.text : 'no data', where: `kill-zone.net, ${m.section}, "${m.column}"` };
    const agree = value === null || d.value === null ? null : m.percent ? Math.abs(value - d.value) <= 0.5 : value === d.value;
    return { what: m.what, definition: m.definition, demo, site, agree };
  });
}
