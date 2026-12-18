// Steam account numbers in their two written forms. Runs in the page and in Node.
//   SteamID64 "76561197984957085"  (Steam's OpenID sign-in and profile addresses)
//   "STEAM_0:1:12345678"          (the game, demos and the kill-zone stats pages)
// Both name the same account: 76561197960265728 + 2 * 12345678 + 1.

const BASE = 76561197960265728n;

/** SteamID64 "7656119xxxxxxxxxx" -> "STEAM_0:Y:Z" (Y = low bit, Z = the rest of the account number). */
export function steamIdFrom64(sid: string | null | undefined): string | null {
  if (!sid || !/^\d{17}$/.test(sid)) return null;
  const v = BigInt(sid) - BASE;
  if (v <= 0n || v > 0xffffffffn) return null;
  return `STEAM_0:${v & 1n}:${v >> 1n}`;
}

/** "STEAM_X:Y:Z" (any universe digit X) -> SteamID64, or null when it is not that form. */
export function steamId64From(id: string | null | undefined): string | null {
  const m = /^STEAM_[0-5]:([01]):(\d{1,10})$/.exec(id ?? '');
  if (!m) return null;
  const v = BigInt(m[2]) * 2n + BigInt(m[1]);
  if (v <= 0n || v > 0xffffffffn) return null;
  return String(BASE + v);
}

/** True when two Steam IDs in either form name the same account. The universe digit of
 *  "STEAM_X:..." differs between game versions (0 in CS 1.6, 1 in newer games) and is ignored. */
export function sameSteamAccount(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = /^\d{17}$/.test(a ?? '') ? a! : steamId64From(a);
  const y = /^\d{17}$/.test(b ?? '') ? b! : steamId64From(b);
  return !!x && x === y;
}
