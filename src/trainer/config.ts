// Tuning for the Trainer. Change the numbers here; nothing else hard-codes them. Every value says
// where it comes from: the game's code (ReGameDLL_CS, the open copy of the CS 1.6 server), the
// kill-zone.net site's own published definitions (the hover text of its stats), a measurement on
// real demos (data/trainer-audit-2026-12-18 and the Phase 1 hitbox measurement), or a starting
// point to be tuned on reviewed findings.

// ------------------------------------------------------------------ weapons

/** Horizontal speed (units/s) at or under which a gun's first bullet gets its standing spread.
 *  ReGameDLL_CS dlls/wpn_shared/wpn_*.cpp, the speed branch of each gun's Fire():
 *  rifles and M249 `velocity.Length2D() > 140`, Scout and P90 `> 170`, AWP `> 10` (and `> 140`),
 *  pistols, SG550 and G3SG1 `> 0`. SMGs (MP5, TMP, MAC-10, UMP45) only check the air; shotguns
 *  have a fixed cone: left out (null). The site uses the same limits. */
export const ACCURATE_SPEED: Record<string, number | null> = {
  ak47: 140, m4a1: 140, famas: 140, galil: 140, aug: 140, sg552: 140, m249: 140,
  scout: 170, p90: 170, awp: 10,
  deagle: 0, glock18: 0, usp: 0, p228: 0, fiveseven: 0, elite: 0, sg550: 0, g3sg1: 0,
  mp5navy: null, tmp: null, mac10: null, ump45: null, m3: null, xm1014: null,
};

/** Speed errors: HLTV positions against the player's own recording of the same match (nuke,
 *  2026-12-12) differ by 2.8 u/s at the median and 36 u/s at the 90th percentile. A first bullet
 *  over the limit by less than this is reported as estimated, not measured. */
export const SPEED_ERROR_HLTV = 36;
export const SPEED_ERROR_OWN = 5;
/** Pistols, SG550 and G3SG1 lose accuracy at any speed above 0. In an HLTV demo speeds under this
 *  can be the demo's own error, so they are not flagged (Phase 0 note). */
export const ZERO_LIMIT_MIN_SPEED_HLTV = 40;
export const ZERO_LIMIT_MIN_SPEED_OWN = 10;

/** Run speed with each weapon in hand (ReGameDLL_CS weapons.h *_MAX_SPEED). */
export const MAX_SPEED: Record<string, number> = {
  usp: 250, glock18: 250, deagle: 250, p228: 250, elite: 250, fiveseven: 250, mac10: 250, tmp: 250,
  mp5navy: 250, ump45: 250, p90: 245, m3: 230, xm1014: 240, ak47: 221, m4a1: 230, sg552: 235,
  aug: 240, galil: 240, famas: 240, scout: 260, awp: 210, g3sg1: 210, sg550: 210, m249: 220,
  knife: 250, flashbang: 250, hegrenade: 250, smokegrenade: 250, c4: 250,
};

/** Seconds a reload takes (ReGameDLL_CS weapons.h *_RELOAD_TIME). Shotguns load shell by shell. */
export const RELOAD_TIME: Record<string, number> = {
  usp: 2.7, glock18: 2.2, deagle: 2.2, p228: 2.7, elite: 4.5, fiveseven: 2.7, mac10: 3.15, tmp: 2.12,
  mp5navy: 2.63, ump45: 3.5, p90: 3.4, ak47: 2.45, m4a1: 3.05, sg552: 3.0, aug: 3.3, galil: 2.45,
  famas: 3.3, scout: 2.0, awp: 2.5, g3sg1: 3.5, sg550: 3.35, m249: 4.7,
};
/** Shotguns: seconds to start the reload and per shell (CS 1.6 m3 / xm1014 reload: 0.55 start, 0.45 a shell). */
export const SHOTGUN_RELOAD_START = 0.55;
export const SHOTGUN_RELOAD_SHELL = 0.45;

/** Rounds in a full clip (the game's weapon info, the HUD's clip after a reload). */
export const CLIP_SIZE: Record<string, number> = {
  usp: 12, glock18: 20, deagle: 7, p228: 13, elite: 30, fiveseven: 20, mac10: 30, tmp: 30, mp5navy: 30,
  ump45: 25, p90: 50, m3: 8, xm1014: 7, ak47: 30, m4a1: 30, sg552: 30, aug: 30, galil: 35, famas: 25,
  scout: 10, awp: 10, g3sg1: 20, sg550: 30, m249: 100,
};

/** Buy prices in dollars (the CS 1.6 buy menu). */
export const PRICE: Record<string, number> = {
  usp: 500, glock18: 400, deagle: 650, p228: 600, elite: 800, fiveseven: 750, mac10: 1400, tmp: 1250,
  mp5navy: 1500, ump45: 1700, p90: 2350, m3: 1700, xm1014: 3000, ak47: 2500, m4a1: 3100, sg552: 3500,
  aug: 3500, galil: 2000, famas: 2250, scout: 2750, awp: 4750, g3sg1: 5000, sg550: 4200, m249: 5750,
  flashbang: 200, hegrenade: 300, smokegrenade: 300, kevlar: 650, assaultsuit: 1000, defuser: 200,
};

/** Automatic rifles, for long sprays (the site's rifle list). */
export const RIFLES = ['ak47', 'm4a1', 'famas', 'galil', 'aug', 'sg552'];
export const SNIPERS = ['awp', 'scout', 'g3sg1', 'sg550'];
export const PISTOLS = ['usp', 'glock18', 'deagle', 'p228', 'elite', 'fiveseven'];
export const SHOTGUNS = ['m3', 'xm1014'];
export const GRENADES = ['flashbang', 'hegrenade', 'smokegrenade'];
/** Not guns: never a shot that can be inaccurate. */
export const NOT_GUNS = ['knife', 'c4', ...GRENADES];

// ------------------------------------------------------------------ bodies and sight

/** Head and chest hitbox centres above the player origin and ahead of it along the view yaw,
 *  measured on 13,000 frames of the inferno match of 2026-12-10 through the player models' own
 *  hitboxes (group 1 head, group 2 chest; medians). Ducked heads sit higher above the origin
 *  because the ducked origin is 18 units lower. */
export const HEAD_UP = 19.9;
export const HEAD_AHEAD = 5.9;
export const HEAD_UP_DUCKED = 24.4;
export const HEAD_AHEAD_DUCKED = 3.4;
export const CHEST_UP = 11.4;
export const CHEST_AHEAD = 1.9;
export const CHEST_UP_DUCKED = 16.5;
export const CHEST_AHEAD_DUCKED = -2.3;

/** The game's view: 90 degrees across at 4:3, so 45 to each side and about 37 up and down. A player
 *  counts as in view inside these (the site uses the same cone for "came into view"). */
export const VIEW_HALF_WIDTH = 45;
export const VIEW_HALF_HEIGHT = 37;
/** A line of sight blocked by this many units of dense smoke is not seen (the highlight
 *  detector's through-smoke limit, src/highlights/detect.ts). */
export const SMOKE_BLOCKS = 32;
/** Blind: a flash fade above this opacity (0..1) hides the screen. */
export const BLIND_ALPHA = 0.7;

/** Sight is sampled this often (seconds) while a round is live. HLTV demos have 31 to 98 frames a
 *  second (Phase 0), so 0.03 s is about a frame. */
export const SIGHT_STEP = 0.03;
/** An enemy must be out of view this long before seeing him again counts as a new spot. The site
 *  uses 1 s (Phase 0). */
export const SPOT_GAP = 1;

// ------------------------------------------------------------------ shots

/** Shots of an automatic weapon this close together are one spray (the site: "fired within 0.13 s
 *  of the previous bullet"). */
export const SPRAY_GAP = 0.13;
/** Without the punch angle (shots known only from the animation), a gap this long means the recoil
 *  had reset and the next shot is a first bullet (Phase 0). */
export const FIRST_BULLET_GAP = 0.5;
/** A shot event and a shoot animation this close in time are the same shot. */
export const ANIM_SHOT_MATCH = 0.1;
/** The shot was aimed at an enemy when the line passes within this many degrees of the head or
 *  chest (Phase 0 used 4 for the site's "first shot aimed at them"). */
export const AIMED_AT = 4;
/** An enemy closer than this is point-blank: moving and jumping shots are not counted. */
export const POINT_BLANK = 250;

// ------------------------------------------------------------------ cost and severity

/** A mistake led to the player's death when he died this soon after it (the spec: "within a few
 *  seconds"). */
export const DEATH_LINK = 3;
/** A death cost the round when the team lost it and, right before the death, had at least as many
 *  players alive as the enemy. */
export const ROUND_COST_NEEDS_EVEN = true;

// ------------------------------------------------------------------ aim and movement rules

/** late-stop: the first bullet came while slowing down. Slowing = speed this much lower (share of
 *  the speed) than in the 0.3 s before. The site's "stopped before first shot" looks back 0.3 s. */
export const LATE_STOP_LOOKBACK = 0.3;
export const LATE_STOP_DROP = 0.25;
/** crosshair-off: angle from the crosshair to the enemy's head when he came into view. The site's
 *  share counts within 5 degrees; starting points to be tuned. */
export const CROSSHAIR_OFF_TOTAL = 10;
export const CROSSHAIR_OFF_HEIGHT = 5;
/** Close up an enemy fills more of the view, so the limits also allow this many units beside and
 *  above or below his head at his distance (100: about three body widths; 24: head to chest). At
 *  200 units that is 27 and 7 degrees; the degree limits above take over past about 570 units
 *  (total) and 270 units (height). */
export const CROSSHAIR_OFF_UNITS = 100;
export const CROSSHAIR_OFF_HEIGHT_UNITS = 24;
/** An enemy who comes into view more than this far to the side came from a direction the player
 *  was not watching: that is about which angle to hold, not where the crosshair sat, so only the
 *  height error is judged then (starting point, from the match 1 review of 2026-12-18). */
export const CROSSHAIR_SIDE_MAX = 20;
/** long-spray: bullets in one spray of an automatic rifle at an enemy at least this far away
 *  (starting points: past about 8 bullets the AK and M4 recoil leaves the head at 1000 units). */
export const LONG_SPRAY_BULLETS = 8;
export const LONG_SPRAY_RANGE = 1000;
/** slow-reaction: from the enemy coming into view to the player's first shot aimed at him. The
 *  site's average is about 330 ms (player page, Phase 0); starting point. Only counted up to the
 *  window the site uses. */
export const SLOW_REACTION = 0.5;
export const REACTION_WINDOW = 1;
/** shot-in-air uses the jump shot check of the highlight detector (gait jump animation, height
 *  bend, no ground under the hull): src/highlights/detect.ts isJumpShot. */
/** crosshair-off and slow-reaction count a spot only when it led to a fight: the player fired
 *  within REACTION_WINDOW, or that enemy hurt or killed him within this many seconds. */
export const FIGHT_WINDOW = 3;

// ------------------------------------------------------------------ deaths and duels

/** multi-peek: this many enemies had a line to the player in the last second before he died. */
export const MULTI_PEEK_ENEMIES = 2;
export const MULTI_PEEK_WINDOW = 1;
/** multi-peek is not counted in a last-seconds rush: round clock or bomb clock under this. */
export const LAST_SECONDS = 10;
/** repeek-hurt: health at or under this after the first exchange, peeked the same enemy again
 *  within REPEEK_WINDOW seconds. */
export const REPEEK_HEALTH = 50;
export const REPEEK_WINDOW = 6;
/** lost-advantage: seen first by at least this many seconds, or this much more health. */
export const ADVANTAGE_FIRST_SEEN = 0.3;
export const ADVANTAGE_HEALTH = 40;
/** lost-advantage: the enemy counts as blind only when his screen was this white (0..1) when the
 *  player saw him and 0.3 s later. The flash is worked out, not read from the demo. */
export const BLIND_EDGE = 0.9;
/** dry-peek: died this soon after coming into the view of an enemy who was holding still. */
export const DRY_PEEK_DEATH = 2;
export const HOLDING_SPEED = 30;
/** dry-peek: a flash or smoke by the player or a teammate this soon before counts as utility. */
export const DRY_PEEK_UTILITY = 3;
/** dry-peek: the enemy's crosshair was this close (degrees) to the player's head or chest as he
 *  came into view: he was holding that angle (starting point). */
export const HOLD_AIM = 15;
/** multi-peek and dry-peek: the player was moving into the fight when his speed in the second
 *  before was above this (starting point; footsteps stop at 150, the site's walk line). */
export const PEEK_SPEED = 100;
/** multi-peek: a line counts as opened by the player when, from where the enemy stood, the player
 *  was out of sight this many seconds earlier (starting point). */
export const PEEK_LOOKBACK = 0.4;
/** repeek-hurt: the player had broken the line to the enemy and moved at least this far back
 *  into it, rather than the enemy walking into him. */
export const REPEEK_MOVED = 32;

// ------------------------------------------------------------------ teamplay

/** A death is traded when a teammate kills the killer within this many seconds (the site:
 *  "killed your killer within 5 s"). */
export const TRADE_WINDOW = 5;
/** missed-trade: the teammate died this close to the player (the site: "within 600 units"). */
export const TRADE_DISTANCE = 600;
/** untraded-death: farther than this from every living teammate means the player had left the
 *  group (starting point: about twice the trade distance). */
export const GROUP_DISTANCE = 1200;
/** stacked (CT side): this many CTs including the player within STACK_RADIUS of one bomb site for
 *  STACK_TIME seconds in the first STACK_EARLY seconds after freeze time, bomb not seen. */
export const STACK_COUNT = 4;
export const STACK_RADIUS = 800;
export const STACK_TIME = 10;
export const STACK_EARLY = 45;
/** late-rotate (CT side): after the bomb plant message, the player started moving toward the bomb
 *  this many seconds late while at least ROTATE_FAR units away. Estimated. */
export const LATE_ROTATE = 5;
export const ROTATE_FAR = 1500;
/** Bomb timer (mp_c4timer, 35 on kill-zone servers and the game's default) and defuse times. */
export const C4_TIMER = 35;
export const DEFUSE_TIME = 10;
export const DEFUSE_TIME_KIT = 5;

// ------------------------------------------------------------------ utility and economy

/** team-flash: teammates blind (above BLIND_ALPHA) this many seconds in total from one flash. */
export const TEAM_FLASH_SECONDS = 1;
/** wasted-flash: no enemy blind this long. */
export const FLASH_USEFUL_SECONDS = 1;
/** he-no-damage: a match habit when at least this many HE grenades were thrown and at least this
 *  share did no damage to an enemy. */
export const HE_MIN_THROWN = 3;
export const HE_NO_DAMAGE_SHARE = 0.6;
/** Equipment value at freeze end: eco under 1500, force from 1500 to under 3500, full from 3500
 *  (the site's own buckets). */
export const ECO_BELOW = 1500;
export const FULL_FROM = 3500;
/** bad-buy: a force or full buy while the team's median equipment was eco (and the player could
 *  not afford a full buy next round), or an eco while the team bought full and the player had the
 *  money (starting points). */
export const MONEY_FOR_FULL = 4000;
/** lost-save: died with a weapon worth at least this when the round was lost (enemies alive at
 *  least SAVE_ODDS more than his team, or no time to defuse). */
export const SAVE_WEAPON_VALUE = 2500;
export const SAVE_ODDS = 2;
/** lost-save: and his team down to this many players or fewer (3 against 5 is still played). */
export const SAVE_MAX_ALIVE = 2;
/** he-no-damage: an enemy hurt this soon after an HE went off, within its damage radius, was hurt
 *  by it. The game's HE does 100 damage over a radius of 3.5 times that (ReGameDLL_CS
 *  CGrenade::Explode, flRadius = flDamage * 3.5). */
export const HE_DAMAGE_RADIUS = 350;
export const HE_DAMAGE_DELAY = 0.15;
/** Buying: money spent from the round start until this long after freeze time counts as the buy
 *  (the bulk of buys; kill rewards later in the round only add money). */
export const BUY_WINDOW = 20;
/** lost-save: the round counts as lost for the player once it has been so for this long while he
 *  was alive (time to see it and decide). */
export const SAVE_DECIDE = 2;

// ------------------------------------------------------------------ practice plan

/** How much one finding weighs when habits are ranked (cost times how often): a lost round counts
 *  three, the player's death two, a lost fight one, and a mistake with no cost seen half. A starting
 *  point: a round is worth more than one life, a life more than a fight. */
export const PRACTICE_WEIGHT = { round: 3, death: 2, fight: 1, none: 0.5 } as const;
/** Drills in the practice plan. */
export const PRACTICE_DRILLS = 3;
/** The player's own moments shown on a drill card. */
export const PRACTICE_MOMENTS = 3;
