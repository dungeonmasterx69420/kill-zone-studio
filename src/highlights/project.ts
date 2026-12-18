// The project of the open demo: the clips (found automatically plus the ones added by hand) with
// their rough cuts, the movie on the Edit screen's timeline, what is picked on each screen, undo,
// saving, and the preview that plays in the main view. The panels and timelines of the three
// screens draw from it and change it through its methods; every change ends in emit().
import type { Screen, StudioApp } from '../app/app.ts';
import type { CameraSpec } from '../contract/modules.ts';
import type { DemoTimeline, Vec3 } from '../contract/types.ts';
import { clampShutter } from '../clips/blur.ts';
import { clampFov, FOV_NORMAL } from '../clips/campath.ts';
import { clampFocusDistance, clampStrength } from '../clips/focus.ts';
import { appMoveWorld, createJobSource, type JobSource, type LookFrom } from '../clips/compositor.ts';
import type { MoveWorld } from '../clips/moves.ts';
import { readOutput } from '../clips/output.ts';
import { planJob, type JobPlan, type LayerSpec, type PlannedPiece } from '../clips/plan.ts';
import { outputLength } from '../clips/speed.ts';
import { angleVectors } from '../core/goldsrc.ts';
import { convertOldRecord } from './convert.ts';
import { detectHighlights } from './detect.ts';
import { demoParts, partFromSidecar, rawPart, readSidecar, type DemoPart, type DemoSidecar } from './demoexport.ts';
import {
  addClip, addMarker, cameraBehind, cameraKey, cloneEffect, fitKeys, focusKey, focusValuesAt, followRoughCut, fovKey, highlightName, inMovie,
  isEditedItem, isFocus, isKeyed, isPath, itemsOfClip, jobForClip, jobForItems, keyAt, keysOf, makeEffect, makeMove, manualHighlight, MIN_PIECE,
  moveItem, moveKey, moveToPath, newFocus, newFov, newPath, putCameraKey, putFocusKey, putFovKey, removeClip, removeEffect, removeItem, removeKey,
  removeMarker, resetClip, round3, splitItem, trimClip, trimItem, validEffect, type CameraMoveKind, type CameraPose, type FocusAimValues,
} from './edit.ts';
import {
  addPoint, checkSpeedLine, cloneSpeedLine, emptyLine, keepLength, pointAt, removePoint, scalePoints, slowStretch, SLOW_FACTOR,
} from './speedline.ts';
import { flushProjectSaves, loadOldRecord, loadProject, onFlushProjectSaves, saveProject, type SavedProject } from './store.ts';
import {
  DEFAULT_OUTPUT, TRANSITION_ORDER,
  type CameraKey, type DraftItem, type EffectKey, type EffectOf, type EffectType, type FocusKey, type FovKey, type Highlight, type HighlightEffect,
  type KeyedEffect, type Movie, type MovieItem, type MovieMarker, type RenderJob, type SpeedLine, type SpeedPoint, type StitchTransition,
} from './types.ts';

/** Clips where the player was in the demo less than this share of the time are hidden until the
 *  user asks for them (client recordings lose players outside the recorder's view). */
export const MIN_SHOWN_COVERAGE = 0.5;

const OUTPUT_KEY = 'kzds.highlights.output';
const FORMAT_KEY = 'kzds.highlights.format';
const UNDO_STEPS = 100;

/** What an export makes: a video, or demo files cut from the open demo. */
export type ExportFormat = 'mp4' | 'dem';

/** What the Export screen exports: the movie, or one clip by itself. */
export type ExportTarget = { kind: 'movie' } | { kind: 'clip'; id: string };

/** What is picked on the movie timeline. */
export type EditSelection =
  | { kind: 'item'; id: string }
  | { kind: 'effect'; item: string; id: string }
  /** One key of a camera path, a field of view effect or a focus effect (`effect` is the effect's id). */
  | { kind: 'key'; item: string; effect: string; key: string }
  /** One point of an item's speed line. */
  | { kind: 'speed'; item: string; point: string }
  | { kind: 'marker'; id: string }
  | null;

/** An edit of an item's speed line that is under way (a drag, a slider): the line and the item's
 *  length on screen as they were when it began. */
export interface SpeedEdit {
  item: string;
  line: SpeedLine;
  length: number;
}

/** What keeping an item's length came to on the last edit of its speed line. */
export interface SpeedNote {
  item: string;
  /** Seconds on screen the item should have kept, and the seconds it has. */
  wanted: number;
  got: number;
}

/** A moment marked on the movie timeline, in movie time. */
export interface TimelineMark {
  /** Movie (output) seconds. */
  t: number;
  kind: 'kill' | 'headshot' | 'death' | 'bomb' | 'marker';
  /** The item it is in, and its demo time. */
  item: string;
  demo: number;
  /** A marker's id. */
  id?: string;
  /** For the tooltip: "Kill: rook", "Bomb planted". */
  label: string;
}

interface DemoState {
  key: string;
  fileName: string;
  endTime: number;
  /** The highlights as detection found them (never changed). */
  detected: Highlight[];
  /** Every clip: the detected ones with their rough cuts, and the ones added by hand. */
  all: Highlight[];
  discarded: string[];
  movie: Movie;
  drafts: Record<string, DraftItem[]>;
  /** The saved record came from 1.x. */
  convertedFrom?: 1;
  /** Detection and the saved record are both in. */
  ready: boolean;
}

const BOMB_LABEL: Record<string, string> = { planted: 'Bomb planted', defused: 'Bomb defused', exploded: 'Bomb exploded' };

export class Project {
  readonly app: StudioApp;
  private demo: DemoState | null = null;

  // ---- Clips screen
  private selectedId: string | null = null;
  /** Marked range on the Clips screen (demo times) for a new clip. */
  marks: { a: number | null; b: number | null } = { a: null, b: null };
  /** Show clips where the player was mostly outside the recorder's view. */
  showHidden = false;
  /** Show the clips that were thrown away. */
  showDiscarded = false;

  // ---- Edit screen
  /** What is picked on the movie timeline. */
  sel: EditSelection = null;
  /** Range picked on the movie timeline (movie seconds) for new effects. */
  range: { a: number | null; b: number | null } = { a: null, b: null };
  /** The view shows the movie's moment from the fly camera (app.state.camera, free) with the
   *  camera paths drawn in it, in place of the movie as it will be exported. */
  fly = false;
  /** Set when the last edit of a speed line could not keep its item's length (see keepLength in
   *  ./speedline.ts); the Edit screen says so. */
  speedNote: SpeedNote | null = null;
  /** Draws over the fly camera's picture (the camera paths; set by the Edit screen's path view). */
  flyOverlay: LookFrom['over'] | null = null;
  /** The camera the Clips screen had before the fly camera took its place. */
  private clipsCamera: CameraSpec | null = null;

  // ---- Export screen
  target: ExportTarget = { kind: 'movie' };
  /** An export is running (buttons are off). */
  exporting = false;
  output: RenderJob['output'] = loadOutput();
  /** The last export format the user picked (MP4 by default). */
  format: ExportFormat = loadFormat();

  /** A message for the Clips panel (detection failed...). */
  message = '';
  /** The edits of this demo were made in 1.x and were converted when it was opened just now. */
  convertedNow = false;

  /** The open demo and its map as the orbit and follow cameras read them. */
  private world: MoveWorld;
  private source: JobSource | null = null;
  /** What the source plays: `${screen}|${job as JSON}`. */
  private sourceKey = '';
  private screen: Screen;
  private listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSaved = '';
  private rebuildQueued = false;
  /** The movie's job and plan; dropped on every change. */
  private planCache: { plan: JobPlan | null; job: RenderJob | null } | null = null;
  /** Where the playhead should be once the preview is rebuilt (an item and its demo time). */
  private pendingSeek: { id: string; demo: number } | null = null;
  // undo: the project as JSON before each step
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private committed = '';
  private commitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(app: StudioApp) {
    this.app = app;
    this.world = appMoveWorld(app);
    this.screen = app.state.screen;
    app.on('timeline', () => this.openDemo());
    app.on('state', () => {
      if (app.state.screen !== this.screen) {
        this.screen = app.state.screen;
        this.screenChanged();
        return;
      }
      // the view went back to the demo ("Back to the demo"): leave the clip
      if (this.source && app.frameSource !== this.source) this.dropPreview();
    });
    onFlushProjectSaves(() => this.saveNow());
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
      try { cb(); } catch (err) { console.error('[project] listener failed', err); }
    }
  }

  // ------------------------------------------------------------ demo

  get ready(): boolean { return !!this.demo?.ready; }

  private openDemo(): void {
    this.saveNow();
    this.dropPreview(false);
    this.selectedId = null;
    this.sel = null;
    this.speedNote = null;
    this.range = { a: null, b: null };
    this.marks = { a: null, b: null };
    // a new demo starts in first person (the app set its camera already)
    this.fly = false;
    this.clipsCamera = null;
    this.app.flyPreview = false;
    this.target = { kind: 'movie' };
    this.message = '';
    this.convertedNow = false;
    this.undoStack = [];
    this.redoStack = [];
    this.planCache = null;
    const tl = this.app.timeline;
    if (!tl) { this.demo = null; this.emit(); return; }
    const key = this.app.state.demoPath ?? tl.info.fileName;
    const d: DemoState = {
      key, fileName: tl.info.fileName, endTime: tl.info.endTime, detected: [], all: [], discarded: [],
      movie: { items: [], markers: [] }, drafts: {}, ready: false,
    };
    // a demo file export opened with its .studio.json next to it
    const sidecar = readSidecar(this.app.demoSidecar);
    this.demo = d;
    this.emit();
    // detection takes a moment on a long demo: let the window draw first
    setTimeout(() => {
      if (this.demo !== d || this.app.timeline !== tl) return;
      try {
        d.detected = detectHighlights(tl, this.app.map);
      } catch (err) {
        console.error('[project] detection failed', err);
        this.message = `Highlights could not be found: ${(err as Error)?.message ?? err}`;
      }
      d.all = d.detected.map(cloneClip);
      const same = (r: { fileName: string; endTime: number } | null): boolean => !!r && r.fileName === d.fileName && Math.abs(r.endTime - d.endTime) <= 0.5;
      void (async () => {
        const loaded = await loadProject(key);
        const saved = loaded?.project ?? null;
        const old = same(saved) ? null : await loadOldRecord(key);
        if (this.demo !== d || this.app.timeline !== tl) return;
        let imported: Highlight | null = null;
        let convertedNow = false;
        // a project of an earlier version that was brought up to date: saved right away
        let upgradedNow = false;
        // edits saved for this demo win; the sidecar only fills a demo opened for the first time
        if (saved && same(saved)) {
          this.applyRecord(tl, d, saved);
          upgradedNow = !!loaded?.upgraded;
          if (upgradedNow) console.info(`[project] the project of an earlier version was brought up to date for ${d.fileName}`);
        } else if (old && same(old)) {
          this.applyRecord(tl, d, convertOldRecord(old, d.detected, tl.info.startTime, tl.info.endTime));
          convertedNow = true;
          console.info(`[project] edits made in an earlier version were converted for ${d.fileName}`);
        } else if (sidecar) imported = this.importSidecar(tl, d, sidecar);
        d.ready = true;
        this.planCache = null;
        this.lastSaved = convertedNow || upgradedNow ? '' : this.fingerprint();
        this.committed = this.fingerprint();
        this.convertedNow = convertedNow;
        if (convertedNow || upgradedNow) this.saveNow();
        if (imported) {
          this.queueSave();
          if (this.screen === 'clips') this.select(imported.id, false);
        }
        this.syncPreview();
        this.emit();
      })();
    }, 30);
  }

  /** Put a saved project on the freshly detected clips (values checked, bad ones dropped). */
  private applyRecord(tl: DemoTimeline, d: DemoState, saved: SavedProject): void {
    const min = tl.info.startTime, max = tl.info.endTime;
    const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    d.all = d.detected.map(cloneClip);
    for (const h of d.all) {
      const t = saved.trims[h.id];
      if (t && fin(t.start) && fin(t.end) && t.end > t.start) trimClip(h, t.start, t.end, min, max);
    }
    for (const m of saved.manual) {
      if (!m || typeof m.id !== 'string' || !fin(m.autoStart) || !fin(m.autoEnd) || !fin(m.slot) || !Array.isArray(m.kills)) continue;
      if (d.all.some((h) => h.id === m.id)) continue;
      const h: Highlight = {
        id: m.id, kind: 'manual', badges: Array.isArray(m.badges) ? m.badges.map(String) : ['Manual'], slot: m.slot, playerName: String(m.playerName ?? ''),
        round: fin(m.round) ? m.round : 0, liveRound: fin(m.liveRound) ? m.liveRound : 0,
        kills: m.kills.filter((k) => k && fin(k.time)).map((k) => ({ ...k, tags: Array.isArray(k.tags) ? [...k.tags] : [] })),
        autoStart: m.autoStart, autoEnd: m.autoEnd, start: m.autoStart, end: m.autoEnd, coverage: fin(m.coverage) ? m.coverage : 1,
      };
      if (fin(m.start) && fin(m.end) && m.end > m.start) trimClip(h, m.start, m.end, min, max);
      d.all.push(h);
    }
    sortHighlights(d.all);
    const ids = new Set(d.all.map((h) => h.id));
    d.discarded = saved.discarded.filter((id) => ids.has(id));

    const okRange = (p: { start: number; end: number }): boolean => fin(p?.start) && fin(p?.end) && Math.min(max, p.end) - Math.max(min, p.start) >= MIN_PIECE / 2;
    const effectsOf = (p: { effects?: HighlightEffect[] }): HighlightEffect[] => (Array.isArray(p.effects) ? p.effects : []).filter(validEffect).map((e) => {
      const copy = cloneEffect(e);
      if (isKeyed(copy)) fitKeys(copy);
      return copy;
    });
    const speedOf = (p: { speed?: SpeedLine }): { speed?: SpeedLine } => {
      const speed = checkSpeedLine(p.speed);
      return speed ? { speed } : {};
    };
    const seen = new Set<string>();
    d.movie = { items: [], markers: [] };
    for (const it of saved.movie.items) {
      if (!it || typeof it.id !== 'string' || seen.has(it.id) || !ids.has(it.clipId) || !okRange(it)) continue;
      seen.add(it.id);
      d.movie.items.push({
        id: it.id, clipId: it.clipId, start: round3(Math.max(min, it.start)), end: round3(Math.min(max, it.end)), effects: effectsOf(it),
        ...speedOf(it), transitionIn: TRANSITION_ORDER.includes(it.transitionIn) ? it.transitionIn : 'cut',
      });
    }
    for (const m of saved.movie.markers) {
      if (!m || typeof m.id !== 'string' || !seen.has(m.itemId) || !fin(m.time)) continue;
      d.movie.markers.push({ id: m.id, itemId: m.itemId, time: m.time });
    }
    d.drafts = {};
    for (const [id, list] of Object.entries(saved.drafts)) {
      if (!ids.has(id) || !Array.isArray(list) || inMovie(d.movie, id)) continue;
      const items = list.filter(okRange).map((p) => ({ start: round3(Math.max(min, p.start)), end: round3(Math.min(max, p.end)), effects: effectsOf(p), ...speedOf(p) }));
      if (items.length) d.drafts[id] = items;
    }
    d.convertedFrom = saved.convertedFrom;
    this.planCache = null;
  }

  /** Add the clip a sidecar describes, in place of the detected one with the same kills. */
  private importSidecar(tl: DemoTimeline, d: DemoState, s: DemoSidecar): Highlight {
    const part = partFromSidecar(s, tl.info.startTime, tl.info.endTime);
    const h = part.clip;
    const same = (x: Highlight) => x.kind !== 'manual' && x.slot === h.slot && x.kills.length > 0
      && x.kills.some((k) => h.kills.some((m) => Math.abs(m.time - k.time) < 0.05));
    d.all = d.all.filter((x) => !same(x));
    d.all.push(h);
    sortHighlights(d.all);
    if (!isRawDraft(part.items, h)) d.drafts[h.id] = part.items;
    console.info(`[project] edits restored from the sidecar of ${s.sourceDemo}`);
    return h;
  }

  // ------------------------------------------------------------ saving and undo

  private record(d: DemoState): SavedProject {
    const trims: SavedProject['trims'] = {};
    const manual: Highlight[] = [];
    for (const h of d.all) {
      if (h.kind === 'manual') manual.push({ ...h, badges: [...h.badges], kills: h.kills.map((k) => ({ ...k, tags: [...k.tags] })) });
      else if (h.start !== h.autoStart || h.end !== h.autoEnd) trims[h.id] = { start: h.start, end: h.end };
    }
    const speedOf = (p: { speed?: SpeedLine }): { speed?: SpeedLine } => (p.speed ? { speed: cloneSpeedLine(p.speed) } : {});
    const draft = (p: DraftItem): DraftItem => ({ start: p.start, end: p.end, effects: p.effects.map(cloneEffect), ...speedOf(p) });
    return {
      version: 6,
      fileName: d.fileName,
      endTime: d.endTime,
      trims,
      manual,
      discarded: [...d.discarded],
      movie: {
        items: d.movie.items.map((it) => ({
          id: it.id, clipId: it.clipId, start: it.start, end: it.end, effects: it.effects.map(cloneEffect), ...speedOf(it), transitionIn: it.transitionIn,
        })),
        markers: d.movie.markers.map((m) => ({ ...m })),
      },
      drafts: Object.fromEntries(Object.entries(d.drafts).map(([id, list]) => [id, list.map(draft)])),
      ...(d.convertedFrom ? { convertedFrom: d.convertedFrom } : {}),
    };
  }

  private fingerprint(): string {
    const d = this.demo;
    return d ? JSON.stringify(this.record(d)) : '';
  }

  saveNow(): void {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const d = this.demo;
    if (!d || !d.ready) return;
    const rec = this.record(d);
    const fp = JSON.stringify(rec);
    if (fp === this.lastSaved) return;
    this.lastSaved = fp;
    void saveProject(d.key, rec);
  }

  private queueSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  flush(): Promise<void> { return flushProjectSaves(); }

  /**
   * Close the undo step: everything changed since the last commit is undone together. Called by
   * itself half a second after the last change; the timelines call it when a drag ends.
   */
  commit(): void {
    if (this.commitTimer) { clearTimeout(this.commitTimer); this.commitTimer = null; }
    if (!this.demo?.ready) return;
    const now = this.fingerprint();
    if (now === this.committed) return;
    this.undoStack.push(this.committed);
    if (this.undoStack.length > UNDO_STEPS) this.undoStack.shift();
    this.redoStack = [];
    this.committed = now;
  }

  /** There is a step to undo (a change still waiting for its commit counts). */
  canUndo(): boolean { return this.undoStack.length > 0 || this.commitTimer !== null; }
  canRedo(): boolean { return this.redoStack.length > 0; }

  undo(): void {
    if (this.exporting) return;
    this.commit();
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    this.redoStack.push(this.committed);
    this.restoreSnapshot(prev);
  }

  redo(): void {
    if (this.exporting) return;
    this.commit();
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(this.committed);
    this.restoreSnapshot(next);
  }

  private restoreSnapshot(json: string): void {
    const d = this.demo, tl = this.app.timeline;
    if (!d || !tl) return;
    this.applyRecord(tl, d, JSON.parse(json) as SavedProject);
    this.committed = this.fingerprint();
    // drop picks of things that are gone
    if (this.selectedId && !this.byId(this.selectedId)) this.selectedId = null;
    if (this.sel?.kind === 'item' && !this.item(this.sel.id)) this.sel = null;
    if (this.sel?.kind === 'effect' && !this.item(this.sel.item)?.effects.some((e) => e.id === (this.sel as { id: string }).id)) this.sel = null;
    if (this.sel?.kind === 'key' && !this.selectedKey()) this.sel = null;
    if (this.sel?.kind === 'speed' && !this.selectedSpeedPoint()) this.sel = null;
    if (this.sel?.kind === 'marker' && !d.movie.markers.some((m) => m.id === (this.sel as { id: string }).id)) this.sel = null;
    this.speedNote = null;
    if (this.target.kind === 'clip' && !this.byId(this.target.id)) this.target = { kind: 'movie' };
    this.range = { a: null, b: null };
    this.queueSave();
    this.syncPreview();
    this.emit();
  }

  /** Something in the project changed: save it, open an undo step and redraw the preview at the
   *  same moment (once per frame while dragging). */
  private touch(): void {
    this.planCache = null;
    this.queueSave();
    if (this.commitTimer) clearTimeout(this.commitTimer);
    this.commitTimer = setTimeout(() => this.commit(), 500);
    if (!this.rebuildQueued) {
      this.rebuildQueued = true;
      requestAnimationFrame(() => {
        this.rebuildQueued = false;
        this.syncPreview();
        this.emit();
      });
    }
    this.emit();
  }

  // ------------------------------------------------------------ clips (the Clips screen)

  all(): Highlight[] { return this.demo?.all ?? []; }

  byId(id: string | null): Highlight | null {
    if (!id) return null;
    return this.demo?.all.find((h) => h.id === id) ?? null;
  }

  /** Player picked in the left panel, or null for everybody. */
  player(): number | null { return this.app.state.highlightPlayer; }

  isDiscarded(id: string): boolean { return !!this.demo?.discarded.includes(id); }

  /**
   * Clips shown for the picked player (or everybody), by round then time. The ones with low
   * coverage only when showHidden (`hidden` counts the others), the thrown away ones only when
   * showDiscarded (`discarded` counts them all).
   */
  visible(): { list: Highlight[]; hidden: number; discarded: number } {
    const slot = this.player();
    const mine = this.all().filter((h) => slot === null || h.slot === slot);
    const thrown = mine.filter((h) => this.isDiscarded(h.id));
    const rest = mine.filter((h) => !this.isDiscarded(h.id));
    const shown = rest.filter((h) => this.showHidden || h.kind === 'manual' || h.coverage >= MIN_SHOWN_COVERAGE || h.id === this.selectedId || this.kept(h.id));
    const list = this.showDiscarded ? mine.filter((h) => shown.includes(h) || thrown.includes(h)) : shown;
    return { list, hidden: rest.length - shown.length, discarded: thrown.length };
  }

  /** The clip picked on the Clips screen. */
  selected(): Highlight | null { return this.byId(this.selectedId); }

  /** Pick a clip on the Clips screen and play it in the main view (null: back to the demo). */
  select(id: string | null, play = true): void {
    const h = this.byId(id);
    this.marks = { a: null, b: null };
    this.selectedId = h?.id ?? null;
    this.syncPreview(0);
    if (h && this.previewing()) { if (play) this.app.play(); else this.app.pause(); }
    this.emit();
  }

  /** The demo's start and end (limits for trims and effects). */
  limits(): { min: number; max: number } {
    const tl = this.app.timeline;
    return tl ? { min: tl.info.startTime, max: tl.info.endTime } : { min: 0, max: 0 };
  }

  /** Set a clip's rough cut. Its items on the timeline whose edge sat on the old edge follow. */
  trimClip(h: Highlight, start: number, end: number): void {
    const d = this.demo;
    if (!d) return;
    const { min, max } = this.limits();
    const a = h.start, b = h.end;
    trimClip(h, start, end, min, max);
    if (h.start === a && h.end === b) return;
    followRoughCut(d.movie, h, a, b);
    this.touch();
  }

  /** Back to the detected (or marked) range. */
  resetClip(h: Highlight): void {
    const d = this.demo;
    if (!d || (h.start === h.autoStart && h.end === h.autoEnd)) return;
    const a = h.start, b = h.end;
    resetClip(h);
    followRoughCut(d.movie, h, a, b);
    this.touch();
    this.commit();
  }

  /** The marked range as a new clip of the watched player; picks it. */
  addManual(a: number, b: number): Highlight | null {
    const tl = this.app.timeline, d = this.demo;
    if (!tl || !d) return null;
    if (Math.abs(b - a) < MIN_PIECE) return null;
    const slot = this.app.state.watched || this.player() || tl.players[0]?.slot || 0;
    const h = manualHighlight(tl, slot, a, b);
    d.all.push(h);
    sortHighlights(d.all);
    this.marks = { a: null, b: null };
    this.touch();
    this.commit();
    this.select(h.id);
    return h;
  }

  /** Delete a clip the user added (its items leave the timeline too). */
  removeManual(id: string): void {
    const d = this.demo;
    const h = this.byId(id);
    if (!d || !h || h.kind !== 'manual') return;
    if (this.selectedId === id) this.selectedId = null;
    if (this.target.kind === 'clip' && this.target.id === id) this.target = { kind: 'movie' };
    d.all = d.all.filter((x) => x.id !== id);
    d.discarded = d.discarded.filter((x) => x !== id);
    removeClip(d.movie, id);
    delete d.drafts[id];
    this.fixPicks();
    this.touch();
    this.commit();
  }

  // ---- keep or throw away

  /** The clip is on the movie timeline. */
  kept(id: string): boolean { return !!this.demo && inMovie(this.demo.movie, id); }

  /** The clip has an edit: on the timeline (cut up, effects, a transition) or waiting with it. */
  clipEdited(id: string): boolean {
    const d = this.demo;
    if (!d) return false;
    if (d.drafts[id]) return true;
    const items = itemsOfClip(d.movie, id);
    return items.length > 1 || items.some(isEditedItem);
  }

  /** Keep a clip (put it at the end of the movie) or take it off the movie again. */
  keep(id: string, on?: boolean): void {
    const d = this.demo, h = this.byId(id);
    if (!d || !h) return;
    const has = inMovie(d.movie, id);
    const want = on ?? !has;
    if (want === has) return;
    if (want) {
      d.discarded = d.discarded.filter((x) => x !== id);
      addClip(d.movie, h, d.drafts[id]);
      delete d.drafts[id];
    } else this.takeOff(d, h);
    this.fixPicks();
    this.touch();
    this.commit();
  }

  /** Take a clip's items off the timeline; an edit on them waits with the clip. */
  private takeOff(d: DemoState, h: Highlight): void {
    const items = itemsOfClip(d.movie, h.id).map((it): DraftItem => (
      { start: it.start, end: it.end, effects: it.effects.map(cloneEffect), ...(it.speed ? { speed: cloneSpeedLine(it.speed) } : {}) }));
    if (!items.length) return;
    if (!isRawDraft(items, h)) d.drafts[h.id] = items;
    removeClip(d.movie, h.id);
  }

  /** Keep every shown clip from `fromId` to `toId` (shift-click). */
  keepRange(fromId: string, toId: string): void {
    const d = this.demo;
    if (!d) return;
    const list = this.visible().list;
    const a = list.findIndex((h) => h.id === fromId), b = list.findIndex((h) => h.id === toId);
    if (a < 0 || b < 0) { this.keep(toId, true); return; }
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
      const h = list[i];
      if (inMovie(d.movie, h.id) || this.isDiscarded(h.id)) continue;
      addClip(d.movie, h, d.drafts[h.id]);
      delete d.drafts[h.id];
    }
    this.touch();
    this.commit();
  }

  /** Throw a clip away (it leaves the list and the movie) or bring it back. */
  discard(id: string, on = true): void {
    const d = this.demo, h = this.byId(id);
    if (!d || !h || on === d.discarded.includes(id)) return;
    if (on) {
      d.discarded.push(id);
      this.takeOff(d, h);
      if (this.selectedId === id && !this.showDiscarded) this.selectedId = null;
    } else d.discarded = d.discarded.filter((x) => x !== id);
    this.fixPicks();
    this.touch();
    this.commit();
  }

  // ------------------------------------------------------------ the movie (the Edit screen)

  movie(): Movie { return this.demo?.movie ?? EMPTY_MOVIE; }

  items(): MovieItem[] { return this.movie().items; }

  item(id: string | null): MovieItem | null {
    if (!id) return null;
    return this.movie().items.find((it) => it.id === id) ?? null;
  }

  clipOf(it: MovieItem | null): Highlight | null { return it ? this.byId(it.clipId) : null; }

  /** The item picked on the timeline (also the item of a picked effect, key or speed point). */
  selectedItem(): MovieItem | null {
    const s = this.sel;
    return s?.kind === 'item' ? this.item(s.id) : s?.kind === 'effect' || s?.kind === 'key' || s?.kind === 'speed' ? this.item(s.item) : null;
  }

  /** The effect picked on the timeline (also the effect of a picked key). */
  selectedEffect(): { item: MovieItem; effect: HighlightEffect } | null {
    const s = this.sel;
    if (s?.kind !== 'effect' && s?.kind !== 'key') return null;
    const id = s.kind === 'key' ? s.effect : s.id;
    const item = this.item(s.item);
    const effect = item?.effects.find((e) => e.id === id);
    return item && effect ? { item, effect } : null;
  }

  /** The key picked on the timeline, in the 3D view or in the tools. */
  selectedKey(): { item: MovieItem; effect: KeyedEffect; key: EffectKey } | null {
    const s = this.sel;
    if (s?.kind !== 'key') return null;
    const item = this.item(s.item);
    const effect = item?.effects.find((e) => e.id === s.effect);
    const key = keysOf(effect).find((k) => k.id === s.key);
    return item && isKeyed(effect) && key ? { item, effect, key } : null;
  }

  private demoPath(): string { return this.app.state.demoPath ?? this.app.timeline?.info.fileName ?? ''; }

  private baseName(): string {
    const tl = this.app.timeline;
    return tl ? tl.info.fileName.replace(/\.dem$/i, '') : 'movie';
  }

  /** The movie's render job (null when the timeline is empty). */
  movieJob(): RenderJob | null {
    const items = this.items();
    if (!items.length) return null;
    const job = jobForItems(items, (id) => this.byId(id), this.output, this.demoPath(), this.targetNameOf('movie'));
    return job.clips.length ? job : null;
  }

  /** The movie laid out in movie time (null when the timeline is empty). plan.pieces[i].clip.id is
   *  the id of the item piece i shows. */
  moviePlan(): JobPlan | null {
    if (!this.planCache) {
      const job = this.movieJob();
      this.planCache = { job, plan: job ? planJob(job, this.world) : null };
    }
    return this.planCache.plan;
  }

  /** Where an item is in movie time. */
  pieceOf(itemId: string): PlannedPiece | null {
    return this.moviePlan()?.pieces.find((p) => p.clip.id === itemId) ?? null;
  }

  /** Movie time of demo time `demo` of an item (clamped to the item). */
  outOf(itemId: string, demo: number): number {
    const p = this.pieceOf(itemId);
    if (!p) return 0;
    const d = Math.min(p.clip.demoEnd, Math.max(p.clip.demoStart, demo));
    return Math.min(p.outEnd, p.outStart + p.outAt(d));
  }

  /** The item on screen at movie time t and its demo time there. */
  itemAt(t: number): { item: MovieItem; demo: number } | null {
    const plan = this.moviePlan(), job = this.planCache?.job;
    const at = plan?.demoAt(t);
    const item = at && job ? this.item(job.clips[at.clip]?.id ?? null) : null;
    return at && item ? { item, demo: at.demo } : null;
  }

  /** The movie's length in movie seconds. */
  movieLength(): number { return this.moviePlan()?.duration ?? 0; }

  /** Movie time on screen (0 when the movie is not playing in the view). */
  outTime(): number { return this.previewing() ? this.app.frameTime : 0; }

  /** Show movie time t. */
  seekOut(t: number): void {
    if (this.previewing()) this.app.seek(t);
  }

  /** Show demo time `demo` of an item (after the preview is rebuilt, when a change is waiting). */
  seekItem(itemId: string, demo: number): void {
    if (this.rebuildQueued) { this.pendingSeek = { id: itemId, demo }; return; }
    this.seekOut(this.outOf(itemId, demo));
  }

  /** An item or effect was changed in place (a slider, a drag): save, undo step, redraw. */
  changed(): void { this.touch(); }

  /** Split the item under the playhead there; picks the second half. */
  splitAtPlayhead(): boolean {
    const d = this.demo;
    const at = this.itemAt(this.outTime());
    if (!d || !at) return false;
    const second = splitItem(d.movie, at.item.id, at.demo);
    if (!second) return false;
    this.sel = { kind: 'item', id: second.id };
    this.touch();
    this.commit();
    return true;
  }

  /** Delete an item; the rest closes up. */
  removeItem(id: string): boolean {
    const d = this.demo;
    if (!d || !removeItem(d.movie, id)) return false;
    this.fixPicks();
    this.range = { a: null, b: null };
    this.touch();
    this.commit();
    return true;
  }

  /** Delete what is picked on the timeline: an item, an effect, a key, a speed point or a marker. */
  deleteSelection(): boolean {
    const d = this.demo, s = this.sel;
    if (!d || !s) return false;
    if (s.kind === 'item') return this.removeItem(s.id);
    if (s.kind === 'effect') return this.removeEffect(s.item, s.id);
    if (s.kind === 'key') return this.removeKey(s.item, s.effect, s.key);
    if (s.kind === 'speed') return this.removeSpeedPoint(s.item, s.point);
    return this.removeMarker(s.id);
  }

  /** Move one edge of an item to demo time t (a drag: the caller commits when it ends). */
  trimItem(id: string, edge: 'start' | 'end', t: number): void {
    const it = this.item(id);
    if (!it) return;
    const { min, max } = this.limits();
    const a = it.start, b = it.end;
    trimItem(it, edge, t, min, max);
    if (it.start !== a || it.end !== b) this.touch();
  }

  /** Q / W: trim the start or the end of the item under the playhead to the playhead. */
  trimToPlayhead(edge: 'start' | 'end'): boolean {
    const at = this.itemAt(this.outTime());
    if (!at) return false;
    const before = edge === 'start' ? at.item.start : at.item.end;
    this.trimItem(at.item.id, edge, at.demo);
    this.commit();
    if (edge === 'start') this.seekOut(this.outOf(at.item.id, at.item.start));
    return (edge === 'start' ? at.item.start : at.item.end) !== before;
  }

  /** Move an item to index `to` of the timeline. */
  moveItem(id: string, to: number): boolean {
    const d = this.demo;
    if (!d) return false;
    const from = d.movie.items.findIndex((it) => it.id === id);
    if (!moveItem(d.movie, from, to)) return false;
    this.range = { a: null, b: null };
    this.touch();
    this.commit();
    return true;
  }

  /** How an item comes in after the one before it. */
  setTransition(itemId: string, t: StitchTransition): void {
    const it = this.item(itemId);
    if (!it || it.transitionIn === t) return;
    it.transitionIn = t;
    this.touch();
    this.commit();
  }

  /**
   * Add an effect. Over the picked range when there is one (every item it reaches gets its part),
   * else over the whole picked item, else over the whole item under the playhead. Picks the first.
   */
  addEffect(type: EffectType): HighlightEffect | null {
    const tl = this.app.timeline, plan = this.moviePlan();
    if (!tl || !plan) return null;
    const freeCam = this.flyPose();
    const spans: { item: MovieItem; start: number; end: number }[] = [];
    const { a, b } = this.range;
    if (a !== null && b !== null && Math.abs(b - a) > 0.05) {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      for (const p of plan.pieces) {
        const from = Math.max(lo, p.outStart), to = Math.min(hi, p.outEnd);
        const item = this.item(p.clip.id);
        if (!item || to - from < 0.02) continue;
        const start = p.demoAt(from - p.outStart), end = p.demoAt(to - p.outStart);
        if (end - start >= MIN_PIECE / 2) spans.push({ item, start, end });
      }
    } else {
      const item = this.selectedItem() ?? this.itemAt(this.outTime())?.item ?? null;
      if (item) spans.push({ item, start: item.start, end: item.end });
    }
    let first: { item: MovieItem; effect: HighlightEffect } | null = null;
    for (const s of spans) {
      const h = this.byId(s.item.clipId);
      if (!h) continue;
      const effect = makeEffect(type, h, s.start, s.end, tl, freeCam);
      // a camera that looks at the scene from outside (a path, an orbit) is most often on the
      // clip's own player: a new focus starts on that player then
      if (effect.type === 'focus' && this.pieceOf(s.item.id)?.cameraAt(Math.max(s.start, s.item.start)).mode === 'free') effect.keys[0].slot = h.slot;
      s.item.effects.push(effect);
      first ??= { item: s.item, effect };
    }
    if (!first) return null;
    this.sel = { kind: 'effect', item: first.item.id, id: first.effect.id };
    this.touch();
    this.commit();
    return first.effect;
  }

  /**
   * Add a ready-made camera move to the item under the playhead (makeMove): an orbit or a follow
   * camera from the playhead on, a push in on the item's kill nearest the playhead, or that kill
   * from the victim's eyes. Picks the new effect, and shows it: the fly camera goes off, and the
   * playhead goes to the start of a move that is not under it. Null when there is nothing under
   * the playhead, or no kill for a victim's view.
   */
  addMove(kind: CameraMoveKind): HighlightEffect | null {
    const at = this.itemAt(this.outTime());
    const h = at ? this.byId(at.item.clipId) : null;
    if (!this.demo || !at || !h || this.exporting) return null;
    const effect = makeMove(kind, h, at.item, at.demo);
    if (!effect) return null;
    at.item.effects.push(effect);
    this.sel = { kind: 'effect', item: at.item.id, id: effect.id };
    if (this.fly) this.setFly(false);
    this.touch();
    this.commit();
    if (at.demo < effect.start || at.demo >= effect.end) this.seekItem(at.item.id, effect.start);
    return effect;
  }

  /**
   * Turn an orbit or a follow camera into a camera path with the same flight (moveToPath), so its
   * keys can be changed by hand. The effect stays picked.
   */
  moveToPath(itemId: string, effectId: string): boolean {
    const effect = this.item(itemId)?.effects.find((e) => e.id === effectId);
    if (!effect || !this.app.timeline || this.exporting) return false;
    if (!moveToPath(effect, this.world)) return false;
    this.sel = { kind: 'effect', item: itemId, id: effectId };
    this.touch();
    this.commit();
    return true;
  }

  removeEffect(itemId: string, id: string): boolean {
    const it = this.item(itemId);
    if (!it || !removeEffect(it, id)) return false;
    if ((this.sel?.kind === 'effect' && this.sel.id === id) || (this.sel?.kind === 'key' && this.sel.effect === id)) this.sel = { kind: 'item', id: itemId };
    this.touch();
    this.commit();
    return true;
  }

  // ------------------------------------------------------------ the fly camera and keys

  /**
   * Look at the movie's moment from a camera the user flies (W A S D and the mouse, as on the
   * Clips screen), with the camera paths drawn in the view. It starts where the movie's camera is.
   * Off, and whenever the movie plays: the view shows the movie as it will be exported.
   */
  setFly(on: boolean): void {
    const app = this.app;
    if (on === this.fly) return;
    if (!on) {
      this.fly = false;
      app.flyPreview = false;
      const back = this.clipsCamera ?? { mode: 'pov' as const, slot: app.state.watched };
      this.clipsCamera = null;
      app.set({ camera: back });
      this.emit();
      return;
    }
    const src = this.previewing();
    if (this.screen !== 'edit' || !src || this.exporting) return;
    this.clipsCamera = app.state.camera;
    this.fly = true;
    app.flyPreview = true;
    app.set({ camera: { mode: 'free', ...this.movieCamera() } });
    this.emit();
  }

  /** Where the movie's own camera is at the playhead: the path camera, or the first person
   *  view's place and direction (without its roll). */
  private movieCamera(): { origin: Vec3; angles: Vec3; fov: number } {
    const src = this.previewing(), tl = this.app.timeline;
    const spec = src?.plan.at(this.app.frameTime);
    const layer: LayerSpec | null = spec?.transition ? (spec.transition.progress < 0.5 ? spec.transition.from : spec.transition.to) : spec?.layers[0] ?? null;
    const cam = layer?.camera;
    if (cam?.mode === 'free') return { origin: [...cam.origin], angles: [...cam.angles], fov: clampFov(cam.fov ?? FOV_NORMAL) };
    const seen = src?.lastCamera;
    if (seen) return { origin: [...seen.origin], angles: [seen.angles[0], seen.angles[1], 0], fov: FOV_NORMAL };
    const behind = tl && layer ? cameraBehind(tl, layer.hudSlot, layer.demoTime) : { origin: [0, 0, 64] as Vec3, angles: [15, 0, 0] as Vec3 };
    return { ...behind, fov: FOV_NORMAL };
  }

  /** The fly camera's place, direction and field of view (null while it is off). */
  flyPose(): Required<CameraPose> | null {
    const cam = this.app.state.camera;
    if (!this.fly || cam.mode !== 'free') return null;
    return { origin: [...cam.origin] as Vec3, angles: [...cam.angles] as Vec3, fov: clampFov(cam.fov ?? FOV_NORMAL) };
  }

  /** Put the fly camera somewhere (a picked key's place, a field of view from the tools). */
  setFlyPose(pose: Partial<CameraPose>): void {
    const cam = this.app.state.camera;
    if (!this.fly || cam.mode !== 'free') return;
    this.app.set({
      camera: {
        mode: 'free',
        origin: pose.origin ? [...pose.origin] as Vec3 : cam.origin,
        angles: pose.angles ? [...pose.angles] as Vec3 : cam.angles,
        fov: clampFov(pose.fov ?? cam.fov ?? FOV_NORMAL),
      },
    });
  }

  /** What the preview is looked at from on the Edit screen (null: the movie as exported). While
   *  the movie plays it is always the movie itself, so Play shows what the keys made; paused, the
   *  fly camera has the view again. */
  private lookFrom(): LookFrom | null {
    const cam = this.app.state.camera;
    if (!this.fly || cam.mode !== 'free' || this.app.state.playing) return null;
    return { camera: cam, over: this.flyOverlay ?? undefined };
  }

  /**
   * The effect of an item a new key at demo time t goes into: the picked one, else the one whose
   * span holds t (the later in the list wins, as on screen), else the nearest in time; null when
   * the item has none.
   */
  private keyTarget<E extends KeyedEffect>(item: MovieItem, t: number, is: (e: HighlightEffect) => e is E): E | null {
    const picked = this.selectedEffect();
    if (picked && picked.item === item && is(picked.effect)) return picked.effect;
    const all = item.effects.filter(is);
    const holding = [...all].reverse().find((e) => t >= e.start && t <= e.end);
    if (holding) return holding;
    let best: E | null = null, bd = Infinity;
    for (const e of all) {
      const d = t < e.start ? e.start - t : t - e.end;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  /**
   * A camera key at the playhead with the fly camera's place, direction and field of view. On a
   * key of the path it replaces that key. The first key of an item makes its path: a still camera
   * from the key to the end of the item, until a second key gives it somewhere to go.
   */
  addCameraKey(): CameraKey | null {
    // while the movie plays the view is the movie, not the fly camera: nothing to take a key from
    const pose = this.app.state.playing ? null : this.flyPose();
    const at = this.itemAt(this.outTime());
    const h = at ? this.byId(at.item.clipId) : null;
    if (!this.demo || !pose || !at || !h || this.exporting) return null;
    const t = round3(at.demo);
    let e = this.keyTarget(at.item, t, isPath);
    let key: CameraKey;
    if (e) key = putCameraKey(e, t, pose);
    else {
      key = cameraKey(t, pose);
      e = newPath(h.slot, Math.min(t, at.item.end - MIN_PIECE), at.item.end, key);
      at.item.effects.push(e);
    }
    this.sel = { kind: 'key', item: at.item.id, effect: e.id, key: key.id };
    this.touch();
    this.commit();
    return key;
  }

  /**
   * A field of view key at the playhead for the first person view, with the field of view the
   * picture has there (so the key itself changes nothing until its value is set). On a key of the
   * effect it picks that key. The first key of an item makes its effect.
   */
  addFovKey(): FovKey | null {
    const at = this.itemAt(this.outTime());
    if (!this.demo || !at || this.exporting) return null;
    const t = round3(at.demo);
    const now = this.pieceOf(at.item.id)?.fovAt(t) ?? FOV_NORMAL;
    let e = this.keyTarget(at.item, t, (x): x is EffectOf<'fov'> => x.type === 'fov');
    // a key that is already there keeps its value and is only picked
    const there = e ? keyAt(e, t) as FovKey | null : null;
    let key: FovKey;
    if (there) key = there;
    else if (e) key = putFovKey(e, t, now);
    else {
      key = fovKey(t, now);
      e = newFov(Math.min(t, at.item.end - MIN_PIECE), at.item.end, key);
      at.item.effects.push(e);
    }
    this.sel = { kind: 'key', item: at.item.id, effect: e!.id, key: key.id };
    if (there) { this.emit(); return key; }
    this.touch();
    this.commit();
    return key;
  }

  /**
   * A focus key at the playhead, on what the focus is on there and with the strength it has there
   * (so the key itself changes nothing until it is set). On a key of the effect it picks that
   * key. The first key of an item makes its effect: a focus from the key to the end of the item.
   */
  addFocusKey(): FocusKey | null {
    const at = this.itemAt(this.outTime());
    const h = at ? this.byId(at.item.clipId) : null;
    if (!this.demo || !at || !h || this.exporting) return null;
    const t = round3(at.demo);
    let e = this.keyTarget(at.item, t, isFocus);
    const there = e ? keyAt(e, t) as FocusKey | null : null;
    let key: FocusKey;
    if (there) key = there;
    else if (e) key = putFocusKey(e, t, focusValuesAt(e, t));
    else {
      const start = Math.min(t, at.item.end - MIN_PIECE);
      const made = makeEffect('focus', h, start, at.item.end, this.app.timeline) as EffectOf<'focus'>;
      key = focusKey(t, made.keys[0]);
      e = newFocus(start, at.item.end, key);
      at.item.effects.push(e);
    }
    this.sel = { kind: 'key', item: at.item.id, effect: e!.id, key: key.id };
    if (there) { this.emit(); return key; }
    this.touch();
    this.commit();
    return key;
  }

  /** Set what a focus key is on or its strength (a slider: the caller commits when it is let go). */
  setFocusKey(itemId: string, effectId: string, keyId: string, v: Partial<FocusAimValues>): boolean {
    const hit = this.findKey(itemId, effectId, keyId);
    if (!hit || !isFocus(hit.effect)) return false;
    const key = hit.key as FocusKey;
    const next: FocusAimValues = {
      slot: v.slot !== undefined ? (v.slot > 0 ? Math.round(v.slot) : 0) : key.slot,
      distance: v.distance !== undefined ? Math.round(clampFocusDistance(v.distance)) : key.distance,
      strength: v.strength !== undefined ? Math.round(clampStrength(v.strength) * 100) / 100 : key.strength,
    };
    if (next.slot === key.slot && next.distance === key.distance && next.strength === key.strength) return false;
    Object.assign(key, next);
    this.touch();
    return true;
  }

  /**
   * How far the head of a player is in front of the movie's camera at a demo time of an item
   * (units along the way the camera looks), null when the demo knows nothing of the player or the
   * camera is the player's own eyes. The focus tools show it, and a key that goes from a player
   * to a fixed distance starts there.
   */
  focusDistanceOf(itemId: string, slot: number, demo: number): number | null {
    const piece = this.pieceOf(itemId);
    const head = slot > 0 ? this.world.headAt(slot, demo) : null;
    if (!piece || !head) return null;
    const cam = piece.cameraAt(demo);
    let origin: Vec3 | null = null, angles: Vec3 | null = null;
    if (cam.mode === 'free') { origin = cam.origin; angles = cam.angles; }
    else if (cam.mode === 'pov' && cam.slot !== slot) {
      const p = this.app.timeline?.playerAt(cam.slot, demo);
      origin = this.world.headAt(cam.slot, demo);
      angles = p ? p.viewAngles : null;
    }
    if (!origin || !angles) return null;
    const fwd = angleVectors(angles).forward;
    const d = (head[0] - origin[0]) * fwd[0] + (head[1] - origin[1]) * fwd[1] + (head[2] - origin[2]) * fwd[2];
    return d > 0 ? d : null;
  }

  /** Set a motion blur effect's shutter (a slider: the caller commits when it is let go). */
  setShutter(itemId: string, effectId: string, shutter: number): boolean {
    const e = this.item(itemId)?.effects.find((x) => x.id === effectId);
    const value = Math.round(clampShutter(shutter) * 100) / 100;
    if (!e || e.type !== 'blur' || e.shutter === value) return false;
    e.shutter = value;
    this.touch();
    return true;
  }

  /** The effect and key of these ids, when they are there. */
  private findKey(itemId: string, effectId: string, keyId: string): { item: MovieItem; effect: KeyedEffect; key: EffectKey } | null {
    const item = this.item(itemId);
    const effect = item?.effects.find((e) => e.id === effectId);
    const key = keysOf(effect).find((k) => k.id === keyId);
    return item && isKeyed(effect) && key ? { item, effect, key } : null;
  }

  /** Pick a key: the playhead goes to it, and the fly camera (when it is on) goes to a camera
   *  key's place, so it can be aimed again and stored with "Add camera key". */
  selectKey(itemId: string, effectId: string, keyId: string, seek = true, moveFly = true): void {
    const hit = this.findKey(itemId, effectId, keyId);
    if (!hit) return;
    this.sel = { kind: 'key', item: itemId, effect: effectId, key: keyId };
    if (seek) { this.app.pause(); this.seekItem(itemId, hit.key.time); }
    if (moveFly && 'origin' in hit.key) this.setFlyPose(hit.key);
    this.emit();
  }

  /** Move a key in time (a drag: the caller commits when it ends). It stops at its neighbours. */
  moveKeyTime(itemId: string, effectId: string, keyId: string, t: number): boolean {
    const hit = this.findKey(itemId, effectId, keyId);
    const { min, max } = this.limits();
    if (!hit || !moveKey(hit.effect, keyId, t, min, max)) return false;
    this.touch();
    return true;
  }

  /** Set a key's field of view (a slider: the caller commits when it is let go). */
  setKeyFov(itemId: string, effectId: string, keyId: string, fov: number): boolean {
    const hit = this.findKey(itemId, effectId, keyId);
    const value = round3(clampFov(fov));
    if (!hit || !('fov' in hit.key) || hit.key.fov === value) return false;
    hit.key.fov = value;
    this.touch();
    return true;
  }

  /** Move a camera key to another place (a drag in the 3D view: the caller commits). */
  setKeyOrigin(itemId: string, effectId: string, keyId: string, origin: Vec3): boolean {
    const hit = this.findKey(itemId, effectId, keyId);
    if (!hit || !('origin' in hit.key) || !origin.every((v) => Number.isFinite(v))) return false;
    hit.key.origin = origin.map(round3) as Vec3;
    this.touch();
    return true;
  }

  /** Take a key out. The effect goes with its last key. */
  removeKey(itemId: string, effectId: string, keyId: string): boolean {
    const hit = this.findKey(itemId, effectId, keyId);
    if (!hit || !removeKey(hit.effect, keyId)) return false;
    if (!hit.effect.keys.length) return this.removeEffect(itemId, effectId);
    if (this.sel?.kind === 'key' && this.sel.key === keyId) this.sel = { kind: 'effect', item: itemId, id: effectId };
    this.touch();
    this.commit();
    return true;
  }

  // ------------------------------------------------------------ the speed line

  /** The speed point picked on the timeline or in the tools. */
  selectedSpeedPoint(): { item: MovieItem; point: SpeedPoint } | null {
    const s = this.sel;
    if (s?.kind !== 'speed') return null;
    const item = this.item(s.item);
    const point = item?.speed?.points.find((p) => p.id === s.point);
    return item && point ? { item, point } : null;
  }

  /** Seconds of video an item takes by itself, at the speeds of its line. */
  itemOutLength(it: Pick<MovieItem, 'start' | 'end' | 'speed'>): number {
    return outputLength(it.speed, it.start, it.end);
  }

  /** Pick a speed point; the playhead goes to it. */
  selectSpeedPoint(itemId: string, pointId: string, seek = true): void {
    const it = this.item(itemId);
    const point = it?.speed?.points.find((p) => p.id === pointId);
    if (!it || !point) return;
    this.sel = { kind: 'speed', item: itemId, point: pointId };
    if (seek) { this.app.pause(); this.seekItem(itemId, Math.min(it.end, Math.max(it.start, point.time))); }
    this.emit();
  }

  /**
   * Begin an edit of an item's speed line. Every step of the edit (speedEditStep) is applied to
   * the line as it is now, and the length that "keep the clip's length" keeps is the one the item
   * has now, so a drag can go to a limit and come back without the length drifting.
   */
  speedEditStart(itemId: string): SpeedEdit | null {
    const it = this.item(itemId);
    if (!it || this.exporting) return null;
    return { item: itemId, line: it.speed ? cloneSpeedLine(it.speed) : emptyLine(), length: this.itemOutLength(it) };
  }

  /**
   * One step of an edit of a speed line: `change` edits a copy of the line the edit began with and
   * returns the ids of the points it is editing (null: nothing to do). With "keep the clip's
   * length" on, the other points then make up for the change (keepLength); speedNote says when
   * they could not. A drag or a slider commits when it ends.
   */
  speedEditStep(edit: SpeedEdit, change: (line: SpeedLine) => readonly string[] | null): boolean {
    const it = this.item(edit.item);
    if (!it || this.exporting) return false;
    const line = cloneSpeedLine(edit.line);
    const fixed = change(line);
    if (!fixed) return false;
    let note: SpeedNote | null = null;
    if (line.keepLength && !keepLength(line, it.start, it.end, edit.length, new Set(fixed))) {
      note = { item: it.id, wanted: edit.length, got: outputLength(line, it.start, it.end) };
    }
    const noteChanged = JSON.stringify(note) !== JSON.stringify(this.speedNote);
    this.speedNote = note;
    if (JSON.stringify(line) === JSON.stringify(it.speed ?? emptyLine())) {
      if (noteChanged) this.emit();
      return false;
    }
    this.setSpeedLine(it, line);
    this.touch();
    return true;
  }

  /** Put a line on an item; a line with nothing to say is taken off. */
  private setSpeedLine(it: MovieItem, line: SpeedLine): void {
    if (line.points.length || line.keepLength) it.speed = line;
    else delete it.speed;
  }

  /** An edit of a speed line in one go (a button, a key): one undo step. */
  private speedOnce(itemId: string, change: (line: SpeedLine) => readonly string[] | null): boolean {
    const edit = this.speedEditStart(itemId);
    if (!edit || !this.speedEditStep(edit, change)) return false;
    this.commit();
    return true;
  }

  /** R: a speed point at the playhead. */
  addSpeedPoint(): SpeedPoint | null {
    const at = this.itemAt(this.outTime());
    if (!this.demo || !at) return null;
    return this.addSpeedPointAt(at.item.id, at.demo);
  }

  /**
   * A speed point at demo time t of an item, with the speed the line has there, so nothing changes
   * until the point is moved. On a point that is already there it picks that point.
   */
  addSpeedPointAt(itemId: string, t: number): SpeedPoint | null {
    const it = this.item(itemId);
    if (!it || this.exporting) return null;
    const time = round3(Math.min(it.end, Math.max(it.start, t)));
    const there = it.speed ? pointAt(it.speed, time) : null;
    const made: { point: SpeedPoint | null } = { point: null };
    if (!there) {
      this.speedOnce(itemId, (line) => {
        made.point = addPoint(line, time);
        return [made.point.id];
      });
    }
    const point = there ?? made.point;
    if (!point) return null;
    this.sel = { kind: 'speed', item: itemId, point: point.id };
    this.emit();
    return point;
  }

  /** Take a speed point out. */
  removeSpeedPoint(itemId: string, pointId: string): boolean {
    if (!this.speedOnce(itemId, (line) => (removePoint(line, pointId) ? [] : null))) return false;
    if (this.sel?.kind === 'speed' && this.sel.point === pointId) this.sel = { kind: 'item', id: itemId };
    this.emit();
    return true;
  }

  /** Back to normal speed: every point of an item's speed line goes. */
  resetSpeed(itemId: string): boolean {
    const it = this.item(itemId);
    if (!it?.speed?.points.length || this.exporting) return false;
    this.setSpeedLine(it, { points: [], keepLength: it.speed.keepLength });
    this.speedNote = null;
    if (this.sel?.kind === 'speed' && this.sel.item === itemId) this.sel = { kind: 'item', id: itemId };
    this.touch();
    this.commit();
    return true;
  }

  /** Turn "keep the clip's length" on or off for an item. */
  setKeepLength(itemId: string, on: boolean): void {
    const it = this.item(itemId);
    if (!it || this.exporting || !!it.speed?.keepLength === on) return;
    this.setSpeedLine(it, { points: it.speed?.points ?? [], keepLength: on });
    this.speedNote = null;
    this.touch();
    this.commit();
  }

  /**
   * Slow motion in one go. Over the picked range (every item it reaches gets its part): the range
   * plays at half the speed it had, easing in and out (slowStretch). Without a range: the whole
   * picked item, else the whole item under the playhead, plays at half its speed.
   */
  slowDown(): boolean {
    const plan = this.moviePlan();
    if (!plan || this.exporting) return false;
    let first: { item: string; point: string } | null = null;
    const { a, b } = this.range;
    if (a !== null && b !== null && Math.abs(b - a) > 0.05) {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      for (const p of plan.pieces) {
        const from = Math.max(lo, p.outStart), to = Math.min(hi, p.outEnd);
        const item = this.item(p.clip.id);
        if (!item || to - from < 0.02) continue;
        const start = p.demoAt(from - p.outStart), end = p.demoAt(to - p.outStart);
        if (end - start < MIN_PIECE / 2) continue;
        const edit = this.speedEditStart(item.id);
        let slow = '';
        if (edit && this.speedEditStep(edit, (line) => {
          const made = slowStretch(line, start, end);
          slow = made[1].id;
          return made.map((x) => x.id);
        })) first ??= { item: item.id, point: slow };
      }
    } else {
      const item = this.selectedItem() ?? this.itemAt(this.outTime())?.item ?? null;
      const edit = item ? this.speedEditStart(item.id) : null;
      let whole = '';
      if (item && edit && this.speedEditStep(edit, (line) => {
        if (!line.points.length) addPoint(line, item.start, SLOW_FACTOR);
        else scalePoints(line, line.points.map((x) => x.id), SLOW_FACTOR);
        whole = line.points[0].id;
        return line.points.map((x) => x.id);
      })) first = { item: item.id, point: whole };
    }
    if (!first) return false;
    this.sel = { kind: 'speed', ...first };
    this.commit();
    this.emit();
    return true;
  }

  /** M: a marker at the playhead. */
  addMarkerAtPlayhead(): MovieMarker | null {
    const d = this.demo;
    const at = this.itemAt(this.outTime());
    if (!d || !at) return null;
    const m = addMarker(d.movie, at.item.id, at.demo);
    if (m) { this.touch(); this.commit(); }
    return m;
  }

  removeMarker(id: string): boolean {
    const d = this.demo;
    if (!d || !removeMarker(d.movie, id)) return false;
    if (this.sel?.kind === 'marker' && this.sel.id === id) this.sel = null;
    this.touch();
    this.commit();
    return true;
  }

  /** The moments marked on the movie timeline, in movie time order: the kills and deaths of each
   *  item's player, the bomb, and the user's markers. */
  timelineMarks(): TimelineMark[] {
    const tl = this.app.timeline, plan = this.moviePlan(), d = this.demo;
    if (!tl || !plan || !d) return [];
    const out: TimelineMark[] = [];
    for (const p of plan.pieces) {
      const item = p.clip.id, a = p.clip.demoStart, b = p.clip.demoEnd;
      const h = this.byId(p.clip.highlightId);
      const at = (demo: number): number => Math.min(p.outEnd, p.outStart + p.outAt(demo));
      const inside = (t: number): boolean => t >= a && t <= b;
      if (h) {
        for (const k of h.kills) {
          if (inside(k.time)) out.push({ t: at(k.time), kind: k.headshot ? 'headshot' : 'kill', item, demo: k.time, label: `Kill: ${tl.nameAt(k.victim, k.time) || `player ${k.victim}`}${k.headshot ? ' (headshot)' : ''}` });
        }
        for (const k of tl.kills) {
          if (k.victim === h.slot && inside(k.time)) out.push({ t: at(k.time), kind: 'death', item, demo: k.time, label: `${h.playerName} dies` });
        }
      }
      for (const e of tl.bombEvents) {
        const label = BOMB_LABEL[e.type];
        if (label && inside(e.time)) out.push({ t: at(e.time), kind: 'bomb', item, demo: e.time, label });
      }
      for (const m of d.movie.markers) {
        if (m.itemId === item && inside(m.time)) out.push({ t: at(m.time), kind: 'marker', item, demo: m.time, id: m.id, label: 'Marker' });
      }
    }
    return out.sort((x, y) => x.t - y.t);
  }

  /** Go to the mark before (-1) or after (1) the playhead. */
  jumpMark(dir: -1 | 1): void {
    const t = this.outTime();
    const marks = this.timelineMarks();
    const hit = dir > 0 ? marks.find((m) => m.t > t + 0.02) : [...marks].reverse().find((m) => m.t < t - 0.02);
    if (hit) { this.app.pause(); this.seekOut(hit.t); }
  }

  /** Go to the item edge before (-1) or after (1) the playhead. */
  jumpEdge(dir: -1 | 1): void {
    const plan = this.moviePlan();
    if (!plan) return;
    const t = this.outTime();
    const edges = [...plan.pieces.map((p) => p.outStart), plan.duration];
    const hit = dir > 0 ? edges.find((e) => e > t + 0.02) : [...edges].reverse().find((e) => e < t - 0.02);
    if (hit !== undefined) { this.app.pause(); this.seekOut(Math.min(hit, Math.max(0, plan.duration - 1e-3))); }
  }

  /** Drop picks of items that are gone. */
  private fixPicks(): void {
    const s = this.sel;
    if (s?.kind === 'item' && !this.item(s.id)) this.sel = null;
    else if ((s?.kind === 'effect' || s?.kind === 'key' || s?.kind === 'speed') && !this.item(s.item)) this.sel = null;
    else if (s?.kind === 'marker' && !this.movie().markers.some((m) => m.id === s.id)) this.sel = null;
  }

  // ------------------------------------------------------------ export (the Export screen)

  setTarget(t: ExportTarget): void {
    this.target = t.kind === 'clip' && !this.byId(t.id) ? { kind: 'movie' } : t;
    this.syncPreview(0);
    this.emit();
  }

  /** Send one clip straight to the Export screen. */
  exportClip(id: string): void {
    if (!this.byId(id)) return;
    this.target = { kind: 'clip', id };
    if (this.app.state.screen === 'export') { this.syncPreview(0); this.emit(); } else this.app.set({ screen: 'export' });
  }

  /** The items a clip has by itself: its items on the timeline, the edit waiting with it, or raw. */
  private clipItems(h: Highlight): DraftItem[] | null {
    const d = this.demo;
    if (!d) return null;
    const on = itemsOfClip(d.movie, h.id);
    if (on.length) return on.map((it) => ({ start: it.start, end: it.end, effects: it.effects, ...(it.speed ? { speed: it.speed } : {}) }));
    return d.drafts[h.id] ?? null;
  }

  /** The render job of what the Export screen exports (null when there is nothing). */
  targetJob(): RenderJob | null {
    if (this.target.kind === 'movie') return this.movieJob();
    const h = this.byId(this.target.id);
    return h ? jobForClip(h, this.clipItems(h), this.output, this.demoPath()) : null;
  }

  /** The demo files the target exports as, in order. */
  targetParts(): DemoPart[] {
    if (this.target.kind === 'movie') return demoParts(this.items(), (id) => this.byId(id));
    const h = this.byId(this.target.id);
    if (!h) return [];
    const items = this.clipItems(h);
    return [items?.length ? { clip: h, items } : rawPart(h)];
  }

  /** File name base of the target (no extension). */
  targetName(): string {
    return this.targetNameOf(this.target.kind);
  }

  private targetNameOf(kind: ExportTarget['kind']): string {
    const h = kind === 'clip' && this.target.kind === 'clip' ? this.byId(this.target.id) : null;
    return h ? highlightName(h) : `${this.baseName()} movie`;
  }

  setFormat(f: ExportFormat): void {
    this.format = f;
    try { localStorage.setItem(FORMAT_KEY, f); } catch { /* storage off */ }
    this.syncShape();
    this.emit();
  }

  setOutput(o: Partial<RenderJob['output']>): void {
    this.output = readOutput({ ...this.output, ...o });
    try { localStorage.setItem(OUTPUT_KEY, JSON.stringify(this.output)); } catch { /* storage off */ }
    this.syncShape();
    this.syncPreview();
    this.emit();
  }

  /** On the Export screen the view has the shape of the video that will be made, so a vertical or
   *  4:3 export is seen with its own framing; the other screens keep the View setting. */
  private syncShape(): void {
    const o = this.output;
    this.app.setViewShape(this.screen === 'export' && this.format === 'mp4' ? o.width / o.height : null);
  }

  // ------------------------------------------------------------ preview in the main view

  /** The job the main view plays on this screen (null: the demo itself). */
  private screenJob(): RenderJob | null {
    // the Trainer shows the demo itself
    if (!this.demo?.ready || this.screen === 'trainer') return null;
    if (this.screen === 'edit') return this.movieJob();
    if (this.screen === 'export') return this.targetJob();
    const h = this.selected();
    return h ? jobForClip(h, null, this.output, this.demoPath()) : null;
  }

  private screenChanged(): void {
    this.app.pause();
    // the fly camera belongs to the Edit screen: the other screens show their own picture
    this.setFly(false);
    this.commit();
    this.syncShape();
    this.syncPreview(0);
    this.emit();
  }

  /**
   * Make the main view play what this screen shows. A job that changed is rebuilt at the moment
   * that was on screen (the same demo time of the same item); `from` starts it at that movie time.
   */
  private syncPreview(from?: number): void {
    const job = this.screenJob();
    const old = this.source;
    const wanted = this.pendingSeek;
    this.pendingSeek = null;
    if (!job) {
      if (old) this.dropPreview(false, false);
      return;
    }
    const key = `${this.screen}|${JSON.stringify(job)}`;
    if (old && key === this.sourceKey && this.app.frameSource === old) {
      const i = wanted ? job.clips.findIndex((c) => c.id === wanted.id) : -1;
      if (from !== undefined) this.app.seek(from);
      else if (wanted && i >= 0) this.app.seek(old.plan.outAt(i, wanted.demo));
      return;
    }
    // where the playhead is, by item and demo time
    let at: { id: string; demo: number } | null = wanted;
    const playing = this.app.state.playing && this.app.frameSource === old && from === undefined;
    if (!at && old && this.app.frameSource === old && from === undefined) {
      const hit = old.plan.demoAt(this.app.frameTime);
      const clip = hit ? old.job.clips[hit.clip] : null;
      if (hit && clip) at = { id: clip.id, demo: hit.demo };
    }
    // only the Edit screen can look at its movie from the fly camera
    // playing, frames are drawn once each; paused, a frame with motion blur or depth of field is
    // worked up to the picture an export makes
    const blend = () => (this.app.state.playing ? 'off' as const : 'refine' as const);
    const src = createJobSource(job, this.app, this.screen === 'edit' ? { lookFrom: () => this.lookFrom(), blend } : { blend });
    let start = from ?? 0;
    if (at) {
      const i = job.clips.findIndex((c) => c.id === at!.id);
      start = i >= 0 ? src.plan.outAt(i, at.demo) : Math.min(this.app.frameTime, Math.max(0, src.duration - 1e-3));
    }
    this.source = src;
    this.sourceKey = key;
    this.app.setFrameSource(src, start);
    if (!playing) this.app.pause();
    old?.dispose();
  }

  /** Stop the preview. `leaveClip`: the view went back to the demo, so the picked clip is let go. */
  private dropPreview(emit = true, leaveClip = true): void {
    const old = this.source;
    if (!old) return;
    this.source = null;
    this.sourceKey = '';
    if (this.app.frameSource === old) this.app.setFrameSource(null);
    old.dispose();
    if (leaveClip && this.screen === 'clips' && this.selectedId) {
      this.selectedId = null;
      this.marks = { a: null, b: null };
    }
    if (emit) this.emit();
  }

  /** The preview playing in the main view, if any. */
  previewing(): JobSource | null {
    return this.source && this.app.frameSource === this.source ? this.source : null;
  }

  /** Demo time on screen (the preview's, else the demo's). */
  demoTime(): number {
    const src = this.previewing();
    if (src) {
      const at = src.plan.demoAt(this.app.frameTime);
      if (at) return at.demo;
    }
    return this.app.state.time;
  }

  /** Clips screen: show demo time t, inside the picked clip while one plays, else in the demo. */
  seekDemo(t: number): void {
    const src = this.previewing();
    if (src && this.screen === 'clips') {
      // a trim is waiting to be drawn: go there once the clip is rebuilt
      if (this.rebuildQueued) this.pendingSeek = { id: src.job.clips[0]?.id ?? '', demo: t };
      else this.app.seek(src.plan.outAt(0, t));
      return;
    }
    if (!src) this.app.seek(t);
  }
}

const EMPTY_MOVIE: Movie = { items: [], markers: [] };

function cloneClip(h: Highlight): Highlight {
  return { ...h, badges: [...h.badges], kills: h.kills.map((k) => ({ ...k, tags: [...k.tags] })) };
}

/** Items that say nothing a raw clip over the rough cut would not. */
function isRawDraft(items: DraftItem[], h: Highlight): boolean {
  return items.length === 1 && !items[0].effects.length && !items[0].speed && Math.abs(items[0].start - h.start) < 1e-6 && Math.abs(items[0].end - h.end) < 1e-6;
}

/** By round, then the time the clip was found at (so a trim does not move it in the list), then player. */
export function sortHighlights(list: Highlight[]): void {
  list.sort((a, b) => (a.round || 1e9) - (b.round || 1e9) || a.autoStart - b.autoStart || a.slot - b.slot);
}

function loadFormat(): ExportFormat {
  try { return localStorage.getItem(FORMAT_KEY) === 'dem' ? 'dem' : 'mp4'; } catch { return 'mp4'; }
}

/** The output settings as they were saved (every field checked, see readOutput; settings saved
 *  before 1.7 have no quality step, HUD rule or view and get the defaults for those). */
function loadOutput(): RenderJob['output'] {
  try {
    return readOutput(JSON.parse(localStorage.getItem(OUTPUT_KEY) ?? 'null'));
  } catch { /* use the default */ }
  return { ...DEFAULT_OUTPUT };
}
