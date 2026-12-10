// Saved highlight edits, per demo, in the browser's IndexedDB (the installed program serves the
// page at a fixed address, so the storage survives restarts).
//
// Automatic highlights are found again every time a demo opens; only the user's edits on them
// are saved (by highlight id). Highlights added by hand are saved whole. The stitch list too.
import type { Highlight, StitchTransition } from './types.ts';
import type { HighlightEdit } from './edit.ts';

export interface SavedHighlights {
  version: 1;
  /** The demo (a record is only used for the same file name and length). */
  fileName: string;
  endTime: number;
  edits: Record<string, HighlightEdit>;
  manual: Highlight[];
  /** Highlights ticked for a stitched video, in order, and the transition after each pair (key "a>b"). */
  checked: string[];
  transitions: Record<string, StitchTransition>;
}

const DB_NAME = 'kzds-highlights';
const STORE = 'demos';

let dbPromise: Promise<IDBDatabase | null> | null = null;
let warned = false;

function warnOnce(what: string, err: unknown): void {
  if (warned) return;
  warned = true;
  console.warn(`[highlights] edits could not be ${what}; they are kept only while the program runs`, err);
}

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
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
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { warnOnce('opened', req.error); dbPromise = null; resolve(null); };
    req.onblocked = () => { warnOnce('opened', new Error('blocked by another window')); dbPromise = null; resolve(null); };
  });
  return dbPromise;
}

/** Writes still running (flushHighlightSaves waits for them). */
const pending = new Set<Promise<void>>();

/** Save the record of one demo (replaces the old one). A record with nothing in it is deleted. */
export function saveHighlights(demoKey: string, rec: SavedHighlights): Promise<void> {
  const empty = !Object.keys(rec.edits).length && !rec.manual.length && !rec.checked.length;
  const p = (async () => {
    const db = await openDb();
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

/** The record saved for a demo, or null. */
export async function loadHighlights(demoKey: string): Promise<SavedHighlights | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<SavedHighlights | null>((resolve) => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(demoKey);
      req.onsuccess = () => {
        const v = req.result as Partial<SavedHighlights> | undefined;
        const ok = v && v.version === 1 && typeof v.fileName === 'string' && v.edits && typeof v.edits === 'object' && Array.isArray(v.manual);
        resolve(ok ? {
          ...(v as SavedHighlights),
          checked: Array.isArray(v.checked) ? v.checked.filter((x) => typeof x === 'string') : [],
          transitions: v.transitions && typeof v.transitions === 'object' ? v.transitions : {},
        } : null);
      };
      req.onerror = () => { warnOnce('loaded', req.error); resolve(null); };
    } catch (err) {
      warnOnce('loaded', err);
      resolve(null);
    }
  });
}

/** Starts the saves the editor has waiting (set by the editor). */
let startWaitingSaves: (() => void) | null = null;

export function onFlushHighlightSaves(fn: () => void): void {
  startWaitingSaves = fn;
}

/** Save what is waiting and wait until it is written (e.g. before the program restarts). */
export async function flushHighlightSaves(): Promise<void> {
  startWaitingSaves?.();
  while (pending.size) await Promise.all([...pending]);
}
