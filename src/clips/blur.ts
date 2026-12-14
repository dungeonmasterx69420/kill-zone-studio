// Motion blur and depth of field: the pictures one frame of the video is averaged from.
//
// A frame with motion blur or depth of field is not one picture of the demo but the average of
// `count` of them (the samples). Each sample has a moment and a point on the lens:
//
//   - the moment is a little before the frame's own, inside the time the shutter is open. It is
//     counted in VIDEO time (the frame's time minus a share of one frame) and then taken through
//     the render plan like any other video time, so the demo time between two samples follows
//     the clip's speed line: slow motion blurs less of the demo per frame, exactly as a camera
//     filming the slowed scene would;
//   - the point on the lens moves the camera sideways by a hair for that sample while the picture
//     is sheared so that things at the focus distance stay where they are (src/clips/focus.ts).
//     Averaged, things in focus are sharp and the rest is spread over a disc.
//
// Averaging whole pictures is right for everything in them by construction: see-through things
// (smoke, glass, sprites), the x-ray, and edges in front of blurred backgrounds, none of which a
// blur worked out from a depth picture gets right.
//
// The same samples are used for every frame, so nothing shimmers from frame to frame. They come
// in an order in which any first few already cover the shutter time and the lens evenly: the
// paused preview adds them a few at a time and ends on the picture an export makes.
//
// How many: depth of field needs the whole count the Export screen is set to, because the lens
// disc has to be covered whatever is in the picture. Motion blur alone needs as many samples as
// the picture moves while the shutter is open, so that two samples next to each other are about
// two pixels apart (motionSamples): a frame in which the camera hardly turns gets a few, a flick
// gets the whole count. Most frames of a clip are of the first kind, which is what keeps an
// export with motion blur from taking the whole count on every frame.
//
// Pure functions, no DOM and no Three.js: it runs in Node.

/** Samples per frame the Export screen offers. */
export const BLUR_SAMPLES_CHOICES = [16, 32, 64] as const;
export const BLUR_SAMPLES_DEFAULT = 32;
export const BLUR_SAMPLES_MIN = 2;
export const BLUR_SAMPLES_MAX = 128;

/** The fewest samples a frame with motion blur is averaged from: enough for players and other
 *  things that move while the camera stands still. */
export const MOTION_SAMPLES_MIN = 8;
/** Things this near the camera (units) are taken to be in the picture when the camera moves
 *  sideways: a wall a player runs along. */
export const MOTION_NEAR = 64;

/** The shutter a new motion blur effect starts with: half the frame time, as a film camera. */
export const SHUTTER_DEFAULT = 0.5;

export interface BlurSample {
  /** 0..1 (never 1): how far back in the time the shutter is open the sample is taken. 0 is the
   *  frame's own moment. */
  back: number;
  /** A point on the lens, inside the unit circle. */
  lens: [number, number];
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** A sample count that can be used: a whole number inside the limits, the default when it is not
 *  a number. */
export function clampSamples(n: unknown): number {
  if (!finite(n)) return BLUR_SAMPLES_DEFAULT;
  return Math.min(BLUR_SAMPLES_MAX, Math.max(BLUR_SAMPLES_MIN, Math.round(n)));
}

/** A shutter inside 0..1 (0 when it is not a number). */
export function clampShutter(s: unknown): number {
  return finite(s) ? Math.min(1, Math.max(0, s)) : 0;
}

/** i with its lowest `bits` bits in the opposite order. */
function reverseBits(i: number, bits: number): number {
  let out = 0;
  for (let b = 0; b < bits; b++) out |= ((i >> b) & 1) << (bits - 1 - b);
  return out;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const patterns = new Map<number, readonly BlurSample[]>();

/**
 * The samples of a frame averaged from `count` pictures, in the order they are drawn.
 *
 * Moments: the shutter time is cut into `count` equal steps and every step is used once, so with
 * the shutter open for the whole frame the samples of neighbouring frames follow each other at an
 * even pace. They are visited in bit-reversed order (0, 1/2, 1/4, 3/4, 1/8 ...): the first sample
 * is the frame's own moment and any first few are spread over the whole shutter time.
 *
 * Lens: a sunflower of `count` points, which covers a disc as evenly as that many points can,
 * moved so that its middle is the middle of the lens (the blurred picture does not shift against
 * the sharp one). The points go from the middle outwards while the moments jump about, so where
 * a sample is on the lens says nothing about when it is.
 */
export function blurSamples(countIn: number): readonly BlurSample[] {
  const count = Math.max(1, Math.round(finite(countIn) ? countIn : 1));
  const have = patterns.get(count);
  if (have) return have;
  let bits = 0;
  while ((1 << bits) < count) bits++;
  const steps = [...Array(count).keys()].sort((a, b) => reverseBits(a, bits) - reverseBits(b, bits));
  const lens: [number, number][] = [];
  let cx = 0, cy = 0;
  for (let j = 0; j < count; j++) {
    const r = count === 1 ? 0 : Math.sqrt((j + 0.5) / count);
    const a = j * GOLDEN_ANGLE;
    lens.push([r * Math.cos(a), r * Math.sin(a)]);
    cx += lens[j][0] / count;
    cy += lens[j][1] / count;
  }
  let far = 0;
  for (const p of lens) {
    p[0] -= cx;
    p[1] -= cy;
    far = Math.max(far, Math.hypot(p[0], p[1]));
  }
  const fit = far > 1 ? 1 / far : 1;
  const out = steps.map((step, j): BlurSample => ({ back: step / count, lens: [lens[j][0] * fit, lens[j][1] * fit] }));
  patterns.set(count, out);
  return out;
}

/**
 * How many samples a frame with motion blur and no depth of field is averaged from, at most
 * `max`. `turn` is the angle (radians) the camera turns while the shutter is open and `move` the
 * units it moves; `fovY` is the picture's vertical field of view in degrees and `height` its
 * height in pixels. The picture moves about  (turn + move / MOTION_NEAR) * focal length  pixels,
 * and the samples are put one per 1/360 of the picture height (2 pixels at 720 lines).
 */
export function motionSamples(max: number, turn: number, move: number, fovY: number, height: number): number {
  const most = Math.max(1, Math.round(max));
  if (![turn, move, fovY, height].every(finite) || !(height > 0)) return most;
  const focal = height / 2 / Math.tan((Math.min(170, Math.max(1, fovY)) * Math.PI) / 360);
  const pixels = (Math.abs(turn) + Math.abs(move) / MOTION_NEAR) * focal;
  return Math.min(most, Math.max(Math.min(most, MOTION_SAMPLES_MIN), Math.ceil(pixels / (height / 360))));
}

/**
 * The video time a sample of the frame at video time `t` is taken at: `back` of the way into the
 * time the shutter was open before the frame. `shutter` is the share of one frame (1 / fps) it is
 * open. The caller takes the result through the render plan to get the demo time.
 */
export function sampleTime(t: number, shutter: number, fps: number, back: number): number {
  if (!(fps > 0)) return t;
  return t - (clampShutter(shutter) * back) / fps;
}
