// Read-only access to the user's installed game files (via the local server).
// Paths are game-relative, e.g. "maps/de_dust2.bsp", "models/player/gign/gign.mdl",
// "sprites/hud.txt", "sound/weapons/ak47-1.wav", "gfx/env/desertup.tga".
// The server searches cstrike, cstrike_downloads, valve, valve_downloads in that order.

export interface GameFS {
  /** File bytes, or null when no search folder has it. Results are cached. */
  read(path: string): Promise<Uint8Array | null>;
  /** File as latin1 text (game text files are not UTF-8), or null. */
  readText(path: string): Promise<string | null>;
  /** Like readText, for files that are often missing (the player's .cfg files): the server answers
   *  204 instead of 404 for them, so the browser logs no failed request. Shares readText's cache. */
  readTextIfExists?(path: string): Promise<string | null>;
  /** Ask again for files that were not there (after missing server files were fetched). */
  forgetMissing?(): Promise<void>;
}

export class HttpGameFS implements GameFS {
  private cache = new Map<string, Promise<Uint8Array | null>>();
  private base: string;
  constructor(base = '') {
    this.base = base;
  }

  read(path: string): Promise<Uint8Array | null> {
    return this.load(path, false);
  }

  async readText(path: string): Promise<string | null> {
    const b = await this.read(path);
    return b ? latin1(b) : null;
  }

  async readTextIfExists(path: string): Promise<string | null> {
    const b = await this.load(path, true);
    return b ? latin1(b) : null;
  }

  async forgetMissing(): Promise<void> {
    await Promise.all([...this.cache].map(async ([key, p]) => {
      if ((await p) === null && this.cache.get(key) === p) this.cache.delete(key);
    }));
  }

  /** optional: GET /api/file with optional=1 (204 when missing). Same cache either way, since the
   *  answer is the same: the bytes, or null. */
  private load(path: string, optional: boolean): Promise<Uint8Array | null> {
    const key = normalizeGamePath(path);
    let p = this.cache.get(key);
    if (!p) {
      p = fetch(`${this.base}/api/file?path=${encodeURIComponent(key)}${optional ? '&optional=1' : ''}`).then(async (r) => {
        if (!r.ok || r.status === 204) {
          // read the (empty or short) answer to its end: an unread one shows as cancelled in DevTools
          await r.arrayBuffer().catch(() => {});
          return null;
        }
        return new Uint8Array(await r.arrayBuffer());
      }, () => null);
      this.cache.set(key, p);
    }
    return p;
  }
}

export function normalizeGamePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

export function latin1(b: Uint8Array, start = 0, end = b.length): string {
  let s = '';
  for (let i = start; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** Zero-terminated latin1 string inside a fixed-size field. */
export function cString(b: Uint8Array, start: number, maxLen: number): string {
  let end = start;
  const lim = Math.min(b.length, start + maxLen);
  while (end < lim && b[end] !== 0) end++;
  return latin1(b, start, end);
}

/** Fetch a demo file from the local server by its full path (from /api/demos). */
export async function fetchDemo(path: string, onProgress?: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const r = await fetch(`/api/demo?path=${encodeURIComponent(path)}`);
  if (!r.ok || !r.body) throw new Error(`Could not load demo (${r.status})`);
  const total = Number(r.headers.get('Content-Length') ?? 0);
  const out = new Uint8Array(total || 0);
  if (!total) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader();
  let off = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out.set(value, off);
    off += value.length;
    onProgress?.(off, total);
  }
  return out;
}
