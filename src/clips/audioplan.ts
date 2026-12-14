// Sound track plan for a render job: the game sound of each clip, mapped from output time to demo
// time (so it follows the clip's speed) and to the listener (the camera in use at that moment).
// No DOM, runs in Node. The video carries the game sound only.
//
// The listener comes from the plan's own camera, so it is where the picture is taken from: for an
// orbit or a follow camera that takes the plan the pictures are drawn from (one made with a
// MoveWorld, see ./plan.ts), where those cameras are free cameras at their place.
//
// A clip's sound is one segment at full gain, plus one segment at equal power (0.71) for each
// transition it shares with a neighbour. The offline mixer joins segments into runs only when a
// segment continues the run it started last, so a crossfade is ONE segment per clip (stepped gain
// for two clips at once would interleave their segments and restart every sound that is ringing).
// The video starts and ends on a hard cut, so the sound does too.
import type { AudioRenderPlan, AudioSegment, CameraSpec, Listener } from '../contract/modules.ts';
import type { DemoTimeline, Vec3 } from '../contract/types.ts';
import type { RenderJob } from '../highlights/types.ts';
import type { JobPlan, PlannedPiece } from './plan.ts';

/** Where the listener is for a camera at a demo time: the player's eyes (exact demo camera for
 *  the recorder) in first person, the camera itself for a free camera. The recorder's camera is
 *  the one the game drew, so after his death the listener goes with it to the team mate he
 *  watches instead of staying at his body. */
export function listenerFor(tl: DemoTimeline | null, camera: CameraSpec, demoTime: number): Listener {
  if (camera.mode === 'free') return { origin: [...camera.origin], angles: [...camera.angles], slot: null };
  if (!tl) return { origin: [0, 0, 0], angles: [0, 0, 0], slot: null };
  const slot = camera.slot;
  const own = camera.mode === 'pov' ? slot : null;
  const pov = tl.recorderViewAt ? tl.recorderViewAt(demoTime) : tl.sample(demoTime).pov;
  if (pov && (slot === tl.info.recorderSlot || slot === pov.viewEntity)) return { origin: pov.origin, angles: pov.angles, slot: own };
  const p = tl.playerAt(slot, demoTime);
  if (!p) return { origin: [0, 0, 0], angles: [0, 0, 0], slot: own };
  const eye: Vec3 = [p.origin[0], p.origin[1], p.origin[2] + (p.ducking ? 12 : 17)];
  return { origin: eye, angles: p.viewAngles, slot: own };
}

/** Gain of each clip while two clips overlap in a transition (equal power: 2 x 0.71^2 = 1). */
export const CROSSFADE_GAIN = Math.SQRT1_2;

interface GainSpan { a: number; b: number; gain: number }

/** Gain spans (output time) of one piece: shared transition in, full, shared transition out. */
export function gainSpans(piece: PlannedPiece, next: PlannedPiece | null): GainSpan[] {
  const s = piece.outStart, e = piece.outEnd;
  const fadeIn = piece.index > 0 ? piece.transitionIn.duration : 0;
  const fadeOut = next ? next.transitionIn.duration : 0;
  const spans: GainSpan[] = [];
  if (fadeIn > 0) spans.push({ a: s, b: s + fadeIn, gain: CROSSFADE_GAIN });
  const midA = s + fadeIn, midB = e - fadeOut;
  if (midB > midA) spans.push({ a: midA, b: midB, gain: 1 });
  if (fadeOut > 0) spans.push({ a: Math.max(midA, e - fadeOut), b: e, gain: CROSSFADE_GAIN });
  return spans.filter((x) => x.b - x.a > 1e-6);
}

export function buildAudioPlan(job: RenderJob, plan: JobPlan, tl: DemoTimeline | null, sampleRate = 48000): AudioRenderPlan {
  void job; // the plan was made from this job; kept in the signature for callers
  const segments: AudioSegment[] = [];
  plan.pieces.forEach((piece, i) => {
    const next = plan.pieces[i + 1] ?? null;
    const demoAt = (out: number) => piece.demoAt(out - piece.outStart);
    for (const span of gainSpans(piece, next)) {
      segments.push({
        outStart: span.a,
        outEnd: span.b,
        demoAt,
        listenerAt: (out: number) => {
          const d = demoAt(out);
          return listenerFor(tl, piece.cameraAt(d), d);
        },
        gain: span.gain,
      });
    }
  });
  return { sampleRate, duration: plan.duration, segments };
}
