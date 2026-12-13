// DemoTimeline: random access to a parsed demo. sample(t) interpolates players, entities and the
// recorder's camera between the two network frames around t. No allocation beyond the returned snapshot.
import type {
  BombEvent, ChatEvent, DemoInfo, DemoTimeline, EffectEvent, EntityState, KillEvent, PlayerAnimEvent, PlayerInfo, PlayerState, PovState,
  RecorderHud, RoundClock, RoundInfo, ScreenFadeEvent, ShotEvent, Snapshot, SoundEvent, Team,
} from '../contract/types.ts';
import { ENT_BLOCK } from './data.ts';
import type { RoundClockData, Series, TLData, TrackData } from './data.ts';
import { bsearchLE, lerpAngleDeg, normAngle, seriesAt, weaponShort } from './util.ts';

const CODE_TEAM: Team[] = ['NONE', 'T', 'CT', 'SPEC'];
const TEAM_CODE: Record<Team, number> = { NONE: 0, T: 1, CT: 2, SPEC: 3 };
const EF_NODRAW = 4;   // TrackData.flags bit for EF_NODRAW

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
  readonly bombEvents: BombEvent[];
  readonly resources: { models: string[]; sounds: string[]; events: string[]; decals: string[] };
  /** The underlying data (typed arrays), for modules that want direct access. */
  readonly data: TLData;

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
    return { time, frameIndex: f, players, entities: this.entitiesAt(f, f1, a), pov: this.povAt(time, f, f1, a) };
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
    let ox = tr.ox[f], oy = tr.oy[f], oz = tr.oz[f];
    let yaw = tr.yaw[f], mpitch = normAngle(tr.pitch[f]);
    let dist = tr.dist[f];
    if (f1 !== f && p0 && p1) {
      const dx = tr.ox[f1] - ox, dy = tr.oy[f1] - oy, dz = tr.oz[f1] - oz;
      if (dx * dx + dy * dy + dz * dz < 100 * 100) {
        ox += dx * a; oy += dy * a; oz += dz * a;
        yaw = lerpAngleDeg(yaw, tr.yaw[f1], a);
        mpitch = lerp(mpitch, normAngle(tr.pitch[f1]), a);
        dist = lerp(dist, tr.dist[f1], a);
      }
    }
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

  private entitiesAt(f: number, f1: number, a: number): EntityState[] {
    const e = this.data.ents;
    const out: EntityState[] = [];
    const models = this.resources.models;
    const blk = Math.floor(f / ENT_BLOCK);
    if (blk + 1 >= e.blockStart.length) return out;
    for (let k = e.blockStart[blk]; k < e.blockStart[blk + 1]; k++) {
      const life = e.blockLives[k];
      if (e.lifeStart[life] > f || e.lifeEnd[life] <= f) continue;
      const k0 = e.lifeKey0[life], kn = e.lifeKeyN[life];
      if (!kn) continue;
      const ki = bsearchLE(e.kFrame, f, k0, k0 + kn - 1);
      if (ki < k0) continue;
      let ox = e.kox[ki], oy = e.koy[ki], oz = e.koz[ki];
      let ax = e.kax[ki], ay = e.kay[ki], az = e.kaz[ki];
      const kj = ki + 1;
      if (a > 0 && kj < k0 + kn && e.kFrame[kj] === f1 && f1 !== f) {
        const dx = e.kox[kj] - ox, dy = e.koy[kj] - oy, dz = e.koz[kj] - oz;
        if (dx * dx + dy * dy + dz * dz < 250 * 250) {
          ox += dx * a; oy += dy * a; oz += dz * a;
          ax = lerpAngleDeg(ax, e.kax[kj], a); ay = lerpAngleDeg(ay, e.kay[kj], a); az = lerpAngleDeg(az, e.kaz[kj], a);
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

  private povAt(time: number, f: number, f1: number, a: number): PovState | null {
    if (!this.info.recorderSlot) return null;
    const p = this.data.pov;
    let ox = p.ox[f], oy = p.oy[f], oz = p.oz[f];
    if (f1 !== f) {
      const dx = p.ox[f1] - ox, dy = p.oy[f1] - oy, dz = p.oz[f1] - oz;
      if (dx * dx + dy * dy + dz * dz < 64 * 64) { ox += dx * a; oy += dy * a; oz += dz * a; }
    }
    const obs = p.obsMode[f];
    const target = p.obsTarget[f];
    const vm = p.viewModel[f];
    const wa = this.data.weaponAnim;
    const wi = bsearchLE(wa.t, time);
    return {
      origin: [ox, oy, oz],
      angles: [lerpAngleDeg(p.pitch[f], p.pitch[f1], a), lerpAngleDeg(p.yaw[f], p.yaw[f1], a), lerpAngleDeg(p.roll[f], p.roll[f1], a)],
      punchAngle: [lerp(p.punchP[f], p.punchP[f1], a), lerp(p.punchY[f], p.punchY[f1], a), lerp(p.punchR[f], p.punchR[f1], a)],
      fov: p.fov[f] || 90,
      viewEntity: obs !== 0 && target > 0 ? target : p.viewEnt[f],
      viewModel: vm ? this.resources.models[vm] || null : null,
      weaponAnim: wi >= 0 ? { sequence: wa.seq[wi], body: wa.body[wi], startTime: wa.t[wi] } : null,
      spectating: obs !== 0,
      bob: p.bob ? lerp(p.bob[f], p.bob[f1], a) : 0,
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
    if (time < r.freezeEndTime) return { round: r, phase: 'freeze', secondsLeft: r.freezeEndTime - time };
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
    };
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
}
