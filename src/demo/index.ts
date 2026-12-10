// Demo module entry points (module A).
//   parseDemo(bytes, opts)       -> TimelineData   (plain data + typed arrays; runs in Node and in a worker)
//   createTimeline(data)         -> DemoTimeline   (random access, sample(t) per rendered frame)
//   timelineTransferables(data)  -> ArrayBuffer[]  (for postMessage transfer lists)
import type { DemoTimeline } from '../contract/types.ts';
import type { ParseOptions, TimelineData } from '../contract/modules.ts';
import { DemoParser } from './parser.ts';
import { finalize } from './finalize.ts';
import type { TLData } from './data.ts';
import { Timeline } from './timeline.ts';

export type { TLData } from './data.ts';
export { Timeline } from './timeline.ts';

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function parseDemo(bytes: Uint8Array, opts: ParseOptions = {}): TimelineData {
  const t0 = now();
  const raw = new DemoParser(bytes, {
    fileName: opts.fileName,
    // the frame walk is ~95% of the work; finalize gets the last 5%
    onProgress: opts.onProgress ? (f) => opts.onProgress?.(f * 0.95) : undefined,
  }).run();
  const data = finalize(raw, 0);
  data.stats.parseMs = now() - t0;
  opts.onProgress?.(1);
  return data as unknown as TimelineData;
}

export function createTimeline(data: TimelineData): DemoTimeline {
  return new Timeline(data as unknown as TLData);
}

/** Every ArrayBuffer behind the typed arrays in the data (each listed once). */
export function timelineTransferables(data: TimelineData): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  const seen = new Set<object>();
  const walk = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    if (ArrayBuffer.isView(v)) {
      const b = v.buffer;
      if (b instanceof ArrayBuffer && b.byteLength > 0) out.add(b);
      return;
    }
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      // arrays of plain event objects hold no typed arrays: skip long ones quickly
      if (v.length > 64 && v[0] && typeof v[0] === 'object' && !ArrayBuffer.isView(v[0]) && !hasTyped(v[0])) return;
      for (const x of v) walk(x);
      return;
    }
    for (const k of Object.keys(v)) walk((v as Record<string, unknown>)[k]);
  };
  walk(data);
  return [...out];
}

function hasTyped(o: object): boolean {
  for (const k of Object.keys(o)) {
    const x = (o as Record<string, unknown>)[k];
    if (ArrayBuffer.isView(x)) return true;
    if (x && typeof x === 'object' && !Array.isArray(x) && hasTyped(x)) return true;
  }
  return false;
}
