// The editor timeline under the main view.
//
// With a highlight selected it shows that highlight in demo time: its pieces (deleted ones
// hatched), cuts, trim handles at both ends (they can go past the detected range), the player's
// kills, one lane per effect type with the effects as bars (drag to move, drag an edge to resize),
// the range picked for new effects and the playhead. Without one it shows the round being watched,
// with mark in / mark out and "Add highlight".
//
// Mouse: ruler = scrub; track: click = pick a piece and go there, drag = pick a range, handles =
// trim, a cut line = pick it (double-click removes it); effect lanes: drag a bar or its edges,
// drag on empty lane = pick a range. Wheel zooms. Keys: S split, Delete removes what is picked,
// I / O mark in / out, comma / period one frame back / forward, Escape clears the picks.
import type { StudioApp } from '../app/app.ts';
import { isTyping } from '../app/cameracontrol.ts';
import { el, vgButton } from '../clips/dom.ts';
import {
  deletePiece, EFFECT_LABEL, EFFECT_ORDER, keptLength, MIN_PIECE, moveEffect, pieceAt, pieces, removeCut, removeEffect, resizeEffect,
  restorePiece, splitAt, trimTo,
} from './edit.ts';
import type { HighlightEditor } from './editor.ts';
import type { EffectType, Highlight, HighlightEffect } from './types.ts';

const LABEL_W = 58;
const PAD_R = 8;
const RULER_H = 16;
const TRACK_Y = 18;
const TRACK_H = 22;
const LANES_Y = TRACK_Y + TRACK_H + 5;
const LANE_H = 11;
const LANE_GAP = 2;
const HEIGHT = LANES_Y + EFFECT_ORDER.length * (LANE_H + LANE_GAP) + 2;
const HANDLE_W = 7;
const DRAG_PX = 4;

const C = {
  bg: 'rgb(62,70,55)', label: 'rgb(160,170,149)', text: 'rgb(216,222,211)', ruler: 'rgb(76,88,68)', tick: 'rgb(127,140,127)',
  track: 'rgb(31,31,31)', lane: 'rgb(48,55,42)', piece: 'rgb(122,138,96)', pieceSel: 'rgb(170,186,130)', removed: 'rgb(70,70,70)',
  handle: 'rgb(216,222,211)', cut: 'rgb(255,255,255)', cutSel: 'rgb(255,160,0)', kill: 'rgb(216,222,211)', hs: 'rgb(255,160,0)',
  playhead: 'rgb(255,96,48)', range: 'rgba(153,204,255,0.18)', rangeEdge: 'rgba(153,204,255,0.9)', auto: 'rgba(255,255,255,0.35)',
  other: 'rgba(149,136,49,0.55)',
};

const EFFECT_COLOR: Record<EffectType, string> = {
  xray: 'rgb(84,150,200)',
  zoom: 'rgb(190,140,60)',
  speed: 'rgb(150,110,190)',
  hud: 'rgb(110,160,110)',
  camera: 'rgb(190,90,90)',
};

type Drag =
  | { kind: 'scrub' }
  | { kind: 'trim'; edge: 'start' | 'end' }
  | { kind: 'range'; from: number; moved: boolean; x0: number; piece: number | null }
  | { kind: 'effect'; id: string; mode: 'move' | 'start' | 'end'; grab: number; x0: number; moved: boolean };

export class EditorTimeline {
  readonly el: HTMLElement;
  private app: StudioApp;
  private ed: HighlightEditor;
  private bar: HTMLElement;
  private canvas: HTMLCanvasElement;
  private time: HTMLElement;
  private view = { a: 0, b: 1 };
  /** What the view was fitted to (a highlight id, or "round:<n>"); a change fits it again. */
  private fittedTo = '';
  private barKey = '';
  private drawn = '';
  private version = 0;
  private drag: Drag | null = null;

  constructor(app: StudioApp, ed: HighlightEditor) {
    this.app = app;
    this.ed = ed;
    this.bar = el('div.tl-bar');
    this.time = el('span.tl-time');
    this.canvas = el('canvas.tl-canvas');
    this.el = el('div.tl', null, this.bar, el('div.tl-canvas-host', null, this.canvas));
    new ResizeObserver(() => { this.drawn = ''; this.draw(); }).observe(this.el);
    ed.on(() => { this.version++; this.renderBar(); this.draw(); });
    app.on('state', () => { this.renderBar(); this.draw(); });
    app.on('timeline', () => { this.fittedTo = ''; this.version++; });
    app.on('tick', () => { this.updateTime(); this.draw(); });
    this.attachMouse();
    this.attachKeys();
    this.renderBar();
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

  private laneY(type: EffectType): number {
    return LANES_Y + EFFECT_ORDER.indexOf(type) * (LANE_H + LANE_GAP);
  }

  /** Fit the view to the selected highlight, or to the round being watched. */
  private fit(): void {
    const tl = this.app.timeline;
    if (!tl) return;
    const h = this.ed.selected();
    const min = tl.info.startTime, max = tl.info.endTime;
    if (h) {
      if (this.fittedTo === h.id) return;
      this.fittedTo = h.id;
      const len = h.end - h.start;
      const pad = Math.max(1.5, len * 0.12);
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
    const app = this.app, ed = this.ed, h = ed.selected();
    const sel = ed.sel;
    const range = ed.range;
    const pieceSel = h && sel?.kind === 'piece' ? pieces(h)[sel.index] ?? null : null;
    const key = JSON.stringify([!!app.timeline, app.state.playing, h?.id ?? null, sel, range, h ? [h.cuts, h.removed] : null, ed.exporting, ed.ready]);
    if (key === this.barKey) return;
    this.barKey = key;
    const has = !!app.timeline && !ed.exporting;
    const play = vgButton(app.state.playing ? 'Pause' : 'Play', () => app.togglePlay(), { small: true, disabled: !has, title: 'Play or pause (Space)' });
    play.classList.add('tl-play');
    const items: (Node | null)[] = [
      play,
      vgButton('< Frame', () => this.step(-1), { small: true, disabled: !has, title: 'One frame back (comma)' }),
      vgButton('Frame >', () => this.step(1), { small: true, disabled: !has, title: 'One frame forward (period)' }),
      this.time,
      el('span.tl-sep'),
    ];
    const rangeText = range.a !== null || range.b !== null
      ? `${range.a !== null ? this.clock(range.a) : '...'} to ${range.b !== null ? this.clock(range.b) : '...'}`
      : '';
    if (h) {
      let del: HTMLButtonElement;
      if (sel?.kind === 'cut') del = vgButton('Remove cut', () => this.deleteSelection(), { small: true, disabled: !has, title: 'Join the two pieces again (Delete)' });
      else if (pieceSel?.removed) del = vgButton('Restore piece', () => this.deleteSelection(), { small: true, disabled: !has, title: 'Bring the deleted piece back (Delete)' });
      else if (sel?.kind === 'effect') del = vgButton('Remove effect', () => this.deleteSelection(), { small: true, disabled: !has, title: 'Take the picked effect off (Delete)' });
      else del = vgButton('Delete piece', () => this.deleteSelection(), {
        small: true, disabled: !has || !pieceSel || pieces(h).filter((p) => !p.removed).length < 2,
        title: 'Delete the picked piece between two cuts (Delete). Click a piece on the timeline first.',
      });
      items.push(
        vgButton('Split', () => this.split(), { small: true, disabled: !has, title: 'Cut the highlight at the playhead (S)' }),
        del,
        el('span.tl-sep'),
        vgButton('Mark in', () => this.mark('a'), { small: true, disabled: !has, title: 'Start of the range for new effects (I)' }),
        vgButton('Mark out', () => this.mark('b'), { small: true, disabled: !has, title: 'End of the range for new effects (O)' }),
        rangeText ? vgButton('Clear range', () => { ed.range = { a: null, b: null }; ed.emit(); }, { small: true, title: 'New effects cover the whole clip again (Escape)' }) : null,
        el('span.tl-info.vg-label-dim', null, rangeText ? `Range ${rangeText}` : `${h.playerName}: ${keptLength(h).toFixed(1)} s`),
      );
    } else {
      const ok = range.a !== null && range.b !== null && Math.abs(range.b - range.a) >= MIN_PIECE;
      const tl = app.timeline;
      const who = tl && app.state.watched ? tl.nameAt(app.state.watched, app.state.time) : '';
      items.push(
        vgButton('Mark in', () => this.mark('a'), { small: true, disabled: !has, title: 'Start of a new highlight (I)' }),
        vgButton('Mark out', () => this.mark('b'), { small: true, disabled: !has, title: 'End of a new highlight (O)' }),
        vgButton('Add highlight', () => {
          if (range.a !== null && range.b !== null) ed.addManual(range.a, range.b);
        }, { small: true, isDefault: ok, disabled: !has || !ok || !ed.ready, title: 'Add the marked part as a highlight of the watched player' }),
        rangeText ? vgButton('Clear marks', () => { ed.range = { a: null, b: null }; ed.emit(); }, { small: true }) : null,
        el('span.tl-info.vg-label-dim', null, rangeText ? `Marked ${rangeText}${who ? `, ${who}` : ''}` : has ? 'Mark a part of the demo to add your own highlight.' : ''),
      );
    }
    this.bar.replaceChildren(...items.filter((x): x is Node => !!x));
    this.updateTime();
  }

  /** "1:23.4" from the start of the highlight (or the round in demo mode). */
  private clock(t: number): string {
    const base = this.origin();
    const s = t - base;
    const sign = s < 0 ? '-' : '';
    const a = Math.abs(s);
    return `${sign}${Math.floor(a / 60)}:${(a % 60).toFixed(1).padStart(4, '0')}`;
  }

  private origin(): number {
    const h = this.ed.selected();
    if (h) return h.start;
    const r = this.app.timeline?.roundAt(this.app.state.time);
    return r ? r.freezeEndTime : this.view.a;
  }

  private updateTime(): void {
    const app = this.app;
    const src = this.ed.previewing();
    let text = '';
    if (src) text = `${fmt(app.frameTime)} / ${fmt(src.duration)}`;
    else if (app.timeline) text = this.clock(app.state.time);
    if (this.time.textContent !== text) this.time.textContent = text;
  }

  // ------------------------------------------------------------ actions

  private step(dir: number): void {
    const app = this.app;
    app.pause();
    if (this.ed.previewing()) app.seek(app.frameTime + dir / (this.ed.output.fps || 60));
    else app.seek(app.state.time + dir / 60);
  }

  private split(): void {
    const h = this.ed.selected();
    if (!h) return;
    const t = this.ed.demoTime();
    if (splitAt(h, t)) {
      this.ed.sel = { kind: 'piece', index: pieceAt(h, t + 1e-4) };
      this.ed.changed(h);
    }
  }

  private mark(which: 'a' | 'b'): void {
    const ed = this.ed;
    const t = Math.round(ed.demoTime() * 1000) / 1000;
    ed.range = { ...ed.range, [which]: t };
    const { a, b } = ed.range;
    if (a !== null && b !== null && b < a) ed.range = { a: b, b: a };
    ed.emit();
  }

  private deleteSelection(): void {
    const ed = this.ed, h = ed.selected();
    const sel = ed.sel;
    if (!h || !sel) return;
    let done = false;
    if (sel.kind === 'effect') { done = removeEffect(h, sel.id); ed.sel = null; }
    else if (sel.kind === 'cut') { done = removeCut(h, sel.time); ed.sel = null; }
    else {
      const p = pieces(h)[sel.index];
      done = p ? (p.removed ? restorePiece(h, sel.index) : deletePiece(h, sel.index)) : false;
    }
    if (done) ed.changed(h); else ed.emit();
  }

  // ------------------------------------------------------------ mouse

  private attachMouse(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !this.app.timeline || this.ed.exporting) return;
      const { x, y } = this.pos(ev);
      if (x < LABEL_W - 2) return;
      const d = this.hit(x, y);
      if (!d) return;
      this.drag = d;
      c.setPointerCapture(ev.pointerId);
      if (d.kind === 'scrub') this.ed.seekDemo(this.tOf(x));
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
    c.addEventListener('dblclick', (ev) => {
      const h = this.ed.selected();
      if (!h) return;
      const { x, y } = this.pos(ev);
      if (y < TRACK_Y || y > TRACK_Y + TRACK_H) return;
      const cut = this.cutAt(h, x);
      if (cut !== null && removeCut(h, cut)) { this.ed.sel = null; this.ed.changed(h); }
    });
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

  private cutAt(h: Highlight, x: number): number | null {
    let best: number | null = null, bd = 5;
    for (const c of h.cuts) {
      const d = Math.abs(this.xOf(c) - x);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  private effectAt(h: Highlight, x: number, y: number): { e: HighlightEffect; mode: 'move' | 'start' | 'end' } | null {
    for (let i = h.effects.length - 1; i >= 0; i--) {
      const e = h.effects[i];
      const ly = this.laneY(e.type);
      if (y < ly || y > ly + LANE_H) continue;
      const x0 = this.xOf(e.start), x1 = this.xOf(e.end);
      if (x < x0 - 4 || x > x1 + 4) continue;
      if (Math.abs(x - x0) <= 5) return { e, mode: 'start' };
      if (Math.abs(x - x1) <= 5) return { e, mode: 'end' };
      return { e, mode: 'move' };
    }
    return null;
  }

  private cursorAt(x: number, y: number): string {
    if (x < LABEL_W || !this.app.timeline) return 'default';
    const h = this.ed.selected();
    if (y < RULER_H) return 'ew-resize';
    if (h && y >= TRACK_Y && y <= TRACK_Y + TRACK_H) {
      if (Math.abs(x - this.xOf(h.start)) <= HANDLE_W || Math.abs(x - this.xOf(h.end)) <= HANDLE_W) return 'col-resize';
      if (this.cutAt(h, x) !== null) return 'pointer';
    }
    if (h && y >= LANES_Y) {
      const hit = this.effectAt(h, x, y);
      if (hit) return hit.mode === 'move' ? 'grab' : 'col-resize';
    }
    return 'default';
  }

  private hit(x: number, y: number): Drag | null {
    const ed = this.ed, h = ed.selected();
    const t = this.tOf(x);
    if (y < RULER_H) return { kind: 'scrub' };
    if (h && y >= TRACK_Y && y <= TRACK_Y + TRACK_H) {
      const xs = this.xOf(h.start), xe = this.xOf(h.end);
      if (Math.abs(x - xs) <= HANDLE_W && Math.abs(x - xs) <= Math.abs(x - xe)) return { kind: 'trim', edge: 'start' };
      if (Math.abs(x - xe) <= HANDLE_W) return { kind: 'trim', edge: 'end' };
      const cut = this.cutAt(h, x);
      if (cut !== null) { ed.sel = { kind: 'cut', time: cut }; ed.emit(); return null; }
      const inside = t >= h.start && t <= h.end;
      return { kind: 'range', from: t, moved: false, x0: x, piece: inside ? pieceAt(h, t) : null };
    }
    if (h && y >= LANES_Y) {
      const hit = this.effectAt(h, x, y);
      if (hit) {
        ed.sel = { kind: 'effect', id: hit.e.id };
        ed.emit();
        return { kind: 'effect', id: hit.e.id, mode: hit.mode, grab: t - hit.e.start, x0: x, moved: false };
      }
      return { kind: 'range', from: t, moved: false, x0: x, piece: null };
    }
    // demo mode: the track and the lanes pick a range, a click goes there
    return { kind: 'range', from: t, moved: false, x0: x, piece: null };
  }

  private dragTo(d: Drag, x: number): void {
    const ed = this.ed, h = ed.selected();
    const t = this.tOf(x);
    const { min, max } = ed.limits();
    if (d.kind === 'scrub') { ed.seekDemo(Math.min(max, Math.max(min, t))); return; }
    if (d.kind === 'trim' && h) {
      // the view grows when a handle is pulled to its edge
      const span = this.view.b - this.view.a;
      if (t < this.view.a + span * 0.03) this.view = { a: Math.max(min, this.view.a - span * 0.05), b: this.view.b };
      if (t > this.view.b - span * 0.03) this.view = { a: this.view.a, b: Math.min(max, this.view.b + span * 0.05) };
      if (d.edge === 'start') trimTo(h, Math.min(t, h.end - MIN_PIECE), h.end, min, max);
      else trimTo(h, h.start, Math.max(t, h.start + MIN_PIECE), min, max);
      ed.sel = null;
      ed.changed(h);
      ed.seekDemo(d.edge === 'start' ? h.start : h.end - 0.02);
      return;
    }
    if (d.kind === 'range') {
      if (!d.moved && Math.abs(x - d.x0) < DRAG_PX) return;
      d.moved = true;
      const a = Math.min(d.from, t), b = Math.max(d.from, t);
      ed.range = { a: Math.max(min, round3(a)), b: Math.min(max, round3(b)) };
      ed.emit();
      return;
    }
    if (d.kind === 'effect' && h) {
      if (!d.moved && Math.abs(x - d.x0) < DRAG_PX) return;
      d.moved = true;
      const e = h.effects.find((f) => f.id === d.id);
      if (!e) return;
      const lo = Math.min(h.start, this.view.a), hi = Math.max(h.end, this.view.b);
      if (d.mode === 'move') moveEffect(e, t - d.grab, lo, hi);
      else resizeEffect(e, d.mode, t, lo, hi);
      ed.changed(h);
      ed.seekDemo(d.mode === 'end' ? e.end - 0.02 : e.start);
    }
  }

  private dragEnd(d: Drag, x: number): void {
    const ed = this.ed, h = ed.selected();
    if (d.kind === 'range' && !d.moved) {
      // a click: go there (and pick the piece under it)
      const t = this.tOf(x);
      if (h && d.piece !== null) ed.sel = { kind: 'piece', index: d.piece };
      else if (h) ed.sel = null;
      ed.seekDemo(t);
      ed.emit();
    }
    this.drawn = '';
    this.draw();
  }

  // ------------------------------------------------------------ keys

  private attachKeys(): void {
    window.addEventListener('keydown', (ev) => {
      if (isTyping(ev) || ev.ctrlKey || ev.altKey || ev.metaKey) return;
      if (document.querySelector('.vg-modal-layer')) return;
      if (!this.app.timeline || this.ed.exporting) return;
      const k = ev.key.toLowerCase();
      let handled = true;
      if (k === 's') this.split();
      else if (k === 'delete' || k === 'backspace') this.deleteSelection();
      else if (k === 'i') this.mark('a');
      else if (k === 'o') this.mark('b');
      else if (k === ',') this.step(-1);
      else if (k === '.') this.step(1);
      else if (k === 'escape' && (this.ed.sel || this.ed.range.a !== null || this.ed.range.b !== null || this.ed.pickingZoom)) {
        this.ed.sel = null;
        this.ed.range = { a: null, b: null };
        this.ed.pickingZoom = null;
        this.ed.emit();
      } else handled = false;
      if (handled) ev.preventDefault();
    });
  }

  // ------------------------------------------------------------ drawing

  draw(): void {
    const c = this.canvas;
    const w = this.width();
    const dpr = window.devicePixelRatio || 1;
    if (!this.drag) this.fit();
    const playhead = this.app.timeline ? this.ed.demoTime() : 0;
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
    const h = this.ed.selected();
    g.font = '10px Verdana, Tahoma, sans-serif';
    g.textBaseline = 'middle';

    this.drawRuler(g, w);
    // track background
    g.fillStyle = C.track;
    g.fillRect(LABEL_W, TRACK_Y, w - LABEL_W - PAD_R, TRACK_H);
    g.fillStyle = C.label;
    g.fillText(h ? 'Clip' : 'Demo', 4, TRACK_Y + TRACK_H / 2);
    if (h) this.drawHighlight(g, h, w);
    else this.drawDemo(g);
    this.drawRange(g);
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
      const label = step < 1 ? `${rel.toFixed(step < 0.5 ? 2 : 1)}s` : this.clockShort(rel);
      g.fillText(label, x + 3, RULER_H / 2 - 1);
    }
  }

  private clockShort(s: number): string {
    const sign = s < -1e-6 ? '-' : '';
    const a = Math.round(Math.abs(s));
    return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
  }

  private drawHighlight(g: CanvasRenderingContext2D, h: Highlight, w: number): void {
    const sel = this.ed.sel;
    const right = w - PAD_R;
    const clipX = (x: number) => Math.min(right, Math.max(LABEL_W, x));
    // detected range
    g.strokeStyle = C.auto;
    g.setLineDash([3, 3]);
    for (const t of [h.autoStart, h.autoEnd]) {
      const x = Math.round(this.xOf(t)) + 0.5;
      if (x < LABEL_W || x > right) continue;
      g.beginPath(); g.moveTo(x, TRACK_Y - 2); g.lineTo(x, TRACK_Y + TRACK_H + 2); g.stroke();
    }
    g.setLineDash([]);
    // pieces
    pieces(h).forEach((p, i) => {
      const x0 = clipX(this.xOf(p.start)), x1 = clipX(this.xOf(p.end));
      if (x1 - x0 < 0.5) return;
      const picked = sel?.kind === 'piece' && sel.index === i;
      if (p.removed) {
        g.fillStyle = C.removed;
        g.fillRect(x0, TRACK_Y + 3, x1 - x0, TRACK_H - 6);
        g.save();
        g.beginPath(); g.rect(x0, TRACK_Y + 3, x1 - x0, TRACK_H - 6); g.clip();
        g.strokeStyle = 'rgba(0,0,0,0.5)';
        for (let x = x0 - TRACK_H; x < x1; x += 6) { g.beginPath(); g.moveTo(x, TRACK_Y + TRACK_H); g.lineTo(x + TRACK_H, TRACK_Y); g.stroke(); }
        g.restore();
      } else {
        g.fillStyle = picked ? C.pieceSel : C.piece;
        g.fillRect(x0, TRACK_Y + 1, x1 - x0, TRACK_H - 2);
      }
      if (picked) {
        g.strokeStyle = C.cut;
        g.strokeRect(x0 + 0.5, TRACK_Y + 0.5, x1 - x0 - 1, TRACK_H - 1);
      }
    });
    // kills
    for (const k of h.kills) {
      const x = this.xOf(k.time);
      if (x < LABEL_W || x > right) continue;
      g.fillStyle = k.headshot ? C.hs : C.kill;
      g.beginPath(); g.moveTo(x - 4, TRACK_Y); g.lineTo(x + 4, TRACK_Y); g.lineTo(x, TRACK_Y + 6); g.closePath(); g.fill();
    }
    // cuts
    for (const ct of h.cuts) {
      const x = Math.round(this.xOf(ct)) + 0.5;
      if (x < LABEL_W || x > right) continue;
      g.strokeStyle = sel?.kind === 'cut' && Math.abs(sel.time - ct) < 1e-6 ? C.cutSel : C.cut;
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, TRACK_Y - 1); g.lineTo(x, TRACK_Y + TRACK_H + 1); g.stroke();
      g.lineWidth = 1;
    }
    // trim handles
    for (const [t, dir] of [[h.start, 1], [h.end, -1]] as const) {
      const x = this.xOf(t);
      if (x < LABEL_W - HANDLE_W || x > right + HANDLE_W) continue;
      const hx = dir > 0 ? x : x - HANDLE_W;
      g.fillStyle = C.handle;
      g.fillRect(hx, TRACK_Y, HANDLE_W, TRACK_H);
      g.fillStyle = C.track;
      for (const gy of [TRACK_Y + 7, TRACK_Y + 11, TRACK_Y + 15]) g.fillRect(hx + 2, gy, HANDLE_W - 4, 1);
    }
    // effect lanes
    for (const type of EFFECT_ORDER) {
      const y = this.laneY(type);
      g.fillStyle = C.lane;
      g.fillRect(LABEL_W, y, w - LABEL_W - PAD_R, LANE_H);
      g.fillStyle = C.label;
      g.fillText(EFFECT_LABEL[type], 4, y + LANE_H / 2);
    }
    for (const e of h.effects) {
      const y = this.laneY(e.type);
      const x0 = clipX(this.xOf(e.start)), x1 = clipX(this.xOf(e.end));
      if (x1 - x0 < 1) continue;
      const picked = sel?.kind === 'effect' && sel.id === e.id;
      g.fillStyle = EFFECT_COLOR[e.type];
      g.globalAlpha = picked ? 1 : 0.8;
      g.fillRect(x0, y, x1 - x0, LANE_H);
      g.globalAlpha = 1;
      if (picked) { g.strokeStyle = C.cut; g.strokeRect(x0 + 0.5, y + 0.5, x1 - x0 - 1, LANE_H - 1); }
      // edges to grab
      g.fillStyle = 'rgba(255,255,255,0.6)';
      g.fillRect(x0, y, 2, LANE_H);
      g.fillRect(x1 - 2, y, 2, LANE_H);
      if (x1 - x0 > 40) {
        g.save();
        g.beginPath(); g.rect(x0 + 3, y, x1 - x0 - 6, LANE_H); g.clip();
        g.fillStyle = 'rgb(255,255,255)';
        g.fillText(EFFECT_LABEL[e.type], x0 + 4, y + LANE_H / 2 + 0.5);
        g.restore();
      }
    }
  }

  /** Demo mode: the watched player's kills, the highlights in view and the marks. */
  private drawDemo(g: CanvasRenderingContext2D): void {
    const tl = this.app.timeline!;
    const right = this.width() - PAD_R;
    // highlights in view
    const slot = this.ed.player();
    for (const h of this.ed.all()) {
      if (h.end < this.view.a || h.start > this.view.b) continue;
      if (slot !== null && h.slot !== slot) continue;
      const x0 = Math.max(LABEL_W, this.xOf(h.start)), x1 = Math.min(right, this.xOf(h.end));
      g.fillStyle = C.other;
      g.fillRect(x0, TRACK_Y + 8, Math.max(1, x1 - x0), TRACK_H - 10);
    }
    const watched = this.app.state.watched;
    for (const k of tl.kills) {
      if (k.killer !== watched || k.victim === watched || k.time < this.view.a || k.time > this.view.b) continue;
      const x = this.xOf(k.time);
      g.fillStyle = k.headshot ? C.hs : C.kill;
      g.beginPath(); g.moveTo(x - 4, TRACK_Y); g.lineTo(x + 4, TRACK_Y); g.lineTo(x, TRACK_Y + 6); g.closePath(); g.fill();
    }
    g.fillStyle = C.label;
    g.fillText('Lanes show effects once a highlight is picked.', LABEL_W + 6, LANES_Y + 12);
  }

  private drawRange(g: CanvasRenderingContext2D): void {
    const { a, b } = this.ed.range;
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
      g.fillText(label, label === 'In' ? x + 3 : x - 22, TRACK_Y + TRACK_H + 2);
    }
  }
}

function fmt(s: number): string {
  const a = Math.max(0, s);
  return `${Math.floor(a / 60)}:${(a % 60).toFixed(1).padStart(4, '0')}`;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
