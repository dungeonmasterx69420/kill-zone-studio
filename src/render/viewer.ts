// The 3D view: map, players, weapons, entities, effects, first-person weapon and x-ray, drawn
// with Three.js in GoldSrc coordinates (Z up, inches).
//
// Frame passes (renderer.autoClear off):
//   1. sky, centred on the camera, then depth cleared (the sky never hides anything);
//   2. main scene: world, brush entities, studio models, corpses, sprites and effects;
//   3. x-ray (option): living players and their weapons write stencil 1 where they pass the depth
//      test of the finished picture (pulled 12 units towards the camera, so feet in the floor do not
//      count as hidden); thick smoke in front of them clears the stencil again (smoke hides a player
//      as well as a wall); depth is reset to far wherever the stencil is not 1; then the players'
//      depth, then their team coloured silhouettes with a fresnel rim where depth matches. So only
//      parts really hidden behind something glow, and each pixel shows the nearest hidden surface once;
//   4. depth cleared, first-person weapon with the same fov (hidden when scoped or not in first person);
//   5. the screen fade (flashbang white, fade to black) of the player whose eyes the camera shows, over
//      all of it: the recorded one when the camera is the recorder's screen, else the flashbang
//      whiteout worked out from the grenades.
//
// Depth of field (RenderOptions.lens): the camera of passes 1 to 3 is moved to a point of the lens
// disc and its picture sheared so that the focus plane stays put (src/clips/focus.ts). The weapon
// of pass 4 is drawn from the middle of the lens, so it stays sharp: a real lens would smear a
// thing that close over half the picture, and the weapon is the one thing of the first person
// view that has to stay readable.
//
// A wider view (RenderOptions.widen, a vertical video that shows more than the game's angle): the
// camera of passes 1 to 3 opens by that factor and the weapon of pass 4 keeps the game's own
// projection. The weapon model ends just below the game's picture, so a wider angle would show
// where the arm stops.
//
// Averages (the `blend` of this viewer): a frame with motion blur or depth of field is drawn
// several times and the pictures are averaged (src/clips/blur.ts). Each picture is drawn onto the
// canvas as always, copied into a texture and added to a float texture; show() draws the sum
// divided by the count back onto the canvas. Summing in float keeps every picture's full weight
// however many there are. Pictures of one moment that differ only in their point of the lens (a
// frame with depth of field and no motion blur) show the same things: after the first, the scene
// is left as it is and only the camera moves, which takes a third of the time.
//
// Colours: the engine's gamma-space maths are kept, so the renderer writes shader output as is
// (outputColorSpace = LinearSRGBColorSpace, every texture NoColorSpace).
import * as THREE from 'three';
import type { CameraResult, CameraSpec, MapModel, RenderOptions, ViewerApi, ViewerBlend } from '../contract/modules.ts';
import type { DemoTimeline, Snapshot, Vec3 } from '../contract/types.ts';
import { focusDepth, lensRadius, lensRoom, lensShift, LENS_WALL_GAP } from '../clips/focus.ts';
import type { GameFS } from '../core/gamefs.ts';
import { angleVectors, orientCamera } from '../core/goldsrc.ts';
import { StudioCache } from './studio/cache.ts';
import { StudioInstance } from './studio/gpu.ts';
import { frameUniforms, setXrayStencil } from './studio/shader.ts';
import { SpriteCache } from './sprites.ts';
import { CameraController } from './camera.ts';
import { PlayerRenderer } from './players.ts';
import { EntityRenderer } from './entities.ts';
import { EffectsRenderer, oneFrameTime } from './effects.ts';
import { screenFadeAt } from './screenfade.ts';
import { ViewModelRenderer } from './viewmodel.ts';
import { ModelLighting } from './light.ts';
import { setColorSettings } from './lighting.ts';
import { setDlights, setElights } from './dlights.ts';
import type { ColorSettings } from './lighting.ts';

const NEAR = 4;
const FAR = 32768;

/** A triangle strip over the whole target; uv runs 0..1 over it. */
const FULL_VERTEX = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';

export class Viewer implements ViewerApi {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: THREE.WebGLRenderer;
  private fs: GameFS;
  private map: MapModel | null = null;
  private tl: DemoTimeline | null = null;

  private skyScene = new THREE.Scene();
  private scene = new THREE.Scene();
  private xrayScene = new THREE.Scene();
  private vmScene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(90, 4 / 3, NEAR, FAR);
  private vmCamera = new THREE.PerspectiveCamera(90, 4 / 3, 1, 4096);

  private studio: StudioCache;
  private sprites: SpriteCache;
  private cameras = new CameraController();
  private players: PlayerRenderer;
  private entities: EntityRenderer;
  private effects: EffectsRenderer;
  private viewModel: ViewModelRenderer;
  private lighting = new ModelLighting(null);
  private worldRoot = new THREE.Group();
  private farReset: THREE.Mesh;
  private fadeScene = new THREE.Scene();
  private fadeMaterial: THREE.ShaderMaterial;
  /** Hidden player with x-ray materials: keeps the x-ray shader programs compiled (see warmXray). */
  private xrayWarm: StudioInstance | null = null;

  private cssWidth = 1;
  private cssHeight = 1;
  private lastViewProj = new THREE.Matrix4();
  private lastValid = false;
  /** Demo time of the frame drawn before this one. */
  private lastTime = -Infinity;
  /** What the scene was last filled for, when that can be used again (see sameScene). */
  private filled: { snap: Snapshot; key: string } | null = null;

  /** Averaging pictures (see the top of this file); null when the graphics card cannot. */
  readonly blend: ViewerBlend | null;
  /** The picture on the canvas as a texture, for adding it to a sum. */
  private blendCopy: THREE.FramebufferTexture | null = null;
  private blendSums: (THREE.WebGLRenderTarget | null)[] = [null, null];
  private blendCounts = [0, 0];
  private blendEpoch = 0;
  private blendType: THREE.TextureDataType | null = null;
  private blendScene = new THREE.Scene();
  private blendAdd: THREE.ShaderMaterial;
  private blendShow: THREE.ShaderMaterial;
  private blendQuad: THREE.Mesh;

  constructor(canvas: HTMLCanvasElement, fs: GameFS) {
    this.canvas = canvas;
    this.fs = fs;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, stencil: true });
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.sortObjects = true;
    this.renderer.info.autoReset = false; // counted per frame (several passes), reset in render()
    this.cssWidth = canvas.clientWidth || canvas.width || 1;
    this.cssHeight = canvas.clientHeight || canvas.height || 1;
    this.renderer.setSize(this.cssWidth, this.cssHeight, false);

    this.studio = new StudioCache(fs);
    this.sprites = new SpriteCache(fs);
    this.scene.add(this.worldRoot);
    this.players = new PlayerRenderer(this.studio, this.scene, this.xrayScene);
    this.entities = new EntityRenderer(this.studio, this.scene);
    this.effects = new EffectsRenderer(this.sprites, this.scene, this.vmScene, fs, this.studio);
    this.xrayScene.add(this.effects.xrayOccluders);
    this.viewModel = new ViewModelRenderer(this.studio, this.vmScene);
    for (const s of [this.skyScene, this.scene, this.xrayScene, this.vmScene]) {
      s.matrixWorldAutoUpdate = true;
    }

    // Full screen quad at the far plane: resets depth where the stencil says no visible player.
    const quad = new THREE.PlaneGeometry(2, 2);
    const resetMat = new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 1.0, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
      depthFunc: THREE.AlwaysDepth,
      depthWrite: true,
      colorWrite: false,
    });
    setXrayStencil(resetMat);
    this.farReset = new THREE.Mesh(quad, resetMat);
    this.farReset.frustumCulled = false;
    this.farReset.renderOrder = -1000;
    this.xrayScene.add(this.farReset);
    // Full screen quad for the screen fade: the colour over the picture, or the picture times the colour.
    this.fadeMaterial = new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform vec4 uFade; void main() { gl_FragColor = uFade; }',
      uniforms: { uFade: { value: new THREE.Vector4(0, 0, 0, 0) } },
      transparent: true, depthTest: false, depthWrite: false,
    });
    const fadeQuad = new THREE.Mesh(quad, this.fadeMaterial);
    fadeQuad.frustumCulled = false;
    this.fadeScene.add(fadeQuad);

    // Averages: one material adds the copied picture to a sum, the other draws a sum divided by
    // its count.
    this.blendAdd = new THREE.ShaderMaterial({
      vertexShader: FULL_VERTEX,
      fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0); }',
      uniforms: { map: { value: null } },
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      depthTest: false, depthWrite: false,
    });
    this.blendShow = new THREE.ShaderMaterial({
      vertexShader: FULL_VERTEX,
      fragmentShader: 'uniform sampler2D map; uniform float scale; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb * scale, 1.0); }',
      uniforms: { map: { value: null }, scale: { value: 1 } },
      blending: THREE.NoBlending, depthTest: false, depthWrite: false,
    });
    this.blendQuad = new THREE.Mesh(quad, this.blendAdd);
    this.blendQuad.frustumCulled = false;
    this.blendScene.add(this.blendQuad);
    // A sum needs a float texture that can be drawn to. 32 bit floats when the card can blend
    // into them, else 16 bit ones (enough for the sample counts in use).
    const ext = this.renderer.extensions;
    if (ext.has('EXT_color_buffer_float') && ext.has('EXT_float_blend')) this.blendType = THREE.FloatType;
    else if (ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float')) this.blendType = THREE.HalfFloatType;
    if (!this.blendType) console.warn('[viewer] this graphics card cannot draw to float textures: no motion blur or depth of field');
    const epoch = (): number => this.blendEpoch;
    this.blend = this.blendType ? {
      get epoch() { return epoch(); },
      begin: (slot) => this.beginBlend(slot),
      add: (slot, snap, camera, opts) => this.addBlend(slot, snap, camera, opts),
      count: (slot) => this.blendCounts[slot] ?? 0,
      show: (slot) => this.showBlend(slot),
    } : null;
    void this.effects.preload();
  }

  setMap(map: MapModel | null): void {
    if (map === this.map) return;
    if (this.map) {
      this.worldRoot.remove(this.map.world);
      if (this.map.sky) this.skyScene.remove(this.map.sky);
    }
    this.map = map;
    this.filled = null;
    this.entities.setMap(map);
    this.entities.clear();
    if (map) {
      this.worldRoot.add(map.world);
      if (map.sky) this.skyScene.add(map.sky);
    }
    this.syncColor();
    this.lighting = new ModelLighting(map);
    this.lighting.useDemoSky(this.tl?.info.sky);
  }

  /** Models use the map's colour settings (module B's optional `gamma` getter), defaults without. */
  private syncColor(): void {
    const g = (this.map as (MapModel & { gamma?: Partial<ColorSettings> }) | null)?.gamma;
    setColorSettings(g ?? null);
  }

  async setTimeline(tl: DemoTimeline | null): Promise<void> {
    this.tl = tl;
    this.filled = null;
    this.xrayWarm?.dispose();
    this.xrayWarm = null;
    this.players.clear();
    this.entities.clear();
    this.viewModel.clear();
    this.cameras.reset();
    this.effects.setTimeline(tl);
    this.viewModel.setTimeline(tl);
    if (!tl) return;
    this.lighting.useDemoSky(tl.info.sky);
    // files that were not there for an earlier demo may be there now (fetched, or put in the game folder)
    this.studio.retryMissing();
    this.sprites.retryMissing();
    const paths = new Set<string>();
    for (const p of this.players.preloadPaths(tl)) paths.add(p);
    for (const p of this.entities.preloadPaths(tl.resources.models)) paths.add(p);
    // First-person weapons: the demo's own v_ models and the ones derived for other players' p_ models.
    for (const p of this.viewModel.preloadPaths(tl)) paths.add(p);
    const sprites = tl.resources.models.filter((m) => m.toLowerCase().endsWith('.spr'));
    await Promise.all([
      ...[...paths].map((p) => this.studio.load(p)),
      ...sprites.map((s) => this.sprites.load(s)),
      this.effects.preload(),
    ]);
    if (this.tl === tl) await this.warmXray(tl);
  }

  /**
   * Compile the x-ray pass's shaders now instead of on the first frame with x-ray on (that frame
   * stalled about 140 ms). The programs are shared by every player's x-ray materials and stay
   * compiled while one material uses them, so the instance is kept, hidden.
   */
  private async warmXray(tl: DemoTimeline): Promise<void> {
    this.xrayWarm?.dispose();
    this.xrayWarm = null;
    const gpu = this.players.preloadPaths(tl).map((p) => this.studio.get(p)).find((g) => !!g) ?? null;
    if (!gpu) return;
    const inst = new StudioInstance(gpu, { xray: true });
    this.xrayWarm = inst;
    this.xrayScene.add(inst.xrayObject);
    try {
      await this.renderer.compileAsync(this.xrayScene, this.camera);
    } catch (e) {
      console.warn('[viewer] x-ray shaders could not be compiled ahead:', (e as Error).message);
    }
    inst.xrayObject.visible = false;
  }

  setSize(width: number, height: number, pixelRatio = 1): void {
    this.cssWidth = Math.max(1, Math.round(width));
    this.cssHeight = Math.max(1, Math.round(height));
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(this.cssWidth, this.cssHeight, false);
    this.fitBlend();
  }

  // ------------------------------------------------------------ averages

  /** Drop the sums when the canvas is not their size any more. True when they fit (or are yet to
   *  be made). */
  private fitBlend(): boolean {
    const copy = this.blendCopy;
    if (!copy) return true;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (copy.image.width === size.x && copy.image.height === size.y) return true;
    this.dropBlend();
    return false;
  }

  private dropBlend(): void {
    this.blendCopy?.dispose();
    this.blendCopy = null;
    for (const t of this.blendSums) t?.dispose();
    this.blendSums = [null, null];
    this.blendCounts = [0, 0];
    this.blendEpoch++;
  }

  private blendSum(slot: number): THREE.WebGLRenderTarget {
    this.fitBlend();
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (!this.blendCopy) {
      // the canvas has no alpha, and a copy of it has to have the same channels
      const copy = new THREE.FramebufferTexture(size.x, size.y);
      copy.format = THREE.RGBFormat;
      copy.internalFormat = 'RGB8';
      copy.colorSpace = THREE.NoColorSpace;
      copy.minFilter = copy.magFilter = THREE.NearestFilter;
      copy.generateMipmaps = false;
      this.blendCopy = copy;
    }
    let sum = this.blendSums[slot];
    if (!sum) {
      sum = new THREE.WebGLRenderTarget(size.x, size.y, {
        type: this.blendType ?? THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.NoColorSpace,
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, depthBuffer: false, stencilBuffer: false,
      });
      this.blendSums[slot] = sum;
    }
    return sum;
  }

  private beginBlend(slot: number): void {
    const r = this.renderer;
    const sum = this.blendSum(slot);
    r.setRenderTarget(sum);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    r.setClearColor(0x000000, 1);
    r.setRenderTarget(null);
    this.blendCounts[slot] = 0;
  }

  private addBlend(slot: number, snap: Snapshot, spec: CameraSpec, opts: RenderOptions): CameraResult {
    const r = this.renderer;
    if (!this.blendSums[slot] || !this.fitBlend()) this.beginBlend(slot);
    const sum = this.blendSum(slot);
    const result = this.render(snap, spec, opts);
    r.copyFramebufferToTexture(this.blendCopy!);
    this.blendAdd.uniforms.map.value = this.blendCopy;
    this.blendQuad.material = this.blendAdd;
    r.setRenderTarget(sum);
    r.render(this.blendScene, this.camera);
    r.setRenderTarget(null);
    this.blendCounts[slot]++;
    return result;
  }

  private showBlend(slot: number): void {
    const sum = this.blendSums[slot];
    const n = this.blendCounts[slot];
    if (!sum || !(n > 0)) return;
    const r = this.renderer;
    this.blendShow.uniforms.map.value = sum.texture;
    this.blendShow.uniforms.scale.value = 1 / n;
    this.blendQuad.material = this.blendShow;
    r.setRenderTarget(null);
    r.render(this.blendScene, this.camera);
  }

  // ------------------------------------------------------------ a frame

  /**
   * Depth of field: move the main camera to its point of the lens and shear its picture so that
   * the focus plane stays where it is. Returns where the camera is now. Next to a wall the camera
   * goes less far, so it never looks out of the wall.
   */
  private applyLens(origin: Vec3, angles: Vec3, fovY: number, lens: RenderOptions['lens']): Vec3 {
    if (!lens || !(lens.focus.strength > 0)) return origin;
    const { forward, right, up } = angleVectors(angles);
    const depth = focusDepth(lens.focus, origin, forward);
    const radius = lensRadius(lens.focus.strength, depth, fovY);
    const at: [number, number] = [lens.x, lens.y];
    let shift = lensShift(at, radius, depth);
    const len = Math.hypot(shift.right, shift.up);
    if (!(len > 1e-4)) return origin;
    if (this.map) {
      const k = (len + LENS_WALL_GAP) / len;
      const end: Vec3 = [0, 1, 2].map((i) => origin[i] + (right[i] * shift.right + up[i] * shift.up) * k) as Vec3;
      const free = this.map.traceLine(origin, end).fraction;
      if (free < 1) shift = lensShift(at, radius, depth, lensRoom(len, free));
    }
    const eye: Vec3 = [0, 1, 2].map((i) => origin[i] + right[i] * shift.right + up[i] * shift.up) as Vec3;
    const cam = this.camera;
    cam.position.set(eye[0], eye[1], eye[2]);
    cam.updateMatrixWorld(true);
    const e = cam.projectionMatrix.elements;
    e[8] -= e[0] * shift.slopeX;
    e[9] -= e[5] * shift.slopeY;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    return eye;
  }

  render(snap: Snapshot, spec: CameraSpec, opts: RenderOptions): CameraResult {
    const time = opts.time;
    this.syncColor();
    const plan = this.cameras.compute(snap, spec, opts, this.tl, this.map);
    const aspect = this.cssWidth / this.cssHeight;
    // the scene may show a wider angle than the game's; the weapon in hand never does
    const widen = typeof opts.widen === 'number' && opts.widen > 0 ? opts.widen : 1;
    const fovY = widen === 1 ? plan.fovY : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(plan.fovY) / 2) * widen));
    for (const cam of [this.camera, this.vmCamera]) {
      cam.fov = cam === this.camera ? fovY : plan.fovY;
      cam.aspect = aspect;
      cam.updateProjectionMatrix();
      orientCamera(cam, plan.origin, plan.angles);
    }
    // where the main camera is: on its point of the lens with depth of field, else at the origin
    const eye = this.applyLens(plan.origin, plan.angles, fovY, opts.lens);
    frameUniforms.viewOrigin.value.set(plan.origin[0], plan.origin[1], plan.origin[2]);
    frameUniforms.viewRight.value.setFromMatrixColumn(this.camera.matrixWorld, 0);
    // set every frame, so a faded x-ray in a reel never carries over into the live view
    const unit = (v: number | undefined, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : def);
    const xrayStrength = opts.xray ? unit(opts.xrayStrength, 1) : 0;
    frameUniforms.xrayStrength.value = xrayStrength;
    frameUniforms.xrayGlow.value = unit(opts.xrayGlow, 0);

    // Scene contents for this frame. Another picture of the same moment from another point of the
    // lens finds them as the picture before it left them.
    const fill = this.sameScene(snap, spec, opts, plan);
    if (fill) {
      this.fillScene(snap, spec, opts, plan, eye);
      this.filled = fill;
    }

    // Passes.
    const r = this.renderer;
    r.info.reset();
    r.setRenderTarget(null);
    r.clear(true, true, true);
    if (this.map?.sky) {
      this.map.sky.position.set(eye[0], eye[1], eye[2]);
      this.map.sky.updateMatrixWorld(true);
      r.render(this.skyScene, this.camera);
      r.clearDepth();
    }
    r.render(this.scene, this.camera);
    if (xrayStrength > 0.001) r.render(this.xrayScene, this.camera);
    r.clearDepth();
    r.render(this.vmScene, this.vmCamera);
    // The screen fade of the player whose eyes the camera shows: the recorded one when the camera is
    // the recorder's screen (his own eyes or the player he watches in eye), else the flashbang
    // whiteout worked out from the grenades (the game itself shows none there, so it can be off).
    const pov = snap.pov;
    const recorded = !!pov && pov.viewEntity === plan.slot;
    const fades = recorded || opts.flashWhiteout !== false;
    if (this.tl && fades && spec.mode === 'pov' && plan.slot !== null && (recorded || plan.firstPerson !== null)) {
      const fade = screenFadeAt(recorded ? this.tl.screenFades : this.effects.flashFades(plan.slot), time);
      if (fade) {
        const m = this.fadeMaterial;
        if (fade.modulate) {
          // picture * (1 - strength + colour * strength)
          m.blending = THREE.CustomBlending;
          m.blendSrc = THREE.DstColorFactor;
          m.blendDst = THREE.ZeroFactor;
          const k = fade.strength;
          (m.uniforms.uFade.value as THREE.Vector4).set(1 - k + fade.color[0] * k, 1 - k + fade.color[1] * k, 1 - k + fade.color[2] * k, 1);
        } else {
          m.blending = THREE.NormalBlending;
          (m.uniforms.uFade.value as THREE.Vector4).set(fade.color[0], fade.color[1], fade.color[2], fade.strength);
        }
        r.render(this.fadeScene, this.camera);
      }
    }

    this.lastViewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.lastValid = true;
    return { origin: plan.origin, angles: plan.angles, fovY, slot: plan.slot, present: plan.present, dead: plan.dead ?? false };
  }

  /**
   * What the scene has to be filled for, or null when it already is: the picture before this one
   * was of the same snapshot from the same camera with the same options, and both said how long
   * a frame is (so nothing depends on the order they are drawn in). Only the pictures of an
   * average do, and of those the ones that differ in nothing but their point of the lens.
   */
  private sameScene(snap: Snapshot, spec: CameraSpec, opts: RenderOptions, plan: { origin: Vec3; angles: Vec3; fovY: number; firstPerson: number | null }): { snap: Snapshot; key: string } | null {
    if (opts.frameTime === undefined) return { snap, key: '' };
    const key = [
      spec.mode, plan.origin, plan.angles, plan.fovY, plan.firstPerson, opts.time, opts.frameTime, opts.xray, opts.xrayStrength, opts.xrayGlow,
      opts.showViewModel, opts.fov, opts.hideSlots, opts.flashWhiteout, opts.widen,
    ].join('|');
    const was = this.filled;
    return was && was.key !== '' && was.snap === snap && was.key === key ? null : { snap, key };
  }

  /** Put this frame's players, entities, effects and first person weapon into the scenes. */
  private fillScene(snap: Snapshot, spec: CameraSpec, opts: RenderOptions, plan: Parameters<ViewModelRenderer['update']>[1], eye: Vec3): void {
    const time = opts.time;
    const firstPerson = plan.firstPerson;
    // explosion lights first: they light the walls (shader) and the models near them
    const dlights = this.effects.dynamicLights(time);
    this.lighting.dlights = dlights;
    setDlights(dlights);
    this.players.update({ snap, time, tl: this.tl, opts, firstPerson, lighting: this.lighting });
    const world = this.map;
    this.effects.begin(eye, world ? (from, to) => world.traceLine(from, to).fraction : undefined);
    // the round shadow under every living player that is drawn
    for (const ps of snap.players) {
      if (ps.alive && this.players.drawn.has(ps.slot)) this.effects.shadow(ps.origin, 12, this.map);
    }
    this.entities.update(snap.entities, time, this.lighting, this.effects, this.players.drawn);
    if (this.entities.bomb) this.effects.bombLight(this.entities.bomb, time);
    // what the game shows for one drawn frame (muzzle flashes) stays for the time this frame covers
    const frameTime = oneFrameTime(opts.frameTime ?? time - this.lastTime);
    this.lastTime = time;
    const vm = this.viewModel.update(snap, plan, time, opts.showViewModel && spec.mode === 'pov', this.lighting, frameTime);
    const byslot = new Map(snap.players.map((p) => [p.slot, p]));
    this.effects.timelineEffects({
      time, tl: this.tl, map: this.map, firstPerson,
      muzzle: (slot) => this.players.muzzle(slot),
      viewMuzzle: vm.muzzle,
      viewShellPort: (i) => this.viewModel.shellPort(i),
      ducking: (slot) => byslot.get(slot)?.ducking ?? null,
      entities: snap.entities,
      viewOrigin: plan.origin,
      lighting: this.lighting,
      frameTime,
    });
    if (vm.flash) this.effects.viewModelFlash(vm.flash.pos, vm.flash.type, vm.flash.seed);
    setElights(this.effects.elights);
    this.effects.finish(this.camera);

    // Animated textures and water of the map follow the demo time (module B's optional setTime).
    (this.map as (MapModel & { setTime?: (t: number) => void }) | null)?.setTime?.(time);
  }

  project(point: Vec3): { x: number; y: number } | null {
    if (!this.lastValid) return null;
    const v = new THREE.Vector4(point[0], point[1], point[2], 1).applyMatrix4(this.lastViewProj);
    if (v.w <= 0) return null;
    return { x: ((v.x / v.w + 1) / 2) * this.cssWidth, y: ((1 - v.y / v.w) / 2) * this.cssHeight };
  }

  dispose(): void {
    this.xrayWarm?.dispose();
    this.xrayWarm = null;
    this.players.clear();
    this.entities.clear();
    this.viewModel.clear();
    this.effects.dispose();
    this.dropBlend();
    this.blendAdd.dispose();
    this.blendShow.dispose();
    this.studio.dispose();
    this.sprites.dispose();
    if (this.map) {
      this.worldRoot.remove(this.map.world);
      if (this.map.sky) this.skyScene.remove(this.map.sky);
    }
    this.renderer.dispose();
  }
}
