// What the recording player's HUD showed besides the numbers: the game's own text lines (middle of
// the screen, radio, chat prints), plant / defuse bars, damage direction, hint lines, the scoreboard
// key, the watched player's health reports, the scoreboard's title and latency column.
// Built once from the raw demo by buildHudExtra(); the Timeline hands it out.
import type {
  AudioMessageEvent, CommandSoundEvent, DamageEvent, HudHintEvent, MoneyChangeEvent, PickupEvent, ProgressBarEvent, SpectatorUpdateEvent,
  StatusBarEvent, StatusIconState, TextMessageEvent, WeaponMenuData,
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
  /** Missing in data saved by older versions. */
  moneyChanges?: MoneyChangeEvent[];
  clockHidden?: { from: number; to: number }[];
  statusBar?: StatusBarEvent[];
  pickups?: PickupEvent[];
}

/**
 * The money messages as the HUD takes them (CHudAccountBalance::MsgFunc_Money): the change is the
 * new amount less the one it had, and ResetHUD sets that back to 0 (CHudAccountBalance::Reset), so
 * the first amount after a respawn counts as gained.
 */
export function moneyChanges(msgs: readonly GameMsg[]): MoneyChangeEvent[] {
  const out: MoneyChangeEvent[] = [];
  let had = 0;
  for (const m of msgs) {
    if (m.k === 'resethud') had = 0;
    else if (m.k === 'money' && Number.isFinite(m.t)) {
      out.push({ time: m.t, money: m.money, delta: m.money - had, showDelta: m.showDelta });
      had = m.money;
    }
  }
  return out;
}

/**
 * When the round clock is hidden: CHudRoundTimer::Draw draws nothing while IsBombPlanted(), which a
 * BombDrop message with the planted flag sets and only the next ShowTimer clears (CHud::Init,
 * MsgFunc_BombDrop and MsgFunc_ShowTimer are the only places the game touches it). So a player's
 * demo from a server that sends no ShowTimer has no clock after the first plant, as in the game.
 * An HLTV proxy gets no ShowTimer and the game shows it the spectator panel instead; the player's
 * HUD drawn over an HLTV demo shows the clock again from the next RoundTime.
 */
export function clockHiddenSpans(msgs: readonly GameMsg[], endTime: number, hltv = false): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let from: number | null = null;
  for (const m of msgs) {
    if (!Number.isFinite(m.t)) continue;
    if (m.k === 'bombdrop' && m.planted === 1) { if (from === null) from = m.t; }
    else if (from !== null && (m.k === 'showtimer' || (hltv && m.k === 'roundtime'))) {
      if (m.t > from) out.push({ from, to: m.t });
      from = null;
    }
  }
  if (from !== null && endTime > from) out.push({ from, to: endTime });
  return out;
}

/**
 * CHudStatusIcons' list at a time (EnableIcon / DisableIcon): an icon switched on keeps its place
 * or takes the first free one, switched off it frees its place. The game draws them upward from
 * the middle of the screen in this order. Status 2 blinks.
 */
export function statusIconList(events: readonly { t: number; name: string; status: number; rgb: number }[], time: number): StatusIconState[] {
  const slots: (StatusIconState | null)[] = [];
  for (const e of events) {
    if (e.t > time) break;
    const key = e.name.toLowerCase();
    let i = slots.findIndex((s) => s?.name.toLowerCase() === key);
    if (e.status === 0) { if (i >= 0) slots[i] = null; continue; }
    if (i < 0) { i = slots.indexOf(null); if (i < 0) i = slots.length; }
    const rgb: StatusIconState['rgb'] = e.rgb >= 0 ? [(e.rgb >> 16) & 255, (e.rgb >> 8) & 255, e.rgb & 255] : null;
    slots[i] = { name: e.name, rgb, flashing: e.status === 2 };
  }
  return slots.filter((s): s is StatusIconState => s !== null);
}

/**
 * The status line's text and values after every change (CHudStatusBar). Only line 0 is drawn;
 * ResetHUD empties both (value 0 always reads as set).
 */
export function statusBarEvents(msgs: readonly GameMsg[]): StatusBarEvent[] {
  const out: StatusBarEvent[] = [];
  let text = '';
  let values: number[] = [1, 0, 0, 0, 0, 0, 0, 0];
  for (const m of msgs) {
    if (!Number.isFinite(m.t)) continue;
    if (m.k === 'resethud') {
      if (!text && values.every((v, i) => v === (i === 0 ? 1 : 0))) continue;
      text = '';
      values = [1, 0, 0, 0, 0, 0, 0, 0];
    } else if (m.k === 'statustext') {
      if (m.line !== 0) continue;
      text = m.text;
    } else if (m.k === 'statusvalue') {
      if (m.index < 1 || m.index > 7) continue;
      values = values.slice();
      values[m.index] = m.value;
    } else continue;
    out.push({ time: m.t, text, values });
  }
  return out;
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
      weapons: raw.hud.weaponList.map((w) => ({
        id: w.id, slot: w.slot, position: w.pos, name: w.name, ammo1: w.ammo1, max1: w.max1, ammo2: w.ammo2, max2: w.max2, flags: w.flags,
      })),
    },
    scoreboardSpans: scoreboardSpans(raw.scoreKeys ?? [], tEnd),
    spectatorUpdates, serverNames, pings, roster,
    moneyChanges: moneyChanges(msgs),
    clockHidden: clockHiddenSpans(msgs, tEnd, raw.hltv),
    statusBar: statusBarEvents(msgs),
    pickups: msgs.flatMap((m) => (m.k === 'pickup' && Number.isFinite(m.t) ? [{ time: m.t, kind: m.kind, id: m.id, count: m.count, name: m.name }] : [])),
  };
}
