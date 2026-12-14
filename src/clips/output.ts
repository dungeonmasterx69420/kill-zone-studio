// What an export makes, as plain numbers: the sizes, frame rates and quality steps the Export
// screen offers, the HUD of a whole export, how much a vertical picture shows, which of the
// offered formats this PC's encoder can do, and reading saved settings safely.
// No DOM: runs in Node (the tests) and in the page.
import type { HudMode, RenderJob, VerticalView } from '../highlights/types.ts';
import { DEFAULT_OUTPUT } from '../highlights/types.ts';
import { BLUR_SAMPLES_CHOICES } from './blur.ts';

export type RenderOutput = RenderJob['output'];

// ---------------------------------------------------------------- sizes and frame rates

/** The shape of a picture: 16:9, 4:3, or 9:16 (taller than wide). */
export type OutputShape = 'wide' | 'classic' | 'vertical';

export interface OutputSize {
  width: number;
  height: number;
  shape: OutputShape;
  /** As the Size list shows it. */
  label: string;
}

export const OUTPUT_SIZES: readonly OutputSize[] = [
  { width: 1280, height: 720, shape: 'wide', label: '1280 x 720' },
  { width: 1920, height: 1080, shape: 'wide', label: '1920 x 1080' },
  { width: 2560, height: 1440, shape: 'wide', label: '2560 x 1440' },
  { width: 3840, height: 2160, shape: 'wide', label: '3840 x 2160 (4K)' },
  { width: 1440, height: 1080, shape: 'classic', label: '1440 x 1080 (4:3)' },
  { width: 2880, height: 2160, shape: 'classic', label: '2880 x 2160 (4:3)' },
  { width: 1080, height: 1920, shape: 'vertical', label: '1080 x 1920 (vertical)' },
  { width: 2160, height: 3840, shape: 'vertical', label: '2160 x 3840 (vertical)' },
];

export const OUTPUT_FPS: readonly number[] = [30, 60, 120, 240];

export function sizeOf(width: number, height: number): OutputSize | null {
  return OUTPUT_SIZES.find((s) => s.width === width && s.height === height) ?? null;
}

/** Taller than wide: the picture gets the vertical layout (its own view, the HUD of a tall screen). */
export function isVertical(o: { width: number; height: number }): boolean {
  return o.height > o.width;
}

// ---------------------------------------------------------------- quality

/**
 * The quality steps, as the `crf` number of a render job. 18 is what every export had before
 * there was a choice; each step down by 6 doubles the bit rate (videoBitrate in ./mp4/codec.ts).
 */
export const QUALITY_STEPS: readonly { crf: number; label: string }[] = [
  { crf: 18, label: 'Normal' },
  { crf: 12, label: 'High' },
  { crf: 6, label: 'Highest' },
];

/** The quality step nearest to a crf number. */
export function qualityStep(crf: unknown): number {
  if (typeof crf !== 'number' || !Number.isFinite(crf)) return DEFAULT_OUTPUT.crf;
  let best = QUALITY_STEPS[0].crf;
  for (const q of QUALITY_STEPS) if (Math.abs(q.crf - crf) < Math.abs(best - crf)) best = q.crf;
  return best;
}

// ---------------------------------------------------------------- the HUD of a whole export

export const HUD_MODES: readonly { id: HudMode; label: string }[] = [
  { id: 'edit', label: 'As edited' },
  { id: 'feed', label: 'Kill feed and crosshair only' },
  { id: 'off', label: 'Off' },
];

/** The three switches of the HUD (HudParts in ./plan.ts). */
interface Parts { status: boolean; killFeed: boolean; crosshair: boolean }

/**
 * What is left of a frame's HUD under the export's HUD rule. The rule only takes parts away: a
 * part the clip's own HUD effect hides stays hidden. `status` is everything that is not the kill
 * feed or the crosshair: the numbers, the clock, the radar, chat and radio lines, the centre
 * text, the scoreboard and the spectator panel all follow it.
 */
export function hudForMode<P extends Parts>(parts: P, mode: HudMode | undefined): P {
  if (mode === 'off') return { ...parts, status: false, killFeed: false, crosshair: false };
  if (mode === 'feed') return { ...parts, status: false };
  return parts;
}

// ---------------------------------------------------------------- the view of a vertical picture

/**
 * How much a vertical picture shows. The viewer keeps the game's vertical field of view whatever
 * the shape (verticalFov in src/core/goldsrc.ts), so a 9:16 picture is by itself the middle column
 * of what the player saw: as tall as the game's picture, 46 degrees across in place of the 90 of
 * a 4:3 screen. `widen` opens the angle (RenderOptions.widen): the tangent of the half angle is
 * multiplied by it, in both directions, so things keep their proportions and get smaller.
 *   wide   - 4/3: 59 degrees across, 90 top to bottom;
 *   widest - 16/9: 74 degrees across, which is what the game shows top to bottom, and 106 top to
 *            bottom, which is what a 16:9 game shows side to side. The whole circle of a sniper
 *            scope is in the picture at this step.
 * The weapon in hand is not widened (see src/render/viewer.ts).
 */
export const VIEW_STEPS: readonly { id: VerticalView; label: string; widen: number }[] = [
  { id: 'game', label: 'As in the game', widen: 1 },
  { id: 'wide', label: 'Wide', widen: 4 / 3 },
  { id: 'widest', label: 'Widest', widen: 16 / 9 },
];

/** The widening of an output's picture: 1 unless it is vertical and has a wider view picked. */
export function viewWiden(o: { width: number; height: number; view?: VerticalView }): number {
  if (!isVertical(o)) return 1;
  return VIEW_STEPS.find((v) => v.id === o.view)?.widen ?? 1;
}

/** Degrees the picture of a size spans from side to side at CS fov 90 (unscoped), for the labels. */
export function degreesAcross(width: number, height: number, widen = 1): number {
  // 90 at 4:3 is a half height of 3/4 at distance 1
  return (2 * Math.atan(0.75 * widen * (width / height)) * 180) / Math.PI;
}

// ---------------------------------------------------------------- what this PC's encoder can do

/** Whether the encoder takes a size at a frame rate: true, false, or missing while not yet known. */
export type EncoderSupport = ReadonlyMap<string, boolean>;

export function supportKey(width: number, height: number, fps: number): string {
  return `${width}x${height}@${fps}`;
}

/** Whether a format can be picked: anything the encoder has not refused (a format it has not been
 *  asked about yet counts as fine). */
export function formatOffered(support: EncoderSupport, width: number, height: number, fps: number): boolean {
  return support.get(supportKey(width, height, fps)) !== false;
}

/** A size is offered when the encoder takes it at one frame rate at least. */
export function sizeOffered(support: EncoderSupport, width: number, height: number): boolean {
  return OUTPUT_FPS.some((fps) => formatOffered(support, width, height, fps));
}

/** True when the encoder refused every format: the page cannot encode at all, and nothing is
 *  greyed out (the export then goes through ffmpeg, or says why it cannot). */
export function nothingOffered(support: EncoderSupport): boolean {
  let any = false;
  for (const s of OUTPUT_SIZES) {
    for (const fps of OUTPUT_FPS) {
      const v = support.get(supportKey(s.width, s.height, fps));
      if (v === undefined || v) return false;
      any = true;
    }
  }
  return any;
}

/**
 * The format nearest to the one asked for that the encoder takes: the same size at the highest
 * frame rate that works and is not above the one asked for, else at the lowest that works, else
 * 1920 x 1080 the same way. The output itself when it is fine, or when nothing is known.
 */
export function nearestOffered<O extends { width: number; height: number; fps: number }>(support: EncoderSupport, o: O): O {
  if (formatOffered(support, o.width, o.height, o.fps) || nothingOffered(support)) return o;
  const rateFor = (w: number, h: number): number | null => {
    const ok = OUTPUT_FPS.filter((fps) => formatOffered(support, w, h, fps));
    if (!ok.length) return null;
    const below = ok.filter((fps) => fps <= o.fps);
    return below.length ? Math.max(...below) : Math.min(...ok);
  };
  const same = rateFor(o.width, o.height);
  if (same !== null) return { ...o, fps: same };
  const fallback = rateFor(DEFAULT_OUTPUT.width, DEFAULT_OUTPUT.height);
  return fallback !== null ? { ...o, width: DEFAULT_OUTPUT.width, height: DEFAULT_OUTPUT.height, fps: fallback } : o;
}

// ---------------------------------------------------------------- saved settings

/**
 * Output settings read from storage (or from a queue entry saved by another version): every field
 * checked, anything missing or unknown replaced by its default. Settings saved before 1.7 have no
 * `hud` and no `view` and come back as they were.
 */
export function readOutput(v: unknown): RenderOutput {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof RenderOutput, unknown>>;
  const size = typeof o.width === 'number' && typeof o.height === 'number' ? sizeOf(o.width, o.height) : null;
  const out: RenderOutput = {
    width: size?.width ?? DEFAULT_OUTPUT.width,
    height: size?.height ?? DEFAULT_OUTPUT.height,
    fps: OUTPUT_FPS.includes(o.fps as number) ? (o.fps as number) : DEFAULT_OUTPUT.fps,
    crf: qualityStep(o.crf),
  };
  if ((BLUR_SAMPLES_CHOICES as readonly number[]).includes(o.samples as number)) out.samples = o.samples as number;
  const hud = HUD_MODES.find((m) => m.id === o.hud)?.id;
  if (hud && hud !== 'edit') out.hud = hud;
  const view = VIEW_STEPS.find((s) => s.id === o.view)?.id;
  if (view && view !== 'game') out.view = view;
  return out;
}

// ---------------------------------------------------------------- words

/** "1920 x 1080, 60 fps" */
export function outputText(o: { width: number; height: number; fps: number }): string {
  return `${o.width} x ${o.height}, ${o.fps} fps`;
}

// ---------------------------------------------------------------- the small picture of an export

/** The long side of the small picture the export dialogs show of the frame being made. */
const THUMB_LONG = 256;

/** That picture's size for a frame of w x h: 256 x 144 for a wide or 4:3 frame (a 4:3 frame gets
 *  black sides), 144 x 256 for one that is taller than wide. */
export function thumbSize(w: number, h: number): { width: number; height: number } {
  const short = Math.round((THUMB_LONG * 9) / 16);
  return h > w ? { width: short, height: THUMB_LONG } : { width: THUMB_LONG, height: short };
}
