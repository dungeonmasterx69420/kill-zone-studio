// Main window (docs/DESIGN.md): the top bar with the three screens and the Trainer, and per screen
// what is around the 3D view. Clips: players + rounds on the left, the rough cut timeline under the
// view, the clip list on the right, transport + round strip + scrubber below. Edit: the movie
// timeline under the view and the tools on the right. Export: the export panel on the right.
// Trainer: the review on the left, the picked finding on the right, transport and strips below.
import { SCREENS, type StudioApp, type VideoScreen } from '../app/app.ts';
import { CameraControl } from '../app/cameracontrol.ts';
import { installKeys } from '../app/keys.ts';
import type { DemoInfo } from '../contract/types.ts';
import { formatBytes, formatDuration, h, pickDemoFiles, setText, toggleClass } from './dom.ts';
import { PlayersPanel } from './players.ts';
import { RoundsList } from './roundslist.ts';
import { RoundStrip } from './roundstrip.ts';
import { Scrubber } from './scrubber.ts';
import { TransportBar } from './transport.ts';
import { ViewArea, type Aspect } from './viewarea.ts';
import { button } from './widgets.ts';
import { reportNote } from '../app/serverfiles.ts';
import { openServerFiles } from './serverfiles.ts';
import { TrainerScreen } from './trainer.ts';

export interface MainWindowActions {
  openBrowser: () => void;
  openSettings: () => void;
  openFile: (f: File, sidecar?: File) => void;
}

export class MainWindow {
  readonly el: HTMLElement;
  readonly view: ViewArea;
  readonly players: PlayersPanel;
  /** Hosts of the screens' panels (src/highlights/index.ts fills them): the right column and
   *  under the view, one per screen. */
  readonly hosts: {
    clipsPanel: HTMLElement; clipTimeline: HTMLElement; editTools: HTMLElement; editTimeline: HTMLElement; exportPanel: HTMLElement;
  };
  readonly cams: CameraControl;
  private screenButtons = new Map<VideoScreen, HTMLButtonElement>();
  private trainerButton: HTMLButtonElement;
  private app: StudioApp;
  private title: HTMLElement;
  /** "Recording cut off" / "Damaged data skipped" after the title. */
  private titleNote: HTMLElement;
  /** "3 server files missing" after it; a click opens the list. */
  private filesNote: HTMLButtonElement;
  private dropHint: HTMLElement;

  constructor(app: StudioApp, actions: MainWindowActions) {
    this.app = app;
    const aspect = (localStorage.getItem('studio.aspect') as Aspect | null) ?? '16:9';
    this.view = new ViewArea(app, aspect === '4:3' ? '4:3' : '16:9');
    app.attachSurface(this.view);
    this.cams = new CameraControl(app, this.view.el);
    this.players = new PlayersPanel(app);
    const rounds = new RoundsList(app);
    this.hosts = {
      clipsPanel: h('div.screen-host.on-clips'),
      clipTimeline: h('div.timeline-host.on-clips'),
      editTools: h('div.screen-host.on-edit'),
      editTimeline: h('div.timeline-host.on-edit'),
      exportPanel: h('div.screen-host.on-export'),
    };
    const trainer = new TrainerScreen(app);
    this.trainerButton = button('Trainer', () => app.set({ screen: app.state.screen === 'trainer' ? 'clips' : 'trainer' }),
      { title: 'Review your own play in this demo (sign in with Steam)' });
    const screens = h('div.studio-screens', null, ...SCREENS.map((s) => {
      const b = button(SCREEN_LABEL[s], () => app.set({ screen: s }), { title: SCREEN_TITLE[s] });
      this.screenButtons.set(s, b);
      return b;
    }));

    const transport = new TransportBar(app, this.cams, this.view.getAspect(), (a) => {
      this.view.setAspect(a);
      localStorage.setItem('studio.aspect', a);
    });
    const strip = new RoundStrip(app);
    const scrubber = new Scrubber(app);

    this.title = h('span.studio-title');
    this.titleNote = h('span.studio-title-note', { hidden: true });
    this.filesNote = h('button.studio-title-note.studio-files-note', { type: 'button', hidden: true, title: 'Show the list' });
    this.filesNote.addEventListener('click', () => { if (app.serverFiles) openServerFiles(app.serverFiles); });
    this.dropHint = h('div.drop-hint', { hidden: true }, h('div.vg-frame', null, h('div.vg-frame-title', null, 'Open Demo'), h('div.vg-frame-body', null, 'Drop the .dem file to open it.')));

    this.el = h('div.studio',
      null,
      h('div.studio-top', null,
        button('Open Demo...', () => actions.openBrowser(), { title: 'Choose a demo to open' }),
        screens,
        // apart from the three screens: the Trainer reviews the signed-in player's own play
        h('div.studio-screens', null, this.trainerButton),
        this.view.backBtn,
        this.title,
        this.titleNote,
        this.filesNote,
        h('span.transport-spacer'),
        transport.extras,
        button('Settings...', () => actions.openSettings(), { title: 'Game folder, demo folders, video folder' }),
      ),
      h('div.studio-left', null,
        h('div.vg-group.group-players', null, h('div.vg-group-title', null, 'Players'), this.players.el),
        h('div.vg-group.group-rounds', null, h('div.vg-group-title', null, 'Rounds'), rounds.el),
        h('div.vg-group.group-trainer.on-trainer', null, h('div.vg-group-title', null, 'Trainer'), trainer.left),
      ),
      h('div.studio-center', null, this.view.el, this.hosts.clipTimeline, this.hosts.editTimeline),
      h('div.studio-right', null, this.hosts.clipsPanel, this.hosts.editTools, this.hosts.exportPanel, h('div.screen-host.on-trainer', null, trainer.right)),
      h('div.studio-bottom', null, transport.el, strip.el, scrubber.el),
      this.dropHint,
    );

    installKeys(app, this.cams, () => this.players.playerOrder());
    this.installDrop(actions.openFile);
    app.on('timeline', () => { this.updateTitle(); this.updateScreen(); });
    app.on('state', () => this.updateScreen());
    this.updateTitle();
    this.updateScreen();
  }

  /** Show the panels of the screen on show and mark its button. */
  private updateScreen(): void {
    const now = this.app.state.screen;
    for (const s of SCREENS) {
      toggleClass(this.el, `screen-${s}`, s === now);
      const b = this.screenButtons.get(s)!;
      toggleClass(b, 'is-active', s === now);
      b.disabled = !this.app.timeline && s !== 'clips';
    }
    toggleClass(this.el, 'screen-trainer', now === 'trainer');
    toggleClass(this.trainerButton, 'is-active', now === 'trainer');
  }

  private updateTitle(): void {
    const tl = this.app.timeline;
    if (!tl) {
      setText(this.title, 'No demo open');
      this.title.title = '';
      this.titleNote.hidden = true;
      this.filesNote.hidden = true;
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
    const files = reportNote(this.app.serverFiles);
    setText(this.filesNote, files);
    this.filesNote.hidden = !files;
    toggleClass(this.filesNote, 'is-quiet', !this.app.serverFiles?.missing.length);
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

const SCREEN_LABEL: Record<VideoScreen, string> = { clips: 'Clips', edit: 'Edit', export: 'Export' };
const SCREEN_TITLE: Record<VideoScreen, string> = {
  clips: 'Watch the demo, find the clips and set where each starts and ends',
  edit: 'The kept clips on one timeline: cut, order, effects and transitions',
  export: 'Make the video or the demo files',
};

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
