// Client for the kill-zone.net routes of the local server (server/sources/killzone.ts):
// the match list of a pug stats site and HLTV demo downloads.

export interface KzSite { id: string; name: string; url: string }
export interface KzMatch {
  site: string;
  id: number;
  date: string;          // site time, "2026-12-05 23:46"
  map: string;
  scoreA: number;        // team that started as T
  scoreB: number;
  server: string;
  demoUrls: string[];
  pageUrl: string;
  localFile: string | null;   // the downloaded .dem on this PC
}
export interface KzJob {
  id: string;
  site: string;
  match: number;
  state: 'downloading' | 'unpacking' | 'done' | 'error';
  received: number;      // bytes so far
  total: number;         // byte size once known, 0 before (or when the site does not say)
  file: string | null;
  error: string | null;  // a plain sentence; "Stopped." when the download was stopped
}

async function getJson<T>(r: Response, what: string): Promise<T> {
  if (!r.ok) {
    let msg = `${what} failed (HTTP ${r.status}).`;
    try {
      // the server's errors are plain sentences
      const body = await r.json() as { error?: string };
      if (body?.error) msg = /[.!?]$/.test(body.error) ? body.error : `${what} failed: ${body.error}.`;
    } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

export class KillZoneApi {
  private base: string;
  constructor(base = '') { this.base = base; }

  async sites(): Promise<KzSite[]> {
    return getJson(await fetch(`${this.base}/api/kz/sites`), 'Reading the kill-zone sites');
  }

  async matches(site: string, refresh = false): Promise<KzMatch[]> {
    const q = `site=${encodeURIComponent(site)}${refresh ? '&refresh=1' : ''}`;
    return getJson(await fetch(`${this.base}/api/kz/matches?${q}`), 'Reading the match list');
  }

  async download(site: string, id: number): Promise<KzJob> {
    // JSON body: the server only starts downloads for requests a browser cannot send from another site
    const r = await fetch(`${this.base}/api/kz/download?site=${encodeURIComponent(site)}&id=${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    return getJson(r, 'Starting the download');
  }

  async job(id: string): Promise<KzJob> {
    return getJson(await fetch(`${this.base}/api/kz/job?id=${encodeURIComponent(id)}`), 'Download');
  }

  /** Stops a download: the server ends the transfer, deletes the partial files and the job ends as
   *  'error' with the error "Stopped.". Answers once the files are gone. An unknown job (server
   *  restarted, or one without this route) is not an error. */
  async cancel(jobId: string): Promise<void> {
    // JSON body, like download
    const r = await fetch(`${this.base}/api/kz/cancel?id=${encodeURIComponent(jobId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (r.status === 404) return;
    await getJson(r, 'Stopping the download');
  }

  /** Download a match demo and wait until it is unpacked; returns the .dem path. When `signal`
   *  aborts, the download is stopped on the server (cancel) and an AbortError is thrown. */
  async fetchDemo(site: string, id: number, onProgress: (job: KzJob) => void, signal?: AbortSignal): Promise<string> {
    const stopped = () => new DOMException('Stopped', 'AbortError');
    if (signal?.aborted) throw stopped();
    let job = await this.download(site, id);
    try {
      for (;;) {
        if (signal?.aborted) throw stopped();
        onProgress(job);
        if (job.state === 'done' && job.file) return job.file;
        if (job.state === 'error') throw new Error(job.error ?? 'The download failed.');
        await wait(250, signal);
        job = await this.job(job.id);
      }
    } catch (err) {
      if (!signal?.aborted) throw err;
      try { await this.cancel(job.id); } catch (e) { console.warn('[kz] stopping the download failed', e); }
      throw stopped();
    }
  }
}

/** Waits `ms`, or less when `signal` aborts. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
