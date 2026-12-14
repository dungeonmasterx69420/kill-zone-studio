// Game sound for playback and export, from the user's own game files.
//
// Sources, merged into one list in demo time (see catalog.ts):
//  - tl.sounds: svc_sound from the server (footsteps of others, hits, deaths, reloads, bomb beeps, ...)
//    and the recorder's own client-side sounds (local = true);
//  - the map's own sounds (svc_spawnstaticsound: crickets, wind, machines), which loop until the
//    server stops them and so are joined in progress wherever playback starts;
//  - the sounds inside the animations of the recorder's weapon in hand, the sounds of the HUD's
//    weapon menu and every radio call the recorder heard (ownsounds.ts);
//  - tl.shots: weapon fire, which the client plays itself from the event scripts;
//  - the radio lines the server sends with SendAudio (round start / end, bomb planted / defused);
//  - what the client makes on its own from the map (worldsounds.ts): bullets landing, ricochets,
//    shells and broken pieces bouncing, the bang of an explosion. Added while preloading.
//
// Mixing follows the GoldSrc engine (SND_Spatialize): volume falls linearly to 0 at
// 1000 / attenuation units, left/right gains are (1 - dist) * (1 -/+ dot(listener right, direction)),
// sounds of the listener's own entity play centred at full volume, a new sound on the same
// entity + channel cuts the previous one (not on CHAN_AUTO and CHAN_STATIC, which take any free
// channel), SND_STOP stops the sound file it names.
import type { GameFS } from '../core/gamefs.ts';
import { angleVectors } from '../core/goldsrc.ts';
import type { AudioRenderPlan, AudioSegment, GameAudioApi, Listener, MapModel } from '../contract/modules.ts';
import type { DemoTimeline, SoundEvent, Vec3 } from '../contract/types.ts';
import {
  CHAN_AUTO, CHAN_STATIC, CHAN_WEAPON, fireSamples, fireSound, loopPhase, parseSentences, radioEvents, recorderSilenced, silences,
  SOUND_NOMINAL_CLIP_DIST, type PlannedSound,
} from './catalog.ts';
import { commandSounds, radioSounds, viewModelNames, viewModelSounds, weaponMenuSounds, type AnimSequence } from './ownsounds.ts';
import { readCvars } from '../hud/formats.ts';
import { parseMdl } from '../formats/mdl.ts';
import { decodeWav } from './wav.ts';
import { worldSounds } from './worldsounds.ts';
import { TextureTypes } from '../render/bullets.ts';

/** Master level before the user's volume: leaves headroom for several sounds at once. */
const BASE_GAIN = 0.7;
/** Live preview: sounds are scheduled this far ahead (seconds of output time). */
const LOOKAHEAD = 0.15;
/** Looping samples (cue chunk) are stopped after this long if nothing stops them. */
const MAX_LOOP = 20;
/** Export: sounds that began this long before a clip starts are joined in progress. */
const PRE_ROLL = 0.6;
/** Export: at a cut between clips, sounds still ringing fade out over this time. */
const CUT_FADE = 0.2;
/** Export: a sound's audibility at its start is taken from the listener this long before it (one frame of a demo). */
const START_FRAME = 0.012;
/** Automation step for moving sources / listener and slow motion in exports. */
const AUTOMATION_STEP = 1 / 50;
/**
 * Export: a sound's nodes are made in the window of this many output seconds before it starts
 * (the render stops with ctx.suspend at every window) and disconnected after it ends. Nodes that are
 * connected but not playing still cost time in every 128-sample block, so making them all up
 * front made the mix time grow with sounds x length.
 */
const NODE_WINDOW = 1;
/** Export: the stop before a window comes this early (suspend times snap to 128-sample blocks). */
const NODE_LEAD = 0.05;

interface Graph { master: GainNode; merger: ChannelMergerNode; limiter: DynamicsCompressorNode }

/** Options of renderOffline: progress (0..1 of the mix) and cancel. */
export interface OfflineRenderOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

/** One sound of an export, planned in output time before any node exists. */
interface OffVoice {
  ev: PlannedSound;
  buf: AudioBuffer;
  loopStart: number | undefined;
  start: number;            // output time the source starts
  offset: number;           // seconds into the buffer at the start
  end: number;              // output time the source stops (moved earlier by cuts)
  /** Automation points: the first is set, the rest are linear ramps. */
  times: number[];
  rates: number[];
  left: number[];
  right: number[];
  /** Fades to silence from the channel rule and clip cuts, in the order they were decided. */
  cuts: { at: number; fade: number }[];
  /** Cut at the moment it starts: never heard, no nodes. */
  killed: boolean;
}

interface OffNodes { v: OffVoice; src: AudioBufferSourceNode; gl: GainNode; gr: GainNode }

/** Linear up to 0.9, then bends smoothly towards 1.0 (instead of hard clipping). */
function softKnee(v: number): number {
  const a = Math.abs(v);
  return a <= 0.9 ? v : Math.sign(v) * (0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1));
}

/**
 * WaveShaper curve for softKnee over -2..2 (the shaper's -1..1 input is the signal halved first):
 * the compressor's attack and make-up gain let fast transients overshoot 1.0 by about 20 %.
 */
function softClipCurve(): Float32Array<ArrayBuffer> {
  const n = 8193;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = softKnee(2 * (-1 + (2 * i) / (n - 1)));
  return c;
}

interface LiveVoice {
  ev: PlannedSound;
  src: AudioBufferSourceNode;
  gl: GainNode;
  gr: GainNode;
  ended: boolean;
}

export interface OfflineStats {
  sounds: number;          // sounds mixed
  skippedMissing: number;  // events whose sample is not in the game files
  peak: number;            // 0..1 of the finished mix
  rms: number;
  durationMs: number;      // wall time of the render
}

function sub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }

/** Index of the first element >= t. */
function lowerBound(a: Float64Array, t: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < t) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * S_StartDynamicSound: a sound that cannot be heard at the moment it starts (both ears under one
 * step of the engine's 0..255 volume) is never played, also when the listener comes closer while
 * it would still ring. The map's own sounds and everything else on CHAN_STATIC are kept: the
 * engine goes on placing those.
 */
function unheardAtStart(ev: PlannedSound, left: number, right: number): boolean {
  if (ev.channel === CHAN_STATIC || ev.ambient) return false;
  const step = 1 / 255;
  return left * ev.volume < step && right * ev.volume < step;
}

function normalizeSample(s: string): string {
  let n = s.replace(/\\/g, '/').trim();
  if (n.startsWith('!')) return n.toUpperCase();
  n = n.toLowerCase().replace(/^\/+/, '').replace(/^sound\//, '');
  if (n.startsWith('*')) n = n.slice(1);    // "*" = streaming flag in some sound names
  return n;
}

export class GameAudio implements GameAudioApi {
  private fs: GameFS;
  private tl: DemoTimeline;
  private map: MapModel | null;
  /** Every sound of the demo in time order (the client-made ones join in preload). */
  events: PlannedSound[];
  private times: Float64Array;
  private buffers = new Map<string, AudioBuffer | null>();
  private loopStarts = new Map<string, number>();
  private sentences: Map<string, string[]> | null = null;
  /** Sentences made up for spk commands of several words (their name -> sound files). */
  private spoken = new Map<string, string[]>();
  private volume = 1;
  private graphs = new WeakMap<BaseAudioContext, Graph>();
  private liveCtx: AudioContext | null = null;
  private voices: LiveVoice[] = [];
  private cursor = 0;
  private lastTime: number | null = null;
  private preloaded: Promise<void> | null = null;
  /** The map's looping sounds and the demo time each one is stopped (known once the files are read). */
  private loops: { ev: PlannedSound; until: number }[] = [];
  /** Numbers from the last renderOffline (for tests and the export log). */
  lastStats: OfflineStats | null = null;

  constructor(fs: GameFS, tl: DemoTimeline, map: MapModel | null = null) {
    this.fs = fs;
    this.tl = tl;
    this.map = map;
    this.events = this.buildEvents();
    this.times = Float64Array.from(this.events, (e) => e.time);
  }

  // ------------------------------------------------------------------ event list

  private buildEvents(): PlannedSound[] {
    const tl = this.tl;
    const out: PlannedSound[] = [];
    const recorder = tl.info.recorderSlot;
    let hasRadio = false;
    for (const s of tl.sounds as readonly SoundEvent[]) {
      if (!s.sample) continue;
      const sample = normalizeSample(s.sample);
      if (sample.startsWith('radio/') || sample.startsWith('!MRAD')) hasRadio = true;
      let stop = s.stop;
      if (s.ambient && !stop) {
        // a change to a map sound that is playing: turning it down to nothing is a stop, the rest is left out
        if (s.changeVolume && s.volume <= 0) stop = true;
        else if (s.changeVolume || s.changePitch || s.volume <= 0) continue;
      }
      const ev: PlannedSound = {
        time: s.time, entity: s.entity, channel: s.channel, sample, volume: s.volume, attenuation: s.attenuation,
        pitch: s.pitch || 100, origin: s.origin, stop, local: s.local, global: false, source: s.ambient ? 'ambient' : 'svc_sound',
      };
      if (s.ambient) ev.ambient = true;
      out.push(ev);
    }
    // weapon fire from the shots, unless the demo already carries that fire sound
    const fire = new Set(fireSamples(new Set(tl.shots.map((s) => s.weapon))));
    const fireTimes = new Map<number, number[]>();
    for (const e of out) {
      if (!fire.has(e.sample) || e.stop) continue;
      const who = e.local ? recorder : e.entity;
      let a = fireTimes.get(who);
      if (!a) fireTimes.set(who, (a = []));
      a.push(e.time);
    }
    for (const shot of tl.shots) {
      const known = fireTimes.get(shot.slot);
      if (known && known.some((t) => Math.abs(t - shot.time) < 0.05)) continue;
      // the shot's own silencer flag (weapon event args); the recorder's view model when it is missing
      const silenced = shot.silenced ?? (shot.slot === recorder ? recorderSilenced(tl, shot.weapon, shot.time) : null);
      const f = fireSound(shot.weapon, shot.time, shot.slot, silenced);
      if (!f) continue;
      out.push({
        time: shot.time, entity: shot.slot, channel: CHAN_WEAPON, sample: f.sample, volume: f.volume, attenuation: f.attenuation,
        pitch: f.pitch, origin: shot.origin, stop: false, local: false, global: false, source: 'shot',
      });
    }
    // radio: the calls the demo holds; a demo without any gets the lines every round has
    const radio = radioSounds(tl);
    if (radio.length) out.push(...radio);
    else if (!hasRadio) out.push(...radioEvents(tl));
    // sounds the server played by command (spk, speak, play)
    const byCommand = commandSounds(tl);
    out.push(...byCommand.sounds);
    this.spoken = byCommand.sentences;
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  /** Counts per source, for logs and tests. */
  summary(): Record<string, number> {
    const c: Record<string, number> = { svc_sound: 0, shot: 0, radio: 0, world: 0, viewmodel: 0, hud: 0, ambient: 0, samples: 0, loaded: 0 };
    for (const e of this.events) c[e.source]++;
    c.samples = this.buffers.size;
    for (const b of this.buffers.values()) if (b) c.loaded++;
    return c;
  }

  // ------------------------------------------------------------------ loading

  preload(onProgress?: (f: number) => void): Promise<void> {
    if (!this.preloaded) this.preloaded = this.loadAll(onProgress);
    return this.preloaded;
  }

  private async loadAll(onProgress?: (f: number) => void): Promise<void> {
    // the client-made sounds first (they need the map and the material list); a tenth of the bar
    try {
      const materials = await this.fs.readText('sound/materials.txt');
      const world = await worldSounds(this.tl, this.map, new TextureTypes(materials), (f) => onProgress?.(f * 0.1));
      this.addEvents(world);
    } catch (err) {
      console.warn('[audio] impact and bounce sounds left out:', (err as Error).message);
    }
    try {
      this.addEvents(await this.weaponInHandSounds());
    } catch (err) {
      console.warn('[audio] sounds of the weapon in hand left out:', (err as Error).message);
    }
    try {
      this.addEvents(weaponMenuSounds(this.tl, await this.fastSwitch()));
    } catch (err) {
      console.warn('[audio] sounds of the weapon menu left out:', (err as Error).message);
    }
    const names = new Set<string>();
    for (const e of this.events) if (!e.stop) names.add(e.sample);
    if ([...names].some((n) => n.startsWith('!'))) {
      const txt = await this.fs.readText('sound/sentences.txt');
      this.sentences = txt ? parseSentences(txt) : new Map();
      for (const [name, words] of this.spoken) this.sentences.set(name, words);
    }
    const list = [...names];
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const name = list[next++];
        await this.loadSample(name);
        done++;
        onProgress?.(0.1 + 0.9 * (done / list.length));
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    const missing = list.filter((n) => !this.buffers.get(n));
    if (missing.length) console.warn(`[audio] ${missing.length} of ${list.length} sounds not found or unreadable:`, missing.slice(0, 20).join(', '));
    this.loops = this.findLoops();
  }

  private addEvents(more: PlannedSound[]): void {
    if (!more.length) return;
    this.stopAll();
    this.events = [...this.events, ...more].sort((a, b) => a.time - b.time);
    this.times = Float64Array.from(this.events, (e) => e.time);
  }

  /** The viewer's hud_fastswitch (autoexec.cfg, config.cfg, userconfig.cfg; the game starts with 0). */
  private async fastSwitch(): Promise<boolean> {
    const fs = this.fs;
    const texts = await Promise.all(['autoexec.cfg', 'config.cfg', 'userconfig.cfg'].map((f) => (fs.readTextIfExists ? fs.readTextIfExists(f) : fs.readText(f).catch(() => null))));
    const v = Number(readCvars(texts).get('hud_fastswitch'));
    return Number.isFinite(v) && v !== 0;
  }

  /** The sounds inside the animations of the recorder's weapon in hand, from the weapon models. */
  private async weaponInHandSounds(): Promise<PlannedSound[]> {
    const models = new Map<string, readonly AnimSequence[]>();
    await Promise.all(viewModelNames(this.tl).map(async (name) => {
      const bytes = await this.fs.read(name);
      if (!bytes) return;
      try { models.set(name, parseMdl(bytes).sequences); } catch { /* not a model file this reader knows */ }
    }));
    return viewModelSounds(this.tl, models);
  }

  /** The map's sounds that loop, each with the demo time the server stops it (Infinity = never). */
  private findLoops(): { ev: PlannedSound; until: number }[] {
    const out: { ev: PlannedSound; until: number }[] = [];
    const ev = this.events;
    for (let i = 0; i < ev.length; i++) {
      const e = ev[i];
      if (!e.ambient || e.stop || !this.loopStarts.has(e.sample) || !this.buffers.get(e.sample)) continue;
      let until = Infinity;
      for (let j = i + 1; j < ev.length; j++) {
        if (ev[j].stop && silences(ev[j], e)) { until = ev[j].time; break; }
      }
      out.push({ ev: e, until });
    }
    return out;
  }

  private async loadSample(name: string): Promise<AudioBuffer | null> {
    if (this.buffers.has(name)) return this.buffers.get(name) ?? null;
    let buf: AudioBuffer | null = null;
    if (name.startsWith('!')) buf = await this.loadSentence(name.slice(1));
    else {
      const pcm = await this.readPcm(name);
      if (pcm) {
        buf = new AudioBuffer({ length: Math.max(1, pcm.data.length), numberOfChannels: 1, sampleRate: pcm.sampleRate });
        buf.copyToChannel(pcm.data, 0);
        if (pcm.loopStart !== null) this.loopStarts.set(name, pcm.loopStart / pcm.sampleRate);
      }
    }
    this.buffers.set(name, buf);
    return buf;
  }

  private async readPcm(name: string) {
    const bytes = await this.fs.read(`sound/${name}`);
    if (!bytes) return null;
    const pcm = decodeWav(bytes);
    if (pcm && pcm.sampleRate >= 3000 && pcm.sampleRate <= 384000) return pcm;
    // not plain PCM (or an odd rate): let the browser decode it
    try {
      const ctx = new OfflineAudioContext(1, 1, 44100);
      const ab = await ctx.decodeAudioData(bytes.slice().buffer);
      const data = new Float32Array(ab.length);
      for (let c = 0; c < ab.numberOfChannels; c++) {
        const d = ab.getChannelData(c);
        for (let i = 0; i < d.length; i++) data[i] += d[i] / ab.numberOfChannels;
      }
      return { sampleRate: ab.sampleRate, data, loopStart: null };
    } catch {
      return null;
    }
  }

  /** "!MRAD_GO" or "!12" (sentence number): the sentence's words joined into one buffer. */
  private async loadSentence(key: string): Promise<AudioBuffer | null> {
    const s = this.sentences;
    if (!s) return null;
    let words = s.get(key);
    if (!words && /^\d+$/.test(key)) words = [...s.values()][Number(key)];
    if (!words) return null;
    const parts = (await Promise.all(words.map((w) => this.readPcm(w)))).filter((p) => !!p);
    if (!parts.length) return null;
    const rate = parts[0].sampleRate;
    const chunks = parts.map((p) => {
      if (p.sampleRate === rate) return p.data;
      const n = Math.round(p.data.length * rate / p.sampleRate);
      const o = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = i * p.sampleRate / rate, i0 = Math.floor(x), f = x - i0;
        o[i] = (p.data[i0] ?? 0) * (1 - f) + (p.data[i0 + 1] ?? 0) * f;
      }
      return o;
    });
    const len = chunks.reduce((a, c) => a + c.length, 0);
    const data = new Float32Array(len);
    let off = 0;
    for (const c of chunks) { data.set(c, off); off += c.length; }
    const buf = new AudioBuffer({ length: Math.max(1, len), numberOfChannels: 1, sampleRate: rate });
    buf.copyToChannel(data, 0);
    return buf;
  }

  // ------------------------------------------------------------------ spatialisation

  private isOwn(ev: PlannedSound, listener: Listener): boolean {
    if (ev.global) return true;
    if (listener.slot === null) return false;
    if (ev.entity === listener.slot && ev.entity > 0) return true;
    return ev.local && listener.slot === this.tl.info.recorderSlot;
  }

  /** Where the sound is at a demo time: players move, so follow their entity like the engine does. */
  private sourceAt(ev: PlannedSound, demoTime: number): Vec3 | null {
    const tl = this.tl;
    const ent = ev.local ? tl.info.recorderSlot : ev.entity;
    if (ent >= 1 && ent <= tl.info.maxClients) {
      const p = tl.playerAt(ent, demoTime);
      if (p && p.present) return p.origin;
    }
    return ev.origin;
  }

  /** GoldSrc SND_Spatialize: [left, right] gains (0..2). */
  private gains(ev: PlannedSound, listener: Listener, demoTime: number): [number, number] {
    if (this.isOwn(ev, listener)) return [1, 1];
    const src = this.sourceAt(ev, demoTime);
    if (!src) return [1, 1];
    const d = sub(src, listener.origin);
    const dist = Math.hypot(d[0], d[1], d[2]);
    const dm = ev.attenuation / SOUND_NOMINAL_CLIP_DIST;
    const fall = 1 - dist * dm;
    if (fall <= 0) return [0, 0];
    let dot = 0;
    if (dist > 0) {
      const right = angleVectors(listener.angles).right;
      dot = (right[0] * d[0] + right[1] * d[1] + right[2] * d[2]) / dist;
    }
    return [fall * (1 - dot), fall * (1 + dot)];
  }

  // ------------------------------------------------------------------ graph

  private graph(ctx: BaseAudioContext): Graph {
    let g = this.graphs.get(ctx);
    if (g) return g;
    const merger = ctx.createChannelMerger(2);
    const master = ctx.createGain();
    master.gain.value = BASE_GAIN * this.volume;
    // a limiter instead of the engine's hard clipping
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 4;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.2;
    const half = ctx.createGain();
    half.gain.value = 0.5;
    const clip = ctx.createWaveShaper();
    clip.curve = softClipCurve();
    clip.oversample = 'none';
    merger.connect(master);
    master.connect(limiter);
    limiter.connect(half);
    half.connect(clip);
    clip.connect(ctx.destination);
    g = { master, merger, limiter };
    this.graphs.set(ctx, g);
    return g;
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, v);
    if (this.liveCtx) {
      const g = this.graphs.get(this.liveCtx);
      if (g) g.master.gain.setTargetAtTime(BASE_GAIN * this.volume, this.liveCtx.currentTime, 0.02);
    }
  }

  // ------------------------------------------------------------------ live preview

  update(ctx: AudioContext, time: number, playing: boolean, rate: number, listener: Listener): void {
    if (this.liveCtx !== ctx) { this.stopAll(); this.liveCtx = ctx; }
    const g = this.graph(ctx);
    if (!playing || rate > 2 || rate <= 0) {
      if (this.voices.length) this.stopVoices(ctx.currentTime);
      this.lastTime = null;
      return;
    }
    const last = this.lastTime;
    const jumped = last === null || time < last - 0.05 || time > last + 0.5 + rate * 0.5;
    if (jumped) {
      if (last !== null) this.stopVoices(ctx.currentTime);
      this.cursor = lowerBound(this.times, time - 0.02);
      // the map's looping sounds that began earlier are joined where they are by now
      for (const l of this.loops) {
        if (l.ev.time < time - 0.02 && l.until > time) this.startVoice(ctx, g, l.ev, ctx.currentTime, rate, listener, time, (time - l.ev.time) * (l.ev.pitch / 100));
      }
    }
    this.lastTime = time;
    const horizon = time + LOOKAHEAD * rate;
    const now = ctx.currentTime;
    while (this.cursor < this.events.length && this.times[this.cursor] < horizon) {
      const ev = this.events[this.cursor++];
      if (ev.time < time - 0.1) continue; // never start sounds that are already over
      const when = now + Math.max(0, (ev.time - time) / rate);
      this.cutChannel(ev, when);
      if (!ev.stop) this.startVoice(ctx, g, ev, when, rate, listener, ev.time, 0);
    }
    // follow moving sources and the turning listener
    this.voices = this.voices.filter((v) => !v.ended);
    for (const v of this.voices) {
      const [l, r] = this.gains(v.ev, listener, time);
      v.gl.gain.setTargetAtTime(l * v.ev.volume, now, 0.03);
      v.gr.gain.setTargetAtTime(r * v.ev.volume, now, 0.03);
      v.src.playbackRate.setTargetAtTime((v.ev.pitch / 100) * rate, now, 0.03);
    }
  }

  /** Start one sound of the live preview at context time `when`, `into` seconds into its file. */
  private startVoice(ctx: AudioContext, g: Graph, ev: PlannedSound, when: number, rate: number, listener: Listener, demoTime: number, into: number): void {
    const buf = this.buffers.get(ev.sample);
    if (!buf) return;
    const loopStart = this.loopStarts.get(ev.sample);
    if (loopStart === undefined && into >= buf.duration) return;
    const [l, r] = this.gains(ev, listener, demoTime);
    if (into === 0 && unheardAtStart(ev, l, r)) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = (ev.pitch / 100) * rate;
    if (loopStart !== undefined) { src.loop = true; src.loopStart = loopStart; src.loopEnd = buf.duration; }
    const gl = ctx.createGain(), gr = ctx.createGain();
    gl.gain.value = l * ev.volume;
    gr.gain.value = r * ev.volume;
    src.connect(gl); src.connect(gr);
    gl.connect(g.merger, 0, 0);
    gr.connect(g.merger, 0, 1);
    const voice: LiveVoice = { ev, src, gl, gr, ended: false };
    src.onended = () => { voice.ended = true; gl.disconnect(); gr.disconnect(); };
    src.start(when, loopStart !== undefined ? loopPhase(into, loopStart, buf.duration) : Math.max(0, into));
    // a looping sound nothing stops ends by itself; the map's own loops play on
    if (src.loop && !ev.ambient) src.stop(when + MAX_LOOP);
    this.voices.push(voice);
  }

  /** The engine's channel rule for the live preview (see silences). */
  private cutChannel(ev: PlannedSound, when: number): void {
    if (!ev.stop && (ev.channel === CHAN_AUTO || ev.channel === CHAN_STATIC)) return;
    for (const v of this.voices) {
      if (v.ended || !silences(ev, v.ev)) continue;
      try { v.src.stop(when); } catch { /* already stopped */ }
    }
  }

  private stopVoices(at: number): void {
    for (const v of this.voices) {
      try {
        v.gl.gain.setTargetAtTime(0, at, 0.01);
        v.gr.gain.setTargetAtTime(0, at, 0.01);
        v.src.stop(at + 0.05);
      } catch { /* already stopped */ }
    }
    this.voices = [];
  }

  stopAll(): void {
    if (this.liveCtx) this.stopVoices(this.liveCtx.currentTime);
    this.voices = [];
    this.lastTime = null;
  }

  // ------------------------------------------------------------------ export

  async renderOffline(plan: AudioRenderPlan, opts: OfflineRenderOptions = {}): Promise<AudioBuffer> {
    const t0 = performance.now();
    const { signal, onProgress } = opts;
    signal?.throwIfAborted();
    await this.preload();
    signal?.throwIfAborted();
    const rate = plan.sampleRate;
    const length = Math.max(1, Math.ceil(plan.duration * rate));

    const segs = [...plan.segments].filter((s) => s.outEnd > s.outStart).sort((a, b) => a.outStart - b.outStart);
    // runs of segments that continue each other in output and demo time (one clip split for slow motion)
    const runs: AudioSegment[][] = [];
    for (const s of segs) {
      const prev = runs.length ? runs[runs.length - 1][runs[runs.length - 1].length - 1] : null;
      const continues = prev && Math.abs(s.outStart - prev.outEnd) < 1e-3 &&
        Math.abs(s.demoAt(s.outStart) - prev.demoAt(prev.outEnd)) < 0.05;
      if (continues) runs[runs.length - 1].push(s);
      else runs.push([s]);
    }

    // 1. every sound's start, stop, cuts and automation, in plain numbers
    let mixed = 0, skipped = 0;
    const voices: OffVoice[] = [];
    for (const run of runs) {
      const res = this.planRun(run, plan.duration, voices);
      mixed += res.mixed;
      skipped += res.skipped;
    }
    signal?.throwIfAborted();

    // 2. one context for the whole mix (the limiter keeps its state across clips); nodes are made
    // window by window while the render is suspended
    const ctx = new OfflineAudioContext(2, length, rate);
    const g = this.graph(ctx);
    g.master.gain.value = BASE_GAIN;
    const game = await this.renderVoices(ctx, g, voices, plan.duration, signal, onProgress);

    // the game mix already went through the soft clipper
    const outL = game.getChannelData(0), outR = game.getChannelData(1);
    let peak = 0, sumSq = 0;
    for (const d of [outL, outR]) {
      for (let i = 0; i < d.length; i++) {
        const v = d[i];
        const av = Math.abs(v);
        if (av > peak) peak = av;
        sumSq += v * v;
      }
    }
    const result = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate });
    result.copyToChannel(outL, 0);
    result.copyToChannel(outR, 1);
    this.lastStats = {
      sounds: mixed, skippedMissing: skipped, peak, rms: Math.sqrt(sumSq / (2 * length)), durationMs: performance.now() - t0,
    };
    onProgress?.(1);
    return result;
  }

  /**
   * Render the planned sounds. Sounds that start in [k, k + 1) windows get their nodes while the
   * render is suspended just before k; sounds that have stopped are disconnected at the same stops.
   * The stops are fixed render frames, so the result is the same every time.
   */
  private renderVoices(ctx: OfflineAudioContext, g: Graph, all: OffVoice[], duration: number,
    signal: AbortSignal | undefined, onProgress: ((f: number) => void) | undefined): Promise<AudioBuffer> {
    const order = all.filter((v) => !v.killed).sort((a, b) => a.start - b.start);
    const live: OffNodes[] = [];
    let next = 0;
    let aborted = false;
    const makeUpTo = (until: number) => {
      while (next < order.length && order[next].start < until) live.push(this.makeVoice(ctx, g, order[next++]));
    };
    const dropEnded = (now: number) => {
      let w = 0;
      for (const n of live) {
        if (n.v.end <= now) { n.gl.disconnect(); n.gr.disconnect(); n.src.disconnect(); }
        else live[w++] = n;
      }
      live.length = w;
    };
    const ctxEnd = ctx.length / ctx.sampleRate;
    const abortRest = () => {
      aborted = true;
      for (const n of live) { n.gl.disconnect(); n.gr.disconnect(); n.src.disconnect(); }
      live.length = 0;
      next = order.length;
    };
    const stopAt = (k: number) => {
      const t = k * NODE_WINDOW - NODE_LEAD;
      if (t >= ctxEnd - 0.01 || next >= order.length) return;
      void ctx.suspend(t).then(() => {
        if (signal?.aborted) abortRest();
        if (!aborted) {
          dropEnded(t);
          makeUpTo((k + 1) * NODE_WINDOW);
          onProgress?.(Math.min(0.99, t / Math.max(1e-6, duration)));
          stopAt(k + 1);
        }
        void ctx.resume();
      });
    };
    makeUpTo(NODE_WINDOW);
    stopAt(1);
    const done = ctx.startRendering();
    if (!signal) return done;
    return new Promise<AudioBuffer>((resolve, reject) => {
      const onAbort = () => { abortRest(); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); };
      signal.addEventListener('abort', onAbort, { once: true });
      done.then((b) => {
        signal.removeEventListener('abort', onAbort);
        if (aborted) reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        else resolve(b);
      }, reject);
    });
  }

  /** Nodes of one planned sound, with its whole automation, start and stop. */
  private makeVoice(ctx: OfflineAudioContext, g: Graph, v: OffVoice): OffNodes {
    const src = ctx.createBufferSource();
    src.buffer = v.buf;
    if (v.loopStart !== undefined) { src.loop = true; src.loopStart = v.loopStart; src.loopEnd = v.buf.duration; }
    const gl = ctx.createGain(), gr = ctx.createGain();
    // Silent until the first gain event: the source can start one frame before that event
    // (start time and automation are rounded differently), which at the GainNode default of 1
    // gave a one-sample click at the start of every quiet or muted sound.
    gl.gain.setValueAtTime(0, 0);
    gr.gain.setValueAtTime(0, 0);
    src.connect(gl); src.connect(gr);
    gl.connect(g.merger, 0, 0);
    gr.connect(g.merger, 0, 1);
    const { times, rates, left, right } = v;
    src.playbackRate.setValueAtTime(rates[0], times[0]);
    gl.gain.setValueAtTime(left[0], times[0]);
    gr.gain.setValueAtTime(right[0], times[0]);
    for (let i = 1; i < times.length; i++) {
      src.playbackRate.linearRampToValueAtTime(rates[i], times[i]);
      gl.gain.linearRampToValueAtTime(left[i], times[i]);
      gr.gain.linearRampToValueAtTime(right[i], times[i]);
    }
    for (const c of v.cuts) {
      gl.gain.cancelScheduledValues(c.at);
      gr.gain.cancelScheduledValues(c.at);
      gl.gain.setTargetAtTime(0, c.at, c.fade / 4);
      gr.gain.setTargetAtTime(0, c.at, c.fade / 4);
    }
    src.start(v.start, v.offset);
    src.stop(v.end);
    return { v, src, gl, gr };
  }

  /** Plan every sound of a run of continuous segments (output times, automation, channel cuts). */
  private planRun(run: AudioSegment[], total: number, out: OffVoice[]): { mixed: number; skipped: number } {
    const runStart = run[0].outStart, runEnd = run[run.length - 1].outEnd;
    const segAt = (u: number) => {
      for (const s of run) if (u < s.outEnd) return s;
      return run[run.length - 1];
    };
    const demoAt = (u: number) => { const s = segAt(u); return s.demoAt(Math.min(Math.max(u, s.outStart), s.outEnd)); };
    const speedAt = (u: number) => {
      const h = 0.01;
      const a = Math.max(runStart, u - h), b = Math.min(runEnd, u + h);
      return b > a ? (demoAt(b) - demoAt(a)) / (b - a) : 1;
    };
    const listenerAt = (u: number) => { const s = segAt(u); return s.listenerAt(Math.min(Math.max(u, s.outStart), s.outEnd)); };
    const gainAt = (u: number) => segAt(u).gain;

    const active: OffVoice[] = [];
    let mixed = 0, skipped = 0;
    const plan = (ev: PlannedSound, s: AudioSegment, d0: number): void => {
      const pre = ev.time < d0;
      const u = pre ? s.outStart : this.invert(s, ev.time);
      if (u >= total) return;
      // channel rule
      if (ev.stop || (ev.channel !== CHAN_AUTO && ev.channel !== CHAN_STATIC)) {
        for (const v of active) if (v.end > u && silences(ev, v.ev)) this.cutVoice(v, u, 0.005);
      }
      if (ev.stop) return;
      const buf = this.buffers.get(ev.sample);
      if (!buf) { skipped++; return; }
      const loopStart = this.loopStarts.get(ev.sample);
      const pitch = ev.pitch / 100;
      const into = pre ? (d0 - ev.time) * pitch : 0;     // seconds of the sound played before the run
      if (into >= buf.duration && loopStart === undefined) return;
      if (!pre) {
        // judged from where the listener was a frame earlier: the engine starts a sound before it
        // draws the frame the sound arrived in
        const before = Math.max(runStart, u - START_FRAME);
        const [l0, r0] = this.gains(ev, listenerAt(before), demoAt(before));
        if (unheardAtStart(ev, l0, r0)) return;
      }
      let pos = into;
      // walk through the sound in output time: playback speed follows slow motion, gains follow the listener
      const limit = Math.min(total, loopStart !== undefined && !ev.ambient ? u + MAX_LOOP : total);
      const times: number[] = [], rates: number[] = [], left: number[] = [], right: number[] = [];
      let t = u;
      for (;;) {
        const speed = speedAt(t);
        const muted = speed > 2;
        const r = Math.max(0.05, pitch * Math.min(speed, 2));
        const demoT = demoAt(t);
        const [l, rr] = muted ? [0, 0] : this.gains(ev, listenerAt(t), demoT);
        const k = ev.volume * gainAt(t);
        times.push(t); rates.push(r); left.push(l * k); right.push(rr * k);
        pos += r * AUTOMATION_STEP;
        t += AUTOMATION_STEP;
        if ((loopStart === undefined && pos >= buf.duration + AUTOMATION_STEP) || t >= limit) break;
      }
      // a sound of the map that stays out of earshot for the whole run needs no nodes
      if (ev.ambient && !left.some((x) => x > 0) && !right.some((x) => x > 0)) return;
      const v: OffVoice = {
        ev, buf, loopStart, start: u,
        offset: loopStart !== undefined ? loopPhase(into, loopStart, buf.duration) : Math.min(into, buf.duration),
        end: Math.min(t + 0.05, limit), times, rates, left, right, cuts: [], killed: false,
      };
      active.push(v);
      out.push(v);
      mixed++;
    };
    for (const s of run) {
      const d0 = s.demoAt(s.outStart), d1 = s.demoAt(s.outEnd);
      const first = s === run[0];
      // the map's looping sounds that began before the run are joined where they are by then
      if (first) for (const l of this.loops) if (l.ev.time < d0 - PRE_ROLL && l.until > d0) plan(l.ev, s, d0);
      let i = lowerBound(this.times, first ? d0 - PRE_ROLL : d0);
      for (; i < this.events.length && this.times[i] < d1; i++) plan(this.events[i], s, d0);
    }
    // a cut to another clip: what still rings fades out instead of running over the next clip
    for (const v of active) if (v.end > runEnd) this.cutVoice(v, runEnd, CUT_FADE);
    return { mixed, skipped };
  }

  private cutVoice(v: OffVoice, at: number, fade: number): void {
    if (at >= v.end) return;
    if (at <= v.start + 1e-6) {
      // cut at the moment it starts (two pre-roll sounds on one channel): it is never heard
      v.killed = true;
      v.end = v.start;
      return;
    }
    v.cuts.push({ at, fade });
    v.end = at + fade;
  }

  /** Output time of a demo time inside a segment (demoAt is monotonic; bisection). */
  private invert(s: AudioSegment, demoTime: number): number {
    let lo = s.outStart, hi = s.outEnd;
    if (s.demoAt(lo) >= demoTime) return lo;
    for (let i = 0; i < 40; i++) {
      const m = (lo + hi) / 2;
      if (s.demoAt(m) < demoTime) lo = m; else hi = m;
    }
    return hi;
  }

}
