// The saved render queue: one record in the browser's IndexedDB (database "kzds-export-queue"),
// like the projects (src/highlights/store.ts). A queued movie holds every clip with its edits,
// which can be more than localStorage takes. Without IndexedDB the queue lives only while the
// program runs.
import { restoreQueue, saveQueue, type QueueEntry } from './queue.ts';

const DB_NAME = 'kzds-export-queue';
const STORE = 'queue';
const KEY = 'queue';

let db: Promise<IDBDatabase | null> | null = null;
let warned = false;

function warnOnce(what: string, err: unknown): void {
  if (warned) return;
  warned = true;
  console.warn(`[queue] the render queue could not be ${what}; it is kept only while the program runs`, err);
}

function openDb(): Promise<IDBDatabase | null> {
  db ??= new Promise<IDBDatabase | null>((resolve) => {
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
      const d = req.result;
      d.onversionchange = () => { d.close(); db = null; };
      resolve(d);
    };
    req.onerror = () => { warnOnce('opened', req.error); db = null; resolve(null); };
    req.onblocked = () => { warnOnce('opened', new Error('blocked by another window')); db = null; resolve(null); };
  });
  return db;
}

/** The saved queue (see restoreQueue for what comes back of a damaged or older one). */
export async function loadQueue(): Promise<QueueEntry[]> {
  const d = await openDb();
  if (!d) return [];
  const raw = await new Promise<unknown>((resolve) => {
    try {
      const req = d.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => { warnOnce('loaded', req.error); resolve(null); };
    } catch (err) {
      warnOnce('loaded', err);
      resolve(null);
    }
  });
  return restoreQueue(raw);
}

/** Writes one after another, so the newest list is the one that stays. */
let writing: Promise<void> = Promise.resolve();

export function storeQueue(list: QueueEntry[]): Promise<void> {
  const rec = saveQueue(list);
  writing = writing.then(async () => {
    const d = await openDb();
    if (!d) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = d.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(rec, KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => { warnOnce('saved', tx.error); resolve(); };
        tx.onabort = () => { warnOnce('saved', tx.error); resolve(); };
      } catch (err) {
        warnOnce('saved', err);
        resolve();
      }
    });
  });
  return writing;
}
