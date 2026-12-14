// The movie timeline under the main view of the Edit screen.
//
// A magnetic timeline in movie (output) time: the clips of the movie sit one after another with no
// gaps, and everything after a change closes up by itself because every position comes from the
// movie's plan. Rows from the top: the ruler, the clips with the marks of their moments (kills,
// deaths, the bomb, the user's markers) and the joins where a clip comes in with a transition,
// then one lane per effect type and the speed lane, and over it all the picked range and the
// playhead.
//
// Mouse: ruler = scrub; a clip: click = pick it and go there, drag an edge = trim, drag the body
// sideways = reorder; a marker flag = pick it; effect lanes: drag a bar to move it, its edges to
// resize; a drag on empty space picks a range for new effects. Wheel zooms around the cursor,
// shift + wheel pans.
// A camera path, a field of view effect and a focus effect show a diamond per key on their bar:
// click one to pick it (the playhead goes there), drag it to move it in time as far as its
// neighbours. A double click on the focus lane puts a focus key there.
// The speed lane shows each clip's speed line (slow is low, fast is high, on a scale where half
// and double speed are the same distance from normal) with a square per point: drag a point up
// and down for its speed and sideways for its time (Shift keeps to one direction; it stops at its
// neighbours, and on a neighbour the two are a hard change), drag the line between two points up
// and down to change both, double click to add a point. The picked point has a round handle on
// each side: drag it away from the point for a longer ease.
// Keys (Edit screen only): J / K / L shuttle, I / O range in / out, Q / W trim to the playhead,
// S split, M marker, Delete removes what is picked, arrows step a frame, shift + arrows jump to
// the next mark, up / down to the next clip edge, Home / End, Escape clears the picks. F turns the
// fly camera on and off, C puts a camera key at the playhead (fly camera on, movie paused), V a
// field of view key (fly camera off), G a focus key, R a speed point. While the fly camera is on,
// W A S D Q E move it, so Q, W and S do not trim or split until it is off again.
import './timeline.css';
import type { StudioApp } from '../app/app.ts';
import { isTyping } from '../app/cameracontrol.ts';
import { el, vgButton } from '../clips/dom.ts';
import type { PlannedPiece } from '../clips/plan.ts';
import { outputLength, SPEED_MAX, SPEED_MIN } from '../clips/speed.ts';
import { EFFECT_LABEL, effectSummary, fmtFov, fmtSpeed, focusAimText, isKeyed, keysOf, moveEffect, resizeEffect, roundText } from '../highlights/edit.ts';
import type { Project, SpeedEdit, TimelineMark } from '../highlights/project.ts';
import { addPoint, cloneSpeedLine, easeRoom, movePoint, roundSpeed, scalePoints, setPointEase, setPointSpeed } from '../highlights/speedline.ts';
import { TRANSITION_LABEL, type EffectType, type HighlightEffect, type MovieItem } from '../highlights/types.ts';

const LABEL_W = 58;
const PAD_R = 8;
const RULER_H = 16;
const TRACK_Y = 18;
const TRACK_H = 28;
const LANES_Y = TRACK_Y + TRACK_H + 5;
const LANE_H = 11;
const LANE_GAP = 2;
/** The speed lane is tall enough to drag a point up and down in. */
const SPEED_H = 46;
/** Room above the fastest and under the slowest speed of the speed lane. */
const SPEED_PAD = 5;

/** The lanes under the clips, from the top: one per effect type, and the speed line. */
type Lane = EffectType | 'speed';
const LANES: Lane[] = ['camera', 'fov', 'focus', 'blur', 'speed', 'xray', 'hud'];
const laneHeight = (lane: Lane): number => (lane === 'speed' ? SPEED_H : LANE_H);
const HEIGHT = LANES_Y + LANES.reduce((n, lane) => n + laneHeight(lane) + LANE_GAP, 0) + 2;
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
  speed: 'rgb(190,160,225)', speedFill: 'rgba(150,110,190,0.35)', speedGuide: 'rgba(160,170,149,0.35)',
};

const EFFECT_COLOR: Record<EffectType, string> = {
  xray: 'rgb(84,150,200)',
  fov: 'rgb(190,140,60)',
  hud: 'rgb(110,160,110)',
  camera: 'rgb(190,90,90)',
  blur: 'rgb(150,132,170)',
  focus: 'rgb(70,160,150)',
};

/** The lanes' names: the effect's label where it fits beside the lane. */
const LANE_LABEL: Record<Lane, string> = { ...EFFECT_LABEL, fov: 'FOV', blur: 'Blur', speed: 'Speed' };
/** How near the mouse has to be to a key's diamond to take it (pixels). */
const KEY_PX = 5;
/** How near the mouse has to be to a speed point, a handle or the speed line (pixels). */
const SPEED_PX = 6;
/** A handle of a speed point is drawn this far from the point plus the length of its ease. */
const HANDLE_GAP = 9;
/** A dragged speed snaps to normal speed this close to it (pixels). */
const SNAP_PX = 3;
/** Dragging a speed point one way lets go of the other direction after this many pixels. */
const AXIS_PX = 8;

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
  /** The points of its speed line that are inside the clip (n counts from 1 over all of them). */
  points: SpeedDot[];
}

/** One point of a speed line as the speed lane draws it. */
interface SpeedDot {
  id: string;
  n: number;
  /** Demo time and movie time. */
  time: number;
  t: number;
  speed: number;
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
  /** A speed point: `grab` is how far right of the point the press was. Each direction joins in
   *  once the mouse has gone far enough that way (`free`). */
  | { kind: 'spoint'; item: string; point: string; edit: SpeedEdit; x0: number; y0: number; grab: number; time0: number; speed0: number; freeX: boolean; freeY: boolean; moved: boolean }
  /** The speed line between two points (one at an end of the line, none on a line without points:
   *  `fresh` is the id of the point the drag makes then). */
  | { kind: 'sline'; item: string; ids: string[]; fresh: string; edit: SpeedEdit; x0: number; y0: number; speed0: number; moved: boolean }
  /** A handle of the picked speed point. */
  | { kind: 'sease'; item: string; point: string; side: 'in' | 'out'; edit: SpeedEdit; x0: number; y0: number; moved: boolean }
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
  /** What a speed drag is setting (the speed, or the length of an ease), shown next to it. */
  private dragLabel = '';
  /** Where a drag of the speed line shows it: at the mouse, on the line. */
  private dragSpot: { x: number; y: number } | null = null;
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
      const points: SpeedDot[] = (item.speed?.points ?? [])
        .map((sp, i) => ({ id: sp.id, n: i + 1, time: sp.time, t: 0, speed: sp.speed }))
        .filter((sp) => sp.time >= item.start && sp.time <= item.end);
      const cell: Cell = {
        item, piece, a: piece.outStart, b: piece.outEnd,
        join: cells.length && piece.transitionIn.type !== 'cut' ? piece.transitionIn.duration : 0,
        name: h ? [h.playerName, roundText(h), badge].filter(Boolean).join(', ') : '',
        labels: [...new Set(labels)],
        points,
      };
      for (const sp of points) sp.t = Math.min(piece.outEnd, piece.outStart + piece.outAt(sp.time));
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

  private laneY(lane: Lane): number {
    let y = LANES_Y;
    for (const other of LANES) {
      if (other === lane) break;
      y += laneHeight(other) + LANE_GAP;
    }
    return y;
  }

  /** Where a speed is in the speed lane: 4x at the top, 0.1x at the bottom, even steps for even
   *  factors. */
  private speedY(speed: number): number {
    const share = Math.log(clamp(speed, SPEED_MIN, SPEED_MAX) / SPEED_MIN) / Math.log(SPEED_MAX / SPEED_MIN);
    return this.laneY('speed') + SPEED_PAD + (1 - share) * (SPEED_H - 2 * SPEED_PAD);
  }

  private speedOfY(y: number): number {
    const share = 1 - (y - this.laneY('speed') - SPEED_PAD) / (SPEED_H - 2 * SPEED_PAD);
    return SPEED_MIN * Math.pow(SPEED_MAX / SPEED_MIN, clamp(share, 0, 1));
  }

  private inSpeedLane(y: number): boolean {
    const top = this.laneY('speed');
    return y >= top && y <= top + SPEED_H;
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
    } else if (sel?.kind === 'speed') {
      const hit = p.selectedSpeedPoint();
      if (hit) return `${this.speedPointText(hit.item, hit.point.id)} · clip ${p.itemOutLength(hit.item).toFixed(2)} s${this.speedNoteText(hit.item)}`;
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

  /** "Camera key 2 of 5" / "Field of view key 1 of 4: 60" / "Focus key 1 of 2: rook, 50%" */
  private keyText(e: HighlightEffect, keyId: string): string {
    const keys = keysOf(e);
    const k = keys.find((x) => x.id === keyId);
    if (!k) return '';
    const which = `key ${keys.indexOf(k) + 1} of ${keys.length}`;
    if ('strength' in k) {
      const tl = this.app.timeline;
      return `Focus ${which}: ${focusAimText(k, (slot) => tl?.nameAt(slot, k.time) || `player ${slot}`)}, ${Math.round(k.strength * 100)}%`;
    }
    return e.type === 'fov' ? `Field of view ${which}: ${fmtFov(k.fov)}` : `Camera ${which}`;
  }

  /** "Speed point 2 of 4: 0.25x" */
  private speedPointText(item: MovieItem, pointId: string): string {
    const pts = item.speed?.points ?? [];
    const i = pts.findIndex((x) => x.id === pointId);
    return i < 0 ? '' : `Speed point ${i + 1} of ${pts.length}: ${fmtSpeed(pts[i].speed)}`;
  }

  /** " · length not kept: it was 3.80 s" when the last speed edit could not keep the item's length. */
  private speedNoteText(item: MovieItem): string {
    const note = this.project.speedNote;
    return note && note.item === item.id ? ` · length not kept: it was ${note.wanted.toFixed(2)} s` : '';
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
      this.dragTo(this.drag, x, y, ev.shiftKey);
    });
    c.addEventListener('dblclick', (ev) => {
      if (this.empty || this.project.exporting) return;
      const { x, y } = this.pos(ev);
      if (x < LABEL_W - 2) return;
      const L = this.layout();
      // the focus lane: a focus key at that moment (the click before it took the playhead there)
      const focusY = this.laneY('focus');
      if (y >= focusY && y <= focusY + LANE_H) {
        if (this.keyAt(L, x, y) || !this.cellAt(L, x)) return;
        this.app.pause();
        this.project.seekOut(clamp(this.tOf(x), 0, L.len));
        this.project.addFocusKey();
        ev.preventDefault();
        return;
      }
      if (!this.inSpeedLane(y)) return;
      const cell = this.cellAt(L, x);
      if (!cell || this.speedPointAt(L, x, y)) return;
      const demo = this.demoAt(cell.item.id, x);
      if (demo !== null) this.project.addSpeedPointAt(cell.item.id, demo);
      ev.preventDefault();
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

  /** The speed point under the mouse (the nearest), with its clip. */
  private speedPointAt(L: Layout, x: number, y: number): { cell: Cell; dot: SpeedDot } | null {
    if (!this.inSpeedLane(y)) return null;
    let best: { cell: Cell; dot: SpeedDot } | null = null, bd = SPEED_PX + 0.5;
    for (const cell of L.cells) {
      for (const dot of cell.points) {
        const d = Math.max(Math.abs(x - this.xOf(dot.t)), Math.abs(y - this.speedY(dot.speed)));
        if (d < bd) { bd = d; best = { cell, dot }; }
      }
    }
    return best;
  }

  /** Where the two handles of the picked speed point are drawn (null for a side without a
   *  neighbour: there is nothing to ease towards). */
  private speedHandles(): { item: MovieItem; point: string; y: number; in: number | null; out: number | null } | null {
    const hit = this.project.selectedSpeedPoint();
    const line = hit?.item.speed;
    if (!hit || !line || hit.point.time < hit.item.start || hit.point.time > hit.item.end) return null;
    const { item, point } = hit;
    const x = this.xOf(this.project.outOf(item.id, point.time));
    const end = (side: 'in' | 'out'): number | null => {
      const room = easeRoom(line, point.id, side);
      if (!(room > 0)) return null;
      const ease = Math.min(room, side === 'in' ? point.easeIn : point.easeOut);
      const at = this.xOf(this.project.outOf(item.id, point.time + (side === 'in' ? -ease : ease)));
      return side === 'in' ? Math.min(x, at) - HANDLE_GAP : Math.max(x, at) + HANDLE_GAP;
    };
    return { item, point: point.id, y: this.speedY(point.speed), in: end('in'), out: end('out') };
  }

  /** The handle of the picked speed point under the mouse. */
  private speedHandleAt(x: number, y: number): { item: MovieItem; point: string; side: 'in' | 'out' } | null {
    const h = this.speedHandles();
    if (!h || Math.abs(y - h.y) > SPEED_PX) return null;
    for (const side of ['in', 'out'] as const) {
      const hx = h[side];
      if (hx !== null && Math.abs(x - hx) <= SPEED_PX) return { item: h.item, point: h.point, side };
    }
    return null;
  }

  /** The speed line under the mouse: its clip and the points on both sides of that moment. */
  private speedLineAt(L: Layout, x: number, y: number): { cell: Cell; ids: string[]; speed: number } | null {
    if (!this.inSpeedLane(y)) return null;
    const cell = this.cellAt(L, x);
    const demo = cell ? this.demoAt(cell.item.id, x) : null;
    if (!cell || demo === null) return null;
    const speed = cell.piece.speedAt(clamp(this.tOf(x), cell.a, cell.b) - cell.a);
    if (Math.abs(y - this.speedY(speed)) > SPEED_PX) return null;
    const pts = cell.item.speed?.points ?? [];
    let next = 0;
    while (next < pts.length && pts[next].time <= demo) next++;
    const ids = [pts[next - 1]?.id, pts[next]?.id].filter((id): id is string => !!id);
    return { cell, ids, speed };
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
      } else if (this.inSpeedLane(y)) {
        const dot = this.speedPointAt(L, x, y);
        const line = dot ? null : this.speedLineAt(L, x, y);
        if (this.speedHandleAt(x, y)) {
          cursor = 'ew-resize';
          title = 'Drag away from the point for a longer ease, towards it for a shorter one';
        } else if (dot) {
          cursor = 'move';
          title = `${this.speedPointText(dot.cell.item, dot.dot.id)}. Drag up or down for the speed, sideways for the time. Shift keeps to one direction.`;
        } else if (line) {
          cursor = 'ns-resize';
          title = `${fmtSpeed(roundSpeed(line.speed))}. Drag up or down to change the speed here. Double click adds a point.`;
        }
      } else {
        const key = this.keyAt(L, x, y);
        const hit = key ? null : this.barAt(L, x, y);
        if (key) {
          cursor = 'ew-resize';
          title = this.keyText(key.bar.effect, key.id);
        } else if (hit) {
          cursor = hit.mode === 'move' ? 'grab' : 'col-resize';
          title = this.effectText(hit.bar.effect);
        } else if (y >= this.laneY('focus') && y <= this.laneY('focus') + LANE_H && this.cellAt(L, x)) {
          title = 'Double click puts a focus key here';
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
    if (this.inSpeedLane(y)) {
      const handle = this.speedHandleAt(x, y);
      if (handle) {
        const edit = p.speedEditStart(handle.item.id);
        return edit ? { kind: 'sease', item: handle.item.id, point: handle.point, side: handle.side, edit, x0: x, y0: y, moved: false } : null;
      }
      const dot = this.speedPointAt(L, x, y);
      if (dot) {
        // picked at once: the playhead goes to the point
        p.selectSpeedPoint(dot.cell.item.id, dot.dot.id);
        const edit = p.speedEditStart(dot.cell.item.id);
        return edit ? {
          kind: 'spoint', item: dot.cell.item.id, point: dot.dot.id, edit, x0: x, y0: y, grab: x - this.xOf(dot.dot.t),
          time0: dot.dot.time, speed0: dot.dot.speed, freeX: false, freeY: false, moved: false,
        } : null;
      }
      const line = this.speedLineAt(L, x, y);
      if (line) {
        const edit = p.speedEditStart(line.cell.item.id);
        const first = line.cell.item.speed?.points.find((sp) => sp.id === line.ids[0]);
        return edit ? {
          kind: 'sline', item: line.cell.item.id, ids: line.ids, fresh: `sp-${Date.now().toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`,
          edit, x0: x, y0: y, speed0: first?.speed ?? 1, moved: false,
        } : null;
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

  private dragTo(d: Drag, x: number, y: number, shift: boolean): void {
    const p = this.project;
    if (d.kind === 'scrub') { this.scrub(x); return; }
    const up = d.kind === 'spoint' || d.kind === 'sline' ? Math.abs(y - d.y0) : 0;
    if (!d.moved && Math.max(Math.abs(x - d.x0), up) < DRAG_PX) return;
    d.moved = true;
    if (d.kind === 'spoint' || d.kind === 'sline' || d.kind === 'sease') { this.speedDragTo(d, x, y, shift); return; }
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
    } else if (d.kind === 'spoint' || d.kind === 'sline' || d.kind === 'sease') {
      this.dragLabel = '';
      this.dragSpot = null;
      if (d.moved) p.commit();
      else if (d.kind === 'sline' && !cancelled) {
        // a click on the line: its clip is picked and the playhead goes there
        p.sel = { kind: 'item', id: d.item };
        p.seekOut(there);
        p.emit();
      }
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

  // ------------------------------------------------------------ the speed lane

  /** A speed from a drag: normal speed when the mouse is close to its line. */
  private snapSpeed(speed: number): number {
    return Math.abs(this.speedY(speed) - this.speedY(1)) <= SNAP_PX ? 1 : speed;
  }

  /**
   * The demo time a dragged speed point has to be at to sit under movie time `t`. Moving the
   * point changes how long the stretches around it take, so the place under the mouse is found by
   * trying: the point's movie time grows with its demo time between its two neighbours.
   */
  private pointTimeUnder(d: Extract<Drag, { kind: 'spoint' }>, item: MovieItem, speed: number, t: number): number {
    const piece = this.project.pieceOf(item.id);
    const pts = d.edit.line.points;
    const i = pts.findIndex((sp) => sp.id === d.point);
    if (!piece || i < 0) return d.time0;
    const target = t - piece.outStart;
    const lo = Math.max(item.start, i > 0 ? pts[i - 1].time : -Infinity);
    const hi = Math.min(item.end, i + 1 < pts.length ? pts[i + 1].time : Infinity);
    if (!(hi > lo)) return lo;
    const outOf = (time: number): number => {
      const line = cloneSpeedLine(d.edit.line);
      line.points[i].time = time;
      line.points[i].speed = speed;
      return outputLength(line, item.start, time);
    };
    if (outOf(lo) >= target) return lo;
    if (outOf(hi) <= target) return hi;
    let a = lo, b = hi;
    for (let n = 0; n < 30; n++) {
      const mid = (a + b) / 2;
      if (outOf(mid) < target) a = mid; else b = mid;
    }
    return (a + b) / 2;
  }

  private speedDragTo(d: Extract<Drag, { kind: 'spoint' | 'sline' | 'sease' }>, x: number, y: number, shift: boolean): void {
    const p = this.project;
    const item = p.item(d.item);
    if (!item) return;
    if (d.kind === 'sease') {
      const now = item.speed?.points.find((sp) => sp.id === d.point);
      if (!now) return;
      // the handle is drawn HANDLE_GAP away from where its ease ends
      const demo = this.demoAt(d.item, d.side === 'in' ? x + HANDLE_GAP : x - HANDLE_GAP);
      if (demo === null) return;
      const seconds = Math.max(0, d.side === 'in' ? now.time - demo : demo - now.time);
      p.speedEditStep(d.edit, (line) => (setPointEase(line, d.point, d.side, seconds) ? [d.point] : null));
      const set = p.item(d.item)?.speed?.points.find((sp) => sp.id === d.point);
      this.dragLabel = set ? `${(d.side === 'in' ? set.easeIn : set.easeOut).toFixed(2)} s` : '';
      return;
    }
    if (d.kind === 'sline') {
      // the same share faster or slower for the points at both ends
      const base = d.speed0;
      const wanted = this.snapSpeed(roundSpeed(base * (this.speedOfY(y) / this.speedOfY(d.y0))));
      p.speedEditStep(d.edit, (line) => {
        if (!line.points.length) {
          const made = addPoint(line, item.start, wanted);
          made.id = d.fresh;
          return [made.id];
        }
        return scalePoints(line, d.ids, wanted / base) ? d.ids : null;
      });
      this.dragLabel = fmtSpeed(wanted);
      this.dragSpot = { x, y: this.speedY(wanted) };
      this.drawn = '';
      return;
    }
    // a point: up and down is its speed, sideways its time
    const dx = x - d.x0, dy = y - d.y0;
    if (Math.abs(dx) >= AXIS_PX || (!d.freeY && Math.abs(dx) >= Math.abs(dy))) d.freeX = true;
    if (Math.abs(dy) >= AXIS_PX || (!d.freeX && Math.abs(dy) > Math.abs(dx))) d.freeY = true;
    const sideways = shift ? Math.abs(dx) >= Math.abs(dy) : d.freeX;
    const upDown = shift ? !sideways : d.freeY;
    const speed = upDown ? this.snapSpeed(roundSpeed(this.speedOfY(this.speedY(d.speed0) + dy))) : d.speed0;
    const time = sideways ? this.pointTimeUnder(d, item, speed, this.tOf(x - d.grab)) : d.time0;
    const changed = p.speedEditStep(d.edit, (line) => {
      const moved = movePoint(line, d.point, time, item.start, item.end);
      return setPointSpeed(line, d.point, speed) || moved ? [d.point] : null;
    });
    this.dragLabel = fmtSpeed(speed);
    const now = p.item(d.item)?.speed?.points.find((sp) => sp.id === d.point);
    if (changed && sideways && now) p.seekItem(d.item, now.time);
  }

  /** The speed lines of every clip: the line, its points, and the handles of the picked point. */
  private drawSpeed(g: CanvasRenderingContext2D, L: Layout, right: number): void {
    const top = this.laneY('speed');
    const normal = Math.round(this.speedY(1)) + 0.5;
    // normal speed: a dim line across the lane
    g.strokeStyle = C.speedGuide;
    g.beginPath();
    g.moveTo(LABEL_W, normal);
    g.lineTo(right, normal);
    g.stroke();
    const sel = this.project.sel;
    const picked = sel?.kind === 'speed' ? sel.point : null;
    for (const cell of L.cells) {
      const x0 = this.xOf(cell.a), x1 = this.xOf(cell.b);
      if (x1 < LABEL_W || x0 > right) continue;
      const segs = cell.piece.segments;
      const edited = !!cell.item.speed?.points.length;
      if (edited) {
        // the line, with the room between it and normal speed filled in
        g.beginPath();
        g.moveTo(x0, normal);
        for (const s of segs) {
          g.lineTo(this.xOf(cell.a + s.outStart), this.speedY(s.speed));
          g.lineTo(this.xOf(cell.a + s.outEnd), this.speedY(s.speedEnd));
        }
        g.lineTo(x1, normal);
        g.closePath();
        g.fillStyle = C.speedFill;
        g.fill();
      }
      g.beginPath();
      segs.forEach((s, i) => {
        const sx = this.xOf(cell.a + s.outStart), sy = this.speedY(s.speed);
        if (i === 0) g.moveTo(sx, sy); else g.lineTo(sx, sy);
        g.lineTo(this.xOf(cell.a + s.outEnd), this.speedY(s.speedEnd));
      });
      g.strokeStyle = edited ? C.speed : C.tick;
      g.lineWidth = edited ? 1.5 : 1;
      g.stroke();
      g.lineWidth = 1;
      if (!edited) continue;
      // the speed of every flat stretch that has room for it
      g.fillStyle = C.text;
      for (const s of segs) {
        if (s.speed !== s.speedEnd) continue;
        const a = Math.max(LABEL_W, this.xOf(cell.a + s.outStart)), b = Math.min(right, this.xOf(cell.a + s.outEnd));
        const text = fmtSpeed(roundSpeed(s.speed));
        const tw = g.measureText(text).width;
        if (b - a < tw + 10) continue;
        const ly = this.speedY(s.speed);
        g.fillText(text, (a + b) / 2 - tw / 2, ly - top > 14 ? ly - 7 : ly + 8);
      }
      g.strokeStyle = C.track;
      for (const dot of cell.points) {
        const px = Math.round(this.xOf(dot.t)), py = Math.round(this.speedY(dot.speed));
        if (px < LABEL_W - 6 || px > right + 6) continue;
        const on = dot.id === picked;
        const r = on ? 4 : 3;
        g.fillStyle = on ? C.hs : C.line;
        g.fillRect(px - r, py - r, 2 * r, 2 * r);
        g.strokeRect(px - r + 0.5, py - r + 0.5, 2 * r - 1, 2 * r - 1);
      }
    }
    // the handles of the picked point: a round grip on each side that has a neighbour
    const h = this.speedHandles();
    if (h) {
      const px = this.xOf(this.project.outOf(h.item.id, this.project.selectedSpeedPoint()!.point.time));
      for (const hx of [h.in, h.out]) {
        if (hx === null) continue;
        g.strokeStyle = C.hs;
        g.beginPath();
        g.moveTo(px, h.y + 0.5);
        g.lineTo(hx, h.y + 0.5);
        g.stroke();
        g.beginPath();
        g.arc(hx, h.y + 0.5, 3, 0, Math.PI * 2);
        g.fillStyle = C.hs;
        g.fill();
        g.strokeStyle = C.track;
        g.stroke();
      }
    }
  }

  /** What a speed drag is setting, next to the mouse's point. */
  private drawDragLabel(g: CanvasRenderingContext2D, right: number): void {
    const d = this.drag;
    if (!this.dragLabel || !d || (d.kind !== 'spoint' && d.kind !== 'sline' && d.kind !== 'sease') || !d.moved) return;
    const top = this.laneY('speed');
    const at = d.kind === 'sline' ? null : this.project.item(d.item)?.speed?.points.find((sp) => sp.id === d.point);
    const x = at ? this.xOf(this.project.outOf(d.item, at.time)) : this.dragSpot?.x ?? d.x0;
    const y = at ? this.speedY(at.speed) : this.dragSpot?.y ?? d.y0;
    const tw = g.measureText(this.dragLabel).width;
    const bx = clamp(Math.round(x + 9), LABEL_W + 1, right - tw - 7);
    const by = clamp(Math.round(y - 16), top, top + SPEED_H - 13);
    g.fillStyle = C.track;
    g.fillRect(bx, by, Math.ceil(tw) + 6, 13);
    g.fillStyle = C.line;
    g.fillText(this.dragLabel, bx + 3, by + 7);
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
    if (ev.repeat && k.length === 1 && k !== ',' && k !== '.') return 'jkliowqmsfcvgr'.includes(k);
    switch (k) {
      case 'f': p.setFly(!p.fly); return true;
      case 'c': p.addCameraKey(); return true;
      case 'v': if (!p.fly) p.addFovKey(); return true;
      case 'g': p.addFocusKey(); return true;
      case 'r': p.addSpeedPoint(); return true;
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
    const key = [w, dpr, this.version, this.view.a, this.view.b, playhead.toFixed(3), moving ? `${moving.id}:${moving.to}` : '', this.dragLabel].join('|');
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
    for (const lane of LANES) {
      const y = this.laneY(lane);
      g.fillStyle = C.lane;
      g.fillRect(LABEL_W, y, right - LABEL_W, laneHeight(lane));
      g.fillStyle = C.label;
      g.fillText(LANE_LABEL[lane], 4, y + laneHeight(lane) / 2);
    }

    // everything in movie time is cut off at the edges of the plot
    g.save();
    g.beginPath();
    g.rect(LABEL_W, 0, right - LABEL_W, HEIGHT);
    g.clip();
    this.drawClips(g, L, right, moving?.id ?? null);
    this.drawMarks(g, L, right);
    this.drawBars(g, L, right);
    this.drawSpeed(g, L, right);
    this.drawRange(g, right);
    this.drawDragLabel(g, right);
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
