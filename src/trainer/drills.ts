// The practice drills, written by hand: one for each DrillId the rules lead to. Data only; the
// practice plan (practice.ts) picks the three that cost the player most and the practice config
// (practicecfg.ts) prints their steps in the game's console.
//
// Rules for this file:
// - Stock CS 1.6 only: a local server on the map just played, no bots, no plugins, nothing to
//   download. Aim drills may name the kill-zone.net aim servers as text.
// - Plain words. Distances are in steps, as a player walks them.
// - No ; or " and no // in any text: the steps are printed with the console's echo command, where
//   those would end the command or start a comment (test/trainer-practice.test.ts checks this).
import type { DrillId } from './types.ts';

export interface DrillStep { text: string; minutes: number }

export interface Drill {
  id: DrillId;
  /** The habit, as the player would say it. */
  habit: string;
  /** Why it costs, in one or two sentences. */
  why: string;
  /** local: on a local server on the map just played. match: nothing to do on a server, a habit
   *  to keep in the next match. */
  where: 'local' | 'match';
  steps: DrillStep[];
  /** The number that means the drill is passed. */
  pass: string;
  /** What to watch for in the next match. */
  next: string;
}

export const DRILLS: Record<DrillId, Drill> = {
  'counter-strafe': {
    id: 'counter-strafe',
    habit: 'Shooting before you have stopped',
    why: 'A rifle in CS 1.6 only has its first-bullet accuracy at 140 units a second or slower, a pistol only when you stand still, and no gun is accurate in the air. Moving shots go wide.',
    where: 'local',
    steps: [
      { text: 'Stand about 15 steps from a wall and pick a small mark on it at head height.', minutes: 1 },
      { text: 'Strafe left and right. Each time, let go and tap the other key once, then fire one bullet at the mark. Look where the hole lands.', minutes: 5 },
      { text: 'Walk forward round a corner, stop the same way, then fire. Never fire while a movement key is held.', minutes: 4 },
      { text: 'Jump, land, wait until you stand still, then fire. Never fire in the air.', minutes: 2 },
    ],
    pass: '10 stops in a row with every hole within a head\'s width of the mark.',
    next: 'Shots fired while moving faster than the gun allows, and late stops.',
  },
  'first-bullet': {
    id: 'first-bullet',
    habit: 'Losing fights you had the edge in',
    why: 'You saw him first, hit him first or had more health, and still lost. Most of these are a first bullet that missed or came too late.',
    where: 'local',
    steps: [
      { text: 'Pick a mark at head height 15 steps away. Look away, bring the crosshair back and fire one bullet, 20 times.', minutes: 5 },
      { text: 'Do it again from 30 steps, then from 5 steps.', minutes: 5 },
      { text: 'Fire two bullets each time, waiting for the crosshair to close between them.', minutes: 3 },
    ],
    pass: '16 of 20 first bullets on the mark at 15 steps.',
    next: 'Fights you started with the edge and lost.',
  },
  'crosshair-height': {
    id: 'crosshair-height',
    habit: 'Crosshair away from where enemies appear',
    why: 'When an enemy appears and your crosshair is on the floor or a wall, your first shot has to wait for the aim to move there.',
    where: 'local',
    steps: [
      { text: 'Walk the routes you took in this match. Keep the crosshair at head height on the edge of the next corner, all the way.', minutes: 6 },
      { text: 'Walk them again, a little faster each time, and check that the crosshair is still on each edge before you see past it.', minutes: 4 },
    ],
    pass: 'Three routes walked with the crosshair never dropping to the floor or sitting in a wall.',
    next: 'How far the crosshair was from an enemy when he came into view.',
  },
  'burst-control': {
    id: 'burst-control',
    habit: 'Long sprays at range',
    why: 'After the first few bullets a CS 1.6 rifle climbs and spreads. At range only the first two or three bullets land.',
    where: 'local',
    steps: [
      { text: 'From about 30 steps, fire a full spray at a mark and look at the holes.', minutes: 1 },
      { text: 'Now fire bursts of three with a short pause between them at the same mark.', minutes: 5 },
      { text: 'Then single taps. Use taps and bursts at range, sprays only close.', minutes: 4 },
    ],
    pass: '5 bursts of three with every hole in a body-sized patch at 30 steps.',
    next: 'Sprays of more than a few bullets at long range.',
  },
  reaction: {
    id: 'reaction',
    habit: 'Slow first shot after seeing an enemy',
    why: 'The time from an enemy coming into view to your first aimed shot. Most of it is moving the aim, which crosshair placement and practice both cut.',
    where: 'local',
    steps: [
      { text: 'Pick two marks about a screen apart. Flick from one to the other and fire one bullet as soon as you are on it, 20 times.', minutes: 5 },
      { text: 'Move the marks closer to where enemies appear on this map: door edges, box tops.', minutes: 5 },
      { text: 'Then play 10 minutes on a kill-zone.net aim server and count the duels where you fired first.', minutes: 10 },
    ],
    pass: '20 flicks in a row that land on the mark.',
    next: 'Time from seeing an enemy to your first aimed shot.',
  },
  'one-angle': {
    id: 'one-angle',
    habit: 'Peeking into more than one enemy at once',
    why: 'When two enemies can see you at the same time you can only shoot one of them.',
    where: 'local',
    steps: [
      { text: 'Go to each place you peeked from in this match. Step out slowly and note where each angle opens.', minutes: 6 },
      { text: 'Find for each one a way to see one angle at a time: a shorter step, another spot, or a flash on the second angle.', minutes: 4 },
    ],
    pass: 'For each place you peeked, you can name the angles in the order they open.',
    next: 'Peeks where more than one enemy could see you.',
  },
  reposition: {
    id: 'reposition',
    habit: 'Peeking the same spot again while hurt',
    why: 'After a fight he knows where you are and that you are hurt. The same peek is what he waits for.',
    where: 'local',
    steps: [
      { text: 'For each spot you held in this match, find a second spot within two seconds\' walk to fight from after the first fight.', minutes: 6 },
      { text: 'Walk from each first spot to its second spot five times.', minutes: 3 },
    ],
    pass: 'A second spot for every spot you held.',
    next: 'Peeking the same angle again with low health.',
  },
  'reload-cover': {
    id: 'reload-cover',
    habit: 'Reloading where you can be shot',
    why: 'A reload takes about two and a half seconds with an AK-47 and three with an M4A1, and you cannot shoot during it.',
    where: 'local',
    steps: [
      { text: 'Fire half a clip at a wall, step back behind cover, then reload. Ten times.', minutes: 3 },
      { text: 'Fire half a clip, then switch to the pistol and fire it instead of reloading. Ten times.', minutes: 3 },
    ],
    pass: '10 reloads in a row started behind cover.',
    next: 'Reloads started where an enemy could see you.',
  },
  'utility-first': {
    id: 'utility-first',
    habit: 'Fighting without your grenades',
    why: 'You died with grenades you never threw, or peeked an angle someone was holding without a flash first.',
    where: 'local',
    steps: [
      { text: 'Buy flashbangs. For each angle you peeked in this match, find one flash you can throw from cover that goes off where he stands.', minutes: 8 },
      { text: 'Practise the order: grenade out, throw, then peek. Twenty times.', minutes: 4 },
    ],
    pass: 'One flash for each of the three angles you peeked most.',
    next: 'Peeks of a held angle without a flash, and deaths with grenades unused.',
  },
  'trade-spacing': {
    id: 'trade-spacing',
    habit: 'Deaths nobody traded',
    why: 'A trade needs a teammate who can see the spot where you die and shoot the killer within a few seconds.',
    where: 'local',
    steps: [
      { text: 'On each route you took, stand where the first player peeks. Find where a second player must stand to see that spot.', minutes: 6 },
      { text: 'Walk the route as the second player, staying at that distance from where the first one would be.', minutes: 4 },
    ],
    pass: 'For each route, the spot where the second player stands.',
    next: 'Your deaths that nobody traded, and trades you could have made.',
  },
  rotation: {
    id: 'rotation',
    habit: 'Late rotations',
    why: 'The bomb sites are a set number of seconds apart, so a rotation that starts late arrives after the plant.',
    where: 'local',
    steps: [
      { text: 'With the knife out, run from each bomb site to the other and read the round clock. Do it both ways.', minutes: 4 },
      { text: 'Do the same from the spots you held in this match.', minutes: 4 },
    ],
    pass: 'You know the knife-out time between both sites and from your spots, to the second.',
    next: 'Rotations that started late, and rounds the team stacked one site.',
  },
  'flash-lineups': {
    id: 'flash-lineups',
    habit: 'Flashes that blinded nobody, or your team',
    why: 'A flash that goes off in the open behind a corner blinds nobody, and one that goes off in your teammates\' view blinds them.',
    where: 'local',
    steps: [
      { text: 'For each place you threw a flash in this match, throw it off a wall or the ceiling so it goes off just as it comes round the corner.', minutes: 6 },
      { text: 'Throw each one three times from the same spot and see that it bursts in the same place.', minutes: 4 },
    ],
    pass: 'Three flashes that burst above the corner, out of your own team\'s view.',
    next: 'Flashes that blinded no enemy, and teammates you blinded.',
  },
  'grenade-lineups': {
    id: 'grenade-lineups',
    habit: 'HE grenades that hit nobody',
    why: 'An HE does damage in a small radius, so a throw that lands a few steps away from enemies does nothing.',
    where: 'local',
    steps: [
      { text: 'Pick two spots on this map where enemies stand early in the round. Find a throw from cover that lands on each.', minutes: 6 },
      { text: 'Throw each until it lands on the spot three times in a row.', minutes: 4 },
    ],
    pass: '3 of 3 throws landing on the spot, for both spots.',
    next: 'HE grenades that did no damage.',
  },
  economy: {
    id: 'economy',
    habit: 'Buys out of step with the team',
    why: 'A full buy next to four teammates saving loses the weapon, and a rifle lost in a round that is already lost costs the next round\'s buy.',
    where: 'match',
    steps: [
      { text: 'Before each buy, check your money and what the team said it will do. Buy with the team: all buy or all save.', minutes: 1 },
      { text: 'When the round is lost and time is short, hide and keep the rifle instead of running in.', minutes: 1 },
    ],
    pass: 'A whole match with every buy matching the team.',
    next: 'Buys out of step with the team, and weapons lost in rounds already lost.',
  },
};
