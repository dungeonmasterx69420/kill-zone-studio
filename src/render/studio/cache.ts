// Studio model cache: parsed models and their GPU data, by game path. Loading is async; the
// render loop asks with get() and only draws models that are ready (setTimeline preloads them all
// so exported frames never miss a model). A weapon model that is not there (a server's own model
// that could not be found) is drawn as the stock model of the weapon it is named after.
import { loadStudioModel } from '../../formats/mdl.ts';
import type { GameFS } from '../../core/gamefs.ts';
import { normalizeGamePath } from '../../core/gamefs.ts';
import { stockModelPath } from '../../core/serverfiles.ts';
import { StudioGpuModel } from './gpu.ts';

export class StudioCache {
  private fs: GameFS;
  private ready = new Map<string, StudioGpuModel | null>();
  private pending = new Map<string, Promise<StudioGpuModel | null>>();
  private warned = new Set<string>();
  /** Paths drawn as another path's model (their own file is not there). */
  private standIns = new Set<string>();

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
      p = loadStudioModel(this.fs, key).then(async (m) => {
        let gpu = m ? new StudioGpuModel(key, m) : null;
        const stock = m ? null : stockModelPath(key);
        if (stock) {
          gpu = await this.load(stock);
          if (gpu) this.standIns.add(key);
        }
        if (!m && !this.warned.has(key)) {
          this.warned.add(key);
          console.warn(`[viewer] studio model not found or unreadable: ${key}${gpu ? ` (drawn as ${stock})` : ''}`);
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

  /** Try the models again that were not there or are drawn as a stand-in (their files may have arrived). */
  retryMissing(): void {
    for (const [key, g] of [...this.ready]) if (!g || this.standIns.has(key)) this.ready.delete(key);
    this.standIns.clear();
    this.warned.clear();
  }

  dispose(): void {
    for (const [key, g] of this.ready) if (!this.standIns.has(key)) g?.dispose();
    this.ready.clear();
    this.standIns.clear();
  }
}
