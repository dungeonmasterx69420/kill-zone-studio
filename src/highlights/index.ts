// The project of the open demo and the panels of the three screens that work on it: Clips (the
// clip list and the rough cut timeline), Edit (the tools and the movie timeline) and Export.
// main.ts mounts them once the app is up.
import type { StudioApp } from '../app/app.ts';
import { isTyping } from '../app/cameracontrol.ts';
import { MovieTimeline } from '../edit/timeline.ts';
import { EditTools } from '../edit/tools.ts';
import { ExportPanel } from '../export/panel.ts';
import { ClipsPanel } from './panel.ts';
import { Project } from './project.ts';
import { Thumbs } from './thumbs.ts';
import { ClipTimeline } from './timeline.ts';

export interface ProjectHosts {
  /** Clips screen: the right column. */
  clipsPanel: HTMLElement;
  /** Clips screen: under the main view. */
  clipTimeline: HTMLElement;
  /** Edit screen: the right column. */
  editTools: HTMLElement;
  /** Edit screen: under the main view. */
  editTimeline: HTMLElement;
  /** Export screen: the right column. */
  exportPanel: HTMLElement;
  /** The picture of the main view (clicks pick a zoom target). */
  view: HTMLElement;
}

export function mountHighlights(hosts: ProjectHosts, app: StudioApp): Project {
  const project = new Project(app);
  const thumbs = new Thumbs(app);
  thumbs.busy = () => project.exporting;
  hosts.clipsPanel.replaceChildren(new ClipsPanel(app, project, thumbs).el);
  hosts.clipTimeline.replaceChildren(new ClipTimeline(app, project).el);
  hosts.editTools.replaceChildren(new EditTools(app, project).el);
  hosts.editTimeline.replaceChildren(new MovieTimeline(app, project).el);
  hosts.exportPanel.replaceChildren(new ExportPanel(app, project).el);

  // "Pick on view" for a zoom effect: the next click on the picture sets its target
  hosts.view.addEventListener('pointerdown', (ev) => {
    const pick = project.pickingZoom;
    if (!pick) return;
    const e = project.item(pick.item)?.effects.find((x) => x.id === pick.id);
    project.pickingZoom = null;
    if (!e || e.type !== 'zoom') { project.emit(); return; }
    ev.preventDefault();
    ev.stopPropagation();
    const r = hosts.view.getBoundingClientRect();
    e.x = Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * 1000) / 1000;
    e.y = Math.round(Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) * 1000) / 1000;
    project.changed();
    project.commit();
  }, { capture: true });
  project.on(() => hosts.view.classList.toggle('is-picking', !!project.pickingZoom));

  // undo and redo work on every screen
  window.addEventListener('keydown', (ev) => {
    if (isTyping(ev) || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
    if (document.querySelector('.vg-modal-layer')) return;
    const k = ev.key.toLowerCase();
    if (k === 'z' && !ev.shiftKey) project.undo();
    else if (k === 'y' || (k === 'z' && ev.shiftKey)) project.redo();
    else return;
    ev.preventDefault();
  });
  return project;
}
