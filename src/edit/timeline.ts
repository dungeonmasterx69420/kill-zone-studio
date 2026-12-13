// The movie timeline under the main view of the Edit screen.
//
// A magnetic timeline in movie (output) time: the clips of the movie sit one after another with no
// gaps, and everything after a change closes up by itself because every position comes from the
// movie's plan. Rows from the top: the ruler, the clips with the marks of their moments (kills,
// deaths, the bomb, the user's markers) and the joins where a clip comes in with a transition,
// then one lane per effect type, and over it all the picked range and the playhead.
//
// Mouse: ruler = scrub; a clip: click = pick it and go there, drag an edge = trim, drag the body
// sideways = reorder; a marker flag = pick it; effect lanes: drag a bar to move it, its edges to
// resize; a drag on empty space picks a range for new effects. Wheel zooms around the cursor,
// shift + wheel pans.
// A camera path and a field of view effect show a diamond per key on their bar: click one to pick
// it (the playhead goes there), drag it to move it in time as far as its neighbours.
// Keys (Edit screen only): J / K / L shuttle, I / O range in / out, Q / W trim to the playhead,
// S split, M marker, Delete removes what is picked, arrows step a frame, shift + arrows jump to
// the next mark, up / down to the next clip edge, Home / End, Escape clears the picks. F turns the
// fly camera on and off, C puts a camera key at the playhead (fly camera on, movie paused), V a
// field of view key (fly camera off). While the fly camera is on, W A S D Q E move it, so Q, W
// and S do not trim or split until it is off again.
import './timeline.css';
import type { StudioApp } from '../app/app.ts';
import { isTyping } from '../app/cameracontrol.ts';
import { el, vgButton } from '../clips/dom.ts';
import type { PlannedPiece } from '../clips/plan.ts';
import { EFFECT_LABEL, EFFECT_ORDER, effectSummary, fmtFov, isKeyed, keysOf, moveEffect, resizeEffect, roundText } from '../highlights/edit.ts';
import type { Project, TimelineMark } from '../highlights/project.ts';
import { TRANSITION_LABEL, type EffectType, type HighlightEffect, type MovieItem } from '../highlights/types.ts';

const LABEL_W = 58;
const PAD_R = 8;
const RULER_H = 16;
const TRACK_Y = 18;
const TRACK_H = 28;
const LANES_Y = TRACK_Y + TRACK_H + 5;
const LANE_H = 11;
const LANE_GAP = 2;
const HEIGHT = LANES_Y + EFFECT_ORDER.length * (LANE_H + LANE_GAP) + 2;
const HANDLE_W = 5;
/** How close to a clip's edge a press starts a trim. */
const EDGE_PX = 6;
/** A press becomes a drag after this many pixels. */
const DRAG_PX = 4;
/** A join narrower than this is grabbed like a plain cut between two clips. */
const NARROW_JOIN_PX = 14;
/** Closest zoom: this many movie seconds across. */
const MIN_SPAN = 2;

const C = {
  bg: 'rgb(62,70,55)', label: 'rgb(160,170,149)', text: 'rgb(216,222,211)', ruler: 'rgb(76,88,68)', tick: 'rgb(127,140,127)',
  track: 'rgb(31,31,31)', lane: 'rgb(48,55,42)', itemA: 'rgb(122,138,96)', itemB: 'rgb(142,157,116)', itemSel: 'rgb(170,186,130)',
  itemText: 'rgb(31,31,31)', handle: 'rgb(216,222,211)', line: 'rgb(255,255,255)', kill: 'rgb(216,222,211)', hs: 'rgb(255,160,0)',
  death: 'rgb(255,64,64)', bomb: 'rgb(255,216,0)', marker: 'rgb(153,204,255)', playhead: 'rgb(255,96,48)',
  range: 'rgba(153,204,255,0.18)', rangeEdge: 'rgba(153,204,255,0.9)',
};

const EFFECT_COLOR: Record<EffectType, string> = {
  xray: 'rgb(84,150,200)',
  fov: 'rgb(190,140,60)',
  speed: 'rgb(150,110,190)',
  hud: 'rgb(110,160,110)',
  camera: 'rgb(190,90,90)',
};

/** The lanes' names: the effect's label where it fits beside the lane. */
const LANE_LABEL: Record<EffectType, string> = { ...EFFECT_LABEL, fov: 'FOV' };
/** How near the mouse has to be to a key's diamond to take it (pixels). */
const KEY_PX = 5;

/** One clip of the movie as the track draws it. */
interface Cell {
  item: MovieItem;
  piece: PlannedPiece;
  /** Movie time where it starts (the start of its transition in) and where it ends. */
  a: number;
  b: number;
  /** Movie seconds it shares with the clip before it (0 for a hard cut). */
  join: number;
  /** "rook, round 4, 2K" for the tooltip and the toolbar. */
  name: string;
  /** Texts for the block, longest first; the first that fits is drawn. */
  labels: string[];
}

/** The part of an effect inside its clip, in movie time. */
interface Bar {
  item: MovieItem;
  effect: HighlightEffect;
  a: number;
  b: number;
  /** The keys of a camera path or field of view effect that are inside the clip, in movie time. */
  keys: { id: string; t: number; n: number }[];
}

/** Everything the canvas shows, worked out once per change of the project. */
interface Layout {
  version: number;
  /** The movie's length in movie seconds. */
  len: number;
  cells: Cell[];
  byItem: Map<string, Cell>;
  bars: Bar[];
  marks: TimelineMark[];
}

type Edge = 'start' | 'end';

type Drag =
  | { kind: 'scrub' }
  | { kind: 'trim'; id: string; edge: Edge; x0: number; demo0: number; pps: number; moved: boolean }
  | { kind: 'item'; id: string; x0: number; to: number | null; moved: boolean }
  | { kind: 'effect'; item: string; id: string; mode: 'move' | Edge; grab: number; x0: number; moved: boolean }
  | { kind: 'key'; item: string; effect: string; key: string; x0: number; moved: boolean }
  | { kind: 'range'; from: number; x0: number; moved: boolean };

export class MovieTimeline {
  readonly el: HTMLElement;
  private app: StudioApp;
  private project: Project;
  private host: HTMLElement;
  private canvas: HTMLCanvasElement;
  private time: HTMLElement;
  private info: HTMLElement;
  private playBtn: HTMLButtonElement;
  private backBtn: HTMLButtonElement;
  private fwdBtn: HTMLButtonElement;
  private splitBtn: HTMLButtonElement;
  private deleteBtn: HTMLButtonElement;
  private inBtn: HTMLButtonElement;
  private outBtn: HTMLButtonElement;
  private clearBtn: HTMLButtonElement;
  private markerBtn: HTMLButtonElement;
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  /** The movie seconds in view. */
  private view = { a: 0, b: 1 };
  /** The view shows the whole movie and follows its length. */
  private fitAll = true;
  /** The hint is on show in place of the canvas. */
  private empty = true;
  /** Counts the changes of the project; the layout and the picture are redone when it moves. */
  private version = 0;
  private cache: Layout | null = null;
  private barKey = '';
  private drawn = '';
  private drag: Drag | null = null;
  private lastPlayhead = 0;
  private wasHidden = true;

  constructor(app: StudioApp, project: Project) {
    this.app = app;
    this.project = project;

    this.playBtn = vgButton('Play', () => app.togglePlay(), {
      small: true, title: 'Play or pause (Space). J plays backwards, K stops, L plays forwards; J or L again goes faster.',
    });
    this.playBtn.classList.add('mt-play');
    this.backBtn = vgButton('< Frame', () => this.step(-1), { small: true, title: 'One frame back (Left arrow or comma)' });
    this.fwdBtn = vgButton('Frame >', () => this.step(1), { small: true, title: 'One frame forward (Right arrow or period)' });
    this.time = el('span.mt-time');
    this.splitBtn = vgButton('Split', () => { project.splitAtPlayhead(); }, { small: true, title: 'Cut the clip under the playhead in two (S)' });
    this.deleteBtn = vgButton('Delete', () => { project.deleteSelection(); }, { small: true, title: 'Delete the picked clip, effect, key or marker (Delete)' });
    this.inBtn = vgButton('Mark in', () => this.mark('a'), { small: true, title: 'Start of the range for new effects (I)' });
    this.outBtn = vgButton('Mark out', () => this.mark('b'), { small: true, title: 'End of the range for new effects (O)' });
    this.clearBtn = vgButton('Clear range', () => { project.range = { a: null, b: null }; project.emit(); }, {
      small: true, title: 'Take the range away: new effects cover the whole clip again (Escape)',
    });
    this.markerBtn = vgButton('Marker', () => { project.addMarkerAtPlayhead(); }, { small: true, title: 'Put a marker at the playhead (M)' });
    this.undoBtn = vgButton('Undo', () => project.undo(), { small: true, title: 'Undo the last change (Ctrl+Z)' });
    this.redoBtn = vgButton('Redo', () => project.redo(), { small: true, title: 'Redo the change that was undone (Ctrl+Y)' });
    this.info = el('span.mt-info.vg-label-dim');
    const sep = () => el('span.mt-sep');
    const bar = el('div.mt-bar', null,
      this.playBtn, this.backBtn, this.fwdBtn, this.time, sep(),
      this.splitBtn, this.deleteBtn, sep(),
      this.inBtn, this.outBtn, this.clearBtn, sep(),
      this.markerBtn, sep(),
      this.undoBtn, this.redoBtn, this.info);

    this.canvas = el('canvas.mt-canvas');
    const hint = el('div.mt-empty', { style: `height:${HEIGHT}px` },
      el('span', null, 'No clips on the timeline yet. Keep clips on the Clips screen.'),
      vgButton('Go to Clips', () => app.set({ screen: 'clips' }), { small: true }));
    this.host = el('div.mt-host.is-empty', null, this.canvas, hint);
    this.el = el('div.mt', null, bar, this.host);

    new ResizeObserver(() => { this.drawn = ''; this.refresh(); }).observe(this.el);
    project.on(() => { this.version++; this.refresh(); });
    app.on('state', () => this.refresh());
    app.on('timeline', () => { this.version++; this.fitAll = true; this.refresh(); });
    app.on('tick', () => {
      if (this.hidden()) { this.wasHidden = true; return; }
      // back on show: catch up with what changed meanwhile
      if (this.wasHidden) {
        this.wasHidden = false;
        this.drawn = '';
        this.renderBar();
      }
      this.updateTime();
      this.draw();
    });
    this.attachMouse();
    this.attachKeys();
    this.renderBar();
  }

  /** The Clips and Export screens hide the timeline: nothing is worked out or drawn then. */
  private hidden(): boolean { return this.el.offsetParent === null; }

  private refresh(): void {
    if (this.hidden()) return;
    this.renderBar();
    this.draw();
  }

  // ------------------------------------------------------------ what is on the timeline

  private layout(): Layout {
    if (this.cache && this.cache.version === this.version) return this.cache;
    const project = this.project;
    const plan = this.app.timeline && project.ready && project.items().length ? project.moviePlan() : null;
    const items = new Map(project.items().map((it) => [it.id, it]));
    const cells: Cell[] = [];
    const byItem = new Map<string, Cell>();
    const bars: Bar[] = [];
    for (const piece of plan?.pieces ?? []) {
      const item = items.get(piece.clip.id);
      if (!item) continue;
      const h = project.clipOf(item);
      const round = h?.liveRound ? `R${h.liveRound}` : '';
      const who = h?.playerName ?? '';
      const badge = h?.badges[0] ?? '';
      const labels = [[who, round, badge], [who, round], [round || who]].map((parts) => parts.filter(Boolean).join(' ')).filter(Boolean);
      const cell: Cell = {
        item, piece, a: piece.outStart, b: piece.outEnd,
        join: cells.length && piece.transitionIn.type !== 'cut' ? piece.transitionIn.duration : 0,
        name: h ? [h.playerName, roundText(h), badge].filter(Boolean).join(', ') : '',
        labels: [...new Set(labels)],
      };
      cells.push(cell);
      byItem.set(item.id, cell);
      for (const effect of item.effects) {
        const from = Math.max(effect.start, item.start), to = Math.min(effect.end, item.end);
        if (!(to > from)) continue;
        const keys = keysOf(effect)
          .map((k, i) => ({ id: k.id, time: k.time, n: i + 1 }))
          .filter((k) => k.time >= item.start && k.time <= item.end)
          .map((k) => ({ id: k.id, t: project.outOf(item.id, k.time), n: k.n }));
        bars.push({ item, effect, a: project.outOf(item.id, from), b: project.outOf(item.id, to), keys });
      }
    }
    this.cache = { version: this.version, len: cells.length ? plan!.duration : 0, cells, byItem, bars, marks: cells.length ? project.timelineMarks() : [] };
    return this.cache;
  }

  // ------------------------------------------------------------ geometry

  private width(): number { return this.canvas.clientWidth || this.host.clientWidth || this.el.clientWidth || 600; }

  private plotWidth(): number { return Math.max(1, this.width() - LABEL_W - PAD_R); }

  private xOf(t: number): number {
    return LABEL_W + ((t - this.view.a) / Math.max(1e-6, this.view.b - this.view.a)) * this.plotWidth();
  }

  private tOf(x: number): number {
    return this.view.a + ((x - LABEL_W) / this.plotWidth()) * (this.view.b - this.view.a);
  }

  private laneY(type: EffectType): number {
    return LANES_Y + EFFECT_ORDER.indexOf(type) * (LANE_H + LANE_GAP);
  }

  /** Keep the view on the movie: all of it while it fits, else the zoomed part inside it. */
  private fitView(len: number): void {
    if (!(len > 0)) { this.view = { a: 0, b: 1 }; this.fitAll = true; return; }
    const span = this.view.b - this.view.a;
    if (this.fitAll || span >= len - 1e-6) { this.fitAll = true; this.view = { a: 0, b: len }; return; }
    const s = Math.max(Math.min(MIN_SPAN, len), span);
    const a = clamp(this.view.a, 0, len - s);
    this.view = { a, b: a + s };
  }

  /** Zoomed in: when the playhead moves out of view, turn the page so it is back in. */
  private follow(playhead: number, len: number): void {
    if (this.fitAll || playhead === this.lastPlayhead) return;
    const span = this.view.b - this.view.a;
    if (playhead >= this.view.a && playhead <= this.view.b) return;
    const backwards = this.app.state.playing && this.app.frameRate < 0;
    const a = clamp(playhead - span * (backwards ? 0.9 : 0.1), 0, Math.max(0, len - span));
    this.view = { a, b: a + span };
  }

  // ------------------------------------------------------------ toolbar

  private renderBar(): void {
    const app = this.app, p = this.project, L = this.layout();
    const has = L.cells.length > 0 && !p.exporting;
    const ranged = p.range.a !== null || p.range.b !== null;
    const info = this.infoText(L);
    const state = [has, app.state.playing, !!p.sel, ranged, !p.exporting && p.canUndo(), !p.exporting && p.canRedo(), info];
    const key = JSON.stringify(state);
    if (key !== this.barKey) {
      this.barKey = key;
      this.playBtn.textContent = app.state.playing ? 'Pause' : 'Play';
      for (const b of [this.playBtn, this.backBtn, this.fwdBtn, this.splitBtn, this.inBtn, this.outBtn, this.markerBtn]) b.disabled = !has;
      this.deleteBtn.disabled = !has || !p.sel;
      this.clearBtn.style.display = ranged ? '' : 'none';
      this.clearBtn.disabled = p.exporting;
      this.undoBtn.disabled = !state[4];
      this.redoBtn.disabled = !state[5];
      this.info.textContent = info;
      this.info.title = info;
    }
    this.updateTime();
  }

  /** The dim text at the end of the toolbar. */
  private infoText(L: Layout): string {
    const app = this.app, p = this.project;
    if (!L.cells.length) return '';
    if (app.state.playing && p.previewing() && app.frameRate !== 1) return `${app.frameRate}x`;
    const { a, b } = p.range;
    if (a !== null || b !== null) {
      const length = a !== null && b !== null ? ` · ${Math.abs(b - a).toFixed(1)} s` : '';
      return `Range ${a !== null ? fmt(a) : '...'} to ${b !== null ? fmt(b) : '...'}${length}`;
    }
    const sel = p.sel;
    if (sel?.kind === 'item') {
      const cell = L.byItem.get(sel.id);
      if (cell) return `${cell.name} · ${(cell.b - cell.a).toFixed(1)} s`;
    } else if (sel?.kind === 'effect') {
      const bar = L.bars.find((x) => x.effect.id === sel.id);
      const hit = p.selectedEffect();
      if (hit) return `${this.effectText(hit.effect)}${bar ? ` · ${(bar.b - bar.a).toFixed(1)} s` : ''}`;
    } else if (sel?.kind === 'key') {
      const hit = p.selectedKey();
      if (hit) return this.keyText(hit.effect, hit.key.id);
    } else if (sel?.kind === 'marker') {
      const m = L.marks.find((x) => x.id === sel.id);
      if (m) return `Marker at ${fmt(m.t)}`;
    }
    return 'Click a clip to pick it. Drag an edge to trim it, drag the clip sideways to move it.';
  }

  /** "Speed: 0.5x" */
  private effectText(e: HighlightEffect): string {
    const tl = this.app.timeline;
    return `${EFFECT_LABEL[e.type]}: ${effectSummary(e, (slot) => tl?.nameAt(slot, e.start) || `player ${slot}`)}`;
  }

  /** "Camera key 2 of 5" / "Field of view key 1 of 4: 60" */
  private keyText(e: HighlightEffect, keyId: string): string {
    const keys = keysOf(e);
    const i = keys.findIndex((k) => k.id === keyId);
    if (i < 0) return '';
    const which = `key ${i + 1} of ${keys.length}`;
    return e.type === 'fov' ? `Field of view ${which}: ${fmtFov(keys[i].fov)}` : `Camera ${which}`;
  }

  private updateTime(): void {
    const p = this.project;
    const text = this.layout().cells.length ? `${fmt(p.outTime())} / ${fmt(p.movieLength())}` : '';
    if (this.time.textContent !== text) this.time.textContent = text;
  }

  // ------------------------------------------------------------ actions

  private step(dir: -1 | 1): void {
    const p = this.project;
    this.app.pause();
    p.seekOut(p.outTime() + dir / (p.output.fps || 60));
  }

  /** Set the start or the end of the range at the playhead. */
  private mark(which: 'a' | 'b'): void {
    const p = this.project;
    if (!p.previewing()) return;
    let r = { ...p.range, [which]: round3(p.outTime()) };
    if (r.a !== null && r.b !== null && r.b < r.a) r = { a: r.b, b: r.a };
    p.range = r;
    p.emit();
  }

  private pick(sel: Project['sel']): void {
    this.project.sel = sel;
    this.project.emit();
  }

  // ------------------------------------------------------------ mouse

  private attachMouse(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || this.empty || this.project.exporting) return;
      const { x, y } = this.pos(ev);
      if (x < LABEL_W - 2) return;
      const d = this.hit(x, y);
      if (!d) return;
      this.drag = d;
      c.setPointerCapture(ev.pointerId);
      if (d.kind === 'scrub') this.scrub(x);
      ev.preventDefault();
    });
    c.addEventListener('pointermove', (ev) => {
      const { x, y } = this.pos(ev);
      if (!this.drag) { this.hover(x, y); return; }
      this.dragTo(this.drag, x);
    });
    const end = (ev: PointerEvent) => {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      try { c.releasePointerCapture(ev.pointerId); } catch { /* already released */ }
      this.dragEnd(d, this.pos(ev).x, ev.type === 'pointercancel');
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (ev) => {
      const len = this.layout().len;
      if (this.empty || !(len > 0) || this.drag) return;
      ev.preventDefault();
      const unit = ev.deltaMode === 1 ? 33 : ev.deltaMode === 2 ? 300 : 1;
      const sideways = Math.abs(ev.deltaX) > Math.abs(ev.deltaY);
      const delta = (sideways ? ev.deltaX : ev.deltaY) * unit;
      const span = this.view.b - this.view.a;
      if (ev.shiftKey || sideways) {
        // pan
        if (this.fitAll) return;
        const a = clamp(this.view.a + (delta / 100) * span * 0.15, 0, Math.max(0, len - span));
        this.view = { a, b: a + span };
      } else {
        // zoom around the cursor
        const t = this.tOf(Math.max(LABEL_W, this.pos(ev).x));
        const next = clamp(span * Math.pow(1.2, clamp(delta / 100, -3, 3)), Math.min(MIN_SPAN, len), len);
        this.fitAll = next >= len - 1e-6;
        const a = clamp(t - (t - this.view.a) * (next / span), 0, len - next);
        this.view = { a, b: a + next };
      }
      this.drawn = '';
      this.draw();
    }, { passive: false });
  }

  private pos(ev: MouseEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  private scrub(x: number): void {
    this.project.seekOut(clamp(this.tOf(x), 0, this.layout().len));
  }

  /** The mark under the mouse on the clips track (the nearest one). */
  private markAt(L: Layout, x: number, y: number): TimelineMark | null {
    if (y < TRACK_Y - 1 || y > TRACK_Y + 11) return null;
    let best: TimelineMark | null = null, bd = Infinity;
    for (const m of L.marks) {
      // a marker's flag hangs to the right of its pole
      const d = x - this.xOf(m.t) - (m.kind === 'marker' ? 2 : 0);
      const reach = m.kind === 'marker' ? 6 : 5;
      if (Math.abs(d) <= reach && Math.abs(d) < bd) { bd = Math.abs(d); best = m; }
    }
    return best;
  }

  /** The clip edge to trim at x: the end of the clip to the left of a cut, the start of the one
   *  to its right. A wide join has both edges apart, each where its clip really starts or ends. */
  private edgeAt(L: Layout, x: number): { cell: Cell; edge: Edge } | null {
    let best: { cell: Cell; edge: Edge } | null = null, bd = Infinity;
    const offer = (cell: Cell, edge: Edge, at: number): void => {
      // a narrow clip keeps a middle to click and drag
      const reach = Math.min(EDGE_PX, Math.max(2, (this.xOf(cell.b) - this.xOf(cell.a)) / 3));
      const d = Math.abs(x - at);
      if (d <= reach && d < bd) { bd = d; best = { cell, edge }; }
    };
    for (let i = 0; i < L.cells.length; i++) {
      const cell = L.cells[i], prev = L.cells[i - 1];
      const start = this.xOf(cell.a);
      if (!prev) offer(cell, 'start', start);
      else {
        const prevEnd = this.xOf(prev.b);
        if (prevEnd - start < NARROW_JOIN_PX) {
          const mid = (start + prevEnd) / 2;
          if (x < mid) offer(prev, 'end', mid); else offer(cell, 'start', mid);
        } else {
          offer(cell, 'start', start);
          offer(prev, 'end', prevEnd);
        }
      }
      if (i === L.cells.length - 1) offer(cell, 'end', this.xOf(cell.b));
    }
    return best;
  }

  /** The clip under x. In a join the first half belongs to the clip going out. */
  private cellAt(L: Layout, x: number): Cell | null {
    const t = this.tOf(x);
    for (let i = 0; i < L.cells.length; i++) {
      const cell = L.cells[i], next = L.cells[i + 1];
      const from = i ? cell.a + cell.join / 2 : cell.a;
      const to = next ? next.a + next.join / 2 : cell.b;
      if (t >= from && (next ? t < to : t <= to)) return cell;
    }
    return null;
  }

  /** The join (a clip that comes in with a transition) under x. */
  private joinAt(L: Layout, x: number): Cell | null {
    const t = this.tOf(x);
    return L.cells.find((c) => c.join > 0 && t >= c.a && t <= c.a + c.join) ?? null;
  }

  /** The effect bar under the mouse, and whether its body or one of its edges. */
  private barAt(L: Layout, x: number, y: number): { bar: Bar; mode: 'move' | Edge } | null {
    for (let i = L.bars.length - 1; i >= 0; i--) {
      const bar = L.bars[i];
      const ly = this.laneY(bar.effect.type);
      if (y < ly || y > ly + LANE_H) continue;
      const x0 = this.xOf(bar.a), x1 = Math.max(x0 + 2, this.xOf(bar.b));
      const reach = Math.min(5, Math.max(2, (x1 - x0) / 3));
      if (x < x0 - reach || x > x1 + reach) continue;
      if (Math.abs(x - x0) <= reach) return { bar, mode: 'start' };
      if (Math.abs(x - x1) <= reach) return { bar, mode: 'end' };
      return { bar, mode: 'move' };
    }
    return null;
  }

  /** The key diamond under the mouse (the nearest), with its bar. */
  private keyAt(L: Layout, x: number, y: number): { bar: Bar; id: string } | null {
    let best: { bar: Bar; id: string } | null = null, bd = KEY_PX + 0.5;
    for (let i = L.bars.length - 1; i >= 0; i--) {
      const bar = L.bars[i];
      const ly = this.laneY(bar.effect.type);
      if (!bar.keys.length || y < ly || y > ly + LANE_H) continue;
      for (const k of bar.keys) {
        const d = Math.abs(x - this.xOf(k.t));
        if (d < bd) { bd = d; best = { bar, id: k.id }; }
      }
    }
    return best;
  }

  /** Demo time of an item under x (the mouse is kept inside the item). */
  private demoAt(itemId: string, x: number): number | null {
    const piece = this.project.pieceOf(itemId);
    if (!piece) return null;
    const t = clamp(this.tOf(x), piece.outStart, piece.outEnd);
    return piece.demoAt(t - piece.outStart);
  }

  /** The cursor and the tooltip for the place under the mouse. */
  private hover(x: number, y: number): void {
    const c = this.canvas;
    let cursor = 'default', title = '';
    if (!this.empty && x >= LABEL_W - 2) {
      const L = this.layout();
      if (y < TRACK_Y) cursor = 'ew-resize';
      else if (y <= TRACK_Y + TRACK_H) {
        const mark = this.markAt(L, x, y);
        const cell = this.cellAt(L, x);
        const join = this.joinAt(L, x);
        if (mark?.kind === 'marker') cursor = 'pointer';
        else if (this.edgeAt(L, x)) cursor = 'col-resize';
        title = mark?.label ?? (join ? TRANSITION_LABEL[join.piece.transitionIn.type] : cell?.name ?? '');
      } else {
        const key = this.keyAt(L, x, y);
        const hit = key ? null : this.barAt(L, x, y);
        if (key) {
          cursor = 'ew-resize';
          title = this.keyText(key.bar.effect, key.id);
        } else if (hit) {
          cursor = hit.mode === 'move' ? 'grab' : 'col-resize';
          title = this.effectText(hit.bar.effect);
        }
      }
    }
    if (c.style.cursor !== cursor) c.style.cursor = cursor;
    if (c.title !== title) c.title = title;
  }

  /** What a press at (x, y) starts. Picks are made here, at once. */
  private hit(x: number, y: number): Drag | null {
    const p = this.project, L = this.layout();
    if (y < TRACK_Y) return { kind: 'scrub' };
    if (y <= TRACK_Y + TRACK_H) {
      const mark = this.markAt(L, x, y);
      if (mark?.kind === 'marker' && mark.id) {
        this.pick({ kind: 'marker', id: mark.id });
        p.seekOut(mark.t);
        return null;
      }
      const edge = this.edgeAt(L, x);
      if (edge) {
        const it = edge.cell.item;
        this.pick({ kind: 'item', id: it.id });
        const span = this.view.b - this.view.a;
        return { kind: 'trim', id: it.id, edge: edge.edge, x0: x, demo0: edge.edge === 'start' ? it.start : it.end, pps: this.plotWidth() / span, moved: false };
      }
      const cell = this.cellAt(L, x);
      if (cell) {
        this.pick({ kind: 'item', id: cell.item.id });
        return { kind: 'item', id: cell.item.id, x0: x, to: null, moved: false };
      }
      return { kind: 'range', from: this.tOf(x), x0: x, moved: false };
    }
    const key = this.keyAt(L, x, y);
    if (key) {
      // picked at once: the playhead goes to the key (and the fly camera to a camera key)
      p.selectKey(key.bar.item.id, key.bar.effect.id, key.id);
      return { kind: 'key', item: key.bar.item.id, effect: key.bar.effect.id, key: key.id, x0: x, moved: false };
    }
    const hit = this.barAt(L, x, y);
    if (hit) {
      const { item, effect } = hit.bar;
      this.pick({ kind: 'effect', item: item.id, id: effect.id });
      const demo = this.demoAt(item.id, x);
      if (demo === null) return null;
      return { kind: 'effect', item: item.id, id: effect.id, mode: hit.mode, grab: demo - effect.start, x0: x, moved: false };
    }
    return { kind: 'range', from: this.tOf(x), x0: x, moved: false };
  }

  /** Where a dragged clip would land: its new index in the movie, or null when it stays put. */
  private dropIndex(L: Layout, id: string, t: number): number | null {
    const items = this.project.items();
    const from = items.findIndex((it) => it.id === id);
    let to = 0, last = -Infinity;
    for (const other of items) {
      if (other.id === id) continue;
      const cell = L.byItem.get(other.id);
      const mid = cell ? (cell.a + cell.b) / 2 : last;
      if (!(mid < t)) break;
      to++;
      last = mid;
    }
    return from < 0 || to === from ? null : to;
  }

  /** Movie time of the line that shows where a dragged clip would land. */
  private dropTime(L: Layout, id: string, to: number): number {
    const others = this.project.items().filter((it) => it.id !== id);
    for (let i = to; i < others.length; i++) {
      const cell = L.byItem.get(others[i].id);
      if (cell) return cell.a;
    }
    return L.len;
  }

  private dragTo(d: Drag, x: number): void {
    const p = this.project;
    if (d.kind === 'scrub') { this.scrub(x); return; }
    if (!d.moved && Math.abs(x - d.x0) < DRAG_PX) return;
    d.moved = true;
    if (d.kind === 'trim') {
      // one demo second per movie second, counted from where the drag began
      p.trimItem(d.id, d.edge, d.demo0 + (x - d.x0) / d.pps);
      const it = p.item(d.id);
      if (it) p.seekItem(d.id, d.edge === 'start' ? it.start : it.end - 0.02);
      return;
    }
    if (d.kind === 'item') {
      d.to = this.dropIndex(this.layout(), d.id, this.tOf(x));
      this.canvas.style.cursor = 'grabbing';
      this.draw();
      return;
    }
    if (d.kind === 'range') {
      const len = this.layout().len;
      const t = this.tOf(x);
      p.range = { a: round3(clamp(Math.min(d.from, t), 0, len)), b: round3(clamp(Math.max(d.from, t), 0, len)) };
      p.emit();
      return;
    }
    if (d.kind === 'key') {
      const demo = this.demoAt(d.item, x);
      if (demo === null || !p.moveKeyTime(d.item, d.effect, d.key, demo)) return;
      const at = p.selectedKey();
      if (at) p.seekItem(d.item, at.key.time);
      return;
    }
    const item = p.item(d.item);
    const e = item?.effects.find((f) => f.id === d.id);
    const demo = this.demoAt(d.item, x);
    if (!item || !e || demo === null) return;
    const a = e.start, b = e.end;
    if (d.mode === 'move') moveEffect(e, demo - d.grab, item.start, item.end);
    else resizeEffect(e, d.mode, demo, item.start, item.end);
    if (e.start === a && e.end === b) return;
    p.changed();
    p.seekItem(item.id, d.mode === 'end' ? e.end - 0.02 : e.start);
  }

  private dragEnd(d: Drag, x: number, cancelled: boolean): void {
    const p = this.project;
    const there = clamp(this.tOf(x), 0, this.layout().len);
    if (d.kind === 'trim' || d.kind === 'effect' || d.kind === 'key') {
      if (d.moved) p.commit();
      else if (d.kind === 'trim' && !cancelled) p.seekOut(there);
    } else if (d.kind === 'item') {
      // a click goes there; a drag puts the clip where the line was
      if (!d.moved) { if (!cancelled) p.seekOut(there); }
      else if (d.to !== null && !cancelled) p.moveItem(d.id, d.to);
    } else if (d.kind === 'range' && !d.moved && !cancelled) {
      // a click on empty space: nothing is picked, the playhead goes there
      p.sel = null;
      p.seekOut(there);
      p.emit();
    }
    this.canvas.style.cursor = 'default';
    this.drawn = '';
    this.draw();
  }

  // ------------------------------------------------------------ keys

  private attachKeys(): void {
    // In the capture phase, and a handled key goes no further: the arrows mean one frame here,
    // not the five seconds they skip while the demo itself is watched.
    window.addEventListener('keydown', (ev) => {
      const app = this.app;
      if (app.state.screen !== 'edit' || !app.timeline || this.project.exporting || this.drag) return;
      if (isTyping(ev) || ev.ctrlKey || ev.altKey || ev.metaKey) return;
      if (document.querySelector('.vg-modal-layer')) return;
      if (!this.key(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
    }, true);
  }

  /** Act on a key; false when it is not one of the timeline's. */
  private key(ev: KeyboardEvent): boolean {
    const app = this.app, p = this.project;
    const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (k === 'Delete' || k === 'Backspace') { if (!ev.repeat) p.deleteSelection(); return true; }
    if (k === 'Escape') {
      if (!p.sel && p.range.a === null && p.range.b === null) return false;
      p.sel = null;
      p.range = { a: null, b: null };
      p.emit();
      return true;
    }
    // the rest works on the playhead of the movie; while the view shows something else the keys
    // are left to the app
    if (!p.previewing()) return false;
    // the fly camera is on: W A S D Q E move it (the camera control listens for them)
    if (p.fly && k.length === 1 && 'wasdqe'.includes(k)) return false;
    // a held key repeats: only the frame steps and the jumps go on, the rest act once
    if (ev.repeat && k.length === 1 && k !== ',' && k !== '.') return 'jkliowqmsfcv'.includes(k);
    switch (k) {
      case 'f': p.setFly(!p.fly); return true;
      case 'c': p.addCameraKey(); return true;
      case 'v': if (!p.fly) p.addFovKey(); return true;
      case 'j': app.shuttle(-1); return true;
      case 'k': app.shuttle(0); return true;
      case 'l': app.shuttle(1); return true;
      case 'i': this.mark('a'); return true;
      case 'o': this.mark('b'); return true;
      case 'q': p.trimToPlayhead('start'); return true;
      case 'w': p.trimToPlayhead('end'); return true;
      case 'm': p.addMarkerAtPlayhead(); return true;
      case 's': p.splitAtPlayhead(); return true;
      case ',': this.step(-1); return true;
      case '.': this.step(1); return true;
      case 'ArrowLeft': if (ev.shiftKey) p.jumpMark(-1); else this.step(-1); return true;
      case 'ArrowRight': if (ev.shiftKey) p.jumpMark(1); else this.step(1); return true;
      case 'ArrowUp': p.jumpEdge(-1); return true;
      case 'ArrowDown': p.jumpEdge(1); return true;
      case 'Home': p.seekOut(0); return true;
      case 'End': p.seekOut(Math.max(0, p.movieLength() - 1e-3)); return true;
    }
    return false;
  }

  // ------------------------------------------------------------ drawing

  draw(): void {
    if (this.hidden()) return;
    const L = this.layout();
    const empty = L.cells.length === 0;
    if (empty !== this.empty) {
      this.empty = empty;
      this.host.classList.toggle('is-empty', empty);
      // a movie that just got its first clip is shown whole
      if (!empty) this.fitAll = true;
      this.drawn = '';
    }
    if (empty) return;
    const c = this.canvas;
    const w = this.width();
    const dpr = window.devicePixelRatio || 1;
    const playhead = this.project.outTime();
    // the view stays as it is during a drag, so what is dragged does not slide under the mouse
    const d = this.drag;
    if (!d) {
      this.fitView(L.len);
      this.follow(playhead, L.len);
    }
    this.lastPlayhead = playhead;
    const moving = d?.kind === 'item' && d.moved ? d : null;
    const key = [w, dpr, this.version, this.view.a, this.view.b, playhead.toFixed(3), moving ? `${moving.id}:${moving.to}` : ''].join('|');
    if (key === this.drawn) return;
    this.drawn = key;
    const pw = Math.round(w * dpr), ph = Math.round(HEIGHT * dpr);
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; c.style.height = `${HEIGHT}px`; }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalAlpha = 1;
    g.lineWidth = 1;
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, HEIGHT);
    g.font = '10px Verdana, Tahoma, sans-serif';
    g.textBaseline = 'middle';
    const right = w - PAD_R;

    this.drawRuler(g, right);
    // row backgrounds and their names
    g.fillStyle = C.track;
    g.fillRect(LABEL_W, TRACK_Y, right - LABEL_W, TRACK_H);
    g.fillStyle = C.label;
    g.fillText('Clips', 4, TRACK_Y + TRACK_H / 2);
    for (const type of EFFECT_ORDER) {
      const y = this.laneY(type);
      g.fillStyle = C.lane;
      g.fillRect(LABEL_W, y, right - LABEL_W, LANE_H);
      g.fillStyle = C.label;
      g.fillText(LANE_LABEL[type], 4, y + LANE_H / 2);
    }

    // everything in movie time is cut off at the edges of the plot
    g.save();
    g.beginPath();
    g.rect(LABEL_W, 0, right - LABEL_W, HEIGHT);
    g.clip();
    this.drawClips(g, L, right, moving?.id ?? null);
    this.drawMarks(g, L, right);
    this.drawBars(g, L, right);
    this.drawRange(g, right);
    if (moving && moving.to !== null) this.drawDropLine(g, this.xOf(this.dropTime(L, moving.id, moving.to)));
    g.restore();

    // playhead
    const px = this.xOf(playhead);
    if (px >= LABEL_W - 1 && px <= right + 1) {
      g.fillStyle = C.playhead;
      g.fillRect(Math.round(px) - 1, 0, 2, HEIGHT);
      g.beginPath();
      g.moveTo(px - 5, 0);
      g.lineTo(px + 5, 0);
      g.lineTo(px, 7);
      g.closePath();
      g.fill();
    }
  }

  private drawRuler(g: CanvasRenderingContext2D, right: number): void {
    g.fillStyle = C.ruler;
    g.fillRect(LABEL_W, 0, right - LABEL_W, RULER_H);
    const span = this.view.b - this.view.a;
    const px = (right - LABEL_W) / Math.max(1e-6, span);
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const step = steps.find((s) => s * px >= 60) ?? 600;
    g.strokeStyle = C.tick;
    g.fillStyle = C.text;
    for (let n = Math.ceil(this.view.a / step - 1e-9); n * step <= this.view.b + 1e-9; n++) {
      const t = n * step;
      const x = Math.round(this.xOf(t)) + 0.5;
      if (x > right - 2) break;
      g.beginPath();
      g.moveTo(x, RULER_H - 5);
      g.lineTo(x, RULER_H);
      g.stroke();
      const label = step < 1 ? `${t.toFixed(step < 0.5 ? 2 : 1)}s` : clockShort(t);
      if (x + 3 + g.measureText(label).width <= right) g.fillText(label, x + 3, RULER_H / 2 - 1);
    }
  }

  /** The clips track: a block per clip in two shades by turns, the joins, the picked clip. */
  private drawClips(g: CanvasRenderingContext2D, L: Layout, right: number, movingId: string | null): void {
    const picked = this.project.selectedItem()?.id ?? null;
    const y = TRACK_Y + 1, hgt = TRACK_H - 2;
    const shade = (cell: Cell, i: number): string => (cell.item.id === picked ? C.itemSel : i % 2 ? C.itemB : C.itemA);
    L.cells.forEach((cell, i) => {
      const next = L.cells[i + 1];
      const x0 = Math.round(this.xOf(cell.a)), xs = Math.round(this.xOf(cell.a + cell.join)), xe = Math.round(this.xOf(next ? next.a : cell.b));
      if (xe < LABEL_W || x0 > right) return;
      const fill = shade(cell, i);
      g.globalAlpha = cell.item.id === movingId ? 0.45 : 1;
      if (cell.join > 0) {
        // the join: the clip before it goes out above the diagonal, this one comes in below it
        g.fillStyle = shade(L.cells[i - 1], i - 1);
        g.beginPath(); g.moveTo(x0, y); g.lineTo(xs, y); g.lineTo(x0, y + hgt); g.closePath(); g.fill();
        g.fillStyle = fill;
        g.beginPath(); g.moveTo(xs, y); g.lineTo(xs, y + hgt); g.lineTo(x0, y + hgt); g.closePath(); g.fill();
        g.strokeStyle = C.track;
        g.beginPath(); g.moveTo(x0, y + hgt); g.lineTo(xs, y); g.moveTo(x0, y); g.lineTo(xs, y + hgt); g.stroke();
        const text = TRANSITION_LABEL[cell.piece.transitionIn.type];
        const tw = g.measureText(text).width;
        if (xs - x0 >= tw + 12) {
          const cx = (x0 + xs) / 2, cy = y + hgt / 2 + 4;
          g.fillStyle = C.track;
          g.fillRect(Math.round(cx - tw / 2) - 3, cy - 6, Math.ceil(tw) + 6, 12);
          g.fillStyle = C.text;
          g.fillText(text, Math.round(cx - tw / 2), cy);
        }
      }
      g.fillStyle = fill;
      g.fillRect(xs, y, xe - xs, hgt);
      // a hard cut: a thin dark line between the two clips
      if (i && !cell.join) {
        g.fillStyle = C.track;
        g.fillRect(x0, y, 1, hgt);
      }
      // the name stays in sight while the block's start is scrolled off to the left
      const lx = Math.max(xs, LABEL_W) + 5;
      const room = Math.min(xe, right) - lx - 4;
      const text = this.fitLabel(g, cell.labels, room);
      if (text) {
        g.font = '11px Tahoma, Verdana, sans-serif';
        g.fillStyle = C.itemText;
        g.fillText(text, lx, y + hgt / 2 + 4);
        g.font = '10px Verdana, Tahoma, sans-serif';
      }
      g.globalAlpha = 1;
    });
    // the picked clip: an outline and the two edges to pull
    const cell = picked ? L.byItem.get(picked) : null;
    if (cell) {
      const x0 = Math.round(this.xOf(cell.a)), x1 = Math.round(this.xOf(cell.b));
      g.strokeStyle = C.line;
      g.strokeRect(x0 + 0.5, TRACK_Y + 0.5, x1 - x0 - 1, TRACK_H - 1);
      if (x1 - x0 >= HANDLE_W * 4) {
        for (const hx of [x0, x1 - HANDLE_W]) {
          g.fillStyle = C.handle;
          g.fillRect(hx, TRACK_Y, HANDLE_W, TRACK_H);
          g.fillStyle = C.track;
          for (const gy of [TRACK_Y + 10, TRACK_Y + 14, TRACK_Y + 18]) g.fillRect(hx + 1, gy, HANDLE_W - 2, 1);
        }
      }
    }
  }

  /** The longest of `labels` that fits in `room` pixels, else the shortest cut down. */
  private fitLabel(g: CanvasRenderingContext2D, labels: string[], room: number): string {
    if (room < 12 || !labels.length) return '';
    g.font = '11px Tahoma, Verdana, sans-serif';
    let out = labels.find((s) => g.measureText(s).width <= room) ?? '';
    if (!out) {
      let s = labels[labels.length - 1];
      while (s.length > 1 && g.measureText(`${s}..`).width > room) s = s.slice(0, -1);
      out = g.measureText(`${s}..`).width <= room ? `${s}..` : '';
    }
    g.font = '10px Verdana, Tahoma, sans-serif';
    return out;
  }

  /** The moments on top of the clips: kills, deaths, the bomb and the user's markers. */
  private drawMarks(g: CanvasRenderingContext2D, L: Layout, right: number): void {
    const sel = this.project.sel;
    const top = TRACK_Y;
    g.strokeStyle = C.track;
    for (const m of L.marks) {
      const x = Math.round(this.xOf(m.t));
      if (x < LABEL_W - 8 || x > right + 8) continue;
      if (m.kind === 'marker') {
        // a flag on a pole over the whole track
        const on = sel?.kind === 'marker' && sel.id === m.id;
        g.fillStyle = on ? C.line : C.marker;
        g.fillRect(x, top, on ? 2 : 1, TRACK_H);
        g.fillRect(x, top, 7, 6);
        g.strokeRect(x + 0.5, top + 0.5, 7, 6);
        continue;
      }
      g.beginPath();
      if (m.kind === 'bomb') g.rect(x - 3.5, top + 0.5, 7, 7);
      else if (m.kind === 'death') { g.moveTo(x, top); g.lineTo(x + 4.5, top + 4.5); g.lineTo(x, top + 9); g.lineTo(x - 4.5, top + 4.5); g.closePath(); }
      else { g.moveTo(x - 4.5, top + 0.5); g.lineTo(x + 4.5, top + 0.5); g.lineTo(x, top + 8); g.closePath(); }
      g.fillStyle = m.kind === 'headshot' ? C.hs : m.kind === 'death' ? C.death : m.kind === 'bomb' ? C.bomb : C.kill;
      g.fill();
      g.stroke();
    }
  }

  /** The effects of every clip in their lanes. */
  private drawBars(g: CanvasRenderingContext2D, L: Layout, right: number): void {
    const sel = this.project.sel;
    for (const bar of L.bars) {
      const type = bar.effect.type;
      const y = this.laneY(type);
      const x0 = this.xOf(bar.a), x1 = Math.max(x0 + 2, this.xOf(bar.b));
      if (x1 < LABEL_W || x0 > right) continue;
      const on = sel?.kind === 'effect' && sel.id === bar.effect.id;
      g.fillStyle = EFFECT_COLOR[type];
      g.globalAlpha = on ? 1 : 0.8;
      g.fillRect(x0, y, x1 - x0, LANE_H);
      g.globalAlpha = 1;
      if (on) { g.strokeStyle = C.line; g.strokeRect(x0 + 0.5, y + 0.5, x1 - x0 - 1, LANE_H - 1); }
      // edges to grab
      if (x1 - x0 >= 8) {
        g.fillStyle = 'rgba(255,255,255,0.6)';
        g.fillRect(x0, y, 2, LANE_H);
        g.fillRect(x1 - 2, y, 2, LANE_H);
      }
      // a bar with keys shows them in place of its name
      if (isKeyed(bar.effect)) {
        const pickedKey = sel?.kind === 'key' && sel.effect === bar.effect.id ? sel.key : null;
        const cy = y + LANE_H / 2;
        g.strokeStyle = C.track;
        for (const k of bar.keys) {
          const kx = Math.round(this.xOf(k.t));
          if (kx < LABEL_W - 6 || kx > right + 6) continue;
          const r = k.id === pickedKey ? 5 : 4;
          g.beginPath();
          g.moveTo(kx, cy - r); g.lineTo(kx + r, cy); g.lineTo(kx, cy + r); g.lineTo(kx - r, cy);
          g.closePath();
          g.fillStyle = k.id === pickedKey ? C.hs : C.line;
          g.fill();
          g.stroke();
        }
        continue;
      }
      const lx = Math.max(x0, LABEL_W) + 4;
      if (Math.min(x1, right) - lx - 4 >= g.measureText(EFFECT_LABEL[type]).width) {
        g.fillStyle = C.line;
        g.fillText(EFFECT_LABEL[type], lx, y + LANE_H / 2 + 0.5);
      }
    }
  }

  /** The range picked for new effects: a band over the clips and the lanes, with its two edges. */
  private drawRange(g: CanvasRenderingContext2D, right: number): void {
    const { a, b } = this.project.range;
    if (a !== null && b !== null) {
      const x0 = Math.max(LABEL_W, this.xOf(a)), x1 = Math.min(right, this.xOf(b));
      if (x1 > x0) {
        g.fillStyle = C.range;
        g.fillRect(x0, TRACK_Y, x1 - x0, HEIGHT - TRACK_Y);
      }
    }
    g.fillStyle = C.rangeEdge;
    for (const [t, label] of [[a, 'In'], [b, 'Out']] as const) {
      if (t === null) continue;
      const x = Math.round(this.xOf(t));
      if (x < LABEL_W || x > right) continue;
      g.fillRect(x, TRACK_Y - 2, 1, HEIGHT - TRACK_Y + 2);
      g.fillText(label, label === 'In' ? x + 3 : x - 22, TRACK_Y + TRACK_H + 2);
    }
  }

  /** The line where a dragged clip would land. */
  private drawDropLine(g: CanvasRenderingContext2D, at: number): void {
    const x = clamp(Math.round(at), LABEL_W + 1, this.width() - PAD_R - 1);
    g.fillStyle = C.line;
    g.fillRect(x - 1, TRACK_Y - 2, 2, TRACK_H + 4);
    for (const [y, dir] of [[TRACK_Y - 2, 1], [TRACK_Y + TRACK_H + 2, -1]] as const) {
      g.beginPath();
      g.moveTo(x - 5, y);
      g.lineTo(x + 5, y);
      g.lineTo(x, y + dir * 5);
      g.closePath();
      g.fill();
    }
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/** "0:03.2" */
function fmt(s: number): string {
  const tenths = Math.round(Math.max(0, s) * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

/** "1:05" for the ruler. */
function clockShort(s: number): string {
  const a = Math.round(Math.abs(s));
  return `${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}
