// Which player in a demo is the signed-in Steam account (docs/DESIGN.md, "Steam sign-in").
// By the Steam ID in the demo's player info. A demo without any Steam IDs is matched through the
// kill-zone.net match page instead: the site lists the account's player page in that match under a
// name, and exactly one player in the demo used that name. A name alone is never enough.
// Pure: runs in the page and in Node.
import type { PlayerInfo } from '../contract/types.ts';
import { sameSteamAccount, steamIdFrom64 } from '../core/steamid.ts';

/** What the kill-zone.net pages say about the signed-in account in the demo's match. */
export interface SiteLink {
  site: string;
  match: number;
  pageUrl: string;
  /** The name the match page shows for the player page whose Steam ID is the signed-in account. */
  name: string;
}

export type WhoResult =
  | { kind: 'found'; slot: number; name: string; via: 'steam-id' | 'site'; detail: string }
  /** The demo has Steam IDs and none is the signed-in account. */
  | { kind: 'not-in-demo'; detail: string }
  /** The demo has no Steam IDs, and kill-zone.net could not say which player is the account. */
  | { kind: 'no-steam-ids'; detail: string };

/** Names a player used in the demo (the last one and every earlier one). */
function namesOf(p: PlayerInfo): Set<string> {
  return new Set([p.name, ...p.names.map((n) => n.name)].map((n) => n.trim()).filter(Boolean));
}

/** `site`: the kill-zone.net link when one was looked up (only asked for when the demo has no
 *  Steam IDs), or a sentence saying why there is none. */
export function findSignedInPlayer(players: readonly PlayerInfo[], steamId64: string, site?: SiteLink | string | null): WhoResult {
  const account = steamIdFrom64(steamId64) ?? steamId64;
  const real = players.filter((p) => !p.isBot);
  const withIds = real.filter((p) => p.steamId);
  if (withIds.length) {
    // a player who reconnected can have two slots with the same ID: the one seen most
    const mine = withIds.filter((p) => sameSteamAccount(p.steamId, steamId64)).sort((a, b) => b.coverage - a.coverage);
    if (!mine.length) {
      return { kind: 'not-in-demo', detail: `None of the ${withIds.length} players in this demo has your Steam ID (${account}).` };
    }
    const p = mine[0];
    return { kind: 'found', slot: p.slot, name: p.name, via: 'steam-id', detail: `${p.name} has your Steam ID (${account}).` };
  }
  if (!site || typeof site === 'string') {
    return { kind: 'no-steam-ids', detail: `This demo has no Steam IDs.${site ? ' ' + site : ''}` };
  }
  const named = real.filter((p) => namesOf(p).has(site.name.trim()));
  if (named.length !== 1) {
    return {
      kind: 'no-steam-ids',
      detail: named.length
        ? `This demo has no Steam IDs, and ${named.length} players used the name "${site.name}" that kill-zone.net shows for your account.`
        : `This demo has no Steam IDs, and no player in it used the name "${site.name}" that kill-zone.net shows for your account in match ${site.match}.`,
    };
  }
  const p = named[0];
  return {
    kind: 'found', slot: p.slot, name: p.name, via: 'site',
    detail: `This demo has no Steam IDs. kill-zone.net match ${site.match} shows your account (${account}) as "${site.name}", and one player in the demo used that name.`,
  };
}
