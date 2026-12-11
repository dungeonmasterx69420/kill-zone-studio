// First-person weapon. For the recorder's own camera the demo says exactly which view model and
// which weapon animation (sequence, start time) the game showed; for other players the viewer derives
// the view model from the held p_ model (viewModelPath: same folder, so server models such as
// models/cofserver/p_knife_15.mdl and models/shield/p_shield_deagle.mdl work) and plays what the
// player did with it (vmactions.ts): draw at a weapon switch, shots, reloads (shotguns shell by shell),
// pulling the pin and throwing grenades, knife swings and stabs, pressing the bomb button; idle between.
import type * as THREE from 'three';
import type { DemoTimeline, PlayerState, Snapshot, Vec3 } from '../contract/types.ts';
import type { StudioCache } from './studio/cache.ts';
import { StudioInstance } from './studio/gpu.ts';
import type { StudioGpuModel } from './studio/gpu.ts';
import { viewModelBones } from './studio/animate.ts';
import { attachmentPosition } from './studio/bones.ts';
import type { StudioModel } from '../formats/mdl.ts';
import type { ModelLighting, StudioLight } from './light.ts';
import { newStudioLight } from './light.ts';
import type { CameraPlan } from './camera.ts';
import { actionAt, buildVmActions } from './vmactions.ts';
import type { VmAction } from './vmactions.ts';

export interface ViewModelResult {
  /** Muzzle (attachment 0) of the drawn view model. */
  muzzle: Vec3 | null;
  /** Muzzle flash to draw this frame: R_MuzzleFlash type from the 5001 event, or null. */
  flash: { type: number; seed: number } | null;
}

/** Weapons with a stock first-person model models/v_<name>.mdl in cstrike. */
const STOCK_VIEW_MODELS = new Set([
  'ak47', 'aug', 'awp', 'c4', 'deagle', 'elite', 'famas', 'fiveseven', 'flashbang', 'g3sg1', 'galil', 'glock18',
  'hegrenade', 'knife', 'm249', 'm3', 'm4a1', 'mac10', 'mp5', 'p228', 'p90', 'scout', 'sg550', 'sg552',
  'smokegrenade', 'tmp', 'ump45', 'usp', 'xm1014',
]);

/**
 * First-person model for a held weapon model (PlayerState.weaponModel), from the demo's precached
 * models (lower case): the v_ model in the p_ model's own folder, else a precached v_ model of the same
 * name, else the stock models/v_<weapon>.mdl of the weapon it is based on (knife_15 -> knife,
 * usp_czds -> usp). null otherwise: a v_ model the server did not precache is not on the client either
 * (models/p_shield.mdl has no models/v_shield.mdl).
 */
export function viewModelPath(weaponModel: string, precached: ReadonlySet<string>): string | null {
  const m = /^(.*?)(?:^|\/)p_([^/]+)\.mdl$/i.exec(weaponModel.replace(/\\/g, '/').toLowerCase());
  if (!m) return null;
  const dir = m[1] ? m[1] + '/' : '';
  const name = m[2];
  const same = `${dir}v_${name}.mdl`;
  if (precached.has(same)) return same;
  for (const r of precached) if (r.endsWith(`/v_${name}.mdl`)) return r;
  const stock = (n: string) => (STOCK_VIEW_MODELS.has(n) ? `models/v_${n}.mdl` : null);
  const base = name === 'mp5navy' ? 'mp5' : name === 'glock' ? 'glock18' : name;
  return stock(base) ?? stock(base.split('_')[0]);
}

// v_m4a1.mdl / v_usp.mdl hold two sets: "idle", "shoot1"... with the silencer and "idle_unsil",
// "shoot1_unsil"... without. `unsil` picks the set; the first matching sequence otherwise.
function shootSequence(m: StudioModel, unsil: boolean | null): number {
  let s = unsil === null ? -1 : m.findSequence((l) => l.includes('shoot') && l.includes('unsil') === unsil);
  if (s < 0) s = m.findSequence((l) => l.includes('shoot'));
  if (s < 0) s = m.findSequence((l) => l.includes('slash') || l.includes('attack') || l.includes('stab'));
  return s;
}

function idleSequence(m: StudioModel, unsil: boolean | null): number {
  let s = unsil === null ? -1 : m.findSequence((l) => l.startsWith('idle') && l.includes('unsil') === unsil);
  if (s < 0) s = m.findSequence((l) => l.startsWith('idle'));
  return s >= 0 ? s : 0;
}

/** First sequence named one of `names` ("draw_unsil" first when the silencer is off), or -1. */
function namedSequence(m: StudioModel, names: readonly string[], unsil: boolean | null): number {
  for (const n of names) {
    if (unsil) {
      const u = m.findSequence((l) => l === `${n}_unsil`);
      if (u >= 0) return u;
    }
    const s = m.findSequence((l) => l === n);
    if (s >= 0) return s;
  }
  return -1;
}

/**
 * Shot animation for a player's n-th shot: the game picks shoot1 / shoot2 / shoot3 at random, so the
 * shot number picks one here; the dual Elites alternate right and left.
 */
function shootVariant(m: StudioModel, n: number, unsil: boolean | null): number {
  const all: number[] = [];
  for (let i = 0; i < m.sequences.length; i++) {
    const l = m.sequences[i].label.toLowerCase();
    if (!l.startsWith('shoot') || l.includes('empty') || l.includes('last')) continue;
    if (l.includes('unsil') !== (unsil === true)) continue;
    all.push(i);
  }
  if (!all.length) return shootSequence(m, unsil);
  const side = (want: string) => all.filter((i) => m.sequences[i].label.toLowerCase().includes(want));
  const left = side('left'), right = side('right');
  const pool = left.length && right.length ? (n % 2 ? left : right) : all;
  const k = left.length && right.length ? n >> 1 : n;
  return pool[(k * 7 + 3) % pool.length];
}

function seqDuration(m: StudioModel, seq: number): number {
  const sd = m.sequences[seq];
  return sd && sd.numFrames > 1 ? (sd.numFrames - 1) / (sd.fps || 30) : 0;
}

/** Shells a shotgun holds (the most it loads in one reload). */
const SHOTGUN_SHELLS: Record<string, number> = { m3: 8, xm1014: 7 };
/** Time between the end of pulling the pin and the throw (the player holds the grenade back). */
const PULLPIN_HOLD = 0.15;

export class ViewModelRenderer {
  private cache: StudioCache;
  private scene: THREE.Object3D;
  private inst: StudioInstance | null = null;
  private path = '';
  private light: StudioLight = newStudioLight();
  private shotTimes = new Map<number, Float64Array>();
  private tl: DemoTimeline | null = null;
  private precached = new Set<string>();
  /** Silencer flags of shots per "slot:weapon" (ShotEvent.silenced), in time order. */
  private silencer = new Map<string, { times: Float64Array; off: boolean[] }>();
  private viewPaths = new Map<string, string | null>();
  /** First-person actions per slot (buildVmActions), once the player models are loaded. */
  private actions = new Map<number, VmAction[]>();

  constructor(cache: StudioCache, scene: THREE.Object3D) {
    this.cache = cache;
    this.scene = scene;
  }

  setTimeline(tl: DemoTimeline | null): void {
    this.tl = tl;
    this.actions.clear();
    this.shotTimes.clear();
    this.viewPaths.clear();
    this.silencer.clear();
    this.precached = new Set((tl?.resources.models ?? []).map((m) => m.replace(/\\/g, '/').toLowerCase()));
    if (!tl) return;
    const per = new Map<number, number[]>();
    for (const s of tl.shots) {
      let a = per.get(s.slot);
      if (!a) per.set(s.slot, (a = []));
      a.push(s.time);
    }
    for (const [k, v] of per) this.shotTimes.set(k, Float64Array.from(v));
    const sil = new Map<string, { t: number[]; off: boolean[] }>();
    for (const s of tl.shots) {
      if (s.silenced === undefined) continue;
      const key = `${s.slot}:${s.weapon}`;
      let e = sil.get(key);
      if (!e) sil.set(key, (e = { t: [], off: [] }));
      e.t.push(s.time);
      e.off.push(!s.silenced);
    }
    for (const [k, e] of sil) this.silencer.set(k, { times: Float64Array.from(e.t), off: e.off });
  }

  /**
   * Silencer off on the player's M4A1 / USP at a time: the state of their last shot with it, or of the
   * next one before any; null when the demo does not say (other weapons, no event args).
   */
  private silencerOff(slot: number, weapon: string, time: number): boolean | null {
    const base = weapon.split('_')[0];
    if (base !== 'm4a1' && base !== 'usp') return null;
    const e = this.silencer.get(`${slot}:${base}`);
    if (!e || !e.times.length) return null;
    let lo = 0, hi = e.times.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (e.times[m] <= time) lo = m + 1; else hi = m; }
    return e.off[lo > 0 ? lo - 1 : 0];
  }

  private lastShot(slot: number, time: number): number | null {
    const a = this.shotTimes.get(slot);
    if (!a || !a.length) return null;
    let lo = 0, hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid] <= time) lo = mid + 1; else hi = mid;
    }
    return lo > 0 ? a[lo - 1] : null;
  }

  private hide(): ViewModelResult {
    if (this.inst) this.inst.object.visible = false;
    return { muzzle: null, flash: null };
  }

  private use(path: string, gpu: StudioGpuModel): StudioInstance {
    if (this.inst && this.path === path) return this.inst;
    this.inst?.dispose();
    this.inst = new StudioInstance(gpu, { xray: false, mirrored: true });
    this.path = path;
    this.scene.add(this.inst.object);
    return this.inst;
  }

  update(snap: Snapshot, cam: CameraPlan, time: number, show: boolean, lighting: ModelLighting): ViewModelResult {
    if (!show || cam.firstPerson === null || !cam.present || cam.csFov < 55) return this.hide();
    const slot = cam.firstPerson;
    const ps: PlayerState | undefined = snap.players.find((p) => p.slot === slot);
    let path: string | null = null;
    let seq = 0, start = 0, body = 0;
    let origin: Vec3, angles: Vec3;
    let shotFlash: { type: number; seed: number } | null = null;

    if (cam.exact && snap.pov) {
      const pov = snap.pov;
      path = pov.viewModel;
      if (!path) return this.hide();
      seq = pov.weaponAnim?.sequence ?? 0;
      start = pov.weaponAnim?.startTime ?? 0;
      body = pov.weaponAnim?.body ?? 0;
      origin = pov.origin;
      // The gun follows the view without the punch (V_CalcGunAngle runs before the punch is added).
      angles = [pov.angles[0] - pov.punchAngle[0], pov.angles[1] - pov.punchAngle[1], 0];
    } else {
      if (!ps || !ps.alive || !ps.weaponModel) return this.hide();
      path = this.viewPathFor(ps.weaponModel);
      if (!path) return this.hide();
      origin = cam.origin;
      angles = [cam.angles[0], cam.angles[1], 0];
    }
    const gpu = this.cache.get(path);
    if (!gpu) return this.hide();
    const model = gpu.model;

    const acts = cam.exact && snap.pov ? null : this.actionsFor(slot);
    if (acts && ps) {
      ({ seq, start } = this.derivedAnim(model, acts, slot, ps, time));
    } else if (!(cam.exact && snap.pov)) {
      // Derived animation: shoot sequence after each shot, idle otherwise.
      const unsil = ps?.weapon ? this.silencerOff(slot, ps.weapon, time) : null;
      const idle = idleSequence(model, unsil);
      const shoot = shootSequence(model, unsil);
      const last = this.lastShot(slot, time);
      seq = idle; start = -1e9;
      if (shoot >= 0 && last !== null) {
        const sd = model.sequences[shoot];
        const dur = sd.numFrames > 1 ? (sd.numFrames - 1) / (sd.fps || 30) : 0;
        if (time - last < dur) { seq = shoot; start = last; }
        else { seq = idle; start = last + dur; }
      }
    }

    const inst = this.use(path, gpu);
    inst.configure(body, 0, 0);
    viewModelBones(model, origin, angles, seq, start, time, inst.bones);
    lighting.light(ps ? ps.origin : origin, this.light);
    inst.setLight(this.light.ambient, this.light.shade, this.light.dir, this.light.color);
    inst.object.visible = true;
    const muzzle = attachmentPosition(model, inst.bones, 0);

    // Muzzle flash event (5001) of the playing sequence, shown for one frame time after it fires.
    const sd = model.sequences[seq];
    if (sd && muzzle) {
      for (const ev of sd.events) {
        if (ev.event !== 5001) continue;
        const t = start + ev.frame / (sd.fps || 30);
        if (time >= t && time - t < 0.035) shotFlash = { type: parseInt(ev.options, 10) || 0, seed: Math.floor(t * 1000) };
      }
    }
    return { muzzle, flash: shotFlash };
  }

  /** First-person actions of a player (cached per timeline), or null when the demo cannot give them yet. */
  private actionsFor(slot: number): VmAction[] | null {
    const tl = this.tl;
    if (!tl?.playerAnimEvents) return null;
    let a = this.actions.get(slot);
    if (a) return a;
    const labels = (path: string): readonly string[] | null => {
      const gpu = this.cache.get(path);
      if (gpu) return gpu.model.sequences.map((s) => s.label);
      return this.cache.settled(path) ? [] : null;
    };
    a = buildVmActions(slot, tl.playerAnimEvents(slot), tl.shots, tl.sounds, labels) ?? undefined;
    if (!a) return null;
    this.actions.set(slot, a);
    return a;
  }

  /** Sequences an action plays one after another (empty: straight back to idle). */
  private segments(m: StudioModel, a: VmAction, weapon: string | null, unsil: boolean | null): number[] {
    const one = (names: string[]) => { const s = namedSequence(m, names, unsil); return s >= 0 ? [s] : []; };
    switch (a.kind) {
      case 'draw': return one(['draw', 'deploy']);
      case 'shoot': { const s = shootVariant(m, a.n, unsil); return s >= 0 ? [s] : []; }
      case 'reload': {
        const begin = namedSequence(m, ['start_reload'], null);
        if (begin < 0) return one(['reload']);
        // Shotguns load shell by shell: as many as were fired since the last reload.
        const insert = namedSequence(m, ['insert'], null), end = namedSequence(m, ['after_reload'], null);
        const cap = SHOTGUN_SHELLS[weapon ?? ''] ?? 7;
        const out = [begin];
        if (insert >= 0) for (let i = Math.min(Math.max(a.n, 1), cap); i > 0; i--) out.push(insert);
        if (end >= 0) out.push(end);
        return out;
      }
      case 'throw': {
        const out = one(['throw']);
        if (a.more) out.push(...one(['deploy', 'draw']));
        return out;
      }
      case 'knife': return one(a.n % 2 ? ['midslash2', 'midslash1', 'slash2'] : ['midslash1', 'slash1']);
      case 'stab': return one(['stab', 'midslash1']);
      case 'plant': return one(['pressbutton']);
      case 'idle': return [];
    }
  }

  /** Sequence and start time for a player without view model data, from their actions. */
  private derivedAnim(m: StudioModel, acts: readonly VmAction[], slot: number, ps: PlayerState, time: number): { seq: number; start: number } {
    const unsilAt = (t: number) => (ps.weapon ? this.silencerOff(slot, ps.weapon, t) : null);
    const idle = idleSequence(m, unsilAt(time));
    const i = actionAt(acts, time);
    const a = i >= 0 ? acts[i] : null;
    let t = -1e9;
    if (a && a.weaponModel === ps.weaponModel) {
      t = a.time;
      const segs = this.segments(m, a, ps.weapon, unsilAt(a.time));
      for (const s of segs) {
        const d = seqDuration(m, s);
        if (time < t + d) return { seq: s, start: t };
        t += d;
      }
      // The finger stays on the button until the bomb is down or the player lets go.
      if (a.kind === 'plant' && segs.length) return { seq: segs[0], start: a.time };
    }
    // Pulling the pin: the server only shows the throw, so the pin comes out just before it.
    const next = acts[i + 1];
    if (next && next.kind === 'throw' && next.weaponModel === ps.weaponModel) {
      const pin = namedSequence(m, ['pullpin'], null);
      if (pin >= 0) {
        const from = Math.max(next.time - seqDuration(m, pin) - PULLPIN_HOLD, t);
        if (time >= from) return { seq: pin, start: from };
      }
    }
    return { seq: idle, start: t };
  }

  /** View model of a held p_ model (cached per timeline). */
  private viewPathFor(weaponModel: string): string | null {
    let p = this.viewPaths.get(weaponModel);
    if (p === undefined) {
      p = viewModelPath(weaponModel, this.precached);
      this.viewPaths.set(weaponModel, p);
    }
    return p;
  }

  /** Paths of every first-person weapon the demo can show: its precached v_ models and the ones derived from its p_ models. */
  preloadPaths(tl: DemoTimeline): string[] {
    const precached = new Set(tl.resources.models.map((m) => m.replace(/\\/g, '/').toLowerCase()));
    const out = new Set<string>();
    for (const m of precached) {
      if (/(^|\/)v_[^/]+\.mdl$/.test(m)) out.add(m);
      else if (/(^|\/)p_[^/]+\.mdl$/.test(m)) {
        const v = viewModelPath(m, precached);
        if (v) out.add(v);
      }
    }
    return [...out];
  }

  clear(): void {
    this.inst?.dispose();
    this.inst = null;
    this.path = '';
  }
}
