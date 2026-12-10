// The Highlights editor: the right panel, the timeline under the view and picking a zoom target
// on the view. main.ts mounts it once the app is up.
import type { StudioApp } from '../app/app.ts';
import { HighlightEditor } from './editor.ts';
import { HighlightsPanel } from './panel.ts';
import { Thumbs } from './thumbs.ts';
import { EditorTimeline } from './timeline.ts';

export interface HighlightHosts {
  /** The right column. */
  panel: HTMLElement;
  /** Under the main view. */
  timeline: HTMLElement;
  /** The picture of the main view (clicks pick a zoom target). */
  view: HTMLElement;
}

export function mountHighlights(hosts: HighlightHosts, app: StudioApp): HighlightEditor {
  const ed = new HighlightEditor(app);
  const thumbs = new Thumbs(app);
  thumbs.busy = () => ed.exporting;
  const panel = new HighlightsPanel(app, ed, thumbs);
  const timeline = new EditorTimeline(app, ed);
  hosts.panel.replaceChildren(panel.el);
  hosts.timeline.replaceChildren(timeline.el);

  // "Pick on view" for a zoom effect: the next click on the picture sets its target
  hosts.view.addEventListener('pointerdown', (ev) => {
    const id = ed.pickingZoom;
    const h = ed.selected();
    if (!id || !h) return;
    const e = h.effects.find((x) => x.id === id);
    ed.pickingZoom = null;
    if (!e || e.type !== 'zoom') { ed.emit(); return; }
    ev.preventDefault();
    ev.stopPropagation();
    const r = hosts.view.getBoundingClientRect();
    e.x = Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * 1000) / 1000;
    e.y = Math.round(Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) * 1000) / 1000;
    ed.changed(h);
  }, { capture: true });
  ed.on(() => hosts.view.classList.toggle('is-picking', !!ed.pickingZoom));
  return ed;
}
