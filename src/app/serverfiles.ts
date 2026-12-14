// The server's own files of a demo, while it opens: ask the local server which of them no folder
// has, have the missing ones fetched from the address in the demo (server/content.ts does the
// fetching and all the checks), and keep a report for the "Server files" window.
import type { DemoTimeline } from '../contract/types.ts';
import { cleanAddress, neededFiles, standIn, type ServerFile, type ServerFileKind } from '../core/serverfiles.ts';

export interface MissingServerFile {
  path: string;
  kind: ServerFileKind;
  /** Why it is not there: "No download address", "Not at the address (HTTP 404)", ... */
  why: string;
  /** What is shown or played in its place. */
  standIn: string;
}

export interface ServerFilesReport {
  /** The download address the demo names, '' when none. */
  address: string;
  /** Files the server required that are still not there. */
  missing: MissingServerFile[];
  /** Files fetched while this demo opened. */
  fetched: { path: string; bytes: number }[];
}

interface Job {
  id: string;
  state: 'running' | 'done' | 'stopped';
  total: number;
  done: number;
  bytes: number;
  current: string;
  fetched: { path: string; bytes: number }[];
  failed: { path: string; reason: string }[];
}

async function postJson(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
}

async function errorOf(r: Response): Promise<string> {
  try { return String(((await r.json()) as { error?: string }).error ?? `HTTP ${r.status}`); } catch { return `HTTP ${r.status}`; }
}

/** A fetch's short reason as a line of the list. */
export function whyText(reason: string): string {
  const http = /^HTTP (\d+)$/.exec(reason);
  if (http) {
    const code = Number(http[1]);
    if (code === 404 || code === 410) return `Not at the address (${reason})`;
    if (code === 401 || code === 403) return `The address refused (${reason})`;
    return `The address answered ${reason}`;
  }
  switch (reason) {
    case 'no connection': return 'The address does not answer';
    case 'no answer': return 'The address stopped answering';
    case 'address refused': return 'The address is not on the internet';
    case 'empty file': return 'The address sent an empty file';
    default: return `Not fetched: ${reason}`;
  }
}

/**
 * Find the demo's server files and fetch the missing ones. Never throws for a file problem (the
 * demo opens without the file); throws AbortError when `signal` fires.
 */
export async function prepareServerFiles(
  tl: DemoTimeline, onProgress: (text: string, fraction: number | null) => void, signal: AbortSignal,
): Promise<ServerFilesReport> {
  const address = cleanAddress(tl.resources.downloadUrl);
  const report: ServerFilesReport = { address, missing: [], fetched: [] };
  const files = neededFiles(tl.resources);
  if (!files.length) return report;
  onProgress("Looking for the server's files...", null);
  let missing: ServerFile[];
  let fetchAllowed = false;
  try {
    const r = await postJson('/api/content/check', { files: files.map((f) => f.path) }, signal);
    if (!r.ok) throw new Error(await errorOf(r));
    const body = await r.json() as { missing: string[]; fetchAllowed?: boolean };
    const gone = new Set(body.missing);
    missing = files.filter((f) => gone.has(f.path));
    fetchAllowed = body.fetchAllowed !== false;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    console.warn("[studio] the server's files could not be checked", err);
    return report;
  }
  if (!missing.length) return report;

  const why = new Map<string, string>();
  const all = (text: string) => { for (const f of missing) why.set(f.path, text); };
  if (!address) all('The demo names no download address');
  else if (!fetchAllowed) all('Getting missing files is switched off in Settings');
  else {
    try {
      const r = await postJson('/api/content/fetch', { address, files: missing.map((f) => ({ path: f.path, name: f.name })) }, signal);
      if (!r.ok) {
        all(await errorOf(r));
      } else {
        let job = await r.json() as Job;
        const cancel = () => { void fetch(`/api/content/cancel?id=${encodeURIComponent(job.id)}`, { method: 'POST' }).catch(() => {}); };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          while (job.state === 'running') {
            onProgress(`Getting the server's files (${job.done} of ${job.total})...`, job.total ? job.done / job.total : null);
            await new Promise((res) => setTimeout(res, 250));
            if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
            const jr = await fetch(`/api/content/job?id=${encodeURIComponent(job.id)}`, { signal });
            if (!jr.ok) break;
            job = await jr.json() as Job;
          }
        } finally {
          signal.removeEventListener('abort', cancel);
        }
        report.fetched = job.fetched;
        const got = new Set(job.fetched.map((f) => f.path));
        for (const f of job.failed) why.set(f.path, whyText(f.reason));
        for (const f of missing) if (!got.has(f.path) && !why.has(f.path)) why.set(f.path, 'Not fetched');
        missing = missing.filter((f) => !got.has(f.path));
        console.info(`[studio] server files from ${address}: ${job.fetched.length} fetched, ${missing.length} still missing`);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      console.warn("[studio] the server's files could not be fetched", err);
      all('Not fetched');
    }
  }
  report.missing = missing.map((f) => ({ path: f.path, kind: f.kind, why: why.get(f.path) ?? 'Not fetched', standIn: standIn(f) }));
  return report;
}

/**
 * Once the map is loaded (or not): texture files only count as missing when the map lacks textures
 * (servers list texture files that nobody has and no map needs), and without the map itself its
 * texture files and sky pictures do not matter.
 */
export function settleReport(report: ServerFilesReport, map: { loaded: boolean; missingTextures: number }): ServerFilesReport {
  const keep = (f: MissingServerFile) => {
    if (f.kind === 'wad') return map.loaded && map.missingTextures > 0;
    if (f.kind === 'sky') return map.loaded;
    return true;
  };
  return { ...report, missing: report.missing.filter(keep) };
}

/** "3 server files missing" for the top bar, '' when there is nothing to say. */
export function reportNote(report: ServerFilesReport | null): string {
  if (!report) return '';
  const n = report.missing.length;
  if (n) return `${n} server file${n === 1 ? '' : 's'} missing`;
  const g = report.fetched.length;
  return g ? `${g} server file${g === 1 ? '' : 's'} fetched` : '';
}

/** Size of the folder of fetched files. */
export async function contentUsage(): Promise<{ files: number; bytes: number }> {
  const r = await fetch('/api/content/cache');
  if (!r.ok) throw new Error(await errorOf(r));
  return r.json();
}

/** Delete every fetched file. */
export async function clearContent(): Promise<void> {
  const r = await fetch('/api/content/cache', { method: 'DELETE' });
  if (!r.ok) throw new Error(await errorOf(r));
}
