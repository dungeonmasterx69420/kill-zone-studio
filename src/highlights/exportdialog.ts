// Export dialog: renders one job (a single highlight or a stitched video) to MP4 with progress,
// a small picture of the frame being made, cancel, and "Show in folder" at the end; or cuts the
// highlights out of the open demo as demo files (runDemoExport).
import type { StudioApp } from '../app/app.ts';
import { exportJob } from '../clips/exporter.ts';
import { clearEl, el, Modal, Progress, vgButton } from '../clips/dom.ts';
import { downloadDemo, saveDemoSidecar, saveExportFile } from '../app/api.ts';
import { trimDemoInWorker } from '../demo/client.ts';
import { makeZip } from '../clips/zip.ts';
import { demoRangeOf, makeSidecar, numberedName, SIDECAR_EXT } from './demoexport.ts';
import { highlightName } from './edit.ts';
import type { Highlight, RenderJob } from './types.ts';

export async function runExport(app: StudioApp, job: RenderJob, title: string): Promise<void> {
  const ctrl = new AbortController();
  const dlg = new Modal(title, 460);
  const label = el('div.vg-label', { style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, job.name);
  const bar = new Progress();
  const status = el('div.vg-label-dim', { style: 'margin-top:6px;min-height:16px;white-space:normal' }, '');
  const thumb = el('canvas', { width: 256, height: 144, style: 'display:block;width:256px;height:144px;margin:8px auto 0;background:#000;border:1px solid;border-color:var(--BorderDark) var(--BorderBright) var(--BorderBright) var(--BorderDark)' });
  const tctx = thumb.getContext('2d');
  const cancel = vgButton('Cancel', () => { ctrl.abort(); cancel.disabled = true; status.textContent = 'Cancelling...'; });
  dlg.body.append(label, bar.el, thumb, status);
  dlg.buttons.append(cancel);
  dlg.open();

  let file: string | null = null;
  try {
    const res = await exportJob(job, app, (f, text) => {
      bar.set(f);
      status.textContent = text;
    }, ctrl.signal, {
      onFrame: (canvas, n) => {
        if (!tctx || n % 8 !== 0) return;
        const r = canvas.width / canvas.height;
        const w = r >= 256 / 144 ? 256 : Math.round(144 * r), h = r >= 256 / 144 ? Math.round(256 / r) : 144;
        tctx.fillStyle = '#000';
        tctx.fillRect(0, 0, 256, 144);
        tctx.drawImage(canvas, (256 - w) / 2, (144 - h) / 2, w, h);
      },
    });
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

/**
 * Demo file export: one highlight becomes "<name>.dem" with "<name>.studio.json" next to it;
 * several (a stitched export) become "<name>.zip" holding "01 <highlight>.dem" ... in stitch
 * order, each with its .studio.json. The demo is cut in a worker from the open demo's bytes.
 */
export async function runDemoExport(app: StudioApp, hs: Highlight[], name: string, title: string): Promise<void> {
  const ctrl = new AbortController();
  const dlg = new Modal(title, 460);
  const label = el('div.vg-label', { style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, hs.length > 1 ? `${name}.zip` : `${demoFileName(name)}.dem`);
  const bar = new Progress();
  const status = el('div.vg-label-dim', { style: 'margin-top:6px;min-height:16px;white-space:pre-wrap' }, '');
  const cancel = vgButton('Cancel', () => { ctrl.abort(); cancel.disabled = true; status.textContent = 'Cancelling...'; });
  dlg.body.append(label, bar.el, status);
  dlg.buttons.append(cancel);
  dlg.open();

  let file: string | null = null;
  try {
    const tl = app.timeline;
    if (!tl) throw new Error('No demo is open.');
    const sourceName = tl.info.fileName;
    status.textContent = 'Reading the demo file...';
    let bytes: Uint8Array;
    if (app.demoFile) bytes = new Uint8Array(await app.demoFile.arrayBuffer());
    else if (app.state.demoPath) bytes = await downloadDemo(app.state.demoPath, (n, total) => bar.set(0.2 * n / total), ctrl.signal);
    else throw new Error('The open demo file cannot be read again.');
    const ranges = hs.map(demoRangeOf);
    status.textContent = hs.length > 1 ? `Cutting demo 1 of ${hs.length}...` : 'Cutting the demo...';
    const results = await trimDemoInWorker(bytes, ranges.map((r) => ({ start: r.start, end: r.end })), (n) => {
      bar.set(0.2 + 0.7 * n / hs.length);
      if (n < hs.length) status.textContent = `Cutting demo ${n + 1} of ${hs.length}...`;
    }, ctrl.signal);
    const sidecars = hs.map((h, i) => makeSidecar(h, sourceName, ranges[i], results[i].offset));
    status.textContent = 'Saving...';
    if (hs.length === 1) {
      file = await saveExportFile(demoFileName(name), '.dem', results[0].bytes);
      await saveDemoSidecar(file, sidecars[0]);
    } else {
      const enc = new TextEncoder();
      const entries = hs.flatMap((h, i) => {
        const base = demoFileName(numberedName(i, hs.length, highlightName(h)));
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
    dlg.setTitle(hs.length > 1 ? 'Demos exported' : 'Demo exported');
    bar.set(1);
    const cuts = ranges.some((r) => r.hasCuts);
    status.textContent = [
      file,
      hs.length > 1
        ? 'To play one in Counter-Strike 1.6, unzip it into the cstrike folder and type playdemo with the demo name in quotes.'
        : `To play it in Counter-Strike 1.6, put it in the cstrike folder and type: playdemo "${file.replace(/^.*[\\/]/, '').replace(/\.dem$/i, '')}"`,
      cuts ? 'Cuts inside a clip are not skipped: the demo plays from the first kept moment to the last.' : '',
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
