// The 3D view: viewer canvas + HUD overlay canvas, letterboxed to 16:9 or 4:3 inside the area
// (on the Export screen: to the shape of the video that will be made, StudioApp.viewShape),
// plus the notes that belong to the view (module errors, "not in this demo right now").
import type { StudioApp, ViewSurface } from '../app/app.ts';
import { h, setText, toggleClass } from './dom.ts';
import { absentReason } from './players.ts';
import { button } from './widgets.ts';

export type Aspect = '16:9' | '4:3';

export class ViewArea implements ViewSurface {
  readonly el: HTMLElement;
  readonly stage: HTMLElement;
  readonly overlay: HTMLCanvasElement;
  private app: StudioApp;
  private notes: HTMLElement;
  private presence: HTMLElement;
  private center: HTMLElement;
  /** Shown in the top bar whenever the view is not the demo itself: on the Edit and Export
   *  screens, and while a clip plays on the Clips screen (the Trainer shows the demo). */
  readonly backBtn: HTMLButtonElement;
  private aspect: Aspect;
  private rect = { width: 0, height: 0 };
  private bgUrl: string | null = null;
  private lastNoteKey = '';
  /** The shape the stage was last laid out to (StudioApp.viewShape). */
  private shape: number | null = null;

  constructor(app: StudioApp, aspect: Aspect) {
    this.app = app;
    this.aspect = aspect;
    this.overlay = h('canvas.view-overlay');
    this.notes = h('div.view-notes');
    this.presence = h('div.view-presence');
    this.center = h('div.view-center');
    this.backBtn = button('Back to the demo', () => app.backToDemo(), { title: 'Return to watching the demo, where you left it' });
    this.backBtn.classList.add('view-back');
    this.stage = h('div.view-stage', null, app.viewer.canvas, this.overlay, this.presence);
    app.viewer.canvas.classList.add('view-viewer');
    this.el = h('div.view-area', null, this.stage, this.center, this.notes);
    new ResizeObserver(() => this.layout()).observe(this.el);
    app.on('tick', () => this.updateNotes());
    app.on('state', () => {
      this.updateBack();
      if (app.viewShape !== this.shape) this.layout();
    });
    app.on('timeline', () => this.updateBack());
    this.updateBack();
  }

  /** "Back to the demo" shows whenever the view is not the demo itself. */
  private updateBack(): void {
    const app = this.app;
    const demoScreen = app.state.screen === 'clips' || app.state.screen === 'trainer';
    this.backBtn.hidden = !app.timeline || (demoScreen && !app.frameSource);
  }

  /** The viewer was replaced (real viewer after the stub, or the other way round). */
  replaceViewerCanvas(old: HTMLCanvasElement): void {
    old.replaceWith(this.app.viewer.canvas);
    this.app.viewer.canvas.classList.add('view-viewer');
  }

  setAspect(a: Aspect): void {
    this.aspect = a;
    this.layout();
  }

  getAspect(): Aspect { return this.aspect; }

  setBackground(url: string | null): void {
    this.bgUrl = url;
    this.el.style.backgroundImage = url && !this.app.timeline ? `url(${url})` : '';
  }

  size(): { width: number; height: number } {
    return this.rect;
  }

  private layout(): void {
    const W = this.el.clientWidth, H = this.el.clientHeight;
    this.shape = this.app.viewShape;
    const ar = this.shape ?? (this.aspect === '16:9' ? 16 / 9 : 4 / 3);
    let w = W, hh = Math.round(W / ar);
    if (hh > H) { hh = H; w = Math.round(H * ar); }
    this.rect = { width: Math.max(0, w), height: Math.max(0, hh) };
    Object.assign(this.stage.style, {
      left: `${Math.floor((W - w) / 2)}px`,
      top: `${Math.floor((H - hh) / 2)}px`,
      width: `${w}px`,
      height: `${hh}px`,
    });
  }

  /** Messages shown in the view; cheap to call every frame (only touches the DOM on change). */
  private updateNotes(): void {
    const app = this.app;
    const p = app.problems;
    const hasDemo = !!app.timeline;
    const lines: string[] = [];
    if (p.viewer) lines.push(p.viewer);
    if (hasDemo && p.map) lines.push(p.map);
    if (p.hud) lines.push(p.hud);
    if (hasDemo && p.render) lines.push(p.render);
    const key = lines.join('\n');
    if (key !== this.lastNoteKey) {
      this.lastNoteKey = key;
      this.notes.replaceChildren(...lines.map((l) => h('div', null, l)));
    }
    toggleClass(this.el, 'has-demo', hasDemo);
    this.el.style.backgroundImage = this.bgUrl && !hasDemo ? `url(${this.bgUrl})` : '';

    // the camera's player has no data in the demo at this moment: say so instead of pretending
    let presence = '';
    if (hasDemo && !app.frameSource && app.lastCamera && app.state.camera.mode !== 'free' && !app.lastCamera.present) {
      const tl = app.timeline!;
      const slot = app.lastCamera.slot ?? app.state.watched;
      const name = tl.nameAt(slot, app.state.time) || `Player ${slot}`;
      const why = absentReason(tl.info);
      presence = `${name} is not in this demo right now${why ? ` (${why})` : ''}.`;
    }
    setText(this.presence, presence);
    this.presence.hidden = !presence;

    let center = '';
    if (exporting(app)) center = 'Exporting a video...';
    else if (!hasDemo) center = '';
    setText(this.center, center);
    this.center.hidden = !center;
  }
}

function exporting(app: StudioApp): boolean {
  const api = app.api as { activeExports?: number };
  return (api.activeExports ?? 0) > 0;
}
