// Players, their held weapons, dying players and corpses.
//  - drawn from PlayerState: present and alive; dying players (dead, death sequence, not EF_NODRAW)
//    play their death sequence until the game's client corpse (ClCorpse) takes over;
//  - corpses from EffectEvent 'corpse': last frame of the death sequence, until the next round starts;
//  - x-ray twins for living players and their weapons.
import * as THREE from 'three';
import type { DemoTimeline, EffectEvent, PlayerState, Snapshot, Team, Vec3 } from '../contract/types.ts';
import type { RenderOptions } from '../contract/modules.ts';
import { TEAM_RGB } from '../core/goldsrc.ts';
import { teamModelPath } from '../core/serverfiles.ts';
import type { StudioCache } from './studio/cache.ts';
import { StudioInstance } from './studio/gpu.ts';
import type { StudioGpuModel } from './studio/gpu.ts';
import type { StudioModel } from '../formats/mdl.ts';
import { corpseBones, isDeathSequence, playerBones, weaponBones, SEQUENCE_BLEND_TIME } from './studio/animate.ts';
import type { PlayerPoseExt } from './studio/animate.ts';
import { attachmentPosition, estimateFrame } from './studio/bones.ts';
import { playerGait } from './gait.ts';
import type { ModelLighting, StudioLight } from './light.ts';
import { newStudioLight } from './light.ts';

const EF_NODRAW = 128;

interface Slot {
  body: StudioInstance | null;
  weapon: StudioInstance | null;
  bodyPath: string;
  weaponPath: string;
}

interface CorpseInfo { event: EffectEvent; until: number; index: number }

export interface PlayerFrame {
  snap: Snapshot;
  time: number;
  tl: DemoTimeline | null;
  opts: RenderOptions;
  /** Slot whose eyes the camera is in (not drawn), or null. */
  firstPerson: number | null;
  lighting: ModelLighting;
}

const CT_MODELS = new Set(['gign', 'gsg9', 'sas', 'urban', 'vip', 'spetsnaz']);
const T_MODELS = new Set(['arctic', 'guerilla', 'leet', 'terror', 'militia']);

/** "models/player/leet/leet.mdl" or "leet" -> "leet". */
function modelName(m: string | null | undefined): string {
  const v = (m ?? '').trim().toLowerCase();
  return (/^models\/player\/([^/]+)\//.exec(v)?.[1] ?? (v.includes('/') ? '' : v.replace(/\.mdl$/, ''))).trim();
}

/** Models seen on each player per team, from the ClCorpse messages (the game sends the userinfo model there). */
interface CorpseModels { tl: DemoTimeline; bySlot: Map<number, { time: number; team: Team; model: string }[]> }
const corpseModelCache = new WeakMap<DemoTimeline, CorpseModels>();

function corpseModels(tl: DemoTimeline): CorpseModels {
  let c = corpseModelCache.get(tl);
  if (c) return c;
  c = { tl, bySlot: new Map() };
  for (const e of tl.effects) {
    if (e.type !== 'corpse') continue;
    const slot = Number(e.data?.slot ?? 0);
    const model = modelName(String(e.data?.model ?? ''));
    if (!slot || !model) continue;
    let a = c.bySlot.get(slot);
    if (!a) c.bySlot.set(slot, (a = []));
    a.push({ time: e.time, team: tl.teamAt(slot, e.time - 0.05), model });
  }
  corpseModelCache.set(tl, c);
  return c;
}

/**
 * Model the game draws for a player. The client draws the userinfo "model" (R_StudioSetupPlayerModel),
 * not the entity's modelindex: on one real de_inferno demo the modelindex says "terror" for CT players
 * whose userinfo (and ClCorpse) say "urban". In order:
 *  1. the userinfo model at this time (PlayerInfo.models), or the last one (PlayerInfo.model), when
 *     it belongs to the player's team;
 *  2. the model the player's corpses had on this team (ClCorpse carries the userinfo model at death),
 *     nearest in time: PlayerInfo.model is the second-half model, so in the first half it belongs to
 *     the other team, and HLTV modelindexes are a fixed terror / urban per slot;
 *  3. the modelindex model, then the team default.
 */
export function playerModelPath(ps: PlayerState, tl: DemoTimeline | null, time: number): string | null {
  const info = tl?.players.find((p) => p.slot === ps.slot);
  let user = modelName(info?.model);
  const hist = info?.models;
  if (hist?.length) {
    user = modelName(hist[0].model);
    for (const h of hist) { if (h.time <= time) user = modelName(h.model); else break; }
  }
  const fromIndex = modelName(ps.model);
  const fits = (m: string) => m !== '' && (ps.team === 'CT' ? !T_MODELS.has(m) : ps.team === 'T' ? !CT_MODELS.has(m) : true);
  let m = fits(user) ? user : '';
  if (!m && tl && (ps.team === 'T' || ps.team === 'CT')) {
    let best = Infinity;
    for (const c of corpseModels(tl).bySlot.get(ps.slot) ?? []) {
      const d = Math.abs(c.time - time);
      if (c.team === ps.team && fits(c.model) && d < best) { best = d; m = c.model; }
    }
  }
  if (!m && fits(fromIndex)) m = fromIndex;
  if (!m) m = ps.team === 'CT' ? 'urban' : ps.team === 'T' ? 'terror' : user || fromIndex;
  if (!m) return ps.model && ps.model.toLowerCase().endsWith('.mdl') ? ps.model : null;
  return `models/player/${m}/${m}.mdl`;
}

/**
 * What is drawn when a player's model file is not there (a server's own model that could not be
 * found): the model of the player's entity when it is another one, then the team's stock model.
 */
export function playerModelStandIns(path: string, entityModel: string | null | undefined, team: Team): string[] {
  const out: string[] = [];
  const own = path.toLowerCase();
  const ent = (entityModel ?? '').replace(/\\/g, '/').toLowerCase();
  if (/^models\/player\/[^/]+\/[^/]+\.mdl$/.test(ent) && ent !== own) out.push(ent);
  const stock = teamModelPath(team);
  if (stock && stock !== own && !out.includes(stock)) out.push(stock);
  return out;
}

const gaitOut = { bodyYaw: 0, blendYaw: 127, frame: 0 };
const oldOut = { sequence: 0, frame: 0, weight: 0 };
const change = new Float64Array(5);
const poseExt: PlayerPoseExt = {};

/**
 * What the game's client works out itself when it draws a player: the state of his legs and the
 * blend from the sequence he just left. Null when the timeline cannot tell (the caller then gets
 * the plain pose).
 */
export function playerPoseExt(tl: DemoTimeline | null, ps: PlayerState, time: number, model: StudioModel): PlayerPoseExt | undefined {
  if (!tl) return undefined;
  poseExt.gait = playerGait(tl, ps.slot, model, time, gaitOut) ? gaitOut : undefined;
  poseExt.old = undefined;
  if (tl.sequenceChange?.(ps.slot, time, SEQUENCE_BLEND_TIME, change)) {
    const seq = model.sequences[change[0]];
    const weight = 1 - (time - (change[4] + 0.01)) / SEQUENCE_BLEND_TIME;
    if (seq && weight > 0) {
      oldOut.sequence = change[0];
      // the pose the old sequence had when the new one arrived
      oldOut.frame = estimateFrame(seq, change[1], change[2], change[3], change[4]);
      oldOut.weight = Math.min(1, weight);
      poseExt.old = oldOut;
    }
  }
  return poseExt;
}

function teamRgb(team: Team): [number, number, number] {
  const c = TEAM_RGB[team] ?? TEAM_RGB.NONE;
  return [c[0] / 255, c[1] / 255, c[2] / 255];
}

export class PlayerRenderer {
  private cache: StudioCache;
  private scene: THREE.Object3D;
  private xrayScene: THREE.Object3D;
  private slots = new Map<number, Slot>();
  private corpses = new Map<number, StudioInstance>();
  private corpseList: CorpseInfo[] = [];
  private corpseTl: DemoTimeline | null = null;
  private muzzles = new Map<number, Vec3>();
  private light: StudioLight = newStudioLight();
  /** Bone matrices of every drawn player this frame (slot -> instance). */
  readonly drawn = new Map<number, StudioInstance>();

  constructor(cache: StudioCache, scene: THREE.Object3D, xrayScene: THREE.Object3D) {
    this.cache = cache;
    this.scene = scene;
    this.xrayScene = xrayScene;
  }

  /** World position of the held weapon's first attachment (muzzle) this frame. */
  muzzle(slot: number): Vec3 | null {
    return this.muzzles.get(slot) ?? null;
  }

  private slot(n: number): Slot {
    let s = this.slots.get(n);
    if (!s) {
      s = { body: null, weapon: null, bodyPath: '', weaponPath: '' };
      this.slots.set(n, s);
    }
    return s;
  }

  private instance(cur: StudioInstance | null, curPath: string, path: string, gpu: StudioGpuModel, xray: boolean): StudioInstance {
    if (cur && curPath === path) return cur;
    cur?.dispose();
    const inst = new StudioInstance(gpu, { xray });
    this.scene.add(inst.object);
    if (xray) this.xrayScene.add(inst.xrayObject);
    return inst;
  }

  private buildCorpses(tl: DemoTimeline | null): void {
    if (tl === this.corpseTl) return;
    this.corpseTl = tl;
    this.corpseList = [];
    if (!tl) return;
    const starts = tl.rounds.map((r) => r.startTime).sort((a, b) => a - b);
    tl.effects.forEach((e, index) => {
      if (e.type !== 'corpse') return;
      const next = starts.find((s) => s > e.time + 0.01);
      this.corpseList.push({ event: e, until: next ?? Infinity, index });
    });
  }

  /** Corpse event that has replaced the slot's dying entity at this time, if any. */
  private corpseFor(slot: number, time: number): CorpseInfo | null {
    for (const c of this.corpseList) {
      if (c.event.time <= time && time < c.until && Number(c.event.data?.slot ?? -1) === slot) return c;
    }
    return null;
  }

  update(fr: PlayerFrame): void {
    const { snap, time, tl, opts } = fr;
    this.buildCorpses(tl);
    this.muzzles.clear();
    this.drawn.clear();
    const hide = new Set(opts.hideSlots ?? []);
    const seen = new Set<number>();

    for (const ps of snap.players) {
      const s = this.slot(ps.slot);
      seen.add(ps.slot);
      let draw = ps.present && !(ps.effects & EF_NODRAW) && !hide.has(ps.slot) && fr.firstPerson !== ps.slot;
      let path = draw ? playerModelPath(ps, tl, time) : null;
      let gpu = path ? this.cache.get(path) : null;
      if (path && !gpu && this.cache.settled(path)) {
        for (const alt of playerModelStandIns(path, ps.model, ps.team)) {
          gpu = this.cache.get(alt);
          if (gpu) { path = alt; break; }
        }
      }
      if (!gpu) draw = false;
      let dying = false;
      if (draw && gpu && !ps.alive) {
        // Dead: only while the death animation plays and before the client corpse replaces it.
        const seqOk = isDeathSequence(gpu.model, ps.sequence);
        dying = seqOk && !this.corpseFor(ps.slot, time);
        draw = dying;
      }
      if (!draw || !gpu || !path) {
        if (s.body) { s.body.object.visible = false; s.body.xrayObject.visible = false; }
        if (s.weapon) { s.weapon.object.visible = false; s.weapon.xrayObject.visible = false; }
        continue;
      }
      s.body = this.instance(s.body, s.bodyPath, path, gpu, true);
      s.bodyPath = path;
      const body = s.body;
      body.configure(ps.body, ps.skin, ps.renderMode);
      const info = playerBones(gpu.model, ps, time, body.bones, playerPoseExt(tl, ps, time, gpu.model));
      fr.lighting.light(ps.origin, this.light);
      body.setLight(this.light.ambient, this.light.shade, this.light.dir, this.light.color);
      const xc = teamRgb(ps.team);
      body.setXrayColor(xc[0], xc[1], xc[2]);
      body.object.visible = true;
      body.xrayObject.visible = opts.xray && !dying;
      this.drawn.set(ps.slot, body);

      // Weapon in hand.
      const wpath = ps.weaponModel && !dying ? ps.weaponModel : null;
      const wgpu = wpath ? this.cache.get(wpath) : null;
      if (wpath && wgpu) {
        s.weapon = this.instance(s.weapon, s.weaponPath, wpath, wgpu, true);
        s.weaponPath = wpath;
        const w = s.weapon;
        w.configure(0, 0, ps.renderMode);
        weaponBones(wgpu.model, ps, time, info.bodyYaw, gpu.model, body.bones, w.bones);
        w.setLight(this.light.ambient, this.light.shade, this.light.dir, this.light.color);
        w.setXrayColor(xc[0], xc[1], xc[2]);
        w.object.visible = true;
        w.xrayObject.visible = opts.xray;
        const m = attachmentPosition(wgpu.model, w.bones, 0);
        if (m) this.muzzles.set(ps.slot, m);
      } else if (s.weapon) {
        s.weapon.object.visible = false;
        s.weapon.xrayObject.visible = false;
      }
    }
    for (const [n, s] of this.slots) {
      if (seen.has(n)) continue;
      if (s.body) { s.body.object.visible = false; s.body.xrayObject.visible = false; }
      if (s.weapon) { s.weapon.object.visible = false; s.weapon.xrayObject.visible = false; }
    }

    // Corpses.
    const live = new Set<number>();
    for (const c of this.corpseList) {
      if (!(c.event.time <= time && time < c.until)) continue;
      const slot = Number(c.event.data?.slot ?? 0);
      if (hide.has(slot)) continue;
      const path = String(c.event.data?.model ?? '');
      if (!path) continue;
      const full = path.toLowerCase().endsWith('.mdl') ? path : `models/player/${path}/${path}.mdl`;
      let gpu = this.cache.get(full);
      if (!gpu && this.cache.settled(full)) {
        for (const alt of playerModelStandIns(full, null, tl ? tl.teamAt(slot, c.event.time - 0.05) : 'NONE')) {
          gpu = this.cache.get(alt);
          if (gpu) break;
        }
      }
      if (!gpu) continue;
      live.add(c.index);
      let inst = this.corpses.get(c.index);
      if (!inst) {
        inst = new StudioInstance(gpu, { xray: false });
        this.scene.add(inst.object);
        this.corpses.set(c.index, inst);
      }
      inst.configure(Number(c.event.data?.body ?? 0), 0, 0);
      corpseBones(gpu.model, c.event.origin, Number(c.event.data?.yaw ?? 0), Number(c.event.data?.sequence ?? -1), inst.bones);
      fr.lighting.light(c.event.origin, this.light);
      inst.setLight(this.light.ambient, this.light.shade, this.light.dir, this.light.color);
      inst.object.visible = true;
    }
    for (const [k, inst] of this.corpses) {
      if (!live.has(k)) { inst.dispose(); this.corpses.delete(k); }
    }
  }

  /** Preload every player model the demo can show. */
  preloadPaths(tl: DemoTimeline): string[] {
    const out = new Set<string>();
    for (const p of tl.players) {
      for (const m of [p.model, ...(p.models ?? []).map((h) => h.model)]) {
        const n = modelName(m);
        if (n) out.add(`models/player/${n}/${n}.mdl`);
      }
    }
    // Every precached player model (team defaults and models of players who switched sides).
    for (const m of tl.resources.models) if (/^models\/player\/[^/]+\/[^/]+\.mdl$/i.test(m)) out.add(m.toLowerCase());
    for (const e of tl.effects) if (e.type === 'corpse' && e.data?.model) {
      const m = String(e.data.model);
      out.add(m.toLowerCase().endsWith('.mdl') ? m : `models/player/${m}/${m}.mdl`);
    }
    // the stand-ins for a model that is not there
    for (const team of ['CT', 'T']) out.add(teamModelPath(team)!);
    return [...out];
  }

  clear(): void {
    for (const s of this.slots.values()) { s.body?.dispose(); s.weapon?.dispose(); }
    this.slots.clear();
    for (const c of this.corpses.values()) c.dispose();
    this.corpses.clear();
    this.corpseTl = null;
    this.corpseList = [];
  }
}
