// The HUD's timing and text rules as plain functions of the demo's events and a time: what the game
// would have on screen at that moment. No drawing here, so the rules can be tested without a canvas.
// The numbers come from the game's client library; each is named with the function it was read from.
import type {
  DamageEvent, HudHintEvent, ProgressBarEvent, SpectatorUpdateEvent, TextMessageEvent, Vec3,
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
