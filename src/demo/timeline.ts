// DemoTimeline: random access to a parsed demo. sample(t) interpolates players, entities and the
// recorder's camera between the two network frames around t. No allocation beyond the returned snapshot.
import type {
  BombEvent, ChatEvent, DemoInfo, DemoResources, DemoTimeline, EffectEvent, EntityState, KillEvent, PlayerAnimEvent, PlayerInfo, PlayerState, PovState,
  RecorderHud, RoundClock, RoundInfo, ScreenFadeEvent, ShotEvent, Snapshot, SoundEvent, Team,
} from '../contract/types.ts';
import { ENT_BLOCK } from './data.ts';
import type { RoundClockData, Series, TLData, TrackData } from './data.ts';
import { bsearchLE, lerpAngleDeg, normAngle, seriesAt, weaponShort } from './util.ts';
import { statusIconList } from './hudextra.ts';
import { findLostGrenades, lostGrenadeAt, type LostGrenade } from './lostgrenades.ts';

const CODE_TEAM: Team[] = ['NONE', 'T', 'CT', 'SPEC'];
const TEAM_CODE: Record<Team, number> = { NONE: 0, T: 1, CT: 2, SPEC: 3 };
const EF_NODRAW = 4;   // TrackData.flags bit for EF_NODRAW

/** The updates of one player: the frames in which a new state of him arrived. */
interface PlayerUpdates {
  /** Frame index of each update. */
  f: Int32Array;
  /** Demo time of that frame. */
  t: Float64Array;
  /** 1 = he was not in the packets the frame before (nothing to come from). */
  fresh: Uint8Array;
  /** Index of the first update of the stretch he has been in the packets. */
  run: Int32Array;
  /** Seconds the game draws him behind the arrival of an update (0 = not delayed). */
  lag: number;
}

function median(v: number[]): number {
  if (!v.length) return 0;
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class Timeline implements DemoTimeline {
  readonly info: DemoInfo;
  readonly players: PlayerInfo[];
  readonly rounds: RoundInfo[];
  readonly kills: KillEvent[];
  readonly shots: ShotEvent[];
  readonly sounds: SoundEvent[];
  readonly effects: EffectEvent[];
  readonly chat: ChatEvent[];
  readonly screenFades: ScreenFadeEvent[];
  readonly lightStyles: { time: number; style: number; pattern: string }[];
  readonly bombEvents: BombEvent[];
  readonly resources: DemoResources;
  /** The underlying data (typed arrays), for modules that want direct access. */
  readonly data: TLData;

  viewStep = 0;
  private ft: Float64Array;
  private n: number;
  private trackBySlot: (TrackData | null)[] = [];
  private teamSer: (Series | null)[] = [];
  private aliveSer: (Series | null)[] = [];
  private attribSer: (Series | null)[] = [];
  private healthSer: (Series | null)[] = [];
  private moneySer: (Series | null)[] = [];
  private fragSer: (Series | null)[] = [];
  private deathSer: (Series | null)[] = [];
  private fovSer: (Series | null)[] = [];
  private teamScoreSer: { T: Series; CT: Series } | null = null;
  private playerSlots: number[];
  private playerModel: string[] = [];
  private spawnTimes: (Float64Array | null)[] = [];
  private watchRuns: Uint32Array | null = null;   // first frame of each stretch spectating one player
  private roundStarts: Float64Array;
  private clock: RoundClockData[];
  private weaponNames = new Map<number, { name: string; ammo1: number }>();

  constructor(data: TLData) {
    if (!data || data.__timelineData !== true || data.version !== 1) throw new Error('Not timeline data from parseDemo()');
    this.data = data;
    this.info = data.info;
    this.players = data.players;
    this.rounds = data.rounds;
    this.kills = data.kills;
    this.shots = data.shots;
    this.sounds = data.sounds;
    this.effects = data.effects;
    this.chat = data.chat;
    this.screenFades = data.screenFades;
    this.lightStyles = data.lightStyles ?? [];
    this.bombEvents = data.bombEvents;
    this.resources = data.resources;
    this.ft = data.frameTime;
    this.n = data.frameTime.length;
    for (const t of data.tracks) this.trackBySlot[t.slot] = t;
    for (const p of data.players) {
      const t: number[] = [], v: number[] = [];
      for (const e of p.teams) { t.push(e.time); v.push(TEAM_CODE[e.team]); }
      this.teamSer[p.slot] = { t: Float64Array.from(t), v: Float64Array.from(v) };
      this.playerModel[p.slot] = p.model ? `models/player/${p.model}/${p.model}.mdl` : '';
    }
    for (const a of data.alive) this.aliveSer[a.slot] = a.s;
    for (const a of data.attrib) this.attribSer[a.slot] = a.s;
    for (const a of data.playerHealth ?? []) this.healthSer[a.slot] = a.s;
    for (const a of data.playerMoney ?? []) this.moneySer[a.slot] = a.s;
    for (const a of data.scoreInfo ?? []) { this.fragSer[a.slot] = a.frags; this.deathSer[a.slot] = a.deaths; }
    for (const a of data.hltvFov ?? []) this.fovSer[a.slot] = a.s;
    this.teamScoreSer = data.teamScore ?? null;
    this.playerSlots = data.players.map((p) => p.slot);
    for (const a of data.spawns ?? []) this.spawnTimes[a.slot] = a.t;
    this.roundStarts = Float64Array.from(data.rounds.map((r) => r.startTime));
    this.clock = data.roundClock;
    if (data.hud) for (const w of data.hud.weaponList) this.weaponNames.set(w.id, { name: weaponShort(w.name) ?? w.name, ammo1: w.ammo1 });
  }

  // ---------------------------------------------------------------- other players between updates

  private exInterp = 0.1;
  private updates: (PlayerUpdates | undefined)[] = [];
  private motion = new Float64Array(5);

  /**
   * The viewer's ex_interp in seconds (the game clamps it to 0.1 at most). The game draws other
   * players that far behind its own clock, on the line between the updates before and after.
   */
  setInterp(seconds: number): void {
    const v = Number.isFinite(seconds) ? Math.min(0.1, Math.max(0, seconds)) : 0.1;
    if (v === this.exInterp) return;
    this.exInterp = v;
    this.updates = [];
    this.entLag = -1;
  }

  private entLag = -1;

  /** Seconds the game draws grenades, dropped weapons and other entities behind: as for players. */
  private entityLag(): number {
    if (this.entLag >= 0) return this.entLag;
    const lags: number[] = [];
    for (const tr of this.data.tracks) {
      const lag = this.updatesOf(tr.slot, tr).lag;
      if (lag > 0) lags.push(lag);
    }
    this.entLag = median(lags);
    return this.entLag;
  }

  private updatesOf(slot: number, tr: TrackData): PlayerUpdates {
    let u = this.updates[slot];
    if (u) return u;
    const ft = this.ft, n = this.n;
    const fs: number[] = [];
    const fresh: number[] = [];
    for (let f = 0; f < n; f++) {
      if (!tr.present[f]) continue;
      const first = f === 0 || !tr.present[f - 1];
      if (first || tr.animtime[f] !== tr.animtime[f - 1] || tr.ox[f] !== tr.ox[f - 1] || tr.oy[f] !== tr.oy[f - 1]
        || tr.oz[f] !== tr.oz[f - 1] || tr.yaw[f] !== tr.yaw[f - 1] || tr.pitch[f] !== tr.pitch[f - 1]) {
        fs.push(f);
        fresh.push(first ? 1 : 0);
      }
    }
    const m = fs.length;
    u = { f: Int32Array.from(fs), t: new Float64Array(m), fresh: Uint8Array.from(fresh), run: new Int32Array(m), lag: 0 };
    const gaps: number[] = [], ages: number[] = [];
    for (let k = 0; k < m; k++) {
      const f = fs[k];
      u.t[k] = ft[f];
      u.run[k] = fresh[k] || k === 0 ? k : u.run[k - 1];
      if (k > 0 && !fresh[k] && ft[f] - ft[fs[k - 1]] < 0.25) gaps.push(ft[f] - ft[fs[k - 1]]);
      if (tr.animtime[f] > 0 && Math.abs(ft[f] - tr.animtime[f]) < 0.25) ages.push(ft[f] - tr.animtime[f]);
    }
    // The game's clock runs one update behind the newest one and it draws ex_interp behind that,
    // on positions stamped with the player's own animation time, which is a little older than
    // the packet. The player who recorded is not delayed (the game predicts him), and through
    // HLTV everybody, the watched player included, is delayed alike, so nothing is added there.
    if (!this.info.hltv && slot !== this.info.recorderSlot && gaps.length > 8) {
      u.lag = Math.max(0, median(gaps) + this.exInterp - Math.max(0, median(ages)));
    }
    this.updates[slot] = u;
    return u;
  }

  /** Where the game draws a player at `time`: origin x y z, yaw, model pitch into `out`. */
  private motionAt(slot: number, tr: TrackData, time: number, f: number, out: Float64Array): void {
    out[0] = tr.ox[f]; out[1] = tr.oy[f]; out[2] = tr.oz[f]; out[3] = tr.yaw[f]; out[4] = normAngle(tr.pitch[f]);
    if (!tr.present[f]) return;
    const u = this.updatesOf(slot, tr);
    const m = u.f.length;
    // newest update that has arrived
    let lo = 0, hi = m - 1, now = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (u.f[mid] <= f) { now = mid; lo = mid + 1; } else hi = mid - 1; }
    if (now < 0) return;
    const rt = time - u.lag;
    let k = bsearchLE(u.t, rt);
    if (k < u.run[now]) k = u.run[now];
    const fa = u.f[k];
    out[0] = tr.ox[fa]; out[1] = tr.oy[fa]; out[2] = tr.oz[fa]; out[3] = tr.yaw[fa]; out[4] = normAngle(tr.pitch[fa]);
    const k1 = k + 1;
    if (k1 >= m || u.fresh[k1] || rt <= u.t[k]) return;
    const span = u.t[k1] - u.t[k];
    if (!(span > 0) || span > 0.35) return;
    const fb = u.f[k1];
    const dx = tr.ox[fb] - out[0], dy = tr.oy[fb] - out[1], dz = tr.oz[fb] - out[2];
    if (dx * dx + dy * dy + dz * dz >= 100 * 100) return;   // a teleport: no in-between
    const a = Math.min(1, (rt - u.t[k]) / span);
    out[0] += dx * a; out[1] += dy * a; out[2] += dz * a;
    out[3] = lerpAngleDeg(out[3], tr.yaw[fb], a);
    out[4] = lerp(out[4], normAngle(tr.pitch[fb]), a);
  }

  /**
   * For the leg animation: where the player is drawn at `time` and what drives his legs.
   * out: origin x y z, view yaw, gait sequence, frame rate. false = not in the packets then.
   */
  gaitSample(slot: number, time: number, out: Float64Array): boolean {
    const tr = this.trackBySlot[slot];
    if (!tr || this.n === 0) return false;
    let f = bsearchLE(this.ft, time);
    if (f < 0) f = 0;
    if (!tr.present[f] || (tr.flags[f] & EF_NODRAW)) return false;
    const mo = this.motion;
    this.motionAt(slot, tr, time, f, mo);
    out[0] = mo[0]; out[1] = mo[1]; out[2] = mo[2]; out[3] = mo[3];
    if (slot === this.info.recorderSlot && this.data.pov.obsMode[f] === 0) out[3] = this.data.pov.yaw[f];
    out[4] = tr.gait[f]; out[5] = tr.framerate[f];
    return true;
  }

  /**
   * The last change of a player's sequence within `within` seconds before `time`, for the blend
   * from the old sequence. out: old sequence, its frame value, animation time and frame rate, then
   * the demo time of the change (the new state's animation time). false = none.
   */
  sequenceChange(slot: number, time: number, within: number, out: Float64Array): boolean {
    const tr = this.trackBySlot[slot];
    if (!tr || this.n === 0) return false;
    let f = bsearchLE(this.ft, time);
    if (f < 1 || !tr.present[f]) return false;
    const ft = this.ft;
    for (; f >= 1 && ft[f] > time - within - 0.05; f--) {
      if (!tr.present[f - 1]) return false;
      if (tr.seq[f] === tr.seq[f - 1]) continue;
      const at = tr.animtime[f] > 0 ? tr.animtime[f] : ft[f];
      if (time - at > within) return false;
      out[0] = tr.seq[f - 1]; out[1] = tr.frame[f - 1]; out[2] = tr.animtime[f - 1]; out[3] = tr.framerate[f - 1]; out[4] = at;
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- frames

  /** Frame at or before t (clamped to the demo) and the blend factor towards the next frame. */
  private frameAt(time: number): { f: number; f1: number; a: number } {
    const ft = this.ft;
    let f = bsearchLE(ft, time);
    if (f < 0) f = 0;
    const f1 = f + 1 < this.n ? f + 1 : f;
    let a = 0;
    if (f1 !== f) {
      const dt = ft[f1] - ft[f];
      a = dt > 0 ? (time - ft[f]) / dt : 0;
      if (a < 0) a = 0; else if (a > 1) a = 1;
    }
    return { f, f1, a };
  }

  sample(time: number): Snapshot {
    if (this.n === 0) return { time, frameIndex: 0, players: [], entities: [], pov: null };
    const { f, f1, a } = this.frameAt(time);
    const players: PlayerState[] = [];
    for (const slot of this.playerSlots) {
      const tm = this.teamAt(slot, time);
      if (tm === 'NONE') continue;
      players.push(this.playerStateAt(slot, time, f, f1, a));
    }
    return { time, frameIndex: f, players, entities: this.entitiesAt(time, f), pov: this.povAt(time, f, f1, a) };
  }

  playerAt(slot: number, time: number): PlayerState | null {
    if (this.n === 0 || !this.teamSer[slot]) return null;
    const { f, f1, a } = this.frameAt(time);
    return this.playerStateAt(slot, time, f, f1, a);
  }

  private playerStateAt(slot: number, time: number, f: number, f1: number, a: number): PlayerState {
    const team = this.teamAt(slot, time);
    const alive = this.isAlive(slot, time, team);
    const tr = this.trackBySlot[slot];
    const models = this.resources.models;
    const rec = this.info.recorderSlot;
    const pov = this.data.pov;
    const attrib = this.attribSer[slot];
    const flagsA = attrib ? seriesAt(attrib, time, 0) : 0;
    const isRec = slot === rec;
    let health: number | null = null, armor: number | null = null, money: number | null = null;
    const hud = this.data.hud;
    if (isRec && hud) {
      health = alive ? seriesAt(hud.health, time, 100) : 0;
      armor = seriesAt(hud.armor, time, 0);
      money = seriesAt(hud.money, time, 0);
    } else {
      health = this.healthAt(slot, time);
      const ms = this.moneySer[slot];
      if (ms) {
        // NaN: the server hides it from the recorder. Before the first value: $800 unless that one is hidden.
        const i = bsearchLE(ms.t, time);
        const v = i >= 0 ? ms.v[i] : Number.isNaN(ms.v[0]) ? NaN : 800;
        money = Number.isNaN(v) ? null : v;
      }
    }
    let hasDefuser = (flagsA & 8) !== 0;
    if (isRec && hud && !hasDefuser) hasDefuser = this.iconOn('defuser', time);
    if (!tr) {
      return {
        slot, present: false, alive, team, origin: [0, 0, 0], viewAngles: [0, 0, 0], velocity: [0, 0, 0], ducking: false,
        distance: 0, modelIndex: 0, model: this.playerModel[slot] ?? '', sequence: 0, gaitSequence: 0, frame: 0,
        frameRate: 1, animTime: 0, blending: [0, 0], controller: [0, 0, 0, 0], weaponModel: null, weapon: null, effects: 0,
        renderMode: 0, renderAmt: 0, renderFx: 0, skin: 0, body: 0, health, armor, money,
        hasBomb: (flagsA & 2) !== 0, hasDefuser,
      };
    }
    const p0 = tr.present[f] === 1, p1 = tr.present[f1] === 1;
    const present = p0 && !(tr.flags[f] & EF_NODRAW);
    // between updates the player is on the line from one to the next, as the game draws him
    const mo = this.motion;
    this.motionAt(slot, tr, time, f, mo);
    const ox = mo[0], oy = mo[1], oz = mo[2];
    let yaw = mo[3];
    const mpitch = mo[4];
    let dist = tr.dist[f];
    if (f1 !== f && p0 && p1) dist = lerp(dist, tr.dist[f1], a);
    let pitch = -3 * mpitch;
    let ducking = (tr.flags[f] & 1) !== 0;
    if (isRec && pov.obsMode[f] === 0) {
      // the recorder: exact eye angles from the demo
      pitch = lerpAngleDeg(pov.pitch[f], pov.pitch[f1], a);
      yaw = lerpAngleDeg(pov.yaw[f], pov.yaw[f1], a);
      const eye = pov.eyeHeight[f];
      ducking = eye > 0 && eye < 14.5;
    }
    // velocity over +-2 frames when present throughout
    let vx = 0, vy = 0, vz = 0;
    const fa = Math.max(0, f - 2), fb = Math.min(this.n - 1, f + 2);
    if (fb > fa && tr.present[fa] && tr.present[fb] && p0) {
      const dt = this.ft[fb] - this.ft[fa];
      const dx = tr.ox[fb] - tr.ox[fa], dy = tr.oy[fb] - tr.oy[fa], dz = tr.oz[fb] - tr.oz[fa];
      if (dt > 0 && dx * dx + dy * dy + dz * dz < 200 * 200) { vx = dx / dt; vy = dy / dt; vz = dz / dt; }
    }
    const mi = tr.model[f];
    const wi = tr.wmodel[f];
    const weaponModel = wi ? models[wi] || null : null;
    return {
      slot, present, alive, team,
      origin: [ox, oy, oz], viewAngles: [pitch, yaw, 0], velocity: [vx, vy, vz], ducking, distance: dist,
      modelIndex: mi, model: (mi ? models[mi] : '') || this.playerModel[slot] || '',
      sequence: tr.seq[f], gaitSequence: tr.gait[f], frame: tr.frame[f], frameRate: tr.framerate[f], animTime: tr.animtime[f],
      blending: [tr.blend[f * 2], tr.blend[f * 2 + 1]],
      controller: [tr.ctrl[f * 4], tr.ctrl[f * 4 + 1], tr.ctrl[f * 4 + 2], tr.ctrl[f * 4 + 3]],
      weaponModel, weapon: weaponShort(weaponModel),
      effects: tr.effects[f], renderMode: tr.rmode[f], renderAmt: tr.ramt[f], renderFx: tr.rfx[f],
      skin: tr.skin[f], body: tr.body[f],
      health, armor, money, hasBomb: (flagsA & 2) !== 0, hasDefuser,
    };
  }

  private lost: LostGrenade[] | null = null;

  /** Grenades the stream left out (too many entities), worked out from their sounds. */
  get lostGrenades(): readonly LostGrenade[] {
    if (this.lost) return this.lost;
    const e = this.data.ents;
    const ft = this.ft;
    this.lost = [];
    this.lost = findLostGrenades({
      sounds: this.sounds, effects: this.effects, maxClients: this.info.maxClients, models: this.resources.models,
      inStream: (index, from, to) => {
        for (let life = 0; life < e.lifeIndex.length; life++) {
          if (e.lifeIndex[life] !== index) continue;
          const a = ft[e.lifeStart[life]] ?? Infinity, b = e.lifeEnd[life] ? ft[e.lifeEnd[life]] ?? Infinity : Infinity;
          if (a <= to && b >= from) return true;
        }
        return false;
      },
      animEvents: (slot) => this.playerAnimEvents(slot),
      player: (slot, t) => this.playerAt(slot, t),
      slots: this.playerSlots,
    });
    return this.lost;
  }

  private entitiesAt(time: number, f: number): EntityState[] {
    const e = this.data.ents;
    const out: EntityState[] = [];
    this.addLostGrenades(time - this.entityLag(), out);
    const models = this.resources.models;
    const ft = this.ft;
    // the place comes from where the game's delayed clock is, the rest from the newest state
    const rt = time - this.entityLag();
    let fr = rt < time ? bsearchLE(ft, rt) : f;
    if (fr < 0) fr = 0;
    const blk = Math.floor(f / ENT_BLOCK);
    if (blk + 1 >= e.blockStart.length) return out;
    for (let k = e.blockStart[blk]; k < e.blockStart[blk + 1]; k++) {
      const life = e.blockLives[k];
      if (e.lifeStart[life] > f || e.lifeEnd[life] <= f) continue;
      const k0 = e.lifeKey0[life], kn = e.lifeKeyN[life];
      if (!kn) continue;
      const ki = bsearchLE(e.kFrame, f, k0, k0 + kn - 1);
      if (ki < k0) continue;
      let kp = fr < f ? bsearchLE(e.kFrame, fr, k0, ki) : ki;
      if (kp < k0) kp = k0;
      let ox = e.kox[kp], oy = e.koy[kp], oz = e.koz[kp];
      let ax = e.kax[kp], ay = e.kay[kp], az = e.kaz[kp];
      // between two states that follow each other closely it is on the line from one to the next
      const kj = kp + 1;
      if (kj < k0 + kn) {
        const ta = ft[e.kFrame[kp]], span = ft[e.kFrame[kj]] - ta;
        if (rt > ta && span > 0 && span < 0.15) {
          const dx = e.kox[kj] - ox, dy = e.koy[kj] - oy, dz = e.koz[kj] - oz;
          if (dx * dx + dy * dy + dz * dz < 250 * 250) {
            const a = Math.min(1, (rt - ta) / span);
            ox += dx * a; oy += dy * a; oz += dz * a;
            ax = lerpAngleDeg(ax, e.kax[kj], a); ay = lerpAngleDeg(ay, e.kay[kj], a); az = lerpAngleDeg(az, e.kaz[kj], a);
          }
        }
      }
      const mi = e.kModel[ki];
      const model = models[mi] ?? '';
      const kind: EntityState['kind'] = !model ? 'none' : model.startsWith('*') ? 'brush' : model.endsWith('.mdl') ? 'studio' : model.endsWith('.spr') ? 'sprite' : 'none';
      out.push({
        index: e.lifeIndex[life], modelIndex: mi, model, kind,
        origin: [ox, oy, oz], angles: [ax, ay, az],
        sequence: e.kSeq[ki], frame: e.kFrameNo[ki], frameRate: e.kFramerate[ki], animTime: e.kAnimtime[ki],
        skin: e.kSkin[ki], body: e.kBody[ki], scale: e.kScale[ki], effects: e.kEffects[ki],
        renderMode: e.kRmode[ki], renderAmt: e.kRamt[ki], renderColor: [e.kColor[ki * 3], e.kColor[ki * 3 + 1], e.kColor[ki * 3 + 2]],
        renderFx: e.kRfx[ki], movetype: e.kMovetype[ki], owner: e.kOwner[ki], aiment: e.kAiment[ki],
      });
    }
    return out;
  }

  private addLostGrenades(rt: number, out: EntityState[]): void {
    for (const g of this.lostGrenades) {
      if (g.start > rt) break;
      const at = lostGrenadeAt(g, rt);
      if (!at) continue;
      out.push({
        index: g.index, modelIndex: this.resources.models.indexOf(g.model), model: g.model, kind: 'studio',
        origin: at.origin, angles: at.angles, sequence: 0, frame: 0, frameRate: 0, animTime: g.start,
        skin: 0, body: 0, scale: 0, effects: 0, renderMode: 0, renderAmt: 0, renderColor: [0, 0, 0],
        renderFx: 0, movetype: 10, owner: g.thrower, aiment: 0,
      });
    }
  }

  /**
   * The demo time whose view the game draws at `now` (hw.dll CL_DemoInterpolate). A net frame
   * stamped T is read in the first drawn frame whose clock is past T, and its view goes into a
   * history stamped with that clock; the view drawn is the history at clock - 0.02, linear
   * between the first entry older than that and the one after it. Events, the field of view,
   * weapon animations and sounds take effect when read, so they lead the view by 20 ms and more.
   * HLTV demos draw the spectator's own camera instead.
   */
  private demoViewTime(now: number): number {
    if (this.info.hltv) return now;
    const step = this.viewStep;
    if (!(step > 0)) return now - 0.025;
    const ft = this.ft;
    const t = now - 0.02;
    // drawn frames are at now, now - step, ...: a frame read at the first of them past its time
    const stamp = (T: number): number => now - (Math.ceil((now - T) / step - 1e-6) - 1) * step;
    const k0 = bsearchLE(ft, now - 1e-6);
    if (k0 < 0) return now;
    let prev = k0;
    for (let i = k0 - 1; i >= 0 && i >= k0 - 30; i--) {
      const sc = stamp(ft[i]);
      if (t > sc) {
        const sp = stamp(ft[prev]);
        if (sp === sc) return ft[k0];
        const fr = Math.min(1, Math.max(0, (t - sc) / (sp - sc)));
        return ft[i] + fr * (ft[prev] - ft[i]);
      }
      prev = i;
    }
    return ft[k0];
  }

  private povAt(time: number, f: number, f1: number, a: number): PovState | null {
    if (!this.info.recorderSlot) return null;
    const p = this.data.pov;
    // where the view is and where it looks come from the game's view history
    const v = this.frameAt(this.demoViewTime(time));
    const vf = v.f, vf1 = v.f1, va = v.a;
    let ox = p.ox[vf], oy = p.oy[vf], oz = p.oz[vf];
    if (vf1 !== vf) {
      const dx = p.ox[vf1] - ox, dy = p.oy[vf1] - oy, dz = p.oz[vf1] - oz;
      if (dx * dx + dy * dy + dz * dz < 64 * 64) { ox += dx * va; oy += dy * va; oz += dz * va; }
    }
    const obs = p.obsMode[f];
    const target = p.obsTarget[f];
    const vm = p.viewModel[f];
    const wa = this.data.weaponAnim;
    const wi = bsearchLE(wa.t, time);
    return {
      origin: [ox, oy, oz],
      angles: [lerpAngleDeg(p.pitch[vf], p.pitch[vf1], va), lerpAngleDeg(p.yaw[vf], p.yaw[vf1], va), lerpAngleDeg(p.roll[vf], p.roll[vf1], va)],
      punchAngle: [lerp(p.punchP[f], p.punchP[f1], a), lerp(p.punchY[f], p.punchY[f1], a), lerp(p.punchR[f], p.punchR[f1], a)],
      fov: p.fov[f] || 90,
      viewEntity: obs !== 0 && target > 0 ? target : p.viewEnt[f],
      viewModel: vm ? this.resources.models[vm] || null : null,
      weaponAnim: wi >= 0 ? { sequence: wa.seq[wi], body: wa.body[wi], startTime: wa.t[wi] } : null,
      spectating: obs !== 0,
      bob: p.bob ? lerp(p.bob[vf], p.bob[vf1], va) : 0,
    };
  }

  private animEvents = new Map<number, PlayerAnimEvent[]>();

  playerAnimEvents(slot: number): readonly PlayerAnimEvent[] {
    let out = this.animEvents.get(slot);
    if (out) return out;
    out = [];
    this.animEvents.set(slot, out);
    const tr = this.trackBySlot[slot];
    if (!tr) return out;
    const models = this.resources.models;
    let ps = -1, pw = -1, pf = 0, pPresent = false;
    for (let f = 0; f < this.n; f++) {
      if (!tr.present[f]) { pPresent = false; continue; }
      const s = tr.seq[f], w = tr.wmodel[f], fr = tr.frame[f];
      // A sequence starting over: the frame (0..255) falls back by more than a jitter.
      const restart = s === ps && fr < pf - 8;
      if (!pPresent || s !== ps || w !== pw || restart) {
        const mi = tr.model[f];
        out.push({
          time: this.ft[f], sequence: s, model: (mi ? models[mi] : '') || this.playerModel[slot] || '',
          weaponModel: w ? models[w] || null : null, seen: pPresent,
        });
      }
      ps = s; pw = w; pf = fr; pPresent = true;
    }
    return out;
  }

  // ---------------------------------------------------------------- rounds, teams, names

  roundAt(time: number): RoundInfo | null {
    const i = bsearchLE(this.roundStarts, time);
    return i >= 0 ? this.rounds[i] : null;
  }

  roundClockAt(time: number): RoundClock {
    const i = bsearchLE(this.roundStarts, time);
    if (i < 0) return { round: null, phase: 'none', secondsLeft: 0 };
    const r = this.rounds[i];
    const c = this.clock[i];
    const liveLeft = (t: number) => Math.max(0, c.anchorSeconds - (t - c.anchorTime));
    if (time < r.freezeEndTime) return { round: r, phase: 'freeze', secondsLeft: Math.max(0, (c.freezeClockEnd ?? r.freezeEndTime) - time) };
    const planted = r.bombPlantTime !== null && r.bombPlantTime <= r.endTime;
    if (time >= r.endTime) {
      return { round: r, phase: 'over', secondsLeft: planted ? 0 : liveLeft(r.endTime) };
    }
    if (planted && r.bombPlantTime !== null && time >= r.bombPlantTime) {
      const boom = r.reason === '#Target_Bombed' ? r.endTime : r.bombPlantTime + this.data.c4Seconds;
      return { round: r, phase: 'bomb', secondsLeft: Math.max(0, boom - time) };
    }
    return { round: r, phase: 'live', secondsLeft: liveLeft(time) };
  }

  teamAt(slot: number, time: number): Team {
    const s = this.teamSer[slot];
    if (!s || !s.t.length) return 'NONE';
    const i = bsearchLE(s.t, time);
    return CODE_TEAM[s.v[i < 0 ? 0 : i]] ?? 'NONE';
  }

  nameAt(slot: number, time: number): string {
    const p = this.players.find((x) => x.slot === slot);
    if (!p) return `#${slot}`;
    let name = p.names.length ? p.names[0].name : p.name;
    for (const n of p.names) { if (n.time <= time) name = n.name; else break; }
    return name;
  }

  private isAlive(slot: number, time: number, team: Team): boolean {
    if (team !== 'T' && team !== 'CT') return false;
    const s = this.aliveSer[slot];
    return s ? seriesAt(s, time, 0) === 1 : false;
  }

  aliveAt(team: Team, time: number): number[] {
    const out: number[] = [];
    for (const slot of this.playerSlots) {
      const tm = this.teamAt(slot, time);
      if (tm === team && this.isAlive(slot, time, tm)) out.push(slot);
    }
    return out;
  }

  // ---------------------------------------------------------------- HUD

  private iconOn(name: string, time: number): boolean {
    const hud = this.data.hud;
    if (!hud) return false;
    const ic = hud.icons.find((i) => i.name === name);
    return ic ? seriesAt(ic.s, time, 0) > 0 : false;
  }

  recorderHudAt(time: number): RecorderHud | null {
    const hud = this.data.hud;
    if (!hud || !this.info.recorderSlot) return null;
    const wid = seriesAt(hud.weaponId, time, 0);
    const w = this.weaponNames.get(wid);
    let reserve: number | null = null;
    if (w && w.ammo1 > 0) {
      const am = hud.ammo.find((x) => x.id === w.ammo1);
      reserve = am ? seriesAt(am.s, time, 0) : 0;
    }
    const clipRaw = seriesAt(hud.clip, time, -1);
    const { f } = this.frameAt(time);
    const setFov = seriesAt(hud.fov, time, 0);
    return {
      health: seriesAt(hud.health, time, 100),
      armor: seriesAt(hud.armor, time, 0),
      helmet: seriesAt(hud.armorType, time, 0) === 1,
      money: seriesAt(hud.money, time, 0),
      weapon: w ? w.name : null,
      clip: clipRaw >= 0 && w && w.ammo1 > 0 ? clipRaw : null,
      reserve,
      fov: setFov > 0 ? setFov : this.data.pov.fov[f] || 90,
      hasDefuser: this.iconOn('defuser', time),
      hasBomb: this.iconOn('c4', time),
      inBuyZone: this.iconOn('buyzone', time),
      icons: this.statusIconsAt(time),
    };
  }

  private statusIconsAt(time: number): StatusIconState[] | undefined {
    const ev = this.data.hud?.iconEvents;
    return ev ? statusIconList(ev, time) : undefined;
  }

  healthAt(slot: number, time: number): number | null {
    const hud = this.data.hud;
    const team = this.teamAt(slot, time);
    if (slot === this.info.recorderSlot && hud) return this.isAlive(slot, time, team) ? seriesAt(hud.health, time, 100) : 0;
    if (!this.isAlive(slot, time, team)) return team === 'T' || team === 'CT' ? 0 : null;
    // servers that send everyone's health (HealthInfo / the HLTV message): NaN = hidden from the
    // recorder, unknown (in client demos usually the enemies); before the first value it is hidden
    // when that first value is
    const hs = this.healthSer[slot];
    const i = hs ? bsearchLE(hs.t, time) : -1;
    if (hs && !Number.isNaN(i >= 0 ? hs.v[i] : hs.v[0])) {
      // Everyone respawns with 100 at a round start, and nobody can take damage in freeze time, so a
      // value sent before this round's freeze end (or its first 0.5 s) reads as 100: it is from the
      // last round, or the HLTV reset that carries no per-player value. Not in the round the demo
      // starts in, where the first values are the health players have at that moment.
      if (i < 0) return 100;
      const round = this.roundAt(time);
      if (round && round.startTime > this.info.startTime + 0.5 && hs.t[i] < Math.max(round.freezeEndTime, round.startTime + 0.5)) return 100;
      const v = hs.v[i];
      return v > 0 ? v : 100; // 0 here is the reset before a respawn, not a death (isAlive covers deaths)
    }
    // SpecHealth2 / SpecHealth tell the health of the player the recorder is watching. A value from
    // before the player's last spawn is from an earlier round. With nothing newer: the 100 he spawned
    // with when the recorder has watched him since then (SpecHealth would have reported damage),
    // unknown otherwise.
    const { f } = this.frameAt(time);
    const p = this.data.pov;
    if (p.obsMode[f] === 0 || p.obsTarget[f] !== slot) return null;
    const sh = this.data.specHealth;
    const sp = this.spawnTimes[slot];
    const si = sp ? bsearchLE(sp, time) : -1;
    const spawn = sp && si >= 0 ? sp[si] : -Infinity;
    for (let i = bsearchLE(sh.t, time); i >= 0 && sh.t[i] >= spawn; i--) if (sh.slot[i] === slot) return sh.v[i];
    return sp && si >= 0 && sh.t.length && this.watchedSince(f) <= spawn ? 100 : null;
  }

  /** Time from which the recorder has spectated, without a break, the player it spectates at frame f. */
  private watchedSince(f: number): number {
    if (!this.watchRuns) {
      const p = this.data.pov;
      const starts: number[] = [];
      for (let k = 0; k < this.n; k++) {
        const who = p.obsMode[k] ? p.obsTarget[k] : 0;
        if (k === 0 || who !== (p.obsMode[k - 1] ? p.obsTarget[k - 1] : 0)) starts.push(k);
      }
      this.watchRuns = Uint32Array.from(starts);
    }
    const r = bsearchLE(this.watchRuns, f);
    return r >= 0 ? this.ft[this.watchRuns[r]] : Infinity;
  }

  scoreInfoAt(slot: number, time: number): { frags: number; deaths: number } | null {
    const fs = this.fragSer[slot], ds = this.deathSer[slot];
    if (!fs || !ds) return null;
    const i = bsearchLE(fs.t, time);
    if (i < 0) return null;
    const j = bsearchLE(ds.t, time);
    return { frags: fs.v[i], deaths: j >= 0 ? ds.v[j] : 0 };
  }

  fovAt(slot: number, time: number): number | null {
    const s = this.fovSer[slot];
    if (!s) return null;
    const i = bsearchLE(s.t, time);
    return i >= 0 ? s.v[i] : null;
  }

  teamScoreAt(time: number): { T: number; CT: number } | null {
    const s = this.teamScoreSer;
    if (!s) return null;
    const i = bsearchLE(s.T.t, time), j = bsearchLE(s.CT.t, time);
    if (i < 0 && j < 0) return null;
    return { T: i >= 0 ? s.T.v[i] : 0, CT: j >= 0 ? s.CT.v[j] : 0 };
  }

  /** Last frame index at or before a time (for callers that iterate frames). */
  frameIndexAt(time: number): number {
    return this.frameAt(time).f;
  }

  /** Whether the player's entity is in the demo at a frame (PVS), for coverage calculations. */
  presentAtFrame(slot: number, f: number): boolean {
    const tr = this.trackBySlot[slot];
    return !!tr && tr.present[f] === 1 && !(tr.flags[f] & EF_NODRAW);
  }

  get frameTimes(): Float64Array {
    return this.ft;
  }

  // ---------------------------------------------------------------- the recorder's HUD besides the numbers

  get textMessages(): readonly TextMessageEvent[] { return this.data.hudExtra?.textMessages ?? NO_EVENTS; }
  get progressBars(): readonly ProgressBarEvent[] { return this.data.hudExtra?.progressBars ?? NO_EVENTS; }
  get damages(): readonly DamageEvent[] { return this.data.hudExtra?.damages ?? NO_EVENTS; }
  get hints(): readonly HudHintEvent[] { return this.data.hudExtra?.hints ?? NO_EVENTS; }
  get audioMessages(): readonly AudioMessageEvent[] { return this.data.hudExtra?.audioMessages ?? NO_EVENTS; }
  get commandSounds(): readonly CommandSoundEvent[] { return this.data.hudExtra?.commandSounds ?? NO_EVENTS; }
  get weaponMenu(): WeaponMenuData | undefined { return this.data.hudExtra?.weaponMenu; }
  // undefined in data saved by older versions: the HUD then draws as it did before them
  get moneyChanges(): readonly MoneyChangeEvent[] | undefined { return this.data.hudExtra?.moneyChanges; }
  get clockHidden(): readonly { from: number; to: number }[] | undefined { return this.data.hudExtra?.clockHidden; }
  get statusBar(): readonly StatusBarEvent[] | undefined { return this.data.hudExtra?.statusBar; }
  get pickups(): readonly PickupEvent[] | undefined { return this.data.hudExtra?.pickups; }

  ammoCountAt(ammoType: number, time: number): number | null {
    const am = this.data.hud?.ammo.find((x) => x.id === ammoType);
    return am ? seriesAt(am.s, time, 0) : null;
  }

  private ownAnims: { time: number; sequence: number }[] | null = null;
  get ownWeaponAnims(): readonly { time: number; sequence: number }[] {
    if (!this.ownAnims) {
      const wa = this.data.weaponAnim;
      this.ownAnims = Array.from(wa.t, (time, i) => ({ time, sequence: wa.seq[i] }));
    }
    return this.ownAnims;
  }

  recorderViewAt(time: number): PovState | null {
    if (this.n === 0) return null;
    const { f, f1, a } = this.frameAt(time);
    return this.povAt(time, f, f1, a);
  }
  get scoreboardSpans(): readonly { from: number; to: number }[] { return this.data.hudExtra?.scoreboardSpans ?? NO_EVENTS; }
  get spectatorUpdates(): readonly SpectatorUpdateEvent[] { return this.data.hudExtra?.spectatorUpdates ?? NO_EVENTS; }

  observerAt(time: number): { mode: number; target: number } | null {
    if (!this.info.recorderSlot || this.info.hltv) return null;
    const { f } = this.frameAt(time);
    const p = this.data.pov;
    return { mode: p.obsMode[f], target: p.obsTarget[f] };
  }

  pingAt(slot: number, time: number): number | null {
    const e = this.data.hudExtra?.pings.find((x) => x.slot === slot);
    if (!e) return null;
    const i = bsearchLE(e.s.t, time);
    return i >= 0 ? e.s.v[i] : null;
  }

  serverNameAt(time: number): string {
    const names = this.data.hudExtra?.serverNames;
    let name = this.info.serverName;
    if (names) for (const n of names) { if (n.time <= time) name = n.name; else break; }
    return name;
  }

  spectatorNamesAt(time: number): string[] {
    const out: string[] = [];
    for (const seat of this.data.hudExtra?.roster ?? []) {
      let name = '';
      for (const c of seat.changes) { if (c.time <= time) name = c.name; else break; }
      if (!name) continue;
      const team = this.teamAt(seat.slot, time);
      if (team !== 'T' && team !== 'CT') out.push(name);
    }
    return out;
  }

  scoreboardInfoAt(slot: number, time: number): { health: number | null; money: number | null } {
    const last = (s: Series | null | undefined): number | null => {
      if (!s) return null;
      const i = bsearchLE(s.t, time);
      return i >= 0 && !Number.isNaN(s.v[i]) ? s.v[i] : null;
    };
    return { health: last(this.healthSer[slot]), money: last(this.moneySer[slot]) };
  }
}

const NO_EVENTS: readonly never[] = [];
type TextMessageEvent = import('../contract/types.ts').TextMessageEvent;
type ProgressBarEvent = import('../contract/types.ts').ProgressBarEvent;
type DamageEvent = import('../contract/types.ts').DamageEvent;
type HudHintEvent = import('../contract/types.ts').HudHintEvent;
type AudioMessageEvent = import('../contract/types.ts').AudioMessageEvent;
type CommandSoundEvent = import('../contract/types.ts').CommandSoundEvent;
type WeaponMenuData = import('../contract/types.ts').WeaponMenuData;
type SpectatorUpdateEvent = import('../contract/types.ts').SpectatorUpdateEvent;
type MoneyChangeEvent = import('../contract/types.ts').MoneyChangeEvent;
type StatusBarEvent = import('../contract/types.ts').StatusBarEvent;
type PickupEvent = import('../contract/types.ts').PickupEvent;
type StatusIconState = import('../contract/types.ts').StatusIconState;
