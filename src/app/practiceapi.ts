// Client for the practice config route of the local server (server/practice.ts). The page sends the
// file's text; the server decides the file (cstrike\kz_practice.cfg), checks the text and never
// replaces a file the program did not write.
export type PracticeFileState = 'none' | 'ours' | 'other';

async function answer<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let msg = `Saving the practice config failed (HTTP ${r.status}).`;
    try { const b = await r.json() as { error?: string }; if (b?.error) msg = b.error; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

export const practiceTarget = (): Promise<{ path: string; state: PracticeFileState }> =>
  fetch('/api/trainer/practice', { cache: 'no-store' }).then((r) => answer(r));

export const savePractice = (text: string): Promise<{ path: string }> =>
  fetch('/api/trainer/practice', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }).then((r) => answer(r));
