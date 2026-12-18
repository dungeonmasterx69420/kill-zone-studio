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
  /** sv_skycolor and sv_skyvec from svc_newmovevars: the light models get from the sun. */
  sky?: { color: Vec3; vec: Vec3 } | null;
  /** The map's own decals (infodecal, TE_BSPDECAL while loading): on for the whole demo. */
  staticDecals?: { origin: Vec3; decal: string; entity: number; model: string }[];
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
  /** The names the kill feed shows: the players' names the moment the kill message came, as the
   *  game copies them (a kill-assist plugin's short-lived "killer + assister" name included).
   *  Missing = the name at the kill's time. */
  killerName?: string;
  victimName?: string;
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
  /** The shooter's velocity as his own game had it (the recorder's own events only). */
  velocity?: Vec3;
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
  /** A sound of the map itself (ambient_generic). The ones that came while the map loaded have the demo's start time. */
  ambient?: boolean;
  /** Ambient only: changes the volume / the pitch of the sound that is playing instead of starting one. */
  changeVolume?: boolean;
  changePitch?: boolean;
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
  //   | 'attach' (TE_PLAYERATTACHMENT: slot = the player, origin[2] = height over him, sprite, life)
  //   | 'unattach' (TE_KILLPLAYERATTACHMENTS: slot)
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
   *  'team' = the team colour of slot at the time; a sender that is no player has slot 33 / 34 / 35
   *  for grey / red / blue (rgb 204,204,204 / T red / CT blue), by the team the server gave it. 'green' = the game's chat green rgb(153,255,153). 'default' = chat colour. */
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
  /** The status icons on the left as the game lists them (CHudStatusIcons: a switched-on icon takes
   *  its old place or the first free one, drawn upward from the middle in that order), with the
   *  colour the server gave (null when unknown) and whether it blinks ("c4" in a bomb site). */
  icons?: readonly StatusIconState[];
}

export interface StatusIconState { name: string; rgb: [number, number, number] | null; flashing: boolean }

export interface RoundClock { round: RoundInfo | null; phase: 'freeze' | 'live' | 'bomb' | 'over' | 'none'; secondsLeft: number }

// ---------------------------------------------------------------- the parsed demo

export interface DemoTimeline {
  /**
   * Demo seconds between two drawn pictures (speed / frame rate of an export). The game draws the
   * recorder's view from a history of what it read, 20 ms back (CL_DemoInterpolate), so where it
   * stands on its frames shows in the view. 0 = live playback: the average delay of 25 ms.
   */
  viewStep?: number;
  readonly info: DemoInfo;
  readonly players: PlayerInfo[];
  readonly rounds: RoundInfo[];
  readonly kills: KillEvent[];
  readonly shots: ShotEvent[];
  readonly sounds: SoundEvent[];
  readonly effects: EffectEvent[];
  readonly chat: ChatEvent[];
  readonly screenFades: ScreenFadeEvent[];
  /** The server's light style patterns in the order they came ("m" = normal, "a" = off). */
  readonly lightStyles?: { time: number; style: number; pattern: string }[];
  readonly bombEvents: BombEvent[];
  /** Precache tables from the demo: index -> path ("" for unused indices). */
  readonly resources: DemoResources;

  /** Interpolated state of everything at a demo time. Must be cheap: called every rendered frame. */
  sample(time: number): Snapshot;
  playerAt(slot: number, time: number): PlayerState | null;
  /** Demo time of every frame of the demo (the frames the recording player's game drew). */
  readonly frameTimes?: Float64Array;
  /** The viewer's ex_interp in seconds: how far behind its clock the game draws other players. */
  setInterp?(seconds: number): void;
  /** For the leg animation. out: origin x y z, view yaw, gait sequence, frame rate; false = not there. */
  gaitSample?(slot: number, time: number, out: Float64Array): boolean;
  /** Last sequence change within `within` seconds. out: old sequence, frame value, animation time,
   *  frame rate, demo time of the change; false = none. */
  sequenceChange?(slot: number, time: number, within: number, out: Float64Array): boolean;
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

  // ---- what the recording player's HUD showed besides the numbers (client demos; all optional)
  /** Lines the game printed through its TextMsg message: the middle of the screen, chat lines, radio lines. */
  readonly textMessages?: readonly TextMessageEvent[];
  /** Plant / defuse progress bars (BarTime, BarTime2), in time order. */
  readonly progressBars?: readonly ProgressBarEvent[];
  /** Damage the recorder took, with where it came from (the Damage message). */
  readonly damages?: readonly DamageEvent[];
  /** Sounds the server told the recorder's game to play (SendAudio): every radio call it heard. */
  readonly audioMessages?: readonly AudioMessageEvent[];
  /** Sounds the server had the recorder's game play by command (spk, speak, play), in time order. */
  readonly commandSounds?: readonly CommandSoundEvent[];
  /** What the weapon menu of the recorder's HUD went by: its keys, the text menus, the weapons carried. */
  readonly weaponMenu?: WeaponMenuData;
  /** Every start of an animation of the recorder's weapon in hand, in time order. */
  readonly ownWeaponAnims?: readonly { time: number; sequence: number }[];
  /** The recorder's own view at a time (weapon in hand, field of view, watching someone), null in HLTV demos. */
  recorderViewAt?(time: number): PovState | null;
  /** Hint lines of the game ("Press DUCK for Spectator Menu": the HudTextArgs message). */
  readonly hints?: readonly HudHintEvent[];
  /** Stretches the recorder held the scoreboard open (+showscores / -showscores in the demo). */
  readonly scoreboardSpans?: readonly { from: number; to: number }[];
  /** Health reports for the player the recorder watches (SpecHealth2 / SpecHealth); the game rewrites
   *  its name line at the bottom on each of them. */
  readonly spectatorUpdates?: readonly SpectatorUpdateEvent[];
  /** The recorder's observer mode (clientdata iuser1: 0 playing, 1 to 6 the spectator modes) and the
   *  slot it is locked on (iuser2), null without a recorder. */
  observerAt?(time: number): { mode: number; target: number } | null;
  /** A player's latency in milliseconds as the scoreboard had it, null when the demo has none. */
  pingAt?(slot: number, time: number): number | null;
  /** The scoreboard's title: the server's name as last sent before `time`. */
  serverNameAt?(time: number): string;
  /** Names of everybody on the server at `time` who is on neither team (spectators, an HLTV proxy,
   *  players still choosing a team), in slot order: the scoreboard's Spectators list. */
  spectatorNamesAt?(time: number): string[];
  /** Health and money of a player as the game's scoreboard had them (HealthInfo / Account messages):
   *  null when never sent or hidden from the recorder. */
  scoreboardInfoAt?(slot: number, time: number): { health: number | null; money: number | null };
  /** The recorder's money messages: the HUD colours the money green or red for 5 s after a change
   *  and, when the server asks for it, shows the amount gained or spent above it. */
  readonly moneyChanges?: readonly MoneyChangeEvent[];
  /** Stretches the round clock was hidden: from a planted bomb (BombDrop) to the next ShowTimer. */
  readonly clockHidden?: readonly { from: number; to: number }[];
  /** The line about the player under the crosshair (StatusText / StatusValue), each time it changed. */
  readonly statusBar?: readonly StatusBarEvent[];
  /** What the recorder picked up or bought (AmmoPickup, WeapPickup, ItemPickup), in time order. */
  readonly pickups?: readonly PickupEvent[];
  /** How many rounds of an ammo type the recorder carried (AmmoX), null when unknown. */
  ammoCountAt?(ammoType: number, time: number): number | null;
}

/** A Money message: `delta` is the change the HUD saw (it forgets the old amount on ResetHUD). */
export interface MoneyChangeEvent { time: number; money: number; delta: number; showDelta: boolean }

/** The status line as the server last set it: its text ("1 %c1: %p2") and the seven values it reads. */
export interface StatusBarEvent { time: number; text: string; values: readonly number[] }

/** ammo: an ammo type and count; weapon: a weapon id; item: the HUD sprite's name ("item_kevlar"). */
export interface PickupEvent { time: number; kind: 'ammo' | 'weapon' | 'item'; id: number; count: number; name: string }

/** One file of the list the server sent when the recorder joined (svc_resourcelist). */
export interface ResourceFile {
  /** 0 sound, 1 skin, 2 model (.mdl, .spr and the map), 3 decal, 4 generic (any other file), 5 event script, 6 world. */
  type: number;
  /** Game path as the server wrote it, with forward slashes; sounds without the leading "sound/". */
  name: string;
  /** Size in bytes as the server gave it (0 when it gave none). */
  size: number;
}

export interface DemoResources {
  models: string[];
  sounds: string[];
  events: string[];
  decals: string[];
  /** Every file of the server's list, in the order it came. Missing in data saved by older versions. */
  files?: ResourceFile[];
  /** The address the server named for files the player does not have (sv_downloadurl), '' when it named none. */
  downloadUrl?: string;
}

/** Everything the weapon menu of the recorder's HUD reacts to (it makes sounds, see src/audio/ownsounds.ts). */
export interface WeaponMenuData {
  /** The recorder's key commands in time order: "slot1" .. "slot10", "+attack", "cancelselect", "invnext", "invprev". */
  keys: readonly { time: number; command: string }[];
  /** Text menus of the server (ShowMenu): while one is up it takes the number keys. `slots` has a bit
   *  per number key it accepts (0 closes the menu), `seconds` how long it stays (0 or less = until answered). */
  textMenus: readonly { time: number; slots: number; seconds: number }[];
  /** The weapons the recorder carried, a bit per weapon id, each time it changed. */
  carried: readonly { time: number; bits: number }[];
  /** Where each weapon sits in the menu: its row (slot, 0 = the first number key) and its place in the row. */
  weapons: readonly {
    id: number; slot: number; position: number;
    /** From the WeaponList message (missing in data saved by older versions): the weapon's name
     *  ("weapon_ak47"), its ammo types (-1 none) with their most rounds, and its flags. */
    name?: string; ammo1?: number; max1?: number; ammo2?: number; max2?: number; flags?: number;
  }[];
}

/** SendAudio: the game plays `sound` for the recorder, not placed in the world. A text starting with
 *  "%!" names a line of sound/sentences.txt ("%!MRAD_FIREINHOLE"), anything else is a sound file. */
export interface AudioMessageEvent {
  time: number;
  /** The player who made the call (their dot flashes on the radar), 0 when nobody. */
  sender: number;
  sound: string;
  /** 100 = as recorded. */
  pitch: number;
}

/** A sound command the server ran in the recorder's game. spk: `sound` is a sentence name ("!NAME")
 *  or words of sound files without ".wav" ("misc/headshot"); play: one sound file. */
export interface CommandSoundEvent { time: number; command: 'spk' | 'play'; sound: string }

/** A line printed by the game's TextMsg message. `args` is the message and up to four arguments as
 *  sent; a text starting with # names one of the game's own strings ("#Bomb_Planted"). */
export interface TextMessageEvent {
  time: number;
  /** center: the middle of the screen. chat: the chat lines. radio: a chat line from a player
   *  (args: "#Game_radio", name, message). */
  place: 'center' | 'chat' | 'radio';
  args: string[];
  /** Radio: the sender's slot, else 0. */
  slot: number;
}

/** BarTime / BarTime2: a bar that fills over `duration` seconds, starting `startPercent` full.
 *  duration 0 takes the bar away. */
export interface ProgressBarEvent { time: number; duration: number; startPercent: number }

/** The Damage message: armor and health lost and the place the damage came from ([0, 0, 0] = no place). */
export interface DamageEvent { time: number; armor: number; damage: number; from: Vec3 }

/** HudTextArgs: `token` is the name of the game's string ("#Spec_Duck"). */
export interface HudHintEvent { time: number; token: string; args: string[] }

/** SpecHealth2 (slot given) or SpecHealth (slot = the player watched at that moment, 0 when none). */
export interface SpectatorUpdateEvent { time: number; slot: number; health: number }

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

