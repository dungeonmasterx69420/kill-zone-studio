// Studio model cache: parsed models and their GPU data, by game path. Loading is async; the
// render loop asks with get() and only draws models that are ready (setTimeline preloads them all
// so exported frames never miss a model).
import { loadStudioModel } from '../../formats/mdl.ts';
import type { GameFS } from '../../core/gamefs.ts';
import { normalizeGamePath } from '../../core/gamefs.ts';
import { StudioGpuModel } from './gpu.ts';

export class StudioCache {
  private fs: GameFS;
  private ready = new Map<string, StudioGpuModel | null>();
  private pending = new Map<string, Promise<StudioGpuModel | null>>();
  private warned = new Set<string>();

  constructor(fs: GameFS) {
    this.fs = fs;
  }

  /** The model if it is loaded (null if it failed or is still loading); starts loading it otherwise. */
  get(path: string): StudioGpuModel | null {
    const key = normalizeGamePath(path);
    const r = this.ready.get(key);
    if (r !== undefined) return r;
    void this.load(key);
    return null;
  }

  /** Whether the path has been tried (loaded or failed). */
  settled(path: string): boolean {
    return this.ready.has(normalizeGamePath(path));
  }

  load(path: string): Promise<StudioGpuModel | null> {
    const key = normalizeGamePath(path);
    const r = this.ready.get(key);
    if (r !== undefined) return Promise.resolve(r);
    let p = this.pending.get(key);
    if (!p) {
      p = loadStudioModel(this.fs, key).then((m) => {
        const gpu = m ? new StudioGpuModel(key, m) : null;
        if (!m && !this.warned.has(key)) {
          this.warned.add(key);
          console.warn(`[viewer] studio model not found or unreadable: ${key}`);
        }
        this.ready.set(key, gpu);
        this.pending.delete(key);
        return gpu;
      }, (err) => {
        console.warn(`[viewer] studio model ${key} failed to load: ${(err as Error)?.message ?? err}`);
        this.ready.set(key, null);
        this.pending.delete(key);
        return null;
      });
      this.pending.set(key, p);
    }
    return p;
  }

  dispose(): void {
    for (const g of this.ready.values()) g?.dispose();
    this.ready.clear();
  }
}
