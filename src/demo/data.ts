// The shape of TimelineData produced by parseDemo(): plain objects plus typed arrays, so it can be
// posted from the worker (typed array buffers are transferred, everything else structured-cloned).
import type {
  BombEvent, ChatEvent, DemoInfo, DemoResources, EffectEvent, KillEvent, PlayerInfo, RoundInfo, ScreenFadeEvent, ShotEvent, SoundEvent,
} from '../contract/types.ts';

/** A value that changes at discrete times: v[i] holds from t[i] until t[i + 1]. */
export interface Series { t: Float64Array; v: Float64Array }

/** Per-frame arrays of one player slot (index = frame). */
export interface TrackData {
  slot: number;
  present: Uint8Array;
  ox: Float32Array; oy: Float32Array; oz: Float32Array;
  pitch: Float32Array;      // entity (model) pitch as sent: view pitch = -3 * pitch (normalised to -180..180)
  yaw: Float32Array; roll: Float32Array;
  dist: Float32Array;       // cumulative ground distance
  seq: Uint16Array; gait: Uint16Array;
  frame: Float32Array; framerate: Float32Array;
  animtime: Float32Array;   // DEMO time
  blend: Uint8Array;        // 2 per frame
  ctrl: Uint8Array;         // 4 per frame
  model: Uint16Array; wmodel: Uint16Array;
  effects: Int32Array;
  rmode: Uint8Array; ramt: Uint8Array; rfx: Uint8Array;
  skin: Int16Array; body: Int16Array;
  flags: Uint8Array;        // 1 ducking, 2 solid, 4 EF_NODRAW
}

export interface PovData {
  ox: Float32Array; oy: Float32Array; oz: Float32Array;
  pitch: Float32Array; yaw: Float32Array; roll: Float32Array;
  punchP: Float32Array; punchY: Float32Array; punchR: Float32Array;
  viewEnt: Uint16Array; viewModel: Uint16Array; fov: Float32Array;
  obsMode: Uint8Array; obsTarget: Uint8Array; health: Int16Array; flags: Uint8Array;
  eyeHeight: Float32Array;  // vieworg z - simorg z (17 standing, 12 ducked)
  bob: Float32Array;        // the view bob in the recorded eye height (V_CalcBob), units
}

export interface EntData {
  lifeIndex: Uint16Array; lifeStart: Uint32Array; lifeEnd: Uint32Array; lifeKey0: Uint32Array; lifeKeyN: Uint32Array;
  lifeCustom: Uint8Array;
  kFrame: Uint32Array;
  kox: Float32Array; koy: Float32Array; koz: Float32Array;
  kax: Float32Array; kay: Float32Array; kaz: Float32Array;
  kModel: Uint16Array; kSeq: Uint16Array; kFrameNo: Float32Array; kFramerate: Float32Array;
  kAnimtime: Float32Array;  // DEMO time
  kSkin: Int16Array; kBody: Int16Array; kScale: Float32Array; kEffects: Int32Array;
  kRmode: Uint8Array; kRamt: Uint8Array; kRfx: Uint8Array; kColor: Uint8Array;
  kMovetype: Uint8Array; kOwner: Uint16Array; kAiment: Uint16Array;
  /** Lives overlapping each block of BLOCK frames: lives of block b are blockLives[blockStart[b] .. blockStart[b + 1]). */
  blockStart: Uint32Array;
  blockLives: Uint32Array;
}

export const ENT_BLOCK = 256;

export interface RoundClockData {
  freezeSeconds: number;
  /** Clock anchor: at anchorTime the round clock showed anchorSeconds (freeze end, or the first RoundTime seen). */
  anchorTime: number;
  anchorSeconds: number;
  /** When the freeze time clock reaches 0:00 as the game counts it (the last RoundTime at the round
   *  start); missing when not known (HLTV, older data). */
  freezeClockEnd?: number;
}

export interface HudData {
  health: Series; armor: Series; armorType: Series; money: Series; fov: Series;
  weaponId: Series; clip: Series;
  ammo: { id: number; s: Series }[];
  icons: { name: string; s: Series }[];     // value 0 off, 1 on, 2 flashing
  /** The StatusIcon messages in the order they came, with the colour (0xRRGGBB, -1 unknown).
   *  Missing in data saved by older versions. */
  iconEvents?: { t: number; name: string; status: number; rgb: number }[];
  weaponList: { name: string; id: number; ammo1: number; ammo2: number; slot: number }[];
}

export interface TLData {
  __timelineData: true;
  version: 1;
  info: DemoInfo;
  players: PlayerInfo[];
  rounds: RoundInfo[];
  roundClock: RoundClockData[];
  c4Seconds: number;
  kills: KillEvent[];
  /** per kill (same order as kills): the assisting player's slot, 0 = none. Only servers with a
   *  kill-assist plugin (killer shown as "killer + assister" in the kill feed) have assists. */
  killAssister: Uint8Array;
  shots: ShotEvent[];
  sounds: SoundEvent[];
  effects: EffectEvent[];
  chat: ChatEvent[];
  screenFades: ScreenFadeEvent[];
  /** The server's light style patterns in the order they came ("m" = normal, "a" = off). */
  lightStyles?: { time: number; style: number; pattern: string }[];
  bombEvents: BombEvent[];
  resources: DemoResources;
  frameTime: Float64Array;
  pov: PovData;
  weaponAnim: { t: Float64Array; seq: Uint16Array; body: Uint16Array };
  tracks: TrackData[];
  ents: EntData;
  /** Per slot: alive (1/0) over time. */
  alive: { slot: number; s: Series }[];
  /** Per slot: ScoreAttrib flags over time (1 dead, 2 bomb, 4 VIP, 8 defuse kit). */
  attrib: { slot: number; s: Series }[];
  /** SpecHealth2 / SpecHealth: health of the player the recorder spectates (SpecHealth carries no
   *  slot: it is the player watched at that frame). */
  specHealth: { t: Float64Array; slot: Uint8Array; v: Int16Array };
  /** Per slot: times of the TeamInfo messages that put the player in T or CT. The game sends one at
   *  every spawn (and at team changes). */
  spawns?: { slot: number; t: Float64Array }[];
  /** Health and money of every player when the server sends them to spectators/HLTV
   *  (HealthInfo / Account / HLTV messages); empty otherwise. */
  playerHealth: { slot: number; s: Series }[];
  playerMoney: { slot: number; s: Series }[];
  /** Per slot: the server's scoreboard frags and deaths over time (ScoreInfo messages). */
  scoreInfo?: { slot: number; frags: Series; deaths: Series }[];
  /** HLTV demos: per slot, the field of view the game set (the game's HLTV message, round restarts
   *  folded in as 90). Empty for client demos. */
  hltvFov?: { slot: number; s: Series }[];
  /** Team scores over time as the game's scoreboard showed them (TeamScore messages); null without any. */
  teamScore?: { T: Series; CT: Series } | null;
  hud: HudData | null;
  /** What the recorder's HUD showed besides the numbers (see hudextra.ts). Missing in data made
   *  before it existed. */
  hudExtra?: import('./hudextra.ts').HudExtraData;
  /** Parser statistics for tools and the UI. */
  stats: {
    parseMs: number; errors: number; userMsgErrors: number; missingDeltaBase: number;
    /**
     * Anti-wallhack plugins send weapon events and player sounds with fake entity numbers.
     * shotsReassigned / soundsReassigned: given back to the player (learned from positions);
     * shotsDropped: shots whose shooter could not be found; fakeEntityNumbers: fake numbers resolved.
     */
    shotsReassigned: number; shotsDropped: number; soundsReassigned: number; fakeEntityNumbers: number;
    issues: { frame: number; time: number; svc: string; message: string }[] };
}
