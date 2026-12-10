// Module worker: cuts ranges out of one demo (src/demo/writer.ts) off the main thread.
// in:  { bytes: Uint8Array, ranges: { start, end }[] }
// out: { type: 'progress', done } after each range, then { type: 'done', results } (bytes
//      transferred) or { type: 'error', message }
import { trimDemo, type TrimResult } from './writer.ts';

interface WorkerScope {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (ev: MessageEvent) => {
  const { bytes, ranges } = ev.data as { bytes: Uint8Array; ranges: { start: number; end: number }[] };
  try {
    const results: TrimResult[] = [];
    ranges.forEach((r, i) => {
      results.push(trimDemo(bytes, r));
      scope.postMessage({ type: 'progress', done: i + 1 });
    });
    scope.postMessage({ type: 'done', results }, results.map((r) => r.bytes.buffer as ArrayBuffer));
  } catch (e) {
    scope.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
