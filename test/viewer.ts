// Test page for module C (studio models + 3D viewer): http://127.0.0.1:5173/test/viewer.html
//  - Player models: every CS player model side by side with gait legs, aim sequence and p_ weapon,
//    sliders for view pitch / yaw / movement / time; x-ray with a wall in front.
//  - First person: v_ model preview with its sequences, as the recorder's demo camera would show it.
//  - Demo: a real demo parsed by module A, played through the Viewer API.
// The page drives time from the wall clock; the viewer itself only ever sees opts.time.
import * as THREE from 'three';
import { HttpGameFS, fetchDemo } from '../src/core/gamefs.ts';
import { Viewer } from '../src/render/viewer.ts';
import type { CameraSpec, MapModel } from '../src/contract/modules.ts';
import type { DemoEntry } from '../src/contract/modules.ts';
import type { DemoTimeline, PlayerState, Snapshot, Team, Vec3 } from '../src/contract/types.ts';
import { loadStudioModel } from '../src/formats/mdl.ts';
import type { StudioModel } from '../src/formats/mdl.ts';
import { angleVectors } from '../src/core/goldsrc.ts';

const optional = import.meta.glob(['/src/render/map/index.ts', '/src/demo/client.ts']);
type LoadMapFn = (fs: HttpGameFS, name: string, onProgress?: (f: number) => void, opts?: { skyName?: string }) => Promise<MapModel>;
type ParseFn = (bytes: Uint8Array, opts?: { fileName?: string; onProgress?: (f: number) => void }) => Promise<DemoTimeline>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const statusEl = $('status');
const logEl = $('log');
const fs = new HttpGameFS();
const viewer = new Viewer(canvas, fs);

function log(s: string): void {
  logEl.textContent = (s + '\n' + (logEl.textContent ?? '')).slice(0, 4000);
  console.log('[viewer-test]', s);
}

// ------------------------------------------------------------------ test world without a map

/** Flat floor at z = 0, a grid, and an optional wall; traces against floor and wall. */
class TestMap implements MapModel {
  readonly name = 'test';
  readonly world = new THREE.Group();
  readonly sky = null;
  readonly entities: Record<string, string>[] = [];
  readonly bounds = { min: [-4096, -4096, -64] as Vec3, max: [4096, 4096, 1024] as Vec3 };
  wall: { min: Vec3; max: Vec3 } | null = { min: [-300, -70, 0], max: [0, -54, 58] };
  private wallMesh: THREE.Mesh;

  constructor() {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(4096, 4096), new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 p; void main(){ p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying vec2 p; void main(){ vec2 g = abs(fract(p / 64.0 + 0.5) - 0.5) * 64.0; float l = min(g.x, g.y) < 0.8 ? 0.42 : 0.24; gl_FragColor = vec4(vec3(l), 1.0); }',
    }));
    this.world.add(floor);
    const wm = new THREE.ShaderMaterial({
      vertexShader: 'varying vec3 n; void main(){ n = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying vec3 n; void main(){ gl_FragColor = vec4(vec3(0.45, 0.40, 0.33) * (0.7 + 0.3 * abs(n.y)), 1.0); }',
    });
    this.wallMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), wm);
    this.world.add(this.wallMesh);
    this.setWall(true);
  }

  setWall(on: boolean): void {
    this.wall = on ? { min: [-300, -70, 0], max: [0, -54, 58] } : null;
    this.wallMesh.visible = on;
    if (this.wall) {
      const { min, max } = this.wall;
      this.wallMesh.scale.set(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      this.wallMesh.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    }
  }

  createBrushModel(): THREE.Object3D | null { return null; }
  applyRender(): void { /* no brush models */ }

  traceLine(start: Vec3, end: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null } {
    let best = 1;
    let normal: Vec3 | null = null;
    const d: Vec3 = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
    if (start[2] > 0 && end[2] < 0) {
      const f = start[2] / (start[2] - end[2]);
      if (f < best) { best = f; normal = [0, 0, 1]; }
    }
    if (this.wall) {
      let t0 = 0, t1 = 1, n: Vec3 | null = null;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(d[a]) < 1e-9) {
          if (start[a] < this.wall.min[a] || start[a] > this.wall.max[a]) { t0 = 2; break; }
          continue;
        }
        let ta = (this.wall.min[a] - start[a]) / d[a], tb = (this.wall.max[a] - start[a]) / d[a];
        let na: Vec3 = [0, 0, 0];
        na[a] = -1;
        if (ta > tb) { [ta, tb] = [tb, ta]; na = [0, 0, 0]; na[a] = 1; }
        if (ta > t0) { t0 = ta; n = na; }
        if (tb < t1) t1 = tb;
      }
      if (t0 <= t1 && t0 < best && t0 > 0) { best = t0; normal = n; }
    }
    return { fraction: best, endPos: [start[0] + d[0] * best, start[1] + d[1] * best, start[2] + d[2] * best], normal };
  }

  lightAt(): [number, number, number] { return [0.8, 0.8, 0.8]; }
  dispose(): void { /* nothing */ }
}

const testMap = new TestMap();
let map: MapModel = testMap;
let mapFloor: Vec3 = [0, 0, 0];   // where the model row stands
viewer.setMap(map);

async function setMapByName(name: string): Promise<void> {
  if (!name) {
    map = testMap;
    mapFloor = [0, 0, 0];
    viewer.setMap(map);
    return;
  }
  const loader = optional['/src/render/map/index.ts'];
  if (!loader) { log('module B map loader is not in the project yet'); return; }
  const mod = await loader() as { loadMap: LoadMapFn };
  log(`loading map ${name}...`);
  const m = await mod.loadMap(fs, name);
  map = m;
  viewer.setMap(m);
  // Stand the row on the floor near a CT spawn.
  const sp = m.entities.find((e) => e.classname === 'info_player_start') ?? m.entities.find((e) => e.classname === 'info_player_deathmatch');
  const o = (sp?.origin ?? '0 0 0').split(/\s+/).map(Number) as Vec3;
  const tr = m.traceLine([o[0], o[1], o[2] + 8], [o[0], o[1], o[2] - 512]);
  mapFloor = [o[0], o[1], tr.endPos[2]];
  log(`map ${name} loaded; row placed at ${mapFloor.map((v) => v.toFixed(0)).join(' ')}`);
}

// ------------------------------------------------------------------ player model row

const PLAYER_MODELS = ['arctic', 'gign', 'gsg9', 'guerilla', 'leet', 'sas', 'terror', 'urban', 'vip'];
const TEAM_OF: Record<string, Team> = { arctic: 'T', guerilla: 'T', leet: 'T', terror: 'T', gign: 'CT', gsg9: 'CT', sas: 'CT', urban: 'CT', vip: 'CT' };
const WEAPONS = ['ak47', 'm4a1', 'awp', 'deagle', 'usp', 'glock18', 'knife', 'mp5', 'm3', 'm249', 'hegrenade', 'c4', 'elite', 'p90', 'famas', 'galil', 'scout', 'sg552', 'aug'];
const models = new Map<string, StudioModel>();

async function loadRowModels(): Promise<void> {
  await Promise.all(PLAYER_MODELS.map(async (m) => {
    const sm = await loadStudioModel(fs, `models/player/${m}/${m}.mdl`);
    if (sm) models.set(m, sm);
  }));
  const leet = models.get('leet');
  if (!leet) return;
  const gaitSel = $<HTMLSelectElement>('gait');
  for (const l of ['idle1', 'walk', 'run', 'crouch_idle', 'crouchrun', 'jump']) gaitSel.add(new Option(l, l));
  gaitSel.value = 'run';
  const seqSel = $<HTMLSelectElement>('seq');
  leet.sequences.forEach((s) => seqSel.add(new Option(`${s.index} ${s.label}`, s.label)));
  seqSel.value = 'ref_aim_ak47';
  const wSel = $<HTMLSelectElement>('weapon');
  for (const w of WEAPONS) wSel.add(new Option(w, w));
  wSel.value = 'ak47';
  const vSel = $<HTMLSelectElement>('vmodel');
  for (const w of WEAPONS) vSel.add(new Option(`v_${w}`, w));
  vSel.value = 'ak47';
  await refreshViewModelSeqs();
}

const num = (id: string) => Number(($<HTMLInputElement>(id)).value);

function rowSnapshot(t: number): Snapshot {
  const gaitLabel = ($<HTMLSelectElement>('gait')).value;
  const seqLabel = ($<HTMLSelectElement>('seq')).value;
  const weapon = ($<HTMLSelectElement>('weapon')).value;
  const pitch = num('pitch'), yaw = num('yaw'), moveDir = num('movedir');
  const players: PlayerState[] = [];
  PLAYER_MODELS.forEach((name, i) => {
    const m = models.get(name);
    if (!m) return;
    const gait = Math.max(0, m.findSequence((l) => l === gaitLabel));
    const seq = Math.max(0, m.findSequence((l) => l === seqLabel));
    const gs = m.sequences[gait];
    const cycle = gs.numFrames / (gs.fps || 30);
    const speed = gs.linearMovement[0] > 0 ? gs.linearMovement[0] / cycle : 0;
    const crouch = gaitLabel.startsWith('crouch');
    const md = (moveDir * Math.PI) / 180;
    players.push({
      slot: i + 1, present: true, alive: true, team: TEAM_OF[name],
      origin: [mapFloor[0] + (i - 4) * 64, mapFloor[1], mapFloor[2] + (crouch ? 18 : 36)],
      viewAngles: [pitch, yaw, 0], velocity: [Math.cos(md) * speed, Math.sin(md) * speed, 0], ducking: crouch,
      distance: speed * t, modelIndex: 0, model: `models/player/${name}/${name}.mdl`,
      sequence: seq, gaitSequence: gait, frame: 0, frameRate: 1, animTime: 0, blending: [0, 0], controller: [0, 0, 0, 0],
      weaponModel: `models/p_${weapon}.mdl`, weapon, effects: 0, renderMode: 0, renderAmt: 255, renderFx: 0,
      skin: 0, body: 0, health: 100, armor: 100, money: 800, hasBomb: false, hasDefuser: false,
    });
  });
  return { time: t, frameIndex: 0, players, entities: [], pov: null };
}

function rowCamera(): CameraSpec {
  const yaw = num('camyaw'), pitch = num('campitch'), dist = num('camdist');
  const target: Vec3 = [mapFloor[0], mapFloor[1], mapFloor[2] + 40];
  const f = angleVectors([pitch, yaw, 0]).forward;
  return { mode: 'free', origin: [target[0] - f[0] * dist, target[1] - f[1] * dist, target[2] - f[2] * dist], angles: [pitch, yaw, 0] };
}

// ------------------------------------------------------------------ first-person preview

let vmSeq = 0;
let vmStart = 0;
let vmModel: StudioModel | null = null;

async function refreshViewModelSeqs(): Promise<void> {
  const w = ($<HTMLSelectElement>('vmodel')).value;
  vmModel = await loadStudioModel(fs, `models/v_${w}.mdl`);
  const box = $('vmseqs');
  box.textContent = '';
  vmModel?.sequences.forEach((s) => {
    const b = document.createElement('button');
    b.textContent = s.label;
    b.onclick = () => { vmSeq = s.index; vmStart = time; };
    box.appendChild(b);
  });
  vmSeq = 0;
  vmStart = time;
}

function fpSnapshot(t: number): Snapshot {
  const w = ($<HTMLSelectElement>('vmodel')).value;
  const eye: Vec3 = [mapFloor[0], mapFloor[1] - 200, mapFloor[2] + 64];
  const row = rowSnapshot(t);
  return {
    ...row,
    pov: {
      origin: eye, angles: [num('pitch') * 0.2 + 4, 90, 0], punchAngle: [0, 0, 0], fov: num('fov'), viewEntity: 99,
      viewModel: `models/v_${w}.mdl`, weaponAnim: { sequence: vmSeq, body: 0, startTime: vmStart }, spectating: false,
    },
  };
}

// ------------------------------------------------------------------ demo playback

let tl: DemoTimeline | null = null;

async function listDemos(): Promise<void> {
  try {
    const r = await fetch('/api/demos');
    const demos = await r.json() as DemoEntry[];
    const sel = $<HTMLSelectElement>('demo');
    for (const d of demos) sel.add(new Option(`${d.name} (${(d.size / 1e6).toFixed(1)} MB)`, d.path));
  } catch (err) { log(`demo list failed: ${(err as Error).message}`); }
}

async function loadDemo(): Promise<void> {
  const loader = optional['/src/demo/client.ts'];
  if (!loader) { log('module A demo parser (src/demo/client.ts) is not in the project yet'); return; }
  const path = ($<HTMLSelectElement>('demo')).value;
  log(`fetching ${path}`);
  const bytes = await fetchDemo(path);
  const mod = await loader() as { parseDemoInWorker: ParseFn };
  const t0 = performance.now();
  const timeline = await mod.parseDemoInWorker(bytes, { fileName: path.split(/[\\/]/).pop() });
  log(`parsed in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${timeline.info.mapName}, ${timeline.players.length} players, ${timeline.rounds.length} rounds, recorder slot ${timeline.info.recorderSlot}`);
  const mapLoader = optional['/src/render/map/index.ts'];
  if (mapLoader) {
    const mm = await mapLoader() as { loadMap: LoadMapFn };
    map = await mm.loadMap(fs, timeline.info.mapName, undefined, { skyName: timeline.info.skyName || undefined });
    viewer.setMap(map);
  }
  const tp = performance.now();
  await viewer.setTimeline(timeline);
  log(`models preloaded in ${((performance.now() - tp) / 1000).toFixed(1)} s`);
  tl = timeline;
  const rsel = $<HTMLSelectElement>('round');
  rsel.textContent = '';
  for (const r of timeline.rounds) rsel.add(new Option(`round ${r.number}${r.warmup ? ' (warmup)' : ''} ${r.winner ?? ''}`, String(r.freezeEndTime)));
  const ssel = $<HTMLSelectElement>('slot');
  ssel.textContent = '';
  for (const p of timeline.players) ssel.add(new Option(`${p.slot} ${p.name} ${p.team}${p.isRecorder ? ' (rec)' : ''}`, String(p.slot)));
  ssel.value = String(timeline.info.recorderSlot || timeline.players[0]?.slot || 1);
  time = timeline.rounds[0]?.freezeEndTime ?? timeline.info.startTime;
  const ts = $<HTMLInputElement>('time');
  ts.min = String(timeline.info.startTime);
  ts.max = String(timeline.info.endTime);
  ts.value = String(time);
}

// ------------------------------------------------------------------ loop

let mode: 'models' | 'fp' | 'demo' = 'models';
let time = 0;
let last = performance.now();
let frames = 0, fpsAcc = 0, fps = 0;
let lastCam = '';
let freeCam: { origin: Vec3; angles: Vec3 } = { origin: [0, 0, 100], angles: [0, 0, 0] };

function setMode(m: typeof mode): void {
  mode = m;
  $('models-ui').classList.toggle('hidden', m !== 'models');
  $('fp-ui').classList.toggle('hidden', m !== 'fp');
  $('demo-ui').classList.toggle('hidden', m !== 'demo');
  const ts = $<HTMLInputElement>('time');
  if (m !== 'demo') { ts.min = '0'; ts.max = '10'; }
  else if (tl) { ts.min = String(tl.info.startTime); ts.max = String(tl.info.endTime); }
}

function applySize(): void {
  const [w, h] = ($<HTMLSelectElement>('size')).value.split('x').map(Number);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  viewer.setSize(w, h, 1);
}

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  fpsAcc += dt; frames++;
  if (fpsAcc > 0.5) { fps = frames / fpsAcc; frames = 0; fpsAcc = 0; }
  const playing = ($<HTMLInputElement>('play')).checked;
  const ts = $<HTMLInputElement>('time');
  if (playing) {
    const speed = mode === 'demo' ? Number(($<HTMLSelectElement>('speed')).value) : 1;
    time += dt * speed;
    if (mode !== 'demo' && time > 10) time -= 10;
    if (mode === 'demo' && tl && time > tl.info.endTime) time = tl.info.endTime;
    ts.value = String(time);
  } else {
    time = Number(ts.value);
  }
  const xray = ($<HTMLInputElement>('xray')).checked;
  let snap: Snapshot;
  let cam: CameraSpec;
  let showVm = true;
  if (mode === 'models') {
    snap = rowSnapshot(time);
    cam = rowCamera();
  } else if (mode === 'fp') {
    snap = fpSnapshot(time);
    cam = { mode: 'pov', slot: 99 };
  } else {
    if (!tl) { requestAnimationFrame(frame); return; }
    snap = tl.sample(time);
    const slot = Number(($<HTMLSelectElement>('slot')).value);
    const cm = ($<HTMLSelectElement>('cam')).value;
    cam = cm === 'pov' ? { mode: 'pov', slot } : cm === 'chase' ? { mode: 'chase', slot } : { mode: 'free', origin: freeCam.origin, angles: freeCam.angles };
    showVm = ($<HTMLInputElement>('showvm')).checked;
  }
  const t0 = performance.now();
  const res = viewer.render(snap, cam, { time, xray, showViewModel: showVm, fov: 90 });
  const ms = performance.now() - t0;
  if (cam.mode !== 'free') freeCam = { origin: res.origin, angles: res.angles };
  const info = viewer.renderer.info.render;
  const camTxt = `cam ${res.origin.map((v) => v.toFixed(0)).join(' ')} ang ${res.angles.map((v) => v.toFixed(1)).join(' ')} ${res.present ? '' : '(not in demo)'}`;
  lastCam = camTxt;
  statusEl.textContent = `${mode}  t=${time.toFixed(2)}  ${fps.toFixed(0)} fps  render ${ms.toFixed(1)} ms  calls ${info.calls}  tris ${info.triangles}\n${lastCam}`;
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ wiring

document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
  b.onclick = () => setMode(b.dataset.mode as typeof mode);
});
$<HTMLSelectElement>('map').onchange = () => { void setMapByName(($<HTMLSelectElement>('map')).value); };
$<HTMLSelectElement>('size').onchange = applySize;
$<HTMLInputElement>('wall').onchange = () => testMap.setWall(($<HTMLInputElement>('wall')).checked);
$<HTMLSelectElement>('vmodel').onchange = () => { void refreshViewModelSeqs(); };
$<HTMLButtonElement>('loaddemo').onclick = () => { loadDemo().catch((e) => log(`demo failed: ${(e as Error).message}`)); };
$<HTMLSelectElement>('round').onchange = () => { time = Number(($<HTMLSelectElement>('round')).value); };

// Free camera in demo mode: drag to look, WASD to move (only while the canvas has focus).
canvas.tabIndex = 0;
let drag: { x: number; y: number } | null = null;
canvas.onmousedown = (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.focus(); };
window.onmouseup = () => { drag = null; };
canvas.onmousemove = (e) => {
  if (!drag) return;
  freeCam.angles = [Math.max(-89, Math.min(89, freeCam.angles[0] + (e.clientY - drag.y) * 0.3)), freeCam.angles[1] - (e.clientX - drag.x) * 0.3, 0];
  drag = { x: e.clientX, y: e.clientY };
};
canvas.onkeydown = (e) => {
  const v = angleVectors(freeCam.angles);
  const s = e.shiftKey ? 64 : 16;
  const o = freeCam.origin;
  if (e.key === 'w') freeCam.origin = [o[0] + v.forward[0] * s, o[1] + v.forward[1] * s, o[2] + v.forward[2] * s];
  if (e.key === 's') freeCam.origin = [o[0] - v.forward[0] * s, o[1] - v.forward[1] * s, o[2] - v.forward[2] * s];
  if (e.key === 'a') freeCam.origin = [o[0] - v.right[0] * s, o[1] - v.right[1] * s, o[2] - v.right[2] * s];
  if (e.key === 'd') freeCam.origin = [o[0] + v.right[0] * s, o[1] + v.right[1] * s, o[2] + v.right[2] * s];
};

// Hooks for scripted checks from the browser console.
(window as unknown as Record<string, unknown>).__viewerTest = {
  viewer, setMode, setMapByName, loadDemo,
  setTime: (t: number) => { time = t; ($<HTMLInputElement>('play')).checked = false; ($<HTMLInputElement>('time')).value = String(t); },
  get tl() { return tl; },
  get time() { return time; },
  setFree: (origin: Vec3, angles: Vec3) => { freeCam = { origin, angles }; ($<HTMLSelectElement>('cam')).value = 'free'; },
  /** Set inputs by id (sliders, selects, checkboxes). */
  set: (values: Record<string, string | number | boolean>) => {
    for (const [id, v] of Object.entries(values)) {
      const el = $<HTMLInputElement>(id);
      if (el.type === 'checkbox') el.checked = Boolean(v); else el.value = String(v);
      el.dispatchEvent(new Event('change'));
    }
  },
  /** After two frames, send the canvas as PNG to a local collector (a test helper server on port 5287). */
  shot: (name: string) => new Promise<string>((resolve, reject) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      canvas.toBlob((b) => {
        if (!b) { reject(new Error('no blob')); return; }
        fetch(`http://127.0.0.1:5287/?name=${encodeURIComponent(name)}`, { method: 'POST', body: b })
          .then((r) => r.text()).then(resolve, reject);
      }, 'image/png');
    }));
  }),
};

setMode('models');
applySize();
void listDemos();
loadRowModels().then(() => requestAnimationFrame(frame), (e) => log(`model load failed: ${(e as Error).message}`));
