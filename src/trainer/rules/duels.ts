// Deaths and duels: multi-peek, repeek-hurt, died-reloading, died-holding, lost-advantage, dry-peek.
import type { KillEvent, RoundInfo } from '../../contract/types.ts';
import * as C from '../config.ts';
import type { TrainerContext } from '../context.ts';
import type { Rule } from '../rule.ts';
import type { Cost, RawFinding } from '../types.ts';
import { d1, ms, u, weaponName } from '../words.ts';

/** The player's death to an enemy in a round (not a suicide, the world or a teammate), or null. */
function deathToEnemy(ctx: TrainerContext, r: RoundInfo): KillEvent | null {
  const d = ctx.deathOf(ctx.slot, r);
  return d && d.killer > 0 && d.killer !== ctx.slot && !d.teamKill ? d : null;
}

/** First time in [from, to] the viewer saw the target, or null. */
function firstSeen(ctx: TrainerContext, viewer: number, target: number, from: number, to: number): number | null {
  for (let t = Math.max(from, 0); t <= to; t += C.SIGHT_STEP) if (ctx.sees(viewer, target, t)) return t;
  return null;
}

/** Highest horizontal speed of the player over [from, to]. */
function topSpeed(ctx: TrainerContext, slot: number, from: number, to: number): number {
  let best = 0;
  for (let t = from; t <= to; t += 0.1) {
    const p = ctx.state(slot, t);
    if (p) best = Math.max(best, ctx.speed(p));
  }
  return best;
}

/** "a, b and c". */
function listNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The line from the enemy to the player at t opened by the player's move: from where the enemy
 *  stands at t, the player's head and chest PEEK_LOOKBACK seconds earlier were both out of sight. */
function openedByMe(ctx: TrainerContext, e: number, t: number): boolean {
  const him = ctx.state(e, t), before = ctx.state(ctx.slot, t - C.PEEK_LOOKBACK);
  if (!him || !before) return false;
  const eye = ctx.eye(him);
  return !ctx.clearLine(eye, ctx.head(before), t) && !ctx.clearLine(eye, ctx.chest(before), t);
}

const multiPeek: Rule = {
  id: 'multi-peek', group: 'duels', title: 'Peeking more than one enemy', needs: ['player-present', 'map', 'enemy-positions'],
  round(ctx, r) {
    const d = deathToEnemy(ctx, r);
    if (!d) return [];
    if (ctx.clockLeft(d.time) < C.LAST_SECONDS) return []; // last-seconds rush
    const from = d.time - C.MULTI_PEEK_WINDOW;
    const firstLine = new Map<number, number>();
    for (const e of ctx.enemies(d.time - 0.05)) {
      for (let t = from; t < d.time; t += C.SIGHT_STEP) {
        if (ctx.exposed(ctx.slot, e, t)) { firstLine.set(e, t); break; }
      }
    }
    if (firstLine.size < C.MULTI_PEEK_ENEMIES) return [];
    const times = [...firstLine.values()].sort((a, b) => a - b);
    const at = times[C.MULTI_PEEK_ENEMIES - 1];
    const speed = topSpeed(ctx, ctx.slot, times[0] - 1, at);
    if (speed <= C.PEEK_SPEED) return []; // they came to him
    // at least one of the lines opened because the player moved, not because the enemy did
    if (![...firstLine].some(([e, t]) => openedByMe(ctx, e, t))) return [];
    const { cost, note } = ctx.costAfter(at, r);
    const names = [...firstLine.keys()].map((e) => ctx.name(e, at));
    return [{
      start: times[0] - 2, end: d.time + 1, at, cost, costNote: note, confidence: 'estimated',
      measures: [
        { label: 'Enemies with a line to you', value: firstLine.size, limit: `fewer than ${C.MULTI_PEEK_ENEMIES} in the last ${C.MULTI_PEEK_WINDOW} s` },
        { label: 'Your top speed as you moved in', value: u(speed), unit: 'u/s', limit: `moving counts above ${C.PEEK_SPEED}` },
        { label: 'Round clock left', value: Math.round(ctx.clockLeft(d.time)), unit: 's', limit: `not counted under ${C.LAST_SECONDS}` },
      ],
      others: [...firstLine.keys()].map((e) => ctx.involved(e, at)),
      happened: `You moved into a spot where ${listNames(names)} could all shoot you, and died ${d1(d.time - at)} s later.`,
      instead: 'Take one angle at a time: clear one spot from cover, then the next, so only one enemy can shoot you at once.',
      drill: 'one-angle',
    }];
  },
  limits: () => 'Lines of sight run to the measured head and chest heights; a player only partly in the open can count either way.',
};

const repeekHurt: Rule = {
  id: 'repeek-hurt', group: 'duels', title: 'Peeking again while hurt', needs: ['player-present', 'map', 'own-health', 'enemy-positions'],
  round(ctx, r) {
    const out: RawFinding[] = [];
    const drops = ctx.healthDrops(ctx.slot, r);
    const used = new Set<number>();
    for (const drop of drops) {
      const e = drop.by;
      if (e === null || drop.after <= 0 || drop.after > C.REPEEK_HEALTH || used.has(e)) continue;
      if (ctx.team(e, drop.time) === ctx.side(r)) continue;
      // the line broke, then the player moved back into it
      let broke: number | null = null, back: number | null = null;
      for (let t = drop.time; t <= drop.time + C.REPEEK_WINDOW; t += C.SIGHT_STEP) {
        if (!ctx.state(ctx.slot, t) || !ctx.state(e, t)) break;
        const line = ctx.exposed(ctx.slot, e, t);
        if (broke === null) { if (!line) broke = t; } else if (line) { back = t; break; }
      }
      if (broke === null || back === null) continue;
      const pa = ctx.state(ctx.slot, broke), pb = ctx.state(ctx.slot, back);
      if (!pa || !pb || ctx.dist(pa.origin, pb.origin) < C.REPEEK_MOVED || topSpeed(ctx, ctx.slot, broke, back) <= C.HOLDING_SPEED) continue;
      // he used a flash or smoke in between: that is a planned re-peek
      if (ctx.myGrenades(r).some((g) => g.kind !== 'hegrenade' && g.time >= drop.time && g.time <= back! + 0.5)) continue;
      // he won it: killed that enemy without being hit again
      const kill = ctx.kills(r).find((k) => k.killer === ctx.slot && k.victim === e && k.time >= back! && k.time <= back! + C.DEATH_LINK);
      const hitAgain = drops.some((x) => x.by === e && x.time > back! && x.time <= back! + C.DEATH_LINK);
      if (kill && !hitAgain) continue;
      used.add(e);
      const { cost, note } = ctx.costAfter(back, r);
      const enemy = ctx.name(e, back);
      out.push({
        start: drop.time - 1, end: back + 2, at: back, cost, costNote: note, confidence: 'estimated',
        measures: [
          { label: 'Your health after his hit', value: drop.after, unit: 'HP', limit: `re-peeks counted at ${C.REPEEK_HEALTH} or less` },
          { label: 'Time out of his line before you came back', value: d1(back - broke), unit: 's' },
          { label: 'Flash or smoke used in between', value: 'no' },
        ],
        others: [ctx.involved(e, back)],
        happened: `${enemy} hit you down to ${drop.after} HP. You left his line and came back into it ${d1(back - drop.time)} s later.`,
        instead: 'With low health do not peek the same enemy again: wait for him to come to you, change the angle, flash first, or let a teammate take the fight.',
        drill: 'reposition',
      });
    }
    return out;
  },
};

/** Bullets left in the clip when the reload started: the HUD in the player's own recording, else
 *  the clip size minus the shots fired since the last reload. */
function bulletsLeft(ctx: TrainerContext, start: number, weapon: string, firedBefore: number): { n: number | null; measured: boolean } {
  if (ctx.own) {
    const hud = ctx.tl.recorderHudAt(start - 0.05);
    if (hud?.clip != null) return { n: hud.clip, measured: true };
  }
  const size = C.CLIP_SIZE[weapon];
  return { n: size === undefined ? null : Math.max(0, size - firedBefore), measured: false };
}

const diedReloading: Rule = {
  id: 'died-reloading', group: 'duels', title: 'Died while reloading', needs: ['player-present', 'animations'],
  round(ctx, r) {
    const d = deathToEnemy(ctx, r);
    if (!d) return [];
    const re = ctx.reloadAt(ctx.slot, d.time - 0.02);
    if (!re) return [];
    const left = bulletsLeft(ctx, re.start, re.weapon, re.firedBefore);
    const size = C.CLIP_SIZE[re.weapon];
    const w = weaponName(re.weapon);
    // when he last had an enemy in view before the reload
    let lastSeen: number | null = null;
    for (const s of ctx.mySpots(r)) if (s.start <= re.start) lastSeen = Math.max(lastSeen ?? -Infinity, Math.min(s.end, re.start));
    const { cost, note } = ctx.costAfter(d.time, r, 0.1);
    const plenty = left.n !== null && size !== undefined && left.n >= size / 3;
    return [{
      start: re.start - 2, end: d.time + 1, at: re.start, cost, costNote: note, confidence: left.measured ? 'measured' : 'estimated',
      measures: [
        { label: 'Bullets left when the reload started', value: left.n, limit: size !== undefined ? `a third of the clip (${Math.ceil(size / 3)} of ${size}) or more did not need a reload` : undefined },
        { label: 'Into the reload when you died', value: d1(d.time - re.start), unit: 's', limit: `the ${w} reload takes ${C.RELOAD_TIME[re.weapon] ?? '?'} s` },
        { label: 'Last enemy in view before the reload', value: lastSeen === null ? 'none this round' : `${d1(re.start - lastSeen)} s before` },
      ],
      others: [ctx.involved(d.killer, d.time)],
      happened: `${ctx.name(d.killer, d.time)} killed you ${d1(d.time - re.start)} s into a ${w} reload${left.n !== null ? `, started with ${left.n} bullets left${left.measured ? '' : ' (counted from your shots)'}` : ''}.`,
      instead: plenty
        ? 'You still had bullets: reload only behind cover with no enemy near, and fight with what is left in the clip.'
        : 'Reload behind cover, or switch to your pistol when an enemy may still be near: it is faster than a reload.',
      drill: 'reload-cover',
    }];
  },
  limits: (ctx) => (ctx.own ? null : 'Bullets left are counted from the shots since the last reload: a gun picked up half empty reads as full.'),
};

const diedHolding: Rule = {
  id: 'died-holding', group: 'duels', title: 'Died holding a grenade', needs: ['player-present'],
  round(ctx, r) {
    const d = deathToEnemy(ctx, r);
    if (!d) return [];
    const held = ctx.weapon(ctx.slot, d.time - 0.05);
    if (!held || !C.GRENADES.includes(held)) return [];
    // how long it had been in hand
    let since = d.time - 0.05;
    while (since > r.freezeEndTime && d.time - since < 15 && ctx.weapon(ctx.slot, since - 0.1) === held) since -= 0.1;
    const me = ctx.state(ctx.slot, d.time - 0.05), k = ctx.state(d.killer, d.time - 0.05);
    const { cost, note } = ctx.costAfter(d.time, r, 0.1);
    const g = weaponName(held);
    return [{
      start: since - 1, end: d.time + 1, at: d.time, cost, costNote: note, confidence: 'measured',
      measures: [
        { label: 'In your hand', value: g },
        { label: 'Time it had been in your hand', value: d1(d.time - since), unit: 's' },
        { label: 'Distance to your killer', value: me && k ? u(ctx.dist(me.origin, k.origin)) : null, unit: 'units' },
      ],
      others: [ctx.involved(d.killer, d.time)],
      happened: `${ctx.name(d.killer, d.time)} killed you while you held a ${g}, in your hand for ${d1(d.time - since)} s.`,
      instead: 'Take out the grenade only when you are ready to throw it, from cover; switch back to your gun right after, or as soon as an enemy may show up.',
      drill: 'utility-first',
    }];
  },
};

const lostAdvantage: Rule = {
  id: 'lost-advantage', group: 'duels', title: 'Lost a fight you had the edge in', needs: ['player-present', 'map', 'enemy-positions'],
  round(ctx, r) {
    const out: RawFinding[] = [];
    const death = deathToEnemy(ctx, r);
    // fights: his kill on the player, or a big hit the player did not answer with a kill
    const fights: { e: number; end: number; died: boolean; lost: number }[] = [];
    if (death) fights.push({ e: death.killer, end: death.time, died: true, lost: 0 });
    for (const drop of ctx.healthDrops(ctx.slot, r)) {
      if (drop.by === null || drop.after <= 0 || drop.before - drop.after < C.ADVANTAGE_HEALTH) continue;
      if (death && death.killer === drop.by) continue;
      const answered = ctx.kills(r).some((k) => k.killer === ctx.slot && k.victim === drop.by && k.time >= drop.time - C.FIGHT_WINDOW && k.time <= drop.time + C.FIGHT_WINDOW);
      if (!answered && !fights.some((f) => f.e === drop.by)) fights.push({ e: drop.by, end: drop.time, died: false, lost: drop.before - drop.after });
    }
    for (const f of fights) {
      const mine = ctx.spots(ctx.slot, f.e, r).filter((s) => s.start <= f.end && s.start >= f.end - C.FIGHT_WINDOW).pop();
      if (!mine) continue;
      const theirs = firstSeen(ctx, f.e, ctx.slot, mine.start - C.FIGHT_WINDOW, f.end);
      const edges: string[] = [];
      const firstBy = theirs === null ? null : theirs - mine.start;
      if (firstBy !== null && firstBy >= C.ADVANTAGE_FIRST_SEEN) edges.push(`you saw him ${ms(firstBy)} ms before he saw you`);
      const hMe = ctx.health(ctx.slot, mine.start), hHim = ctx.needs['enemy-health'].ok ? ctx.health(f.e, mine.start) : null;
      if (hMe !== null && hHim !== null && hMe - hHim >= C.ADVANTAGE_HEALTH) edges.push(`you had ${hMe} HP against his ${hHim}`);
      // the flash is an estimate: count it only when he was nearly white for the first part of the duel
      if (ctx.blind(f.e, mine.start) > C.BLIND_EDGE && ctx.blind(f.e, mine.start + 0.3) > C.BLIND_EDGE) edges.push('he was blind');
      if (ctx.reloadAt(f.e, mine.start)) edges.push('he was reloading');
      if (!edges.length) continue;
      let cost: Cost, note: string;
      if (f.died) ({ cost, note } = ctx.costAfter(f.end, r, 0.1));
      else { cost = 'fight'; note = `${ctx.name(f.e, f.end)} hit you for ${f.lost} HP and got away.`; }
      const fired = ctx.shots(ctx.slot).filter((s) => s.time >= mine.start && s.time <= f.end).length;
      const enemy = ctx.name(f.e, mine.start);
      out.push({
        start: mine.start - 1.5, end: f.end + 1, at: mine.start, cost, costNote: note, confidence: 'estimated',
        measures: [
          { label: 'You saw him first by', value: firstBy === null ? null : ms(firstBy), unit: 'ms', limit: `${ms(C.ADVANTAGE_FIRST_SEEN)} or more is an edge` },
          { label: 'Your health', value: hMe, unit: 'HP' },
          { label: 'His health', value: hHim, unit: 'HP', limit: `${C.ADVANTAGE_HEALTH} less than yours is an edge` },
          { label: 'Your shots in the fight', value: fired },
          { label: 'Crosshair to his head when you saw him', value: d1(mine.err), unit: 'degrees' },
        ],
        others: [ctx.involved(f.e, mine.start)],
        happened: `Against ${enemy} ${edges.join(', ')}, but ${f.died ? 'he killed you' : `he hit you for ${f.lost} HP and you did not kill him`}${fired ? ` (${fired} shots from you)` : ' and you did not fire'}.`,
        instead: 'Use the edge at once: fire the first accurate bullet while he cannot answer, standing still, instead of moving closer or waiting.',
        drill: 'first-bullet',
      });
    }
    return out;
  },
  limits: (ctx) => (ctx.needs['enemy-health'].ok ? null : 'Enemy health is not in this demo, so a health edge is not checked; first sight, blindness and reloads are.'),
};

const dryPeek: Rule = {
  id: 'dry-peek', group: 'duels', title: 'Peeking a held angle without utility', needs: ['player-present', 'map', 'enemy-positions'],
  round(ctx, r) {
    const d = deathToEnemy(ctx, r);
    if (!d) return [];
    const e = d.killer;
    const seen = firstSeen(ctx, e, ctx.slot, d.time - C.DRY_PEEK_DEATH, d.time);
    if (seen === null) return [];
    const him = ctx.state(e, seen), me = ctx.state(ctx.slot, seen);
    if (!him || !me) return [];
    const hisSpeed = ctx.speed(him);
    if (hisSpeed >= C.HOLDING_SPEED) return [];
    const aim = ctx.aimError({ angles: him.viewAngles, time: seen, slot: e }, ctx.slot);
    if (aim === null || aim > C.HOLD_AIM) return [];
    const mySpeed = topSpeed(ctx, ctx.slot, seen - 1, seen);
    if (mySpeed <= C.PEEK_SPEED) return []; // he came to you, or you were holding too
    const side = ctx.side(r);
    const utility = ctx.grenades().some((g) => g.kind !== 'hegrenade' && g.owner !== null && ctx.team(g.owner, g.time) === side
      && g.time >= seen - C.DRY_PEEK_UTILITY && g.time <= seen);
    if (utility) return [];
    const { cost, note } = ctx.costAfter(seen, r);
    const enemy = ctx.name(e, seen);
    return [{
      start: seen - 2, end: d.time + 1, at: seen, cost, costNote: note, confidence: 'estimated',
      measures: [
        { label: 'His speed as you came into view', value: u(hisSpeed), unit: 'u/s', limit: `holding means under ${C.HOLDING_SPEED}` },
        { label: 'His crosshair to you', value: d1(aim), unit: 'degrees', limit: `holding the angle means ${C.HOLD_AIM} or less` },
        { label: 'Your top speed in the second before', value: u(mySpeed), unit: 'u/s' },
        { label: 'Flash or smoke from your team in the last 3 s', value: 'none' },
        { label: 'From his sight of you to your death', value: ms(d.time - seen), unit: 'ms' },
      ],
      others: [ctx.involved(e, seen)],
      happened: `You walked into ${enemy}'s view while he stood still aiming at that spot (${d1(aim)} degrees off), with no flash or smoke from your team, and died ${d1(d.time - seen)} s later.`,
      instead: 'Before you peek a spot an enemy can hold, flash it (or have a teammate flash it), smoke it off, or wide-swing with a teammate, rather than walking into his crosshair.',
      drill: 'utility-first',
    }];
  },
  limits: (ctx) => (ctx.own ? null : 'Whether you still had a flash or smoke is only known in your own recording.'),
};

export const DUEL_RULES: Rule[] = [multiPeek, repeekHurt, diedReloading, diedHolding, lostAdvantage, dryPeek];
