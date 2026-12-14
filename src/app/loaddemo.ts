// Opening a demo: read the file, parse it in the worker, find the server's own files (and fetch the
// missing ones), load the map, models and sounds.
// Optional parts (map, models, sound) that fail are reported in their areas; the demo still opens.
// Steps 1-4 can be cancelled (Cancel, or opening another demo). Steps 5-6 switch the one viewer
// over to the new demo, so they cannot be cancelled and run for one load at a time. No demo is
// opened while a video export runs: the export draws every frame from the open demo.
import type { DemoEntry, GameAudioApi, MapModel } from '../contract/modules.ts';
import type { DemoTimeline } from '../contract/types.ts';
import { LoadingDialog } from '../ui/loading.ts';
import { errorText, formatBytes } from '../ui/dom.ts';
import { messageBox } from '../ui/widgets.ts';
import type { StudioApp } from './app.ts';
import { downloadDemo, fetchDemoSidecar } from './api.ts';
import { loadModule } from './modules.ts';
import { readInterp } from './netcvars.ts';
import { prepareServerFiles, settleReport, type ServerFilesReport } from './serverfiles.ts';

/** sidecar: a "<name>.studio.json" dropped together with the demo file. */
export type DemoSource = { kind: 'server'; entry: DemoEntry } | { kind: 'file'; file: File; sidecar?: File };

/** The edits file next to the demo, as JSON (null when there is none or it cannot be read). */
async function readSidecar(src: DemoSource): Promise<unknown> {
  try {
    if (src.kind === 'server') return await fetchDemoSidecar(src.entry.path);
    return src.sidecar ? JSON.parse(await src.sidecar.text()) : null;
  } catch (err) {
    console.warn('[studio] the edits file next to the demo could not be read', err);
    return null;
  }
}

let current: { cancel: () => void } | null = null;
/** Resolves when the load that is switching the viewer over (steps 5-6) has finished. */
let switching: Promise<void> = Promise.resolve();

/** Wait until no other load is in steps 5-6; call the returned function when done. */
async function viewerTurn(): Promise<() => void> {
  const prev = switching;
  let release!: () => void;
  switching = new Promise<void>((r) => { release = r; });
  await prev;
  return release;
}

/** Whether a video export is running (from the sound mix to the last frame). */
async function exportBusy(app: StudioApp): Promise<boolean> {
  if (app.exporting()) return true;
  try {
    // the module instance the Highlights panel exports with
    const exporter = await import('../clips/exporter.ts');
    return exporter.exportRunning();
  } catch {
    return false; // the Highlights module did not load, so nothing can be exporting
  }
}

export async function openDemo(app: StudioApp, src: DemoSource): Promise<boolean> {
  if (await exportBusy(app)) {
    void messageBox('Open Demo', 'Wait for the export to finish.');
    return false;
  }
  current?.cancel();
  const name = src.kind === 'server' ? src.entry.name : src.file.name;
  const abort = new AbortController();
  let cancelled = false;
  let committed = false;
  const dlg = new LoadingDialog(`Loading ${name}`, () => job.cancel());
  const job = {
    cancel: () => {
      // in steps 5-6 the load finishes; a newer load waits for it and then replaces it
      if (committed) return;
      cancelled = true;
      abort.abort();
      dlg.close();
    },
  };
  current = job;
  dlg.open();
  const STEPS = 6;
  const t0 = performance.now();

  let map: MapModel | null = null;
  try {
    // 1. the demo file
    let bytes: Uint8Array;
    if (src.kind === 'server') {
      dlg.set(`Reading the demo file (${formatBytes(src.entry.size)})...`, 0, 1, STEPS);
      bytes = await downloadDemo(src.entry.path, (n, total) => dlg.set(`Reading the demo file (${formatBytes(total)})...`, n / total, 1, STEPS), abort.signal);
    } else {
      dlg.set(`Reading ${name}...`, null, 1, STEPS);
      bytes = new Uint8Array(await src.file.arrayBuffer());
    }
    if (cancelled) return false;
    // only the magic here: a file that starts right but is too short is a cut-off demo (the parser says so)
    if (String.fromCharCode(...bytes.subarray(0, 6)) !== 'HLDEMO') {
      throw new Error(`${name} is not a Half-Life demo (the file does not start with HLDEMO).`);
    }

    // 2. parse
    dlg.set('Parsing the demo...', 0, 2, STEPS);
    let demoMod;
    try {
      demoMod = await loadModule('demo');
    } catch (err) {
      throw new Error(`The demo cannot be read: ${errorText(err)}`);
    }
    const tl: DemoTimeline = await demoMod.parseDemoInWorker(bytes, {
      fileName: name,
      onProgress: (f) => { if (!cancelled) dlg.set('Parsing the demo...', f, 2, STEPS); },
      signal: abort.signal,
    });
    if (cancelled) return false;
    console.info(`[studio] parsed ${name} in ${((performance.now() - t0) / 1000).toFixed(1)} s: map ${tl.info.mapName}, ` +
      `${tl.players.length} players, ${tl.rounds.length} rounds, ${tl.kills.length} kills, ${(tl.info.endTime - tl.info.startTime).toFixed(0)} s` +
      `${tl.info.cutOff ? ', cut off' : ''}${tl.info.skippedBytes ? `, ${tl.info.skippedBytes} damaged bytes skipped` : ''}`);

    // other players are drawn as far behind as the viewer's own game draws them
    tl.setInterp?.(await readInterp(app.fs));

    // 3. the server's own files: found in the game folders, or fetched from the address in the demo
    let serverFiles: ServerFilesReport = await prepareServerFiles(tl, (text, f) => { if (!cancelled) dlg.set(text, f, 3, STEPS); }, abort.signal);
    if (cancelled) return false;
    // files that were not there for an earlier demo are asked for again
    await app.fs.forgetMissing?.();

    // 4. map
    let mapProblem: string | null = null;
    dlg.set(`Loading the map ${tl.info.mapName}...`, 0, 4, STEPS);
    try {
      const mapMod = await loadModule('map');
      // lights the server has switched off stay dark: the patterns the demo starts with
      const lightStyles = new Map<number, string>();
      for (const s of tl.lightStyles ?? []) if (!lightStyles.has(s.style)) lightStyles.set(s.style, s.pattern);
      map = await mapMod.loadMap(app.fs, tl.info.mapName, (f) => { if (!cancelled) dlg.set(`Loading the map ${tl.info.mapName}...`, f, 4, STEPS); }, { lightStyles });
    } catch (err) {
      mapProblem = `Map ${tl.info.mapName} not shown: ${errorText(err)}`;
      dlg.warn(mapProblem);
    }
    if (cancelled) { map?.dispose(); return false; }
    const mapStats = (map as (MapModel & { stats?: { missingTextures?: string[] } }) | null)?.stats;
    serverFiles = settleReport(serverFiles, { loaded: !!map, missingTextures: mapStats?.missingTextures?.length ?? 0 });
    const sidecar = await readSidecar(src);
    if (cancelled) { map?.dispose(); return false; }

    // 5. switch the viewer over and preload the models (no Cancel from here on)
    const release = await viewerTurn();
    try {
      if (cancelled) { map?.dispose(); return false; }
      committed = true;
      dlg.lockCancel();
      app.closeDemo();
      app.problems.map = mapProblem;
      dlg.set('Loading player and weapon models...', null, 5, STEPS);
      try {
        app.viewer.setMap(map);
        await app.viewer.setTimeline(tl);
      } catch (err) {
        app.problems.render = `Models could not be loaded: ${errorText(err)}`;
        dlg.warn(app.problems.render);
      }

      // 6. sounds
      let audio: GameAudioApi | null = null;
      dlg.set('Loading sounds...', 0, 6, STEPS);
      try {
        const audioMod = await loadModule('audio');
        audio = new audioMod.GameAudio(app.fs, tl, map);
        await audio.preload((f) => dlg.set('Loading sounds...', f, 6, STEPS));
      } catch (err) {
        audio = null;
        app.problems.audio = `No game sound: ${errorText(err)}`;
      }

      const demoPath = src.kind === 'server' ? src.entry.path : src.file.name;
      app.demoFile = src.kind === 'file' ? src.file : null;
      app.demoSidecar = sidecar;
      app.serverFiles = serverFiles;
      app.setDemo(tl, map, audio, demoPath);
    } finally {
      release();
    }
    dlg.close();
    console.info(`[studio] ${name} ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return true;
  } catch (err) {
    if (!committed && (cancelled || (err as Error)?.name === 'AbortError')) return false;
    console.error('[studio] opening the demo failed', err);
    dlg.fail(errorText(err));
    if (committed) { try { app.viewer.setMap(null); } catch { /* already failing */ } }
    map?.dispose();
    return false;
  } finally {
    if (current === job) current = null;
  }
}
