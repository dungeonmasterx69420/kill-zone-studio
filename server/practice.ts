// The Trainer's practice config (docs/DESIGN.md, "The practice config"): the one file the program
// writes into the game folder, cstrike\kz_practice.cfg, and only when the player presses Save.
//
//   GET  /api/trainer/practice   where the file goes and whether one is there: { path, state }
//                                (state: none, ours = written by this program, other)
//   PUT  /api/trainer/practice   { text } writes it, after checkPracticeCfg; refuses (409) to
//                                replace a file that does not start with the program's marker
//
// The name is fixed here; the page cannot choose another file or folder.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { checkPracticeCfg, PRACTICE_CFG_NAME, writtenByUs } from '../src/trainer/practicecfg.ts';

export const PRACTICE_PATH = '/api/trainer/practice';

export type PracticeFileState = 'none' | 'ours' | 'other';

function json(res: ServerResponse, code: number, body: unknown): void {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export const practiceFile = (gameDir: string): string => path.join(gameDir, 'cstrike', PRACTICE_CFG_NAME);

/** none, ours (its first line is the marker) or other (anything else, also a folder). */
export async function practiceState(file: string): Promise<PracticeFileState> {
  let st;
  try { st = await fsp.lstat(file); } catch { return 'none'; }
  if (!st.isFile()) return 'other';
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(512);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return writtenByUs(buf.subarray(0, bytesRead).toString('utf8')) ? 'ours' : 'other';
  } finally { await fh.close(); }
}

/** Writes the practice config. Throws with a message for the page. */
export async function writePractice(gameDir: string, text: string): Promise<{ path: string }> {
  const bad = checkPracticeCfg(text);
  if (bad) throw Object.assign(new Error(bad), { status: 400 });
  const dir = path.join(gameDir, 'cstrike');
  try { if (!(await fsp.stat(dir)).isDirectory()) throw new Error(); } catch {
    throw Object.assign(new Error(`There is no cstrike folder in ${gameDir}. Choose the game folder in Settings.`), { status: 404 });
  }
  const file = practiceFile(gameDir);
  const state = await practiceState(file);
  if (state === 'other') {
    throw Object.assign(new Error(`${file} was not written by this program, so it is left as it is. Move or rename it to save a new practice config.`), { status: 409 });
  }
  // a new file: "wx" fails if one appeared in the meantime; ours: replaced
  await fsp.writeFile(file, text, { encoding: 'utf8', flag: state === 'none' ? 'wx' : 'w' });
  return { path: file };
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw Object.assign(new Error('The practice config is too long.'), { status: 413 });
    chunks.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {
    throw Object.assign(new Error('The body must be JSON.'), { status: 400 });
  }
}

export async function practiceRoutes(req: IncomingMessage, res: ServerResponse, url: URL, gameDir: () => Promise<string>): Promise<boolean> {
  if (url.pathname !== PRACTICE_PATH) return false;
  try {
    if (req.method === 'GET') {
      const file = practiceFile(await gameDir());
      json(res, 200, { path: file, state: await practiceState(file) });
    } else if (req.method === 'PUT') {
      // JSON only: another site cannot send that without a CORS preflight, which is never allowed
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) { json(res, 415, { error: 'The body must be JSON.' }); return true; }
      const body = await readJson(req, 32 * 1024) as { text?: unknown };
      json(res, 200, await writePractice(await gameDir(), typeof body?.text === 'string' ? body.text : ''));
    } else {
      json(res, 405, { error: `${PRACTICE_PATH} takes GET or PUT` });
    }
  } catch (err) {
    const e = err as Error & { status?: number; code?: string };
    const status = e.status ?? (e.code === 'EEXIST' ? 409 : 500);
    const message = e.code === 'EEXIST' ? 'A kz_practice.cfg appeared while saving; it was left as it is.' : e.status ? e.message : `Could not write the practice config: ${e.message}`;
    json(res, status, { error: message });
  }
  return true;
}
