// Export dialog: renders one job (the movie or a single clip) to MP4 with progress, a small
// picture of the frame being made, cancel, and "Show in folder" at the end; or cuts the clips out
// of the open demo as demo files (runDemoExport). The render queue (src/export/queuerun.ts) uses
// the same pieces without these dialogs: the small picture (FrameThumb) and saveDemoParts.
import type { StudioApp } from '../app/app.ts';
import { exportJob } from '../clips/exporter.ts';
import { clearEl, el, Modal, Progress, vgButton } from '../clips/dom.ts';
import { thumbSize } from '../clips/output.ts';
import { downloadDemo, saveDemoSidecar, saveExportFile } from '../app/api.ts';
import { trimDemoInWorker } from '../demo/client.ts';
import { makeZip } from '../clips/zip.ts';
import { demoRangeOf, makeSidecar, numberedName, SIDECAR_EXT, type DemoPart } from './demoexport.ts';
import { highlightName } from './edit.ts';
import type { RenderJob } from './types.ts';

/** The small picture of the frame being made: every eighth frame, fitted into a box of the
 *  frame's own shape. */
export class FrameThumb {
  readonly el: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;

  constructor(width: number, height: number) {
    this.el = el('canvas', { style: 'display:block;margin:8px auto 0;background:#000;border:1px solid;border-color:var(--BorderDark) var(--BorderBright) var(--BorderBright) var(--BorderDark)' });
    this.ctx = this.el.getContext('2d');
    this.fit(width, height);
  }

  /** Make the box the shape of a w x h frame (the next export of a queue may have another). */
  fit(width: number, height: number): void {
    const s = thumbSize(width, height);
    if (this.el.width !== s.width || this.el.height !== s.height) {
      this.el.width = s.width;
      this.el.height = s.height;
    }
    this.el.style.width = `${s.width}px`;
    this.el.style.height = `${s.height}px`;
  }

  clear(): void {
    if (!this.ctx) return;
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, this.el.width, this.el.height);
  }

  /** ExportExtras.onFrame */
  readonly onFrame = (canvas: HTMLCanvasElement, n: number): void => {
    const g = this.ctx;
    if (!g || n % 8 !== 0) return;
    const W = this.el.width, H = this.el.height;
    const r = canvas.width / canvas.height;
    const w = r >= W / H ? W : Math.round(H * r), h = r >= W / H ? Math.round(W / r) : H;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.drawImage(canvas, (W - w) / 2, (H - h) / 2, w, h);
  };
}

export async function runExport(app: StudioApp, job: RenderJob, title: string): Promise<void> {
  const ctrl = new AbortController();
  const dlg = new Modal(title, 460);
  const label = el('div.vg-label', { style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, job.name);
  const bar = new Progress();
  const status = el('div.vg-label-dim', { style: 'margin-top:6px;min-height:16px;white-space:normal' }, '');
  const thumb = new FrameThumb(job.output.width, job.output.height);
  const cancel = vgButton('Cancel', () => { ctrl.abort(); cancel.disabled = true; status.textContent = 'Cancelling...'; });
  dlg.body.append(label, bar.el, thumb.el, status);
  dlg.buttons.append(cancel);
  dlg.open();

  let file: string | null = null;
  try {
    const res = await exportJob(job, app, (f, text) => {
      bar.set(f);
      status.textContent = text;
    }, ctrl.signal, { onFrame: thumb.onFrame });
    file = res.file;
    console.info(`[highlights] exported ${res.file}: ${res.frames} frames in ${res.seconds.toFixed(1)} s${res.sound ? '' : ', no sound'}`);
    dlg.setTitle('Video exported');
    bar.set(1);
    status.textContent = [res.file, res.note].filter(Boolean).join('\n');
    status.style.whiteSpace = 'pre-wrap';
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      dlg.setTitle('Export cancelled');
      status.textContent = 'Nothing was saved.';
    } else {
      console.error('[highlights] export failed', err);
      dlg.setTitle('Export failed');
      status.textContent = String((err as Error)?.message ?? err);
      status.style.whiteSpace = 'pre-wrap';
    }
  }
  clearEl(dlg.buttons);
  if (file) {
    const f = file;
    dlg.buttons.append(vgButton('Show in folder', () => { app.api.reveal(f).catch((e: unknown) => { status.textContent = String((e as Error)?.message ?? e); }); }, { isDefault: true }));
  }
  dlg.buttons.append(vgButton('Close', () => dlg.close()));
}

/**
 * Windows-safe demo file name without dots: the game's playdemo only adds ".dem" to a name that
 * has no dot in it, so "scrollPolice. round 1" would not open.
 */
function demoFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*.\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'highlight';
}

/** The name a demo file export is saved under (one demo: "<name>.dem", several: "<name>.zip"). */
export function demoExportName(name: string, count: number): string {
  return count > 1 ? `${name}.zip` : `${demoFileName(name)}.dem`;
}

/**
 * Demo file export: one clip becomes "<name>.dem" with "<name>.studio.json" next to it; several
 * (a movie) become "<name>.zip" holding "01 <clip>.dem" ... in timeline order, each with its
 * .studio.json. The demo is cut in a worker from the open demo's bytes. Returns the saved file
 * and whether a clip had cuts inside it (which a demo cannot skip). An abort rejects with an
 * AbortError.
 */
export async function saveDemoParts(
  app: StudioApp,
  hs: DemoPart[],
  name: string,
  report: (fraction: number, text: string) => void,
  signal: AbortSignal,
): Promise<{ file: string; cuts: boolean }> {
  const tl = app.timeline;
  if (!tl) throw new Error('No demo is open.');
  const sourceName = tl.info.fileName;
  report(0, 'Reading the demo file...');
  let bytes: Uint8Array;
  if (app.demoFile) bytes = new Uint8Array(await app.demoFile.arrayBuffer());
  else if (app.state.demoPath) bytes = await downloadDemo(app.state.demoPath, (n, total) => report(0.2 * n / total, 'Reading the demo file...'), signal);
  else throw new Error('The open demo file cannot be read again.');
  const ranges = hs.map((p) => demoRangeOf(p.items));
  const cutting = (n: number): string => (hs.length > 1 ? `Cutting demo ${n + 1} of ${hs.length}...` : 'Cutting the demo...');
  report(0.2, cutting(0));
  const results = await trimDemoInWorker(bytes, ranges.map((r) => ({ start: r.start, end: r.end })), (n) => {
    report(0.2 + 0.7 * n / hs.length, cutting(Math.min(n, hs.length - 1)));
  }, signal);
  const sidecars = hs.map((h, i) => makeSidecar(h, sourceName, ranges[i], results[i].offset));
  report(0.9, 'Saving...');
  let file: string;
  if (hs.length === 1) {
    file = await saveExportFile(demoFileName(name), '.dem', results[0].bytes);
    await saveDemoSidecar(file, sidecars[0]);
  } else {
    const enc = new TextEncoder();
    const entries = hs.flatMap((h, i) => {
      const base = demoFileName(numberedName(i, hs.length, highlightName(h.clip)));
      return [
        { name: `${base}.dem`, data: results[i].bytes },
        { name: `${base}${SIDECAR_EXT}`, data: enc.encode(JSON.stringify(sidecars[i], null, 2)) },
      ];
    });
    file = await saveExportFile(name, '.zip', makeZip(entries));
  }
  for (const r of results) {
    if (r.problems) console.warn(`[highlights] demo export: ${r.problems} fields did not read back as written`);
  }
  console.info(`[highlights] demo export ${file}: ${results.map((r) => `${r.frames} frames, ${r.leadIn} lead-in, ${r.stateMessages} state messages`).join('; ')}`);
  return { file, cuts: ranges.some((r) => r.hasCuts) };
}

/** saveDemoParts with its dialog: progress, cancel, and how to play the demo at the end. */
export async function runDemoExport(app: StudioApp, hs: DemoPart[], name: string, title: string): Promise<void> {
  const ctrl = new AbortController();
  const dlg = new Modal(title, 460);
  const label = el('div.vg-label', { style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, demoExportName(name, hs.length));
  const bar = new Progress();
  const status = el('div.vg-label-dim', { style: 'margin-top:6px;min-height:16px;white-space:pre-wrap' }, '');
  const cancel = vgButton('Cancel', () => { ctrl.abort(); cancel.disabled = true; status.textContent = 'Cancelling...'; });
  dlg.body.append(label, bar.el, status);
  dlg.buttons.append(cancel);
  dlg.open();

  let file: string | null = null;
  try {
    const res = await saveDemoParts(app, hs, name, (f, text) => {
      bar.set(f);
      if (!ctrl.signal.aborted) status.textContent = text;
    }, ctrl.signal);
    file = res.file;
    dlg.setTitle(hs.length > 1 ? 'Demos exported' : 'Demo exported');
    bar.set(1);
    const cuts = res.cuts;
    status.textContent = [
      file,
      hs.length > 1
        ? 'To play one in Counter-Strike 1.6, unzip it into the cstrike folder and type playdemo with the demo name in quotes.'
        : `To play it in Counter-Strike 1.6, put it in the cstrike folder and type: playdemo "${file.replace(/^.*[\\/]/, '').replace(/\.dem$/i, '')}"`,
      cuts ? 'Cuts inside a clip are not skipped: the demo plays from its first moment to its last.' : '',
    ].filter(Boolean).join('\n');
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      dlg.setTitle('Export cancelled');
      status.textContent = 'Nothing was saved.';
    } else {
      console.error('[highlights] demo export failed', err);
      dlg.setTitle('Export failed');
      status.textContent = String((err as Error)?.message ?? err);
    }
  }
  clearEl(dlg.buttons);
  if (file) {
    const f = file;
    dlg.buttons.append(vgButton('Show in folder', () => { app.api.reveal(f).catch((e: unknown) => { status.textContent = String((e as Error)?.message ?? e); }); }, { isDefault: true }));
  }
  dlg.buttons.append(vgButton('Close', () => dlg.close()));
}
