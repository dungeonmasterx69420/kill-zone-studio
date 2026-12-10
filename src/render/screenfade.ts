// The game's screen fade (the ScreenFade message): flashbang white, fade to black.
import type { ScreenFadeEvent } from '../contract/types.ts';

const FFADE_OUT = 1;
const FFADE_MODULATE = 2;
const FFADE_STAYOUT = 4;

/**
 * The game's screen fade at a time (the engine's V_CalcBlend on the last ScreenFade message): a fade
 * "in" holds the colour at full strength for its hold time and then clears over its duration (a
 * flashbang: white, a second or so held, seconds to clear); a fade "out" goes from clear to the colour.
 * strength 0..1, null when the screen is clear.
 */
export function screenFadeAt(fades: ScreenFadeEvent[], time: number): { color: [number, number, number]; strength: number; modulate: boolean } | null {
  let lo = 0, hi = fades.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (fades[mid].time <= time) lo = mid + 1; else hi = mid;
  }
  const f = fades[lo - 1];
  if (!f || !f.color[3]) return null;
  const out = (f.flags & FFADE_OUT) !== 0;
  // out: the colour is reached at fadeEnd and kept until fadeReset; in: held until fadeReset, clear at fadeEnd
  const fadeEnd = out ? f.time + f.duration : f.time + f.hold + f.duration;
  const fadeReset = out ? fadeEnd + f.hold : f.time + f.hold;
  let alpha: number;
  if (f.flags & FFADE_STAYOUT) alpha = f.color[3];
  else {
    if (time > fadeReset && time > fadeEnd) return null;
    const speed = f.duration > 0 ? (out ? -f.color[3] : f.color[3]) / f.duration : 0;
    alpha = speed * (fadeEnd - time);
    if (out) alpha += f.color[3];
  }
  alpha = Math.max(0, Math.min(f.color[3], alpha));
  if (alpha <= 0) return null;
  return { color: [f.color[0] / 255, f.color[1] / 255, f.color[2] / 255], strength: alpha / 255, modulate: (f.flags & FFADE_MODULATE) !== 0 };
}
