// Video export, two ways:
// 1. File export (default): the page encodes and muxes the MP4 itself (WebCodecs) and streams the
//    bytes here as they are made. The file is written in place as "<name>.mp4.part" in
//    StudioConfig.outputDir and renamed when finished; cancel deletes it. Routes /api/export/file/*.
// 2. ffmpeg fallback (pages without H.264 encoding): frames arrive as JPEG/PNG over HTTP (possibly
//    out of order), are piped in index order into ffmpeg (image2pipe -> libx264 crf 18 yuv420p), the
//    WAV sound track is muxed as AAC 192k. Temp files live in data/tmp/<pid>-<id>/ and are removed
//    when the export ends or is cancelled.
// Either way the MP4 lands in StudioConfig.outputDir under a safe, unique name.
import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fsp, createWriteStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';

export interface ExportBegin { name: string; width: number; height: number; fps: number; frameFormat: 'jpeg' | 'png'; crf?: number }
export interface ExportFileBegin { name: string; info?: string }

import { DATA_DIR } from './paths.ts';
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
/** Frames that wait for an earlier frame are kept in memory up to this many bytes. */
const MAX_PENDING_BYTES = 1536 * 1024 * 1024;
const IDLE_MS = 10 * 60 * 1000;

interface Session {
  id: string;
  req: Required<ExportBegin>;
  dir: string;
  videoFile: string;
  audioFile: string | null;
  ff: ChildProcess;
  stderr: string;
  exit: Promise<number>;
  next: number;
  pending: Map<number, Buffer>;
  pendingBytes: number;
  lastFrame: Buffer | null;
  gapFrames: number;
  chain: Promise<void>;
  failed: Error | null;
  lastActivity: number;
  finishing: boolean;
}

const sessions = new Map<string, Session>();
let cleaned = false;
let idleTimer: ReturnType<typeof setInterval> | null = null;

/** A file export: the MP4 is made in the page and written here as it arrives. */
interface FileSession {
  id: string;
  name: string;
  info: string;
  finalPath: string;
  partPath: string;
  /** data/tmp/<pid>-<id>.part.json names the partial file, so a later server can delete it after a crash */
  marker: string;
  fh: FileHandle;
  size: number;
  chain: Promise<void>;
  lastActivity: number;
  closing: boolean;
  started: number;
}

const fileSessions = new Map<string, FileSession>();
/** Largest body for one append (the page sends a few MB at a time). */
const MAX_APPEND_BYTES = 64 * 1024 * 1024;

export function activeExportCount(): number { return sessions.size + fileSessions.size; }

/** Stops every running export and deletes its partial files (the program is quitting, or the page
 *  that made them is gone). Returns how many were stopped. */
export async function cancelAllExports(): Promise<number> {
  const all = [...sessions.values()].filter((s) => !s.finishing);
  const files = [...fileSessions.values()].filter((s) => !s.closing);
  await Promise.all([
    ...all.map((s) => cancelSession(s, 'cancel')),
    ...files.map((s) => cancelFileSession(s, 'cancel')),
  ]);
  return all.length + files.length;
}

/** Removes partial files and temp folders left by servers that are no longer running (call once at
 *  start; it also runs before the first export). */
export function cleanStaleExports(): Promise<void> { return cleanStale(); }

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

// ------------------------------------------------------------------ helpers

/** File name for Windows: no reserved characters or names, no trailing dots, at most 120 chars. */
export function sanitizeFileName(name: string): string {
  let n = String(name ?? '').replace(/\.mp4$/i, '');
  n = n.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
  n = n.replace(/[. ]+$/g, '').replace(/^[. ]+/g, '');
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(n)) n = '_' + n;
  if (n.length > 120) n = n.slice(0, 120).trim();
  return n || 'highlight';
}

async function exists(p: string): Promise<boolean> {
  try { await fsp.access(p); return true; } catch { return false; }
}

/** "name.mp4", or "name (2).mp4", "name (3).mp4" ... when taken (a "name.mp4.part" of a running
 *  export counts as taken). */
export async function uniquePath(dir: string, base: string, ext = '.mp4'): Promise<string> {
  for (let i = 1; i < 10000; i++) {
    const p = path.join(dir, i === 1 ? `${base}${ext}` : `${base} (${i})${ext}`);
    if (!(await exists(p)) && !(await exists(p + '.part'))) return p;
  }
  throw new HttpError(500, `No free file name for ${base}${ext}`);
}

/** Like uniquePath, and creates "<path>.part" (exclusive) so no other export takes the name. */
async function reservePath(dir: string, base: string): Promise<{ finalPath: string; partPath: string; fh: FileHandle }> {
  for (let tries = 0; tries < 50; tries++) {
    const finalPath = await uniquePath(dir, base);
    const partPath = finalPath + '.part';
    try {
      const fh = await fsp.open(partPath, 'wx');
      return { finalPath, partPath, fh };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw new HttpError(500, `Cannot create ${partPath}: ${(err as Error).message}`);
    }
  }
  throw new HttpError(500, `No free file name for ${base}.mp4`);
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Remove temp folders left by servers that are no longer running. */
async function cleanStale(): Promise<void> {
  if (cleaned) return;
  cleaned = true;
  let names: string[] = [];
  try { names = await fsp.readdir(TMP_DIR); } catch { return; }
  for (const n of names) {
    const pid = Number(n.split('-')[0]);
    if (pid && pid !== process.pid && processAlive(pid)) continue;
    if (pid === process.pid && [...sessions.values()].some((s) => s.dir.endsWith(n))) continue;
    if (n.endsWith('.part.json')) {
      // partial MP4 of a file export that never finished
      if (pid === process.pid && [...fileSessions.values()].some((s) => s.marker.endsWith(n))) continue;
      try {
        const { part } = JSON.parse(await fsp.readFile(path.join(TMP_DIR, n), 'utf8')) as { part?: unknown };
        if (typeof part === 'string' && part.endsWith('.mp4.part')) {
          await fsp.rm(part, { force: true });
          console.log(`[export] removed the partial file of an export that did not finish: ${part}`);
        }
      } catch { /* unreadable marker */ }
    }
    await fsp.rm(path.join(TMP_DIR, n), { recursive: true, force: true }).catch(() => {});
  }
}

/** Cancels exports that have had no request for IDLE_MS. */
function startIdleTimer(): void {
  idleTimer ??= setInterval(() => {
    const now = Date.now();
    for (const x of sessions.values()) if (now - x.lastActivity > IDLE_MS && !x.finishing) void cancelSession(x, 'idle');
    for (const x of fileSessions.values()) if (now - x.lastActivity > IDLE_MS && !x.closing) void cancelFileSession(x, 'idle');
    if (!sessions.size && !fileSessions.size && idleTimer) { clearInterval(idleTimer); idleTimer = null; }
  }, 30_000);
  idleTimer.unref?.();
}

function runFfmpeg(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    p.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d.toString('utf8')).slice(-8000); });
    p.on('error', (err) => resolve({ code: -1, stderr: `ffmpeg could not start: ${err.message}` }));
    p.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new HttpError(413, `Body larger than ${limit} bytes`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function noContent(res: ServerResponse): void {
  res.statusCode = 204;
  res.end();
}

function getSession(url: URL): Session {
  const id = url.searchParams.get('id') ?? '';
  const s = sessions.get(id);
  if (!s) throw new HttpError(404, `No export with id "${id}" (finished, cancelled or timed out)`);
  s.lastActivity = Date.now();
  return s;
}

// ------------------------------------------------------------------ ffmpeg stdin

function writeFrame(s: Session, buf: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (s.failed) { reject(s.failed); return; }
    const stdin = s.ff.stdin!;
    if (stdin.destroyed || !stdin.writable) { reject(new Error('ffmpeg is not accepting frames')); return; }
    const ok = stdin.write(buf);
    s.lastFrame = buf;
    if (ok) { resolve(); return; }
    const done = () => { stdin.off('drain', done); stdin.off('close', done); s.failed ? reject(s.failed) : resolve(); };
    stdin.on('drain', done);
    stdin.on('close', done);
  });
}

/** Write every frame that is next in line. */
async function pump(s: Session): Promise<void> {
  while (s.pending.has(s.next)) {
    const buf = s.pending.get(s.next)!;
    s.pending.delete(s.next);
    s.pendingBytes -= buf.length;
    s.next++;
    await writeFrame(s, buf);
  }
}

function enqueue<T>(s: Session, fn: () => Promise<T>): Promise<T> {
  const p = s.chain.then(fn);
  s.chain = p.then(() => {}, () => {});
  return p;
}

// ------------------------------------------------------------------ endpoints

/** The begin routes take JSON only: a page on another site cannot send that without asking first
 *  (CORS preflight), which this server never allows. */
function requireJson(req: IncomingMessage): void {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'The body must be JSON (Content-Type: application/json)');
}

/** \\server\share and //server/share paths: Windows would contact that computer to read them. */
export function isNetworkPath(p: string): boolean {
  return /^[\\/]{2}/.test(p);
}

async function begin(req: IncomingMessage, res: ServerResponse): Promise<void> {
  requireJson(req);
  await cleanStale();
  let body: Partial<ExportBegin>;
  try { body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Body must be JSON'); }
  const width = Math.round(Number(body.width)), height = Math.round(Number(body.height)), fps = Number(body.fps);
  if (!(width >= 16 && width <= 7680 && height >= 16 && height <= 4320)) throw new HttpError(400, `Bad size ${body.width}x${body.height}`);
  if (!(fps > 0 && fps <= 240)) throw new HttpError(400, `Bad fps ${body.fps}`);
  if (body.frameFormat !== 'jpeg' && body.frameFormat !== 'png') throw new HttpError(400, 'frameFormat must be "jpeg" or "png"');
  const crf = body.crf === undefined ? 18 : Math.round(Number(body.crf));
  if (!(crf >= 0 && crf <= 51)) throw new HttpError(400, `Bad crf ${body.crf}`);
  const r: Required<ExportBegin> = { name: String(body.name ?? 'highlight'), width, height, fps, frameFormat: body.frameFormat, crf };

  const id = crypto.randomBytes(8).toString('hex');
  const dir = path.join(TMP_DIR, `${process.pid}-${id}`);
  await fsp.mkdir(dir, { recursive: true });
  const videoFile = path.join(dir, 'video.mp4');
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', r.frameFormat === 'png' ? 'png' : 'mjpeg', '-i', 'pipe:0',
    // libx264 + yuv420p need even sizes
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv,format=yuv420p', '-color_range', 'tv',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-movflags', '+faststart', videoFile,
  ];
  const ff = spawn(FFMPEG, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  const s: Session = {
    id, req: r, dir, videoFile, audioFile: null, ff, stderr: '',
    exit: new Promise<number>((resolve) => {
      ff.on('close', (code) => resolve(code ?? -1));
      ff.on('error', (err) => { s.failed = new Error(`ffmpeg could not start: ${err.message}`); resolve(-1); });
    }),
    next: 0, pending: new Map(), pendingBytes: 0, lastFrame: null, gapFrames: 0,
    chain: Promise.resolve(), failed: null, lastActivity: Date.now(), finishing: false,
  };
  ff.stderr!.on('data', (d: Buffer) => { s.stderr = (s.stderr + d.toString('utf8')).slice(-8000); });
  ff.stdin!.on('error', (err) => { s.failed ??= new Error(`ffmpeg stopped reading frames (${err.message}). ${s.stderr.trim()}`); });
  ff.on('close', (code) => {
    if (!s.finishing && !s.failed) s.failed = new Error(`ffmpeg exited early (code ${code}). ${s.stderr.trim()}`);
  });
  sessions.set(id, s);
  startIdleTimer();
  console.log(`[export] ${id} begin "${r.name}" ${width}x${height} @ ${fps} fps, ${r.frameFormat}, crf ${crf}`);
  sendJson(res, 200, { id });
}

async function frame(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const s = getSession(url);
  const n = Number(url.searchParams.get('n'));
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `Bad frame index ${url.searchParams.get('n')}`);
  const buf = await readBody(req, 64 * 1024 * 1024);
  const isJpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47;
  if ((s.req.frameFormat === 'jpeg' && !isJpeg) || (s.req.frameFormat === 'png' && !isPng)) {
    throw new HttpError(400, `Frame ${n} is not a ${s.req.frameFormat.toUpperCase()} image`);
  }
  if (s.failed) throw new HttpError(500, s.failed.message);
  if (s.finishing) throw new HttpError(409, 'The export is already finishing');
  if (n < s.next || s.pending.has(n)) { noContent(res); return; } // repeated frame: already have it
  if (s.pendingBytes + buf.length > MAX_PENDING_BYTES) throw new HttpError(429, `Too many frames ahead of frame ${s.next}; send earlier frames first`);
  s.pending.set(n, buf);
  s.pendingBytes += buf.length;
  if (n !== s.next) { noContent(res); return; } // waits for an earlier frame
  await enqueue(s, () => pump(s));
  noContent(res);
}

async function audio(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const s = getSession(url);
  const file = path.join(s.dir, 'audio.wav');
  const out = createWriteStream(file);
  let head: Buffer | null = null;
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    req.on('data', (c: Buffer) => {
      if (!head) head = c.subarray(0, 12);
      size += c.length;
    });
    req.pipe(out);
    out.on('finish', () => resolve());
    out.on('error', reject);
    req.on('error', reject);
  });
  const h = head as Buffer | null;
  if (!h || size < 44 || h.toString('latin1', 0, 4) !== 'RIFF' || h.toString('latin1', 8, 12) !== 'WAVE') {
    await fsp.rm(file, { force: true });
    throw new HttpError(400, 'The sound track is not a WAV file');
  }
  s.audioFile = file;
  noContent(res);
}

async function end(res: ServerResponse, url: URL, outputDir: () => Promise<string>): Promise<void> {
  const s = getSession(url);
  if (s.finishing) throw new HttpError(409, 'The export is already finishing');
  s.finishing = true;
  try {
    await s.chain;
    // frames that never arrived: repeat the previous picture so the timing stays right
    if (s.pending.size) {
      const last = Math.max(...s.pending.keys());
      while (s.next <= last) {
        if (s.pending.has(s.next)) {
          await pump(s);
        } else {
          if (!s.lastFrame) { s.next++; continue; }
          s.gapFrames++;
          s.next++;
          await writeFrame(s, s.lastFrame);
        }
      }
    }
    const frames = s.next;
    if (!s.lastFrame) throw new HttpError(400, 'No frames were sent');
    s.ff.stdin!.end();
    const code = await s.exit;
    if (code !== 0) throw new Error(`ffmpeg failed (code ${code}): ${s.stderr.trim() || s.failed?.message || 'no message'}`);

    const outDir = await outputDir();
    if (!path.isAbsolute(outDir)) throw new HttpError(400, `The video folder must be a full path (now "${outDir}"); change it in Settings`);
    await fsp.mkdir(outDir, { recursive: true });
    const finalPath = await uniquePath(outDir, sanitizeFileName(s.req.name));
    const partPath = finalPath + '.part';
    const duration = frames / s.req.fps;
    if (s.audioFile) {
      const mux = await runFfmpeg([
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', s.videoFile, '-i', s.audioFile,
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
        '-t', duration.toFixed(3),
        '-movflags', '+faststart', '-f', 'mp4', partPath,
      ]);
      if (mux.code !== 0) {
        await fsp.rm(partPath, { force: true });
        throw new Error(`Adding the sound track failed (code ${mux.code}): ${mux.stderr.trim()}`);
      }
    } else {
      await fsp.copyFile(s.videoFile, partPath);
    }
    await fsp.rename(partPath, finalPath);
    console.log(`[export] ${s.id} done: ${frames} frames (${s.gapFrames} repeated for missing frames), ${s.audioFile ? 'with' : 'without'} sound -> ${finalPath}`);
    sendJson(res, 200, { file: finalPath, frames, missingFrames: s.gapFrames, duration });
  } finally {
    sessions.delete(s.id);
    if (!s.ff.killed && s.ff.exitCode === null) s.ff.kill();
    await fsp.rm(s.dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function cancelSession(s: Session, why: string): Promise<void> {
  sessions.delete(s.id);
  s.failed ??= new Error(`Export ${why === 'idle' ? 'timed out' : 'cancelled'}`);
  try { s.ff.stdin?.destroy(); } catch { /* already closed */ }
  if (s.ff.exitCode === null) s.ff.kill();
  await s.exit.catch(() => -1);
  await fsp.rm(s.dir, { recursive: true, force: true }).catch(() => {});
  console.log(`[export] ${s.id} ${why === 'idle' ? 'timed out after 10 minutes without frames' : 'cancelled'}, temp files removed`);
}

async function cancel(res: ServerResponse, url: URL): Promise<void> {
  const id = url.searchParams.get('id') ?? '';
  const s = sessions.get(id);
  if (s) await cancelSession(s, 'cancel');
  noContent(res);
}

// ------------------------------------------------------------------ file export endpoints

function getFileSession(url: URL): FileSession {
  const id = url.searchParams.get('id') ?? '';
  const s = fileSessions.get(id);
  if (!s) throw new HttpError(404, `No file export with id "${id}" (finished, cancelled or timed out)`);
  s.lastActivity = Date.now();
  return s;
}

/** Runs file operations of one export one after another. */
function enqueueFile<T>(s: FileSession, fn: () => Promise<T>): Promise<T> {
  const p = s.chain.then(fn);
  s.chain = p.then(() => {}, () => {});
  return p;
}

async function writeAt(fh: FileHandle, buf: Buffer, position: number): Promise<void> {
  let done = 0;
  while (done < buf.length) {
    const { bytesWritten } = await fh.write(buf, done, buf.length - done, position + done);
    if (bytesWritten <= 0) throw new Error('the disk accepted no bytes');
    done += bytesWritten;
  }
}

function offsetParam(url: URL): number {
  const raw = url.searchParams.get('at');
  const at = Number(raw);
  if (raw === null || !Number.isSafeInteger(at) || at < 0) throw new HttpError(400, `Bad file offset ${raw}`);
  return at;
}

async function fileBegin(req: IncomingMessage, res: ServerResponse, outputDir: () => Promise<string>): Promise<void> {
  requireJson(req);
  await cleanStale();
  let body: Partial<ExportFileBegin>;
  try { body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Body must be JSON'); }
  const outDir = await outputDir();
  if (!path.isAbsolute(outDir)) throw new HttpError(400, `The video folder must be a full path (now "${outDir}"); change it in Settings`);
  try { await fsp.mkdir(outDir, { recursive: true }); } catch (err) { throw new HttpError(500, `Cannot create the video folder ${outDir}: ${(err as Error).message}`); }
  const name = sanitizeFileName(String(body.name ?? 'highlight'));
  const { finalPath, partPath, fh } = await reservePath(outDir, name);
  const id = crypto.randomBytes(8).toString('hex');
  const marker = path.join(TMP_DIR, `${process.pid}-${id}.part.json`);
  try {
    await fsp.mkdir(TMP_DIR, { recursive: true });
    await fsp.writeFile(marker, JSON.stringify({ part: partPath }));
  } catch (err) {
    console.warn(`[export] could not write ${marker}: ${(err as Error).message}`);
  }
  const s: FileSession = {
    id, name, info: String(body.info ?? '').slice(0, 200), finalPath, partPath, marker, fh, size: 0,
    chain: Promise.resolve(), lastActivity: Date.now(), closing: false, started: Date.now(),
  };
  fileSessions.set(id, s);
  startIdleTimer();
  console.log(`[export] ${id} file begin "${name}"${s.info ? ` (${s.info})` : ''} -> ${partPath}`);
  sendJson(res, 200, { id, file: finalPath });
}

/** Appends bytes; `at` must equal the bytes written so far (catches lost or repeated requests). */
async function fileAppend(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const s = getFileSession(url);
  const at = offsetParam(url);
  const buf = await readBody(req, MAX_APPEND_BYTES);
  if (s.closing) throw new HttpError(409, 'The export is already finishing');
  await enqueueFile(s, async () => {
    if (at !== s.size) throw new HttpError(409, `Append at byte ${at}, but the file has ${s.size} bytes`);
    try { await writeAt(s.fh, buf, at); } catch (err) { throw new HttpError(500, `Writing ${s.partPath} failed: ${(err as Error).message}`); }
    s.size += buf.length;
  });
  noContent(res);
}

/** Rewrites bytes already written (the MP4 moov and mdat size at the end). */
async function fileWrite(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const s = getFileSession(url);
  const at = offsetParam(url);
  const buf = await readBody(req, MAX_APPEND_BYTES);
  if (s.closing) throw new HttpError(409, 'The export is already finishing');
  await enqueueFile(s, async () => {
    if (at + buf.length > s.size) throw new HttpError(400, `Write at ${at}..${at + buf.length} is past the end of the file (${s.size} bytes)`);
    try { await writeAt(s.fh, buf, at); } catch (err) { throw new HttpError(500, `Writing ${s.partPath} failed: ${(err as Error).message}`); }
  });
  noContent(res);
}

async function fileFinish(res: ServerResponse, url: URL): Promise<void> {
  const s = getFileSession(url);
  if (s.closing) throw new HttpError(409, 'The export is already finishing');
  s.closing = true;
  let finalPath: string | null = null;
  try {
    await s.chain;
    if (!s.size) throw new HttpError(400, 'No bytes were sent');
    await s.fh.close();
    finalPath = s.finalPath;
    // the name was reserved by the .part file; take another if something else appeared under it
    if (await exists(finalPath)) finalPath = await uniquePath(path.dirname(s.finalPath), path.basename(s.finalPath, '.mp4'));
    await fsp.rename(s.partPath, finalPath);
    const secs = (Date.now() - s.started) / 1000;
    console.log(`[export] ${s.id} file done: ${s.size} bytes in ${secs.toFixed(1)} s -> ${finalPath}`);
    sendJson(res, 200, { file: finalPath, bytes: s.size });
  } catch (err) {
    finalPath = null;
    throw err;
  } finally {
    fileSessions.delete(s.id);
    await fsp.rm(s.marker, { force: true }).catch(() => {});
    if (!finalPath) {
      await s.fh.close().catch(() => {});
      await fsp.rm(s.partPath, { force: true }).catch(() => {});
    }
  }
}

async function cancelFileSession(s: FileSession, why: string): Promise<void> {
  fileSessions.delete(s.id);
  s.closing = true;
  await s.chain;
  await s.fh.close().catch(() => {});
  await fsp.rm(s.partPath, { force: true }).catch((err: unknown) => console.warn(`[export] could not delete ${s.partPath}: ${(err as Error).message}`));
  await fsp.rm(s.marker, { force: true }).catch(() => {});
  console.log(`[export] ${s.id} file ${why === 'idle' ? 'timed out after 10 minutes without data' : 'cancelled'}, ${s.partPath} deleted`);
}

async function fileCancel(res: ServerResponse, url: URL): Promise<void> {
  const s = fileSessions.get(url.searchParams.get('id') ?? '');
  // an export that is finishing completes (or cleans up after itself) on its own
  if (s && !s.closing) await cancelFileSession(s, 'cancel');
  noContent(res);
}

/** Explorer with the file selected. ?dry=1 returns the command instead of running it. */
async function reveal(res: ServerResponse, url: URL): Promise<void> {
  const p = url.searchParams.get('path') ?? '';
  if (!path.isAbsolute(p) || p.includes('"')) throw new HttpError(400, 'path must be an absolute file path');
  if (isNetworkPath(p)) throw new HttpError(400, 'Network paths cannot be shown in Explorer');
  let st;
  try { st = await fsp.stat(p); } catch { throw new HttpError(404, `No such file: ${p}`); }
  const target = path.normalize(p);
  const args = st.isDirectory() ? `"${target}"` : `/select,"${target}"`;
  if (url.searchParams.get('dry') === '1') { sendJson(res, 200, { command: `explorer.exe ${args}` }); return; }
  const child = spawn('explorer.exe', [args], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  noContent(res);
}

// ------------------------------------------------------------------ demo file exports

/** File types a demo export may save. */
const SAVE_EXTS = new Set(['.dem', '.zip']);
/** Largest demo or zip of demos accepted (a whole HLTV match is about 100 MB). */
const MAX_SAVE_BYTES = 1024 * 1024 * 1024;

async function videoFolder(outputDir: () => Promise<string>): Promise<string> {
  const outDir = await outputDir();
  if (!path.isAbsolute(outDir)) throw new HttpError(400, `The video folder must be a full path (now "${outDir}"); change it in Settings`);
  try { await fsp.mkdir(outDir, { recursive: true }); } catch (err) { throw new HttpError(500, `Cannot create the video folder ${outDir}: ${(err as Error).message}`); }
  return outDir;
}

/** POST /api/export/save?name=<base>&ext=.dem|.zip with the file as the body: writes it to the video
 *  folder under a free name ("name.dem", "name (2).dem" ...) and answers { file }. */
async function saveFile(req: IncomingMessage, res: ServerResponse, url: URL, outputDir: () => Promise<string>): Promise<void> {
  const ext = (url.searchParams.get('ext') ?? '').toLowerCase();
  if (!SAVE_EXTS.has(ext)) throw new HttpError(400, `Only ${[...SAVE_EXTS].join(' and ')} files can be saved here`);
  const outDir = await videoFolder(outputDir);
  const body = await readBody(req, MAX_SAVE_BYTES);
  if (!body.length) throw new HttpError(400, 'No bytes were sent');
  if (ext === '.dem' && body.subarray(0, 6).toString('latin1') !== 'HLDEMO') throw new HttpError(400, 'That is not a demo file');
  if (ext === '.zip' && body.readUInt32LE(0) !== 0x04034b50) throw new HttpError(400, 'That is not a zip file');
  const name = sanitizeFileName(String(url.searchParams.get('name') ?? 'highlight'));
  for (let tries = 0; tries < 50; tries++) {
    const file = await uniquePath(outDir, name, ext);
    try {
      await fsp.writeFile(file, body, { flag: 'wx' });
      console.log(`[export] saved ${body.length} bytes -> ${file}`);
      sendJson(res, 200, { file });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw new HttpError(500, `Cannot write ${file}: ${(err as Error).message}`);
    }
  }
  throw new HttpError(500, `No free file name for ${name}${ext}`);
}

/** POST /api/export/sidecar?for=<a .dem in the video folder> with JSON: writes "<name>.studio.json"
 *  next to that demo. */
async function saveSidecar(req: IncomingMessage, res: ServerResponse, url: URL, outputDir: () => Promise<string>): Promise<void> {
  requireJson(req);
  const outDir = path.resolve(await videoFolder(outputDir));
  const demo = path.resolve(String(url.searchParams.get('for') ?? ''));
  if (path.dirname(demo).toLowerCase() !== outDir.toLowerCase() || path.extname(demo).toLowerCase() !== '.dem') {
    throw new HttpError(400, 'A sidecar can only go next to a demo in the video folder');
  }
  if (!(await exists(demo))) throw new HttpError(404, `No such demo: ${demo}`);
  const body = await readBody(req, 4 * 1024 * 1024);
  try { JSON.parse(body.toString('utf8')); } catch { throw new HttpError(400, 'Body must be JSON'); }
  const file = demo.slice(0, -4) + '.studio.json';
  await fsp.writeFile(file, body);
  sendJson(res, 200, { file });
}

/** Routes for server/api.ts. Returns false when the path is not an export route.
 *  outputDir gives StudioConfig.outputDir (read when a file export begins, or when an ffmpeg
 *  export ends). */
export async function handleExportRoutes(req: IncomingMessage, res: ServerResponse, url: URL, outputDir: () => Promise<string>): Promise<boolean> {
  const route = url.pathname;
  if (!route.startsWith('/api/export/') && route !== '/api/reveal') return false;
  if (route === '/api/export/ffmpeg') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(res, 405, { error: `${route} needs GET` }); return true; }
    sendJson(res, 200, { available: await ffmpegAvailable() });
    return true;
  }
  if (req.method !== 'POST') { sendJson(res, 405, { error: `${route} needs POST` }); return true; }
  try {
    switch (route) {
      case '/api/export/begin': await begin(req, res); return true;
      case '/api/export/frame': await frame(req, res, url); return true;
      case '/api/export/audio': await audio(req, res, url); return true;
      case '/api/export/end': await end(res, url, outputDir); return true;
      case '/api/export/cancel': await cancel(res, url); return true;
      case '/api/export/file/begin': await fileBegin(req, res, outputDir); return true;
      case '/api/export/file/append': await fileAppend(req, res, url); return true;
      case '/api/export/file/write': await fileWrite(req, res, url); return true;
      case '/api/export/file/finish': await fileFinish(res, url); return true;
      case '/api/export/file/cancel': await fileCancel(res, url); return true;
      case '/api/reveal': await reveal(res, url); return true;
      case '/api/export/save': await saveFile(req, res, url, outputDir); return true;
      case '/api/export/sidecar': await saveSidecar(req, res, url, outputDir); return true;
    }
    sendJson(res, 404, { error: `unknown endpoint ${route}` });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error(`[export] ${route}:`, (err as Error).message);
    if (!res.headersSent) sendJson(res, status, { error: (err as Error).message });
    else res.end();
  }
  return true;
}

let ffmpegProbe: Promise<boolean> | null = null;

/** True when ffmpeg can be started (GET /api/export/ffmpeg; the fallback export needs it). Asked
 *  once per server run: FFMPEG and PATH do not change while it runs. */
export function ffmpegAvailable(): Promise<boolean> {
  ffmpegProbe ??= new Promise<boolean>((resolve) => {
    let p: ChildProcess;
    try {
      p = spawn(FFMPEG, ['-hide_banner', '-version'], { stdio: 'ignore', windowsHide: true });
    } catch {
      resolve(false);
      return;
    }
    // a program that does not answer within 15 s is no use for exports either
    const timer = setTimeout(() => { p.kill(); resolve(false); }, 15_000);
    p.on('error', () => { clearTimeout(timer); resolve(false); });
    p.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
  return ffmpegProbe;
}
