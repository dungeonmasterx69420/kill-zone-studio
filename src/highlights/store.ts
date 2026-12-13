// Saved projects, per demo, in the browser's IndexedDB (the installed program serves the page at
// a fixed address, so the storage survives restarts).
//
// Automatic highlights are found again every time a demo opens; only what the user did is saved:
// rough cuts (by highlight id), highlights added by hand, the ones thrown away, and the movie.
//
// 1.x saved its edits in the database "kzds-highlights". That database is only read (see
// ./convert.ts) and never written or deleted, so the old edits stay on disk as a backup and an
// older version of the program still finds them.
import type { DraftItem, Highlight, Movie } from './types.ts';
import type { OldSavedHighlights } from './convert.ts';

export interface SavedProject {
  version: 2;
  /** The demo (a record is only used for the same file name and length). */
  fileName: string;
  endTime: number;
  /** Rough cuts of found highlights that differ from the detected range. */
  trims: Record<string, { start: number; end: number }>;
  /** Highlights added by hand, whole. */
  manual: Highlight[];
  /** Highlights thrown away on the Clips screen. */
  discarded: string[];
  movie: Movie;
  /** Edits waiting with a clip that is not on the timeline (see DraftItem). */
  drafts: Record<string, DraftItem[]>;
  /** Set when the record was made from a 1.x record. */
  convertedFrom?: 1;
}

export function projectIsEmpty(p: SavedProject): boolean {
  return !Object.keys(p.trims).length && !p.manual.length && !p.discarded.length && !p.movie.items.length && !Object.keys(p.drafts).length;
}

const DB_NAME = 'kzds-projects';
const OLD_DB_NAME = 'kzds-highlights';
const STORE = 'demos';

const dbs = new Map<string, Promise<IDBDatabase | null>>();
let warned = false;

function warnOnce(what: string, err: unknown): void {
  if (warned) return;
  warned = true;
  console.warn(`[project] edits could not be ${what}; they are kept only while the program runs`, err);
}

function openDb(name: string): Promise<IDBDatabase | null> {
  const have = dbs.get(name);
  if (have) return have;
  const p = new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(name, 1);
    } catch (err) {
      warnOnce('opened', err);
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      // another window upgrades or deletes the database: let go of it, open again on the next use
      db.onversionchange = () => { db.close(); dbs.delete(name); };
      resolve(db);
    };
    req.onerror = () => { warnOnce('opened', req.error); dbs.delete(name); resolve(null); };
    req.onblocked = () => { warnOnce('opened', new Error('blocked by another window')); dbs.delete(name); resolve(null); };
  });
  dbs.set(name, p);
  return p;
}

async function getRecord(dbName: string, demoKey: string): Promise<unknown> {
  const db = await openDb(dbName);
  if (!db) return null;
  return new Promise<unknown>((resolve) => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(demoKey);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => { warnOnce('loaded', req.error); resolve(null); };
    } catch (err) {
      warnOnce('loaded', err);
      resolve(null);
    }
  });
}

/** Writes still running (flushProjectSaves waits for them). */
const pending = new Set<Promise<void>>();

/** Save the project of one demo (replaces the old one). A project with nothing in it is deleted. */
export function saveProject(demoKey: string, rec: SavedProject): Promise<void> {
  // a converted record is kept even when empty, so the 1.x record is not converted again
  const empty = projectIsEmpty(rec) && !rec.convertedFrom;
  const p = (async () => {
    const db = await openDb(DB_NAME);
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const st = tx.objectStore(STORE);
        if (empty) st.delete(demoKey); else st.put(rec, demoKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => { warnOnce('saved', tx.error); resolve(); };
        tx.onabort = () => { warnOnce('saved', tx.error); resolve(); };
      } catch (err) {
        warnOnce('saved', err);
        resolve();
      }
    });
  })();
  pending.add(p);
  void p.finally(() => pending.delete(p));
  return p;
}

/** The project saved for a demo, or null. Fields are checked; bad ones come back empty. */
export async function loadProject(demoKey: string): Promise<SavedProject | null> {
  return checkProject(await getRecord(DB_NAME, demoKey));
}

export function checkProject(raw: unknown): SavedProject | null {
  const v = raw as Partial<SavedProject> | null;
  if (!v || typeof v !== 'object' || v.version !== 2 || typeof v.fileName !== 'string') return null;
  const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  return {
    version: 2,
    fileName: v.fileName,
    endTime: typeof v.endTime === 'number' ? v.endTime : 0,
    trims: obj(v.trims) ? v.trims as SavedProject['trims'] : {},
    manual: Array.isArray(v.manual) ? v.manual : [],
    discarded: Array.isArray(v.discarded) ? v.discarded.filter((x) => typeof x === 'string') : [],
    movie: {
      items: obj(v.movie) && Array.isArray(v.movie.items) ? v.movie.items : [],
      markers: obj(v.movie) && Array.isArray(v.movie.markers) ? v.movie.markers : [],
    },
    drafts: obj(v.drafts) ? v.drafts as SavedProject['drafts'] : {},
    ...(v.convertedFrom === 1 ? { convertedFrom: 1 as const } : {}),
  };
}

/** The record 1.x saved for a demo, or null. Read only. */
export async function loadOldRecord(demoKey: string): Promise<OldSavedHighlights | null> {
  // do not create the old database on a PC that never had it
  if (typeof indexedDB === 'undefined') return null;
  try {
    const list = await indexedDB.databases?.();
    if (list && !list.some((d) => d.name === OLD_DB_NAME)) return null;
  } catch { /* no list: try to open it */ }
  const v = await getRecord(OLD_DB_NAME, demoKey) as Partial<OldSavedHighlights> | null;
  const ok = v && v.version === 1 && typeof v.fileName === 'string' && v.edits && typeof v.edits === 'object' && Array.isArray(v.manual);
  if (!ok) return null;
  return {
    ...(v as OldSavedHighlights),
    checked: Array.isArray(v.checked) ? v.checked.filter((x) => typeof x === 'string') : [],
    transitions: v.transitions && typeof v.transitions === 'object' ? v.transitions : {},
  };
}

/** Starts the saves the editor has waiting (set by the editor). */
let startWaitingSaves: (() => void) | null = null;

export function onFlushProjectSaves(fn: () => void): void {
  startWaitingSaves = fn;
}

/** Save what is waiting and wait until it is written (e.g. before the program restarts). */
export async function flushProjectSaves(): Promise<void> {
  startWaitingSaves?.();
  while (pending.size) await Promise.all([...pending]);
}
