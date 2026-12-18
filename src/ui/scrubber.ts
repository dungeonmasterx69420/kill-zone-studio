// Time slider drawn like vgui2's Slider (dark track, tick marks, raised knob) with the watched
// player's kills above the track and round starts below it; on the Trainer screen its findings on
// the track. Drag to seek.
import type { StudioApp } from '../app/app.ts';
import { formatDuration, h } from './dom.ts';
import { roundName } from './roundslist.ts';

const PAD = 7;
const C = {
  bg: 'rgb(76,88,68)', track: 'rgb(31,31,31)', bright: 'rgb(136,145,128)', dark: 'rgb(40,46,34)',
  tick: 'rgb(127,140,127)', tickDim: 'rgb(98,110,90)', kill: 'rgb(216,222,211)', hs: 'rgb(255,160,0)',
  t: 'rgba(255,64,64,0.55)', ct: 'rgba(153,204,255,0.55)', found: 'rgb(255,160,0)', foundDim: 'rgba(255,160,0,0.6)',
};

export class Scrubber {
  readonly el: HTMLElement;
  private app: StudioApp;
  private canvas: HTMLCanvasElement;
  private drawn = '';
  private dragging = false;
  private wasPlaying = false;

  constructor(app: StudioApp) {
    this.app = app;
    this.canvas = h('canvas.scrubber-canvas');
    this.el = h('div.scrubber', null, this.canvas);
    new ResizeObserver(() => { this.drawn = ''; this.draw(); }).observe(this.el);
    app.on('tick', () => this.draw());
    app.on('timeline', () => { this.drawn = ''; });
    app.on('state', () => { this.drawn = ''; });
    this.attach();
  }

  private range(): [number, number] | null {
    const app = this.app;
    if (app.frameSource) return [0, Math.max(0.001, app.frameSource.duration)];
    const tl = app.timeline;
    if (!tl) return null;
    return [tl.info.startTime, Math.max(tl.info.startTime + 0.001, tl.info.endTime)];
  }

  private now(): number {
    return this.app.frameSource ? this.app.frameTime : this.app.state.time;
  }

  private xOf(t: number, w: number, r: [number, number]): number {
    return PAD + ((t - r[0]) / (r[1] - r[0])) * (w - 2 * PAD);
  }

  private tOf(x: number, w: number, r: [number, number]): number {
    return r[0] + Math.min(1, Math.max(0, (x - PAD) / (w - 2 * PAD))) * (r[1] - r[0]);
  }

  private draw(): void {
    const cw = this.el.clientWidth, ch = this.el.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const r = this.range();
    const marks = this.app.state.screen === 'trainer' ? this.app.findingMarks : null;
    const key = `${cw}x${ch}@${dpr}|${r?.join(',')}|${this.now().toFixed(3)}|${this.app.state.watched}|${marks ? this.app.findingMarksVersion : ''}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.canvas;
    if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
      c.width = Math.round(cw * dpr);
      c.height = Math.round(ch * dpr);
      c.style.width = `${cw}px`;
      c.style.height = `${ch}px`;
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, cw, ch);
    const ty = Math.round(ch / 2) - 2;
    // track (sunken)
    g.fillStyle = C.track;
    g.fillRect(PAD, ty, cw - 2 * PAD, 4);
    g.fillStyle = C.dark;
    g.fillRect(PAD - 1, ty - 1, cw - 2 * PAD + 2, 1);
    g.fillRect(PAD - 1, ty - 1, 1, 6);
    g.fillStyle = C.bright;
    g.fillRect(PAD - 1, ty + 4, cw - 2 * PAD + 2, 1);
    g.fillRect(cw - PAD, ty - 1, 1, 6);
    if (!r) return;

    const app = this.app, st = app.stats;
    if (!app.frameSource && st) {
      // rounds: start ticks below the track, winner colour as a thin line
      st.rounds.forEach((round, i) => {
        const x0 = Math.round(this.xOf(round.startTime, cw, r));
        const next = st.rounds[i + 1];
        const x1 = Math.round(this.xOf(next ? next.startTime : round.endTime, cw, r));
        g.fillStyle = round.warmup ? C.tickDim : C.tick;
        g.fillRect(x0, ty + 6, 1, 6);
        if (round.winner === 'T' || round.winner === 'CT') {
          g.fillStyle = round.winner === 'T' ? C.t : C.ct;
          g.fillRect(x0 + 1, ty + 9, Math.max(0, x1 - x0 - 1), 2);
        }
      });
      // the watched player's kills above the track
      if (app.state.watched) {
        for (const k of st.killsOf(app.state.watched)) {
          const x = Math.round(this.xOf(k.time, cw, r));
          g.fillStyle = k.headshot ? C.hs : C.kill;
          g.fillRect(x - 1, ty - 8, 2, 5);
        }
      }
      // the Trainer's findings, on the track
      if (marks) {
        for (const m of marks) {
          const x = Math.round(this.xOf(m.time, cw, r));
          g.fillStyle = m.severity === 'high' ? C.found : m.severity === 'medium' ? C.foundDim : C.tickDim;
          g.fillRect(x - 1, ty, 3, 4);
        }
      }
    }
    // knob (raised)
    const x = Math.round(this.xOf(this.now(), cw, r));
    const kx = x - 4, ky = ty - 8, kw = 9, kh = 20;
    g.fillStyle = C.bg;
    g.fillRect(kx, ky, kw, kh);
    g.fillStyle = C.bright;
    g.fillRect(kx, ky, kw - 1, 1);
    g.fillRect(kx, ky, 1, kh - 1);
    g.fillStyle = C.dark;
    g.fillRect(kx, ky + kh - 1, kw, 1);
    g.fillRect(kx + kw - 1, ky, 1, kh);
  }

  private attach(): void {
    const c = this.canvas;
    const seekAt = (ev: PointerEvent) => {
      const r = this.range();
      if (!r) return;
      const rect = c.getBoundingClientRect();
      this.app.seek(this.tOf(ev.clientX - rect.left, rect.width, r));
    };
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !this.range()) return;
      this.dragging = true;
      this.wasPlaying = this.app.state.playing;
      if (this.wasPlaying) this.app.pause();
      c.setPointerCapture(ev.pointerId);
      seekAt(ev);
    });
    c.addEventListener('pointermove', (ev) => {
      if (this.dragging) { seekAt(ev); return; }
      const r = this.range();
      if (!r) { c.title = ''; return; }
      const rect = c.getBoundingClientRect();
      const t = this.tOf(ev.clientX - rect.left, rect.width, r);
      let tip = formatDuration(t - r[0]);
      const round = this.app.frameSource ? null : this.app.stats?.roundAt(t);
      if (round) tip += `  round ${roundName(round)}`;
      c.title = tip;
    });
    const end = (ev: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      if (c.hasPointerCapture(ev.pointerId)) c.releasePointerCapture(ev.pointerId);
      if (this.wasPlaying) this.app.play();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }
}
