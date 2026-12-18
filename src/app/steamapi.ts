// Client for the Steam sign-in routes of the local server (server/steam.ts) and the kill-zone.net
// lookup used for demos without Steam IDs (server/sources/killzone.ts). The page never sends the
// SteamID anywhere: the server reads the saved one itself.
import type { KzStatsPage } from '../trainer/sitestats.ts';
import type { SiteLink } from '../trainer/who.ts';

/** kill-zone.net for one demo (server/sources/killzone.ts KzTrainerStats). */
export interface SiteStats {
  match: { id: number; pageUrl: string; page: KzStatsPage; savedAt: number } | null;
  player: { id: number; name: string; pageUrl: string; page: KzStatsPage; savedAt: number; fresh: boolean } | null;
  problems: string[];
}

export type SignInResult = 'signed-in' | 'cancelled' | 'expired' | 'offline' | 'failed';
export interface SteamStatus {
  steamId64: string | null;
  steamId: string | null;
  waiting: boolean;
  result: { code: SignInResult; message: string } | null;
}

async function answer<T>(r: Response, what: string): Promise<T> {
  if (!r.ok) {
    let msg = `${what} failed (HTTP ${r.status}).`;
    try {
      const body = await r.json() as { error?: string };
      if (body?.error) msg = /[.!?]$/.test(body.error) ? body.error : `${what} failed: ${body.error}.`;
    } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

// JSON bodies: the server only takes these from the app's own pages (no CORS preflight from others)
const post = (url: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

export class SteamApi {
  private base: string;
  constructor(base = '') { this.base = base; }

  async status(): Promise<SteamStatus> {
    return answer(await fetch(`${this.base}/api/steam`), 'Reading the sign-in');
  }
  /** Starts a sign-in; open the returned Steam address in the player's browser. */
  async signIn(): Promise<{ url: string; expires: number }> {
    return answer(await post(`${this.base}/api/steam/signin`), 'Starting the sign-in');
  }
  async cancel(): Promise<SteamStatus> {
    return answer(await post(`${this.base}/api/steam/cancel`), 'Cancelling the sign-in');
  }
  async signOut(): Promise<SteamStatus> {
    return answer(await post(`${this.base}/api/steam/signout`), 'Signing out');
  }
  /** For a demo without Steam IDs: the name kill-zone.net shows for the signed-in account in the
   *  demo's match (found by map and player names), or a sentence saying why there is none. Throws a plain sentence when the site
   *  cannot be reached. */
  async siteLink(demo: { name: string; map: string; path?: string | null; players: string[] }): Promise<{ link: SiteLink | null; reason: string }> {
    const q = new URLSearchParams({ site: 'nyc', name: demo.name, map: demo.map });
    if (demo.path) q.set('path', demo.path);
    // the names the demo's players used: the server finds the match whose page lists them
    for (const n of demo.players) q.append('player', n);
    return answer(await fetch(`${this.base}/api/kz/sitelink?${q}`), 'Asking kill-zone.net');
  }
  /** The demo's match page and the signed-in player's own page on kill-zone.net, read when the
   *  Trainer opens (saved pages when the site cannot be reached). `me`: the player's name in the
   *  demo, tried first among the match's players. */
  async siteStats(demo: { name: string; map: string; path?: string | null; players: string[]; me?: string }): Promise<SiteStats> {
    const q = new URLSearchParams({ site: 'nyc', name: demo.name, map: demo.map });
    if (demo.path) q.set('path', demo.path);
    if (demo.me) q.set('me', demo.me);
    for (const n of demo.players) q.append('player', n);
    return answer(await fetch(`${this.base}/api/kz/trainer?${q}`), 'Reading kill-zone.net');
  }
}
