// The Counter-Strike 1.6 in-game HUD, drawn from the game's own sprites with the client's layout:
// health / armor / clock / money / ammo, kill feed, crosshair, sniper scope, centre messages, chat,
// scoreboard, radar and the spectator bars.
//
// Coordinates: everything is laid out in "game pixels" of a virtual screen whose height is
// 600 / opts.scale (scale 1 = the user's 800x600 game), then scaled to the output canvas. Sprites are
// drawn 1:1 in game pixels like the engine does, so at scale = 600 / outputHeight the result is
// pixel-identical in layout to the real game at that output size.
//
// A picture narrower than 4:3 (a vertical video) is laid out by its width instead: the virtual
// screen is 800 / opts.scale wide and as tall as the picture's shape makes it, so sprites and text
// have the size they have on a 4:3 picture of that width and the corners stay corners. What the
// game sizes by the screen's height (fonts, the scoreboard and spectator panels, the kill feed's
// distance from the top) is sized by `lines` there, the height of the 4:3 screen of that width.
// The sniper scope is the exception: it belongs to the 3D picture, so its circle keeps its share
// of the picture's height and the sides of a narrow picture cut it.
//
// The drawing is a pure function of (timeline, time, watched, options, size): fades, the blinking
// clock and the crosshair recoil are computed from demo time, never from the wall clock.
import type { CsHud, HudOptions } from '../contract/modules.ts';
import type {
  ChatEvent, DemoTimeline, KillEvent, PlayerState, RecorderHud, RoundInfo, ShotEvent, StatusIconState, Team, TextMessageEvent,
} from '../contract/types.ts';
import { HUD_RGB, TEAM_RGB } from '../core/goldsrc.ts';
import { canonicalWeapon, type HudSprites, type RGB } from './sprites.ts';
import { zoomFovAt } from '../render/zoom.ts';
import { TimelineStats } from '../app/stats.ts';
import {
  centreMessageAt, chatScroll, damageSides, formatTextMessage, hintAt, hudLines, hudScale, killFeedLines, painAt, progressBarAt, recentDamages,
  scoreboardOpenAt, spectatorLabelAt, type ChatState, clockHiddenAt, clockRedAt, moneyLookAt, statusLine, pickupHistoryAt,
  historyRows, weaponMenuSteps, weaponMenuAt, type MenuStep,
} from './hudlogic.ts';

export interface HudConfig {
  crosshair: boolean;                 // "crosshair" cvar
  crosshairColor: RGB;                // cl_crosshair_color
  crosshairSize: 'auto' | 'small' | 'medium' | 'large';
  crosshairTranslucent: boolean;      // cl_crosshair_translucent (1 = additive)
  dynamicCrosshair: boolean;          // cl_dynamiccrosshair (movement spread; firing spread is always on)
  deathNoticeTime: number;            // seconds a kill feed line stays: hud_deathnotice_time of the user's config (game default 6)
  userDeathNoticeTime: number;        // the same value (kept for callers that read it)
  conColor: RGB;                      // con_color, the colour of chat lines
  sayTextTime: number;                // hud_saytext_time
  radarOpaque?: boolean;              // cl_radartype 1: the solid radar instead of the see-through one
  centerId?: number;                  // hud_centerid: 0 = the status line ("Enemy: name") bottom left, else in the middle
  fastSwitch?: boolean;               // hud_fastswitch: a row of one weapon switches without the weapon menu
  historyTime?: number;               // hud_drawhistory_time: seconds a pickup stays in the list on the right (5)
}

export interface ScopeArcs { nw: HTMLCanvasElement; ne: HTMLCanvasElement; sw: HTMLCanvasElement; se: HTMLCanvasElement }

/** Pictures the HUD draws that are not sprites. */
export interface HudImages {
  /** gfx/vgui/timer.tga: the stopwatch next to the round clock in the spectator panel. */
  timer: HTMLCanvasElement | null;
}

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
// CHudStatusIcons::Draw: a blinking icon turns red for 0.1 s, then back for 0.1 s
const ICON_FLASH = 0.1;
const ICON_FLASH_RGB: RGB = [250, 0, 0];
const STATUS_YELLOW: RGB = [255, 178, 0];    // g_ColorYellow (1, 0.7, 0)
const AMMO_BAR_GREEN: RGB = [0, 160, 0];
// gHR.iHistoryGap: the tallest weapon picture of the menu (45 at 640 sprites)
const HISTORY_GAP = 45;
const TEAMKILL_RGB: RGB = [10, 240, 10];
const SCHEME_TEXT = 'rgb(255, 176, 0)';  // ClientScheme BaseText (VGUI2 panels)

// Font cell heights ("tall") from the game's scheme files, by screen height. The VGUI2 "tall" is the
// Windows cell height = ascent + descent = 1.215 em for Verdana.
const ENGINE_FONT_TALL: [number, number][] = [[480, 13], [600, 15], [768, 16], [1024, 21], [1300, 24]]; // TrackerScheme EngineFont
const DEFAULT_FONT_TALL: [number, number][] = [[480, 12], [600, 13], [768, 14], [1024, 20], [1200, 24]]; // ClientScheme Default
const CREDITS_FONT_TALL: [number, number][] = [[480, 16], [600, 20], [1024, 30], [1300, 40]];             // TrackerScheme CreditsFont (Trebuchet MS bold)
const VERDANA_CELL = 1.215;
const VERDANA_ASCENT = 1.005;
const TREBUCHET_CELL = 1.161;
const TREBUCHET_ASCENT = 0.939;

// ---- numbers read out of the game's client library (cl_dlls/client: the function is named with each)

/** CHudTextMessage::MsgFunc_TextMsg: text in the middle of the screen is 1.0, 0.706, 0.118 of full colour. */
const CENTER_RGB: RGB = [255, 180, 30];
/** CHudVGUI2Print: the text stays for scr_centertime seconds (2 unless set), no fade. */
const CENTER_TIME = 2;
/** CHudProgressBar::Draw: the frame is drawn at 80 of 255, the filling at 160. */
const BAR_FRAME_ALPHA = 80, BAR_FILL_ALPHA = 160;
/** CHudProgressBar::Reset: 10 pixels high, its top 64 pixels below the middle, half the screen wide. */
const BAR_HEIGHT = 10, BAR_BELOW_MIDDLE = 64;
/** CHudHealth::DrawPain: a mark shows while its strength is above 0.4, loses 2 a second, and is
 *  drawn at 255 x max(strength, 0.5). CalcDamageDirection: a side counts from 0.3, and damage from
 *  50 units or nearer lights all four. */
const PAIN_SHOWN_ABOVE = 0.4, PAIN_FADE_PER_SECOND = 2, PAIN_MIN_SHADE = 0.5, PAIN_SIDE_FROM = 0.3, PAIN_NEAR = 50;
/** CHudMessage::MessageAdd, hint lines (HudTextArgs): colour, height on the screen, per letter fade
 *  in, hold (6 s for the spectator menu hint, 5 s for the others), fade out. */
const HINT_RGBA: [number, number, number, number] = [40, 255, 40, 200];
const HINT_Y = 0.7, HINT_LETTER_TIME = 0.01, HINT_HOLD = 5, HINT_HOLD_SPEC_DUCK = 6, HINT_FADE_OUT = 0.7;
/** CHudSayText::GetTextPrintY: the chat lines start 2.75 number heights above the bottom, less five
 *  and a half lines. Spectating: 4 pixels above the black bar instead. */
const CHAT_ABOVE_BOTTOM = 2.75, CHAT_ROOM_LINES = 5.5, CHAT_ABOVE_BAR = 4;
/** CSpectatorGUI::ApplySchemeSettings: the black bars are 0 0 0 at 196 of 255. Their height, 64 of
 *  480, is measured on the game's picture. */
const SPEC_BAR_ALPHA = 196 / 255;
const SPEC_BAR = 64;
/** CCSClientScoreBoardDialog::UpdatePlayerInfo: row height by the number of players on the server. */
function scoreboardRowHeight(players: number): number {
  return players > 23 ? 11 : players > 17 ? 15 : 21;
}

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
 * The colour of 'team' text in a chat line: the sender's team colour. A sender that is no player
 * comes from the demo as 33 / 34 / 35 for grey / red / blue (the team the server gave that sender
 * number, see chatSenderColours).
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
  centre: TextMessageEvent[];          // TextMsg lines for the middle of the screen, by time
  centreTimes: number[];
  recorderDeaths: number[];            // times the recorder died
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
  const centre = (tl.textMessages ?? []).filter((m) => m.place === 'center').sort((a, b) => a.time - b.time);
  const rec = tl.info.recorderSlot;
  idx = {
    shotsBySlot, kills, killTimes: kills.map((k) => k.time),
    centre, centreTimes: centre.map((m) => m.time),
    recorderDeaths: rec ? kills.filter((k) => k.victim === rec).map((k) => k.time) : [],
  };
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
  icons: readonly StatusIconState[] | null;   // the recorder's status icons as the game lists them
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
  private images: HudImages;
  /** The chat lines of a timeline laid out for one font / width / colour (key), with what was on
   *  screen after every change. */
  private chatCache = new WeakMap<DemoTimeline, { key: string; lines: ChatRun[][]; states: ChatState[]; times: number[] }>();

  constructor(sprites: HudSprites, strings: Map<string, string>, cfg: HudConfig, scope: ScopeArcs | null, images: HudImages = { timer: null }) {
    this.sprites = sprites;
    this.strings = strings;
    this.cfg = cfg;
    this.scope = scope;
    this.images = images;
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
    const k = hudScale(width, height, opts.scale);
    const W = width / k, H = height / k;
    this.lines = hudLines(W, H);
    const idx = indexTimeline(tl);
    ctx.save();
    ctx.scale(k, k);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const v = this.viewValues(tl, time, watched);
    // what only the recording player's own game showed: its text lines, bars, damage marks
    const own = watched > 0 && watched === tl.info.recorderSlot;
    if (v.scoped && opts.crosshair) this.drawScope(ctx, W, H, opts.widen);
    else if (opts.crosshair && v.alive && this.cfg.crosshair && watched > 0) this.drawCrosshair(ctx, W, H, tl, idx, time, watched, v);
    if (opts.radar && v.alive && watched > 0) this.drawRadar(ctx, tl, time, watched, opts.spectatorBars);
    if (opts.status) {
      // the recorder's own icons stay while dead (the game keeps what the server last sent)
      if (v.alive || v.exact) this.drawStatusIcons(ctx, H, v, time);
      // spectator mode replaces the status row with the bars (name, health and clock are in them)
      if (!opts.spectatorBars) {
        this.drawStatusRow(ctx, W, H, tl, time, v);
        if (own && v.alive) {
          this.drawPain(ctx, W, H, tl, time, watched, v);
          this.drawProgressBar(ctx, W, H, tl, time);
          this.drawWeaponMenu(ctx, W, tl, time);
          this.drawPickups(ctx, W, H, tl, time);
        }
        if (own && !(tl.sample(time).pov?.spectating ?? false)) this.drawStatusLine(ctx, W, H, tl, time);
      }
      this.drawCentreMessage(ctx, W, H, tl, idx, time, own);
      if (own) this.drawHint(ctx, W, H, tl, time);
    }
    if (opts.killFeed) this.drawKillFeed(ctx, W, tl, idx, time, opts.spectatorBars);
    // chat missing in the options: drawn with the kill feed
    if (opts.chat ?? opts.killFeed) this.drawChat(ctx, W, H, tl, time, opts.spectatorBars);
    // the game's panels go over the HUD
    if (opts.spectatorBars) this.drawSpectatorBars(ctx, W, H, tl, idx, time, watched);
    if (opts.scoreboard || (opts.recordedScoreboard && own && scoreboardOpenAt(tl, time))) this.drawScoreboard(ctx, W, H, tl, time, watched);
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
        // His own scope goes with the HUD's own zoom (SetFOV), a frame before the view's: in the game
        // the scope is gone for one frame while the picture is still zoomed.
        fov, scoped: spectating ? fov > 0 && fov <= 40 : alive && hud.fov > 0 && hud.fov <= 40,
        hasBomb: hud.hasBomb, hasDefuser: hud.hasDefuser, inBuyZone: hud.inBuyZone, icons: hud.icons ?? null,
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
      icons: null,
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

  /** Lines of the 4:3 screen the HUD is laid out for in this draw (see hudLines). */
  private lines = 600;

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

    // money (CHudAccountBalance::Draw): dollar sign + 5 right-aligned digits, one row above the ammo;
    // after a change green or red fading back to orange, with the change itself above (moneyLookAt)
    if (v.money !== null) {
      const look = v.exact && tl.moneyChanges ? moneyLookAt(tl.moneyChanges, time) : { rgb: HUD_RGB, alpha: fadeA(v.sinceMoney), delta: null };
      const my = Math.floor(H - fh * 3) + STATUS_Y_FIX;
      const dollarW = this.sprites.width('dollar') || 18;
      const x = Math.floor(W - 5 * nw - dollarW - 16);
      this.sprites.draw(ctx, 'dollar', x, my, look.rgb, look.alpha);
      this.drawHudNumber2(ctx, x + dollarW + 1, my, false, 5, v.money, look.rgb, look.alpha);
      if (look.delta) {
        // the colour already scaled for the money, scaled again by what is left of the 2.5 s
        const rgb = look.rgb.map((c) => Math.trunc((c * look.alpha) / 255)) as RGB;
        const a = Math.min(255, look.delta.scale);
        const dy = my - (fh + Math.trunc(fh / 2));
        const sign = this.sprites.def(look.delta.amount < 0 ? 'minus' : 'plus');
        if (sign) this.sprites.drawAdditive(ctx, sign, x + dollarW - sign.w, dy, rgb, a);
        this.drawHudNumber2(ctx, x + dollarW + 1, dy, false, 5, Math.abs(look.delta.amount), rgb, a);
      }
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

  /**
   * CHudRoundTimer::Draw: orange at brightness 100; from 30 seconds left it flips to full red and
   * back, faster as the time runs out (clockRedAt), and stays red at 0:00. From the plant to the
   * next ShowTimer it is not drawn at all. Nothing stops it at the end of a round: it keeps
   * counting down until the next round's RoundTime.
   */
  private drawClock(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number): void {
    const clock = tl.roundClockAt(time);
    if (clock.phase === 'none' || !clock.round) return;
    const r = clock.round;
    const planted = r.bombPlantTime !== null && r.bombPlantTime <= time;
    if (clockHiddenAt(tl.clockHidden, time)) return;
    // also from the plant to the round's end (all a timeline without BombDrop / ShowTimer can tell)
    if (clock.phase === 'bomb' || (clock.phase === 'over' && planted)) return;
    let left = clock.secondsLeft;
    if (clock.phase === 'over') left = Math.max(0, left - (time - r.endTime));
    const resetAt = clock.phase === 'freeze' ? r.startTime : r.freezeEndTime;
    const red = clockRedAt(time + left, resetAt, time);
    const fh = this.fontHeight();
    const nw = this.numberWidth();
    const watchW = this.sprites.width('stopwatch') || 24;
    const y = Math.floor(H - 1.5 * fh) + STATUS_Y_FIX;
    const x0 = Math.floor(W / 2) - watchW - 2 * nw;
    const total = Math.max(0, Math.trunc(left));
    const minutes = Math.floor(total / 60);
    const seconds = total - minutes * 60;
    // red is set as it is (255, 16, 16), orange scaled down to 100 (ScaleColors)
    const rgb: RGB = red ? RGB_REDISH : HUD_RGB;
    const a = red ? 255 : MIN_ALPHA;
    this.sprites.draw(ctx, 'stopwatch', x0, y, rgb, a);
    const x = this.drawHudNumber2(ctx, x0 + watchW, y, false, 2, minutes, rgb, a);
    // the colon: two 2x2 dots (FillRGBA with the already dimmed colour at alpha 100)
    const dim: RGB = [rgb[0] * a / 255, rgb[1] * a / 255, rgb[2] * a / 255];
    this.fillAdditive(ctx, x + 2, y + 9, 2, 2, dim, 100);
    this.fillAdditive(ctx, x + 2, y + 15, 2, 2, dim, 100);
    this.drawHudNumber2(ctx, x + Math.floor(watchW / 4), y, true, 2, seconds, rgb, a);
  }

  /**
   * CHudStatusIcons: buy zone / C4 / defuse kit, stacked upward from the middle of the left edge.
   * An icon the server set to blink (the C4 in a bomb site) is drawn red (250, 0, 0) and in its own
   * colour by turns, 0.1 s each.
   */
  private drawStatusIcons(ctx: CanvasRenderingContext2D, H: number, v: ViewValues, time: number): void {
    // without the messages in order: buy zone, C4 and defuse kit, in green
    const icons: readonly StatusIconState[] = v.icons ?? [
      ...(v.inBuyZone ? ['buyzone'] : []), ...(v.hasBomb ? ['c4'] : []), ...(v.hasDefuser ? ['defuser'] : []),
    ].map((name) => ({ name, rgb: null, flashing: false }));
    let y = Math.floor(H / 2);
    const flashOn = Math.floor(time / ICON_FLASH) % 2 === 1;
    for (const icon of icons) {
      const d = this.sprites.def(icon.name);
      if (!d) continue;
      y -= d.h + 5;
      const rgb = icon.flashing && !flashOn ? ICON_FLASH_RGB : icon.rgb ?? STATUS_GREEN;
      this.sprites.drawAdditive(ctx, d, 5, y, rgb, 255);
    }
  }

  // ------------------------------------------------------------------ status line, weapon menu, pickups

  /**
   * CHudStatusBar::Draw: the line about the player under the crosshair ("Enemy: name"), built by
   * statusLine from the server's text and values. With hud_centerid 0 at x 10, 2.75 number heights
   * above the bottom; else centred, hud_centerid lines of text below the middle. Yellow, or the
   * team colour of the player it names. Not drawn while spectating.
   */
  private drawStatusLine(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number): void {
    const events = tl.statusBar;
    if (!events?.length) return;
    let i = -1;
    for (let lo = 0, hi = events.length; lo < hi;) { const m = (lo + hi) >> 1; if (events[m].time <= time) { i = m; lo = m + 1; } else hi = m; }
    if (i < 0) return;
    const e = events[i];
    if (!e.text) return;
    const line = statusLine(this.localize(e.text), e.values, (slot) => (slot >= 1 && slot <= tl.info.maxClients ? tl.nameAt(slot, time) : null));
    if (!line.text) return;
    const font = this.engineFont();
    const center = this.cfg.centerId ?? 0;
    let x = 10, y = H - Math.trunc(this.fontHeight() * 2.75);
    if (center !== 0) {
      const w = this.textWidth(ctx, line.text, font);
      x = Math.trunc(Math.max(2, W - w) / 2);
      y = Math.trunc(H / 2 + font.tall * center);
    }
    const rgb = line.colorSlot ? TEAM_RGB[tl.teamAt(line.colorSlot, time)] ?? STATUS_YELLOW : STATUS_YELLOW;
    this.drawConsoleString(ctx, x, y, line.text, rgbCss(rgb), font);
  }

  private menuSteps = new WeakMap<DemoTimeline, MenuStep[]>();

  /**
   * CHudAmmo::DrawWList: while the recorder picks a weapon, the five row headers along the top from
   * x 138 (70 below 640 wide), the open row with a picture of each of its weapons (the picked one
   * highlighted, a bar of the rounds carried) and small boxes for the weapons of the other rows,
   * orange, red when out of ammo.
   */
  private drawWeaponMenu(ctx: CanvasRenderingContext2D, W: number, tl: DemoTimeline, time: number): void {
    const menu = tl.weaponMenu;
    if (!menu?.keys.length) return;
    let steps = this.menuSteps.get(tl);
    if (!steps) { steps = weaponMenuSteps(tl, this.cfg.fastSwitch ?? false); this.menuSteps.set(tl, steps); }
    const pick = weaponMenuAt(steps, time, tl.rounds, true);
    if (!pick) return;
    let bits = -1;
    for (const c of menu.carried) { if (c.time <= time) bits = c.bits; else break; }
    const has = (id: number) => bits === -1 || (id < 32 && (bits & (1 << id)) !== 0);
    const hud = tl.recorderHudAt(time);
    const inHand = (hud?.weapon ?? '').toLowerCase();
    const rows: (typeof menu.weapons[number])[][] = [[], [], [], [], []];
    for (const w of menu.weapons) if (w.slot >= 0 && w.slot < 5 && has(w.id)) rows[w.slot].push(w);
    for (const r of rows) r.sort((a, b) => a.position - b.position);
    const nameOf = (w: typeof menu.weapons[number]) => canonicalWeapon(w.name ?? '') ?? '';
    const ammoOf = (w: typeof menu.weapons[number]) => (w.ammo1 !== undefined && w.ammo1 >= 0 ? tl.ammoCountAt?.(w.ammo1, time) ?? null : null);
    // WeaponsResource::HasAmmo: no ammo type, rounds carried, a loaded weapon in hand, or "select on empty"
    const hasAmmo = (w: typeof menu.weapons[number]) => {
      if (w.max1 === -1 || w.ammo1 === undefined || w.ammo1 < 0 || ((w.flags ?? 0) & 1)) return true;
      const n = ammoOf(w);
      if (n === null || n > 0) return true;
      if (nameOf(w) === canonicalWeapon(inHand)) return (hud?.clip ?? 0) > 0;
      return true;   // a gun not in hand: the game knows its clip, the demo does not
    };
    let active = pick === 'list' ? -1 : pick.slot;
    if (active >= 0 && !rows[active].length) active = -1;
    const bucket = this.sprites.def('bucket1');
    const bw = bucket?.w ?? 20, bh = bucket?.h ?? 20;
    const pictureOf = (w: typeof menu.weapons[number], kind: 'weapon' | 'weapon_s') => this.sprites.weaponDef(nameOf(w), kind);
    const activeW = active >= 0 ? pictureOf(rows[active][0], 'weapon_s')?.w ?? bw : bw;
    const x0 = W < 640 ? 70 : 138;
    let x = x0;
    for (let i = 0; i < 5; i++) {
      this.sprites.draw(ctx, `bucket${i + 1}`, x, 10, HUD_RGB, 255);
      x += (i === active ? activeW : bw) + 5;
    }
    x = x0;
    const abW = W < 640 ? 10 : 20, abH = W < 640 ? 2 : 4;
    for (let i = 0; i < 5; i++) {
      let y = bh + 10;
      if (i === active) {
        for (const w of rows[i]) {
          const full = hasAmmo(w);
          const rgb = full ? HUD_RGB : RGB_REDISH, a = full ? 192 : 128;
          const picked = pick !== 'list' && w.slot === pick.slot && w.position === pick.position;
          const pic = pictureOf(w, picked ? 'weapon_s' : 'weapon');
          this.sprites.drawAdditive(ctx, pic, x, y, rgb, a);
          if (picked) this.sprites.draw(ctx, 'selection', x, y, rgb, a);
          this.drawAmmoBar(ctx, x + Math.trunc(abW / 2), y + 3, abW, abH, ammoOf(w), w.max1 ?? 0);
          y += (pictureOf(w, 'weapon_s')?.h ?? 45) + 5;
        }
        x += activeW + 5;
      } else {
        for (const w of rows[i]) {
          const full = hasAmmo(w);
          this.fillAdditive(ctx, x, y, bw, bh, full ? HUD_RGB : RGB_REDISH, full ? 128 : 96);
          y += bh + 5;
        }
        x += bw + 5;
      }
    }
  }

  /** DrawAmmoBar: green for the share of the most rounds carried, orange (alpha 128) for the rest. */
  private drawAmmoBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, count: number | null, max: number): void {
    if (!count || max <= 0) return;
    const f = Math.min(1, count / max);
    let filled = 0;
    if (f > 0) {
      filled = Math.max(1, Math.trunc(f * w));
      this.fillAdditive(ctx, x, y, filled, h, AMMO_BAR_GREEN, 255);
    }
    this.fillAdditive(ctx, x + filled, y, w - filled, h, HUD_RGB, 128);
  }

  /**
   * HistoryResource::DrawAmmoHistory: what the recorder picked up or bought, a row each going up
   * from the bottom right, for hud_drawhistory_time seconds: ammo as its icon with the rounds to its
   * left, a weapon as its menu picture (red when out of ammo), an item as its HUD sprite.
   */
  private drawPickups(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number): void {
    const pickups = tl.pickups;
    if (!pickups?.length) return;
    const weapons = [...(tl.weaponMenu?.weapons ?? [])].sort((a, b) => a.id - b.id);
    const byId = new Map(weapons.map((w) => [w.id, w]));
    const shown = pickups.filter((p) => p.kind !== 'item' || this.sprites.def(p.name));
    const gap = HISTORY_GAP;
    const lines = pickupHistoryAt(shown, time, this.cfg.historyTime ?? 5, historyRows(H, gap));
    const font = this.engineFont();
    for (const l of lines) {
      const p = l.item;
      const y = H - ((gap + 5) * l.row + 2 * gap + 72);
      if (p.kind === 'ammo') {
        // the icon of the first weapon using that ammo (GetAmmoPicFromWeapon)
        const w = weapons.find((x) => x.ammo1 === p.id) ?? weapons.find((x) => x.ammo2 === p.id);
        const icon = w ? this.sprites.weaponDef(canonicalWeapon(w.name ?? '') ?? '', 'ammo') : null;
        const xpos = W - 24;
        if (icon) this.sprites.drawAdditive(ctx, icon, xpos, y, HUD_RGB, l.alpha);
        // DrawHudNumberString: the number right-aligned ending at the icon
        const text = String(p.count);
        const tw = this.textWidth(ctx, text, font);
        const prevOp = ctx.globalCompositeOperation;
        ctx.globalCompositeOperation = 'lighter';
        ctx.font = font.css;
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.fillStyle = rgbCss(HUD_RGB.map((c) => Math.trunc((c * l.alpha) / 255)) as RGB);
        ctx.fillText(text, Math.max(W - 124, xpos - tw), y + font.em * VERDANA_ASCENT);
        ctx.globalCompositeOperation = prevOp;
      } else if (p.kind === 'weapon') {
        const w = byId.get(p.id);
        const pic = w ? this.sprites.weaponDef(canonicalWeapon(w.name ?? '') ?? '', 'weapon') : null;
        if (!pic) continue;
        const n = w?.ammo1 !== undefined && w.ammo1 >= 0 ? tl.ammoCountAt?.(w.ammo1, time) ?? null : null;
        const empty = w?.max1 !== -1 && n === 0 && !((w?.flags ?? 0) & 1);
        this.sprites.drawAdditive(ctx, pic, W - pic.w, y, empty ? RGB_REDISH : HUD_RGB, l.alpha);
      } else {
        const d = this.sprites.def(p.name);
        if (d) this.sprites.drawAdditive(ctx, d, W - d.w - 10, y, HUD_RGB, l.alpha);
      }
    }
  }

  // ------------------------------------------------------------------ radar

  /**
   * The radar of the watched player, as the game draws it: their view direction is up, every living
   * team mate is a dot added to the radar (the one carrying the bomb in red), and for a terrorist
   * the dropped or planted C4 blinks red. The other team is not on it. With cl_radartype 1 the
   * radar is the solid picture, else the see-through one.
   */
  private drawRadar(ctx: CanvasRenderingContext2D, tl: DemoTimeline, time: number, watched: number, specBars: boolean): void {
    const d = this.sprites.def('radar');
    if (!d) return;
    const snap = tl.sample(time);
    const me = snap.players.find((p) => p.slot === watched);
    if (!me) return;
    const pov = watched === tl.info.recorderSlot && snap.pov && !snap.pov.spectating ? snap.pov : null;
    const eye = pov ? pov.origin : me.origin;
    const yaw = ((pov ? pov.angles[1] : me.viewAngles[1]) * Math.PI) / 180;
    const top = specBars ? Math.round(this.lines * 66 / 480) + 2 : 0;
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
   * picture at 1280 x 960), black all round it, and the two hair lines. A picture that shows
   * `widen` times the game's angle has the circle that much smaller, so the same things are
   * inside it.
   */
  private drawScope(ctx: CanvasRenderingContext2D, W: number, H: number, widen = 1): void {
    const size = Math.round(H * SCOPE_SIZE / (widen > 0 ? widen : 1));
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

  private engineFont(): { css: string; em: number; tall: number } {
    const tall = fontTall(ENGINE_FONT_TALL, this.lines);
    const em = tall / VERDANA_CELL;
    return { css: `bold ${em.toFixed(2)}px Verdana, Tahoma, sans-serif`, em, tall };
  }

  /** The kill feed names: measured on the real game they are one font step (15/16) below the EngineFont. */
  private killFeedFont(): { css: string; em: number; tall: number } {
    const tall = fontTall(ENGINE_FONT_TALL, this.lines) * 15 / 16;
    const em = tall / VERDANA_CELL;
    return { css: `bold ${em.toFixed(2)}px Verdana, Tahoma, sans-serif`, em, tall };
  }

  private schemeFont(bold = true): { css: string; em: number; tall: number } {
    const tall = fontTall(DEFAULT_FONT_TALL, this.lines);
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

  private drawKillFeed(ctx: CanvasRenderingContext2D, W: number, tl: DemoTimeline, idx: TlIndex, time: number, specBars: boolean): void {
    const lines: KillEvent[] = killFeedLines(idx.killTimes, time, this.cfg.deathNoticeTime).map((i) => idx.kills[i]);
    if (!lines.length) return;
    const font = this.killFeedFont();
    // YRES(32); in spectator mode the list starts at the lower edge of the top bar (GetDeathNoticeY)
    const top = specBars ? Math.round(this.lines * SPEC_BAR / 480) : Math.floor(this.lines * 32 / 480);
    const hsDef = this.sprites.def('d_headshot');
    for (let i = 0; i < lines.length; i++) {
      const kill = lines[i];
      const y = top + 20 * i;
      const icon = this.killIconDef(kill.weapon);
      const iconW = icon?.w ?? 0;
      const suicide = kill.killer === 0 || kill.killer === kill.victim;
      const victim = kill.victimName ?? tl.nameAt(kill.victim, kill.time);
      const killer = suicide ? '' : kill.killerName ?? tl.nameAt(kill.killer, kill.time);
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

  /**
   * The game's line in the middle of the screen (a TextMsg for the centre): the newest one, for
   * CENTER_TIME seconds, in the game's fixed colour, without a fade.
   */
  private drawCentreMessage(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, idx: TlIndex, time: number, own: boolean): void {
    let text = '';
    if (tl.textMessages) {
      const m = centreMessageAt(idx.centre, time, CENTER_TIME, own);
      if (m) text = formatTextMessage(m.args, (t) => this.localize(t));
    } else {
      // a timeline without the messages themselves: the round result and the plant
      let shownAt = -Infinity;
      const r = this.lastEndedRound(tl, time);
      if (r && r.reason && time - r.endTime < CENTER_TIME) { text = this.localize(r.reason); shownAt = r.endTime; }
      for (const b of tl.bombEvents) {
        if (b.type !== 'planted' || b.time > time || time - b.time >= CENTER_TIME) continue;
        if (b.time > shownAt) { text = this.localize('#Bomb_Planted'); shownAt = b.time; }
      }
    }
    if (!text) return;
    const font = this.engineFont();
    const lines = text.split('\n');
    let y = Math.floor(H * 0.35);
    const color = rgbCss(CENTER_RGB);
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
   * CHudSayText: up to 5 lines at the lower left, the first line always at the same height. The
   * lines are chat (SayText), radio lines and the game's own chat prints (TextMsg). What is on
   * screen at a time comes from replaying the whole demo (chatScroll). A line wider than the screen
   * minus 40 is wrapped onto the next line.
   */
  private drawChat(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number, specBars: boolean): void {
    const font = this.engineFont();
    const c = this.chatLayout(ctx, tl, W - CHAT_WRAP_MARGIN, font);
    const i = upperIndex(c.times, time);
    if (i < 0) return;
    const st = c.states[i];
    if (!st.count) return;
    const lineH = font.tall + 1;
    const room = Math.floor(lineH * (CHAT_ROOM_LINES - 0.5)) + Math.floor(lineH * 0.5);
    let y = specBars
      ? H - Math.round(this.lines * SPEC_BAR / 480) - CHAT_ABOVE_BAR - room
      : H - Math.floor(this.fontHeight() * CHAT_ABOVE_BOTTOM) - room;
    for (let l = st.first; l < st.first + st.count; l++) {
      let x = CHAT_X;
      for (const run of c.lines[l]) x = this.drawConsoleString(ctx, x, y, run.text, run.color, font);
      y += lineH;
    }
  }

  /** Every chat line of the demo wrapped for this font and width, and what was on screen when. */
  private chatLayout(ctx: CanvasRenderingContext2D, tl: DemoTimeline, maxW: number, font: { css: string }) {
    const key = `${font.css}|${Math.round(maxW)}|${this.cfg.conColor.join(',')}|${this.cfg.sayTextTime}`;
    let c = this.chatCache.get(tl);
    if (c && c.key === key) return c;
    const def = rgbCss(this.cfg.conColor);
    // chat and the game's prints in the order they came
    const msgs: { time: number; runs: ChatRun[] }[] = tl.chat.map((ev) => ({ time: ev.time, runs: this.chatRuns(tl, ev) }));
    for (const m of tl.textMessages ?? []) {
      if (m.place === 'center') continue;
      const text = formatTextMessage(m.args, (t) => this.localize(t));
      // a print may hold several lines
      for (const line of text.split('\n')) if (line.trim()) msgs.push({ time: m.time, runs: [{ text: line, color: def }] });
    }
    msgs.sort((a, b) => a.time - b.time);
    const lines: ChatRun[][] = [];
    const counts: { time: number; lines: number }[] = [];
    for (const m of msgs) {
      const wrapped = this.wrapRuns(ctx, m.runs, maxW, font);
      for (const l of wrapped) lines.push(l);
      counts.push({ time: m.time, lines: wrapped.length });
    }
    const states = chatScroll(counts, this.cfg.sayTextTime, CHAT_LINES);
    c = { key, lines, states, times: states.map((st) => st.time) };
    this.chatCache.set(tl, c);
    return c;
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

  // ------------------------------------------------------------------ bar, damage marks, hint

  /** CHudProgressBar::Draw: the plant / defuse bar, a thin frame half the screen wide that fills up. */
  private drawProgressBar(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number): void {
    const bars = tl.progressBars;
    if (!bars?.length) return;
    const done = progressBarAt(bars, time);
    if (done === null) return;
    const width = Math.trunc(W * 0.5);
    const left = Math.trunc(width / 2), right = width + left - 1;
    const top = Math.trunc(H * 0.5 + BAR_BELOW_MIDDLE), bottom = top + BAR_HEIGHT - 1;
    this.fillAdditive(ctx, left, top, 1, BAR_HEIGHT, HUD_RGB, BAR_FRAME_ALPHA);
    this.fillAdditive(ctx, right, top, 1, BAR_HEIGHT, HUD_RGB, BAR_FRAME_ALPHA);
    this.fillAdditive(ctx, left + 1, top, width - 2, 1, HUD_RGB, BAR_FRAME_ALPHA);
    this.fillAdditive(ctx, left + 1, bottom, width - 2, 1, HUD_RGB, BAR_FRAME_ALPHA);
    let w = Math.trunc((width - 4) * done);
    if (w >= width - 3) w = width - 4;
    if (w > 0) this.fillAdditive(ctx, left + 2, top + 2, w, BAR_HEIGHT - 4, HUD_RGB, BAR_FILL_ALPHA);
  }

  /**
   * CHudHealth::DrawPain: the marks around the crosshair that say where damage came from. Each hit
   * is placed with the player's position and view at that moment.
   */
  private drawPain(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number, slot: number, v: ViewValues): void {
    const all = tl.damages;
    if (!all?.length) return;
    const recent = recentDamages(all, time);
    if (!recent.length) return;
    const hits = recent.map((d) => {
      let sides = this.painSides.get(d);
      if (sides === undefined) {
        const p = tl.playerAt(slot, d.time);
        sides = p ? damageSides(d.from, p.origin, p.viewAngles, PAIN_SIDE_FROM, PAIN_NEAR) : null;
        this.painSides.set(d, sides);
      }
      return { time: d.time, sides };
    });
    const [front, rear, left, right] = painAt(hits, time, PAIN_SHOWN_ABOVE, PAIN_FADE_PER_SECOND);
    // GetPainColor: the HUD colour, red at 25 health or less
    const rgb: RGB = (v.health ?? 100) > 25 ? HUD_RGB : HEALTH_LOW_RGB;
    const cx = Math.trunc(W / 2), cy = Math.trunc(H / 2);
    const mark = (frame: number, strength: number, place: (w: number, h: number) => [number, number]) => {
      if (strength <= PAIN_SHOWN_ABOVE) return;
      const size = this.sprites.painSize(frame);
      if (!size) return;
      const [x, y] = place(size.w, size.h);
      this.sprites.drawPain(ctx, frame, x, y, rgb, Math.trunc(255 * Math.max(strength, PAIN_MIN_SHADE)));
    };
    mark(0, front, (w, h) => [cx - Math.trunc(w / 2), cy - h * 3]);
    mark(1, right, (w, h) => [cx + w * 2, cy - Math.trunc(h / 2)]);
    mark(2, rear, (w, h) => [cx - Math.trunc(w / 2), cy + h * 2]);
    mark(3, left, (w, h) => [cx - w * 3, cy - Math.trunc(h / 2)]);
  }
  private painSides = new WeakMap<object, ReturnType<typeof damageSides>>();

  /** The game's hint line ("Press DUCK for Spectator Menu"): green, letter by letter, at 0.7 of the height. */
  private drawHint(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number): void {
    const hints = tl.hints;
    if (!hints?.length) return;
    const text = (token: string, args: readonly string[]) => formatTextMessage([token, ...args], (t) => this.localize(t));
    const st = hintAt(hints, time, (h) => text(h.token, h.args).length, HINT_LETTER_TIME, HINT_HOLD, HINT_HOLD_SPEC_DUCK, HINT_FADE_OUT);
    if (!st) return;
    const full = text(st.hint.token, st.hint.args);
    const tall = fontTall(CREDITS_FONT_TALL, this.lines);
    const em = tall / TREBUCHET_CELL;
    ctx.font = `bold ${em.toFixed(2)}px "Trebuchet MS", Verdana, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const lines = full.split('\n');
    let shown = st.letters;
    let y = Math.trunc(H * HINT_Y);
    ctx.fillStyle = rgbCss([HINT_RGBA[0], HINT_RGBA[1], HINT_RGBA[2]], (HINT_RGBA[3] / 255) * st.alpha);
    for (const line of lines) {
      const x = Math.trunc((W - ctx.measureText(line).width) / 2);
      if (shown > 0) ctx.fillText(line.slice(0, shown), x, y + em * TREBUCHET_ASCENT);
      shown -= line.length + 1;
      y += tall;
    }
  }

  // ------------------------------------------------------------------ scoreboard

  /**
   * The game's scoreboard (CCSClientScoreBoardDialog): the server's name, the columns HP, Money,
   * Score, Deaths and Latency, the two teams and the spectators. Sizes are in the panel's own
   * units of 1/480 of the height, measured on the game's picture; the row height follows the
   * number of players as in the game. The panel is in the middle of the screen (70 units from
   * the top of a 480 unit screen).
   */
  private drawScoreboard(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, time: number, watched: number): void {
    const U = this.lines / 480;
    const pw = 520 * U, ph = 340 * U;
    const px = Math.round(W / 2 - 260 * U), py = Math.round((H - ph) / 2);
    const one = Math.max(1, Math.round(U));
    ctx.save();
    // ListBG 0 0 0 128, a rounded frame in the scheme's dim orange
    this.roundRect(ctx, px, py, pw, ph, 4 * U);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fill();
    this.roundRect(ctx, px + one / 2, py + one / 2, pw - one, ph - one, 4 * U);
    ctx.strokeStyle = 'rgba(188, 112, 0, 0.3)';
    ctx.lineWidth = one;
    ctx.stroke();
    this.roundRect(ctx, px, py, pw, ph, 4 * U);
    ctx.clip();

    const font = this.schemeFont(true);
    const tall = font.tall;
    ctx.textBaseline = 'alphabetic';
    /** text with its cell's top at `top` */
    const text = (t: string, x: number, top: number, color: string, align: CanvasTextAlign) => {
      ctx.font = font.css;
      ctx.textAlign = align;
      ctx.fillStyle = color;
      ctx.fillText(t, x, top + font.em * VERDANA_ASCENT);
    };
    const colName = px + 30 * U, colStatus = px + 213.5 * U;
    const colHp = px + 310 * U, colMoney = px + 367 * U, colScore = px + 412 * U, colDeaths = px + 458 * U, colPing = px + 508 * U;
    const lineL = px + 2.5 * U, lineW = 513 * U;
    const str = (key: string, fallback: string) => this.strings.get(key) ?? fallback;

    // the server's name (the game keeps 31 letters of it) and the column titles
    const title = (tl.serverNameAt ? tl.serverNameAt(time) : tl.info.serverName) || tl.info.mapName;
    text(title.slice(0, 31), px + 5 * U, py + 2.5 * U, SCHEME_TEXT, 'left');
    const headTop = py + 4.5 * U;
    text(str('cstrike_health', 'HP'), colHp, headTop, SCHEME_TEXT, 'right');
    text(str('cstrike_account', 'Money'), colMoney, headTop, SCHEME_TEXT, 'right');
    text('Score', colScore, headTop, SCHEME_TEXT, 'right');
    text('Deaths', colDeaths, headTop, SCHEME_TEXT, 'right');
    text('Latency', colPing, headTop, SCHEME_TEXT, 'right');
    const headLine = headTop + tall + 0.5 * U;
    ctx.fillStyle = 'rgba(188, 112, 0, 0.3)';
    ctx.fillRect(lineL, headLine, lineW, one);

    const { frags, deaths } = scoreboardNumbers(tl, time);
    const score = teamScoresAt(tl, time);
    const snap = tl.sample(time);
    const rec = tl.info.recorderSlot;
    const recHud = rec ? tl.recorderHudAt(time) : null;
    const byTeam: Record<'T' | 'CT', PlayerState[]> = { T: [], CT: [] };
    for (const p of snap.players) {
      const team = tl.teamAt(p.slot, time);
      if (team === 'T' || team === 'CT') byTeam[team].push(p);
    }
    // everybody else on the server: spectators, the HLTV proxy
    const watchers = tl.spectatorNamesAt ? tl.spectatorNamesAt(time) : [];
    const ping = (slot: number) => (tl.pingAt ? tl.pingAt(slot, time) : null);
    const meanPing = (list: PlayerState[]): number | null => {
      let sum = 0, n = 0;
      for (const p of list) { const v = ping(p.slot); if (v !== null) { sum += v; n++; } }
      return n ? Math.trunc(sum / n) : null;
    };
    const rowH = scoreboardRowHeight(byTeam.T.length + byTeam.CT.length + watchers.length) * U;
    // A section: its title 5.5 units below the rows above, a line under the title, then the rows.
    let top = headLine + 1.5 * U;
    const section = (titleText: string, color: string, lineColor: string, teamScore: string, latency: string): number => {
      const textTop = top + 5.5 * U;
      text(titleText, colName, textTop, color, 'left');
      if (teamScore) text(teamScore, colScore, textTop, color, 'right');
      if (latency) text(latency, colPing, textTop, color, 'right');
      const line = textTop + tall + 0.25 * U;
      ctx.fillStyle = lineColor;
      ctx.fillRect(lineL, line, lineW, one);
      return line + 1.25 * U;
    };
    const sections: ('T' | 'CT')[] = ['T', 'CT'];
    for (const team of sections) {
      const list = byTeam[team].sort((x, y) => (frags.get(y.slot) ?? 0) - (frags.get(x.slot) ?? 0) || (deaths.get(x.slot) ?? 0) - (deaths.get(y.slot) ?? 0));
      const rgb = TEAM_RGB[team];
      const color = rgbCss(rgb);
      const teamName = this.localize(team === 'CT' ? '#Cstrike_ScoreBoard_CT' : '#Cstrike_ScoreBoard_Ter');
      const fmt = str(list.length === 1 ? 'cstrike_scoreboard_player' : 'cstrike_scoreboard_players', '%s1    -   %s2 players');
      // the game puts each team's mean latency in the other team's title line
      const other = meanPing(byTeam[team === 'T' ? 'CT' : 'T']);
      let y = section(fmt.replace('%s1', teamName).replace('%s2', String(list.length)), color, rgbCss(rgb, 0.6), String(score[team]), other === null ? '' : String(other));
      for (const p of list) {
        const rowTop = y + (rowH - tall) / 2;
        if (p.slot === watched) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';   // SelectionBG2 255 255 255 25
          ctx.fillRect(px + 1.5 * U, y + U, 515.5 * U, rowH - U);
        }
        text(tl.nameAt(p.slot, time), colName, rowTop, color, 'left');
        // the server tells who is dead and, to team mates, who carries the bomb or a defuse kit
        let status = '';
        if (!p.alive) status = str('cstrike_dead', 'Dead');
        else if (p.hasBomb) status = str('cstrike_bomb', 'Bomb');
        else if (p.hasDefuser) status = str('cstrike_defuse_kit', 'D. Kit');
        if (status) text(status, colStatus, rowTop, color, 'left');
        const info = tl.scoreboardInfoAt ? tl.scoreboardInfoAt(p.slot, time) : { health: null, money: null };
        let health = info.health, money = info.money;
        if (p.slot === rec && recHud) { health = health ?? recHud.health; money = money ?? recHud.money; }
        if (p.alive && health !== null && health > 0) text(String(health), colHp, rowTop, color, 'right');
        if (money !== null) text(`$${money}`, colMoney, rowTop, color, 'right');
        text(String(frags.get(p.slot) ?? 0), colScore, rowTop, color, 'right');
        text(String(deaths.get(p.slot) ?? 0), colDeaths, rowTop, color, 'right');
        const lat = ping(p.slot);
        if (lat !== null) text(String(lat), colPing, rowTop, color, 'right');
        y += rowH;
      }
      top = y;
    }
    if (watchers.length) {
      let y = section(str('cstrike_titlestxt_spectators', 'Spectators'), SCHEME_TEXT, 'rgba(188, 112, 0, 0.3)', '', '');
      const color = rgbCss(TEAM_RGB.SPEC);
      for (const name of watchers) {
        text(name, colName, y + (rowH - tall) / 2, color, 'left');
        y += rowH;
      }
    }
    ctx.restore();
  }

  private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ------------------------------------------------------------------ spectator panel

  /**
   * The game's spectator panel while the recorder is dead: black bars top and bottom, at the top
   * right the team scores, the recorder's money and the round clock, at the bottom the name line.
   * Label places are those of cstrike/resource/UI/Spectator.res, the score labels as measured on
   * the game's picture (the game moves them when it lays the panel out).
   */
  private drawSpectatorBars(ctx: CanvasRenderingContext2D, W: number, H: number, tl: DemoTimeline, idx: TlIndex, time: number, watched: number): void {
    const s = this.lines / 480;
    const u = (n: number) => Math.round(n * s);
    const bar = u(SPEC_BAR);
    ctx.fillStyle = `rgba(0, 0, 0, ${SPEC_BAR_ALPHA.toFixed(3)})`;
    ctx.fillRect(0, 0, W, bar);
    ctx.fillRect(0, H - bar, W, bar);
    const font = this.schemeFont(true);
    /** text with its middle at height `mid` */
    const text = (t: string, x: number, mid: number, color: string, align: CanvasTextAlign) => {
      ctx.font = font.css;
      ctx.textAlign = align;
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = color;
      ctx.fillText(t, x, mid - font.tall / 2 + font.em * VERDANA_ASCENT);
    };
    // top right: team scores, divider, money over the round clock
    const score = teamScoresAt(tl, time);
    const ctLabel = this.strings.get('cstrike_spec_ct_score') ?? 'Counter-Terrorists :';
    const tLabel = this.strings.get('cstrike_spec_ter_score') ?? 'Terrorists :';
    const row1 = 19.5 * s, row2 = 31.5 * s;
    text(ctLabel, W - 84 * s, row1, SCHEME_TEXT, 'right');
    text(String(score.CT), W - 79 * s, row1, SCHEME_TEXT, 'left');
    text(tLabel, W - 84 * s, row2, SCHEME_TEXT, 'right');
    text(String(score.T), W - 79 * s, row2, SCHEME_TEXT, 'left');
    ctx.fillStyle = 'rgba(188, 112, 0, 0.5)';
    ctx.fillRect(W - u(64), u(12), Math.max(1, u(1)), u(30));
    const own = watched > 0 && watched === tl.info.recorderSlot;
    const hud = own ? tl.recorderHudAt(time) : null;
    if (hud) text(`$${hud.money}`, W - 55 * s, row1, SCHEME_TEXT, 'left');
    const timer = this.images.timer;
    if (timer) {
      const prev = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(timer, W - u(56), u(26), u(12), u(12));
      ctx.imageSmoothingEnabled = prev;
    }
    const clock = tl.roundClockAt(time);
    // CCSSpectatorGUI::UpdateTimer: minutes and two digits of seconds, nothing once the bomb is planted
    if (clock.phase !== 'none' && clock.phase !== 'bomb') {
      const t = Math.max(0, Math.floor(clock.secondsLeft));
      text(`${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`, W - 41.5 * s, row2, SCHEME_TEXT, 'left');
    }
    // bottom: the name line, 26 units above the lower edge (454 of 480)
    if (watched <= 0) return;
    const mid = H - 26 * s;
    if (!own || !tl.spectatorUpdates) {
      // another player's view, or a demo without the reports: name and health when known
      const team = tl.teamAt(watched, time);
      const health = tl.healthAt(watched, time);
      const p = tl.playerAt(watched, time);
      let label = tl.nameAt(watched, time);
      if (health !== null && health > 0 && p?.alive) label += ` (${health})`;
      text(label, W / 2, mid, rgbCss(TEAM_RGB[team] ?? TEAM_RGB.NONE), 'center');
      return;
    }
    const label = spectatorLabelAt(tl.spectatorUpdates, idx.recorderDeaths, watched, time);
    if (!label) return;
    const name = tl.nameAt(label.slot, time);
    if (!name) return;
    const fmt = this.strings.get('spec_playeritem_team') ?? '%s1 (%s2)';
    const line = label.health > 0 ? fmt.replace('%s1', name).replace('%s2', String(label.health)) : name;
    text(line, W / 2, mid, label.plain ? SCHEME_TEXT : rgbCss(TEAM_RGB[tl.teamAt(label.slot, time)] ?? TEAM_RGB.NONE), 'center');
  }
}

// Kill feed spacing in game pixels, measured on a real CS 1.6 frame (1280x960):
// gap killer name -> weapon icon, icon -> victim name, and the margin right of the victim name.
const KF_ICON_GAP_L = 10;
const KF_ICON_GAP_R = 10;
const KF_RIGHT = 25;
