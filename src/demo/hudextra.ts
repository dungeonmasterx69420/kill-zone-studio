// What the recording player's HUD showed besides the numbers: the game's own text lines (middle of
// the screen, radio, chat prints), plant / defuse bars, damage direction, hint lines, the scoreboard
// key, the watched player's health reports, the scoreboard's title and latency column.
// Built once from the raw demo by buildHudExtra(); the Timeline hands it out.
import type {
  AudioMessageEvent, CommandSoundEvent, DamageEvent, HudHintEvent, ProgressBarEvent, SpectatorUpdateEvent, TextMessageEvent, WeaponMenuData,
} from '../contract/types.ts';
import type { GameMsg, RawDemo } from './parser.ts';
import type { Series } from './data.ts';
import { bsearchLE } from './util.ts';

export interface HudExtraData {
  textMessages: TextMessageEvent[];
  progressBars: ProgressBarEvent[];
  damages: DamageEvent[];
  hints: HudHintEvent[];
  audioMessages: AudioMessageEvent[];
  commandSounds?: CommandSoundEvent[];
  weaponMenu: WeaponMenuData;
  scoreboardSpans: { from: number; to: number }[];
  spectatorUpdates: SpectatorUpdateEvent[];
  /** ServerName messages in time order (the scoreboard's title). */
  serverNames: { time: number; name: string }[];
  /** Per slot: latency in milliseconds over time (svc_pings). */
  pings: { slot: number; s: Series }[];
  /** Per slot: who sat in it over time, as the server announced it. name '' = the slot was freed. */
  roster: { slot: number; changes: { time: number; name: string }[] }[];
}

// TextMsg destinations (the game's HUD_PRINT... numbers). 1 and 2 only go to the console.
const PRINT_TALK = 3, PRINT_CENTER = 4, PRINT_RADIO = 5;

/**
 * Stretches the scoreboard key was held: from each "+showscores" to the next "-showscores". A key
 * still down at the end of the demo is held until then; a second press without a release in
 * between changes nothing.
 */
export function scoreboardSpans(keys: readonly { time: number; down: boolean }[], endTime: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let since: number | null = null;
  for (const k of keys) {
    if (k.down) { if (since === null) since = k.time; }
    else if (since !== null) { if (k.time > since) out.push({ from: since, to: k.time }); since = null; }
  }
  if (since !== null && endTime > since) out.push({ from: since, to: endTime });
  return out;
}

/**
 * Chat lines from a sender number above the player slots take their 'team' colour from the team
 * the server last gave that number (TeamInfo), grey when it never did. AMX Mod X sets 33 / 34 / 35
 * to spectator / terrorist / counter-terrorist before it prints; other plugins print with such a
 * number and no team at all. The returned function maps a sender to the number the HUD colours by:
 * a player slot stays, anything else becomes 33 (grey), 34 (red) or 35 (blue).
 */
export function chatSenderColours(msgs: readonly GameMsg[], maxClients: number): (slot: number, time: number) => number {
  const teams = new Map<number, { t: number; team: string }[]>();
  for (const m of msgs) {
    if (m.k !== 'teaminfo' || m.slot <= maxClients) continue;
    let l = teams.get(m.slot);
    if (!l) teams.set(m.slot, (l = []));
    l.push({ t: m.t, team: m.team.toUpperCase() });
  }
  return (slot, time) => {
    if (slot >= 1 && slot <= maxClients) return slot;
    let team = '';
    for (const e of teams.get(slot) ?? []) { if (e.t <= time) team = e.team; else break; }
    return team === 'TERRORIST' ? 34 : team === 'CT' ? 35 : 33;
  };
}

export function buildHudExtra(raw: RawDemo, msgs: readonly GameMsg[], t0: number, tEnd: number): HudExtraData {
  const ft = raw.frameTime;
  const textMessages: TextMessageEvent[] = [];
  const progressBars: ProgressBarEvent[] = [];
  const damages: DamageEvent[] = [];
  const hints: HudHintEvent[] = [];
  const spectatorUpdates: SpectatorUpdateEvent[] = [];
  const serverNames: { time: number; name: string }[] = [];
  const audioMessages: AudioMessageEvent[] = [];
  const commandSounds: CommandSoundEvent[] = [];
  const textMenus: { time: number; slots: number; seconds: number }[] = [];
  for (const m of msgs) {
    switch (m.k) {
      case 'showmenu':
        if (Number.isFinite(m.t)) textMenus.push({ time: m.t, slots: m.slots, seconds: m.seconds });
        break;
      case 'cmdsound':
        if (Number.isFinite(m.t) && m.sound) commandSounds.push({ time: m.t, command: m.command, sound: m.sound });
        break;
      case 'sendaudio':
        if (Number.isFinite(m.t) && m.code) audioMessages.push({ time: m.t, sender: m.sender, sound: m.code, pitch: m.pitch });
        break;
      case 'textmsg': {
        if (m.dest === PRINT_CENTER || m.dest === PRINT_TALK) {
          if (m.text.length) textMessages.push({ time: m.t, place: m.dest === PRINT_CENTER ? 'center' : 'chat', args: m.text.slice(), slot: 0 });
        } else if (m.dest === PRINT_RADIO && m.text.length >= 2) {
          // the first text is the sender's player number
          const slot = Number.parseInt(m.text[0], 10);
          textMessages.push({ time: m.t, place: 'radio', args: m.text.slice(1), slot: Number.isFinite(slot) ? slot : 0 });
        }
        break;
      }
      case 'bartime':
        progressBars.push({ time: m.t, duration: Math.max(0, m.seconds), startPercent: m.seconds > 0 ? m.start ?? 0 : 0 });
        break;
      case 'damage':
        if (m.taken > 0 || m.armor > 0) damages.push({ time: m.t, armor: m.armor, damage: m.taken, from: m.from });
        break;
      case 'hint':
        hints.push({ time: m.t, token: m.token, args: m.args });
        break;
      case 'spechealth2':
        spectatorUpdates.push({ time: m.t, slot: m.slot, health: m.health });
        break;
      case 'spechealth': {
        const f = bsearchLE(ft, m.t);
        const slot = f >= 0 && raw.pov.obsMode[f] !== 0 ? raw.pov.obsTarget[f] : 0;
        spectatorUpdates.push({ time: m.t, slot, health: m.health });
        break;
      }
      case 'servername':
        if (!serverNames.length || serverNames[serverNames.length - 1].name !== m.name) serverNames.push({ time: m.t, name: m.name });
        break;
      default:
        break;
    }
  }
  const bySlot: [number, number][][] = [];
  for (const [t, slot, ping] of raw.pings ?? []) (bySlot[slot] ??= []).push([t === -Infinity ? t0 : t, ping]);
  const pings: { slot: number; s: Series }[] = [];
  for (let s = 1; s < bySlot.length; s++) {
    const l = bySlot[s];
    if (l?.length) pings.push({ slot: s, s: { t: Float64Array.from(l, (p) => p[0]), v: Float64Array.from(l, (p) => p[1]) } });
  }
  const seats: { time: number; name: string }[][] = [];
  for (const m of msgs) {
    if (m.k !== 'userinfo' || m.slot < 1 || m.slot > 64) continue;
    const name = m.info.name ?? '';
    const l = (seats[m.slot] ??= []);
    if (!l.length || l[l.length - 1].name !== name) l.push({ time: m.t, name });
  }
  const roster: HudExtraData['roster'] = [];
  for (let s = 1; s < seats.length; s++) if (seats[s]?.length) roster.push({ slot: s, changes: seats[s] });
  return {
    textMessages, progressBars, damages, hints, audioMessages, commandSounds,
    weaponMenu: {
      keys: raw.menuKeys ?? [],
      textMenus,
      carried: (raw.ownWeaponBits ?? []).map(([time, bits]) => ({ time, bits })),
      weapons: raw.hud.weaponList.map((w) => ({ id: w.id, slot: w.slot, position: w.pos })),
    },
    scoreboardSpans: scoreboardSpans(raw.scoreKeys ?? [], tEnd),
    spectatorUpdates, serverNames, pings, roster,
  };
}
