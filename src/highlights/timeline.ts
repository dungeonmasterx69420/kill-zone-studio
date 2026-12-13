// The rough cut timeline under the main view of the Clips screen.
//
// With a clip picked it shows that clip in demo time: its range with a trim handle at each end
// (they can go past the range the clip was found with), the player's kills and the playhead.
// Without one it shows the round being watched, with mark in / mark out and "Add clip".
//
// Mouse: ruler = scrub; track: click = go there, handles = trim; without a clip, drag = mark a
// range. Wheel zooms. Keys: I / O set the start / end at the playhead (a picked clip is trimmed,
// else the range is marked), comma / period one frame back / forward, Escape clears the marks.
import type { StudioApp } from '../app/app.ts';
import { isTyping } from '../app/cameracontrol.ts';
import { el, vgButton } from '../clips/dom.ts';
import { clipLength, isTrimmed, MIN_PIECE, round3 } from './edit.ts';
import type { Project } from './project.ts';
import type { Highlight } from './types.ts';

const LABEL_W = 58;
const PAD_R = 8;
const RULER_H = 16;
const TRACK_Y = 18;
const TRACK_H = 22;
const HEIGHT = TRACK_Y + TRACK_H + 12;
const HANDLE_W = 7;
const DRAG_PX = 4;

const C = {
  bg: 'rgb(62,70,55)', label: 'rgb(160,170,149)', text: 'rgb(216,222,211)', ruler: 'rgb(76,88,68)', tick: 'rgb(127,140,127)',
  track: 'rgb(31,31,31)', piece: 'rgb(122,138,96)', handle: 'rgb(216,222,211)', kill: 'rgb(216,222,211)', hs: 'rgb(255,160,0)',
  playhead: 'rgb(255,96,48)', range: 'rgba(153,204,255,0.18)', rangeEdge: 'rgba(153,204,255,0.9)', auto: 'rgba(255,255,255,0.35)',
  other: 'rgba(149,136,49,0.55)', kept: 'rgba(122,138,96,0.8)',
};

type Drag =
  | { kind: 'scrub' }
  | { kind: 'trim'; edge: 'start' | 'end' }
  | { kind: 'range'; from: number; moved: boolean; x0: number };

export class ClipTimeline {
  readonly el: HTMLElement;
  private app: StudioApp;
  private project: Project;
  private bar: HTMLElement;
  private canvas: HTMLCanvasElement;
  private time: HTMLElement;
  private view = { a: 0, b: 1 };
  /** What the view was fitted to (a clip id, or "round:<n>"); a change fits it again. */
  private fittedTo = '';
  private barKey = '';
  private drawn = '';
  private version = 0;
  private drag: Drag | null = null;

  constructor(app: StudioApp, project: Project) {
    this.app = app;
    this.project = project;
    this.bar = el('div.tl-bar');
    this.time = el('span.tl-time');
    this.canvas = el('canvas.tl-canvas');
    this.el = el('div.tl', null, this.bar, el('div.tl-canvas-host', null, this.canvas));
    new ResizeObserver(() => { this.drawn = ''; this.draw(); }).observe(this.el);
    project.on(() => { this.version++; this.renderBar(); this.draw(); });
    app.on('state', () => { this.renderBar(); this.draw(); });
    app.on('timeline', () => { this.fittedTo = ''; this.version++; });
    app.on('tick', () => { this.updateTime(); this.draw(); });
    this.attachMouse();
    this.attachKeys();
    this.renderBar();
  }

  /** Only the Clips screen shows this timeline. */
  private active(): boolean {
    return this.app.state.screen === 'clips' && this.el.offsetParent !== null;
  }

  // ------------------------------------------------------------ geometry

  private width(): number { return this.canvas.clientWidth || this.el.clientWidth || 600; }

  private xOf(t: number): number {
    const w = this.width() - LABEL_W - PAD_R;
    return LABEL_W + ((t - this.view.a) / Math.max(1e-6, this.view.b - this.view.a)) * w;
  }

  private tOf(x: number): number {
    const w = this.width() - LABEL_W - PAD_R;
    return this.view.a + ((x - LABEL_W) / Math.max(1, w)) * (this.view.b - this.view.a);
  }

  /** Fit the view to the picked clip, or to the round being watched. */
  private fit(): void {
    const tl = this.app.timeline;
    if (!tl) return;
    const h = this.project.selected();
    const min = tl.info.startTime, max = tl.info.endTime;
    if (h) {
      if (this.fittedTo === h.id) return;
      this.fittedTo = h.id;
      const pad = Math.max(1.5, clipLength(h) * 0.12);
      this.view = { a: Math.max(min, h.start - pad), b: Math.min(max, h.end + pad) };
      return;
    }
    const t = this.app.state.time;
    const r = tl.roundAt(t);
    const key = r ? `round:${r.number}` : 'none';
    // keep a zoom the user made while the time stays inside it
    if (this.fittedTo === key && t >= this.view.a && t <= this.view.b) return;
    this.fittedTo = key;
    if (r) {
      const next = tl.rounds.find((x) => x.number === r.number + 1);
      this.view = { a: r.startTime, b: Math.min(max, next ? next.startTime : r.endTime + 6) };
    } else {
      this.view = { a: Math.max(min, t - 30), b: Math.min(max, t + 30) };
    }
    if (this.view.b - this.view.a < 1) this.view.b = this.view.a + 1;
  }

  // ------------------------------------------------------------ toolbar

  private renderBar(): void {
    const app = this.app, p = this.project, h = p.selected();
    const marks = p.marks;
    const key = JSON.stringify([!!app.timeline, app.state.playing, h ? [h.id, h.start, h.end] : null, marks, p.exporting, p.ready]);
    if (key === this.barKey) return;
    this.barKey = key;
    const has = !!app.timeline && !p.exporting;
    const play = vgButton(app.state.playing ? 'Pause' : 'Play', () => app.togglePlay(), { small: true, disabled: !has, title: 'Play or pause (Space)' });
    play.classList.add('tl-play');
    const items: (Node | null)[] = [
      play,
      vgButton('< Frame', () => this.step(-1), { small: true, disabled: !has, title: 'One frame back (comma)' }),
      vgButton('Frame >', () => this.step(1), { small: true, disabled: !has, title: 'One frame forward (period)' }),
      this.time,
      el('span.tl-sep'),
    ];
    if (h) {
      items.push(
        vgButton('Set start', () => this.trimHere('start'), { small: true, disabled: !has, title: 'The clip starts at the playhead (I)' }),
        vgButton('Set end', () => this.trimHere('end'), { small: true, disabled: !has, title: 'The clip ends at the playhead (O)' }),
        vgButton('Reset trim', () => p.resetClip(h), { small: true, disabled: !has || !isTrimmed(h), title: 'Back to the start and end the clip was found with' }),
        el('span.tl-info.vg-label-dim', null, `${h.playerName}: ${clipLength(h).toFixed(1)} s. Drag the handles to set the start and end.`),
      );
    } else {
      const marked = marks.a !== null || marks.b !== null;
      const text = marked ? `${marks.a !== null ? this.clock(marks.a) : '...'} to ${marks.b !== null ? this.clock(marks.b) : '...'}` : '';
      const ok = marks.a !== null && marks.b !== null && Math.abs(marks.b - marks.a) >= MIN_PIECE;
      const tl = app.timeline;
      const who = tl && app.state.watched ? tl.nameAt(app.state.watched, app.state.time) : '';
      items.push(
        vgButton('Mark in', () => this.mark('a'), { small: true, disabled: !has, title: 'Start of a new clip (I)' }),
        vgButton('Mark out', () => this.mark('b'), { small: true, disabled: !has, title: 'End of a new clip (O)' }),
        vgButton('Add clip', () => {
          if (marks.a !== null && marks.b !== null) p.addManual(marks.a, marks.b);
        }, { small: true, isDefault: ok, disabled: !has || !ok || !p.ready, title: 'Add the marked part as a clip of the watched player' }),
        marked ? vgButton('Clear marks', () => { p.marks = { a: null, b: null }; p.emit(); }, { small: true }) : null,
        el('span.tl-info.vg-label-dim', null, marked ? `Marked ${text}${who ? `, ${who}` : ''}` : has ? 'Mark a part of the demo to add your own clip.' : ''),
      );
    }
    this.bar.replaceChildren(...items.filter((x): x is Node => !!x));
    this.updateTime();
  }

  /** "1:23.4" from the start of the clip (or the round without one). */
  private clock(t: number): string {
    const s = t - this.origin();
    const sign = s < 0 ? '-' : '';
    const a = Math.abs(s);
    return `${sign}${Math.floor(a / 60)}:${(a % 60).toFixed(1).padStart(4, '0')}`;
  }

  private origin(): number {
    const h = this.project.selected();
    if (h) return h.start;
    const r = this.app.timeline?.roundAt(this.app.state.time);
    return r ? r.freezeEndTime : this.view.a;
  }

  private updateTime(): void {
    if (!this.active()) return;
    const app = this.app;
    const src = this.project.previewing();
    let text = '';
    if (src) text = `${fmt(app.frameTime)} / ${fmt(src.duration)}`;
    else if (app.timeline) text = this.clock(app.state.time);
    if (this.time.textContent !== text) this.time.textContent = text;
  }

  // ------------------------------------------------------------ actions

  private step(dir: number): void {
    const app = this.app;
    app.pause();
    if (this.project.previewing()) app.seek(app.frameTime + dir / (this.project.output.fps || 60));
    else app.seek(app.state.time + dir / 60);
  }

  private mark(which: 'a' | 'b'): void {
    const p = this.project;
    const t = round3(p.demoTime());
    p.marks = { ...p.marks, [which]: t };
    const { a, b } = p.marks;
    if (a !== null && b !== null && b < a) p.marks = { a: b, b: a };
    p.emit();
  }

  /** The picked clip starts or ends at the playhead. */
  private trimHere(edge: 'start' | 'end'): void {
    const p = this.project, h = p.selected();
    if (!h) return;
    const t = p.demoTime();
    if (edge === 'start') p.trimClip(h, Math.min(t, h.end - MIN_PIECE), h.end);
    else p.trimClip(h, h.start, Math.max(t, h.start + MIN_PIECE));
    p.commit();
  }

  // ------------------------------------------------------------ mouse

  private attachMouse(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !this.app.timeline || this.project.exporting) return;
      const { x, y } = this.pos(ev);
      if (x < LABEL_W - 2) return;
      const d = this.hit(x, y);
      this.drag = d;
      c.setPointerCapture(ev.pointerId);
      if (d.kind === 'scrub') this.project.seekDemo(this.tOf(x));
      ev.preventDefault();
    });
    c.addEventListener('pointermove', (ev) => {
      const { x, y } = this.pos(ev);
      if (!this.drag) { c.style.cursor = this.cursorAt(x, y); return; }
      this.dragTo(this.drag, x);
    });
    const end = (ev: PointerEvent) => {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      try { c.releasePointerCapture(ev.pointerId); } catch { /* already released */ }
      this.dragEnd(d, this.pos(ev).x);
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (ev) => {
      if (!this.app.timeline) return;
      ev.preventDefault();
      const { x } = this.pos(ev);
      const t = this.tOf(Math.max(LABEL_W, x));
      const k = ev.deltaY > 0 ? 1.2 : 1 / 1.2;
      const tl = this.app.timeline;
      const span = Math.min(tl.info.endTime - tl.info.startTime, Math.max(1, (this.view.b - this.view.a) * k));
      let a = t - (t - this.view.a) * (span / (this.view.b - this.view.a));
      a = Math.max(tl.info.startTime, Math.min(a, tl.info.endTime - span));
      this.view = { a, b: a + span };
      this.drawn = '';
      this.draw();
    }, { passive: false });
  }

  private pos(ev: MouseEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  /** The trim handle of the picked clip under x, if any. */
  private handleAt(h: Highlight, x: number, y: number): 'start' | 'end' | null {
    if (y < TRACK_Y || y > TRACK_Y + TRACK_H) return null;
    const ds = Math.abs(x - this.xOf(h.start)), de = Math.abs(x - this.xOf(h.end));
    if (ds <= HANDLE_W && ds <= de) return 'start';
    return de <= HANDLE_W ? 'end' : null;
  }

  private cursorAt(x: number, y: number): string {
    if (x < LABEL_W || !this.app.timeline) return 'default';
    if (y < RULER_H) return 'ew-resize';
    const h = this.project.selected();
    return h && this.handleAt(h, x, y) ? 'col-resize' : 'default';
  }

  private hit(x: number, y: number): Drag {
    const h = this.project.selected();
    if (y < RULER_H) return { kind: 'scrub' };
    if (h) {
      const edge = this.handleAt(h, x, y);
      return edge ? { kind: 'trim', edge } : { kind: 'scrub' };
    }
    // without a clip: the track marks a range, a click goes there
    return { kind: 'range', from: this.tOf(x), moved: false, x0: x };
  }

  private dragTo(d: Drag, x: number): void {
    const p = this.project, h = p.selected();
    const t = this.tOf(x);
    const { min, max } = p.limits();
    if (d.kind === 'scrub') { p.seekDemo(Math.min(max, Math.max(min, t))); return; }
    if (d.kind === 'trim' && h) {
      // the view grows when a handle is pulled to its edge
      const span = this.view.b - this.view.a;
      if (t < this.view.a + span * 0.03) this.view = { a: Math.max(min, this.view.a - span * 0.05), b: this.view.b };
      if (t > this.view.b - span * 0.03) this.view = { a: this.view.a, b: Math.min(max, this.view.b + span * 0.05) };
      if (d.edge === 'start') p.trimClip(h, Math.min(t, h.end - MIN_PIECE), h.end);
      else p.trimClip(h, h.start, Math.max(t, h.start + MIN_PIECE));
      p.seekDemo(d.edge === 'start' ? h.start : h.end - 0.02);
      return;
    }
    if (d.kind === 'range') {
      if (!d.moved && Math.abs(x - d.x0) < DRAG_PX) return;
      d.moved = true;
      const a = Math.min(d.from, t), b = Math.max(d.from, t);
      p.marks = { a: Math.max(min, round3(a)), b: Math.min(max, round3(b)) };
      p.emit();
    }
  }

  private dragEnd(d: Drag, x: number): void {
    const p = this.project;
    if (d.kind === 'range' && !d.moved) p.seekDemo(this.tOf(x));
    if (d.kind === 'trim') p.commit();
    this.drawn = '';
    this.draw();
  }

  // ------------------------------------------------------------ keys

  private attachKeys(): void {
    window.addEventListener('keydown', (ev) => {
      if (!this.active() || isTyping(ev) || ev.ctrlKey || ev.altKey || ev.metaKey) return;
      if (document.querySelector('.vg-modal-layer')) return;
      const p = this.project;
      if (!this.app.timeline || p.exporting) return;
      const k = ev.key.toLowerCase();
      const picked = !!p.selected();
      let handled = true;
      if (k === 'i') { if (picked) this.trimHere('start'); else this.mark('a'); }
      else if (k === 'o') { if (picked) this.trimHere('end'); else this.mark('b'); }
      else if (k === ',') this.step(-1);
      else if (k === '.') this.step(1);
      else if (k === 'escape' && (p.marks.a !== null || p.marks.b !== null)) {
        p.marks = { a: null, b: null };
        p.emit();
      } else handled = false;
      if (handled) ev.preventDefault();
    });
  }

  // ------------------------------------------------------------ drawing

  draw(): void {
    if (!this.active()) return;
    const c = this.canvas;
    const w = this.width();
    const dpr = window.devicePixelRatio || 1;
    if (!this.drag) this.fit();
    const playhead = this.app.timeline ? this.project.demoTime() : 0;
    const key = `${w}|${dpr}|${this.version}|${this.view.a}|${this.view.b}|${playhead.toFixed(3)}|${this.app.state.watched}|${this.app.timeline ? 1 : 0}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const pw = Math.round(w * dpr), ph = Math.round(HEIGHT * dpr);
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; c.style.height = `${HEIGHT}px`; }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, HEIGHT);
    const tl = this.app.timeline;
    if (!tl) return;
    const h = this.project.selected();
    g.font = '10px Verdana, Tahoma, sans-serif';
    g.textBaseline = 'middle';

    this.drawRuler(g, w);
    g.fillStyle = C.track;
    g.fillRect(LABEL_W, TRACK_Y, w - LABEL_W - PAD_R, TRACK_H);
    g.fillStyle = C.label;
    g.fillText(h ? 'Clip' : 'Demo', 4, TRACK_Y + TRACK_H / 2);
    if (h) this.drawClip(g, h, w);
    else { this.drawDemo(g); this.drawMarks(g); }
    // playhead
    const px = this.xOf(playhead);
    if (px >= LABEL_W - 1 && px <= w - PAD_R + 1) {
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

  private drawRuler(g: CanvasRenderingContext2D, w: number): void {
    g.fillStyle = C.ruler;
    g.fillRect(LABEL_W, 0, w - LABEL_W - PAD_R, RULER_H);
    const span = this.view.b - this.view.a;
    const px = (w - LABEL_W - PAD_R) / Math.max(1e-6, span);
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const step = steps.find((s) => s * px >= 60) ?? 600;
    const base = this.origin();
    const first = Math.ceil((this.view.a - base) / step) * step + base;
    g.strokeStyle = C.tick;
    g.fillStyle = C.text;
    g.lineWidth = 1;
    for (let t = first; t <= this.view.b + 1e-9; t += step) {
      const x = Math.round(this.xOf(t)) + 0.5;
      g.beginPath();
      g.moveTo(x, RULER_H - 5);
      g.lineTo(x, RULER_H);
      g.stroke();
      const rel = t - base;
      const label = step < 1 ? `${rel.toFixed(step < 0.5 ? 2 : 1)}s` : clockShort(rel);
      g.fillText(label, x + 3, RULER_H / 2 - 1);
    }
  }

  private drawKill(g: CanvasRenderingContext2D, time: number, headshot: boolean, right: number): void {
    const x = this.xOf(time);
    if (x < LABEL_W || x > right) return;
    g.fillStyle = headshot ? C.hs : C.kill;
    g.beginPath(); g.moveTo(x - 4, TRACK_Y); g.lineTo(x + 4, TRACK_Y); g.lineTo(x, TRACK_Y + 6); g.closePath(); g.fill();
  }

  /** The picked clip: the range it was found with, its range now, kills and the trim handles. */
  private drawClip(g: CanvasRenderingContext2D, h: Highlight, w: number): void {
    const right = w - PAD_R;
    const clipX = (x: number) => Math.min(right, Math.max(LABEL_W, x));
    g.strokeStyle = C.auto;
    g.setLineDash([3, 3]);
    for (const t of [h.autoStart, h.autoEnd]) {
      const x = Math.round(this.xOf(t)) + 0.5;
      if (x < LABEL_W || x > right) continue;
      g.beginPath(); g.moveTo(x, TRACK_Y - 2); g.lineTo(x, TRACK_Y + TRACK_H + 2); g.stroke();
    }
    g.setLineDash([]);
    const x0 = clipX(this.xOf(h.start)), x1 = clipX(this.xOf(h.end));
    if (x1 - x0 >= 0.5) {
      g.fillStyle = C.piece;
      g.fillRect(x0, TRACK_Y + 1, x1 - x0, TRACK_H - 2);
    }
    for (const k of h.kills) this.drawKill(g, k.time, k.headshot, right);
    for (const [t, dir] of [[h.start, 1], [h.end, -1]] as const) {
      const x = this.xOf(t);
      if (x < LABEL_W - HANDLE_W || x > right + HANDLE_W) continue;
      const hx = dir > 0 ? x : x - HANDLE_W;
      g.fillStyle = C.handle;
      g.fillRect(hx, TRACK_Y, HANDLE_W, TRACK_H);
      g.fillStyle = C.track;
      for (const gy of [TRACK_Y + 7, TRACK_Y + 11, TRACK_Y + 15]) g.fillRect(hx + 2, gy, HANDLE_W - 4, 1);
    }
  }

  /** Without a clip: the watched player's kills and the clips in view (the kept ones stronger). */
  private drawDemo(g: CanvasRenderingContext2D): void {
    const tl = this.app.timeline!;
    const p = this.project;
    const right = this.width() - PAD_R;
    const slot = p.player();
    for (const h of p.all()) {
      if (h.end < this.view.a || h.start > this.view.b || p.isDiscarded(h.id)) continue;
      if (slot !== null && h.slot !== slot) continue;
      const x0 = Math.max(LABEL_W, this.xOf(h.start)), x1 = Math.min(right, this.xOf(h.end));
      g.fillStyle = p.kept(h.id) ? C.kept : C.other;
      g.fillRect(x0, TRACK_Y + 8, Math.max(1, x1 - x0), TRACK_H - 10);
    }
    const watched = this.app.state.watched;
    for (const k of tl.kills) {
      if (k.killer !== watched || k.victim === watched || k.time < this.view.a || k.time > this.view.b) continue;
      this.drawKill(g, k.time, k.headshot, right);
    }
  }

  private drawMarks(g: CanvasRenderingContext2D): void {
    const { a, b } = this.project.marks;
    const right = this.width() - PAD_R;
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
      g.fillText(label, label === 'In' ? x + 3 : x - 22, TRACK_Y + TRACK_H + 6);
    }
  }
}

function fmt(s: number): string {
  const a = Math.max(0, s);
  return `${Math.floor(a / 60)}:${(a % 60).toFixed(1).padStart(4, '0')}`;
}

function clockShort(s: number): string {
  const sign = s < -1e-6 ? '-' : '';
  const a = Math.round(Math.abs(s));
  return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}
