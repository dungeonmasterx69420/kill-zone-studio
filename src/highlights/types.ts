// Highlights: the data the Highlights editor works on, and the job the render engine
// (src/clips/) turns into frames and MP4 files.
//
// A highlight is stored as data only: which demo range, where it was cut, which pieces were
// deleted and which effects cover which demo span. Nothing is baked into anything until export.
// Every time in this file is a DEMO time (seconds, the same clock as DemoTimeline) unless the
// name says otherwise.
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
  /** Detected range with the padding (manual: the marked range). "Reset to raw" goes back to it. */
  autoStart: number;
  autoEnd: number;
  /** Current trimmed range; may go past autoStart / autoEnd. */
  start: number;
  end: number;
  /** Split points, sorted, strictly inside (start, end). */
  cuts: number[];
  /** Deleted pieces as demo ranges. A piece between two neighbouring boundaries of
   *  [start, ...cuts, end] is gone when its middle lies inside one of these ranges. */
  removed: [number, number][];
  /** Effects, all added by the user (none when the highlight is made). */
  effects: HighlightEffect[];
  /** 0..1 share of [autoStart, autoEnd] in which the player is in the demo (client recordings miss players). */
  coverage: number;
}

// ---------------------------------------------------------------- effects

export type EffectType = HighlightEffect['type'];
export type XrayLook = 'flash' | 'steady';
export type CameraMode = 'pov' | 'victim' | 'free';

/**
 * An effect over the demo span [start, end]. Where two effects of the same type overlap, the one
 * later in the list wins, except speed where the slowest wins.
 */
export type HighlightEffect = { id: string; start: number; end: number } & (
  /** See players through walls. strength 0..1; flash pops in bright and fades, steady stays on. */
  | { type: 'xray'; strength: number; look: XrayLook }
  /** Zoom the 3D picture (not the HUD) into the point (x, y) of the frame (0..1, 0.5 / 0.5 = centre,
   *  the crosshair) by `amount` (1.1 .. 4). ease = output seconds to zoom in at the start and out at the end. */
  | { type: 'zoom'; amount: number; x: number; y: number; ease: number }
  /** Play the span at `speed` (0.1 .. 4; < 1 = slow motion). ramp = demo seconds at each edge over
   *  which the speed eases from 1 to `speed` and back (0 = hard change). */
  | { type: 'speed'; speed: number; ramp: number }
  /** Show (true) or hide (false) parts of the HUD during the span. hud = health, armour, money,
   *  ammo, timer; killFeed = kill messages top right; crosshair = crosshair and scope overlay. */
  | { type: 'hud'; hud: boolean; killFeed: boolean; crosshair: boolean }
  /** Camera during the span. pov: first person of `slot`; victim: first person of `slot`, a player
   *  this highlight's player killed; free: a still camera at origin / angles (GoldSrc angles). */
  | { type: 'camera'; mode: CameraMode; slot: number; origin?: Vec3; angles?: Vec3 }
);

export type EffectOf<T extends EffectType> = Extract<HighlightEffect, { type: T }>;

// ---------------------------------------------------------------- stitching

/** Transitions between two highlights in a stitched video. */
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

/** A stitched video the user is putting together: highlight ids in order, and the transition
 *  between each pair (transitions.length = ids.length - 1). */
export interface Stitch {
  ids: string[];
  transitions: StitchTransition[];
}

// ---------------------------------------------------------------- render job (input of src/clips/)

/** One continuous demo range on screen. A highlight with cuts and deleted pieces becomes several
 *  of these, joined by hard cuts. */
export interface RenderClip {
  /** `${highlightId}#${piece index}` */
  id: string;
  highlightId: string;
  /** Base camera: first person of this player; also whose HUD is drawn. */
  slot: number;
  demoStart: number;
  demoEnd: number;
  /** The player's kill times (all of the highlight's; the engine uses those inside the range). */
  killTimes: number[];
  /** The highlight's effects; the engine uses the parts inside [demoStart, demoEnd]. */
  effects: HighlightEffect[];
  /** How this clip comes in after the one before it (ignored for the first clip). */
  transitionIn: { type: StitchTransition; duration: number };
}

export interface RenderJob {
  /** Base of the output file name, e.g. "rook round 14 3K". */
  name: string;
  demoPath: string;
  clips: RenderClip[];
  output: { width: number; height: number; fps: number; crf: number };
}

export const DEFAULT_OUTPUT: RenderJob['output'] = { width: 1920, height: 1080, fps: 60, crf: 18 };
