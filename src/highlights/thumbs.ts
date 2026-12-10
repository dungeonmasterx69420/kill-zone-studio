// Thumbnail pictures of highlights: one raw frame (no effects) at the first kill, rendered through
// the same engine as the preview, a few at a time between the main view's frames, and kept for
// as long as the demo is open.
import type { StudioApp } from '../app/app.ts';
import { createJobSource } from '../clips/compositor.ts';
import { jobFor } from './edit.ts';
import type { Highlight } from './types.ts';

export const THUMB_W = 320;
export const THUMB_H = 180;

export class Thumbs {
  private app: StudioApp;
  private cache = new Map<string, string>();
  private waiting = new Map<string, { h: Highlight; img: HTMLImageElement[] }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Thumbnails are off while an export runs (it needs the viewer). */
  busy: () => boolean = () => false;

  constructor(app: StudioApp) {
    this.app = app;
    app.on('timeline', () => { this.cache.clear(); this.waiting.clear(); });
  }

  /** The moment the thumbnail shows: a beat before the first kill, else the middle. */
  private momentOf(h: Highlight): number {
    const k = h.kills.find((x) => x.time >= h.start && x.time <= h.end);
    const t = k ? k.time - 0.15 : (h.start + h.end) / 2;
    return Math.min(h.end - 0.05, Math.max(h.start, t));
  }

  private keyOf(h: Highlight): string {
    return `${h.id}@${this.momentOf(h).toFixed(2)}`;
  }

  /** Fill `img` with the highlight's picture now or as soon as it is drawn. */
  show(h: Highlight, img: HTMLImageElement): void {
    const key = this.keyOf(h);
    const url = this.cache.get(key);
    if (url) { img.src = url; return; }
    const w = this.waiting.get(key);
    if (w) w.img.push(img); else this.waiting.set(key, { h, img: [img] });
    this.schedule(30);
  }

  private schedule(ms: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.next(); }, ms);
  }

  private next(): void {
    if (!this.waiting.size || !this.app.timeline) return;
    if (this.busy() || this.app.exporting()) { this.schedule(1000); return; }
    // skip pictures whose card left the panel
    for (const [key, w] of this.waiting) {
      w.img = w.img.filter((i) => i.isConnected);
      if (!w.img.length) this.waiting.delete(key);
    }
    const first = this.waiting.entries().next();
    if (first.done) return;
    const [key, w] = first.value;
    this.waiting.delete(key);
    try {
      const url = this.render(w.h);
      if (url) {
        this.cache.set(key, url);
        for (const i of w.img) i.src = url;
      }
    } catch (err) {
      console.warn('[highlights] thumbnail failed', err);
    }
    // gentler while a highlight or the demo plays
    this.schedule(this.app.state.playing ? 250 : 40);
  }

  private render(h: Highlight): string | null {
    const t = this.momentOf(h);
    const raw: Highlight = { ...h, start: Math.max(h.start, t - 0.05), end: Math.min(h.end, t + 0.05), cuts: [], removed: [], effects: [] };
    if (!(raw.end > raw.start)) return null;
    const src = createJobSource(jobFor([raw], [], { width: THUMB_W, height: THUMB_H, fps: 30, crf: 23 }, ''), this.app, { pixelRatio: 1 });
    try {
      const c = document.createElement('canvas');
      c.width = THUMB_W;
      c.height = THUMB_H;
      const g = c.getContext('2d');
      if (!g) return null;
      src.draw(g, THUMB_W, THUMB_H, Math.min(src.duration, 0.05));
      return c.toDataURL('image/jpeg', 0.82);
    } finally {
      src.dispose();
    }
  }
}
