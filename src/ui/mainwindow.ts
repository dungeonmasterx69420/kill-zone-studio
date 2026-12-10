// Main window (docs/DESIGN.md): top bar, players + rounds on the left, the 3D
// view with the editor timeline under it in the middle, the Highlights editor on the right,
// transport + round strip + scrubber below.
import type { StudioApp } from '../app/app.ts';
import { CameraControl } from '../app/cameracontrol.ts';
import { installKeys } from '../app/keys.ts';
import type { DemoInfo } from '../contract/types.ts';
import { formatBytes, formatDuration, h, pickDemoFiles, setText } from './dom.ts';
import { PlayersPanel } from './players.ts';
import { RoundsList } from './roundslist.ts';
import { RoundStrip } from './roundstrip.ts';
import { Scrubber } from './scrubber.ts';
import { TransportBar } from './transport.ts';
import { ViewArea, type Aspect } from './viewarea.ts';
import { button } from './widgets.ts';

export interface MainWindowActions {
  openBrowser: () => void;
  openSettings: () => void;
  openFile: (f: File, sidecar?: File) => void;
}

export class MainWindow {
  readonly el: HTMLElement;
  readonly view: ViewArea;
  readonly players: PlayersPanel;
  /** Hosts of the Highlights editor (src/highlights/): the right column and under the view. */
  readonly highlightsPanel: HTMLElement;
  readonly timelineHost: HTMLElement;
  readonly cams: CameraControl;
  private app: StudioApp;
  private title: HTMLElement;
  /** "Recording cut off" / "Damaged data skipped" after the title. */
  private titleNote: HTMLElement;
  private dropHint: HTMLElement;

  constructor(app: StudioApp, actions: MainWindowActions) {
    this.app = app;
    const aspect = (localStorage.getItem('studio.aspect') as Aspect | null) ?? '16:9';
    this.view = new ViewArea(app, aspect === '4:3' ? '4:3' : '16:9');
    app.attachSurface(this.view);
    this.cams = new CameraControl(app, this.view.el);
    this.players = new PlayersPanel(app);
    const rounds = new RoundsList(app);
    this.highlightsPanel = h('div.highlights-host');
    this.timelineHost = h('div.timeline-host');

    const transport = new TransportBar(app, this.cams, this.view.getAspect(), (a) => {
      this.view.setAspect(a);
      localStorage.setItem('studio.aspect', a);
    });
    const strip = new RoundStrip(app);
    const scrubber = new Scrubber(app);

    this.title = h('span.studio-title');
    this.titleNote = h('span.studio-title-note', { hidden: true });
    this.dropHint = h('div.drop-hint', { hidden: true }, h('div.vg-frame', null, h('div.vg-frame-title', null, 'Open Demo'), h('div.vg-frame-body', null, 'Drop the .dem file to open it.')));

    this.el = h('div.studio',
      null,
      h('div.studio-top', null,
        button('Open Demo...', () => actions.openBrowser(), { title: 'Choose a demo to open' }),
        this.title,
        this.titleNote,
        h('span.transport-spacer'),
        this.view.backBtn,
        transport.extras,
        button('Settings...', () => actions.openSettings(), { title: 'Game folder, demo folders, video folder' }),
      ),
      h('div.studio-left', null,
        h('div.vg-group.group-players', null, h('div.vg-group-title', null, 'Players'), this.players.el),
        h('div.vg-group.group-rounds', null, h('div.vg-group-title', null, 'Rounds'), rounds.el),
      ),
      h('div.studio-center', null, this.view.el, this.timelineHost),
      h('div.studio-right', null, this.highlightsPanel),
      h('div.studio-bottom', null, transport.el, strip.el, scrubber.el),
      this.dropHint,
    );

    installKeys(app, this.cams, () => this.players.playerOrder());
    this.installDrop(actions.openFile);
    app.on('timeline', () => this.updateTitle());
    this.updateTitle();
  }

  private updateTitle(): void {
    const tl = this.app.timeline;
    if (!tl) {
      setText(this.title, 'No demo open');
      this.title.title = '';
      this.titleNote.hidden = true;
      document.title = 'Kill-Zone Demo Studio';
      return;
    }
    const i = tl.info;
    const rec = tl.players.find((p) => p.slot === i.recorderSlot);
    const parts = [i.fileName.replace(/\.dem$/i, ''), i.mapName];
    if (i.hltv) parts.push('HLTV demo');
    else if (i.serverName) parts.push(i.serverName);
    if (rec) parts.push(`recorded by ${rec.name}`);
    setText(this.title, parts.join('  ·  '));
    const damage = damageNote(i);
    this.title.title = `${this.app.state.demoPath ?? i.fileName}\nProtocol ${i.netProtocol}, ${i.maxClients} slots, ${i.frameCount} frames` +
      (damage.detail ? `\n${damage.detail}` : '');
    setText(this.titleNote, damage.note);
    this.titleNote.title = damage.detail;
    this.titleNote.hidden = !damage.note;
    document.title = `${i.fileName} - Kill-Zone Demo Studio`;
  }

  private installDrop(openFile: (f: File, sidecar?: File) => void): void {
    let depth = 0;
    const isFiles = (ev: DragEvent) => !!ev.dataTransfer && [...ev.dataTransfer.types].includes('Files');
    window.addEventListener('dragenter', (ev) => {
      if (!isFiles(ev)) return;
      depth++;
      this.dropHint.hidden = false;
    });
    window.addEventListener('dragleave', (ev) => {
      if (!isFiles(ev)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) this.dropHint.hidden = true;
    });
    window.addEventListener('dragover', (ev) => {
      if (!isFiles(ev)) return;
      ev.preventDefault();
      ev.dataTransfer!.dropEffect = 'copy';
    });
    window.addEventListener('drop', (ev) => {
      if (!isFiles(ev)) return;
      ev.preventDefault();
      depth = 0;
      this.dropHint.hidden = true;
      const files = [...(ev.dataTransfer?.files ?? [])];
      const { dem, sidecar } = pickDemoFiles(files);
      const f = dem ?? files[0];
      if (f) openFile(f, sidecar);
    });
  }
}

/** Note after the title and a tooltip line for a demo that was cut off or had damaged data skipped. */
export function damageNote(i: DemoInfo): { note: string; detail: string } {
  const notes: string[] = [];
  const details: string[] = [];
  if (i.cutOff) {
    notes.push('Recording cut off');
    details.push(`Recording cut off: the demo ends at ${formatDuration(i.endTime - i.startTime)}.`);
  }
  if (i.skippedBytes) {
    notes.push(notes.length ? 'damaged data skipped' : 'Damaged data skipped');
    details.push(`Damaged data skipped: ${formatBytes(i.skippedBytes)}.`);
  }
  return { note: notes.join(', '), detail: details.join('\n') };
}
