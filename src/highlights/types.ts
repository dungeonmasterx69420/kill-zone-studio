// Clips and the movie: the data the Clips and Edit screens work on, and the job the render engine
// (src/clips/) turns into frames and MP4 files.
//
// A highlight is a clip found in the demo (or marked by hand) with a rough cut: its start and
// end. The movie is the list of items on the Edit screen's timeline; each item is a continuous
// demo range of one clip with its own effects. Everything is stored as data only, nothing is
// baked into anything until export. Every time in this file is a DEMO time (seconds, the same
// clock as DemoTimeline) unless the name says otherwise.
import type { Vec3 } from '../contract/types.ts';

// ---------------------------------------------------------------- highlights

/** How a highlight was found. */
export type HighlightKind = 'multi' | 'clutch' | 'special' | 'manual';

/** Why a single kill counts as special (see SPECIAL_KILLS in ./config.ts). */
export type KillTag = 'headshot' | 'wallbang' | 'noscope' | 'smoke' | 'jump';

export interface HighlightKill {
  time: number;
  victim: number;
  weapon: string;
  headshot: boolean;
  /** Special-kill tags this kill has (empty for a plain kill). */
  tags: KillTag[];
}

export interface Highlight {
  /** Stable id. Automatic: "auto:<slot>:<round>:<kind>:<first kill time, 2 decimals>". Manual: "manual:<random>". */
  id: string;
  kind: HighlightKind;
  /** Badges in display order, e.g. ["3K"], ["1v3 clutch", "3K"], ["Headshot"], ["Wallbang", "Noscope"], ["Manual"]. */
  badges: string[];
  /** The player the highlight is about (first person by default). */
  slot: number;
  playerName: string;
  /** RoundInfo.number and RoundInfo.liveNumber of the round it is in (0 when outside any round). */
  round: number;
  liveRound: number;
  /** The player's kills inside the highlight, in time order. */
  kills: HighlightKill[];
  /** Detected range with the padding (manual: the marked range). "Reset trim" goes back to it. */
  autoStart: number;
  autoEnd: number;
  /** The rough cut: the range the clip has now; may go past autoStart / autoEnd. */
  start: number;
  end: number;
  /** 0..1 share of [autoStart, autoEnd] in which the player is in the demo (client recordings miss players). */
  coverage: number;
}

// ---------------------------------------------------------------- effects

export type EffectType = HighlightEffect['type'];
export type XrayLook = 'flash' | 'steady';
export type CameraMode = 'pov' | 'victim' | 'path' | 'orbit' | 'follow';

/**
 * The settings of an orbit or a follow camera (src/clips/moves.ts). A setting that is missing has
 * its default (MOVE_DEFAULTS there).
 */
export interface CameraMove {
  /** Units from the player's head to the camera, measured along the ground. */
  distance?: number;
  /** Units the camera is above the player's head (under it when negative). */
  height?: number;
  /** Orbit: where on the circle the camera starts, in degrees from behind the player as the
   *  player faces when the effect starts (90 = at the player's right, 180 = in front). */
  startAngle?: number;
  /** Orbit: degrees the camera turns round the player over the span; positive is
   *  counter-clockwise seen from above, negative clockwise. */
  turn?: number;
}

/** One key of a camera path: where the camera is at a demo time. */
export interface CameraKey {
  /** "ck-<random>", unique inside its effect. */
  id: string;
  time: number;
  origin: Vec3;
  /** GoldSrc angles [pitch, yaw, roll] in degrees. */
  angles: Vec3;
  /** CS field of view at 4:3 (90 = normal, less = zoomed in). */
  fov: number;
}

/** One key of a field of view effect: the first person view's field of view at a demo time. */
export interface FovKey {
  /** "fk-<random>", unique inside its effect. */
  id: string;
  time: number;
  /** CS field of view at 4:3 (90 = normal, less = zoomed in). */
  fov: number;
}

/**
 * One key of a focus effect: what is sharp at a demo time, and how much the rest blurs. With
 * `slot` set the focus is on that player's head and follows it; without, it sits `distance` units
 * in front of the camera.
 */
export interface FocusKey {
  /** "ok-<random>", unique inside its effect. */
  id: string;
  time: number;
  /** The player in focus; 0 = no player, the focus is at `distance`. */
  slot: number;
  /** Units from the camera to what is in focus. Used without a player, and where the demo knows
   *  nothing of the player. */
  distance: number;
  /** 0..1 how much things nearer and farther than the focus blur (0 = everything sharp). */
  strength: number;
}

/**
 * An effect of a movie item over the demo span [start, end]. Where two effects of the same type
 * overlap, the one later in the list wins. Speed is not an effect: an item has one speed line.
 *
 * A camera path or a field of view effect with two or more keys spans from its first key to its
 * last, and start / end follow the keys. With one key it holds that key's value over the span it
 * was given. A focus effect keeps the span it was given whatever its keys: it holds its first key
 * from the start and its last key to the end.
 */
export type HighlightEffect = { id: string; start: number; end: number } & (
  /** See players through walls. strength 0..1; flash pops in bright and fades, steady stays on. */
  | { type: 'xray'; strength: number; look: XrayLook }
  /** Field of view of the first person view (the 3D picture, not the HUD), eased from key to key
   *  and 90 outside the span. It multiplies with a scope's own zoom. A path camera has its field
   *  of view in its own keys, so this does nothing while one is on. */
  | { type: 'fov'; keys: FovKey[] }
  /** Show (true) or hide (false) parts of the HUD during the span. hud = health, armour, money,
   *  ammo, timer; killFeed = kill messages top right; crosshair = crosshair and scope overlay. */
  | { type: 'hud'; hud: boolean; killFeed: boolean; crosshair: boolean }
  /** Camera during the span. pov: first person of `slot`; victim: first person of `slot`, a player
   *  the clip's player killed; path: a camera that flies through `keys` (see src/clips/campath.ts),
   *  a still camera when there is one key; orbit: a camera that circles `slot`; follow: a camera
   *  behind `slot` (both set by `move`, see src/clips/moves.ts). */
  | { type: 'camera'; mode: CameraMode; slot: number; keys?: CameraKey[]; move?: CameraMove }
  /** Motion blur: every frame of the video is the average of moments of the demo spread over the
   *  time the shutter is open. shutter 0..1 is the share of the frame time it is open (0.5 = the
   *  180 degree shutter of a film camera, 1 = the whole frame). The HUD is not blurred. */
  | { type: 'blur'; shutter: number }
  /** Depth of field: what is in focus stays sharp, things nearer and farther blur as through a
   *  lens. The focus is eased from key to key (see src/clips/focus.ts), on the first key before
   *  it and on the last after it; the weapon in hand stays sharp. */
  | { type: 'focus'; keys: FocusKey[] }
);

/** An effect that has keys. */
export type KeyedEffect = EffectOf<'fov'> | EffectOf<'focus'> | (EffectOf<'camera'> & { mode: 'path'; keys: CameraKey[] });

/** A key of any effect that has keys. */
export type EffectKey = CameraKey | FovKey | FocusKey;

export type EffectOf<T extends EffectType> = Extract<HighlightEffect, { type: T }>;

// ---------------------------------------------------------------- the speed line

/** One point of an item's speed line: the speed the item plays at, at a demo time. */
export interface SpeedPoint {
  /** "sp-<random>", unique inside its line. */
  id: string;
  time: number;
  /** Demo seconds per second of video: 0.1 .. 4, 1 = normal, less = slow motion. */
  speed: number;
  /** The handles: demo seconds over which the speed eases into the point (before it) and out of
   *  it (after it) on the way from and to its neighbours. 0 at both ends of a stretch makes the
   *  stretch a straight ramp. */
  easeIn: number;
  easeOut: number;
}

/**
 * The speed of a movie item over demo time: the line through its points (src/clips/speed.ts).
 * Before the first point the item plays at the first point's speed, after the last at the last
 * point's; no points is normal speed. Two points at the same time are a hard change.
 */
export interface SpeedLine {
  /** In time order. */
  points: SpeedPoint[];
  /** An edit of the line leaves the item as long on screen as it was: the speeds of the points
   *  that are not being edited make up for it (keepLength in ./speedline.ts). */
  keepLength: boolean;
}

// ---------------------------------------------------------------- the movie

/** Transitions between two items of the movie. */
export type StitchTransition = 'cut' | 'fade' | 'dip_black' | 'whip' | 'zoom' | 'glitch';

export const TRANSITION_ORDER: StitchTransition[] = ['cut', 'fade', 'dip_black', 'whip', 'zoom', 'glitch'];

export const TRANSITION_LABEL: Record<StitchTransition, string> = {
  cut: 'Hard cut',
  fade: 'Crossfade',
  dip_black: 'Fade to black',
  whip: 'Whip pan',
  zoom: 'Zoom punch',
  glitch: 'Glitch',
};

/** Output seconds each transition takes (both clips are on screen during it, except fade to black). */
export const TRANSITION_SECONDS: Record<StitchTransition, number> = {
  cut: 0,
  fade: 0.6,
  dip_black: 0.8,
  whip: 0.45,
  zoom: 0.5,
  glitch: 0.35,
};

/** One clip on the movie timeline: a continuous demo range of a highlight, with its effects.
 *  Splitting an item makes two; the same highlight may be on the timeline more than once. */
export interface MovieItem {
  /** "it-<random>" */
  id: string;
  /** The highlight it was cut from: whose first person, whose kills, whose name. */
  clipId: string;
  /** Demo range on screen; may go past the highlight's rough cut. */
  start: number;
  end: number;
  /** Effects, in demo time. The parts inside [start, end] show. */
  effects: HighlightEffect[];
  /** The speed line, in demo time (missing: normal speed). The part inside [start, end] plays. */
  speed?: SpeedLine;
  /** How the item comes in after the one before it (ignored for the first item). */
  transitionIn: StitchTransition;
}

/** A marker the user dropped on the timeline. It sits at a demo time of an item and moves with it. */
export interface MovieMarker {
  id: string;
  itemId: string;
  time: number;
}

/** The movie of a demo: the items in timeline order. A single clip is a movie with one item. */
export interface Movie {
  items: MovieItem[];
  markers: MovieMarker[];
}

/** The edit a clip takes with it while it is not on the timeline (edits made in 1.x, or the edits
 *  of an exported demo): the items it becomes when it is added to the movie. */
export type DraftItem = Pick<MovieItem, 'start' | 'end' | 'effects' | 'speed'>;

// ---------------------------------------------------------------- render job (input of src/clips/)

/** One continuous demo range on screen: a movie item, ready for the engine. */
export interface RenderClip {
  /** The movie item's id. */
  id: string;
  highlightId: string;
  /** Base camera: first person of this player; also whose HUD is drawn. */
  slot: number;
  demoStart: number;
  demoEnd: number;
  /** The player's kill times (all of the highlight's; the engine uses those inside the range). */
  killTimes: number[];
  /** The item's effects; the engine uses the parts inside [demoStart, demoEnd]. */
  effects: HighlightEffect[];
  /** The item's speed line (missing: normal speed). */
  speed?: SpeedLine;
  /** How this clip comes in after the one before it (ignored for the first clip). */
  transitionIn: { type: StitchTransition; duration: number };
}

/**
 * The HUD of a whole export, on top of what the clips' own HUD effects say: `edit` leaves the HUD
 * as edited, `feed` keeps only the kill feed and the crosshair (with the scope), `off` draws none.
 */
export type HudMode = 'edit' | 'feed' | 'off';

/** How much a vertical picture shows: the game's own height (the middle of what the player saw),
 *  or a wider angle (see VIEW_STEPS in src/clips/output.ts). */
export type VerticalView = 'game' | 'wide' | 'widest';

export interface RenderJob {
  /** Base of the output file name, e.g. "rook round 14 3K". */
  name: string;
  demoPath: string;
  clips: RenderClip[];
  /** `crf`: the quality step (18 = normal, lower = a higher bit rate; see videoBitrate in
   *  src/clips/mp4/codec.ts). `samples`: how many pictures of the demo each frame with motion blur
   *  or depth of field is averaged from (missing: BLUR_SAMPLES_DEFAULT in src/clips/blur.ts).
   *  `hud`: the HUD of the whole export (missing: as edited). `view`: the angle of a vertical
   *  picture (missing: the game's; nothing for a picture that is not taller than wide). */
  output: { width: number; height: number; fps: number; crf: number; samples?: number; hud?: HudMode; view?: VerticalView };
}

export const DEFAULT_OUTPUT: RenderJob['output'] = { width: 1920, height: 1080, fps: 60, crf: 18 };
