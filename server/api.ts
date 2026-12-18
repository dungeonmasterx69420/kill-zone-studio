// Local API used by the app (mounted into the Vite dev server and served by server/main.ts).
// Game files, demo list, demo bytes, settings, video export (server/export.ts), Explorer, and
// the app window lifecycle (so server/main.ts can quit when the window closes).
// See docs/DESIGN.md, "Server API".
import './env.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promises as fsp, createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { handleExportRoutes, isNetworkPath } from './export.ts';
import { DATA_DIR, DEFAULT_OUTPUT_DIR, DEFAULT_DOWNLOAD_DIR } from './paths.ts';
import { detectGameDir, findGameDirs, isGameDir } from './gamedir.ts';
import { downloadedDemoFiles, killzoneRoutes, setKzDownloadDir } from './sources/killzone.ts';
import { contentFile, contentRoutes } from './content.ts';
import { RETURN_PATH, steamReturnWaiting, steamRoutes } from './steam.ts';
import { practiceRoutes } from './practice.ts';

export interface StudioConfig {
  gameDir: string;          // Half-Life folder (contains hl.exe, cstrike, valve)
  demoDirs: string[];       // extra folders to list demos from (cstrike is always listed)
  outputDir: string;        // where exported videos go
  downloadDir: string;      // where demos downloaded from match sites go (always listed)
  /** Fetch files a demo's server required and no game folder has, from the address in the demo. */
  fetchServerFiles: boolean;
}

const CONFIG_FILE = path.join(DATA_DIR, 'settings.json');
const DEFAULT_GAME_DIR = 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Half-Life';
export const SEARCH_DIRS = ['cstrike', 'cstrike_downloads', 'valve', 'valve_downloads'];

let configCache: StudioConfig | null = null;

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function loadConfig(): Promise<StudioConfig> {
  if (configCache) return configCache;
  let saved: Partial<StudioConfig> = {};
  try { saved = JSON.parse(await fsp.readFile(CONFIG_FILE, 'utf8')); } catch { /* first run */ }
  let gameDir = process.env.CS16_DIR || saved.gameDir || '';
  if (!gameDir || !(await isGameDir(gameDir))) gameDir = (await detectGameDir()) || gameDir || DEFAULT_GAME_DIR;
  configCache = {
    gameDir,
    demoDirs: Array.isArray(saved.demoDirs) ? saved.demoDirs.filter((d) => typeof d === 'string') : [],
    outputDir: saved.outputDir || DEFAULT_OUTPUT_DIR,
    downloadDir: saved.downloadDir || DEFAULT_DOWNLOAD_DIR,
    fetchServerFiles: saved.fetchServerFiles !== false,
  };
  setKzDownloadDir(configCache.downloadDir);
  return configCache;
}

async function isDir(p: string): Promise<boolean> {
  try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
}

/** Checks a settings change; throws ApiError(400) with a message for the Settings dialog. */
async function validateConfig(c: StudioConfig): Promise<void> {
  // checked first: looking at \\server\share makes Windows contact that computer
  for (const [what, p] of [['game folder', c.gameDir], ['download folder', c.downloadDir], ['video folder', c.outputDir], ...c.demoDirs.map((d) => ['demo folder', d])]) {
    if (p && isNetworkPath(p)) throw new ApiError(400, `The ${what} ${p} is on another computer. Use a folder on this PC or a mapped drive letter.`);
  }
  if (!c.gameDir || !path.isAbsolute(c.gameDir)) throw new ApiError(400, 'The game folder must be a full path, e.g. C:\\Program Files (x86)\\Steam\\steamapps\\common\\Half-Life');
  if (!(await isDir(path.join(c.gameDir, 'cstrike')))) throw new ApiError(400, `There is no cstrike folder in ${c.gameDir}. Choose the Half-Life folder that contains cstrike and valve.`);
  for (const d of c.demoDirs) {
    if (!path.isAbsolute(d)) throw new ApiError(400, `Demo folder "${d}" must be a full path.`);
    if (!(await isDir(d))) throw new ApiError(400, `Demo folder ${d} does not exist.`);
  }
  if (!c.downloadDir || !path.isAbsolute(c.downloadDir)) throw new ApiError(400, 'The download folder must be a full path.');
  if (!c.outputDir || !path.isAbsolute(c.outputDir)) throw new ApiError(400, 'The video folder must be a full path, e.g. C:\\Users\\you\\Videos\\CS 1.6 Highlights');
}

export async function saveConfig(next: Partial<StudioConfig>): Promise<StudioConfig> {
  const cur = await loadConfig();
  const merged: StudioConfig = {
    gameDir: typeof next.gameDir === 'string' ? next.gameDir.trim() : cur.gameDir,
    demoDirs: Array.isArray(next.demoDirs) ? next.demoDirs.filter((d) => typeof d === 'string').map((d) => d.trim()).filter(Boolean) : cur.demoDirs,
    outputDir: typeof next.outputDir === 'string' ? next.outputDir.trim() : cur.outputDir,
    downloadDir: typeof next.downloadDir === 'string' && next.downloadDir.trim() ? next.downloadDir.trim() : cur.downloadDir,
    fetchServerFiles: typeof next.fetchServerFiles === 'boolean' ? next.fetchServerFiles : cur.fetchServerFiles,
  };
  await validateConfig(merged);
  configCache = merged;
  setKzDownloadDir(merged.downloadDir);
  await fsp.mkdir(path.dirname(CONFIG_FILE), { recursive: true });
  await fsp.writeFile(CONFIG_FILE, JSON.stringify(configCache, null, 2));
  return configCache;
}

/** Relative game path -> absolute file, searching cstrike, cstrike_downloads, valve, valve_downloads,
 *  then the program's own folder of fetched server files (server/content.ts). */
export async function resolveGameFile(rel: string): Promise<string | null> {
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((p) => p === '..' || p.includes(':'))) return null;
  const cfg = await loadConfig();
  for (const dir of SEARCH_DIRS) {
    const full = path.join(cfg.gameDir, dir, clean);
    try {
      const st = await fsp.stat(full);
      if (st.isFile()) return full;
    } catch { /* try next */ }
  }
  return contentFile(clean);
}

export interface DemoEntry { name: string; path: string; size: number; mtime: number; map: string }

async function readDemoMap(file: string): Promise<string> {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(276);
    await fh.read(buf, 0, 276, 0);
    if (buf.toString('latin1', 0, 6) !== 'HLDEMO') return '';
    const raw = buf.subarray(16, 276);
    const z = raw.indexOf(0);
    return raw.toString('latin1', 0, z < 0 ? raw.length : z);
  } finally { await fh.close(); }
}

/** Demos in cstrike, the download folder and the extra demo folders, plus earlier kill-zone
 *  downloads that are still on disk in a former download folder. Newest first. */
export async function listDemos(): Promise<DemoEntry[]> {
  const cfg = await loadConfig();
  // the video folder too: demo file exports are saved there
  const dirs = [path.join(cfg.gameDir, 'cstrike'), cfg.downloadDir, ...cfg.demoDirs, cfg.outputDir];
  const files: string[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try { names = await fsp.readdir(dir); } catch { continue; }
    for (const n of names) if (n.toLowerCase().endsWith('.dem')) files.push(path.join(dir, n));
  }
  files.push(...await downloadedDemoFiles());
  const out: DemoEntry[] = [];
  const seen = new Set<string>();
  for (const full of files) {
    const key = path.normalize(full).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const st = await fsp.stat(full);
      if (st.isFile()) out.push({ name: path.basename(full), path: full, size: st.size, mtime: st.mtimeMs, map: await readDemoMap(full) });
    } catch { /* unreadable */ }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

function sendJson(res: ServerResponse, code: number, body: unknown) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

const FILE_TYPES: Record<string, string> = {
  '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.wav': 'audio/wav', '.txt': 'text/plain; charset=iso-8859-1',
  '.res': 'text/plain; charset=iso-8859-1', '.bmp': 'image/bmp', '.tga': 'image/x-tga',
};

async function sendFile(res: ServerResponse, file: string, cache: boolean) {
  const st = await fsp.stat(file);
  res.statusCode = 200;
  res.setHeader('Content-Type', FILE_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Content-Length', String(st.size));
  // the player's .cfg files change when they play; game data does not
  res.setHeader('Cache-Control', cache && !/\.cfg$/i.test(file) ? 'max-age=3600' : 'no-store');
  // pipeline closes the file also when the page stops reading (demo load cancelled, page closed)
  await pipeline(createReadStream(file), res);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new ApiError(413, `Body larger than ${limit} bytes`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Extra route handlers registered by other server modules (export, open folder, ...). */
export type RouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
const extraRoutes: RouteHandler[] = [];
export function addRoutes(h: RouteHandler) { extraRoutes.push(h); }

// ------------------------------------------------------------------ app windows

/** Open app pages (by id from /api/hello). server/main.ts sets onChange to quit when none are left. */
export const pageEvents: { onChange: ((open: number) => void) | null } = { onChange: null };
const openPages = new Set<string>();

// ------------------------------------------------------------------ request checks

const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

/** Page origins other than the server's own address that may use the API (the installed program
 *  shows its page at a fixed address and forwards the requests here). */
const pageOrigins = new Set<string>();
export function allowPageOrigin(origin: string): void { pageOrigins.add(origin.toLowerCase()); }

/** Only the app's own pages may use the API: no other web site, no other local port, no sandboxed
 *  or file:// page (Origin "null"), no DNS rebinding. Requests without Origin and Sec-Fetch-Site
 *  come from programs on this PC (tests, tools), not from a browser page. */
function allowed(req: IncomingMessage, url: URL): boolean {
  const host = (req.headers.host ?? '').toLowerCase();
  if (!LOCAL_HOST.test(host)) return false;
  if (steamRedirect(req, url)) return true;
  // sent by current browsers on every request: "same-origin" from the app's pages, "none" when
  // the address is typed in; another site or port gives "cross-site" / "same-site"
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin?.toLowerCase();
  if (origin !== undefined && origin !== `http://${host}` && !pageOrigins.has(origin)) return false;
  return true;
}

/** Steam's redirect after a sign-in comes from steamcommunity.com, so the browser marks it
 *  cross-site. It may reach exactly one route (server/steam.ts RETURN_PATH): a GET page load in the
 *  browser (no Origin, Sec-Fetch-Mode "navigate"), and only while a sign-in waits for it. */
function steamRedirect(req: IncomingMessage, url: URL): boolean {
  if (url.pathname !== RETURN_PATH || req.method !== 'GET' || req.headers.origin !== undefined) return false;
  const mode = req.headers['sec-fetch-mode'];
  if (mode !== undefined && mode !== 'navigate') return false;
  return steamReturnWaiting();
}

export async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith('/api/')) return false;
  if (!allowed(req, url)) { sendJson(res, 403, { error: 'Kill-Zone Demo Studio only answers its own pages' }); return true; }
  try {
    for (const h of extraRoutes) if (await h(req, res, url)) return true;
    if (await steamRoutes(req, res, url)) return true;
    if (await practiceRoutes(req, res, url, async () => (await loadConfig()).gameDir)) return true;
    if (url.pathname.startsWith('/api/kz/')) { await loadConfig(); if (await killzoneRoutes(req, res, url)) return true; }
    if (await handleExportRoutes(req, res, url, async () => (await loadConfig()).outputDir)) return true;
    if (await contentRoutes(req, res, url, {
      has: async (rel) => !!(await resolveGameFile(rel)),
      fetchAllowed: async () => (await loadConfig()).fetchServerFiles,
    })) return true;
    switch (url.pathname) {
      case '/api/file': {
        const rel = url.searchParams.get('path') ?? '';
        const file = await resolveGameFile(rel);
        if (!file && url.searchParams.get('optional') === '1') {
          // a file that is often missing (the player's .cfg files): 204 without a body, so the
          // browser logs no failed request
          res.statusCode = 204;
          res.setHeader('Cache-Control', 'no-store');
          res.end();
          return true;
        }
        if (!file) { sendJson(res, 404, { error: 'not found', path: rel }); return true; }
        await sendFile(res, file, true);
        return true;
      }
      case '/api/gamedirs':
        sendJson(res, 200, await findGameDirs());
        return true;
      case '/api/demos':
        sendJson(res, 200, await listDemos());
        return true;
      case '/api/demo': {
        const p = url.searchParams.get('path') ?? '';
        const demos = await listDemos();
        const hit = demos.find((d) => d.path === p || d.name === p);
        if (!hit) { sendJson(res, 404, { error: 'demo not found' }); return true; }
        await sendFile(res, hit.path, false);
        return true;
      }
      case '/api/demo/sidecar': {
        // "<name>.studio.json" next to a listed demo (a demo file export from this program): its
        // JSON, or 204 when there is none
        const p = url.searchParams.get('path') ?? '';
        const hit = (await listDemos()).find((d) => d.path === p || d.name === p);
        if (!hit) { sendJson(res, 404, { error: 'demo not found' }); return true; }
        let text: string | null = null;
        try { text = await fsp.readFile(hit.path.replace(/\.dem$/i, '') + '.studio.json', 'utf8'); } catch { /* none */ }
        if (text === null) { res.statusCode = 204; res.setHeader('Cache-Control', 'no-store'); res.end(); return true; }
        try { sendJson(res, 200, JSON.parse(text)); } catch { sendJson(res, 422, { error: 'the sidecar file is not valid JSON' }); }
        return true;
      }
      case '/api/config': {
        let cfg: StudioConfig;
        if (req.method === 'PUT') {
          // JSON only: another site cannot send that without a CORS preflight, which is never allowed
          if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new ApiError(415, 'The body must be JSON (Content-Type: application/json)');
          let body: Partial<StudioConfig>;
          try { body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}'); } catch (err) {
            throw err instanceof ApiError ? err : new ApiError(400, 'Body must be JSON');
          }
          cfg = await saveConfig(body);
        } else if (req.method === 'GET' || req.method === 'HEAD') {
          cfg = await loadConfig();
        } else {
          sendJson(res, 405, { error: '/api/config takes GET or PUT' });
          return true;
        }
        // gameFound: false when no Counter-Strike 1.6 was found (gameDir is then only a guess)
        sendJson(res, 200, { ...cfg, gameFound: await isGameDir(cfg.gameDir) });
        return true;
      }
      case '/api/hello':
      case '/api/bye': {
        const id = (url.searchParams.get('id') ?? '').slice(0, 64);
        if (id) {
          if (url.pathname === '/api/hello') openPages.add(id); else openPages.delete(id);
          pageEvents.onChange?.(openPages.size);
        }
        res.statusCode = 204;
        res.end();
        return true;
      }
    }
    sendJson(res, 404, { error: 'unknown endpoint ' + url.pathname });
    return true;
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 500;
    if (!res.headersSent) sendJson(res, status, { error: String((err as Error)?.message ?? err) });
    else res.end();
    return true;
  }
}

/** Connect-style middleware for the Vite dev server. */
export function apiMiddleware() {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    handleApi(req, res).then((handled) => { if (!handled) next(); }, () => next());
  };
}
