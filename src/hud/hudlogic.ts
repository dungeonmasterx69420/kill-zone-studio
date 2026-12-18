// The HUD's timing and text rules as plain functions of the demo's events and a time: what the game
// would have on screen at that moment. No drawing here, so the rules can be tested without a canvas.
// The numbers come from the game's client library; each is named with the function it was read from.
import type {
  DamageEvent, HudHintEvent, MoneyChangeEvent, ProgressBarEvent, SpectatorUpdateEvent, TextMessageEvent, Vec3, WeaponMenuData,
} from '../contract/types.ts';

/** Index of the last element with time <= t in a list sorted by time, -1 if none. */
function lastAt<T extends { time: number }>(list: readonly T[], t: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].time <= t) lo = m + 1; else hi = m; }
  return lo - 1;
}

// ------------------------------------------------------------------ size

/**
 * Canvas pixels per game pixel: the HUD keeps the share of the picture it has in the game at
 * 800x600. A picture of 4:3 or wider is measured by its height, a narrower one by its width, so
 * the HUD of a vertical video is as large as on a 4:3 picture of the same width.
 */
export function hudScale(width: number, height: number, scale = 1): number {
  return Math.min(height / 600, width / 800) * (scale > 0 ? scale : 1);
}

/**
 * The height of the 4:3 screen a virtual screen of W x H game pixels is laid out as: H itself at
 * 4:3 or wider, three quarters of the width when it is narrower. Fonts and the game's panels
 * (scoreboard, spectator bars) are sized by it.
 */
export function hudLines(W: number, H: number): number {
  if (W * 3 >= H * 4 - 1e-6) return H;
  // (rounded: the tables of font heights step at whole numbers such as 600)
  return Math.round(W * 0.75 * 1e6) / 1e6;
}

// ------------------------------------------------------------------ TextMsg

/**
 * The text of a TextMsg as the game prints it (CHudTextMessage::MsgFunc_TextMsg): the first
 * argument is the line, the others fill its %s1 .. %s4 (or %s, in order). Any of them that starts
 * with # is the name of one of the game's strings. Line ends at the end of an argument are dropped.
 */
export function formatTextMessage(args: readonly string[], localize: (token: string) => string): string {
  const one = (i: number): string => {
    const a = (args[i] ?? '').replace(/[\r\n]+$/, '');
    return a.startsWith('#') ? localize(a) : a;
  };
  const first = args[0] ?? '';
  const line = first.startsWith('#') ? localize(first) : first;
  let next = 1;
  const out = line.replace(/%s([1-4])?|%%/g, (all: string, n: string | undefined) => (all === '%%' ? '%' : one(n ? Number(n) : next++)));
  return out.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
}

/** Round results and the bomb lines go to every player; anything else was meant for the recorder. */
const SHARED_CENTRE = new Set([
  '#Terrorists_Win', '#Target_Bombed', '#VIP_Assassinated', '#Terrorists_Escaped', '#Hostages_Not_Rescued',
  '#VIP_Not_Escaped', '#CTs_Win', '#Bomb_Defused', '#Target_Saved', '#All_Hostages_Rescued', '#VIP_Escaped',
  '#CTs_PreventEscape', '#Escaping_Terrorists_Neutralized', '#Terrorists_Not_Escaped', '#Round_Draw',
  '#Bomb_Planted', '#Game_Commencing', '#Game_will_restart_in',
]);

/**
 * The line in the middle of the screen at a time: the newest TextMsg for the centre, while it is
 * younger than `hold` seconds (a newer one takes its place at once). `own` = the recorder's own
 * view; for another player only the lines every player gets count. A line that is a server's own
 * text (not one of the game's strings) takes the place like any other but returns null: the
 * servers' own screens are not drawn.
 */
export function centreMessageAt(centre: readonly TextMessageEvent[], time: number, hold: number, own: boolean): TextMessageEvent | null {
  for (let i = lastAt(centre, time); i >= 0 && time - centre[i].time < hold; i--) {
    const m = centre[i];
    const token = m.args[0] ?? '';
    if (!own && !SHARED_CENTRE.has(token)) continue;
    return token.startsWith('#') ? m : null;
  }
  return null;
}

// ------------------------------------------------------------------ chat lines

/** What is on screen after a change: lines first .. first + count - 1 of all lines ever printed. */
export interface ChatState { time: number; first: number; count: number }

/**
 * The chat lines over a whole demo (CHudSayText): a message adds its lines at the bottom; with
 * `maxLines` on screen the top one makes room. The top line is taken away `hold` seconds after the
 * first line went onto an empty screen, and then every `hold` seconds while lines are left, however
 * new they are. So how long a line stays depends on everything printed before it, and the list
 * has to be replayed from the start of the demo.
 */
export function chatScroll(msgs: readonly { time: number; lines: number }[], hold: number, maxLines = 5): ChatState[] {
  const out: ChatState[] = [];
  let first = 0, count = 0, scrollAt = Infinity;
  const scrollUntil = (t: number) => {
    while (count > 0 && scrollAt <= t) {
      first++;
      count--;
      out.push({ time: scrollAt, first, count });
      scrollAt += hold;
    }
  };
  for (const m of msgs) {
    scrollUntil(m.time);
    if (m.lines <= 0) continue;
    for (let l = 0; l < m.lines; l++) {
      if (count === 0) scrollAt = m.time + hold;
      if (count === maxLines) { first++; count--; }
      count++;
    }
    out.push({ time: m.time, first, count });
  }
  scrollUntil(Infinity);
  return out;
}

// ------------------------------------------------------------------ kill feed

/**
 * Which kills are in the kill feed at a time (CHudDeathNotice): a line stays `hold` seconds
 * (hud_deathnotice_time), at most `maxLines` at once, the oldest on top. Returns indices into
 * killTimes (sorted).
 */
export function killFeedLines(killTimes: ArrayLike<number>, time: number, hold: number, maxLines = 4): number[] {
  let lo = 0, hi = killTimes.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (killTimes[m] <= time) lo = m + 1; else hi = m; }
  const out: number[] = [];
  for (let i = lo - 1; i >= 0 && out.length < maxLines; i--) {
    if (killTimes[i] <= time - hold) break;
    out.unshift(i);
  }
  return out;
}

// ------------------------------------------------------------------ plant / defuse bar

/**
 * How full the progress bar is at a time, 0..1, or null when there is none (CHudProgressBar): the
 * newest BarTime decides; it runs from its time (earlier by the share BarTime2 says is already
 * done) for its duration, and a duration of 0 takes the bar away.
 */
export function progressBarAt(bars: readonly ProgressBarEvent[], time: number): number | null {
  const i = lastAt(bars, time);
  if (i < 0) return null;
  const b = bars[i];
  if (b.duration <= 0) return null;
  const start = b.time - b.duration * 0.01 * b.startPercent;
  const end = start + b.duration;
  if (time > end || time < start) return null;
  return (time - start) / (end - start);
}

// ------------------------------------------------------------------ damage direction marks

/** Strength per side of one hit, in the order front, rear, left, right; null = the hit clears the marks. */
export type PainSides = [number, number, number, number];

/**
 * CHudHealth::CalcDamageDirection: where a hit came from, seen from the player. `origin` is the
 * player's origin, `angles` the view angles (pitch, yaw, roll in degrees, pitch down positive).
 * A side counts when the direction's share along it is above `sideFrom`; damage from `near` units
 * or less lights all four; a hit without a place ([0, 0, 0]) clears them.
 */
export function damageSides(from: Vec3, origin: Vec3, angles: Vec3, sideFrom = 0.3, near = 50): PainSides | null {
  if (!from[0] && !from[1] && !from[2]) return null;
  const d: Vec3 = [from[0] - origin[0], from[1] - origin[1], from[2] - origin[2]];
  const dist = Math.hypot(d[0], d[1], d[2]);
  if (dist <= near) return [1, 1, 1, 1];
  const r = Math.PI / 180;
  const sp = Math.sin(angles[0] * r), cp = Math.cos(angles[0] * r);
  const sy = Math.sin(angles[1] * r), cy = Math.cos(angles[1] * r);
  const sr = Math.sin(angles[2] * r), cr = Math.cos(angles[2] * r);
  const forward: Vec3 = [cp * cy, cp * sy, -sp];
  const right: Vec3 = [-sr * sp * cy + cr * sy, -sr * sp * sy - cr * cy, -sr * cp];
  const dot = (a: Vec3) => (d[0] * a[0] + d[1] * a[1] + d[2] * a[2]) / dist;
  const side = dot(forward), across = dot(right);
  const out: PainSides = [0, 0, 0, 0];
  if (side > 0) { if (side > sideFrom) out[0] = side; } else if (-side > sideFrom) out[1] = -side;
  if (across > 0) { if (across > sideFrom) out[3] = across; } else if (-across > sideFrom) out[2] = -across;
  return out;
}

/**
 * CHudHealth::DrawPain: strength of the four marks at a time. A hit raises a side to its strength
 * if that is more; a side is drawn while above `shownAbove` and loses `fade` a second while drawn;
 * at or below it, it is gone.
 */
export function painAt(hits: readonly { time: number; sides: PainSides | null }[], time: number, shownAbove = 0.4, fade = 2): PainSides {
  const v: PainSides = [0, 0, 0, 0];
  let last = -Infinity;
  const decay = (dt: number) => {
    for (let i = 0; i < 4; i++) {
      if (v[i] > shownAbove) v[i] = Math.max(0, v[i] - fade * dt);
      if (v[i] <= shownAbove) v[i] = 0;
    }
  };
  for (const h of hits) {
    if (h.time > time) break;
    if (last > -Infinity) decay(h.time - last);
    if (!h.sides) v.fill(0);
    else for (let i = 0; i < 4; i++) v[i] = Math.max(v[i], h.sides[i]);
    last = h.time;
  }
  if (last > -Infinity) decay(time - last);
  return v;
}

/** The hits that can still show at `time` (a mark lives at most (1 - shownAbove) / fade seconds). */
export function recentDamages(damages: readonly DamageEvent[], time: number, reach = 0.5): DamageEvent[] {
  const out: DamageEvent[] = [];
  for (let i = lastAt(damages, time); i >= 0 && damages[i].time > time - reach; i--) out.unshift(damages[i]);
  return out;
}

// ------------------------------------------------------------------ hint line

export interface HintState { hint: HudHintEvent; letters: number; alpha: number }

/**
 * The hint line at a time (CHudMessage::MessageAdd for HudTextArgs): the letters come one every
 * `letterTime` seconds, the line holds (6 s for the spectator menu hint, else 5 s) and fades out.
 * `length` gives the number of letters of a hint's text.
 */
export function hintAt(hints: readonly HudHintEvent[], time: number, length: (h: HudHintEvent) => number,
  letterTime = 0.01, hold = 5, holdSpecDuck = 6, fadeOut = 0.7): HintState | null {
  const i = lastAt(hints, time);
  if (i < 0) return null;
  const hint = hints[i];
  const n = length(hint);
  const age = time - hint.time;
  const end = letterTime * n + (hint.token === '#Spec_Duck' ? holdSpecDuck : hold) + fadeOut;
  if (age >= end || n <= 0) return null;
  return { hint, letters: Math.min(n, Math.floor(age / letterTime) + 1), alpha: Math.min(1, (end - age) / fadeOut) };
}

// ------------------------------------------------------------------ spectator name line

/** slot: whose name; health: shown in brackets when above 0; plain: the recorder's own name in the
 *  panel's text colour, as the game has it before it ever watched anyone. */
export interface SpectatorLabel { slot: number; health: number; plain: boolean }

/**
 * The name line at the bottom of the spectator panel at a time. The game rewrites it only when a
 * health report for the watched player arrives (SpecHealth2 on every switch, SpecHealth on damage):
 * the line then names that player with the reported health. Until the first report after a death
 * the line is empty, and before the recorder ever watched anyone it holds his own name.
 * `deaths` are the recorder's death times, sorted.
 */
export function spectatorLabelAt(updates: readonly SpectatorUpdateEvent[], deaths: readonly number[], recorder: number, time: number): SpectatorLabel | null {
  let died = -Infinity;
  for (const d of deaths) { if (d <= time) died = d; else break; }
  const i = lastAt(updates, time);
  if (i < 0) return recorder > 0 ? { slot: recorder, health: 0, plain: true } : null;
  const u = updates[i];
  if (u.time < died || u.slot <= 0) return null;
  return { slot: u.slot, health: u.health, plain: false };
}

// ------------------------------------------------------------------ scoreboard

/** The recorder held the scoreboard open at this time. */
export function scoreboardOpenAt(tl: { scoreboardSpans?: readonly { from: number; to: number }[] }, time: number): boolean {
  const spans = tl.scoreboardSpans;
  if (!spans) return false;
  for (const s of spans) {
    if (s.from > time) break;
    if (time < s.to) return true;
  }
  return false;
}

// ------------------------------------------------------------------ money

/** The money's look at a time (CHudAccountBalance::Draw); `delta` is the amount drawn above it. */
export interface MoneyLook {
  rgb: [number, number, number];
  alpha: number;
  delta: { amount: number; scale: number } | null;
}

/**
 * After a Money message that changed the amount the money fades for 5 s from green (gained) or
 * red (spent) back to orange, and its brightness from 228 to 100. A message with the server's
 * flag set also shows the change above the money, fading out over 2.5 s. A message that changes
 * nothing turns the change off and leaves the fade running, in orange.
 */
export function moneyLookAt(changes: readonly MoneyChangeEvent[], time: number): MoneyLook {
  const plain: MoneyLook = { rgb: [255, 160, 0], alpha: 100, delta: null };
  const i = lastAt(changes, time);
  if (i < 0) return plain;
  const last = changes[i];
  let k = i;
  while (k >= 0 && changes[k].delta === 0) k--;
  if (k < 0) return plain;
  const fade = MONEY_FADE - (time - changes[k].time);
  if (fade <= 0) return plain;
  const q = fade / MONEY_FADE;
  const alpha = Math.trunc(100 + 128 * q);
  let rgb: [number, number, number] = [255, 160, 0];
  if (last.delta > 0) rgb = [Math.trunc(255 * (1 - q)), Math.trunc(160 * (1 - q) + 255 * q), 0];
  else if (last.delta < 0) rgb = [255, Math.trunc(160 * (1 - q)), 0];
  let delta: MoneyLook['delta'] = null;
  const left = MONEY_DELTA_FADE - (time - last.time);
  if (last.delta !== 0 && last.showDelta && left > 0) delta = { amount: last.delta, scale: Math.trunc((left / MONEY_DELTA_FADE) * 256) };
  return { rgb, alpha, delta };
}
const MONEY_FADE = 5, MONEY_DELTA_FADE = 2.5;

// ------------------------------------------------------------------ round clock

/**
 * Whether the round clock is drawn red (CHudRoundTimer::Draw). From 30 seconds left it flips
 * between red and orange, every 0.8 s, then 0.4 s from 20, 0.2 s from 10, 0.1 s from 5 and
 * 0.05 s from 2 seconds; the first flip (to red) comes on the first frame at 30 or less after the
 * last RoundTime message. At 0 it stays red. `endsAt` is when the clock reaches 0:00.
 */
export function clockRedAt(endsAt: number, resetAt: number, time: number): boolean {
  const secondsAt = (t: number) => Math.trunc(endsAt - t);
  if (secondsAt(time) <= 0) return true;
  // the first frame with 30 or less: the clock's seconds drop to 30 when endsAt - t < 31
  let flip = Math.max(resetAt, endsAt - 31);
  if (time < flip) return false;
  let red = false;
  for (let n = 0; n < 10000; n++) {
    red = !red;
    const s = secondsAt(flip);
    const step = s <= 2 ? 0.05 : s <= 5 ? 0.1 : s <= 10 ? 0.2 : s <= 20 ? 0.4 : 0.8;
    const next = flip + step;
    if (next >= time) break;
    flip = next;
  }
  return red;
}

/** Whether a time falls in one of the stretches the clock was hidden (planted bomb to ShowTimer). */
export function clockHiddenAt(spans: readonly { from: number; to: number }[] | undefined, time: number): boolean {
  if (!spans) return false;
  for (const s of spans) {
    if (s.from > time) break;
    if (time < s.to) return true;
  }
  return false;
}

// ------------------------------------------------------------------ status line

/**
 * The status line as CHudStatusBar::ParseStatusString builds it from the server's text and
 * values. The text has parts split by line breaks, each starting with the number of the value
 * that must be set for the part to show; the parts that show are joined. %pN puts in the name of
 * player N (and gives the line that player's team colour), %cN "Friend" / "Enemy" / "Hostage" for
 * 1 / 2 / 3, %hN "Health", %iN the value as a number, %% a percent sign.
 */
export function statusLine(text: string, values: readonly number[], nameOf: (slot: number) => string | null): { text: string; colorSlot: number } {
  let out = '';
  let colorSlot = 0;
  let i = 0;
  const digits = (from: number) => { let j = from; while (j < text.length && text[j] >= '0' && text[j] <= '9') j++; return j; };
  const numberAt = (from: number) => {
    let j = from;
    while (j < text.length && /\s/.test(text[j])) j++;
    let sign = 1;
    if (text[j] === '-' || text[j] === '+') { if (text[j] === '-') sign = -1; j++; }
    const e = digits(j);
    return e > j ? sign * Number(text.slice(j, e)) : 0;
  };
  while (i < text.length) {
    while (text[i] === '\n') i++;
    if (i >= text.length) break;
    const idx = numberAt(i);
    if (idx >= 0 && idx <= 7 && values[idx]) {
      i = digits(i);
      while (i < text.length && text[i] !== '\n') {
        if (text[i] !== '%') { out += text[i++]; continue; }
        const kind = text[i + 1];
        if (kind === '%') { out += '%'; i += 2; continue; }
        const n = numberAt(i + 2);
        i = digits(i + 2);
        if (n < 0 || n > 7) continue;
        const v = values[n] ?? 0;
        if (kind === 'h') out += 'Health';
        else if (kind === 'i') out += String(v);
        else if (kind === 'p') { out += nameOf(v) ?? '******'; colorSlot = v; }
        else if (kind === 'c') out += v === 1 ? 'Friend' : v === 2 ? 'Enemy' : v === 3 ? 'Hostage' : '';
      }
    } else {
      while (i < text.length && text[i] !== '\n') i++;
    }
  }
  return { text: out, colorSlot };
}

// ------------------------------------------------------------------ pickup history

/** One line of the pickup list on the right (HistoryResource). */
export interface HistoryLine<T> { item: T; row: number; alpha: number }

/**
 * The pickup list at a time (HistoryResource::AddToHistory / DrawAmmoHistory): each pickup takes
 * the next row up from the bottom and stays `hold` seconds (hud_drawhistory_time), fading for the
 * last 3.2 s (brightness 80 per second left, at most 255). Rows go back to the bottom once the list
 * is empty or the next row would be higher than `rows` allows. Ammo pickups of 0 rounds are left out.
 */
export function pickupHistoryAt<T extends { time: number; kind: string; count: number }>(
  items: readonly T[], time: number, hold: number, rows: number,
): HistoryLine<T>[] {
  const slots: ({ item: T; until: number } | null)[] = new Array(HISTORY_SLOTS).fill(null);
  let next = 0;
  const expire = (t: number) => {
    let any = false;
    for (let s = 0; s < slots.length; s++) {
      const e = slots[s];
      if (e && e.until <= t) slots[s] = null;
      if (slots[s]) any = true;
    }
    if (!any) next = 0;
  };
  for (const it of items) {
    if (it.time > time) break;
    if (it.kind === 'ammo' && !it.count) continue;
    expire(it.time);
    if (next >= rows || next >= HISTORY_SLOTS) next = 0;
    slots[next++] = { item: it, until: it.time + hold };
  }
  expire(time);
  const out: HistoryLine<T>[] = [];
  for (let s = 0; s < slots.length; s++) {
    const e = slots[s];
    if (e) out.push({ item: e.item, row: s, alpha: Math.min(255, Math.trunc((e.until - time) * 80)) });
  }
  return out;
}
const HISTORY_SLOTS = 12;

/** How many rows of the pickup list fit (AMMO_PICKUP_GAP, AMMO_PICKUP_PICK_HEIGHT, the limit at 100 above the bottom). */
export function historyRows(H: number, gap: number): number {
  let n = 0;
  while ((gap + 5) * n + 2 * gap + 72 <= H - 100) n++;
  return n;
}

// ------------------------------------------------------------------ weapon menu

/** What the weapon menu shows: a weapon picked in a row, or only the rows ('list': the row was empty). */
export type MenuPick = { slot: number; position: number } | 'list';

/** A key that reached the weapon menu: the sound it made and the menu after it (null = closed). */
export interface MenuStep { time: number; sound: 'row' | 'step' | 'chosen' | 'closed' | null; open: MenuPick | null }

/** What weaponMenuSteps reads of a timeline. */
export interface MenuTimeline {
  readonly info: { recorderSlot: number | null };
  readonly rounds: readonly { startTime: number }[];
  readonly weaponMenu?: WeaponMenuData;
  recorderViewAt?(time: number): { spectating: boolean } | null;
  recorderHudAt(time: number): { health: number; weapon: string | null } | null;
}

/** Rows of the weapon menu (the game's MAX_WEAPON_SLOTS): number keys 1 to 6. */
const MENU_LAST_ROW = 5;
/** The suit: a bit the game sets for every player, not a weapon. */
const SUIT_BIT = 0x80000000;

/**
 * The recorder's weapon menu, key by key (CHudAmmo, WeaponsResource::SelectSlot, UserCmd_NextWeapon
 * in the game's client). A number key opens its row on the first weapon there ("wpn_hudon"), the
 * same key again steps through the row ("wpn_moveselect"), fire takes the weapon picked
 * ("wpn_select"), cancelselect closes the menu ("wpn_hudoff"). With hud_fastswitch on, a row of one
 * weapon and the next / previous weapon keys switch at once with the sound of picking a row,
 * without opening the menu. A text menu of the server takes the number keys while it is up; dead
 * players and a new round close the menu. `fastSwitch` is the viewer's hud_fastswitch: the game
 * runs the recorded keys through the HUD of whoever plays the demo.
 */
export function weaponMenuSteps(tl: MenuTimeline, fastSwitch: boolean): MenuStep[] {
  const menu = tl.weaponMenu;
  if (!menu || !menu.keys.length || !tl.info.recorderSlot) return [];
  const rows = new Map<number, { id: number; position: number; name: string }[]>();
  for (const w of menu.weapons) {
    let r = rows.get(w.slot);
    if (!r) rows.set(w.slot, (r = []));
    r.push({ id: w.id, position: w.position, name: (w.name ?? '').toLowerCase().replace(/^weapon_/, '') });
  }
  for (const r of rows.values()) r.sort((a, b) => a.position - b.position);
  const order = [...rows.keys()].sort((a, b) => a - b).flatMap((slot) => rows.get(slot)!.map((w) => ({ slot, ...w })));

  const out: MenuStep[] = [];
  let carriedAt = -1, bits = 0;
  const carriedKnown = menu.carried.length > 0;
  let menuAt = 0, menuSlots = 0, menuUntil = -1, menuUp = false;
  let roundAt = 0;
  let chosen: MenuPick | null = null;
  const has = (id: number) => !carriedKnown || (id < 32 && (bits & (1 << id)) !== 0);
  const first = (slot: number) => rows.get(slot)?.find((w) => has(w.id)) ?? null;
  const next = (slot: number, position: number) => rows.get(slot)?.find((w) => w.position > position && has(w.id)) ?? null;
  const step = (time: number, sound: MenuStep['sound'], open: MenuPick | null) => {
    chosen = open;
    out.push({ time, sound, open });
  };

  for (const key of menu.keys) {
    const t = key.time;
    while (carriedAt + 1 < menu.carried.length && menu.carried[carriedAt + 1].time <= t) bits = menu.carried[++carriedAt].bits;
    for (; menuAt < menu.textMenus.length && menu.textMenus[menuAt].time <= t; menuAt++) {
      const m = menu.textMenus[menuAt];
      menuSlots = m.slots;
      menuUp = m.slots !== 0;
      menuUntil = m.seconds > 0 ? m.time + m.seconds : -1;
    }
    if (menuUp && menuUntil > 0 && t >= menuUntil) menuUp = false;
    // a new round puts the HUD back as it starts
    while (roundAt < tl.rounds.length && tl.rounds[roundAt].startTime <= t) { roundAt++; chosen = null; }
    const view = tl.recorderViewAt?.(t) ?? null;
    const hud = tl.recorderHudAt(t);
    const dead = !!view?.spectating || (hud !== null && hud.health <= 0);
    if (dead) chosen = null;

    const slotKey = /^slot(\d+)$/.exec(key.command);
    if (slotKey) {
      const slot = Number(slotKey[1]) - 1;
      // a text menu takes the number keys before the weapon menu sees them
      if (menuUp) { if (menuSlots & (1 << slot)) menuUp = false; continue; }
      if (slot > MENU_LAST_ROW || dead) continue;
      if (carriedKnown && (bits & ~SUIT_BIT) === 0) continue;
      const cur = chosen as MenuPick | null;
      if (cur === null || cur === 'list' || cur.slot !== slot) {
        const w = first(slot);
        // one weapon in the row and fast switch on: the game changes to it and leaves the menu as it was
        if (w && fastSwitch && !next(slot, w.position)) { step(t, 'row', cur); continue; }
        step(t, 'row', w ? { slot, position: w.position } : fastSwitch ? null : 'list');
      } else {
        const w = next(cur.slot, cur.position) ?? first(slot);
        step(t, 'step', w ? { slot, position: w.position } : fastSwitch ? null : 'list');
      }
    } else if (key.command === '+attack') {
      if (!dead && chosen !== null) step(t, 'chosen', null);
    } else if (key.command === 'cancelselect') {
      if (chosen !== null) step(t, 'closed', null);
    } else if (!dead && (key.command === 'invnext' || key.command === 'invprev')) {
      // from the weapon picked, or the one in hand when the menu is closed
      const owned = order.filter((w) => has(w.id));
      if (!owned.length) continue;
      const cur = chosen as MenuPick | null;
      let at: number;
      if (cur !== null && cur !== 'list') at = owned.findIndex((w) => w.slot === cur.slot && w.position === cur.position);
      else {
        const inHand = (hud?.weapon ?? '').toLowerCase();
        at = owned.findIndex((w) => w.name === inHand);
      }
      const d = key.command === 'invnext' ? 1 : -1;
      const w = owned[at < 0 ? (d > 0 ? 0 : owned.length - 1) : (at + d + owned.length) % owned.length];
      if (fastSwitch) step(t, 'row', null);
      else step(t, null, { slot: w.slot, position: w.position });
    }
  }
  return out;
}

/** The menu on screen at a time: the last step's, unless the player died or a round started since. */
export function weaponMenuAt(steps: readonly MenuStep[], time: number, rounds: readonly { startTime: number }[], alive: boolean): MenuPick | null {
  if (!alive) return null;
  const i = lastAt(steps, time);
  if (i < 0) return null;
  const s = steps[i];
  if (!s.open) return null;
  for (const r of rounds) if (r.startTime > s.time && r.startTime <= time) return null;
  return s.open;
}
