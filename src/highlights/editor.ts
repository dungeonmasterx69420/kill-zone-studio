// State of the Highlights editor for the open demo: the highlights (found automatically plus the
// ones added by hand), which one is selected and playing in the main view, the selected piece,
// cut, effect and range on the timeline, the stitch list and saving. The right panel
// (./panel.ts) and the timeline under the view (./timeline.ts) both draw from it and change it
// through its methods; every change ends in emit().
import type { StudioApp } from '../app/app.ts';
import type { DemoTimeline } from '../contract/types.ts';
import { createJobSource, type JobSource } from '../clips/compositor.ts';
import { detectHighlights } from './detect.ts';
import {
  applyEdit, editOf, isEdited, jobFor, keptPieces, manualHighlight, MIN_PIECE, type HighlightEdit,
} from './edit.ts';
import { highlightFromSidecar, readSidecar, type DemoSidecar } from './demoexport.ts';
import { flushHighlightSaves, loadHighlights, onFlushHighlightSaves, saveHighlights, type SavedHighlights } from './store.ts';
import { DEFAULT_OUTPUT, type Highlight, type RenderJob, type StitchTransition } from './types.ts';

/** Highlights where the player was in the demo less than this share of the time are hidden until
 *  the user asks for them (client recordings lose players outside the recorder's view). */
export const MIN_SHOWN_COVERAGE = 0.5;

const OUTPUT_KEY = 'kzds.highlights.output';
const FORMAT_KEY = 'kzds.highlights.format';

/** What an export makes: a video, or demo files cut from the open demo. */
export type ExportFormat = 'mp4' | 'dem';

export type TimelineSelection =
  | { kind: 'piece'; index: number }
  | { kind: 'cut'; time: number }
  | { kind: 'effect'; id: string }
  | null;

interface DemoState {
  key: string;
  fileName: string;
  endTime: number;
  all: Highlight[];
  checked: string[];
  transitions: Record<string, StitchTransition>;
  /** Detection and the saved record are both in. */
  ready: boolean;
}

export class HighlightEditor {
  readonly app: StudioApp;
  private demo: DemoState | null = null;
  private selectedId: string | null = null;
  /** What is picked on the timeline of the selected highlight. */
  sel: TimelineSelection = null;
  /** Range picked on the timeline (demo times) for new effects; in demo mode the marked range. */
  range: { a: number | null; b: number | null } = { a: null, b: null };
  /** Show highlights where the player was mostly outside the recorder's view. */
  showHidden = false;
  /** An export is running (buttons are off). */
  exporting = false;
  /** Waiting for a click on the view to set this zoom effect's target. */
  pickingZoom: string | null = null;
  output: RenderJob['output'] = loadOutput();
  /** The last export format the user picked (MP4 by default). */
  format: ExportFormat = loadFormat();
  /** A message for the panel (detection failed, nothing found...). */
  message = '';

  private source: JobSource | null = null;
  private listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSaved = '';
  private rebuildQueued = false;

  constructor(app: StudioApp) {
    this.app = app;
    app.on('timeline', () => this.openDemo());
    app.on('state', () => {
      // the view went back to the demo ("Back to the demo"): leave the highlight
      if (this.source && app.frameSource !== this.source) this.dropPreview();
    });
    onFlushHighlightSaves(() => this.saveNow());
    addEventListener('pagehide', () => this.saveNow());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') this.saveNow(); });
    this.openDemo();
  }

  on(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  emit(): void {
    for (const cb of [...this.listeners]) {
      try { cb(); } catch (err) { console.error('[highlights] listener failed', err); }
    }
  }

  // ------------------------------------------------------------ demo

  get ready(): boolean { return !!this.demo?.ready; }

  private openDemo(): void {
    this.saveNow();
    this.dropPreview(false);
    this.selectedId = null;
    this.sel = null;
    this.range = { a: null, b: null };
    this.pickingZoom = null;
    this.message = '';
    const tl = this.app.timeline;
    if (!tl) { this.demo = null; this.emit(); return; }
    const key = this.app.state.demoPath ?? tl.info.fileName;
    const d: DemoState = { key, fileName: tl.info.fileName, endTime: tl.info.endTime, all: [], checked: [], transitions: {}, ready: false };
    // a demo file export opened with its .studio.json next to it
    const sidecar = readSidecar(this.app.demoSidecar);
    this.demo = d;
    this.emit();
    // detection takes a moment on a long demo: let the window draw first
    setTimeout(() => {
      if (this.demo !== d || this.app.timeline !== tl) return;
      try {
        d.all = detectHighlights(tl, this.app.map);
      } catch (err) {
        console.error('[highlights] detection failed', err);
        this.message = `Highlights could not be found: ${(err as Error)?.message ?? err}`;
      }
      void loadHighlights(key).then((saved) => {
        if (this.demo !== d || this.app.timeline !== tl) return;
        let imported: Highlight | null = null;
        // edits saved for this demo win; the sidecar only fills a demo opened for the first time
        if (saved && saved.fileName === d.fileName && Math.abs(saved.endTime - d.endTime) <= 0.5) this.restore(tl, d, saved);
        else if (sidecar) imported = this.importSidecar(tl, d, sidecar);
        d.ready = true;
        this.lastSaved = this.fingerprint();
        if (imported) {
          this.select(imported.id, false);
          this.queueSave();
        }
        this.emit();
      });
    }, 30);
  }

  private restore(tl: DemoTimeline, d: DemoState, saved: SavedHighlights): void {
    const min = tl.info.startTime, max = tl.info.endTime;
    for (const h of d.all) {
      const e = saved.edits[h.id];
      if (e) applyEdit(h, e, min, max);
    }
    for (const m of saved.manual) {
      if (!m || typeof m.id !== 'string' || !Number.isFinite(m.autoStart) || !Number.isFinite(m.autoEnd)) continue;
      const h: Highlight = { ...m, cuts: [], removed: [], effects: [] };
      applyEdit(h, m, min, max);
      d.all.push(h);
    }
    sortHighlights(d.all);
    const ids = new Set(d.all.map((h) => h.id));
    d.checked = saved.checked.filter((id) => ids.has(id));
    d.transitions = { ...saved.transitions };
  }

  /** Add the highlight a sidecar describes, in place of the detected one with the same kills. */
  private importSidecar(tl: DemoTimeline, d: DemoState, s: DemoSidecar): Highlight {
    const h = highlightFromSidecar(s, tl.info.startTime, tl.info.endTime);
    const same = (x: Highlight) => x.kind !== 'manual' && x.slot === h.slot && x.kills.length > 0
      && x.kills.some((k) => h.kills.some((m) => Math.abs(m.time - k.time) < 0.05));
    d.all = d.all.filter((x) => !same(x));
    d.all.push(h);
    sortHighlights(d.all);
    console.info(`[highlights] edits restored from the sidecar of ${s.sourceDemo}`);
    return h;
  }

  // ------------------------------------------------------------ saving

  private fingerprint(): string {
    const d = this.demo;
    if (!d) return '';
    return JSON.stringify(this.record(d));
  }

  private record(d: DemoState): SavedHighlights {
    const edits: Record<string, HighlightEdit> = {};
    const manual: Highlight[] = [];
    for (const h of d.all) {
      if (h.kind === 'manual') manual.push({ ...h, kills: h.kills.map((k) => ({ ...k, tags: [...k.tags] })), ...editOf(h) });
      else if (isEdited(h)) edits[h.id] = editOf(h);
    }
    const transitions: Record<string, StitchTransition> = {};
    for (let i = 0; i + 1 < d.checked.length; i++) {
      const k = pairKey(d.checked[i], d.checked[i + 1]);
      if (d.transitions[k] && d.transitions[k] !== 'cut') transitions[k] = d.transitions[k];
    }
    return { version: 1, fileName: d.fileName, endTime: d.endTime, edits, manual, checked: [...d.checked], transitions };
  }

  saveNow(): void {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const d = this.demo;
    if (!d || !d.ready) return;
    const rec = this.record(d);
    const fp = JSON.stringify(rec);
    if (fp === this.lastSaved) return;
    this.lastSaved = fp;
    void saveHighlights(d.key, rec);
  }

  private queueSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  flush(): Promise<void> { return flushHighlightSaves(); }

  // ------------------------------------------------------------ lists

  all(): Highlight[] { return this.demo?.all ?? []; }

  byId(id: string | null): Highlight | null {
    if (!id) return null;
    return this.demo?.all.find((h) => h.id === id) ?? null;
  }

  /** Player picked in the left panel, or null for everybody. */
  player(): number | null { return this.app.state.highlightPlayer; }

  /** Highlights shown for the picked player (or everybody), by round then time. The ones with low
   *  coverage only when showHidden; `hidden` counts the others. */
  visible(): { list: Highlight[]; hidden: number } {
    const slot = this.player();
    const mine = this.all().filter((h) => slot === null || h.slot === slot);
    const list = mine.filter((h) => this.showHidden || h.kind === 'manual' || h.coverage >= MIN_SHOWN_COVERAGE || h.id === this.selectedId);
    return { list, hidden: mine.length - list.length };
  }

  selected(): Highlight | null { return this.byId(this.selectedId); }

  // ------------------------------------------------------------ preview in the main view

  /** Select a highlight and play it in the main view from its start (null: back to the demo). */
  select(id: string | null, play = true): void {
    const h = this.byId(id);
    this.sel = null;
    this.range = { a: null, b: null };
    this.pickingZoom = null;
    if (!h) {
      this.selectedId = null;
      this.dropPreview();
      return;
    }
    this.selectedId = h.id;
    this.startPreview(h, 0, play);
    this.emit();
  }

  /** The job the main view plays for a highlight. */
  jobOf(h: Highlight): RenderJob {
    return jobFor([h], [], this.output, this.app.state.demoPath ?? this.app.timeline?.info.fileName ?? '');
  }

  private startPreview(h: Highlight, demoTime: number | null, play: boolean): void {
    const old = this.source;
    const src = createJobSource(this.jobOf(h), this.app);
    this.source = src;
    const from = demoTime === null ? 0 : this.outTime(src, h, demoTime);
    this.app.setFrameSource(src, from);
    if (!play) this.app.pause();
    old?.dispose();
  }

  private dropPreview(emit = true): void {
    const old = this.source;
    if (!old) return;
    this.source = null;
    if (this.app.frameSource === old) this.app.setFrameSource(null);
    old.dispose();
    if (this.selectedId) {
      this.selectedId = null;
      this.sel = null;
      this.range = { a: null, b: null };
      this.pickingZoom = null;
    }
    if (emit) this.emit();
  }

  previewing(): JobSource | null {
    return this.source && this.app.frameSource === this.source ? this.source : null;
  }

  /** Output time of demo time t in a highlight's preview (a deleted or trimmed-away time goes to
   *  the nearest time that is kept). */
  private outTime(src: JobSource, h: Highlight, t: number): number {
    const kept = keptPieces(h);
    if (!kept.length) return 0;
    let best = 0, bestDist = Infinity, demo = t;
    kept.forEach((p, i) => {
      const dist = t < p.start ? p.start - t : t > p.end ? t - p.end : 0;
      if (dist < bestDist) { bestDist = dist; best = i; demo = Math.min(p.end, Math.max(p.start, t)); }
    });
    return src.plan.outAt(best, demo);
  }

  /** Demo time on screen (the highlight's in a preview, else the demo's). */
  demoTime(): number {
    const src = this.previewing();
    if (src) {
      const at = src.plan.demoAt(this.app.frameTime);
      if (at) return at.demo;
    }
    return this.app.state.time;
  }

  /** Show demo time t: inside the highlight while one is selected, else in the demo. */
  seekDemo(t: number): void {
    const h = this.selected();
    const src = this.previewing();
    if (h && src) { this.app.seek(this.outTime(src, h, t)); return; }
    this.app.seek(t);
  }

  /** A highlight's data changed: save it and redraw the preview at the same moment (once per frame
   *  while dragging). */
  changed(h: Highlight): void {
    this.queueSave();
    if (h.id === this.selectedId && this.previewing() && !this.rebuildQueued) {
      this.rebuildQueued = true;
      requestAnimationFrame(() => {
        this.rebuildQueued = false;
        const cur = this.selected();
        if (!cur || !this.previewing()) return;
        const t = this.demoTime();
        this.startPreview(cur, t, this.app.state.playing);
        this.emit();
      });
    }
    this.emit();
  }

  /** The demo's start and end (limits for trims and effects). */
  limits(): { min: number; max: number } {
    const tl = this.app.timeline;
    return tl ? { min: tl.info.startTime, max: tl.info.endTime } : { min: 0, max: 0 };
  }

  // ------------------------------------------------------------ manual highlights

  /** The marked range (demo mode) as a new manual highlight of the watched player; selects it. */
  addManual(a: number, b: number): Highlight | null {
    const tl = this.app.timeline, d = this.demo;
    if (!tl || !d) return null;
    if (Math.abs(b - a) < MIN_PIECE) return null;
    const slot = this.app.state.watched || this.player() || tl.players[0]?.slot || 0;
    const h = manualHighlight(tl, slot, a, b);
    d.all.push(h);
    sortHighlights(d.all);
    this.range = { a: null, b: null };
    this.queueSave();
    this.select(h.id);
    return h;
  }

  removeManual(id: string): void {
    const d = this.demo;
    const h = this.byId(id);
    if (!d || !h || h.kind !== 'manual') return;
    if (this.selectedId === id) this.select(null);
    d.all = d.all.filter((x) => x.id !== id);
    d.checked = d.checked.filter((x) => x !== id);
    this.queueSave();
    this.emit();
  }

  // ------------------------------------------------------------ stitch list

  checked(): string[] { return this.demo?.checked ?? []; }

  isChecked(id: string): boolean { return this.checked().includes(id); }

  toggleCheck(id: string, on?: boolean): void {
    const d = this.demo;
    if (!d) return;
    const has = d.checked.includes(id);
    const want = on ?? !has;
    if (want && !has) d.checked.push(id);
    else if (!want && has) d.checked = d.checked.filter((x) => x !== id);
    else return;
    this.queueSave();
    this.emit();
  }

  /** Tick every shown highlight from `fromId` to `toId` (shift-click). */
  checkRange(fromId: string, toId: string): void {
    const list = this.visible().list;
    const a = list.findIndex((h) => h.id === fromId), b = list.findIndex((h) => h.id === toId);
    if (a < 0 || b < 0) { this.toggleCheck(toId, true); return; }
    const d = this.demo!;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (!d.checked.includes(list[i].id)) d.checked.push(list[i].id);
    this.queueSave();
    this.emit();
  }

  clearChecked(): void {
    const d = this.demo;
    if (!d || !d.checked.length) return;
    d.checked = [];
    this.queueSave();
    this.emit();
  }

  /** Move the ticked highlight at index `from` of the stitch order to index `to`. */
  moveChecked(from: number, to: number): void {
    const d = this.demo;
    if (!d || from === to || from < 0 || from >= d.checked.length) return;
    const [id] = d.checked.splice(from, 1);
    d.checked.splice(Math.max(0, Math.min(d.checked.length, to)), 0, id);
    this.queueSave();
    this.emit();
  }

  transition(a: string, b: string): StitchTransition {
    return this.demo?.transitions[pairKey(a, b)] ?? 'cut';
  }

  setTransition(a: string, b: string, t: StitchTransition): void {
    const d = this.demo;
    if (!d) return;
    d.transitions[pairKey(a, b)] = t;
    this.queueSave();
    this.emit();
  }

  /** The stitched video's job (ticked highlights in order). */
  stitchJob(): RenderJob | null {
    const ids = this.checked();
    const hs = ids.map((id) => this.byId(id)).filter((h): h is Highlight => !!h);
    if (hs.length < 2) return null;
    const transitions = hs.slice(1).map((h, i) => this.transition(hs[i].id, h.id));
    const tl = this.app.timeline;
    const base = tl ? tl.info.fileName.replace(/\.dem$/i, '') : 'highlights';
    return jobFor(hs, transitions, this.output, this.app.state.demoPath ?? tl?.info.fileName ?? '', `${base} ${hs.length} highlights`);
  }

  setFormat(f: ExportFormat): void {
    this.format = f;
    try { localStorage.setItem(FORMAT_KEY, f); } catch { /* storage off */ }
    this.emit();
  }

  /** The highlights a stitched export takes, in order, and its file name base (no extension). */
  stitchList(): { list: Highlight[]; name: string } | null {
    const hs = (this.demo?.checked ?? []).map((id) => this.byId(id)).filter((h): h is Highlight => !!h);
    if (hs.length < 2) return null;
    const tl = this.app.timeline;
    const base = tl ? tl.info.fileName.replace(/\.dem$/i, '') : 'highlights';
    return { list: hs, name: `${base} ${hs.length} highlights` };
  }

  setOutput(o: Partial<RenderJob['output']>): void {
    this.output = { ...this.output, ...o };
    try { localStorage.setItem(OUTPUT_KEY, JSON.stringify(this.output)); } catch { /* storage off */ }
    this.emit();
  }
}

function pairKey(a: string, b: string): string {
  return `${a}>${b}`;
}

/** By round, then start time, then player. */
export function sortHighlights(list: Highlight[]): void {
  list.sort((a, b) => (a.round || 1e9) - (b.round || 1e9) || a.start - b.start || a.slot - b.slot);
}

function loadFormat(): ExportFormat {
  try { return localStorage.getItem(FORMAT_KEY) === 'dem' ? 'dem' : 'mp4'; } catch { return 'mp4'; }
}

function loadOutput(): RenderJob['output'] {
  try {
    const v = JSON.parse(localStorage.getItem(OUTPUT_KEY) ?? 'null') as Partial<RenderJob['output']> | null;
    if (v && [1920, 1280, 1440].includes(v.width ?? 0) && [1080, 720].includes(v.height ?? 0) && (v.fps === 30 || v.fps === 60)) {
      return { ...DEFAULT_OUTPUT, width: v.width!, height: v.height!, fps: v.fps };
    }
  } catch { /* use the default */ }
  return { ...DEFAULT_OUTPUT };
}

