// Small shared helpers for the demo module.
import type { Series } from './data.ts';

/** Index of the last element <= x in a sorted array, -1 when x is before the first. */
export function bsearchLE(a: ArrayLike<number>, x: number, lo = 0, hi = a.length - 1): number {
  let ans = lo - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Value of a step series at time t (`before` when t is before its first change). */
export function seriesAt(s: Series, t: number, before: number): number {
  const i = bsearchLE(s.t, t);
  return i < 0 ? before : s.v[i];
}

/** "models/p_ak47.mdl" / "models/v_ak47.mdl" / "weapon_ak47" -> "ak47" (same rule as core/goldsrc weaponShortName). */
export function weaponShort(s: string | null | undefined): string | null {
  if (!s) return null;
  let n = s.toLowerCase().replace(/\\/g, '/');
  n = n.substring(n.lastIndexOf('/') + 1);
  n = n.replace(/\.mdl$/, '').replace(/^(p_|v_|w_)/, '').replace(/^weapon_/, '');
  return n || null;
}

export function normAngle(a: number): number {
  a %= 360;
  if (a > 180) a -= 360;
  else if (a < -180) a += 360;
  return a;
}

export function lerpAngleDeg(a: number, b: number, t: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return a + d * t;
}
