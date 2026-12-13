// Test page for the render engine (test/reel.html).
//
// Builds a RenderJob straight from a fake demo (one clip per transition, the first split by a cut,
// optional effects on the first clips) and previews it through createJobSource: a fake viewer draws
// a moving test pattern with the demo time and camera written
// on it, and a fake CS HUD shows which HUD parts are on. A second mode loads a real demo when the
// parser, viewer, map and HUD modules exist and makes a job of a player's multi-kill rounds.
// Export test: exportJob into memory (or to the real server).
import type { AppContext, CsHud, FrameSource, GameAudioApi, HudOptions, MapModel, ServerApiClient, ViewerApi, CameraSpec, RenderOptions, CameraResult } from '../src/contract/modules.ts';
import type { DemoTimeline, KillEvent, RoundInfo, Snapshot } from '../src/contract/types.ts';
import { TRANSITION_SECONDS, type HighlightEffect, type RenderClip, type RenderJob, type SpeedLine, type StitchTransition } from '../src/highlights/types.ts';
import { createJobSource, type JobSource } from '../src/clips/compositor.ts';
import { HttpGameFS } from '../src/core/gamefs.ts';
import { exportJob } from '../src/clips/exporter.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const out = $<HTMLCanvasElement>('out');
const octx = out.getContext('2d')!;

// ------------------------------------------------------------------ fake demo

const NAMES: Record<number, string> = { 1: 'rook', 2: 'Vex', 3: 'kestrel', 4: 'moss', 5: 'pike' };
const TEAMS: Record<number, 'T' | 'CT'> = { 1: 'T', 2: 'CT', 3: 'CT', 4: 'T', 5: 'CT' };
const TRANSITIONS: StitchTransition[] = ['dip_black', 'whip', 'glitch', 'zoom', 'fade', 'cut'];

function fakeTimeline(): DemoTimeline {
  const rounds: RoundInfo[] = [];
  for (let i = 1; i <= 9; i++) {
    rounds.push({ number: i, liveNumber: i - 1, warmup: i === 1, startTime: i * 100, freezeEndTime: i * 100 + 5, endTime: i * 100 + 95, winner: i % 2 ? 'T' : 'CT', reason: '#Terrorists_Win', scoreT: 0, scoreCT: 0, bombPlantTime: null });
  }
  const kills: KillEvent[] = [];
  TRANSITIONS.forEach((_, k) => {
    const r = k + 2;
    const n = k === 2 ? 5 : k === 4 ? 4 : 3;
    for (let j = 0; j < n; j++) {
      const victim = 2 + ((j + k) % 4);
      kills.push({ time: r * 100 + 40 + j * 1.6 + (j > 2 ? 1.5 : 0), round: r, killer: 1, victim: victim === 4 ? 5 : victim, headshot: j % 2 === 0, weapon: ['ak47', 'deagle', 'awp', 'm4a1'][k % 4], teamKill: false, killerTeam: 'T', victimTeam: 'CT', killerOrigin: null, victimOrigin: null });
    }
  });
  const snap = (time: number): Snapshot => ({ time, frameIndex: Math.floor(time * 100), players: [], entities: [], pov: null });
  return {
    info: { fileName: 'test_de_inferno.dem', mapName: 'de_inferno', gameDir: 'cstrike', demoProtocol: 5, netProtocol: 48, serverName: 'test', maxClients: 10, recorderSlot: 1, startTime: 0, endTime: 1000, frameCount: 100000, skyName: 'cx' },
    players: Object.entries(NAMES).map(([slot, name]) => ({
      slot: Number(slot), userId: Number(slot), name, steamId: null, team: TEAMS[Number(slot)], isRecorder: slot === '1', isBot: false,
      model: 'leet', names: [{ time: 0, name }], teams: [{ time: 0, team: TEAMS[Number(slot)] }], coverage: 1,
    })),
    rounds, kills, shots: [], sounds: [], effects: [], chat: [], screenFades: [], bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    sample: snap,
    // somewhere for the sound listener to be
    playerAt: (slot, time) => ({ slot, present: true, origin: [slot * 64, 0, 0], viewAngles: [0, time % 360, 0], ducking: false } as unknown as ReturnType<DemoTimeline['playerAt']>),
    roundAt: (t) => rounds.find((r) => t >= r.startTime && t < r.startTime + 100) ?? null,
    roundClockAt: (t) => {
      const round = rounds.find((r) => t >= r.startTime && t < r.startTime + 100) ?? null;
      return { round, phase: 'live', secondsLeft: round ? Math.max(0, 115 - (t - round.freezeEndTime)) : 0 };
    },
    teamAt: (slot) => TEAMS[slot] ?? 'SPEC',
    nameAt: (slot) => NAMES[slot] ?? `player${slot}`,
    aliveAt: () => [],
    recorderHudAt: () => null,
    healthAt: () => 100,
  };
}

// ------------------------------------------------------------------ fake viewer and HUD


class FakeViewer implements ViewerApi {
  readonly canvas = document.createElement('canvas');
  private g = this.canvas.getContext('2d')!;
  renders = 0;
  setMap(_m: MapModel | null) {}
  async setTimeline(_tl: DemoTimeline | null) {}
  setSize(w: number, h: number, pr = 1) {
    this.canvas.width = Math.round(w * pr);
    this.canvas.height = Math.round(h * pr);
  }
  render(snap: Snapshot, camera: CameraSpec, opts: RenderOptions): CameraResult {
    this.renders++;
    const g = this.g;
    const w = this.canvas.width, h = this.canvas.height;
    const t = opts.time;
    const slot = camera.mode === 'free' ? 0 : camera.slot;
    const round = Math.floor(t / 100);
    g.setTransform(1, 0, 0, 1, 0, 0);
    this.pattern(g, w, h, t, round);

    // Demo time stamp so continuity can be checked by eye.
    g.font = `${Math.round(h / 40)}px Consolas, monospace`;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.fillStyle = 'rgba(0,0,0,0.55)';
    const label = `slot ${slot}  ${camera.mode}  demo ${t.toFixed(2)} s${opts.xray ? `  xray ${(opts.xrayStrength ?? 1).toFixed(2)}` : ''}${opts.showViewModel ? '' : '  no view model'}`;
    const tw = g.measureText(label).width;
    g.fillRect(w / 2 - tw / 2 - 8, h * 0.12, tw + 16, h / 40 + 8);
    g.fillStyle = '#fff';
    g.fillText(label, w / 2, h * 0.12 + 4);
    return { origin: [0, 0, 0], angles: [0, 0, 0], fovY: 74, slot, present: true };
  }
  private pattern(g: CanvasRenderingContext2D, w: number, h: number, t: number, round: number) {
    const hue = (round * 47) % 360;
    const horizon = h * (0.47 + Math.sin(t * 0.9) * 0.015);
    const sky = g.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, 'rgb(52, 98, 196)');
    sky.addColorStop(1, 'rgb(160, 196, 236)');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, horizon);
    g.fillStyle = 'rgb(96, 92, 86)';
    g.fillRect(0, horizon, w, h - horizon);
    // Floor grid in perspective, moving towards the camera.
    const vx = w / 2 + Math.sin(t * 0.37) * w * 0.12;
    g.strokeStyle = 'rgba(40, 36, 30, 0.8)';
    g.lineWidth = Math.max(1, h / 540);
    for (let i = -12; i <= 12; i++) {
      g.beginPath();
      g.moveTo(vx, horizon);
      g.lineTo(vx + i * w * 0.18, h);
      g.stroke();
    }
    const phase = (t * 1.5) % 1;
    for (let j = 0; j < 14; j++) {
      const z = j + 1 - phase;
      const y = horizon + (h - horizon) * (1 / (1 + z * 0.55)) ** 1.1 * 1.0;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    }
    // Side walls in the clip's colour.
    g.fillStyle = `hsl(${hue}, 32%, 52%)`;
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(vx - w * 0.22, horizon - h * 0.25); g.lineTo(vx - w * 0.22, horizon + h * 0.02); g.lineTo(0, h * 0.95);
    g.fill();
    g.fillStyle = `hsl(${hue}, 28%, 38%)`;
    g.beginPath();
    g.moveTo(w, 0); g.lineTo(vx + w * 0.22, horizon - h * 0.25); g.lineTo(vx + w * 0.22, horizon + h * 0.02); g.lineTo(w, h * 0.95);
    g.fill();
    // Crates coming closer.
    for (let k = 0; k < 4; k++) {
      const z = ((k * 2.7 - t * 2.2) % 11 + 11) % 11 + 1;
      const s = (h * 0.5) / z;
      const x = vx + (k % 2 ? 1 : -1) * w * 0.25 * (3 / z) - s / 2;
      const y = horizon + (h - horizon) * (1.6 / (z + 1)) - s * 0.6;
      g.fillStyle = 'rgb(150, 118, 62)';
      g.fillRect(x, y, s, s);
      g.strokeStyle = 'rgb(90, 66, 30)';
      g.lineWidth = Math.max(1, s / 20);
      g.strokeRect(x, y, s, s);
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + s, y + s); g.moveTo(x + s, y); g.lineTo(x, y + s); g.stroke();
    }
    // Sweep bar: one pass per demo second, shows slow motion clearly.
    const sx = (t % 1) * w;
    g.fillStyle = 'rgba(255, 255, 255, 0.35)';
    g.fillRect(sx - w * 0.004, horizon - h * 0.2, w * 0.008, h * 0.4);
    // Fake view model: a dark block in the lower right.
    g.fillStyle = 'rgb(40, 38, 34)';
    g.beginPath();
    g.moveTo(w * 0.62, h); g.lineTo(w * 0.7, h * 0.66 + Math.sin(t * 6) * h * 0.005); g.lineTo(w * 0.78, h * 0.68); g.lineTo(w * 0.86, h);
    g.fill();
  }
  project() { return null; }
  dispose() {}
}

const TEAM_COLOR = { T: 'rgb(255, 64, 64)', CT: 'rgb(153, 204, 255)', SPEC: '#ccc', NONE: '#ccc' } as const;

const fakeHud: CsHud = {
  draw(g: CanvasRenderingContext2D, w: number, h: number, tl: DemoTimeline, time: number, watched: number, opts: HudOptions) {
    const u = h / 480;
    g.save();
    g.font = `bold ${Math.round(16 * u)}px Verdana`;
    g.textBaseline = 'bottom';
    g.fillStyle = 'rgba(255, 160, 0, 0.85)';
    if (opts.status) {
      g.textAlign = 'left';
      g.fillText('+ 100', 10 * u, h - 6 * u);
      g.fillText('◇ 100', 110 * u, h - 6 * u);
      g.textAlign = 'center';
      const clock = tl.roundClockAt(time);
      const s = Math.floor(clock.secondsLeft);
      g.fillText(`◷ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, w / 2, h - 6 * u);
      g.textAlign = 'right';
      g.fillText('30 | 90', w - 10 * u, h - 6 * u);
      g.fillText('$ 4300', w - 10 * u, h - 30 * u);
    }
    if (opts.killFeed) {
      const feed = tl.kills.filter((k) => k.time <= time && k.time > time - 6).slice(-4);
      g.font = `${Math.round(9 * u)}px Verdana`;
      g.textAlign = 'right';
      g.textBaseline = 'top';
      feed.forEach((k, i) => {
        const y = 10 * u + i * 14 * u;
        let x = w - 10 * u;
        g.fillStyle = TEAM_COLOR[k.victimTeam];
        g.fillText(tl.nameAt(k.victim, k.time), x, y);
        x -= g.measureText(tl.nameAt(k.victim, k.time)).width + 6 * u;
        g.fillStyle = 'rgba(255, 160, 0, 0.9)';
        const wpn = `[${k.weapon}${k.headshot ? ' hs' : ''}]`;
        g.fillText(wpn, x, y);
        x -= g.measureText(wpn).width + 6 * u;
        g.fillStyle = TEAM_COLOR[k.killerTeam];
        g.fillText(tl.nameAt(k.killer, k.time), x, y);
      });
    }
    if (opts.crosshair) {
      g.strokeStyle = 'rgb(50, 250, 50)';
      g.lineWidth = Math.max(1, u);
      const c = 4 * u, l = 6 * u;
      g.beginPath();
      g.moveTo(w / 2 - c - l, h / 2); g.lineTo(w / 2 - c, h / 2);
      g.moveTo(w / 2 + c, h / 2); g.lineTo(w / 2 + c + l, h / 2);
      g.moveTo(w / 2, h / 2 - c - l); g.lineTo(w / 2, h / 2 - c);
      g.moveTo(w / 2, h / 2 + c); g.lineTo(w / 2, h / 2 + c + l);
      g.stroke();
    }
    void watched;
    g.restore();
  },
  killIcon: () => null,
};

/** In-memory stand-in for the server export: keeps frame sizes, checks indices, no ffmpeg. */
class MemoryExportApi implements ServerApiClient {
  sessions = new Map<string, { req: unknown; frames: Map<number, number>; audio: number; bytes: number }>();
  last: { id: string; frames: number; missing: number[]; bytes: number; audio: number; types: string[] } | null = null;
  private types = new Set<string>();
  async config() { return { gameDir: '', demoDirs: [], outputDir: 'memory', downloadDir: 'memory' }; }
  async saveConfig() { return this.config(); }
  async demos() { return []; }
  async exportBegin(req: unknown) {
    const id = Math.random().toString(36).slice(2, 8);
    this.sessions.set(id, { req, frames: new Map(), audio: 0, bytes: 0 });
    return { id };
  }
  async exportFrame(id: string, n: number, image: Blob) {
    const s = this.sessions.get(id);
    if (!s) throw new Error('unknown export ' + id);
    this.types.add(image.type);
    s.frames.set(n, image.size);
    s.bytes += image.size;
  }
  async exportAudio(id: string, wav: Blob) { const s = this.sessions.get(id); if (s) s.audio = wav.size; }
  async exportEnd(id: string) {
    const s = this.sessions.get(id)!;
    const max = Math.max(-1, ...s.frames.keys());
    const missing: number[] = [];
    for (let i = 0; i <= max; i++) if (!s.frames.has(i)) missing.push(i);
    this.last = { id, frames: s.frames.size, missing, bytes: s.bytes, audio: s.audio, types: [...this.types] };
    this.sessions.delete(id);
    return { file: `memory:${id}.mp4` };
  }
  async exportCancel(id: string) { this.sessions.delete(id); }
  async reveal() {}
}

class FakeApp implements AppContext {
  fs = new HttpGameFS();
  timeline: DemoTimeline | null;
  map: MapModel | null = null;
  viewer: ViewerApi;
  hud: CsHud | null;
  audio: GameAudioApi | null = null;
  state = { demoPath: 'C:/fake/test_de_inferno.dem' as string | null, time: 438, playing: false, speed: 1, watched: 1, camera: { mode: 'pov', slot: 1 } as CameraSpec, xray: false, showHud: true, showViewModel: true, volume: 1 };
  frameSource: FrameSource | null = null;
  api: ServerApiClient;
  private listeners = new Map<string, Set<() => void>>();
  constructor(tl: DemoTimeline, viewer: ViewerApi, hud: CsHud | null, api: ServerApiClient) {
    this.timeline = tl;
    this.viewer = viewer;
    this.hud = hud;
    this.api = api;
  }
  emit(ev: string) { for (const cb of this.listeners.get(ev) ?? []) cb(); }
  set(patch: Partial<FakeApp['state']>) { this.state = { ...this.state, ...patch }; this.emit('state'); }
  seek(time: number) { this.set({ time }); }
  play() { this.set({ playing: true }); }
  pause() { this.set({ playing: false }); }
  watch(slot: number) { this.set({ watched: slot, camera: { mode: 'pov', slot } }); }
  setFrameSource(src: FrameSource | null) {
    this.frameSource = src;
    this.emit('state');
  }
  on(ev: 'timeline' | 'state' | 'tick', cb: () => void) {
    const set = this.listeners.get(ev) ?? new Set();
    set.add(cb);
    this.listeners.set(ev, set);
    return () => { set.delete(cb); };
  }
}

const memoryApi = new MemoryExportApi();

// ------------------------------------------------------------------ jobs

/** Rounds in which `slot` killed at least `minKills` players, as clips: 3 s before the first kill
 *  to 2 s after the last. A stand-in for the real highlight finder. */
function multiKillClips(tl: DemoTimeline, slot: number, minKills = 3): RenderClip[] {
  const byRound = new Map<number, KillEvent[]>();
  for (const k of tl.kills) if (k.killer === slot && !k.teamKill) byRound.set(k.round, [...(byRound.get(k.round) ?? []), k]);
  const clips: RenderClip[] = [];
  for (const [round, kills] of [...byRound.entries()].sort((a, b) => a[0] - b[0])) {
    if (kills.length < minKills) continue;
    const id = `test:${slot}:${round}`;
    clips.push({
      id: `${id}#0`, highlightId: id, slot,
      demoStart: kills[0].time - 3, demoEnd: kills[kills.length - 1].time + 2,
      killTimes: kills.map((k) => k.time), effects: [],
      transitionIn: { type: 'cut', duration: 0 },
    });
  }
  return clips;
}

/** Effects the page can put on the first clips (ticked in the side bar). */
const EFFECT_TESTS: Record<string, (c: RenderClip) => HighlightEffect> = {
  fov: (c) => ({
    id: 'fov', type: 'fov', start: c.killTimes[0] - 1, end: c.killTimes[0] + 1.2,
    keys: [
      { id: 'k1', time: c.killTimes[0] - 1, fov: 90 }, { id: 'k2', time: c.killTimes[0] - 0.7, fov: 53 },
      { id: 'k3', time: c.killTimes[0] + 0.9, fov: 53 }, { id: 'k4', time: c.killTimes[0] + 1.2, fov: 90 },
    ],
  }),
  xray: (c) => ({ id: 'xray', type: 'xray', start: c.killTimes[1] - 1, end: c.killTimes[1], strength: 0.8, look: 'flash' }),
  hud: (c) => ({ id: 'hud', type: 'hud', start: c.killTimes[1], end: c.killTimes[1] + 1.5, hud: false, killFeed: true, crosshair: false }),
  victim: (c) => ({ id: 'victim', type: 'camera', start: c.killTimes[2] - 1.2, end: c.killTimes[2] - 0.2, mode: 'victim', slot: 3 }),
  path: (c) => ({
    id: 'path', type: 'camera', start: c.demoEnd - 1.5, end: c.demoEnd, mode: 'path', slot: 0,
    keys: [
      { id: 'k1', time: c.demoEnd - 1.5, origin: [0, 0, 64], angles: [0, 90, 0], fov: 90 },
      { id: 'k2', time: c.demoEnd, origin: [120, 0, 96], angles: [10, 120, 0], fov: 70 },
    ],
  }),
};

/** The speed test (ticked like an effect): slow motion around the first kill, eased in and out. */
const SPEED_TEST = 'speed';
function speedTest(c: RenderClip): SpeedLine {
  const a = c.killTimes[0] - 0.6, b = c.killTimes[0] + 0.8;
  const point = (n: number, time: number, speed: number) => ({ id: `sp-${n}`, time, speed, easeIn: 0.12, easeOut: 0.12 });
  return { points: [point(1, a, 1), point(2, a + 0.25, 0.3), point(3, b - 0.25, 0.3), point(4, b, 1)], keepLength: false };
}
const TEST_NAMES = [SPEED_TEST, ...Object.keys(EFFECT_TESTS)];

/** The test job: one clip per transition type, the first one split by a cut into two pieces of
 *  the same highlight, the ticked effects on the first two clips. */
function makeTestJob(clips: RenderClip[], name: string, effects: string[]): RenderJob {
  const list: RenderClip[] = [];
  clips.forEach((c, i) => {
    const type = i === 0 ? 'cut' : TRANSITIONS[(i - 1) % TRANSITIONS.length];
    const transitionIn = { type, duration: TRANSITION_SECONDS[type] };
    const on = i < 2 && c.killTimes.length >= 3;
    const fx = on ? effects.filter((e) => e in EFFECT_TESTS).map((e) => EFFECT_TESTS[e](c)) : [];
    const speed = on && effects.includes(SPEED_TEST) ? { speed: speedTest(c) } : {};
    if (i === 0 && c.killTimes.length >= 2) {
      // split after the second kill, as the editor does: a hard cut between pieces of one highlight
      const at = c.killTimes[1] + 0.3;
      list.push({ ...c, id: `${c.highlightId}#0`, demoEnd: at, effects: fx, ...speed, transitionIn });
      list.push({ ...c, id: `${c.highlightId}#1`, demoStart: at, effects: fx, ...speed, transitionIn: { type: 'cut', duration: 0 } });
      return;
    }
    list.push({ ...c, effects: fx, ...speed, transitionIn });
  });
  const [width, height] = $<HTMLSelectElement>('size').value.split('x').map(Number);
  return { name, demoPath: app.state.demoPath ?? '', clips: list, output: { width, height, fps: 30, crf: 18 } };
}

// ------------------------------------------------------------------ page

const tl = fakeTimeline();
const viewer = new FakeViewer();
let app = new FakeApp(tl, viewer, fakeHud, memoryApi);
let baseClips = multiKillClips(tl, 1);
let baseName = 'rook test';
let job: RenderJob;
let source: JobSource;
let t = 0;
let playing = false;

function tickedEffects(): string[] {
  return TEST_NAMES.filter((k) => $<HTMLInputElement>(`fx-${k}`)?.checked);
}

function applyUi() {
  const [w, h] = $<HTMLSelectElement>('size').value.split('x').map(Number);
  out.width = w;
  out.height = h;
  job = makeTestJob(baseClips, baseName, tickedEffects());
  source?.dispose();
  source = createJobSource(job, app);
  $<HTMLInputElement>('scrub').max = String(source.duration);
  buildJumps();
  drawAt(t);
}

function drawAt(time: number) {
  t = Math.max(0, Math.min(source.duration, time));
  const t0 = performance.now();
  source.draw(octx, out.width, out.height, t);
  const ms = performance.now() - t0;
  $<HTMLInputElement>('scrub').value = String(t);
  $('time').textContent = `${t.toFixed(3)} s / ${source.duration.toFixed(2)} s`;
  $('perf').textContent = `draw ${ms.toFixed(1)} ms`;
  const s = source.lastSpec;
  if (s) {
    const where = source.plan.demoAt(t);
    $('spec').textContent = JSON.stringify({
      t: +s.t.toFixed(3),
      on: where ? { clip: where.clip, demo: +where.demo.toFixed(3) } : null,
      layers: s.layers.map((l) => ({
        clip: l.clipIndex, demo: +l.demoTime.toFixed(3), local: +l.local.toFixed(3), speed: +l.speed.toFixed(3),
        fov: +l.fov.toFixed(3), xray: +l.xrayStrength.toFixed(3),
        camera: l.camera, hudSlot: l.hudSlot, hud: l.hud,
      })),
      transition: s.transition ? { type: s.transition.type, progress: +s.transition.progress.toFixed(3) } : null,
    }, null, 1);
  }
}

const jumps: Record<string, number> = {};
function buildJumps() {
  for (const k of Object.keys(jumps)) delete jumps[k];
  const plan = source.plan;
  for (const p of plan.pieces) {
    if (p.index > 0) {
      const name = p.transitionIn.duration > 0 ? `${p.transitionIn.type} mid` : `cut ${p.index}`;
      jumps[name] = p.outStart + p.transitionIn.duration / 2;
    }
  }
  for (const e of job.clips[0]?.effects ?? []) {
    const p = plan.pieces.find((x) => e.start < x.clip.demoEnd && e.end > x.clip.demoStart);
    if (p) jumps[e.id] = plan.outAt(p.clipIndex, (Math.max(e.start, p.clip.demoStart) + Math.min(e.end, p.clip.demoEnd)) / 2);
  }
  const box = $('jumps');
  box.innerHTML = '';
  for (const [name, time] of Object.entries(jumps)) {
    const b = document.createElement('button');
    b.textContent = name;
    b.onclick = () => { playing = false; drawAt(time); };
    box.appendChild(b);
  }
}

$('scrub').addEventListener('input', () => { playing = false; drawAt(Number($<HTMLInputElement>('scrub').value)); });
for (const id of ['size', ...TEST_NAMES.map((k) => `fx-${k}`)]) $(id).addEventListener('change', applyUi);
$('play').addEventListener('click', () => {
  playing = !playing;
  $('play').textContent = playing ? 'Pause' : 'Play';
  let prev = performance.now();
  const step = (now: number) => {
    if (!playing) return;
    const dt = (now - prev) / 1000;
    prev = now;
    drawAt(t + dt >= source.duration ? 0 : t + dt);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});

// ------------------------------------------------------------------ real demo mode

async function tryImport(path: string): Promise<Record<string, unknown> | null> {
  try {
    return await import(/* @vite-ignore */ path) as Record<string, unknown>;
  } catch (e) {
    console.warn('[render test] cannot load', path, e);
    return null;
  }
}

async function listDemos() {
  const sel = $<HTMLSelectElement>('demo');
  try {
    const r = await fetch('/api/demos');
    const list = await r.json() as { name: string; path: string; size: number }[];
    list.sort((a, b) => a.size - b.size);
    for (const d of list) {
      const o = document.createElement('option');
      o.value = d.path;
      o.textContent = `${d.name} (${(d.size / 1e6).toFixed(1)} MB)`;
      sel.appendChild(o);
    }
  } catch { /* no server */ }
}

async function loadRealDemo() {
  const status = $('demoStatus');
  const path = $<HTMLSelectElement>('demo').value;
  const client = await tryImport('/src/demo/client.ts');
  const viewerMod = await tryImport('/src/render/viewer.ts');
  const mapMod = await tryImport('/src/render/map/index.ts');
  const hudMod = await tryImport('/src/hud/index.ts');
  if (!client || !viewerMod || !mapMod) {
    status.textContent = 'The demo parser, viewer or map module is missing.';
    return;
  }
  status.textContent = 'Loading demo...';
  const { fetchDemo } = await import('../src/core/gamefs.ts');
  const bytes = await fetchDemo(path);
  const parse = client.parseDemoInWorker as (b: Uint8Array, o: unknown) => Promise<DemoTimeline>;
  const realTl = await parse(bytes, { fileName: path.split(/[\\/]/).pop(), onProgress: (f: number) => { status.textContent = `Parsing ${(f * 100).toFixed(0)}%`; } });
  const fs = new HttpGameFS();
  status.textContent = 'Loading map...';
  const map = await (mapMod.loadMap as (fs: HttpGameFS, name: string) => Promise<MapModel>)(fs, realTl.info.mapName);
  const ViewerCls = viewerMod.Viewer as new (c: HTMLCanvasElement, fs: HttpGameFS) => ViewerApi;
  const v = new ViewerCls(document.createElement('canvas'), fs);
  v.setMap(map);
  status.textContent = 'Loading models...';
  await v.setTimeline(realTl);
  const hud = hudMod ? await (hudMod.loadHud as (fs: HttpGameFS) => Promise<CsHud>)(fs) : null;
  app = new FakeApp(realTl, v, hud, memoryApi);
  app.map = map;
  app.state = { ...app.state, demoPath: path };
  const sel = $<HTMLSelectElement>('player');
  sel.innerHTML = '';
  const players = realTl.players.map((p) => ({ slot: p.slot, name: p.name, clips: multiKillClips(realTl, p.slot) })).filter((p) => p.clips.length > 0);
  for (const p of players) {
    const o = document.createElement('option');
    o.value = String(p.slot);
    o.textContent = `${p.name}: ${p.clips.length} rounds`;
    sel.appendChild(o);
  }
  const pick = (slot: number) => {
    const p = players.find((x) => x.slot === slot);
    if (!p) return;
    baseClips = p.clips;
    baseName = `${p.name} test`;
    t = 0;
    applyUi();
  };
  sel.onchange = () => pick(Number(sel.value));
  status.textContent = players.length ? `${players.length} players with 3 kills in a round` : 'Nobody has 3 kills in a round in this demo.';
  if (players.length) pick(players[0].slot);
}
$('loadDemo').addEventListener('click', () => { loadRealDemo().catch((e) => { $('demoStatus').textContent = String(e); console.error(e); }); });

// ------------------------------------------------------------------ export test

/** Export the first `clips` clips of the test job, each cut to `seconds` demo seconds from 1 s
 *  before its first kill (effects kept). */
async function exportTest(opts: { clips?: number; seconds?: number; width?: number; height?: number; fps?: number; real?: boolean } = {}) {
  const outEl = $('exportResult');
  const real = opts.real ?? $<HTMLInputElement>('realServer').checked;
  const clips = job.clips.slice(0, opts.clips ?? 3).map((c) => {
    const start = Math.max(c.demoStart, (c.killTimes.find((k) => k >= c.demoStart) ?? c.demoStart) - 1);
    return { ...c, demoStart: start, demoEnd: Math.min(c.demoEnd, start + (opts.seconds ?? 3)) };
  });
  const j: RenderJob = { ...job, clips, name: 'render test export', output: { width: opts.width ?? 1280, height: opts.height ?? 720, fps: opts.fps ?? 30, crf: 18 } };
  if (real) {
    const apiPath = '/src/app/api.ts';
    const mod = await import(/* @vite-ignore */ apiPath) as { HttpServerApi: new () => ServerApiClient };
    app.api = new mod.HttpServerApi();
  } else {
    app.api = memoryApi;
  }
  outEl.textContent = 'exporting...';
  try {
    const res = await exportJob(j, app, (f, label) => { outEl.textContent = `${(f * 100).toFixed(0)}%  ${label}`; });
    const result = { ...res, memory: real ? undefined : memoryApi.last };
    outEl.textContent = JSON.stringify(result, null, 1);
    return result;
  } catch (e) {
    outEl.textContent = 'failed: ' + String((e as Error)?.message ?? e);
    throw e;
  } finally {
    app.api = memoryApi;
  }
}
$('exportMem').addEventListener('click', () => { exportTest().catch(() => {}); });

declare global {
  interface Window { __reel: unknown }
}
window.__reel = {
  seek: (time: number) => { playing = false; drawAt(time); return source.lastSpec; },
  jumps,
  get source() { return source; },
  get job() { return job; },
  get app() { return app; },
  exportTest,
  timeDraws(n = 30) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) source.draw(octx, out.width, out.height, (i / n) * source.duration);
    return (performance.now() - t0) / n;
  },
  /** Tick effect tests by name (speed, fov, xray, hud, victim, path); none = all off. */
  effects(names: string[] = []) {
    for (const k of TEST_NAMES) $<HTMLInputElement>(`fx-${k}`).checked = names.includes(k);
    applyUi();
    return job.clips.map((c) => [...(c.speed ? [SPEED_TEST] : []), ...c.effects.map((e) => e.type)]);
  },
};

applyUi();
listDemos();
