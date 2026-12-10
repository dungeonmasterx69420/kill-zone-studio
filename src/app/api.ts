// Client for the local server API (server/api.ts). Same origin in dev (Vite) and in the app (server/main.ts).
import type { DemoEntry, ExportBegin, ExportFileBegin, ServerApiClient, StudioConfig } from '../contract/modules.ts';

async function check(r: Response, what: string): Promise<Response> {
  if (r.ok) return r;
  let msg = `${what} failed (HTTP ${r.status})`;
  try {
    const body = await r.json() as { error?: string };
    if (body?.error) msg = `${what} failed: ${body.error}`;
  } catch { /* not JSON */ }
  throw new Error(msg);
}

export class HttpServerApi implements ServerApiClient {
  private base: string;
  /** export id -> time of the last call for it (ms) */
  private exports = new Map<string, number>();
  constructor(base = '') { this.base = base; }

  /** Number of exports between exportBegin and exportEnd/exportCancel. The main loop pauses the
   *  live view meanwhile so it does not fight the exporter over the viewer canvas. An export with
   *  no call for 60 s (exporter crashed without cancelling) stops counting. */
  get activeExports(): number {
    const now = performance.now();
    let n = 0;
    for (const [id, t] of this.exports) {
      if (now - t < 60_000) n++;
      else this.exports.delete(id);
    }
    return n;
  }

  private touch(id: string): void {
    if (this.exports.has(id)) this.exports.set(id, performance.now());
  }

  async config(): Promise<StudioConfig> {
    return (await check(await fetch(`${this.base}/api/config`), 'Reading the settings')).json();
  }

  async saveConfig(patch: Partial<StudioConfig>): Promise<StudioConfig> {
    const r = await fetch(`${this.base}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return (await check(r, 'Saving the settings')).json();
  }

  async demos(): Promise<DemoEntry[]> {
    return (await check(await fetch(`${this.base}/api/demos`), 'Listing demos')).json();
  }

  async exportBegin(req: ExportBegin): Promise<{ id: string }> {
    const r = await fetch(`${this.base}/api/export/begin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    const res = await (await check(r, 'Starting the video export')).json() as { id: string };
    this.exports.set(res.id, performance.now());
    return res;
  }

  async exportFrame(id: string, index: number, image: Blob): Promise<void> {
    this.touch(id);
    const r = await fetch(`${this.base}/api/export/frame?id=${encodeURIComponent(id)}&n=${index}`, {
      method: 'POST',
      headers: { 'Content-Type': image.type || 'application/octet-stream' },
      body: image,
    });
    await check(r, `Sending frame ${index}`);
  }

  async exportAudio(id: string, wav: Blob): Promise<void> {
    this.touch(id);
    const r = await fetch(`${this.base}/api/export/audio?id=${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav' },
      body: wav,
    });
    await check(r, 'Sending the sound track');
  }

  async exportEnd(id: string): Promise<{ file: string }> {
    this.touch(id);
    // ffmpeg may need a while to finish: keep the export counted while waiting
    const keep = setInterval(() => this.touch(id), 10_000);
    try {
      const r = await fetch(`${this.base}/api/export/end?id=${encodeURIComponent(id)}`, { method: 'POST' });
      return await (await check(r, 'Finishing the video')).json();
    } finally {
      clearInterval(keep);
      this.exports.delete(id);
    }
  }

  async exportCancel(id: string): Promise<void> {
    this.exports.delete(id);
    const r = await fetch(`${this.base}/api/export/cancel?id=${encodeURIComponent(id)}`, { method: 'POST' });
    await check(r, 'Cancelling the export');
  }

  // ---------------------------------------------------------------- file export (MP4 made in the page)

  /** File exports not yet finished or cancelled; cancelled with a beacon when the page goes away
   *  (reload, window closed) so their partial files are deleted at once. */
  private fileExports = new Set<string>();
  private pagehideHooked = false;

  async exportFileBegin(req: ExportFileBegin): Promise<{ id: string; file: string }> {
    const r = await fetch(`${this.base}/api/export/file/begin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    const res = await (await check(r, 'Starting the video file')).json() as { id: string; file: string };
    this.exports.set(res.id, performance.now());
    this.fileExports.add(res.id);
    if (!this.pagehideHooked && typeof window !== 'undefined') {
      this.pagehideHooked = true;
      window.addEventListener('pagehide', () => {
        for (const id of this.fileExports) navigator.sendBeacon(`${this.base}/api/export/file/cancel?id=${encodeURIComponent(id)}`);
        this.fileExports.clear();
      });
    }
    return res;
  }

  async exportFileAppend(id: string, at: number, data: Blob): Promise<void> {
    this.touch(id);
    const r = await fetch(`${this.base}/api/export/file/append?id=${encodeURIComponent(id)}&at=${at}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: data,
    });
    await check(r, 'Writing the video file');
  }

  async exportFileWrite(id: string, at: number, data: Blob): Promise<void> {
    this.touch(id);
    const r = await fetch(`${this.base}/api/export/file/write?id=${encodeURIComponent(id)}&at=${at}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: data,
    });
    await check(r, 'Writing the video file');
  }

  async exportFileFinish(id: string): Promise<{ file: string; bytes: number }> {
    this.touch(id);
    try {
      const r = await fetch(`${this.base}/api/export/file/finish?id=${encodeURIComponent(id)}`, { method: 'POST' });
      return await (await check(r, 'Finishing the video file')).json();
    } finally {
      this.exports.delete(id);
      this.fileExports.delete(id);
    }
  }

  async exportFileCancel(id: string): Promise<void> {
    this.exports.delete(id);
    this.fileExports.delete(id);
    const r = await fetch(`${this.base}/api/export/file/cancel?id=${encodeURIComponent(id)}`, { method: 'POST' });
    await check(r, 'Cancelling the export');
  }

  async ffmpegAvailable(): Promise<boolean> {
    const r = await fetch(`${this.base}/api/export/ffmpeg`);
    const body = await (await check(r, 'Asking the server about ffmpeg')).json() as { available?: unknown };
    return body?.available === true;
  }

  async reveal(file: string): Promise<void> {
    const r = await fetch(`${this.base}/api/reveal?path=${encodeURIComponent(file)}`, { method: 'POST' });
    await check(r, 'Showing the file in Explorer');
  }
}

/** Download a demo from the server with progress and cancel. */
export async function downloadDemo(path: string, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Uint8Array> {
  const r = await fetch(`/api/demo?path=${encodeURIComponent(path)}`, { signal });
  await check(r, 'Loading the demo file');
  const total = Number(r.headers.get('Content-Length') ?? 0);
  if (!r.body || !total) return new Uint8Array(await r.arrayBuffer());
  const out = new Uint8Array(total);
  const reader = r.body.getReader();
  let off = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (off + value.length > out.length) throw new Error('The demo file changed while it was being read');
    out.set(value, off);
    off += value.length;
    onProgress(off, total);
  }
  return off === total ? out : out.subarray(0, off);
}

/** Save a demo file export (.dem or .zip) in the video folder; answers the full path it got. */
export async function saveExportFile(name: string, ext: '.dem' | '.zip', data: Uint8Array): Promise<string> {
  const r = await fetch(`/api/export/save?name=${encodeURIComponent(name)}&ext=${encodeURIComponent(ext)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: data as BufferSource,
  });
  return ((await (await check(r, 'Saving the demo')).json()) as { file: string }).file;
}

/** Write "<name>.studio.json" next to a demo saved by saveExportFile. */
export async function saveDemoSidecar(demoFile: string, sidecar: unknown): Promise<string> {
  const r = await fetch(`/api/export/sidecar?for=${encodeURIComponent(demoFile)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sidecar, null, 2),
  });
  return ((await (await check(r, 'Saving the edits file')).json()) as { file: string }).file;
}

/** The "<name>.studio.json" next to a listed demo, or null when it has none. */
export async function fetchDemoSidecar(path: string): Promise<unknown | null> {
  const r = await fetch(`/api/demo/sidecar?path=${encodeURIComponent(path)}`);
  if (r.status === 204 || r.status === 404) return null;
  await check(r, 'Reading the edits file');
  return r.json();
}
