// Game sound test page: renders 10 s of a real demo with module E's GameAudio and reports peak,
// RMS and the number of sounds mixed, then checks slow motion, fast-forward muting, the fade at a
// cut, determinism, the WAV writer, and the speed, progress and cancel of a long mix. Everything is rendered with
// OfflineAudioContext into memory: this page never plays sound out loud.
import { HttpGameFS } from '../src/core/gamefs.ts';
import type { DemoTimeline, ShotEvent, SoundEvent } from '../src/contract/types.ts';
import type { AudioRenderPlan, AudioSegment, Listener } from '../src/contract/modules.ts';
import { GameAudio } from '../src/audio/gameaudio.ts';
import { decodeWav, encodeWav } from '../src/audio/wav.ts';
import { makeFakeTimeline } from '../src/hud/fake-timeline.ts';

// A live AudioContext would reach the speakers. Make any attempt fail loudly instead.
for (const name of ['AudioContext', 'webkitAudioContext']) {
  Object.defineProperty(window, name, {
    configurable: true,
    value: class { constructor() { throw new Error('test/audio.ts must not open a live AudioContext'); } },
  });
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const out = $<HTMLDivElement>('out');
const log = (s: string) => { out.textContent += s + '\n'; };
const RATE = 48000;
const LENGTH = 10;

// ------------------------------------------------------------------ demo

async function loadTimeline(): Promise<{ tl: DemoTimeline; name: string }> {
  const q = new URLSearchParams(location.search);
  if (!q.has('fake')) {
    try {
      const demoPath = '/src/demo/index.ts';
      const mod = await import(/* @vite-ignore */ demoPath) as {
        parseDemo: (b: Uint8Array, o?: unknown) => unknown; createTimeline: (d: unknown) => DemoTimeline;
      };
      const list = await (await fetch('/api/demos')).json() as { name: string; path: string }[];
      const want = q.get('demo');
      const pick = (want ? list.find((d) => d.name.startsWith(want)) : undefined) ?? list[0];
      if (!pick) throw new Error('no demos listed by /api/demos');
      const bytes = new Uint8Array(await (await fetch(`/api/demo?path=${encodeURIComponent(pick.path)}`)).arrayBuffer());
      const t0 = performance.now();
      const tl = mod.createTimeline(mod.parseDemo(bytes, { fileName: pick.name }));
      log(`demo ${pick.name}: parsed in ${(performance.now() - t0).toFixed(0)} ms, ${tl.sounds.length} sound events, ${tl.shots.length} shots, ${tl.rounds.length} rounds`);
      return { tl, name: pick.name };
    } catch (e) {
      log(`real demo not available (${(e as Error).message}); using the fake timeline`);
    }
  }
  // fake: the recorder (slot 1) fires 4 shots, a team mate 300 units to the front-left fires,
  // an enemy 900 units away fires an AWP, footsteps of the team mate
  const now = 5;
  const base = makeFakeTimeline(now);
  const shots: ShotEvent[] = [...base.shots];
  for (let i = 0; i < 6; i++) shots.push({ time: 6 + i * 0.11, slot: 2, weapon: 'ak47', origin: [300, 120, 36], angles: [0, 0, 0] });
  shots.push({ time: 8, slot: 3, weapon: 'awp', origin: [900, -200, 36], angles: [0, 0, 0] });
  const sounds: SoundEvent[] = [];
  for (let i = 0; i < 12; i++) {
    sounds.push({
      time: 1 + i * 0.3, entity: 2, channel: 4, sample: `player/pl_step${(i % 4) + 1}.wav`, volume: 0.5, attenuation: 0.8,
      pitch: 100, origin: [300, 120, 0], stop: false, local: false,
    });
  }
  return { tl: { ...base, shots, sounds }, name: 'fake timeline' };
}

// ------------------------------------------------------------------ plans

/** Listener = the demo's own camera (recorder or the player they spectate); cached per 10 ms. */
function listenerFor(tl: DemoTimeline): (demoTime: number) => Listener {
  const cache = new Map<number, Listener>();
  const recorder = tl.info.recorderSlot;
  return (demoTime) => {
    const key = Math.round(demoTime * 100);
    let l = cache.get(key);
    if (l) return l;
    const t = key / 100;
    const pov = tl.sample(t).pov;
    if (pov) {
      const slot = pov.viewEntity >= 1 && pov.viewEntity <= tl.info.maxClients ? pov.viewEntity : recorder;
      l = { origin: pov.origin, angles: pov.angles, slot };
    } else {
      const p = tl.playerAt(recorder, t);
      l = p ? { origin: [p.origin[0], p.origin[1], p.origin[2] + 17], angles: p.viewAngles, slot: recorder }
        : { origin: [0, 0, 0], angles: [0, 0, 0], slot: null };
    }
    cache.set(key, l);
    return l;
  };
}

function segment(outStart: number, outEnd: number, demoStart: number, speed: number, gain: number, lis: (t: number) => Listener): AudioSegment {
  return {
    outStart, outEnd, gain,
    demoAt: (u) => demoStart + (u - outStart) * speed,
    listenerAt: (u) => lis(demoStart + (u - outStart) * speed),
  };
}

function plan(segments: AudioSegment[]): AudioRenderPlan {
  return { sampleRate: RATE, duration: LENGTH, segments };
}

// ------------------------------------------------------------------ measuring

function rmsOf(buf: AudioBuffer, from: number, to: number): number {
  const a = Math.max(0, Math.floor(from * buf.sampleRate)), b = Math.min(buf.length, Math.ceil(to * buf.sampleRate));
  let s = 0, n = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = a; i < b; i++) { s += d[i] * d[i]; n++; }
  }
  return n ? Math.sqrt(s / n) : 0;
}

function peakOf(buf: AudioBuffer): number {
  let p = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) p = Math.max(p, Math.abs(v));
  return p;
}

/** FNV-1a over the raw float bits of every sample. */
function checksum(buf: AudioBuffer): string {
  let h = 0x811c9dc5;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const u = new Uint32Array(buf.getChannelData(c).slice().buffer);
    for (let i = 0; i < u.length; i++) { h ^= u[i]; h = Math.imul(h, 0x01000193); }
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const db = (v: number) => (v > 0 ? `${(20 * Math.log10(v)).toFixed(1)} dBFS` : '-inf dBFS');
const f3 = (v: number) => v.toFixed(4);

// ------------------------------------------------------------------ drawing

function drawWave(buf: AudioBuffer, events: { t: number; color: string }[]): void {
  const cv = $<HTMLCanvasElement>('wave');
  const g = cv.getContext('2d')!;
  const W = cv.width, H = cv.height, half = H / 2;
  g.fillStyle = '#101010';
  g.fillRect(0, 0, W, H);
  for (const e of events) {
    g.fillStyle = e.color;
    g.fillRect(Math.floor((e.t / LENGTH) * W), 0, 1, 8);
    g.fillRect(Math.floor((e.t / LENGTH) * W), H - 8, 1, 8);
  }
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    const mid = c === 0 ? half / 2 : half + half / 2;
    const amp = half / 2 - 10;
    g.fillStyle = c === 0 ? '#9fd07a' : '#7ac0d0';
    const per = d.length / W;
    for (let x = 0; x < W; x++) {
      let lo = 0, hi = 0;
      const a = Math.floor(x * per), b = Math.floor((x + 1) * per);
      for (let i = a; i < b; i++) { const v = d[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      g.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
    }
    g.fillStyle = '#444';
    g.fillRect(0, mid, W, 1);
  }
  g.fillStyle = '#888';
  g.font = '11px Consolas, monospace';
  for (let s = 0; s <= LENGTH; s++) g.fillText(`${s}s`, Math.min(W - 20, (s / LENGTH) * W + 2), half - 2);
}

// ------------------------------------------------------------------ run

const fs = new HttpGameFS();
const { tl, name } = await loadTimeline();
const audio = new GameAudio(fs, tl);
const lis = listenerFor(tl);
log(`events: ${JSON.stringify(audio.summary())}`);

const tp = performance.now();
let lastPct = -1;
await audio.preload((f) => {
  const pct = Math.floor(f * 10) * 10;
  if (pct !== lastPct) { lastPct = pct; document.title = `loading sounds ${pct}%`; }
});
const sum = audio.summary();
log(`preload: ${(performance.now() - tp).toFixed(0)} ms, ${sum.loaded} of ${sum.samples} samples found and decoded`);

// window: from ?start=, else 4 s before the recorder's first kill (shots + a kill in the window)
const q = new URLSearchParams(location.search);
const firstKill = tl.kills.find((k) => k.killer === tl.info.recorderSlot) ?? tl.kills[0];
let start = q.has('start') ? Number(q.get('start')) : firstKill ? firstKill.time - 4 : tl.info.startTime;
start = Math.max(tl.info.startTime, Math.min(start, tl.info.endTime - LENGTH));
$<HTMLInputElement>('start').value = start.toFixed(1);

async function run(): Promise<void> {
  out.textContent = out.textContent!.split('\n--- render')[0] + '\n';
  const t0 = performance.now();
  log(`--- render of ${name}, demo ${start.toFixed(2)} .. ${(start + LENGTH).toFixed(2)} s, ${RATE} Hz stereo`);
  const inWin = audio.events.filter((e) => e.time >= start && e.time < start + LENGTH);
  const bySource: Record<string, number> = {};
  for (const e of inWin) bySource[e.source] = (bySource[e.source] ?? 0) + 1;
  const kills = tl.kills.filter((k) => k.time >= start && k.time < start + LENGTH);
  log(`events in the window: ${inWin.length} ${JSON.stringify(bySource)}; kills in the window: ${kills.length}`);

  // 1. normal speed
  const normal = plan([segment(0, LENGTH, start, 1, 1, lis)]);
  const a = await audio.renderOffline(normal);
  const sa = audio.lastStats!;
  const lr = [rmsOfChannel(a, 0), rmsOfChannel(a, 1)];
  log(`normal speed: ${sa.sounds} sounds mixed, ${sa.skippedMissing} skipped (sample missing), peak ${f3(sa.peak)} (${db(sa.peak)}), ` +
    `RMS ${f3(sa.rms)} (${db(sa.rms)}), left RMS ${f3(lr[0])} / right RMS ${f3(lr[1])}, render ${sa.durationMs.toFixed(0)} ms`);
  drawWave(a, inWin.map((e) => ({
    t: e.time - start,
    color: e.source === 'shot' ? '#e8b04a' : e.source === 'radio' ? '#e070d0' : '#7fb3e0',
  })));

  // 2. determinism: the same plan again
  const a2 = await audio.renderOffline(normal);
  const dif = compare(a, a2);
  log(`same plan twice: checksums ${checksum(a)} / ${checksum(a2)} -> ${checksum(a) === checksum(a2) ? 'identical' : 'DIFFERENT'}` +
    (dif.count ? `; ${dif.count} samples differ, largest difference ${dif.max.toExponential(2)}, first at ${dif.firstTime.toFixed(4)} s` : ''));
  if (dif.count) {
    const w1 = new Int16Array((await encodeWav(a).arrayBuffer()).slice(44));
    const w2 = new Int16Array((await encodeWav(a2).arrayBuffer()).slice(44));
    let n = 0, mx = 0;
    for (let i = 0; i < w1.length; i++) if (w1[i] !== w2[i]) { n++; mx = Math.max(mx, Math.abs(w1[i] - w2[i])); }
    log(`  as 16-bit WAV: ${n} of ${w1.length} samples differ, by at most ${mx} step(s)`);
  }

  // 3. slow motion: 0-3 s normal, 3-7 s at 0.25x (one demo second), 7-10 s normal
  const slow = plan([
    segment(0, 3, start, 1, 1, lis), segment(3, 7, start + 3, 0.25, 1, lis), segment(7, LENGTH, start + 4, 1, 1, lis),
  ]);
  const b = await audio.renderOffline(slow);
  const sb = audio.lastStats!;
  log(`slow motion 0.25x for output 3-7 s: ${sb.sounds} sounds mixed, peak ${f3(sb.peak)}, RMS ${f3(sb.rms)}; ` +
    `RMS 0-3 s ${f3(rmsOf(b, 0, 3))} (normal render ${f3(rmsOf(a, 0, 3))}), RMS 3-7 s ${f3(rmsOf(b, 3, 7))}`);

  // 4. fast forward at 4x: muted
  const ff = await audio.renderOffline(plan([segment(0, LENGTH, start, 4, 1, lis)]));
  const ffPeak = peakOf(ff);
  log(`fast forward 4x: peak ${f3(ffPeak)} (expected 0: sound is muted above 2x)`);
  if (ffPeak > 0) {
    const at = peakTime(ff);
    const near = audio.events.filter((e) => Math.abs(e.time - (start + at * 4)) < 1)
      .map((e) => `${(e.time - start).toFixed(2)} ${e.source} ${e.sample} ent ${e.entity} ch ${e.channel}${e.local ? ' local' : ''}${e.stop ? ' stop' : ''}`);
    log(`  loudest at output ${at.toFixed(4)} s (demo +${(at * 4).toFixed(2)} s); events within 1 s of it:\n    ${near.join('\n    ')}`);
  }

  // 5. a cut: clip 1 alone (0-5 s), the rest empty. Sounds still ringing at 5 s must fade out by 5.2 s
  const cut = await audio.renderOffline(plan([segment(0, 5, start, 1, 1, lis)]));
  log(`cut at 5 s: RMS 4.5-5.0 s ${f3(rmsOf(cut, 4.5, 5))}, 5.0-5.2 s ${f3(rmsOf(cut, 5, 5.2))}, after 5.25 s ${f3(rmsOf(cut, 5.25, LENGTH))}, ` +
    `peak after 5.25 s ${f3(peakAfter(cut, 5.25))}`);

  // 6. segment gain 0.5 (a fade) halves the level before the limiter
  const half = await audio.renderOffline(plan([segment(0, LENGTH, start, 1, 0.5, lis)]));
  log(`segment gain 0.5: RMS ${f3(rmsOf(half, 0, LENGTH))} vs ${f3(rmsOf(a, 0, LENGTH))} at gain 1 (ratio ${(rmsOf(half, 0, LENGTH) / Math.max(1e-9, rmsOf(a, 0, LENGTH))).toFixed(3)})`);

  // 8. the live preview path (update() every animation frame), run on an OfflineAudioContext that
  // pauses every 1/60 s, so it can be measured without a speaker in sight
  for (const rate of [1, 0.5, 4]) {
    const live = await simulateLive(rate, 4);
    const ref = rate === 1 ? rmsOf(a, 0, 4) : rate === 0.5 ? null : 0;
    log(`live update() at ${rate}x, 4 s of output: RMS ${f3(rmsOf(live, 0, 4))}, peak ${f3(peakOf(live))}` +
      (ref !== null ? ` (offline render of the same span: RMS ${f3(ref)})` : ''));
  }

  // 10. a reel-length mix: twelve 10 s clips (each with 1 s of 0.35x slow motion) back to back.
  // Nodes are made per 1 s window, so the time grows with the length, not with sounds x length.
  const clips: AudioSegment[] = [];
  const span = tl.info.endTime - tl.info.startTime - 20;
  for (let i = 0; i < 12; i++) {
    const d = tl.info.startTime + 10 + (span * i) / 12, u = i * 10;
    clips.push(segment(u, u + 4, d, 1, 1, lis), segment(u + 4, u + 4 + 1 / 0.35, d + 4, 0.35, 1, lis), segment(u + 4 + 1 / 0.35, u + 10, d + 5, 1, 1, lis));
  }
  const long: AudioRenderPlan = { sampleRate: RATE, duration: 120, segments: clips };
  let calls = 0, lastF = 0, monotonic = true;
  const tl0 = performance.now();
  await audio.renderOffline(long, { onProgress: (f) => { calls++; if (f < lastF) monotonic = false; lastF = f; } });
  const sl = audio.lastStats!;
  log(`120 s reel mix: ${sl.sounds} sounds in ${(performance.now() - tl0).toFixed(0)} ms, peak ${f3(sl.peak)}, ${calls} progress calls ` +
    `(${monotonic ? 'rising' : 'NOT RISING'}, last ${lastF.toFixed(2)})`);
  const ac = new AbortController();
  const tc = performance.now();
  setTimeout(() => ac.abort(), 200);
  let cancel = 'finished (NOT cancelled)';
  try { await audio.renderOffline(long, { signal: ac.signal }); } catch (e) { cancel = `rejected with ${(e as Error).name} after ${(performance.now() - tc).toFixed(0)} ms`; }
  log(`120 s reel mix cancelled at 200 ms: ${cancel}`);

  // 9. WAV writer
  const wav = encodeWav(a);
  const back = decodeWav(new Uint8Array(await wav.arrayBuffer()));
  let maxErr = 0;
  if (back) {
    const l = a.getChannelData(0), r = a.getChannelData(1);
    for (let i = 0; i < back.data.length; i++) maxErr = Math.max(maxErr, Math.abs(back.data[i] - (l[i] + r[i]) / 2));
  }
  log(`encodeWav: ${wav.size} bytes (expected ${44 + a.length * 4}), read back: ${back ? `${back.sampleRate} Hz, ${back.data.length} frames, max error ${maxErr.toExponential(2)} (mono mix-down)` : 'FAILED'}`);

  const total = performance.now() - t0;
  log(`all renders: ${total.toFixed(0)} ms`);
  document.title = `audio test: ${sa.sounds} sounds, peak ${sa.peak.toFixed(3)}, rms ${sa.rms.toFixed(4)}`;
}

/**
 * Drive GameAudio.update() like the app does (once per 60 Hz frame, demo time advancing at `rate`)
 * on an OfflineAudioContext that suspends at every frame, then return what it rendered.
 */
async function simulateLive(rate: number, seconds: number): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  const live = ctx as unknown as AudioContext; // update() only uses what both contexts share
  const frames = Math.floor(seconds * 60);
  const at = (k: number) => start + (k / 60) * rate;
  for (let k = 1; k < frames; k++) {
    void ctx.suspend(k / 60).then(() => {
      audio.update(live, at(k), true, rate, lis(at(k)));
      void ctx.resume();
    });
  }
  audio.update(live, at(0), true, rate, lis(at(0)));
  const buf = await ctx.startRendering();
  audio.stopAll();
  return buf;
}

function compare(x: AudioBuffer, y: AudioBuffer): { count: number; max: number; firstTime: number } {
  let count = 0, max = 0, first = -1;
  for (let c = 0; c < x.numberOfChannels; c++) {
    const a = x.getChannelData(c), b = y.getChannelData(c);
    for (let i = 0; i < a.length; i++) {
      const d = Math.abs(a[i] - b[i]);
      if (d > 0) { count++; if (d > max) max = d; if (first < 0 || i < first) first = i; }
    }
  }
  return { count, max, firstTime: first < 0 ? 0 : first / x.sampleRate };
}

function rmsOfChannel(buf: AudioBuffer, c: number): number {
  const d = buf.getChannelData(c);
  let s = 0;
  for (const v of d) s += v * v;
  return Math.sqrt(s / d.length);
}

function peakTime(buf: AudioBuffer): number {
  let p = 0, at = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > p) { p = Math.abs(d[i]); at = i; }
  }
  return at / buf.sampleRate;
}

function peakAfter(buf: AudioBuffer, from: number): number {
  let p = 0;
  const a = Math.floor(from * buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = a; i < d.length; i++) p = Math.max(p, Math.abs(d[i]));
  }
  return p;
}


// for poking at it from the devtools console
Object.assign(window, { __audioTest: { audio, tl, lis, segment, plan, peakOf, peakTime, rmsOf, get start() { return start; } } });

$('run').addEventListener('click', () => {
  start = Number($<HTMLInputElement>('start').value);
  void run();
});
await run();
