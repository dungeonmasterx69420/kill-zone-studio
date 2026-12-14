// The render queue as data: what an entry holds, the changes of the list, reading a saved queue
// back safely, and the words the Export screen shows for an entry.
// No DOM and no storage here (see ./queuerun.ts and ./queuestore.ts): runs in Node for the tests.
import { outputText, readOutput } from '../clips/output.ts';
import type { DemoPart } from '../highlights/demoexport.ts';
import type { RenderJob } from '../highlights/types.ts';

/** Where an entry stands. A queue that was rendering when the program closed comes back with
 *  that entry waiting. */
export type QueueState = 'waiting' | 'rendering' | 'done' | 'failed' | 'cancelled';

/** What an entry makes: a video, or demo files cut from its demo. */
export type QueueFormat = 'mp4' | 'dem';

/**
 * One export waiting in the queue. It is a copy of what the Export screen showed when it was
 * added: the render job (a video) or the demo parts (demo files) hold every clip, edit and
 * setting, so nothing done to the project afterwards changes the entry.
 */
export interface QueueEntry {
  /** "q-<random>" */
  id: string;
  /** What it is, as the list shows it and as the file is named: "rook round 14 3K". */
  name: string;
  format: QueueFormat;
  /** The demo it is made from: the path the demo list gave, or the file's name for a demo that
   *  was dropped into the window. */
  demoPath: string;
  /** The demo's file name, for the list. */
  demoName: string;
  /** False for a demo dropped into the window as a file: the program has no path to open it
   *  from, so the entry can only be rendered while that demo is the open one. */
  reopen: boolean;
  /** Bytes of the demo file when it is known (a dropped file), to tell two files of one name apart. */
  demoSize: number;
  /** A video: the frozen render job. */
  job: RenderJob | null;
  /** Demo files: the frozen parts, in order (several become one .zip). */
  parts: DemoPart[] | null;
  state: QueueState;
  /** 0..1 while rendering. */
  progress: number;
  /** The file it made, once done. */
  file: string | null;
  /** Why it failed, or a line that came with the finished file (a video without sound). */
  note: string;
}

export const QUEUE_VERSION = 1;

/** The queue as it is saved. */
export interface SavedQueue {
  version: typeof QUEUE_VERSION;
  entries: QueueEntry[];
}

/** What is put in the queue: the Export screen's target with its settings. */
export interface QueueRequest {
  name: string;
  format: QueueFormat;
  demoPath: string;
  demoName: string;
  reopen: boolean;
  demoSize?: number;
  job?: RenderJob | null;
  parts?: DemoPart[] | null;
}

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function newQueueId(): string {
  return `q-${Math.random().toString(36).slice(2, 10)}`;
}

/** A waiting entry holding its own copy of the job or the parts; null when there is nothing in
 *  the request to render. */
export function makeEntry(req: QueueRequest, id = newQueueId()): QueueEntry | null {
  const video = req.format === 'mp4';
  if (video ? !req.job?.clips.length : !req.parts?.length) return null;
  return {
    id,
    name: req.name || (video ? req.job!.name : 'demo'),
    format: req.format,
    demoPath: req.demoPath,
    demoName: req.demoName,
    reopen: req.reopen,
    demoSize: req.demoSize ?? 0,
    job: video ? copy(req.job!) : null,
    parts: video ? null : copy(req.parts!),
    state: 'waiting',
    progress: 0,
    file: null,
    note: '',
  };
}

// ---------------------------------------------------------------- changes of the list
// Each returns a new list; the entries that change are new objects.

export function removeEntry(list: QueueEntry[], id: string): QueueEntry[] {
  return list.filter((e) => e.id !== id);
}

/** Move an entry one place up (-1) or down (1). */
export function moveEntry(list: QueueEntry[], id: string, dir: -1 | 1): QueueEntry[] {
  const i = list.findIndex((e) => e.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

export function patchEntry(list: QueueEntry[], id: string, patch: Partial<QueueEntry>): QueueEntry[] {
  return list.map((e) => (e.id === id ? { ...e, ...patch } : e));
}

/** Put a failed, cancelled or finished entry back in line. */
export function requeue(list: QueueEntry[], id: string): QueueEntry[] {
  return list.map((e) => (e.id === id && e.state !== 'rendering' ? { ...e, state: 'waiting' as const, progress: 0, file: null, note: '' } : e));
}

/** Without the entries that are done. */
export function withoutDone(list: QueueEntry[]): QueueEntry[] {
  return list.filter((e) => e.state !== 'done');
}

export function countState(list: QueueEntry[], state: QueueState): number {
  return list.reduce((n, e) => n + (e.state === state ? 1 : 0), 0);
}

// ---------------------------------------------------------------- the open demo

/** What the queue has to know about the demo that is open. */
export interface OpenDemo {
  /** StudioState.demoPath, null when no demo is open. */
  path: string | null;
  /** The open demo came in as a dropped file. */
  fromFile: boolean;
  /** Bytes of that file (0: not known). */
  size: number;
}

/** The entry's demo is the one that is open. */
export function demoIsOpen(e: QueueEntry, open: OpenDemo): boolean {
  if (!open.path || open.path !== e.demoPath) return false;
  if (e.reopen) return !open.fromFile;
  return open.fromFile && (!e.demoSize || !open.size || e.demoSize === open.size);
}

/** Why an entry cannot be rendered now, in words for its line; '' when it can (its demo is open,
 *  or the queue can open it). */
export function blockedReason(e: QueueEntry, open: OpenDemo): string {
  if (e.reopen || demoIsOpen(e, open)) return '';
  return `Open ${e.demoName} again to render this: it was dropped in as a file.`;
}

/**
 * The entry a run renders next: the first waiting one of the demo that is open (nothing has to be
 * loaded for it), else the first waiting one whose demo the queue can open. So the entries of one
 * demo are rendered together, in list order, and a demo is loaded once. Entries of a dropped demo
 * that is not open are passed over.
 */
export function nextToRender(list: QueueEntry[], open: OpenDemo): QueueEntry | null {
  const waiting = list.filter((e) => e.state === 'waiting');
  return waiting.find((e) => demoIsOpen(e, open)) ?? waiting.find((e) => e.reopen) ?? null;
}

// ---------------------------------------------------------------- saving

const str = (v: unknown): v is string => typeof v === 'string';
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const STATES: QueueState[] = ['waiting', 'rendering', 'done', 'failed', 'cancelled'];

/** The queue as it is written to storage. */
export function saveQueue(list: QueueEntry[]): SavedQueue {
  return { version: QUEUE_VERSION, entries: list.map((e) => ({ ...e, progress: e.state === 'done' ? 1 : 0 })) };
}

/**
 * A saved queue read back: entries that are not whole are dropped, missing fields get their
 * defaults, the output settings of a video are checked like the saved settings, and an entry
 * that was rendering when the program closed waits again. Anything that is not a queue of this
 * version gives an empty list.
 */
export function restoreQueue(raw: unknown): QueueEntry[] {
  if (!obj(raw) || raw.version !== QUEUE_VERSION || !Array.isArray(raw.entries)) return [];
  const out: QueueEntry[] = [];
  const seen = new Set<string>();
  for (const v of raw.entries as unknown[]) {
    if (!obj(v) || !str(v.id) || seen.has(v.id) || !str(v.demoPath) || !v.demoPath) continue;
    const format: QueueFormat | null = v.format === 'mp4' ? 'mp4' : v.format === 'dem' ? 'dem' : null;
    if (!format) continue;
    let job: RenderJob | null = null;
    let parts: DemoPart[] | null = null;
    if (format === 'mp4') {
      const j = v.job;
      if (!obj(j) || !Array.isArray(j.clips) || !j.clips.length) continue;
      job = { ...(j as unknown as RenderJob), name: str(j.name) ? j.name : 'highlights', demoPath: str(j.demoPath) ? j.demoPath : v.demoPath, output: readOutput(j.output) };
    } else {
      if (!Array.isArray(v.parts) || !v.parts.length) continue;
      if (!v.parts.every((p) => obj(p) && obj(p.clip) && Array.isArray(p.items) && p.items.length)) continue;
      parts = v.parts as DemoPart[];
    }
    let state: QueueState = STATES.includes(v.state as QueueState) ? v.state as QueueState : 'waiting';
    if (state === 'rendering') state = 'waiting';
    const file = state === 'done' && str(v.file) && v.file ? v.file : null;
    // done without a file cannot be shown in its folder: render it again
    if (state === 'done' && !file) state = 'waiting';
    seen.add(v.id);
    out.push({
      id: v.id,
      name: str(v.name) && v.name ? v.name : job?.name ?? 'demo',
      format,
      demoPath: v.demoPath,
      demoName: str(v.demoName) && v.demoName ? v.demoName : fileNameOf(v.demoPath),
      reopen: v.reopen !== false,
      demoSize: typeof v.demoSize === 'number' && v.demoSize > 0 ? v.demoSize : 0,
      job,
      parts,
      state,
      progress: state === 'done' ? 1 : 0,
      file,
      note: (state === 'done' || state === 'failed') && str(v.note) ? v.note : '',
    });
  }
  return out;
}

/** The last part of a path, whichever way its slashes lean. */
export function fileNameOf(path: string): string {
  return path.replace(/^.*[\\/]/, '') || path;
}

// ---------------------------------------------------------------- words

/** What an entry makes: "1920 x 1080, 60 fps, MP4", "Demo file (.dem)", "4 demos (.zip)". */
export function entryMakes(e: QueueEntry): string {
  if (e.format === 'mp4') return e.job ? `${outputText(e.job.output)}, MP4` : 'MP4';
  const n = e.parts?.length ?? 0;
  return n > 1 ? `${n} demos (.zip)` : 'Demo file (.dem)';
}

/** The state of an entry: "Waiting", "Rendering 42%", "Done", "Failed: <why>", "Cancelled". */
export function stateText(e: QueueEntry): string {
  switch (e.state) {
    case 'waiting': return 'Waiting';
    case 'rendering': return `Rendering ${Math.round(Math.min(1, Math.max(0, e.progress)) * 100)}%`;
    case 'done': return 'Done';
    case 'failed': return e.note ? `Failed: ${e.note}` : 'Failed';
    case 'cancelled': return 'Cancelled';
  }
}

/** One line for the end of a run: "3 done, 1 failed, 2 waiting". */
export function runSummary(done: number, failed: number, waiting: number): string {
  const parts = [`${done} done`];
  if (failed) parts.push(`${failed} failed`);
  if (waiting) parts.push(`${waiting} waiting`);
  return parts.join(', ');
}
