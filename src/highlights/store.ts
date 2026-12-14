// Saved projects, per demo, in the browser's IndexedDB (the installed program serves the page at
// a fixed address, so the storage survives restarts).
//
// Automatic highlights are found again every time a demo opens; only what the user did is saved:
// rough cuts (by highlight id), highlights added by hand, the ones thrown away, and the movie.
//
// 1.x saved its edits in the database "kzds-highlights". That database is only read (see
// ./convert.ts) and never written or deleted, so the old edits stay on disk as a backup and an
// older version of the program still finds them.
//
// Records are version 6 since 1.6 (an item can have motion blur and focus effects, which 1.5 does
// not know). Older records are brought up to date when they are read (./convert.ts):
//
//   - version 5 (1.5) and version 4 (1.4): nothing to change, the record is read as it is;
//   - version 3 (1.3): the speed effects of every item become its speed line (speedToLine);
//   - version 2 (1.2): that, and zooms become field of view keys and still free cameras become
//     one-key paths (upgradeItem).
//
// Before a record of an older version is replaced, the record as that version wrote it is copied
// into a backup database: "kzds-projects-1.5" for a version 5 record and "kzds-projects-1.4" for a
// version 4 record (always: the version that wrote it cannot read what replaces it),
// "kzds-projects-1.3" for a version 3 record and "kzds-projects-1.2" for a version 2 record (when
// reading them changes anything). Each is written once per demo and never read by the program:
// the old data stays on disk as a backup. The record itself is saved as version 6 right away, so
// this happens once.
import type { DraftItem, Highlight, Movie } from './types.ts';
import { hasOldEffects, hasOldSpeed, speedToLine, upgradeItem, type OldSavedHighlights } from './convert.ts';

export interface SavedProject {
  version: 6;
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
/** Records of 1.2 (version 2), 1.3 (version 3), 1.4 (version 4) and 1.5 (version 5) as they were
 *  before they were brought up to date. Write only. */
const BACKUP_DB_NAMES: Record<number, string> = { 2: 'kzds-projects-1.2', 3: 'kzds-projects-1.3', 4: 'kzds-projects-1.4', 5: 'kzds-projects-1.5' };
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

/** Put (or, with rec null, delete) one record and wait until it is written. */
function writeRecord(dbName: string, demoKey: string, rec: unknown): Promise<void> {
  const p = (async () => {
    const db = await openDb(dbName);
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const st = tx.objectStore(STORE);
        if (rec === null) st.delete(demoKey); else st.put(rec, demoKey);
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

/** Save the project of one demo (replaces the old one). A project with nothing in it is deleted. */
export function saveProject(demoKey: string, rec: SavedProject): Promise<void> {
  // a converted record is kept even when empty, so the 1.x record is not converted again
  const empty = projectIsEmpty(rec) && !rec.convertedFrom;
  return writeRecord(DB_NAME, demoKey, empty ? null : rec);
}

/**
 * The project saved for a demo, or null. Fields are checked; bad ones come back empty.
 * `upgraded` says the record was written by an earlier version and was brought up to date just
 * now (a 1.4 or 1.5 record, or a 1.2 or 1.3 record with effects that changed): the record as it was is
 * in the backup database of that version, and the caller saves the new one.
 */
export async function loadProject(demoKey: string): Promise<{ project: SavedProject; upgraded: boolean } | null> {
  const raw = await getRecord(DB_NAME, demoKey);
  const project = checkProject(raw);
  if (!project) return null;
  const upgraded = needsUpgrade(raw);
  const backup = upgraded ? backupDbFor(raw) : null;
  if (backup) await writeRecord(backup, demoKey, raw);
  return { project, upgraded };
}

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** The item and draft lists of a raw record, whatever else is wrong with it. */
function effectHolders(raw: unknown): { start: number; end: number; effects?: unknown }[] {
  const v = raw as { movie?: unknown; drafts?: unknown } | null;
  if (!obj(v)) return [];
  const items = obj(v.movie) && Array.isArray(v.movie.items) ? v.movie.items : [];
  const drafts = obj(v.drafts) ? Object.values(v.drafts).flatMap((d) => (Array.isArray(d) ? d : [])) : [];
  return [...items, ...drafts].filter(obj) as { start: number; end: number; effects?: unknown }[];
}

/** A raw record has to be saved again in today's version: it is from 1.4 or 1.5 (its content
 *  stays as it is, but 1.4 could not read an orbit or a follow camera added to it, and 1.5 no
 *  motion blur or focus effect), or it is from 1.2 or 1.3 and has something reading it changes: a
 *  speed effect, or in a 1.2 record a zoom or a still free camera. */
export function needsUpgrade(raw: unknown): boolean {
  if (obj(raw) && (raw.version === 4 || raw.version === 5) && typeof raw.fileName === 'string') return true;
  if (!obj(raw) || (raw.version !== 2 && raw.version !== 3)) return false;
  const old = raw.version === 2;
  return effectHolders(raw).some((it) => hasOldSpeed(it.effects) || (old && hasOldEffects(it.effects)));
}

/** The backup database a raw record is copied to before it is brought up to date. */
export function backupDbFor(raw: unknown): string | null {
  return obj(raw) && typeof raw.version === 'number' ? BACKUP_DB_NAMES[raw.version] ?? null : null;
}

/** A raw record as a project of today, or null when it is not one. Records of 1.2 (version 2)
 *  and 1.3 (version 3) get their effects brought up to date, a record of 1.4 (version 4) or 1.5
 *  (version 5) is taken as it is; the raw record is not changed. */
export function checkProject(raw: unknown): SavedProject | null {
  const v = raw as (Partial<Omit<SavedProject, 'version'>> & { version?: unknown }) | null;
  if (!v || typeof v !== 'object' || (v.version !== 2 && v.version !== 3 && v.version !== 4 && v.version !== 5 && v.version !== 6) || typeof v.fileName !== 'string') return null;
  const version = v.version;
  const fresh = <T extends { start: number; end: number; effects?: unknown }>(it: T): T => (
    !obj(it) ? it : version === 2 ? upgradeItem(it) : version === 3 ? speedToLine(it) : it);
  const drafts: SavedProject['drafts'] = {};
  if (obj(v.drafts)) {
    for (const [id, list] of Object.entries(v.drafts)) drafts[id] = Array.isArray(list) ? list.map(fresh) : list;
  }
  return {
    version: 6,
    fileName: v.fileName,
    endTime: typeof v.endTime === 'number' ? v.endTime : 0,
    trims: obj(v.trims) ? v.trims as SavedProject['trims'] : {},
    manual: Array.isArray(v.manual) ? v.manual : [],
    discarded: Array.isArray(v.discarded) ? v.discarded.filter((x) => typeof x === 'string') : [],
    movie: {
      items: obj(v.movie) && Array.isArray(v.movie.items) ? v.movie.items.map(fresh) : [],
      markers: obj(v.movie) && Array.isArray(v.movie.markers) ? v.movie.markers : [],
    },
    drafts,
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
