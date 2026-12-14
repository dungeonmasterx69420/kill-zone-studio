// The project of the open demo and the panels of the three screens that work on it: Clips (the
// clip list and the rough cut timeline), Edit (the tools and the movie timeline) and Export.
// main.ts mounts them once the app is up.
import type { StudioApp } from '../app/app.ts';
import { isTyping } from '../app/cameracontrol.ts';
import { PathView } from '../edit/pathview.ts';
import { MovieTimeline } from '../edit/timeline.ts';
import { EditTools } from '../edit/tools.ts';
import { ExportPanel } from '../export/panel.ts';
import { ExportQueue } from '../export/queuerun.ts';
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
  /** The picture of the main view (the Edit screen draws its camera paths in it). */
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
  const queue = new ExportQueue(app, project);
  hosts.exportPanel.replaceChildren(new ExportPanel(app, project, queue).el);
  // window.studioQueue next to window.studioProject, for poking at it from the devtools console
  (window as unknown as { studioQueue: unknown }).studioQueue = queue;

  // the camera paths in the 3D view while the Edit screen's fly camera is on
  new PathView(app, project, hosts.view);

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
