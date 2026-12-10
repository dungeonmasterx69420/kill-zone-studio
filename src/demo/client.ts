// Main-thread side of the demo worker.
import type { DemoTimeline } from '../contract/types.ts';
import type { ParseOptions, TimelineData } from '../contract/modules.ts';
import { createTimeline } from './index.ts';

/**
 * Parse a demo in a module worker and build its timeline on this thread.
 * The bytes are transferred to the worker (the caller's Uint8Array is detached afterwards
 * unless it is a view of a larger buffer, in which case a copy is sent).
 * opts.signal: aborting stops the worker at once and rejects with an AbortError.
 */
export function parseDemoInWorker(bytes: Uint8Array, opts: ParseOptions = {}): Promise<DemoTimeline> {
  return new Promise((resolve, reject) => {
    const signal = opts.signal;
    const aborted = () => new DOMException('The demo was not opened (cancelled)', 'AbortError');
    if (signal?.aborted) { reject(aborted()); return; }
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const done = () => {
      settled = true;
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      done();
      reject(aborted());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (ev: MessageEvent) => {
      if (settled) return;
      const msg = ev.data as { type: 'progress'; f: number } | { type: 'done'; data: TimelineData } | { type: 'error'; message: string };
      if (msg.type === 'progress') { opts.onProgress?.(msg.f); return; }
      done();
      if (msg.type === 'done') {
        try { resolve(createTimeline(msg.data)); } catch (e) { reject(e); }
      } else {
        reject(new Error(msg.message));
      }
    };
    worker.onerror = (ev: ErrorEvent) => {
      if (settled) return;
      done();
      reject(new Error(ev.message || 'demo worker failed'));
    };
    const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer;
    const send = whole ? bytes : bytes.slice();
    worker.postMessage({ bytes: send, fileName: opts.fileName }, [send.buffer as ArrayBuffer]);
  });
}

/**
 * Cut ranges out of a demo in a module worker (src/demo/trimworker.ts). The bytes are transferred
 * like parseDemoInWorker's. onProgress(done) after each range; signal stops the worker.
 */
export function trimDemoInWorker(
  bytes: Uint8Array, ranges: { start: number; end: number }[], onProgress?: (done: number) => void, signal?: AbortSignal,
): Promise<import('./writer.ts').TrimResult[]> {
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException('The export was cancelled', 'AbortError');
    if (signal?.aborted) { reject(aborted()); return; }
    const worker = new Worker(new URL('./trimworker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const done = () => { settled = true; worker.terminate(); signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { if (settled) return; done(); reject(aborted()); };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (ev: MessageEvent) => {
      if (settled) return;
      const msg = ev.data as { type: 'progress'; done: number } | { type: 'done'; results: import('./writer.ts').TrimResult[] } | { type: 'error'; message: string };
      if (msg.type === 'progress') { onProgress?.(msg.done); return; }
      done();
      if (msg.type === 'done') resolve(msg.results);
      else reject(new Error(msg.message));
    };
    worker.onerror = (ev: ErrorEvent) => { if (settled) return; done(); reject(new Error(ev.message || 'demo worker failed')); };
    const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer;
    const send = whole ? bytes : bytes.slice();
    worker.postMessage({ bytes: send, ranges }, [send.buffer as ArrayBuffer]);
  });
}
