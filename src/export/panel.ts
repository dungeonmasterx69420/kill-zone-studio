// The right column of the Export screen: what is exported (the movie, or one clip sent here from
// the Clips screen), the format, size, frame rate and blur quality, and the Export button.
import './export.css';
import type { StudioApp } from '../app/app.ts';
import { BLUR_SAMPLES_CHOICES, clampSamples } from '../clips/blur.ts';
import { clearEl, el, fmtLength, vgButton, vgGroup, vgSelect } from '../clips/dom.ts';
import { demoRangeOf, type DemoPart } from '../highlights/demoexport.ts';
import { highlightName, itemLength, roundText } from '../highlights/edit.ts';
import { runDemoExport, runExport } from '../highlights/exportdialog.ts';
import type { ExportFormat, Project } from '../highlights/project.ts';
import type { Highlight } from '../highlights/types.ts';

const SIZES: [string, string][] = [['1920x1080', '1920 x 1080'], ['1280x720', '1280 x 720'], ['1440x1080', '1440 x 1080 (4:3)']];
const FPS: [string, string][] = [['60', '60 fps'], ['30', '30 fps']];
const FORMATS: [ExportFormat, string][] = [['mp4', 'MP4'], ['dem', 'Demo file (.dem)']];
const BLUR_LABEL = ['Fast', 'Good', 'Best'];
const BLUR_QUALITY: [string, string][] = BLUR_SAMPLES_CHOICES.map((n, i) => [String(n), `${BLUR_LABEL[i]} (${n} pictures a frame)`]);
const BLUR_TITLE = 'How many pictures of the demo each frame with motion blur or focus is averaged from. '
  + 'More is smoother and takes longer to export. Frames without those effects take as long as ever.';
const DEMO_NOTE = 'A demo holds raw game data, so effects, speed changes, camera paths and transitions are not included.';
const CUTS_NOTE = 'This clip has cuts inside it. A demo cannot skip time, so it plays from the first kept moment to the last.';
const CUTS_NOTE_MANY = 'Some clips have cuts inside them. A demo cannot skip time, so each plays from its first kept moment to its last.';
const ZIP_NOTE = 'Each clip is saved as its own demo, numbered in this order, in one .zip. Transitions are not included.';
const EMPTY_NOTE = 'The movie is empty. Keep clips on the Clips screen, or send one clip here with its Export button.';
const NO_SOUND_NOTE = 'The game sound module is not loaded: videos are exported without sound.';

/** One line of the list of what will be exported. */
interface Row { name: string; badge: string; length: string }

export class ExportPanel {
  readonly el: HTMLElement;
  private app: StudioApp;
  private project: Project;
  /** A dim line for "No demo open." and the like; hidden once there is something to show. */
  private head: HTMLElement;
  private body: HTMLElement;
  /** What the panel shows now, as JSON: it is rebuilt only when this changes. */
  private key = '';

  constructor(app: StudioApp, project: Project) {
    this.app = app;
    this.project = project;
    this.head = el('div.ex-head.vg-label-dim');
    this.body = el('div.hl-tools.vg-scroll');
    this.el = el('div.ex-panel', null, el('div.hl-label', null, 'Export'), this.head, this.body);
    project.on(() => this.render());
    app.on('state', () => this.render());
    this.render();
  }

  private render(): void {
    const p = this.project, tl = this.app.timeline;
    const clip = p.target.kind === 'clip' ? p.byId(p.target.id) : null;
    const movie = !clip;
    const dem = p.format === 'dem';
    const count = p.items().length;
    const movieLength = fmtLength(p.movieLength());
    // the demo files a demo export makes; for one clip also the items it is exported with
    const parts = dem || clip ? p.targetParts() : [];
    const cuts = dem && parts.some((part) => demoRangeOf(part.items).hasCuts);
    const rows = this.rows(parts, clip, dem);
    const canExport = dem ? parts.length > 0 : movie ? p.movieLength() > 0 : true;
    const key = JSON.stringify([
      !!tl, p.ready, p.exporting, p.output, p.format, clip ? highlightName(clip) : null, !!this.app.audio,
      count, movieLength, rows, parts.length, cuts, canExport,
    ]);
    if (key === this.key) return;
    this.key = key;

    const keep = this.body.scrollTop;
    clearEl(this.body);
    this.head.hidden = !!tl && p.ready;
    this.head.textContent = !tl ? 'No demo open.' : !p.ready ? 'Looking for highlights...' : '';
    if (!tl || !p.ready) return;

    // ---- what
    const options: ['movie' | 'clip', string][] = [['movie', `Movie (${count} clip${count === 1 ? '' : 's'}, ${movieLength})`]];
    if (clip) options.push(['clip', `Clip: ${highlightName(clip)}`]);
    const what = vgSelect(options, clip ? 'clip' : 'movie', (v) => { if (v === 'movie') p.setTarget({ kind: 'movie' }); },
      'The whole movie, or the one clip sent here from the Clips screen');
    what.disabled = p.exporting;
    const list = el('div.vg-list.ex-list');
    rows.forEach((r, i) => {
      list.append(el('div.vg-list-row', null,
        movie ? el('span.ex-n', null, String(i + 1)) : null,
        el('span.ex-name', null, r.name),
        r.badge ? el('span.ex-badge', null, r.badge) : null,
        el('span.num.ex-len', null, r.length)));
    });
    this.body.append(vgGroup('What',
      el('div.hl-field.ex-what', null, what),
      rows.length ? list : null,
      movie && !rows.length ? el('div.vg-label-dim.hl-note', null, EMPTY_NOTE) : null));

    // ---- format and quality
    const o = p.output;
    const format = vgSelect(FORMATS, p.format, (v) => p.setFormat(v), 'What the export makes');
    const size = vgSelect(SIZES, `${o.width}x${o.height}`, (v) => {
      const [w, h] = v.split('x').map(Number);
      p.setOutput({ width: w, height: h });
    });
    const fps = vgSelect(FPS, String(o.fps), (v) => p.setOutput({ fps: Number(v) }));
    const blur = vgSelect(BLUR_QUALITY, String(clampSamples(o.samples)), (v) => p.setOutput({ samples: Number(v) }), BLUR_TITLE);
    format.disabled = size.disabled = fps.disabled = blur.disabled = p.exporting;
    const note = (text: string) => el('div.vg-label-dim.hl-note', null, text);
    this.body.append(vgGroup('Format and quality',
      this.field('Format', format),
      dem ? null : this.field('Size', size),
      dem ? null : this.field('Frame rate', fps),
      dem ? null : this.field('Blur quality', blur),
      dem ? note(DEMO_NOTE) : null,
      cuts ? note(parts.length > 1 ? CUTS_NOTE_MANY : CUTS_NOTE) : null,
      dem && movie && parts.length > 1 ? note(ZIP_NOTE) : null,
      dem || this.app.audio ? null : note(NO_SOUND_NOTE)));

    // ---- go
    const zip = dem && parts.length > 1;
    const go = vgButton(dem ? (zip ? 'Export demos (.zip)' : 'Export demo (.dem)') : movie ? 'Export movie' : 'Export clip', () => { void this.run(); }, {
      isDefault: true, disabled: p.exporting || !canExport,
      title: !canExport ? 'There is nothing to export yet'
        : zip ? 'Save each clip as its own demo, numbered in this order, in one .zip'
        : dem ? 'Save this part of the demo as a .dem file'
        : movie ? 'Render the movie, every clip in this order, to one MP4'
        : 'Render this clip with its edits to an MP4',
    });
    this.body.append(el('div.hl-row.ex-go', null, go));
    this.body.scrollTop = keep;
  }

  /**
   * What will be exported, in order. A video: every item of the movie, or the one clip. Demo
   * files: one line per file, as neighbouring items of the same clip go into one demo.
   */
  private rows(parts: DemoPart[], clip: Highlight | null, dem: boolean): Row[] {
    const p = this.project;
    const row = (h: Highlight | null, seconds: number): Row => ({
      name: h ? `${h.playerName}, ${roundText(h)}` : 'Clip', badge: h?.badges[0] ?? '', length: fmtLength(seconds),
    });
    if (dem || clip) {
      return parts.map((part) => {
        const r = demoRangeOf(part.items);
        // a demo plays from its first moment to its last; a video only what the items keep
        return row(part.clip, dem ? r.end - r.start : part.items.reduce((sum, it) => sum + itemLength(it), 0));
      });
    }
    return p.items().map((it) => row(p.clipOf(it), itemLength(it)));
  }

  private field(label: string, ...controls: (Node | null)[]): HTMLElement {
    return el('div.hl-field', null, el('label', null, label), ...controls);
  }

  private async run(): Promise<void> {
    const p = this.project;
    if (p.exporting) return;
    const movie = p.target.kind === 'movie';
    if (p.format === 'dem') {
      const parts = p.targetParts();
      if (!parts.length) return;
      await this.whileExporting(() => runDemoExport(this.app, parts, p.targetName(), parts.length > 1 ? `Exporting ${parts.length} demos` : 'Exporting demo'));
      return;
    }
    const job = p.targetJob();
    if (!job) return;
    // the export renders through the main view's viewer: stop the preview from playing meanwhile
    this.app.pause();
    await this.whileExporting(() => runExport(this.app, job, movie ? 'Exporting movie' : 'Exporting clip'));
  }

  /** Run an export with the project marked as exporting, so every panel turns its buttons off. */
  private async whileExporting(work: () => Promise<void>): Promise<void> {
    const p = this.project;
    p.exporting = true;
    p.emit();
    try {
      await work();
    } finally {
      p.exporting = false;
      p.emit();
    }
  }
}
