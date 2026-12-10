// Module worker: parses one demo off the main thread.
// in:  { bytes: Uint8Array, fileName?: string }
// out: { type: 'progress', f } ... then { type: 'done', data } (typed arrays transferred) or { type: 'error', message }
import { parseDemo, timelineTransferables } from './index.ts';

interface WorkerScope {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (ev: MessageEvent) => {
  const { bytes, fileName } = ev.data as { bytes: Uint8Array; fileName?: string };
  try {
    let last = -1;
    const data = parseDemo(bytes, {
      fileName,
      onProgress: (f) => {
        const p = Math.round(f * 100);
        if (p !== last) { last = p; scope.postMessage({ type: 'progress', f }); }
      },
    });
    scope.postMessage({ type: 'done', data }, timelineTransferables(data));
  } catch (e) {
    scope.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
