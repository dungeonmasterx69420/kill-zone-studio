// Job compositor: draws output time t of a RenderJob.
//
// For each clip on screen: the viewer renders the demo at the planned demo time from the layer's
// camera (the clip player's first person, a camera effect's player, a path camera, or an orbit or
// follow camera worked out from where its player is in the demo at that time) with the
// layer's x-ray and field of view, the frame is copied into a per-layer canvas, and the CS 1.6 HUD
// of the clip's player is drawn on top (the field of view changes the 3D picture only, so the kill
// feed and ammo stay as they are). During a transition the two layers are mixed by it. Nothing
// else goes on top: clips are raw.
//
// Everything is a pure function of t: no clock, no randomness (glitch noise comes from a hash of
// the transition progress), so the exporter gets the same picture as the preview.
//
// Motion blur and depth of field: a layer that has one (LayerSpec.shutter, LayerSpec.focus) is
// the average of several pictures of the demo, each at its own moment inside the shutter time and
// from its own point of the lens (./blur.ts, ./focus.ts). The viewer averages them
// (ViewerApi.blend), the result is copied into the layer canvas like a single picture, and the HUD
// is drawn on it once, so the HUD is never blurred. How this is done is asked every frame
// (options.blend): an export draws every sample of every frame; playback draws one picture per
// frame without either effect; the paused preview shows that one picture at once and then adds
// the samples a few per call, so the frame under the playhead turns into the picture an export
// makes while the window stays quick. A seek or an edit starts it again (an edit makes a new
// source). The clock is only read to decide how many samples one call adds, never for what a
// picture shows. A frame with depth of field takes the sample count of the job; one with motion
// blur alone takes as many as the camera moves in it (sampleCount), which is a few for most
// frames.
//
// A vertical picture (taller than wide) can show a wider angle than the game's (the View of the
// export, RenderJob.output.view): the viewer opens every camera by that factor
// (RenderOptions.widen) and the HUD is told, so that the sniper scope shrinks along. The picture
// decides, not the job: the same job drawn into a 16:9 view (the Edit screen) is not widened.
//
// The Edit screen can look at the movie's moment from a camera of its own (options.lookFrom, the
// fly camera): then the clip under the playhead is drawn from that camera without HUD or
// transition, and options.lookFrom's `over` draws on top (the camera paths). The exporter never
// passes it, so none of that can end up in a video.
import type { AppContext, CameraResult, CameraSpec, FrameSource, HudOptions, RenderOptions, ViewerBlend } from '../contract/modules.ts';
import type { RenderJob, StitchTransition } from '../highlights/types.ts';
import type { Snapshot, Vec3 } from '../contract/types.ts';
import { angleVectors, deadRecorder, verticalFov } from '../core/goldsrc.ts';
import { moveWorld } from '../render/camera.ts';
import { zoomFovAt } from '../render/zoom.ts';
import { blurSamples, clampSamples, motionSamples, sampleTime } from './blur.ts';
import { combineFov, FOV_NORMAL } from './campath.ts';
import type { MoveWorld } from './moves.ts';
import { viewWiden } from './output.ts';
import { clamp01, easeOutCubic, planJob, smoothstep, type FrameSpec, type JobPlan, type LayerSpec } from './plan.ts';

export interface JobSource extends FrameSource {
  readonly plan: JobPlan;
  readonly job: RenderJob;
  /** Frame spec of the last drawn frame (for read-outs in the UI). */
  readonly lastSpec: FrameSpec | null;
  /** The camera the viewer used for the last drawn frame (the incoming clip's in a transition). */
  readonly lastCamera: CameraResult | null;
  /** Free the work canvases. */
  dispose(): void;
}

/** Another camera to look at the movie's moment from, and what to draw over that picture. */
export interface LookFrom {
  camera: CameraSpec;
  /** Draws on top of the picture (canvas pixels w x h). `layer` is the clip that is on screen. */
  over?(ctx: CanvasRenderingContext2D, w: number, h: number, layer: LayerSpec): void;
}

/**
 * How a frame with motion blur or depth of field is drawn:
 *   off    - one picture, without either (playback: it has to keep up);
 *   full   - the average of all its samples, before draw() returns (export);
 *   refine - the paused preview: the one picture when the frame is first asked for, then the
 *            samples a few per call, shown as they add up, until all are in.
 */
export type BlendMode = 'off' | 'refine' | 'full';

export interface JobSourceOptions {
  pixelRatio?: number;
  /** Asked every frame; null = the movie as it will be exported. */
  lookFrom?(): LookFrom | null;
  /** Asked every frame; missing = off. */
  blend?(): BlendMode;
}

/** Milliseconds one draw of the paused preview spends on adding samples. */
const REFINE_MS = 24;
/** The paused preview shows the average once it holds this many samples (or all of them). */
const REFINE_SHOW = 8;

const TEXT_LIGHT = 'rgb(216, 222, 211)';
const FONT_UI = 'Verdana, Tahoma, sans-serif';

// ---------------------------------------------------------------- canvas helpers

function makeCanvas(w = 2, h = 2): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = c.getContext('2d', { alpha: true });
  if (!g) throw new Error('2D canvas is not available');
  return g;
}

function fit(c: HTMLCanvasElement, w: number, h: number): void {
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
}

function reset(g: CanvasRenderingContext2D): void {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  g.shadowColor = 'rgba(0,0,0,0)';
  g.shadowBlur = 0;
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 0;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
}

/** Deterministic hash -> [0, 1). */
function hash01(a: number, b = 0): number {
  let x = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35);
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d);
  x ^= x >>> 12;
  x = Math.imul(x, 0x297a2d39);
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

function easeInCubic(x: number): number {
  const v = clamp01(x);
  return v * v * v;
}

function easeInOutQuint(x: number): number {
  const v = clamp01(x);
  return v < 0.5 ? 16 * v ** 5 : 1 - Math.pow(-2 * v + 2, 5) / 2;
}

/** Which layers (0 = outgoing, 1 = incoming) a transition shows at progress p. Fade to black and
 *  zoom punch show one at a time, so the other is not rendered at all. */
function layersShown(type: StitchTransition, p: number): [boolean, boolean] {
  if (type === 'dip_black' || type === 'zoom') return p < 0.5 ? [true, false] : [false, true];
  if (type === 'cut') return [false, true];
  return [true, true];
}

// ---------------------------------------------------------------- the source

/**
 * The demo and the map of the app as the orbit and follow cameras read them. It looks at what the
 * app has open when it is asked, so a plan made before the map is in works once it is.
 */
export function appMoveWorld(app: Pick<AppContext, 'timeline' | 'map'>): MoveWorld {
  let tl: AppContext['timeline'] = null, map: AppContext['map'] = null, world: MoveWorld | null = null;
  const now = (): MoveWorld | null => {
    if (app.timeline !== tl || app.map !== map) {
      tl = app.timeline;
      map = app.map;
      world = tl ? moveWorld(tl, map) : null;
    }
    return world;
  };
  return {
    headAt: (slot, time) => now()?.headAt(slot, time) ?? null,
    yawAt: (slot, time) => now()?.yawAt(slot, time) ?? null,
    trace: (from, to) => now()?.trace(from, to) ?? 1,
  };
}

export function createJobSource(job: RenderJob, app: AppContext, options: JobSourceOptions = {}): JobSource {
  const plan = planJob(job, appMoveWorld(app));

  const layerCanvas = [makeCanvas(), makeCanvas()];
  const layerCtx = layerCanvas.map(ctx2d);
  const scene = makeCanvas(), sceneCtx = ctx2d(scene);
  const tmp = makeCanvas(), tmpCtx = ctx2d(tmp);
  const tmp2 = makeCanvas(), tmp2Ctx = ctx2d(tmp2);
  // Blurred layers: the most samples a frame is made of, and per layer of the paused preview the
  // 3D picture as far as it has got (without the HUD) and what it is a picture of.
  const maxSamples = clampSamples(job.output.samples);
  const fps = job.output.fps > 0 ? job.output.fps : 60;
  /** The demo at the moment of the sample drawn last: samples of one moment share it. */
  let moment: { tl: AppContext['timeline']; time: number; step: number; snap: Snapshot } | null = null;
  const held = [makeCanvas(), makeCanvas()];
  const heldCtx = held.map(ctx2d);
  const refine = [0, 1].map(() => ({ key: '', done: 0, count: 0, epoch: -1, begun: false }));
  let lastSpec: FrameSpec | null = null;
  let lastCamera: CameraResult | null = null;
  let warned = false;
  /** How much more than the game's angle the picture being drawn shows (set by draw). */
  let widen = 1;
  // Size the viewer was last set to by this source (and the canvas size that produced), so it is
  // only resized when the output size changes or someone else resized it in between.
  let sizedFor = { w: 0, h: 0, cw: -1, ch: -1 };

  function sizeAll(w: number, h: number) {
    for (const c of layerCanvas) fit(c, w, h);
    for (const c of held) fit(c, w, h);
    fit(scene, w, h);
    fit(tmp, w, h);
    fit(tmp2, w, h);
  }

  /** Keep the viewer at the output size (someone else may have resized it in between). */
  function sizeViewer(w: number, h: number) {
    const v = app.viewer;
    if (sizedFor.w !== w || sizedFor.h !== h || v.canvas.width !== sizedFor.cw || v.canvas.height !== sizedFor.ch) {
      const pr = options.pixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      v.setSize(w / pr, h / pr, pr);
      sizedFor = { w, h, cw: v.canvas.width, ch: v.canvas.height };
    }
  }

  /** The Whiteout box of the window. */
  const whiteout = (): boolean => (app.state as { showWhiteout?: boolean }).showWhiteout !== false;

  /** What the viewer is asked to draw for a layer. `from` looks at it from another camera. */
  function viewOptions(layer: LayerSpec, from?: CameraSpec): RenderOptions {
    return {
      time: layer.demoTime,
      xray: layer.xray,
      xrayStrength: layer.xrayStrength,
      xrayGlow: layer.xrayGlow,
      showViewModel: !from && layer.firstPerson,
      fov: from ? FOV_NORMAL : layer.fov,
      flashWhiteout: whiteout(),
      ...(widen !== 1 && !from ? { widen } : {}),
    };
  }

  /** Render the 3D view of a layer at its demo time into the viewer canvas; false if impossible.
   *  `from` looks at the layer's moment from another camera. */
  function renderView(layer: LayerSpec, w: number, h: number, from?: CameraSpec): boolean {
    const tl = app.timeline;
    if (!tl) return false;
    sizeViewer(w, h);
    // the game's view trails by a step that depends on how often it draws (one video frame here)
    tl.viewStep = layer.speed / fps;
    const snap = tl.sample(layer.demoTime);
    lastCamera = app.viewer.render(snap, from ?? layer.camera, viewOptions(layer, from));
    return true;
  }

  // ------------------------------------------------------------ motion blur and depth of field

  /** The layer is averaged from samples: it has motion blur or depth of field. */
  const blurred = (layer: LayerSpec): boolean => layer.shutter > 0 || (!!layer.focus && layer.focus.strength > 0);

  /** Where a layer's camera is and the way it looks, near enough to count its motion; null when
   *  the demo knows nothing of the player. */
  function poseOf(layer: LayerSpec): { origin: Vec3; forward: Vec3; fov: number } | null {
    const cam = layer.camera;
    if (cam.mode === 'free') return { origin: cam.origin, forward: angleVectors(cam.angles).forward, fov: layer.fov };
    const tl = app.timeline;
    const p = tl?.playerAt(cam.slot, layer.demoTime);
    if (!tl || !p) return null;
    // through a scope the same turn moves the picture several times as far
    return { origin: p.origin, forward: angleVectors(p.viewAngles).forward, fov: combineFov(zoomFovAt(tl, cam.slot, layer.demoTime), layer.fov) };
  }

  /**
   * How many samples a blurred layer of a picture `h` pixels high is averaged from. Depth of field
   * needs them all. Motion blur alone needs as many as the camera moves from the moment the
   * shutter opens to the frame's own (motionSamples).
   */
  function sampleCount(layer: LayerSpec, h: number): number {
    if (layer.focus && layer.focus.strength > 0) return maxSamples;
    const t = plan.pieces[layer.piece].outStart + layer.local;
    const a = poseOf(layer), b = poseOf(plan.sampleLayer(layer, sampleTime(t, layer.shutter, fps, 1)));
    if (!a || !b) return maxSamples;
    const dot = a.forward[0] * b.forward[0] + a.forward[1] * b.forward[1] + a.forward[2] * b.forward[2];
    const move = Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]);
    return motionSamples(maxSamples, Math.acos(Math.min(1, Math.max(-1, dot))), move, verticalFov(Math.min(a.fov, b.fov)), h);
  }

  /**
   * Draw sample `n` of the `count` a blurred layer is averaged from and add it to the viewer's
   * average `slot`. With motion blur the sample has its own moment, and everything that changes
   * over time with it (the camera, the field of view, the x-ray, where a player in focus is).
   */
  function addSample(blend: ViewerBlend, slot: number, layer: LayerSpec, n: number, count: number) {
    const tl = app.timeline;
    if (!tl) return;
    const s = blurSamples(count)[n];
    const t = plan.pieces[layer.piece].outStart + layer.local;
    const at = layer.shutter > 0 && s.back > 0 ? plan.sampleLayer(layer, sampleTime(t, layer.shutter, fps, s.back)) : layer;
    const step = layer.speed / fps;
    if (!moment || moment.tl !== tl || moment.time !== at.demoTime || moment.step !== step) {
      tl.viewStep = step;
      moment = { tl, time: at.demoTime, step, snap: tl.sample(at.demoTime) };
    }
    const cam = blend.add(slot, moment.snap, at.camera, {
      ...viewOptions(at),
      // a muzzle flash lasts one frame of the video, however many pictures that frame is made of
      frameTime: layer.speed / fps,
      ...(at.focus ? { lens: { x: s.lens[0], y: s.lens[1], focus: at.focus } } : {}),
    });
    if (n === 0) lastCamera = cam;
  }

  /** Every sample of a blurred layer, averaged onto the viewer canvas. */
  function renderBlurred(blend: ViewerBlend, slot: number, layer: LayerSpec, w: number, h: number) {
    sizeViewer(w, h);
    const count = sampleCount(layer, h);
    blend.begin(slot);
    for (let n = 0; n < count; n++) addSample(blend, slot, layer, n, count);
    blend.show(slot);
  }

  /**
   * The paused preview of a blurred layer: `held[slot]` gets its 3D picture as far as it has got.
   * The first call for a moment draws the one plain picture, so scrubbing costs what it always
   * did; every later call for the same moment adds samples for REFINE_MS, until all are in.
   */
  function refineBlurred(blend: ViewerBlend, slot: number, layer: LayerSpec, w: number, h: number) {
    const st = refine[slot];
    const g = heldCtx[slot];
    const key = [layer.piece, layer.local, w, h, maxSamples, whiteout(), widen].join('|');
    if (st.key !== key) {
      st.key = key;
      st.done = 0;
      st.count = sampleCount(layer, h);
      st.begun = false;
      renderView(layer, w, h);
      reset(g);
      g.drawImage(app.viewer.canvas, 0, 0, w, h);
      return;
    }
    if (st.begun && st.done >= st.count) return;
    sizeViewer(w, h);
    // the viewer lost the average (it was resized in between): from the start
    if (!st.begun || st.epoch !== blend.epoch) {
      blend.begin(slot);
      st.epoch = blend.epoch;
      st.done = 0;
      st.begun = true;
    }
    const until = performance.now() + REFINE_MS;
    do addSample(blend, slot, layer, st.done++, st.count); while (st.done < st.count && performance.now() < until);
    if (st.done >= Math.min(st.count, REFINE_SHOW)) {
      blend.show(slot);
      reset(g);
      g.drawImage(app.viewer.canvas, 0, 0, w, h);
    }
  }

  /** The HUD goes straight onto the layer's picture: the game adds its HUD sprites to the frame, and
   *  that only comes out right on the frame itself (on a see-through layer of its own the sprites
   *  would darken what is under them instead of adding to it). */
  function drawHud(g: CanvasRenderingContext2D, layer: LayerSpec, w: number, h: number) {
    const tl = app.timeline;
    const parts = layer.hud;
    if (!tl || !app.hud || !(parts.status || parts.killFeed || parts.crosshair)) return;
    const state = app.state as { showRadar?: boolean; showScoreboard?: boolean };
    const opts: HudOptions = {
      status: parts.status,
      killFeed: parts.killFeed,
      // chat and radio lines belong to the player's own HUD like the numbers do
      chat: parts.status,
      crosshair: parts.crosshair,
      scoreboard: false,
      // the Scoreboard box of the window: the scoreboard where the player had it open
      recordedScoreboard: parts.status && layer.firstPerson && state.showScoreboard === true,
      spectatorBars: parts.status && deadRecorder(tl, layer.demoTime, layer.hudSlot),
      // the game draws the radar with the rest of the HUD; the Radar box of the window switches it
      radar: parts.status && layer.firstPerson && state.showRadar !== false,
      scale: 1,
      ...(widen !== 1 ? { widen } : {}),
    };
    reset(g);
    g.save();
    try {
      app.hud.draw(g, w, h, tl, layer.demoTime, layer.hudSlot, opts);
    } catch (err) {
      if (!warned) { console.warn('[clips] HUD draw failed', err); warned = true; }
    }
    g.restore();
    reset(g);
  }

  function renderLayer(i: number, layer: LayerSpec, w: number, h: number, mode: BlendMode) {
    const g = layerCtx[i];
    reset(g);
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    const blend = mode !== 'off' && blurred(layer) ? app.viewer.blend ?? null : null;
    if (!app.timeline) { noDemo(g, w, h); return; }
    if (!blend) {
      refine[i].key = '';
      renderView(layer, w, h);
      g.drawImage(app.viewer.canvas, 0, 0, w, h);
    } else if (mode === 'full') {
      renderBlurred(blend, i, layer, w, h);
      g.drawImage(app.viewer.canvas, 0, 0, w, h);
    } else {
      refineBlurred(blend, i, layer, w, h);
      g.drawImage(held[i], 0, 0, w, h);
    }
    drawHud(g, layer, w, h);
  }

  /** The clip under the playhead seen from another camera: no HUD, no transition, and whatever
   *  the caller draws over it. */
  function drawLookFrom(ctx: CanvasRenderingContext2D, spec: FrameSpec, look: LookFrom, w: number, h: number) {
    const tr = spec.transition;
    const layer = tr ? (tr.progress < 0.5 ? tr.from : tr.to) : spec.layers[0];
    reset(ctx);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    if (!renderView(layer, w, h, look.camera)) { noDemo(ctx, w, h); return; }
    ctx.drawImage(app.viewer.canvas, 0, 0, w, h);
    if (look.over) {
      ctx.save();
      try { look.over(ctx, w, h, layer); } catch (err) {
        if (!warned) { console.warn('[clips] drawing over the view failed', err); warned = true; }
      }
      ctx.restore();
      reset(ctx);
    }
  }

  function noDemo(g: CanvasRenderingContext2D, w: number, h: number) {
    reset(g);
    g.fillStyle = 'rgb(30, 34, 27)';
    g.fillRect(0, 0, w, h);
    g.fillStyle = TEXT_LIGHT;
    g.font = `${Math.round(h / 30)}px ${FONT_UI}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('Open the demo of this highlight to see it.', w / 2, h / 2);
  }

  // ------------------------------------------------------------ transitions

  function composeTransition(g: CanvasRenderingContext2D, a: HTMLCanvasElement, b: HTMLCanvasElement, type: StitchTransition, p: number, dur: number, w: number, h: number) {
    reset(g);
    switch (type) {
      case 'cut':
        g.drawImage(b, 0, 0);
        return;
      case 'fade': {
        g.drawImage(a, 0, 0);
        g.globalAlpha = smoothstep(p);
        g.drawImage(b, 0, 0);
        return;
      }
      case 'dip_black': {
        // out to black, a short hold, then in from black
        const hold = 0.12;
        const k = 0.5 - hold / 2;
        g.fillStyle = '#000';
        g.fillRect(0, 0, w, h);
        g.globalAlpha = p < 0.5 ? 1 - smoothstep(p / k) : 1 - smoothstep((1 - p) / k);
        g.drawImage(p < 0.5 ? a : b, 0, 0);
        return;
      }
      case 'whip': {
        // Both frames on one strip moving left fast, smeared horizontally by the speed.
        const e = easeInOutQuint(p);
        const speed = Math.sin(Math.PI * clamp01(p));
        const x = -e * w;
        const smear = speed * speed * w * 0.16;
        const n = smear > 1 ? 12 : 1;
        g.filter = smear > 1 ? `blur(${Math.min(6, smear / 30).toFixed(2)}px)` : 'none';
        for (let i = 0; i < n; i++) {
          const off = n === 1 ? 0 : (i / (n - 1) - 0.5) * smear;
          g.globalAlpha = 1 / (i + 1);
          g.drawImage(a, x + off, 0);
          g.drawImage(b, x + w + off, 0);
        }
        g.filter = 'none';
        g.globalAlpha = 1;
        return;
      }
      case 'zoom': {
        // Fly into the centre of A, come out of the centre of B; zoom blur from stacked scales.
        const into = p < 0.5;
        const q = into ? p / 0.5 : (p - 0.5) / 0.5;
        const k = into ? easeInCubic(q) : 1 - easeOutCubic(q);
        const src = into ? a : b;
        const s = 1 + 2.2 * k;
        const copies = k > 0.02 ? 6 : 1;
        for (let i = 0; i < copies; i++) {
          const si = s * (1 + 0.06 * k * i);
          g.globalAlpha = 1 / (i + 1);
          g.setTransform(si, 0, 0, si, w / 2 - (si * w) / 2, h / 2 - (si * h) / 2);
          g.drawImage(src, 0, 0);
        }
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = 0.5 * k * k;
        g.fillStyle = '#fff';
        g.fillRect(0, 0, w, h);
        return;
      }
      case 'glitch':
        glitch(g, a, b, p, dur, w, h);
        return;
    }
  }

  /** RGB channel split of `src` into g (opaque), red shifted by -off, blue by +off. */
  function rgbSplit(g: CanvasRenderingContext2D, src: HTMLCanvasElement, off: number, w: number, h: number) {
    reset(g);
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    const chans: [string, number][] = [['rgb(255,0,0)', -off], ['rgb(0,255,0)', 0], ['rgb(0,0,255)', off]];
    for (const [color, dx] of chans) {
      reset(tmp2Ctx);
      tmp2Ctx.drawImage(src, 0, 0);
      tmp2Ctx.globalCompositeOperation = 'multiply';
      tmp2Ctx.fillStyle = color;
      tmp2Ctx.fillRect(0, 0, w, h);
      g.globalCompositeOperation = 'lighter';
      g.drawImage(tmp2, dx, 0);
    }
    reset(g);
  }

  function glitch(g: CanvasRenderingContext2D, a: HTMLCanvasElement, b: HTMLCanvasElement, p: number, dur: number, w: number, h: number) {
    // Noise changes 30 times per output second, seeded by where we are in the transition.
    const tick = Math.floor(p * Math.max(0.05, dur) * 30);
    const intensity = Math.pow(1 - Math.abs(p - 0.5) * 2, 0.7);
    // Around the cut the two frames flicker.
    let src = p < 0.5 ? a : b;
    if (Math.abs(p - 0.5) < 0.22 && hash01(tick, 7) < 0.45) src = src === a ? b : a;
    const off = Math.round(intensity * w * 0.012 * (0.6 + hash01(tick, 3)));
    rgbSplit(tmpCtx, src, off, w, h);
    reset(g);
    g.drawImage(tmp, 0, 0);
    // Horizontal slices pushed sideways, some taken from the other clip.
    const slices = Math.round(4 + intensity * 10);
    for (let i = 0; i < slices; i++) {
      const y = Math.floor(hash01(tick, 100 + i) * h);
      const sh = Math.max(2, Math.floor(hash01(tick, 200 + i) * h * 0.09 * intensity + h * 0.004));
      const dx = Math.round((hash01(tick, 300 + i) - 0.5) * w * 0.14 * intensity);
      const from = hash01(tick, 400 + i) < 0.3 ? (src === a ? b : a) : tmp;
      g.drawImage(from, 0, y, w, sh, dx, y, w, sh);
    }
    // A few bright scan bars.
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      if (hash01(tick, 500 + i) > intensity) continue;
      const y = Math.floor(hash01(tick, 600 + i) * h);
      g.globalAlpha = 0.18 * intensity;
      g.fillStyle = i === 0 ? 'rgb(0,255,200)' : 'rgb(255,0,120)';
      g.fillRect(0, y, w, Math.max(1, Math.round(h * 0.003)));
    }
    reset(g);
  }

  // ------------------------------------------------------------ frame

  function draw(ctx: CanvasRenderingContext2D, wIn: number, hIn: number, t: number) {
    const w = Math.max(2, Math.round(wIn)), h = Math.max(2, Math.round(hIn));
    const spec = plan.at(t);
    lastSpec = spec;
    widen = viewWiden({ width: w, height: h, view: job.output.view });
    reset(ctx);
    if (spec.layers.length === 0) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = TEXT_LIGHT;
      ctx.font = `${Math.round(h / 30)}px ${FONT_UI}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Nothing to show: every clip is empty.', w / 2, h / 2);
      reset(ctx);
      return;
    }
    sizeAll(w, h);
    const look = options.lookFrom?.() ?? null;
    if (look) { drawLookFrom(ctx, spec, look, w, h); return; }
    const mode = options.blend?.() ?? 'off';
    const tr = spec.transition;
    if (!tr) {
      renderLayer(0, spec.layers[0], w, h, mode);
      reset(ctx);
      ctx.drawImage(layerCanvas[0], 0, 0, w, h);
      return;
    }
    // Two layers: render only the ones the transition shows right now, then mix them.
    const [showA, showB] = layersShown(tr.type, tr.progress);
    if (showA) renderLayer(0, tr.from, w, h, mode);
    if (showB) renderLayer(1, tr.to, w, h, mode);
    composeTransition(sceneCtx, layerCanvas[0], layerCanvas[1], tr.type, tr.progress, tr.duration, w, h);
    reset(ctx);
    ctx.drawImage(scene, 0, 0, w, h);
  }

  return {
    duration: plan.duration,
    plan,
    job,
    get lastSpec() { return lastSpec; },
    get lastCamera() { return lastCamera; },
    draw,
    dispose() {
      for (const c of [...layerCanvas, ...held, scene, tmp, tmp2]) { c.width = 1; c.height = 1; }
    },
  };
}
