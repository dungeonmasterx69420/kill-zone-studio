// A server's own files (custom maps, models, sounds, sprites). The demo lists what the server
// required. The page asks which of them no game folder has (POST /api/content/check) and, when the
// demo names a download address, has the missing ones fetched into the program's own folder
// <data>/server-files (POST /api/content/fetch, progress from GET /api/content/job). /api/file
// looks there after the game folders. Nothing is ever written into the game folders.
//
// A demo is a file from somewhere else, so the address in it is not trusted:
// - only http and https, and only hosts on the internet: an address of this PC or of the local
//   network is refused, also after a redirect and also when a name only resolves to one;
// - only maps, models, sounds, sprites, texture files and sky pictures (kindOf), saved under their
//   own game path inside the folder; a file that does not start the way its kind must is thrown away;
// - a size limit per file and per demo.
// With KZDS_KZ_OFFLINE=1 (test runs of the installed program) nothing is fetched.
import type { IncomingMessage, ServerResponse } from 'node:http';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { promises as fsp, createWriteStream } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.ts';
import {
  cleanAddress, fetchUrl, HEAD_BYTES, kindOf, looksLike, MAX_FILE_BYTES, MAX_FILES, MAX_TOTAL_BYTES, normalizePath,
  type ServerFileKind,
} from '../src/core/serverfiles.ts';

/** Fetched files, laid out like a game folder. */
export const CONTENT_DIR = path.join(DATA_DIR, 'server-files');
/** Where each fetched file came from: { "<game path>": { from, bytes, at } }. */
const INDEX_FILE = path.join(DATA_DIR, 'server-files.json');

/**
 * A file is asked for the way the game asks for it when a player joins the server: the game's
 * engine sends these two lines with every download (read from its hw.dll). Many file hosts of game
 * servers answer nothing else.
 */
export const GAME_REQUEST_HEADERS: Readonly<Record<string, string>> = { 'User-Agent': 'Half-Life', 'Cache-Control': 'no-cache' };

const REDIRECTS = 3;
const IDLE_MS = 20_000;
const PARALLEL = 4;

function off(): boolean { return process.env.KZDS_KZ_OFFLINE === '1'; }

// ------------------------------------------------------------------ paths

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** A game path that may be written inside CONTENT_DIR: lower case, plain segments, a fetchable kind. */
export function safeContentPath(p: string): { rel: string; kind: ServerFileKind } | null {
  const rel = normalizePath(p);
  if (!rel || rel.length > 200) return null;
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.' || seg === '..' || /[<>:"|?*\u0000-\u001f]/.test(seg) || /[. ]$/.test(seg) || RESERVED.test(seg)) return null;
  }
  const kind = kindOf(rel);
  if (!kind) return null;
  const full = path.resolve(CONTENT_DIR, rel);
  if (!full.startsWith(path.resolve(CONTENT_DIR) + path.sep)) return null;
  return { rel, kind };
}

/** A fetched file by its game path, or null. Used by /api/file after the game folders. */
export async function contentFile(rel: string): Promise<string | null> {
  const safe = safeContentPath(rel);
  if (!safe) return null;
  const full = path.join(CONTENT_DIR, safe.rel);
  try { return (await fsp.stat(full)).isFile() ? full : null; } catch { return null; }
}

// ------------------------------------------------------------------ addresses

const PRIVATE = new net.BlockList();
for (const [a, n] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as [string, number][]) PRIVATE.addSubnet(a, n, 'ipv4');
for (const [a, n] of [
  ['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['64:ff9b::', 96], ['2002::', 16],
] as [string, number][]) PRIVATE.addSubnet(a, n, 'ipv6');

/** Whether an IP address is one on the internet (not this PC, not the local network, not reserved). */
export function isPublicAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return !PRIVATE.check(ip, 'ipv4');
  if (v === 6) {
    // an IPv4 address written as IPv6 (::ffff:10.0.0.1) counts as that IPv4 address
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (m) return isPublicAddress(m[1]);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
    if (hex) {
      const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
      return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return !PRIVATE.check(ip, 'ipv6');
  }
  return false;
}

export interface FetchOptions {
  /** Tests only: allow addresses of this PC. */
  allowLocal?: boolean;
}

/** The address as a URL when it may be fetched from, else a sentence saying why not. */
export function checkAddress(address: string, opts: FetchOptions = {}): URL | string {
  let u: URL;
  try { u = new URL(address); } catch { return 'The download address in the demo is not a web address.'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The download address in the demo is not a web address.';
  if (u.username || u.password) return 'The download address in the demo carries a user name, which is not allowed.';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) return 'The download address in the demo has no host.';
  if (!opts.allowLocal) {
    if (/^localhost$/i.test(host) || /\.localhost$/i.test(host)) return 'The download address in the demo points at this PC.';
    if (net.isIP(host) && !isPublicAddress(host)) return 'The download address in the demo points at this PC or the local network.';
  }
  return u;
}

/** DNS lookup for the connection itself: only addresses on the internet are handed on, so a name
 *  that resolves to this PC or the local network cannot be connected to. */
function guardedLookup(opts: FetchOptions): net.LookupFunction {
  return (hostname, options, callback) => {
    const o = typeof options === 'object' && options ? options : {};
    dns.lookup(hostname, { ...o, all: true }, (err, found) => {
      if (err) { (callback as (e: Error) => void)(err); return; }
      const list = (found as dns.LookupAddress[]).filter((a) => opts.allowLocal || isPublicAddress(a.address));
      if (!list.length) {
        (callback as (e: Error) => void)(new Error('the address points at this PC or the local network'));
        return;
      }
      if ((o as dns.LookupAllOptions).all) (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      else (callback as (e: null, a: string, f: number) => void)(null, list[0].address, list[0].family);
    });
  };
}

// ------------------------------------------------------------------ one file

class FetchError extends Error {}

/**
 * GET url into dest (through "<dest>.part"). Throws FetchError with a short reason: "HTTP 404",
 * "larger than 64 MB", "not a model file". Returns the byte count.
 */
async function download(url: string, dest: string, kind: ServerFileKind, rel: string, limit: number, signal: AbortSignal, opts: FetchOptions, hops = 0): Promise<number> {
  const target = checkAddress(url, opts);
  if (typeof target === 'string') throw new FetchError('address refused');
  const mod = target.protocol === 'https:' ? https : http;
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = mod.get(target, {
      lookup: guardedLookup(opts),
      signal,
      timeout: IDLE_MS,
      headers: { ...GAME_REQUEST_HEADERS, Accept: '*/*', 'Accept-Encoding': 'identity' },
    }, resolve);
    req.on('timeout', () => req.destroy(new FetchError('no answer')));
    req.on('error', reject);
  }).catch((err: unknown) => {
    if ((err as Error)?.name === 'AbortError' || err instanceof FetchError) throw err;
    throw new FetchError(/local network|this PC/.test(String((err as Error)?.message)) ? 'address refused' : 'no connection');
  });
  const status = res.statusCode ?? 0;
  if ([301, 302, 303, 307, 308].includes(status)) {
    res.resume();
    const loc = res.headers.location;
    if (!loc || hops >= REDIRECTS) throw new FetchError('too many redirects');
    let next: string;
    try { next = new URL(loc, target).toString(); } catch { throw new FetchError('bad redirect'); }
    return download(next, dest, kind, rel, limit, signal, opts, hops + 1);
  }
  if (status !== 200) { res.resume(); throw new FetchError(`HTTP ${status}`); }
  const declared = Number(res.headers['content-length'] ?? 0);
  if (declared > limit) { res.destroy(); throw new FetchError(tooLarge(limit)); }

  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const out = createWriteStream(part);
  let bytes = 0;
  let head = Buffer.alloc(0);
  let checked = false;
  try {
    res.setTimeout(IDLE_MS, () => res.destroy(new FetchError('no answer')));
    for await (const chunk of res as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > limit) throw new FetchError(tooLarge(limit));
      if (!checked) {
        head = Buffer.concat([head, chunk.subarray(0, Math.max(0, HEAD_BYTES - head.length))]);
        if (head.length >= HEAD_BYTES) {
          if (!looksLike(kind, head, rel)) throw new FetchError(`not a ${KIND_WORD[kind]} file`);
          checked = true;
        }
      }
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
    }
    if (!checked) throw new FetchError(bytes ? `not a ${KIND_WORD[kind]} file` : 'empty file');
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    await fsp.rename(part, dest);
    return bytes;
  } catch (err) {
    res.destroy();
    out.destroy();
    await fsp.rm(part, { force: true }).catch(() => {});
    if (err instanceof FetchError || (err as Error)?.name === 'AbortError') throw err;
    throw new FetchError('the download broke off');
  }
}

const KIND_WORD: Record<ServerFileKind, string> = { map: 'map', wad: 'texture', model: 'model', sprite: 'sprite', sound: 'sound', sky: 'picture' };
function tooLarge(limit: number): string { return `larger than ${Math.round(limit / (1024 * 1024))} MB`; }

// ------------------------------------------------------------------ jobs

export interface ContentRequestFile { path: string; name: string }
export interface ContentJob {
  id: string;
  state: 'running' | 'done' | 'stopped';
  /** Files asked for and files finished (fetched or failed). */
  total: number;
  done: number;
  bytes: number;
  /** The file being fetched right now, for the progress line. */
  current: string;
  fetched: { path: string; bytes: number }[];
  failed: { path: string; reason: string }[];
}

const jobs = new Map<string, { job: ContentJob; ctrl: AbortController; finished: Promise<void> }>();
let nextJob = 1;

async function readIndex(): Promise<Record<string, { from: string; bytes: number; at: string }>> {
  try {
    const v = JSON.parse(await fsp.readFile(INDEX_FILE, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, { from: string; bytes: number; at: string }> : {};
  } catch { return {}; }
}

/** Which of these game paths no search folder has (`has` = the search of /api/file). */
export async function missingFiles(paths: string[], has: (rel: string) => Promise<boolean>): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths.slice(0, MAX_FILES)) {
    if (typeof p !== 'string') continue;
    const rel = normalizePath(p);
    if (rel && !(await has(rel))) out.push(rel);
  }
  return out;
}

/**
 * Start fetching files from a demo's download address. Each file's `name` (as the server wrote it)
 * must be the same path as `path` apart from case; files of other kinds, and files some folder
 * already has, are skipped without a request.
 */
export function startContentJob(address: string, files: ContentRequestFile[], has: (rel: string) => Promise<boolean>, opts: FetchOptions = {}): ContentJob | string {
  const base = cleanAddress(address);
  const checked = base ? checkAddress(base, opts) : 'The demo names no download address.';
  if (typeof checked === 'string') return checked;
  if (off()) return 'Fetching is off in this test run.';
  const list: { rel: string; kind: ServerFileKind; name: string }[] = [];
  const seen = new Set<string>();
  for (const f of files.slice(0, MAX_FILES)) {
    if (!f || typeof f.path !== 'string' || typeof f.name !== 'string') continue;
    const safe = safeContentPath(f.path);
    if (!safe || seen.has(safe.rel) || normalizePath(f.name) !== safe.rel) continue;
    seen.add(safe.rel);
    list.push({ ...safe, name: f.name });
  }
  const id = `c${nextJob++}-${Date.now().toString(36)}`;
  const job: ContentJob = { id, state: 'running', total: list.length, done: 0, bytes: 0, current: '', fetched: [], failed: [] };
  const ctrl = new AbortController();
  let next = 0;
  const worker = async () => {
    while (next < list.length && !ctrl.signal.aborted) {
      const f = list[next++];
      try {
        if (await has(f.rel)) continue;
        if (job.bytes >= MAX_TOTAL_BYTES) throw new FetchError('the size limit for one demo is reached');
        job.current = f.rel;
        const limit = Math.min(MAX_FILE_BYTES, MAX_TOTAL_BYTES - job.bytes);
        const bytes = await download(fetchUrl(base, f.name), path.join(CONTENT_DIR, f.rel), f.kind, f.rel, limit, ctrl.signal, opts);
        job.bytes += bytes;
        job.fetched.push({ path: f.rel, bytes });
      } catch (err) {
        if (ctrl.signal.aborted) return;
        job.failed.push({ path: f.rel, reason: err instanceof FetchError ? err.message : 'failed' });
      } finally {
        job.done++;
      }
    }
  };
  const finished = Promise.all(Array.from({ length: PARALLEL }, worker)).then(async () => {
    job.state = ctrl.signal.aborted ? 'stopped' : 'done';
    job.current = '';
    if (job.fetched.length) {
      const idx = await readIndex();
      const at = new Date().toISOString();
      for (const f of job.fetched) idx[f.path] = { from: base, bytes: f.bytes, at };
      await fsp.mkdir(path.dirname(INDEX_FILE), { recursive: true });
      await fsp.writeFile(INDEX_FILE, JSON.stringify(idx, null, 2));
    }
    console.log(`[content] ${base}: ${job.fetched.length} fetched (${job.bytes} bytes), ${job.failed.length} failed${ctrl.signal.aborted ? ', stopped' : ''}`);
    setTimeout(() => jobs.delete(id), 10 * 60_000).unref();
  }).catch((err: unknown) => {
    job.state = 'done';
    console.warn('[content] job failed', err);
  });
  jobs.set(id, { job, ctrl, finished });
  return job;
}

/** For tests: resolves when the job has ended. */
export function contentJobFinished(id: string): Promise<void> { return jobs.get(id)?.finished ?? Promise.resolve(); }

/** Stop every running fetch (the program is quitting). */
export function stopAllContentJobs(): void {
  for (const j of jobs.values()) j.ctrl.abort();
}

/** How much is in the folder of fetched files. */
export async function contentUsage(): Promise<{ files: number; bytes: number }> {
  let files = 0, bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    let names: import('node:fs').Dirent[] = [];
    try { names = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const n of names) {
      const full = path.join(dir, n.name);
      if (n.isDirectory()) await walk(full);
      else if (n.isFile()) { files++; try { bytes += (await fsp.stat(full)).size; } catch { /* gone */ } }
    }
  };
  await walk(CONTENT_DIR);
  return { files, bytes };
}

/** Delete every fetched file. Refused while a fetch runs. */
export async function clearContent(): Promise<boolean> {
  for (const j of jobs.values()) if (j.job.state === 'running') return false;
  await fsp.rm(CONTENT_DIR, { recursive: true, force: true });
  await fsp.rm(INDEX_FILE, { force: true });
  return true;
}

// ------------------------------------------------------------------ routes

function sendJson(res: ServerResponse, code: number, body: unknown) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new Error('The body must be JSON');
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new Error('The body is too large');
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

export interface ContentRouteOptions {
  /** The search of /api/file: true when a game folder or the folder of fetched files has the path. */
  has: (rel: string) => Promise<boolean>;
  /** The setting "get missing server files". */
  fetchAllowed: () => Promise<boolean>;
}

export async function contentRoutes(req: IncomingMessage, res: ServerResponse, url: URL, o: ContentRouteOptions): Promise<boolean> {
  if (!url.pathname.startsWith('/api/content/')) return false;
  switch (url.pathname) {
    case '/api/content/check': {
      if (req.method !== 'POST') { sendJson(res, 405, { error: 'POST only' }); return true; }
      let body: { files?: unknown };
      try { body = await readJson(req, 2 * 1024 * 1024) as { files?: unknown }; } catch (e) { sendJson(res, 400, { error: (e as Error).message }); return true; }
      const files = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === 'string') : [];
      sendJson(res, 200, { missing: await missingFiles(files, o.has), fetchAllowed: await o.fetchAllowed() && !off() });
      return true;
    }
    case '/api/content/fetch': {
      if (req.method !== 'POST') { sendJson(res, 405, { error: 'POST only' }); return true; }
      let body: { address?: unknown; files?: unknown };
      try { body = await readJson(req, 2 * 1024 * 1024) as { address?: unknown; files?: unknown }; } catch (e) { sendJson(res, 400, { error: (e as Error).message }); return true; }
      if (!(await o.fetchAllowed())) { sendJson(res, 409, { error: 'Getting missing server files is switched off in Settings.' }); return true; }
      const job = startContentJob(String(body.address ?? ''), Array.isArray(body.files) ? body.files as ContentRequestFile[] : [], o.has);
      if (typeof job === 'string') { sendJson(res, 422, { error: job }); return true; }
      sendJson(res, 200, job);
      return true;
    }
    case '/api/content/job': {
      const j = jobs.get(url.searchParams.get('id') ?? '');
      if (!j) { sendJson(res, 404, { error: 'no such job' }); return true; }
      sendJson(res, 200, j.job);
      return true;
    }
    case '/api/content/cancel': {
      if (req.method !== 'POST') { sendJson(res, 405, { error: 'POST only' }); return true; }
      jobs.get(url.searchParams.get('id') ?? '')?.ctrl.abort();
      res.statusCode = 204;
      res.end();
      return true;
    }
    case '/api/content/cache': {
      if (req.method === 'DELETE') {
        if (!(await clearContent())) { sendJson(res, 409, { error: 'Files are being fetched right now. Try again when the demo has opened.' }); return true; }
        sendJson(res, 200, { files: 0, bytes: 0 });
        return true;
      }
      sendJson(res, 200, await contentUsage());
      return true;
    }
  }
  sendJson(res, 404, { error: 'unknown endpoint ' + url.pathname });
  return true;
}
