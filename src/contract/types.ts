// Shared data contract. Every module codes against these types.
// Only the orchestrator edits this file; ask for changes in your final report.
// Times are DEMO TIME in seconds (the time stamp of the demo's frames) unless a name says otherwise.

export type Vec3 = [number, number, number];
export type Team = 'T' | 'CT' | 'SPEC' | 'NONE';

// ---------------------------------------------------------------- demo facts

export interface DemoInfo {
  fileName: string;
  mapName: string;          // "de_dust2"
  gameDir: string;          // "cstrike"
  demoProtocol: number;     // 5
  netProtocol: number;      // 48
  serverName: string;
  maxClients: number;
  /** Entity index (1-based) of the player who recorded the demo; 0 if unknown (HLTV). */
  recorderSlot: number;
  /** Recorded by an HLTV proxy: every player is in every frame, there is no first-person camera data. */
  hltv?: boolean;
  startTime: number;        // demo time of the first playback frame
  endTime: number;          // demo time of the last playback frame
  frameCount: number;       // number of network frames in the playback segment
  skyName: string;          // from svc_newmovevars (e.g. "des"); "" if not sent
  /** The file was not closed (game crash, or the file was cut): the demo ends at endTime, earlier than the match may have. */
  cutOff?: boolean;
  /** Bytes of damaged data the parser skipped (0 for a healthy file). */
  skippedBytes?: number;
}

export interface PlayerInfo {
  slot: number;             // entity index 1..maxClients
  userId: number;
  name: string;             // last name used
  steamId: string | null;   // "STEAM_0:1:123" when the userinfo carries it
  team: Team;               // team the player was on for most live rounds
  isRecorder: boolean;
  isBot: boolean;
  model: string;            // userinfo "model" ("leet", "gign", ...)
  names: { time: number; name: string }[];   // rename history, first entry = first name seen
  teams: { time: number; team: Team }[];     // team history (TeamInfo)
  /** userinfo "model" history, first entry = first model seen (optional: older parsers do not fill it). */
  models?: { time: number; model: string }[];
  /** Fraction (0..1) of live-round time this player's entity was in the demo (PVS coverage). */
  coverage: number;
}

/** One player at one moment, interpolated by DemoTimeline.sample(). */
export interface PlayerState {
  slot: number;
  /** Entity was in the packets around this time. false = outside the recorder's view (PVS):
   *  origin/angles are the last known values and should not be drawn as a live player. */
  present: boolean;
  alive: boolean;
  team: Team;
  origin: Vec3;             // entity origin = hull centre (feet are 36 below standing, 18 below ducked)
  viewAngles: Vec3;         // eye angles, GoldSrc convention (pitch > 0 = down). Pitch recovered from the model pitch.
  velocity: Vec3;
  ducking: boolean;
  /** Cumulative ground distance moved since the demo start (interpolated); drives the walk/run cycle
   *  so animation stays a pure function of time. */
  distance: number;
  // studio model animation (entity_state_t)
  modelIndex: number;
  model: string;            // "models/player/leet/leet.mdl" (from modelindex, falls back to userinfo model)
  sequence: number;
  gaitSequence: number;
  frame: number;
  frameRate: number;
  animTime: number;         // converted to DEMO TIME
  blending: [number, number];
  controller: [number, number, number, number];
  weaponModel: string | null;   // "models/p_ak47.mdl"
  weapon: string | null;        // "ak47" (short name)
  effects: number;
  renderMode: number;
  renderAmt: number;
  renderFx: number;
  skin: number;
  body: number;
  // known exactly for the recorder; from SpecHealth/etc. when available; otherwise null
  health: number | null;
  armor: number | null;
  money: number | null;
  hasBomb: boolean;
  hasDefuser: boolean;
}

/** Any non-player entity (grenades in flight, dropped weapons, planted bomb, doors, sprites). */
export interface EntityState {
  index: number;
  modelIndex: number;
  model: string;            // "models/w_hegrenade.mdl", "*12" (brush submodel), "sprites/xx.spr", "" if none
  kind: 'brush' | 'studio' | 'sprite' | 'none';
  origin: Vec3;
  angles: Vec3;
  sequence: number;
  frame: number;
  frameRate: number;
  animTime: number;         // DEMO TIME
  skin: number;
  body: number;
  scale: number;
  effects: number;
  renderMode: number;
  renderAmt: number;
  renderColor: Vec3;
  renderFx: number;
  movetype: number;
  owner: number;
  aiment: number;
}

/** The recorder's own camera exactly as the game drew it (demo frame info). */
export interface PovState {
  origin: Vec3;             // eye position (ref_params vieworg)
  angles: Vec3;             // view angles incl. punch as drawn
  punchAngle: Vec3;
  fov: number;              // 90 normally, smaller when scoped
  viewEntity: number;       // entity the camera is attached to (recorder or the player they spectate)
  viewModel: string | null; // "models/v_ak47.mdl"
  weaponAnim: { sequence: number; body: number; startTime: number } | null;
  spectating: boolean;      // recorder is dead / observing
  /** The view bob the recorder's game had added to the eye height (V_CalcBob), in units. The weapon
   *  in hand moves and tilts with it. */
  bob?: number;
}

export interface Snapshot {
  time: number;
  frameIndex: number;       // network frame at or before time
  players: PlayerState[];   // every player slot known at this time (present or not)
  entities: EntityState[];  // non-player entities present at this time
  pov: PovState | null;     // null for HLTV demos
}

// ---------------------------------------------------------------- events

export interface KillEvent {
  time: number;
  round: number;            // RoundInfo.number, 0 if outside any round
  killer: number;           // slot, 0 = world / suicide by fall etc.
  victim: number;
  headshot: boolean;
  weapon: string;           // DeathMsg weapon name: "ak47", "awp", "knife", "grenade", "world", ...
  teamKill: boolean;
  killerTeam: Team;
  victimTeam: Team;
  killerOrigin: Vec3 | null; // last known positions, null when not in the demo
  victimOrigin: Vec3 | null;
}

export interface RoundInfo {
  number: number;           // 1-based, counted over the whole demo
  liveNumber: number;       // 1-based round of the match (after the last restart / LO3); 0 for warmup/knife rounds
  warmup: boolean;
  startTime: number;        // new round (freeze time starts)
  freezeEndTime: number;    // players can move (round clock starts)
  endTime: number;          // round decided (win message) or next round start if no message
  winner: Team | null;
  reason: string;           // "#Terrorists_Win", "#Target_Bombed", "#Bomb_Defused", ...
  scoreT: number;           // team scores after this round
  scoreCT: number;
  bombPlantTime: number | null;
}

export interface ShotEvent {
  time: number;
  slot: number;             // shooter
  weapon: string;           // from the event script name: "events/ak47.sc" -> "ak47"
  origin: Vec3;             // event origin (shooter origin as sent)
  angles: Vec3;             // shooter view angles as sent
  /** M4A1 / USP silencer state from the event args (m4a1.sc bparam1, usp.sc bparam2); absent when unknown. */
  silenced?: boolean;
  /** Dual Elites: the shot of the left pistol (the event script elite_left). */
  leftHand?: boolean;
  /** Pistols: this shot emptied the clip (the event's bparam1), so the slide stays back. */
  lastRound?: boolean;
  /** The bullet's spread as the server rolled it (event fparam1 / fparam2: offsets along the shooter's
   *  right and up vectors); absent when the event carried no arguments. Shotguns roll their own. */
  spread?: [number, number];
  /** The shooter's punch angle at the shot, degrees [pitch, yaw] (event iparam1 / iparam2 / 100): the
   *  bullet leaves along angles + punch. */
  punch?: [number, number];
}

export interface SoundEvent {
  time: number;
  entity: number;           // emitting entity, 0 = world
  channel: number;
  sample: string;           // "player/pl_step1.wav", "weapons/ak47-1.wav" (no "sound/" prefix); "!sentence" for sentences
  volume: number;           // 0..1
  attenuation: number;      // 0 = none, 0.8 / 1 = normal, ...
  pitch: number;            // 100 = normal
  origin: Vec3 | null;      // null for the recorder's own local sounds (play non-positional)
  stop: boolean;            // SND_STOP
  local: boolean;           // from the demo's own "sound" frames (recorder's client-side sounds)
}

export interface EffectEvent {
  time: number;
  type: 'smoke' | 'explosion' | 'flashbang' | 'blood' | 'bullethole' | 'sparks' | 'tracer' | 'decal' | 'bomb_explosion' | 'corpse' | 'other';
  // corpse (ClCorpse usermsg): data = { model: 'models/player/leet/leet.mdl', sequence, yaw, slot }
  // blood: data.te = 'sprite' (TE_BLOODSPRITE: sprite, drop, color, scale) | 'stream' / 'particles'
  //   (TE_BLOODSTREAM / TE_BLOOD: dx, dy, dz, color, amount)
  // sparks: no data.te = TE_SPARKS; 'streak' = TE_STREAK_SPLASH (dx, dy, dz, color, count, speed, range);
  //   'ricochet' = TE_ARMOR_RICOCHET; 'gunshot' = TE_GUNSHOT
  // decal: data = { decal: '{blood3', entity } (TE_WORLDDECAL / TE_DECAL); bullethole: the same from TE_GUNSHOTDECAL
  // other: data.te = 'smoke' | 'sprite' | 'dlight' (radius, r, g, b, life, decay as sent)
  //   | 'breakmodel' (model, sx, sy, sz, vx, vy, vz, random, count, life, flags)
  //   | 'spray' (TE_PLAYERDECAL: slot = the player, data.entity) | 'logo' (svc_customization: slot, md5 of the player's logo file)
  //   | 'brass' (shell: vx, vy, vz, yaw, model, life, sound)
  //   | 'decal_reset' (the game wipes every decal at a round restart)
  origin: Vec3;
  end?: Vec3;               // tracer end / direction end
  slot?: number;            // who caused it when known
  data?: Record<string, number | string>;
}

export interface ChatEvent {
  time: number; slot: number; text: string; teamOnly: boolean; dead: boolean;
  /** The line is complete as the game prints it (server and plugin messages): draw it without the
   *  "*DEAD*" / "(Team)" prefix and without a sender name. slot may then be a non-player (e.g. 33-35)
   *  that only gives the colour of 'team' spans. */
  raw?: boolean;
  /** Colour runs of text when the line has colour codes (the span texts joined = text).
   *  'team' = the team colour of slot at the time; AMX Mod X uses slot 33 / 34 / 35 for grey / red / blue
   *  (rgb 204,204,204 / T red / CT blue). 'green' = the game's chat green rgb(153,255,153). 'default' = chat colour. */
  spans?: { text: string; color: 'default' | 'team' | 'green' }[];
}

/** ScreenFade sent to the recorder (flashbang blindness, death fade). */
export interface ScreenFadeEvent { time: number; duration: number; hold: number; flags: number; color: [number, number, number, number] }

export interface BombEvent {
  time: number;
  type: 'planted' | 'defused' | 'exploded' | 'dropped' | 'picked_up' | 'begin_plant' | 'begin_defuse';
  slot: number | null;
  origin: Vec3 | null;
}

/** Recorder HUD values at a time (exact, from usermsgs / clientdata). */
export interface RecorderHud {
  health: number;
  armor: number;
  helmet: boolean;
  money: number;
  weapon: string | null;    // "ak47"
  clip: number | null;
  reserve: number | null;
  fov: number;
  hasDefuser: boolean;
  hasBomb: boolean;
  inBuyZone: boolean;
}

export interface RoundClock { round: RoundInfo | null; phase: 'freeze' | 'live' | 'bomb' | 'over' | 'none'; secondsLeft: number }

// ---------------------------------------------------------------- the parsed demo

export interface DemoTimeline {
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
  /** Precache tables from the demo: index -> path ("" for unused indices). */
  readonly resources: { models: string[]; sounds: string[]; events: string[]; decals: string[] };

  /** Interpolated state of everything at a demo time. Must be cheap: called every rendered frame. */
  sample(time: number): Snapshot;
  playerAt(slot: number, time: number): PlayerState | null;
  roundAt(time: number): RoundInfo | null;
  roundClockAt(time: number): RoundClock;
  teamAt(slot: number, time: number): Team;
  nameAt(slot: number, time: number): string;
  /** Players of a team alive at a time (for 1vX clutch detection and the HUD). */
  aliveAt(team: Team, time: number): number[];
  recorderHudAt(time: number): RecorderHud | null;
  /** Health of any player when the demo knows it (recorder, spectated player), else null. */
  healthAt(slot: number, time: number): number | null;
  /**
   * The server's scoreboard numbers for a slot (last ScoreInfo message at or before `time`), or null
   * before the slot's first ScoreInfo. Optional: without it the UI counts kills from the kill feed.
   */
  scoreInfoAt?(slot: number, time: number): { frags: number; deaths: number } | null;
  /**
   * HLTV demos: a player's field of view as the game set it (the game's HLTV message: 90, 40 / 10 / 15
   * zoomed), last value at or before `time`; null before the slot's first value and for demos without
   * these messages (client recordings). Optional.
   */
  fovAt?(slot: number, time: number): number | null;
  /**
   * Team scores as the game's scoreboard showed them at `time` (the last TeamScore message of each
   * team), or null before the demo's first TeamScore. Optional.
   */
  teamScoreAt?(time: number): { T: number; CT: number } | null;
  /**
   * Changes of a player's model animation and held weapon, in time order: one entry where the
   * sequence or held p_ model changes, or the sequence starts over (its frame drops back). Drives
   * the first-person weapon animations of players the demo has no view model data for. Optional.
   */
  playerAnimEvents?(slot: number): readonly PlayerAnimEvent[];
}

/** See DemoTimeline.playerAnimEvents. */
export interface PlayerAnimEvent {
  time: number;
  /** Player model sequence index (names come from the player model). */
  sequence: number;
  /** Player model at that time ("models/player/leet/leet.mdl"). */
  model: string;
  weaponModel: string | null;
  /** The player was in the packets in the frame before too (false: back from outside the recorder's view). */
  seen: boolean;
}

