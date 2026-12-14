// Exporter: renders every output frame of a RenderJob through the same compositor as the preview
// (frames with motion blur or depth of field are averaged from all their samples) and makes the
// MP4 in the page. Video: WebCodecs VideoEncoder (H.264, hardware when the machine has it).
// Sound: the job's offline game sound mix encoded with AudioEncoder (AAC-LC 48 kHz stereo 192 kbit/s).
// ./mp4/mux.ts writes the MP4 and ./mp4/upload.ts streams it to the local server as it is made,
// which writes it into StudioConfig.outputDir, so long videos do not sit in memory.
// No AAC encoder in the page (Windows N without the Media Feature Pack): ffmpeg on the server when
// it says it has one, else the video is made in the page without sound and the result says why.
// Fallback (no H.264 encoder in the page, or a server API without the file routes): JPEG frames
// and a WAV go to ffmpeg on the server, as before; the installed program ships no ffmpeg, so a
// server that says it has none fails at once with a plain message. For tests, sessionStorage
// (this tab only) "kzds.exportMethod" = "ffmpeg" forces the fallback, "software" skips the
// hardware encoder, "noaac" acts as if there were no AAC encoder.
import type { AppContext, AudioRenderPlan, ServerApiClient } from '../contract/modules.ts';
import type { RenderJob } from '../highlights/types.ts';
import { encodeWav } from '../audio/wav.ts';
import { buildAudioPlan } from './audioplan.ts';
import { createJobSource } from './compositor.ts';
import { videoTimescale } from './mp4/codec.ts';
import { Mp4Muxer, estimateMoovBytes } from './mp4/mux.ts';
import { UploadSink } from './mp4/upload.ts';
import { AAC_BITRATE, H264Encoder, aacSupported, encodeAacLimited, pickH264, type EncodedAudio, type H264Choice } from './mp4/webcodecs.ts';

export interface ExportResult {
  file: string;
  frames: number;
  /** wall-clock seconds the export took */
  seconds: number;
  /** output frames rendered and encoded per wall-clock second */
  fps: number;
  /** false when the video was exported without game sound */
  sound: boolean;
  /** how the video was encoded, e.g. "H.264 High 4.2 (avc1.64002A), hardware, 20.0 Mbit/s" or "ffmpeg" */
  encoder: string;
  /** one line for the player when something is missing from the video (e.g. why it has no sound) */
  note?: string;
}

export interface ExportExtras {
  /** Called after each frame is drawn (e.g. to show it small in the progress dialog). */
  onFrame?: (canvas: HTMLCanvasElement, index: number) => void;
}

/** Sample rate of the exported sound (AAC). */
const AUDIO_RATE = 48000;

/** Done line of a video made without sound because the page has no AAC encoder. */
export const NO_AAC_NOTE = 'No sound: this PC has no AAC sound encoder (on Windows N, the Media Feature Pack adds it).';
const NO_ENCODER_MESSAGE = 'This PC has no H.264 video encoder the program can use, and ffmpeg is not installed, so the video cannot be made.';
const NO_FFMPEG_MESSAGE = 'ffmpeg could not be started, so the video cannot be made.';
/** Encoded bytes allowed to wait for the server before rendering pauses. */
const MAX_UNSENT_BYTES = 48 * 1024 * 1024;

/** A file name the server can use on Windows (no reserved characters). */
export function exportFileName(job: RenderJob): string {
  const base = (job.name || 'highlights').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim();
  return base.slice(0, 120) || 'highlights';
}

function abortError(): Error {
  return new DOMException('The export was cancelled', 'AbortError');
}

/** The frames come from the open demo: stop when another demo was opened since the export began. */
function checkDemo(app: AppContext, tl: AppContext['timeline']): void {
  if (app.timeline !== tl) throw new Error('Another demo was opened during the export.');
}

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
}

type FileApi = Required<Pick<ServerApiClient, 'exportFileBegin' | 'exportFileAppend' | 'exportFileWrite' | 'exportFileFinish' | 'exportFileCancel'>>;

function fileApi(api: ServerApiClient): FileApi | null {
  const a = api as Partial<FileApi>;
  if (!a.exportFileBegin || !a.exportFileAppend || !a.exportFileWrite || !a.exportFileFinish || !a.exportFileCancel) return null;
  return {
    exportFileBegin: a.exportFileBegin.bind(api),
    exportFileAppend: a.exportFileAppend.bind(api),
    exportFileWrite: a.exportFileWrite.bind(api),
    exportFileFinish: a.exportFileFinish.bind(api),
    exportFileCancel: a.exportFileCancel.bind(api),
  };
}

function forcedMethod(): string | null {
  try { return sessionStorage.getItem('kzds.exportMethod'); } catch { return null; }
}

/** Whether the server can run ffmpeg: true / false, or null when the server API cannot tell. */
async function serverFfmpeg(api: ServerApiClient): Promise<boolean | null> {
  if (typeof api.ffmpegAvailable !== 'function') return null;
  try { return await api.ffmpegAvailable(); } catch (err) { console.warn('[clips] could not ask the server about ffmpeg', err); return null; }
}

/** Exports running in this page. */
let running = 0;

/** True while an export is running (a restart for an update would lose it). */
export function exportRunning(): boolean {
  return running > 0;
}

export async function exportJob(
  job: RenderJob,
  app: AppContext,
  onProgress: (fraction: number, label: string) => void,
  signal?: AbortSignal,
  extras: ExportExtras = {},
): Promise<ExportResult> {
  running++;
  try {
    return await exportWithBestMethod(job, app, onProgress, signal, extras);
  } finally {
    running--;
  }
}

async function exportWithBestMethod(
  job: RenderJob,
  app: AppContext,
  onProgress: (fraction: number, label: string) => void,
  signal: AbortSignal | undefined,
  extras: ExportExtras,
): Promise<ExportResult> {
  if (!app.timeline) throw new Error('Open the demo of this highlight before exporting it.');
  if (signal?.aborted) throw abortError();
  const api = fileApi(app.api);
  const forced = forcedMethod();
  let noH264 = false;
  if (api && forced !== 'ffmpeg') {
    onProgress(0, 'Starting the encoder');
    const { fps, crf } = job.output;
    // 4:2:0 H.264 needs even sizes
    const width = job.output.width & ~1, height = job.output.height & ~1;
    const choice = await pickH264(width, height, fps, crf, forced !== 'software');
    const aacOk = !app.audio || (forced !== 'noaac' && await aacSupported(AUDIO_RATE, 2));
    if (signal?.aborted) throw abortError();
    if (choice && aacOk) return exportInPage(job, app, api, choice, onProgress, signal, extras, true);
    const ffmpeg = await serverFfmpeg(app.api);
    if (signal?.aborted) throw abortError();
    if (choice) {
      // H.264 but no AAC: ffmpeg keeps the sound, but only use it when the server has one
      if (ffmpeg === true) {
        console.warn('[clips] no AAC encoder in this page: exporting through ffmpeg on the server');
        return exportWithFfmpeg(job, app, onProgress, signal, extras);
      }
      console.warn('[clips] no AAC encoder in this page and no ffmpeg: exporting the video without sound');
      return exportInPage(job, app, api, choice, onProgress, signal, extras, false);
    }
    noH264 = true;
    if (ffmpeg === false) throw new Error(NO_ENCODER_MESSAGE);
    console.warn('[clips] no H.264 encoder in this page: exporting through ffmpeg on the server');
  }
  try {
    return await exportWithFfmpeg(job, app, onProgress, signal, extras);
  } catch (err) {
    // the server reports a missing ffmpeg when the first frame arrives
    if (/ffmpeg could not start|ENOENT/i.test(String((err as Error)?.message ?? err))) throw new Error(noH264 ? NO_ENCODER_MESSAGE : NO_FFMPEG_MESSAGE);
    throw err;
  }
}

// ------------------------------------------------------------------ sound mix

/** Wall-clock cost of the last exports, to give the sound mix a fair share of the progress bar. */
interface ExportCosts {
  /** seconds of mixing (sound loading included) per second of video */
  mixPerSecond: number;
  /** seconds of rendering + encoding per frame and megapixel */
  framePerMpx: number;
}

const COSTS_KEY = 'kzds.exportCosts';
// measured on the development PC with the HLTV test demo: videos of 28-117 s mixed in 0.009-0.016 s
// per second of video (game sounds already loaded, loading them took 22 ms), and 843 frames of
// 1280x720 took 5.1 s
const DEFAULT_COSTS: ExportCosts = { mixPerSecond: 0.02, framePerMpx: 0.009 };

function loadCosts(): ExportCosts {
  try {
    const c = JSON.parse(localStorage.getItem(COSTS_KEY) ?? 'null') as Partial<ExportCosts> | null;
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
    return { mixPerSecond: ok(c?.mixPerSecond) ? c.mixPerSecond : DEFAULT_COSTS.mixPerSecond, framePerMpx: ok(c?.framePerMpx) ? c.framePerMpx : DEFAULT_COSTS.framePerMpx };
  } catch {
    return { ...DEFAULT_COSTS };
  }
}

/** Remember the measured costs (half the old value, half the new one). */
function rememberCosts(measured: Partial<ExportCosts>): void {
  const c = loadCosts();
  const blend = (old: number, v: number | undefined) => (v !== undefined && Number.isFinite(v) && v > 0 ? old * 0.5 + v * 0.5 : old);
  const next: ExportCosts = { mixPerSecond: blend(c.mixPerSecond, measured.mixPerSecond), framePerMpx: blend(c.framePerMpx, measured.framePerMpx) };
  try { localStorage.setItem(COSTS_KEY, JSON.stringify(next)); } catch { /* storage off */ }
}

/** Share of the progress bar for the sound (mix + encode) before the frames: its expected time
 *  over the expected time of the whole export. */
function soundShare(seconds: number, frames: number, width: number, height: number): number {
  const c = loadCosts();
  const mix = c.mixPerSecond * seconds;
  const video = c.framePerMpx * frames * ((width * height) / 1e6);
  const share = mix / Math.max(1e-6, mix + video);
  return Math.min(0.6, Math.max(0.03, Number.isFinite(share) ? share : 0.1));
}

/** Rejects with an AbortError as soon as `signal` aborts (the work itself is told through the same
 *  signal and stops on its own). */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) { work.catch(() => { /* cancelled */ }); return Promise.reject(abortError()); }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e: unknown) => { signal.removeEventListener('abort', onAbort); reject(signal.aborted ? abortError() : e); },
    );
  });
}

function secondsText(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
}

/**
 * The offline mix of the video's sound. `report` gets 0..1 of this step and a label: loading the
 * game sounds (first export only), then mixing with the mixer's own progress when it gives one,
 * else an estimate from earlier exports. The label always shows the time spent so far.
 * Cancel returns at once.
 */
async function mixSound(app: AppContext, plan: AudioRenderPlan, signal: AbortSignal | undefined, report: (f: number, label: string) => void): Promise<{ buffer: AudioBuffer; seconds: number }> {
  const audio = app.audio!;
  const t0 = performance.now();
  const est = Math.max(0.5, loadCosts().mixPerSecond * plan.duration);
  let loading = true;
  let loadFrac = 0;
  let mixFrac: number | null = null;
  let mixStart = 0;
  const LOAD_PART = 0.2;
  const update = () => {
    const elapsed = secondsText(performance.now() - t0);
    if (loading) {
      report(LOAD_PART * loadFrac, `Loading the game sounds · ${Math.round(loadFrac * 100)}% · ${elapsed}`);
      return;
    }
    if (mixFrac !== null) {
      report(LOAD_PART + (1 - LOAD_PART) * mixFrac, `Mixing the sound · ${Math.round(mixFrac * 100)}% · ${elapsed}`);
    } else {
      // no progress from the mixer: fill towards the expected time, never to the end
      const guess = Math.min(0.9, (performance.now() - mixStart) / 1000 / est);
      report(LOAD_PART + (1 - LOAD_PART) * guess, `Mixing the sound · ${elapsed}`);
    }
  };
  const timer = setInterval(update, 250);
  try {
    update();
    await untilAborted(audio.preload((f) => { loadFrac = Math.min(1, Math.max(0, f)); }), signal);
    loading = false;
    mixStart = performance.now();
    update();
    const buffer = await untilAborted(audio.renderOffline(plan, {
      signal,
      onProgress: (f) => { if (Number.isFinite(f)) mixFrac = Math.min(1, Math.max(mixFrac ?? 0, f)); },
    }), signal);
    if (signal?.aborted) throw abortError();
    return { buffer, seconds: (performance.now() - t0) / 1000 };
  } finally {
    clearInterval(timer);
  }
}

// ------------------------------------------------------------------ in the page (WebCodecs)

async function exportInPage(
  job: RenderJob,
  app: AppContext,
  api: FileApi,
  choice: H264Choice,
  onProgress: (fraction: number, label: string) => void,
  signal: AbortSignal | undefined,
  extras: ExportExtras,
  /** false: the page has no AAC encoder, the video is made without sound */
  withSound: boolean,
): Promise<ExportResult> {
  const tl = app.timeline!;
  const { fps } = job.output;
  const width = choice.config.width, height = choice.config.height;
  const source = createJobSource(job, app, { pixelRatio: 1, blend: () => 'full' });
  const t0 = performance.now();
  let id: string | null = null;
  let finished = false;
  let encoder: H264Encoder | null = null;
  let sink: UploadSink | null = null;
  try {
    if (source.duration <= 0) throw new Error('There is nothing to export: every clip is empty.');
    const frames = Math.max(1, Math.round(source.duration * fps));

    // The sound first: it is small once encoded and is interleaved with the video in the file.
    // It gets the share of the bar its time is expected to take (from earlier exports).
    let audio: EncodedAudio | null = null;
    let mixSeconds: number | undefined;
    const share = app.audio && withSound ? soundShare(source.duration, frames, width, height) : 0.01;
    if (app.audio && withSound) {
      checkDemo(app, tl);
      const plan = buildAudioPlan(job, source.plan, tl, AUDIO_RATE);
      const mixed = await mixSound(app, plan, signal, (f, label) => onProgress(share * 0.92 * f, label));
      mixSeconds = mixed.seconds;
      onProgress(share * 0.92, 'Encoding the sound');
      const encoded = await encodeAacLimited(mixed.buffer, AAC_BITRATE, signal);
      if (encoded.passes > 1 || encoded.overs) console.info(`[clips] sound encoded ${encoded.passes} time${encoded.passes === 1 ? '' : 's'} to keep it below full scale; ${encoded.overs < 0 ? 'not checked' : `${encoded.overs} decoded samples over`}`);
      audio = encoded;
    } else if (!app.audio) {
      console.warn('[clips] no audio module: exporting the video without sound');
    }
    if (signal?.aborted) throw abortError();

    const begin = await api.exportFileBegin({
      name: exportFileName(job),
      info: `${width}x${height} ${fps} fps, ${frames} frames, ${choice.label}${audio ? `, AAC ${AAC_BITRATE / 1000} kbit/s` : ', no sound'}`,
    });
    const fileId = begin.id;
    id = fileId;
    sink = new UploadSink({
      append: (at, data) => api.exportFileAppend(fileId, at, data),
      write: (at, data) => api.exportFileWrite(fileId, at, data),
    });
    const timescale = videoTimescale(fps);
    const muxer = new Mp4Muxer({
      sink,
      // room for the moov before the samples, so players can start without the end of the file
      reserveMoov: estimateMoovBytes({ videoFrames: frames, audioFrames: audio?.samples.length ?? 0, seconds: frames / fps }),
      video: { width, height, timescale, frameDuration: Math.round(timescale / fps) },
      audio: audio ? {
        sampleRate: audio.sampleRate,
        channels: audio.channels,
        description: audio.description,
        editStart: audio.priming,
        // exactly as long as the video
        editDuration: Math.round((frames / fps) * audio.sampleRate),
      } : null,
    });
    if (audio) {
      for (const s of audio.samples) muxer.addAudio(s);
      muxer.endTrack('audio');
      audio.samples = [];
    }

    encoder = new H264Encoder(choice, fps, timescale, (sample, avcC, color) => {
      if (avcC) muxer.setVideoDescription(avcC, color);
      muxer.addVideo(sample);
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('2D canvas is not available');

    const loopStart = performance.now();
    let lastReport = 0;
    const p0 = share, p1 = 0.98;
    for (let n = 0; n < frames; n++) {
      if (signal?.aborted) throw abortError();
      if (sink.error) throw sink.error;
      checkDemo(app, tl);
      source.draw(ctx, width, height, n / fps);
      extras.onFrame?.(canvas, n);
      await encoder.encode(canvas, n);
      await sink.room(MAX_UNSENT_BYTES);
      const now = performance.now();
      if (now - lastReport > 200 || n === frames - 1) {
        lastReport = now;
        const rate = (n + 1) / Math.max(1e-3, (now - loopStart) / 1000);
        onProgress(p0 + (p1 - p0) * ((n + 1) / frames), `Frame ${n + 1} of ${frames} · ${rate.toFixed(1)} frames/s · ${formatEta((frames - n - 1) / rate)} left`);
      }
    }
    onProgress(p1, 'Finishing the video');
    await encoder.flush();
    if (signal?.aborted) throw abortError();
    const videoSeconds = (performance.now() - loopStart) / 1000;
    if (encoder.outputs !== frames) console.warn(`[clips] the video encoder gave ${encoder.outputs} frames for ${frames}`);
    encoder.close();
    encoder = null;
    muxer.endTrack('video');
    onProgress(0.99, 'Writing the MP4');
    const summary = muxer.finish();
    await sink.close();
    if (signal?.aborted) throw abortError();
    const { file } = await api.exportFileFinish(fileId);
    finished = true;
    const seconds = (performance.now() - t0) / 1000;
    const rate = frames / videoSeconds;
    console.info(`[clips] ${file}: ${frames} frames ${width}x${height} @ ${fps}, ${choice.label}, ${audio ? `sound ${audio.channels} ch (encoder delay ${audio.priming})` : 'no sound'}, ${(summary.bytes / 1e6).toFixed(1)} MB in ${sink.requests} requests, moov ${summary.moovBytes} bytes at the ${summary.moovAtStart ? 'start' : 'end'}, ${rate.toFixed(1)} frames/s`);
    rememberCosts({ mixPerSecond: mixSeconds !== undefined ? mixSeconds / source.duration : undefined, framePerMpx: videoSeconds / (frames * ((width * height) / 1e6)) });
    const note = app.audio && !withSound ? NO_AAC_NOTE : undefined;
    onProgress(1, `Done: ${frames} frames at ${rate.toFixed(1)} frames/s${note ? `. ${note}` : ''}`);
    return { file, frames, seconds, fps: rate, sound: !!audio, encoder: choice.label, note };
  } finally {
    source.dispose();
    encoder?.close();
    if (id && !finished) {
      sink?.abort();
      try { await api.exportFileCancel(id); } catch (err) { console.warn('[clips] export cancel failed', err); }
    }
  }
}

// ------------------------------------------------------------------ fallback: ffmpeg on the server

/** Uploads kept in flight at once (JPEG encoding + HTTP). */
const MAX_IN_FLIGHT = 4;
const JPEG_QUALITY = 0.92;

function canvasToBlob(c: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('The frame could not be encoded as JPEG'))), type, quality);
  });
}

/** Sends the frames as JPEG to the local server (ffmpeg encodes H.264 there), renders the sound
 *  track offline and sends it as WAV, then asks the server to finish the MP4. */
async function exportWithFfmpeg(
  job: RenderJob,
  app: AppContext,
  onProgress: (fraction: number, label: string) => void,
  signal: AbortSignal | undefined,
  extras: ExportExtras,
): Promise<ExportResult> {
  const tl = app.timeline!;
  const { width, height, fps, crf } = job.output;
  const source = createJobSource(job, app, { pixelRatio: 1, blend: () => 'full' });
  const frames = Math.max(1, Math.round(source.duration * fps));
  if (source.duration <= 0) { source.dispose(); throw new Error('There is nothing to export: every clip is empty.'); }
  if (signal?.aborted) { source.dispose(); throw abortError(); }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) { source.dispose(); throw new Error('2D canvas is not available'); }

  onProgress(0, 'Starting ffmpeg');
  let id: string;
  try {
    ({ id } = await app.api.exportBegin({ name: exportFileName(job), width, height, fps, frameFormat: 'jpeg', crf }));
  } catch (err) {
    source.dispose();
    throw err;
  }
  let finished = false;
  const t0 = performance.now();
  // the sound is mixed after the frames; it gets the share of the bar its time is expected to take
  const share = app.audio ? soundShare(source.duration, frames, width, height) : 0;
  const framesEnd = 0.96 - share;
  try {
    const inflight = new Set<Promise<void>>();
    let failure: unknown = null;
    let lastReport = 0;
    for (let n = 0; n < frames; n++) {
      if (signal?.aborted) throw abortError();
      if (failure) throw failure;
      checkDemo(app, tl);
      source.draw(ctx, width, height, n / fps);
      extras.onFrame?.(canvas, n);
      const p: Promise<void> = canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY)
        .then((blob) => app.api.exportFrame(id, n, blob))
        .catch((err: unknown) => { failure ??= err; })
        .finally(() => { inflight.delete(p); });
      inflight.add(p);
      while (inflight.size >= MAX_IN_FLIGHT) await Promise.race(inflight);
      const now = performance.now();
      if (now - lastReport > 200 || n === frames - 1) {
        lastReport = now;
        const elapsed = (now - t0) / 1000;
        const rate = (n + 1) / Math.max(1e-3, elapsed);
        onProgress(framesEnd * ((n + 1) / frames), `Frame ${n + 1} of ${frames} · ${rate.toFixed(1)} frames/s · ${formatEta((frames - n - 1) / rate)} left`);
      }
    }
    await Promise.all(inflight);
    if (failure) throw failure;
    if (signal?.aborted) throw abortError();
    const videoSeconds = (performance.now() - t0) / 1000;

    let sound = false;
    checkDemo(app, tl);
    if (app.audio) {
      const plan = buildAudioPlan(job, source.plan, tl, AUDIO_RATE);
      const { buffer } = await mixSound(app, plan, signal, (f, label) => onProgress(framesEnd + share * f, label));
      if (signal?.aborted) throw abortError();
      const wav = encodeWav(buffer);
      onProgress(0.96, 'Sending the sound track');
      await app.api.exportAudio(id, wav);
      sound = true;
    } else {
      console.warn('[clips] no audio module: exporting the video without sound');
    }
    if (signal?.aborted) throw abortError();
    onProgress(0.97, 'Finishing the MP4');
    const { file } = await app.api.exportEnd(id);
    finished = true;
    const seconds = (performance.now() - t0) / 1000;
    onProgress(1, `Done: ${frames} frames at ${(frames / videoSeconds).toFixed(1)} frames/s`);
    return { file, frames, seconds, fps: frames / videoSeconds, sound, encoder: 'ffmpeg' };
  } finally {
    source.dispose();
    if (!finished) {
      try { await app.api.exportCancel(id); } catch (err) { console.warn('[clips] export cancel failed', err); }
    }
  }
}
