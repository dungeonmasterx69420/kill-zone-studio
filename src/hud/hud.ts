// The Counter-Strike 1.6 in-game HUD, drawn from the game's own sprites with the client's layout:
// health / armor / clock / money / ammo, kill feed, crosshair, sniper scope, centre messages, chat,
// scoreboard, radar and the spectator bars.
//
// Coordinates: everything is laid out in "game pixels" of a virtual screen whose height is
// 600 / opts.scale (scale 1 = the user's 800x600 game), then scaled to the output canvas. Sprites are
// drawn 1:1 in game pixels like the engine does, so at scale = 600 / outputHeight the result is
// pixel-identical in layout to the real game at that output size.
//
// The drawing is a pure function of (timeline, time, watched, options, size): fades, the blinking
// clock and the crosshair recoil are computed from demo time, never from the wall clock.
import type { CsHud, HudOptions } from '../contract/modules.ts';
import type { ChatEvent, DemoTimeline, KillEvent, PlayerState, RecorderHud, RoundInfo, ShotEvent, Team } from '../contract/types.ts';
import { HUD_RGB, TEAM_RGB } from '../core/goldsrc.ts';
import { canonicalWeapon, type HudSprites, type RGB } from './sprites.ts';
import { zoomFovAt } from '../render/zoom.ts';
import { TimelineStats } from '../app/stats.ts';

export interface HudConfig {
  crosshair: boolean;                 // "crosshair" cvar
  crosshairColor: RGB;                // cl_crosshair_color
  crosshairSize: 'auto' | 'small' | 'medium' | 'large';
  crosshairTranslucent: boolean;      // cl_crosshair_translucent (1 = additive)
  dynamicCrosshair: boolean;          // cl_dynamiccrosshair (movement spread; firing spread is always on)
  deathNoticeTime: number;            // seconds a kill feed line stays (game default 6)
  userDeathNoticeTime: number;        // hud_deathnotice_time from the user's config (informational)
  plantedC4Icon: boolean;             // after the plant: blinking C4 where the clock was (the real game shows nothing)
  conColor: RGB;                      // con_color, the engine's text colour (chat, centre messages)
  sayTextTime: number;                // hud_saytext_time
  radarOpaque?: boolean;              // cl_radartype 1: the solid radar instead of the see-through one
}

export interface ScopeArcs { nw: HTMLCanvasElement; ne: HTMLCanvasElement; sw: HTMLCanvasElement; se: HTMLCanvasElement }

const MIN_ALPHA = 100;
// Radar (sprite "radar", radar640.spr, 128 px): drawn additive with this tint like the game (the
// reference frames show the green disc top-left); world units per radar pixel; players more than
// RADAR_HEIGHT units above / below are drawn as a T / upside-down T.
const RADAR_TINT: RGB = [25, 75, 25];
const RADAR_UNITS_PER_PX = 32;
const RADAR_HEIGHT = 128;
const BOMB_RGB: RGB = [255, 0, 0];
/** Width of the sniper scope's circle, as a share of the picture's height. */
const SCOPE_SIZE = 838 / 960;
/** The game draws the solid radar at 200 of 255. */
const RADAR_SOLID_RGB: RGB = [200, 200, 200];
/** The game's radar dot of a team mate; it is added to the radar under it (light blue on the green). */
const RADAR_MATE_RGB: RGB = [150, 75, 250];
// A real CS 1.6 frame (1280x960) has health, armor, clock, money and ammo one pixel
// lower than the client formulas give (measured by correlation on all five), the kill feed none.
const STATUS_Y_FIX = 1;
const RGB_REDISH: RGB = [255, 16, 16];
const HEALTH_LOW_RGB: RGB = [250, 0, 0];
const STATUS_GREEN: RGB = [0, 160, 0];
const TEAMKILL_RGB: RGB = [10, 240, 10];
const SCHEME_TEXT = 'rgb(255, 176, 0)';  // ClientScheme BaseText (VGUI2 panels)

// Font cell heights ("tall") from the game's scheme files, by screen height. The VGUI2 "tall" is the
// Windows cell height = ascent + descent = 1.215 em for Verdana.
const ENGINE_FONT_TALL: [number, number][] = [[480, 13], [600, 15], [768, 16], [1024, 21], [1300, 24]]; // TrackerScheme EngineFont
const DEFAULT_FONT_TALL: [number, number][] = [[480, 12], [600, 13], [768, 14], [1024, 20], [1200, 24]]; // ClientScheme Default
const VERDANA_CELL = 1.215;
const VERDANA_ASCENT = 1.005;

function fontTall(table: [number, number][], yres: number): number {
  let t = table[0][1];
  for (const [min, tall] of table) if (yres >= min) t = tall;
  return t;
}

/** Weapons whose crosshair gap (iDistance) and per-shot growth (iDeltaDistance) differ from 4 / 3. */
const CROSSHAIR_DIST: Record<string, [number, number]> = {
  p228: [8, 3], hegrenade: [8, 3], smokegrenade: [8, 3], flashbang: [8, 3], fiveseven: [8, 3], usp: [8, 3],
  glock18: [8, 3], awp: [8, 3], deagle: [8, 3], elite: [8, 3],
  mp5navy: [6, 2], m3: [8, 6], g3sg1: [6, 4], ak47: [4, 4], tmp: [7, 3], knife: [7, 3], p90: [7, 3],
  xm1014: [9, 4], mac10: [9, 3], aug: [3, 3], c4: [6, 3], ump45: [6, 3], m249: [6, 3],
  scout: [5, 3], sg550: [5, 3], sg552: [5, 3],
};
// cl_dynamiccrosshair: which weapons spread in the air / when running / less when ducking
const ACC_AIR = 1, ACC_SPEED = 2, ACC_DUCK = 4;
const CROSSHAIR_ACCURACY: Record<string, number> = {
  p228: ACC_AIR | ACC_SPEED, fiveseven: ACC_AIR | ACC_SPEED, deagle: ACC_AIR | ACC_SPEED,
  mac10: ACC_AIR, ump45: ACC_AIR, mp5navy: ACC_AIR, tmp: ACC_AIR,
  aug: ACC_AIR | ACC_SPEED, galil: ACC_AIR | ACC_SPEED, m249: ACC_AIR | ACC_SPEED, sg552: ACC_AIR | ACC_SPEED,
  ak47: ACC_AIR | ACC_SPEED, p90: ACC_AIR | ACC_SPEED, famas: ACC_AIR | ACC_SPEED,
  glock18: ACC_AIR | ACC_SPEED | ACC_DUCK, usp: ACC_AIR | ACC_SPEED | ACC_DUCK, elite: ACC_AIR | ACC_SPEED | ACC_DUCK,
  m4a1: ACC_AIR | ACC_SPEED, sg550: ACC_AIR | ACC_SPEED | ACC_DUCK, g3sg1: ACC_AIR | ACC_SPEED | ACC_DUCK,
  scout: ACC_AIR | ACC_SPEED | ACC_DUCK, awp: ACC_AIR | ACC_SPEED | ACC_DUCK,
};

// Chat (cl_dll saytext.cpp): MAX_LINES 5, LINE_START 10, MAX_LINE_WIDTH = screen width - 40.
const CHAT_LINES = 5;
const CHAT_X = 10;
const CHAT_WRAP_MARGIN = 40;
const CHAT_GREEN = 'rgb(153, 255, 153)';   // colour code 4
type ChatRun = { text: string; color: string };

/**
 * The colour of 'team' text in a chat line: the sender's team colour; AMX Mod X sends coloured lines
 * from 33 / 34 / 35 for grey / red / blue; any other sender without a team is grey.
 */
function chatTeamColor(tl: DemoTimeline, slot: number, time: number): string {
  if (slot >= 1 && slot <= tl.info.maxClients) return rgbCss(TEAM_RGB[tl.teamAt(slot, time)] ?? TEAM_RGB.NONE);
  if (slot === 34) return rgbCss(TEAM_RGB.T);
  if (slot === 35) return rgbCss(TEAM_RGB.CT);
  return rgbCss(TEAM_RGB.SPEC);
}

/** CS player models: gait sequences 6 "jump" and 7 "longjump" (the game's FL_ONGROUND is not in HLTV demos). */
const GAIT_JUMP = 6, GAIT_LONGJUMP = 7;

/** Per-timeline lookups built once (the timeline is immutable). */
interface TlIndex {
  shotsBySlot: Map<number, number[]>;  // shot times per shooter, sorted
  kills: KillEvent[];                  // sorted by time
  killTimes: number[];
  chatTimes: number[];
}
const tlIndexCache = new WeakMap<DemoTimeline, TlIndex>();

function indexTimeline(tl: DemoTimeline): TlIndex {
  let idx = tlIndexCache.get(tl);
  if (idx) return idx;
  const shotsBySlot = new Map<number, number[]>();
  const shots: readonly ShotEvent[] = tl.shots;
  for (const s of shots) {
    let a = shotsBySlot.get(s.slot);
    if (!a) shotsBySlot.set(s.slot, (a = []));
    a.push(s.time);
  }
  for (const a of shotsBySlot.values()) a.sort((x, y) => x - y);
  const kills = [...tl.kills].sort((a, b) => a.time - b.time);
  const chatTimes = tl.chat.map((c) => c.time);
  idx = { shotsBySlot, kills, killTimes: kills.map((k) => k.time), chatTimes };
  tlIndexCache.set(tl, idx);
  return idx;
}

/**
 * C4 / defuse kit of a player. ScoreAttrib carries them only to some clients (never to an HLTV proxy);
 * the entity's body group says the same for everyone: CS sets body 1 on the T carrying the C4
 * (backpack) and on a CT with a defuse kit.
 */
export function carries(p: PlayerState | null): { bomb: boolean; defuser: boolean } {
  if (!p || !p.alive) return { bomb: false, defuser: false };
  return {
    bomb: p.hasBomb || (p.team === 'T' && p.body === 1),
    defuser: p.hasDefuser || (p.team === 'CT' && p.body === 1),
  };
}

/** One TimelineStats per timeline, so the Tab scoreboard and the players panel use the same numbers. */
const statsByTimeline = new WeakMap<DemoTimeline, TimelineStats>();
function statsOf(tl: DemoTimeline): TimelineStats {
  let st = statsByTimeline.get(tl);
  if (!st) { st = new TimelineStats(tl); statsByTimeline.set(tl, st); }
  return st;
}

/**
 * The scoreboard's frags and deaths at a time, as the players panel shows them (TimelineStats.scoreAt):
 * the server's own numbers (ScoreInfo), worked back from each player's first ScoreInfo in a recording
 * that starts mid-match, else the kill feed since the game last cleared the scoreboard.
 */
export function scoreboardNumbers(tl: DemoTimeline, time: number): { frags: Map<number, number>; deaths: Map<number, number> } {
  const frags = new Map<number, number>(), deaths = new Map<number, number>();
  for (const [slot, e] of statsOf(tl).scoreAt(time)) { frags.set(slot, e.k); deaths.set(slot, e.d); }
  return { frags, deaths };
}

/** Team scores as the game's scoreboard showed them (TimelineStats.teamScoresAt, also used by the players panel). */
export function teamScoresAt(tl: DemoTimeline, time: number): Record<'T' | 'CT', number> {
  return statsOf(tl).teamScoresAt(time);
}

/** Index of the last element <= t in a sorted array, -1 if none. */
function upperIndex(a: ArrayLike<number>, t: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= t) lo = m + 1; else hi = m; }
  return lo - 1;
}

function rgbCss(c: RGB, a = 1): string {
  return a >= 1 ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
}

/** What the HUD knows about the watched player at a time. */
interface ViewValues {
  alive: boolean;
  exact: boolean;                     // recorder: every value exact
  health: number | null;
  armor: number | null;
  helmet: boolean;
  money: number | null;
  weapon: string | null;
  clip: number | null;
  reserve: number | null;
  fov: number;
  scoped: boolean;                    // the view is zoomed through a scope (fov 40 or less): scope drawn
  hasBomb: boolean;
  hasDefuser: boolean;
  inBuyZone: boolean;
  player: PlayerState | null;
  // seconds since each value last changed (Infinity when unknown or > 5 s)
  sinceHealth: number;
  sinceArmor: number;
  sinceMoney: number;
  sinceAmmo: number;
}

export class CsHudImpl implements CsHud {
  private sprites: HudSprites;
  private strings: Map<string, string>;
  private cfg: HudConfig;
  private scope: ScopeArcs | null;
  /** Wrapped chat lines per timeline, for one font / width / colour (key). */
  private chatCache = new WeakMap<DemoTimeline, { key: string; lines: Map<number, ChatRun[][]> }>();

  constructor(sprites: HudSprites, strings: Map<string, string>, cfg: HudConfig, scope: ScopeArcs | null) {
    this.sprites = sprites;
    this.strings = strings;
    this.cfg = cfg;
    this.scope = scope;
  }

  get config(): Readonly<HudConfig> { return this.cfg; }

  /** "#Terrorists_Win" -> "Terrorists Win!" from cstrike/resource/cstrike_english.txt. */
  localize(token: string): string {
    if (!token) return '';
    if (!token.startsWith('#')) return token;
    const k = token.slice(1).toLowerCase();
    return this.strings.get(`cstrike_titlestxt_${k}`) ?? this.strings.get(`cstrike_${k}`) ?? this.strings.get(k) ?? token.slice(1).replace(/_/g, ' ');
  }

  killIcon(weapon: string, headshot = false): HTMLCanvasElement | null {
    const d = this.killIconDef(weapon);
    if (!d) return null;
    const icon = this.sprites.extract(d, HUD_RGB);
    if (!icon || !headshot) return icon;
    const hs = this.sprites.extract(this.sprites.def('d_headshot'), HUD_RGB);
    if (!hs) return icon;
    const c = document.createElement('canvas');
    c.width = icon.width + hs.width;
    c.height = Math.max(icon.height, hs.height);
    const g = c.getContext('2d');
    if (!g) return icon;
    g.drawImage(icon, 0, 0);
    g.drawImage(hs, icon.width, 0);
    return c;
  }

  private killIconDef(weapon: string) {
    const w = (canonicalWeapon(weapon) ?? '').replace(/^(world|worldspawn|trigger_hurt|env_explosion)$/, 'skull');
    return this.sprites.def(`d_${w}`) ?? (w === 'hegrenade' ? this.sprites.def('d_grenade') : null) ?? this.sprites.def('d_skull');
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number, tl: DemoTimeline, time: number, watched: number, opts: HudOptions): void {
    const k = (height / 600) * (opts.scale > 0 ? opts.scale : 1);
    const W = width / k, H = height / k;
    const idx = indexTimeline(tl);
    ctx.save();
    ctx.scale(k, k);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const v = this.viewValues(tl, time, watched);
    if (v.scoped && opts.crosshair) this.drawScope(ctx, W, H);
    else if (opts.crosshair && v.alive && this.cfg.crosshair && watched > 0) this.drawCrosshair(ctx, W, H, tl, idx, time, watched, v);
    if (opts.spectatorBars) this.drawSpectatorBars(ctx, W, H, tl, time, watched, v);
    if (opts.radar && v.alive && watched > 0) this.drawRadar(ctx, H, tl, time, watched, opts.spectatorBars);
    if (opts.status) {
      // spectator mode replaces the status row with the bars (name, health and clock are in them)
      if (!opts.spectatorBars) {
        if (v.alive) this.drawStatusIcons(ctx, H, v);
        this.drawStatusRow(ctx, W, H, tl, time, v);
      }
      this.drawCentreMessage(ctx, W, H, tl, time);
    }
    if (opts.killFeed) this.drawKillFeed(ctx, W, H, tl, idx, time, opts.spectatorBars);
    // chat missing in the options: drawn with the kill feed
    if (opts.chat ?? opts.killFeed) this.drawChat(ctx, W, H, tl, idx, time, opts.spectatorBars);
    if (opts.scoreboard) this.drawScoreboard(ctx, W, H, tl, time, watched);
    ctx.restore();
  }

  // ------------------------------------------------------------------ values

  private viewValues(tl: DemoTimeline, time: number, watched: number): ViewValues {
    const player = watched > 0 ? tl.playerAt(watched, time) : null;
    const isRecorder = watched > 0 && watched === tl.info.recorderSlot;
    const hud = isRecorder ? tl.recorderHudAt(time) : null;
    // the recorder's view as the game drew it (client demos): his own, or that of the player he spectates
    const pov = watched > 0 ? tl.sample(time).pov : null;
    if (hud) {
      const since = this.recorderChanges(tl, time, hud);
      const spectating = pov?.spectating ?? false;
      const alive = hud.health > 0 && !spectating;
      const fov = pov?.fov ?? hud.fov;
      return {
        alive,
        exact: true,
        health: hud.health, armor: hud.armor, helmet: hud.helmet, money: hud.money,
        weapon: hud.weapon, clip: hud.clip, reserve: hud.reserve,
        // spectating in eye, the game's fov is the zoom of the player watched (90 in the other modes)
        fov, scoped: (alive || spectating) && fov > 0 && fov <= 40,
        hasBomb: hud.hasBomb, hasDefuser: hud.hasDefuser, inBuyZone: hud.inBuyZone,
        player, ...since,
      };
    }
    const health = watched > 0 ? tl.healthAt(watched, time) : null;
    let sinceHealth = Infinity;
    if (health !== null) {
      for (let i = 1; i <= 50; i++) {
        if (tl.healthAt(watched, time - i * 0.1) !== health) { sinceHealth = (i - 0.5) * 0.1; break; }
      }
    }
    const alive = player ? player.alive : false;
    // The player the recorder spectates: the demo has the fov the game drew (the camera draws it too).
    // Others: the zoom replayed from the demo.
    const fov = pov && pov.viewEntity === watched ? (pov.fov > 0 ? pov.fov : 90)
      : watched > 0 && alive ? zoomFovAt(tl, watched, time) : 90;
    return {
      alive,
      exact: false,
      health,
      armor: health !== null ? player?.armor ?? null : null,
      helmet: false,
      money: health !== null ? player?.money ?? null : null,
      weapon: player?.weapon ?? null,
      clip: null, reserve: null,
      fov, scoped: alive && fov > 0 && fov <= 40,
      hasBomb: carries(player).bomb,
      hasDefuser: carries(player).defuser,
      inBuyZone: false,
      player,
      sinceHealth, sinceArmor: Infinity, sinceMoney: Infinity, sinceAmmo: Infinity,
    };
  }

  /** Seconds since health / armor / money / ammo last changed (the game brightens a value for 5 s). */
  private recorderChanges(tl: DemoTimeline, time: number, now: RecorderHud) {
    let sinceHealth = Infinity, sinceArmor = Infinity, sinceMoney = Infinity, sinceAmmo = Infinity;
    for (let i = 1; i <= 50; i++) {
      const t = time - i * 0.1;
      const h = tl.recorderHudAt(t);
      if (!h) break;
      const dt = (i - 0.5) * 0.1;
      if (sinceHealth === Infinity && h.health !== now.health) sinceHealth = dt;
      if (sinceArmor === Infinity && h.armor !== now.armor) sinceArmor = dt;
      if (sinceMoney === Infinity && h.money !== now.money) sinceMoney = dt;
      if (sinceAmmo === Infinity && (h.clip !== now.clip || h.reserve !== now.reserve || h.weapon !== now.weapon)) sinceAmmo = dt;
      if (sinceHealth < Infinity && sinceArmor < Infinity && sinceMoney < Infinity && sinceAmmo < Infinity) break;
    }
    return { sinceHealth, sinceArmor, sinceMoney, sinceAmmo };
  }

  // ------------------------------------------------------------------ numbers

  private numberWidth(): number { return this.sprites.width('number_0') || 20; }
  private fontHeight(): number { return this.sprites.height('number_0') || 25; }

  /** CHud::DrawHudNumber: left aligned, DHN_3DIGITS / DHN_2DIGITS reserve empty slots. */
  private drawHudNumber(ctx: CanvasRenderingContext2D, x: number, y: number, digits: 2 | 3, drawZero: boolean, n: number, rgb: RGB, a: number): number {
    const w = this.numberWidth();
    n = Math.max(0, Math.floor(n));
    if (n > 0) {
      if (n >= 100) { this.sprites.draw(ctx, `number_${Math.floor(n / 100) % 10}`, x, y, rgb, a); x += w; }
      else if (digits === 3) x += w;
      if (n >= 10) { this.sprites.draw(ctx, `number_${Math.floor((n % 100) / 10)}`, x, y, rgb, a); x += w; }
      else x += w;
      this.sprites.draw(ctx, `number_${n % 10}`, x, y, rgb, a);
      x += w;
    } else if (drawZero) {
      x += w * (digits - 1);
      this.sprites.draw(ctx, 'number_0', x, y, rgb, a);
      x += w;
    }
    return x;
  }

  /** CHud::DrawHudNumber2: right aligned in `digits` slots; returns the x after the last slot. */
  private drawHudNumber2(ctx: CanvasRenderingContext2D, x: number, y: number, drawZero: boolean, digits: number, n: number, rgb: RGB, a: number): number {
    const w = this.numberWidth();
    n = Math.max(0, Math.floor(n));
    x += (digits - 1) * w;
    const resX = x + w;
    do {
      this.sprites.draw(ctx, `number_${n % 10}`, x, y, rgb, a);
      n = Math.floor(n / 10);
      x -= w;
      digits--;
    } while (n > 0 || (digits > 0 && drawZero));
    return resX;
  }

  /** FillRGBA: an additive rectangle. */
  private fillAdditive(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, rgb: RGB, a: number): void {
    const m = Math.max(rgb[0], rgb[1], rgb[2]);
    if (m <= 0 || a <= 0) return;
    const prevOp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    // premultiplied colour = rgb * a; stored as colour rgb/m with alpha m*a
    ctx.fillStyle = rgbCss([rgb[0] * 255 / m, rgb[1] * 255 / m, rgb[2] * 255 / m].map(Math.round) as RGB, (m / 255) * (a / 255));
    ctx.fillRect(x, y, w, h);
    ctx.globalCompositeOperation = prevOp;
  }

  // ------------------------------------------------------------------ bottom row

  private drawStatusRow(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number, v: ViewValues): void {
    const fh = this.fontHeight();
    const nw = this.numberWidth();
    const y = Math.floor(H - fh - fh / 2) + STATUS_Y_FIX;
    const fadeA = (since: number) => MIN_ALPHA + Math.max(0, 1 - since / 5) * 128;

    this.drawClock(ctx, W, H, tl, time);
    if (!v.alive) return;

    // health (CHudHealth::Draw)
    if (v.health !== null) {
      const hp = Math.max(0, v.health);
      let a = fadeA(v.sinceHealth);
      if (hp <= 15) a = 255;
      const rgb = hp > 25 ? HUD_RGB : HEALTH_LOW_RGB;
      const crossW = this.sprites.width('cross') || 24;
      this.sprites.draw(ctx, 'cross', Math.floor(crossW / 2), y, rgb, a);
      this.drawHudNumber(ctx, crossW + Math.floor(nw / 2), y, 3, true, hp, rgb, a);
    }

    // armor (CHudBattery::Draw): empty suit, full suit clipped from the top by the missing armor
    if (v.armor !== null) {
      const a = fadeA(v.sinceArmor);
      const x = Math.floor(W / 5);
      const empty = this.sprites.def(v.helmet ? 'suithelmet_empty' : 'suit_empty');
      const full = this.sprites.def(v.helmet ? 'suithelmet_full' : 'suit_full');
      this.sprites.drawAdditive(ctx, empty, x, y, HUD_RGB, a);
      if (full && v.armor > 0) {
        const top = Math.floor(full.h * (100 - Math.min(100, v.armor)) * 0.01);
        this.sprites.drawAdditive(ctx, full, x, y, HUD_RGB, a, { top, bottom: 0 });
      }
      this.drawHudNumber(ctx, x + (empty?.w ?? 24), y, 3, true, v.armor, HUD_RGB, a);
    }

    // money (CHudMoney::Draw): dollar sign + 5 right-aligned digits, one row above the ammo
    if (v.money !== null) {
      const a = fadeA(v.sinceMoney);
      const my = Math.floor(H - fh * 3) + STATUS_Y_FIX;
      const dollarW = this.sprites.width('dollar') || 18;
      const x = Math.floor(W - 5 * nw - dollarW - 16);
      this.sprites.draw(ctx, 'dollar', x, my, HUD_RGB, a);
      this.drawHudNumber2(ctx, x + dollarW + 1, my, false, 5, v.money, HUD_RGB, a);
    }

    // ammo (CHudAmmo::Draw): clip | reserve + ammo icon
    if (v.weapon && (v.clip !== null || v.reserve !== null)) {
      const a = Math.max(MIN_ALPHA, 200 - 20 * Math.min(10, v.sinceAmmo));
      const icon = this.sprites.weaponDef(v.weapon, 'ammo');
      const iconW = icon?.w ?? 24;
      let x: number;
      if (v.clip !== null && v.clip >= 0) {
        x = W - 8 * nw - iconW;
        x = this.drawHudNumber(ctx, x, y, 3, true, v.clip, HUD_RGB, a);
        x += Math.floor(nw / 2);
        const barW = Math.floor(nw / 10);
        this.fillAdditive(ctx, x, y, barW, fh, HUD_RGB, a);
        x += barW + Math.floor(nw / 2);
        x = this.drawHudNumber(ctx, x, y, 3, true, v.reserve ?? 0, HUD_RGB, a);
      } else {
        x = W - 4 * nw - iconW;
        x = this.drawHudNumber(ctx, x, y, 3, true, v.reserve ?? 0, HUD_RGB, a);
      }
      if (icon) this.sprites.drawAdditive(ctx, icon, x, y - Math.floor(icon.h / 8), HUD_RGB, a);
    }
  }

  /** CHudTimer::Draw; after the bomb is planted the clock is replaced by a blinking C4. */
  private drawClock(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number): void {
    const clock = tl.roundClockAt(time);
    if (clock.phase === 'none') return;
    const fh = this.fontHeight();
    const nw = this.numberWidth();
    const watchW = this.sprites.width('stopwatch') || 24;
    const y = Math.floor(H - 1.5 * fh) + STATUS_Y_FIX;
    const x0 = Math.floor(W / 2) - watchW - 2 * nw;
    if (clock.phase === 'bomb') {
      if (!this.cfg.plantedC4Icon) return;
      const plant = clock.round?.bombPlantTime ?? time;
      const on = Math.floor((time - plant) * 2) % 2 === 0;
      const c4 = this.sprites.def('c4');
      if (c4) this.sprites.drawAdditive(ctx, c4, Math.floor(W / 2 - c4.w / 2), Math.floor(H - fh - fh / 2) - 4, RGB_REDISH, on ? 255 : MIN_ALPHA);
      return;
    }
    const total = Math.max(0, Math.floor(clock.secondsLeft));
    const minutes = Math.floor(total / 60);
    const seconds = total - minutes * 60;
    let rgb: RGB = HUD_RGB;
    if (total <= 20) {
      // m_flPanicTime: flips colour every (seconds / 40 + 0.1) s
      const period = seconds / 40 + 0.1;
      rgb = Math.floor(time / period) % 2 === 0 ? RGB_REDISH : HUD_RGB;
    }
    const a = MIN_ALPHA;
    this.sprites.draw(ctx, 'stopwatch', x0, y, rgb, a);
    const x = this.drawHudNumber2(ctx, x0 + watchW, y, false, 2, minutes, rgb, a);
    // the colon: two 2x2 dots (FillRGBA with the already dimmed colour at alpha 100)
    const dim: RGB = [rgb[0] * a / 255, rgb[1] * a / 255, rgb[2] * a / 255];
    this.fillAdditive(ctx, x + 2, y + 9, 2, 2, dim, 100);
    this.fillAdditive(ctx, x + 2, y + 15, 2, 2, dim, 100);
    this.drawHudNumber2(ctx, x + Math.floor(watchW / 4), y, true, 2, seconds, rgb, a);
  }

  /** CHudStatusIcons: buy zone / C4 / defuse kit, stacked upward from the middle of the left edge. */
  private drawStatusIcons(ctx: CanvasRenderingContext2D, H: number, v: ViewValues): void {
    const icons: string[] = [];
    if (v.inBuyZone) icons.push('buyzone');
    if (v.hasBomb) icons.push('c4');
    if (v.hasDefuser) icons.push('defuser');
    let y = Math.floor(H / 2);
    for (const name of icons) {
      const d = this.sprites.def(name);
      if (!d) continue;
      y -= d.h + 5;
      this.sprites.drawAdditive(ctx, d, 5, y, STATUS_GREEN, 255);
    }
  }

  // ------------------------------------------------------------------ radar

  /**
   * The radar of the watched player, as the game draws it: their view direction is up, every living
   * team mate is a dot added to the radar (the one carrying the bomb in red), and for a terrorist
   * the dropped or planted C4 blinks red. The other team is not on it. With cl_radartype 1 the
   * radar is the solid picture, else the see-through one.
   */
  private drawRadar(ctx: CanvasRenderingContext2D, H: number, tl: DemoTimeline, time: number, watched: number, specBars: boolean): void {
    const d = this.sprites.def('radar');
    if (!d) return;
    const snap = tl.sample(time);
    const me = snap.players.find((p) => p.slot === watched);
    if (!me) return;
    const pov = watched === tl.info.recorderSlot && snap.pov && !snap.pov.spectating ? snap.pov : null;
    const eye = pov ? pov.origin : me.origin;
    const yaw = ((pov ? pov.angles[1] : me.viewAngles[1]) * Math.PI) / 180;
    const top = specBars ? Math.round(H * 66 / 480) + 2 : 0;
    const solid = this.cfg.radarOpaque ? this.sprites.def('radaropaque') : null;
    if (solid) this.sprites.drawSolid(ctx, solid, 0, top, RADAR_SOLID_RGB);
    else this.sprites.drawAdditive(ctx, d, 0, top, RADAR_TINT, 255);
    const prevOp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    const cx = d.w / 2, cy = top + d.h / 2, maxR = d.w / 2 - 4;
    const fx = Math.cos(yaw), fy = Math.sin(yaw);
    const place = (o: readonly number[]): [number, number] => {
      const dx = o[0] - eye[0], dy = o[1] - eye[1];
      let rx = (dx * fy - dy * fx) / RADAR_UNITS_PER_PX;   // along the view's right
      let ry = (dx * fx + dy * fy) / RADAR_UNITS_PER_PX;   // along the view
      const len = Math.hypot(rx, ry);
      if (len > maxR) { rx *= maxR / len; ry *= maxR / len; }
      return [Math.round(cx + rx), Math.round(cy - ry)];
    };
    for (const p of snap.players) {
      if (p.slot === watched || !p.alive || !p.present || p.team !== me.team || (p.team !== 'T' && p.team !== 'CT')) continue;
      const [x, y] = place(p.origin);
      ctx.fillStyle = rgbCss(p.hasBomb ? BOMB_RGB : RADAR_MATE_RGB);
      const dz = p.origin[2] - me.origin[2];
      if (dz > RADAR_HEIGHT) { ctx.fillRect(x - 3, y - 2, 6, 2); ctx.fillRect(x - 1, y - 2, 2, 5); }
      else if (dz < -RADAR_HEIGHT) { ctx.fillRect(x - 3, y + 1, 6, 2); ctx.fillRect(x - 1, y - 2, 2, 5); }
      else ctx.fillRect(x - 1, y - 1, 2, 2);
    }
    if (me.team === 'T' && Math.floor(time * 2) % 2 === 0) {
      for (const e of snap.entities) {
        // dropped: the weaponbox with w_backpack.mdl; planted: w_c4.mdl (128 = EF_NODRAW)
        if (!/(^|\/)w_(c4|backpack)\.mdl$/i.test(e.model) || (e.effects & 128)) continue;
        const [x, y] = place(e.origin);
        ctx.fillStyle = rgbCss(BOMB_RGB);
        ctx.fillRect(x - 1, y - 1, 3, 3);
      }
    }
    ctx.globalCompositeOperation = prevOp;
  }

  // ------------------------------------------------------------------ crosshair and scope

  private drawCrosshair(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, idx: TlIndex, time: number, slot: number, v: ViewValues): void {
    const weapon = canonicalWeapon(v.weapon ?? v.player?.weapon ?? null) ?? '';
    const [baseDist, delta] = CROSSHAIR_DIST[weapon] ?? [4, 3];
    let iDistance = baseDist;
    const acc = CROSSHAIR_ACCURACY[weapon] ?? 0;
    if (this.cfg.dynamicCrosshair && acc && v.player) {
      const vel = v.player.velocity;
      const airborne = v.player.gaitSequence === GAIT_JUMP || v.player.gaitSequence === GAIT_LONGJUMP;
      const speed = Math.hypot(vel[0], vel[1]);
      if (airborne && (acc & ACC_AIR)) iDistance *= 2;
      else if (v.player.ducking && (acc & ACC_DUCK)) iDistance *= 0.5;
      else if (speed >= 140 && (acc & ACC_SPEED)) iDistance *= 1.5;
      iDistance = Math.floor(iDistance);
    }
    // firing spread: replay the shooter's shots of the last 2 s at the game's 100 frames per second
    let dist = iDistance, alpha = 255;
    const shots = idx.shotsBySlot.get(slot);
    if (shots && shots.length) {
      const start = time - 2;
      let i = upperIndex(shots, start) + 1;
      const steps = 200;
      for (let s = 1; s <= steps; s++) {
        const t = start + s * 0.01;
        let fired = false;
        while (i < shots.length && shots[i] <= t) { fired = true; i++; }
        if (fired) { dist = Math.min(dist + delta, 15); alpha = Math.max(alpha - 40, 120); }
        else { dist -= dist * 0.013 + 0.1; alpha += 2; }
        if (dist < iDistance) dist = iDistance;
        if (alpha > 255) alpha = 255;
      }
    }
    let barSize = Math.floor((dist - iDistance) * 0.5) + 5;
    let scaleBase: number;
    switch (this.cfg.crosshairSize) {
      case 'small': scaleBase = 1024; break;
      case 'medium': scaleBase = 800; break;
      case 'large': scaleBase = 640; break;
      default: scaleBase = W <= 640 ? 1024 : W <= 1024 ? 800 : 640;
    }
    let d = dist;
    if (W !== scaleBase) { d = W * d / scaleBase; barSize = Math.floor(W * barSize / scaleBase); }
    const di = Math.floor(d);
    const cx = Math.floor(W / 2), cy = Math.floor(H / 2);
    const rgb = this.cfg.crosshairColor;
    const bars: [number, number, number, number][] = [
      [cx - di - barSize + 1, cy, barSize, 1],
      [cx + di, cy, barSize, 1],
      [cx, cy - di - barSize + 1, 1, barSize],
      [cx, cy + di, 1, barSize],
    ];
    if (this.cfg.crosshairTranslucent) {
      for (const b of bars) this.fillAdditive(ctx, b[0], b[1], b[2], b[3], rgb, alpha);
    } else {
      ctx.fillStyle = rgbCss(rgb, alpha / 255);
      for (const b of bars) ctx.fillRect(b[0], b[1], b[2], b[3]);
    }
  }

  /** Sniper scope at fov <= 40 (AWP, Scout, G3SG1, SG550): four arcs, black sides, thin cross. */
  /**
   * The sniper scope: a circle of 838 / 960 of the picture's height (measured on the game's own
   * picture at 1280 x 960), black all round it, and the two hair lines.
   */
  private drawScope(ctx: CanvasRenderingContext2D, W: number, H: number): void {
    const size = Math.round(H * SCOPE_SIZE);
    const half = size / 2;
    const left = Math.floor((W - size) / 2), top = Math.floor((H - size) / 2);
    const cx = Math.floor(W / 2), cy = Math.floor(H / 2);
    ctx.fillStyle = '#000';
    if (this.scope) {
      ctx.drawImage(this.scope.nw, left, top, half, half);
      ctx.drawImage(this.scope.ne, left + half, top, half, half);
      ctx.drawImage(this.scope.sw, left, top + half, half, half);
      ctx.drawImage(this.scope.se, left + half, top + half, half, half);
    } else {
      // the scope_arc*.tga files are missing: cut the same circle out of black
      ctx.beginPath();
      ctx.rect(left, top, size, size);
      ctx.arc(left + half, top + half, half, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
    }
    ctx.fillRect(0, 0, left + 1, H);
    ctx.fillRect(left + size - 1, 0, W - (left + size) + 1, H);
    ctx.fillRect(left, 0, size, top + 1);
    ctx.fillRect(left, top + size - 1, size, H - (top + size) + 1);
    ctx.fillRect(0, cy, W, 1);
    ctx.fillRect(cx, 0, 1, H);
  }

  // ------------------------------------------------------------------ text

  private engineFont(H: number): { css: string; em: number; tall: number } {
    const tall = fontTall(ENGINE_FONT_TALL, H);
    const em = tall / VERDANA_CELL;
    return { css: `bold ${em.toFixed(2)}px Verdana, Tahoma, sans-serif`, em, tall };
  }

  /** The kill feed names: measured on the real game they are one font step (15/16) below the EngineFont. */
  private killFeedFont(H: number): { css: string; em: number; tall: number } {
    const tall = fontTall(ENGINE_FONT_TALL, H) * 15 / 16;
    const em = tall / VERDANA_CELL;
    return { css: `bold ${em.toFixed(2)}px Verdana, Tahoma, sans-serif`, em, tall };
  }

  private schemeFont(H: number, bold = true): { css: string; em: number; tall: number } {
    const tall = fontTall(DEFAULT_FONT_TALL, H);
    const em = tall / VERDANA_CELL;
    return { css: `${bold ? 'bold ' : ''}${em.toFixed(2)}px Verdana, Tahoma, sans-serif`, em, tall };
  }

  /** DrawConsoleString with the EngineFont: text top at y, 1px black drop shadow. Returns the end x. */
  private drawConsoleString(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, color: string, font: { css: string; em: number }): number {
    ctx.font = font.css;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const base = y + font.em * VERDANA_ASCENT;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillText(text, x + 1, base + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, x, base);
    return x + ctx.measureText(text).width;
  }

  private textWidth(ctx: CanvasRenderingContext2D, text: string, font: { css: string }): number {
    ctx.font = font.css;
    return ctx.measureText(text).width;
  }

  // ------------------------------------------------------------------ kill feed

  private drawKillFeed(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, idx: TlIndex, time: number, specBars: boolean): void {
    const T = this.cfg.deathNoticeTime;
    const last = upperIndex(idx.killTimes, time);
    const lines: KillEvent[] = [];
    for (let i = last; i >= 0 && lines.length < 4; i--) {
      const kill = idx.kills[i];
      if (kill.time <= time - T) break;
      lines.unshift(kill);
    }
    if (!lines.length) return;
    const font = this.killFeedFont(H);
    // YRES(32); in spectator mode the list starts below the top bar
    const top = specBars ? Math.round(H * 66 / 480) + 4 : Math.floor(H * 32 / 480);
    const hsDef = this.sprites.def('d_headshot');
    for (let i = 0; i < lines.length; i++) {
      const kill = lines[i];
      const y = top + 20 * i;
      const icon = this.killIconDef(kill.weapon);
      const iconW = icon?.w ?? 0;
      const suicide = kill.killer === 0 || kill.killer === kill.victim;
      const victim = tl.nameAt(kill.victim, kill.time);
      const killer = suicide ? '' : tl.nameAt(kill.killer, kill.time);
      const victimW = this.textWidth(ctx, victim, font);
      let x = W - KF_RIGHT - victimW - KF_ICON_GAP_R - iconW - KF_ICON_GAP_L;
      if (kill.headshot && hsDef) x -= hsDef.w;
      if (!suicide) {
        const killerW = this.textWidth(ctx, killer, font);
        x -= killerW;
        this.drawConsoleString(ctx, x, y + 1, killer, rgbCss(TEAM_RGB[kill.killerTeam] ?? TEAM_RGB.NONE), font);
        x += killerW;
      }
      x += KF_ICON_GAP_L;
      const iconRgb = kill.teamKill ? TEAMKILL_RGB : HUD_RGB;
      if (icon) this.sprites.drawAdditive(ctx, icon, x, y, iconRgb, 255);
      x += iconW;
      if (kill.headshot && hsDef) { this.sprites.drawAdditive(ctx, hsDef, x, y, iconRgb, 255); x += hsDef.w; }
      x += KF_ICON_GAP_R;
      this.drawConsoleString(ctx, x, y + 1, victim, rgbCss(TEAM_RGB[kill.victimTeam] ?? TEAM_RGB.NONE), font);
    }
  }

  // ------------------------------------------------------------------ centre message and chat

  private drawCentreMessage(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number): void {
    let text = '';
    let shownAt = -Infinity;
    const r = this.lastEndedRound(tl, time);
    if (r && r.reason && time - r.endTime < 5) { text = this.localize(r.reason); shownAt = r.endTime; }
    for (const b of tl.bombEvents) {
      if (b.type !== 'planted' || b.time > time || time - b.time >= 3) continue;
      if (b.time > shownAt) { text = this.localize('#Bomb_Planted'); shownAt = b.time; }
    }
    if (!text) return;
    const font = this.engineFont(H);
    const lines = text.split('\n');
    let y = Math.floor(H * 0.35);
    const color = rgbCss(this.cfg.conColor);
    for (const line of lines) {
      const w = this.textWidth(ctx, line, font);
      this.drawConsoleString(ctx, Math.floor((W - w) / 2), y, line, color, font);
      y += font.tall;
    }
  }

  private lastEndedRound(tl: DemoTimeline, time: number): RoundInfo | null {
    let best: RoundInfo | null = null;
    for (const r of tl.rounds) if (r.endTime <= time && (!best || r.endTime > best.endTime)) best = r;
    return best;
  }

  /**
   * CHudSayText: up to 5 lines from the bottom-left, the top line scrolls away every hud_saytext_time.
   * A line wider than the screen minus 40 is wrapped onto the next line, which scrolls on its own.
   */
  private drawChat(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, idx: TlIndex, time: number, specBars: boolean): void {
    const last = upperIndex(idx.chatTimes, time);
    if (last < 0) return;
    const hold = this.cfg.sayTextTime;
    const font = this.engineFont(H);
    const lines = this.chatLayout(ctx, tl, W - CHAT_WRAP_MARGIN, font);
    // replay the scroll from the messages that can still be on screen
    const msgs: number[] = [];
    const reach = Math.max(60, hold * (CHAT_LINES + 1));
    for (let i = last; i >= 0 && tl.chat[i].time > time - reach; i--) msgs.unshift(i);
    let scrollAt = 0;
    const shown: ChatRun[][] = [];
    const expire = (until: number) => {
      while (shown.length && scrollAt <= until) { shown.shift(); scrollAt += hold; }
    };
    for (const i of msgs) {
      const t = tl.chat[i].time;
      expire(t);
      for (const ln of lines(i)) {
        if (!shown.length) scrollAt = t + hold;
        shown.push(ln);
        if (shown.length > CHAT_LINES) shown.shift();
      }
    }
    expire(time);
    if (!shown.length) return;
    const lineH = font.tall + 1;
    let y = H - 60 - lineH * 6 - (specBars ? Math.floor(H * 52 / 480) - 30 : 0);
    for (const ln of shown) {
      let x = CHAT_X;
      for (const run of ln) x = this.drawConsoleString(ctx, x, y, run.text, run.color, font);
      y += lineH;
    }
  }

  /** Display lines of chat message i (cached per timeline, font and width). */
  private chatLayout(ctx: CanvasRenderingContext2D, tl: DemoTimeline, maxW: number, font: { css: string }): (i: number) => ChatRun[][] {
    const key = `${font.css}|${Math.round(maxW)}|${this.cfg.conColor.join(',')}`;
    let c = this.chatCache.get(tl);
    if (!c || c.key !== key) this.chatCache.set(tl, (c = { key, lines: new Map() }));
    const cache = c.lines;
    return (i: number) => {
      let out = cache.get(i);
      if (!out) {
        out = this.wrapRuns(ctx, this.chatRuns(tl, tl.chat[i]), maxW, font);
        cache.set(i, out);
      }
      return out;
    };
  }

  /**
   * One chat message as coloured runs. A raw line (server or plugin text) is drawn as sent, coloured by
   * its spans; a player's line gets the game's prefix and name ("*DEAD*(Terrorist) name :  text", the
   * formats of cstrike_english.txt). Only a real player slot gets a name.
   */
  private chatRuns(tl: DemoTimeline, c: ChatEvent): ChatRun[] {
    const def = rgbCss(this.cfg.conColor);
    if (c.raw) {
      if (!c.spans?.length) return [{ text: c.text, color: def }];
      const team = chatTeamColor(tl, c.slot, c.time);
      return c.spans.map((s) => ({ text: s.text, color: s.color === 'team' ? team : s.color === 'green' ? CHAT_GREEN : def }));
    }
    const runs: ChatRun[] = [];
    const team = tl.teamAt(c.slot, c.time);
    let prefix = '';
    if (c.dead) prefix += '*DEAD*';
    if (c.teamOnly) prefix += team === 'CT' ? '(Counter-Terrorist)' : team === 'T' ? '(Terrorist)' : '(Spectator)';
    if (prefix) runs.push({ text: prefix + ' ', color: def });
    const player = c.slot >= 1 && c.slot <= tl.info.maxClients && tl.players.some((p) => p.slot === c.slot);
    if (player) {
      runs.push({ text: tl.nameAt(c.slot, c.time), color: rgbCss(TEAM_RGB[team] ?? TEAM_RGB.NONE) });
      runs.push({ text: ' :  ' + c.text, color: def });
    } else {
      runs.push({ text: c.text, color: def });
    }
    return runs;
  }

  /** Splits runs into lines at most maxW wide: after a space, or inside a word longer than a line. */
  private wrapRuns(ctx: CanvasRenderingContext2D, runs: ChatRun[], maxW: number, font: { css: string }): ChatRun[][] {
    ctx.font = font.css;
    const measure = (s: string) => ctx.measureText(s).width;
    if (measure(runs.map((r) => r.text).join('')) <= maxW) return [runs];
    const lines: ChatRun[][] = [];
    let line: ChatRun[] = [];
    let w = 0;
    const add = (text: string, color: string) => {
      if (!text) return;
      const lastRun = line[line.length - 1];
      if (lastRun && lastRun.color === color) lastRun.text += text;
      else line.push({ text, color });
    };
    const newLine = () => { if (line.length) lines.push(line); line = []; w = 0; };
    for (const r of runs) {
      for (const piece of r.text.split(/(?<= )/)) {
        // a trailing space may stick out; the word itself must fit
        if (w > 0 && w + measure(piece.trimEnd()) > maxW) newLine();
        let chars = Array.from(piece);
        while (chars.length > 1 && measure(chars.join('').trimEnd()) > maxW - w) {
          // a word longer than a whole line: cut it where the line is full
          let n = chars.length - 1;
          while (n > 1 && measure(chars.slice(0, n).join('')) > maxW - w) n--;
          add(chars.slice(0, n).join(''), r.color);
          newLine();
          chars = chars.slice(n);
        }
        const rest = chars.join('');
        add(rest, r.color);
        w += measure(rest);
      }
    }
    newLine();
    return lines;
  }

  // ------------------------------------------------------------------ scoreboard

  private drawScoreboard(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number, watched: number): void {
    const s = H / 480;                       // VGUI2 proportional units
    const pw = Math.round(520 * s), ph = Math.round(340 * s);
    const px = Math.round(W / 2 - 260 * s), py = Math.round(48 * s);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';  // ListBG 0 0 0 128
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = 'rgba(188, 112, 0, 0.5)'; // BorderBright
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);

    const font = this.schemeFont(H, true);
    const small = this.schemeFont(H, false);
    const lineH = Math.round(13 * s);           // ScoreBoard.res linespacing 13
    const colName = px + Math.round(10 * s);
    const colStatus = px + Math.round(250 * s);
    const colScore = px + Math.round(390 * s);   // right edges
    const colDeaths = px + Math.round(470 * s);
    ctx.textBaseline = 'alphabetic';
    const text = (t: string, x: number, y: number, color: string, align: CanvasTextAlign, f = font) => {
      ctx.font = f.css;
      ctx.textAlign = align;
      ctx.fillStyle = color;
      ctx.fillText(t, x, y + f.em * VERDANA_ASCENT);
    };

    // server name (top-left label) and column titles
    let y = py + Math.round(2 * s);
    text(tl.info.serverName || tl.info.mapName, px + Math.round(3 * s), y, SCHEME_TEXT, 'left');
    y += Math.round(24 * s);
    text(this.localize('#Cstrike_TitlesTXT_SCORE').replace(/^#.*/, 'SCORE'), colScore, y, SCHEME_TEXT, 'right', small);
    text(this.localize('#Cstrike_TitlesTXT_DEATHS').replace(/^#.*/, 'DEATHS'), colDeaths, y, SCHEME_TEXT, 'right', small);
    y += lineH;

    const { frags, deaths } = scoreboardNumbers(tl, time);
    const score = teamScoresAt(tl, time);
    const snap = tl.sample(time);
    const byTeam: Record<'T' | 'CT', PlayerState[]> = { T: [], CT: [] };
    for (const p of snap.players) {
      const team = tl.teamAt(p.slot, time);
      if (team === 'T' || team === 'CT') byTeam[team].push(p);
    }
    const sections: ('CT' | 'T')[] = ['CT', 'T'];
    for (const team of sections) {
      const list = byTeam[team].sort((a, b) => (frags.get(b.slot) ?? 0) - (frags.get(a.slot) ?? 0) || (deaths.get(a.slot) ?? 0) - (deaths.get(b.slot) ?? 0));
      const color = rgbCss(TEAM_RGB[team]);
      y += Math.round(6 * s);
      const teamName = this.localize(team === 'CT' ? '#Cstrike_ScoreBoard_CT' : '#Cstrike_ScoreBoard_Ter');
      const fmt = this.strings.get(list.length === 1 ? 'cstrike_scoreboard_player' : 'cstrike_scoreboard_players') ?? '%s1    -   %s2 players';
      text(fmt.replace('%s1', teamName).replace('%s2', String(list.length)), colName, y, color, 'left');
      text(String(score[team]), colScore, y, color, 'right');
      y += lineH;
      ctx.fillStyle = color;
      ctx.fillRect(colName, y - Math.round(3 * s), colDeaths - colName, Math.max(1, Math.round(s * 0.75)));
      for (const p of list) {
        if (p.slot === watched) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.1)'; // SelectionBG2 255 255 255 25 (list without focus)
          ctx.fillRect(colName - Math.round(4 * s), y - 1, colDeaths - colName + Math.round(8 * s), lineH);
        }
        const name = tl.nameAt(p.slot, time);
        text(name, colName, y, color, 'left');
        const tags: string[] = [];
        if (!p.alive) tags.push(this.localize('#Cstrike_TitlesTXT_DEAD'));
        if (team === 'T' && carries(p).bomb) tags.push(this.localize('#Cstrike_TitlesTXT_BOMB'));
        if (tags.length) text(tags.join(' '), colStatus, y, color, 'left', small);
        text(String(frags.get(p.slot) ?? 0), colScore, y, color, 'right');
        text(String(deaths.get(p.slot) ?? 0), colDeaths, y, color, 'right');
        y += lineH;
      }
    }
  }

  // ------------------------------------------------------------------ spectator bars

  private drawSpectatorBars(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number, watched: number, v: ViewValues): void {
    const s = H / 480;
    const topH = Math.round(66 * s);
    const botY = Math.round(429 * s);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.768)';   // BLACK_BAR_COLOR 0 0 0 196
    ctx.fillRect(0, 0, W, topH);
    ctx.fillRect(0, botY, W, H - botY);
    const font = this.schemeFont(H, true);
    const text = (t: string, x: number, y: number, color: string, align: CanvasTextAlign) => {
      ctx.font = font.css;
      ctx.textAlign = align;
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = color;
      ctx.fillText(t, x, y + font.em * VERDANA_ASCENT);
    };
    // top left: map; top right: team scores, divider, round clock (SpectatorGUI.res positions)
    const mapLabel = this.strings.get('cstrike_titlestxt_spec_map') ?? 'Map';
    text(`${mapLabel}: ${tl.info.mapName}`, Math.round(10 * s), Math.round(12 * s), SCHEME_TEXT, 'left');
    const score = teamScoresAt(tl, time);
    const ctLabel = this.strings.get('cstrike_spec_ct_score') ?? 'Counter-Terrorists :';
    const tLabel = this.strings.get('cstrike_spec_ter_score') ?? 'Terrorists :';
    text(ctLabel, W - Math.round(233 * s) + Math.round(150 * s), Math.round(12 * s), SCHEME_TEXT, 'right');
    text(String(score.CT), W - Math.round(80 * s), Math.round(12 * s), SCHEME_TEXT, 'left');
    text(tLabel, W - Math.round(233 * s) + Math.round(150 * s), Math.round(24 * s), SCHEME_TEXT, 'right');
    text(String(score.T), W - Math.round(80 * s), Math.round(24 * s), SCHEME_TEXT, 'left');
    ctx.fillStyle = 'rgba(188, 112, 0, 0.5)';
    ctx.fillRect(W - Math.round(64 * s), Math.round(12 * s), Math.max(1, Math.round(s)), Math.round(30 * s));
    const clock = tl.roundClockAt(time);
    if (clock.phase !== 'none') {
      const t = Math.max(0, Math.floor(clock.secondsLeft));
      const label = clock.phase === 'bomb' ? '--:--' : `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
      text(label, W - Math.round(42 * s), Math.round(24 * s), SCHEME_TEXT, 'left');
    }
    // bottom: the watched player's name in team colour, with health when the demo knows it
    if (watched > 0) {
      const team = tl.teamAt(watched, time);
      let label = tl.nameAt(watched, time);
      if (v.health !== null && v.alive) label += ` (${Math.max(0, v.health)})`;
      text(label, Math.round(W / 2), Math.round(441 * s), rgbCss(TEAM_RGB[team] ?? TEAM_RGB.NONE), 'center');
    }
  }
}

// Kill feed spacing in game pixels, measured on a real CS 1.6 frame (1280x960):
// gap killer name -> weapon icon, icon -> victim name, and the margin right of the victim name.
const KF_ICON_GAP_L = 10;
const KF_ICON_GAP_R = 10;
const KF_RIGHT = 25;
