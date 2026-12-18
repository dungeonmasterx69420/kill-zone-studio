// GoldSrc (protocol 48) demo parser: walks the demo frames, decodes every server message and
// records per-frame player tracks, the recorder's camera, entities and game events.
// The output (RawDemo) is turned into TimelineData by finalize.ts.
// Plain TypeScript: runs in Node 24 and in a module worker (no DOM / Node APIs).
import { Msg, MsgError, decodeText } from './reader.ts';
import { DeltaDesc, readDeltaDescription } from './delta.ts';
import { GrowF32, GrowI16, GrowI32, GrowU16, GrowU32, GrowU8 } from './grow.ts';
import * as P from './protocol.ts';
import type { DemoResources, ResourceFile } from '../contract/types.ts';

// ------------------------------------------------------------------ output shapes

export interface ParseIssue { frame: number; time: number; svc: string; message: string; trail: string }

/** Per-frame arrays of one player slot (length = frame count). */
export interface TrackRaw {
  slot: number;
  present: Uint8Array;
  ox: Float32Array; oy: Float32Array; oz: Float32Array;
  pitch: Float32Array; yaw: Float32Array; roll: Float32Array;   // entity angles (pitch = model pitch)
  seq: Uint16Array; gait: Uint16Array;
  frame: Float32Array; framerate: Float32Array; animtime: Float32Array;  // animtime in SERVER time here
  blend: Uint8Array;      // 2 per frame
  ctrl: Uint8Array;       // 4 per frame
  model: Uint16Array; wmodel: Uint16Array;
  effects: Int32Array;
  rmode: Uint8Array; ramt: Uint8Array; rfx: Uint8Array;
  skin: Int16Array; body: Int16Array;
  flags: Uint8Array;      // 1 = ducking (usehull), 2 = solid, 4 = EF_NODRAW
}

export interface PovRaw {
  ox: Float32Array; oy: Float32Array; oz: Float32Array;
  pitch: Float32Array; yaw: Float32Array; roll: Float32Array;
  punchP: Float32Array; punchY: Float32Array; punchR: Float32Array;
  viewEnt: Uint16Array; viewModel: Uint16Array;
  fov: Float32Array;
  obsMode: Uint8Array; obsTarget: Uint8Array;
  health: Int16Array;
  flags: Uint8Array;      // 1 ref spectator, 2 onground, 4 intermission, 8 paused
  buttons: Uint16Array;
  sx: Float32Array; sy: Float32Array; sz: Float32Array;     // simorg: the recorder's predicted origin (hull centre)
  cdx: Float32Array; cdy: Float32Array; cdz: Float32Array;  // clientdata origin from the server (checks only)
  viewHeight: Float32Array;                                 // ref_params viewheight[2]
}

export interface EntRaw {
  // lives: one per continuous presence of an entity number with one model
  lifeIndex: Uint16Array; lifeStart: Uint32Array; lifeEnd: Uint32Array; lifeKey0: Uint32Array; lifeKeyN: Uint32Array;
  lifeCustom: Uint8Array;
  // keyframes (a new one whenever a drawn field changes)
  kFrame: Uint32Array;
  kox: Float32Array; koy: Float32Array; koz: Float32Array;
  kax: Float32Array; kay: Float32Array; kaz: Float32Array;
  kModel: Uint16Array; kSeq: Uint16Array; kFrameNo: Float32Array; kFramerate: Float32Array; kAnimtime: Float32Array;
  kSkin: Int16Array; kBody: Int16Array; kScale: Float32Array; kEffects: Int32Array;
  kRmode: Uint8Array; kRamt: Uint8Array; kRfx: Uint8Array; kColor: Uint8Array;   // 3 per key
  kMovetype: Uint8Array; kOwner: Uint16Array; kAiment: Uint16Array;
}

/** A game message in demo time (usermsgs that drive rounds, teams, HUD, kill feed). */
export type GameMsg =
  | { t: number; k: 'death'; killer: number; victim: number; hs: boolean; weapon: string }
  | { t: number; k: 'teaminfo'; slot: number; team: string }
  | { t: number; k: 'scoreinfo'; slot: number; frags: number; deaths: number; team: number }
  | { t: number; k: 'scoreattrib'; slot: number; flags: number }
  | { t: number; k: 'teamscore'; team: string; score: number }
  | { t: number; k: 'resethud' }
  | { t: number; k: 'roundtime'; seconds: number }
  | { t: number; k: 'textmsg'; dest: number; text: string[] }
  | { t: number; k: 'sendaudio'; sender: number; code: string; pitch: number }
  /** A sound the server had the recorder's game play by command (svc_stufftext: spk, speak, play). */
  | { t: number; k: 'cmdsound'; command: 'spk' | 'play'; sound: string }
  | { t: number; k: 'showmenu'; slots: number; seconds: number }
  | { t: number; k: 'bombdrop'; origin: [number, number, number]; planted: number }
  | { t: number; k: 'bombpickup' }
  /** start: BarTime2's share already done, in percent */
  | { t: number; k: 'bartime'; seconds: number; start?: number }
  /** the recorder took damage: armor and health lost, where it came from */
  | { t: number; k: 'damage'; armor: number; taken: number; from: [number, number, number] }
  /** HudTextArgs: a hint line of the game by the name of its string, with arguments */
  | { t: number; k: 'hint'; token: string; args: string[] }
  /** ServerName: the scoreboard's title (some servers send a new one every round) */
  | { t: number; k: 'servername'; name: string }
  | { t: number; k: 'spechealth2'; health: number; slot: number }
  | { t: number; k: 'spechealth'; health: number }
  /** health NaN / money NaN: the server hides the value from the recorder (sent as -1).
   *  hltv: from the game's HLTV message (sent on damage only) rather than HealthInfo. */
  | { t: number; k: 'playerhealth'; slot: number; health: number; hltv?: true }
  | { t: number; k: 'playermoney'; slot: number; money: number }
  /** HLTV proxies only: the game restarted the round (everyone respawns with 100 health). */
  | { t: number; k: 'roundreset' }
  /** HLTV proxies only: a player's field of view as the game sets it (90, 40 / 10 / 15 / 55 zoomed);
   *  slot 0 with fov 0 = every player back to the default at a round restart. */
  | { t: number; k: 'hltvfov'; slot: number; fov: number }
  | { t: number; k: 'radar'; slot: number; origin: [number, number, number] }
  | { t: number; k: 'spectator'; slot: number; on: number }
  | { t: number; k: 'userinfo'; slot: number; userId: number; info: Record<string, string> }
  /** Money with its second byte: 1 = the HUD shows the change next to the money. */
  | { t: number; k: 'money'; money: number; showDelta: boolean }
  /** ShowTimer: the round clock is shown again (a planted bomb hides it). */
  | { t: number; k: 'showtimer' }
  /** StatusText / StatusValue: the line about the player under the crosshair ("Enemy: name"). */
  | { t: number; k: 'statustext'; line: number; text: string }
  | { t: number; k: 'statusvalue'; index: number; value: number }
  /** AmmoPickup (id = ammo type, count), WeapPickup (id = weapon), ItemPickup (name = HUD sprite). */
  | { t: number; k: 'pickup'; kind: 'ammo' | 'weapon' | 'item'; id: number; count: number; name: string };

export interface HudRaw {
  health: [number, number][];       // [time, value]
  armor: [number, number][];
  armorType: [number, number][];
  money: [number, number][];
  curWeapon: [number, number, number][];   // [time, weapon id, clip] (active weapon only)
  ammo: [number, number, number][];        // [time, ammo id, amount]
  fov: [number, number][];
  icons: [number, string, number, number?][];   // [time, icon name, status 0 off / 1 on / 2 flash, colour 0xRRGGBB]
  weaponList: { name: string; ammo1: number; max1: number; ammo2: number; max2: number; slot: number; pos: number; id: number; flags: number }[];
}

export type ChatColor = 'default' | 'team' | 'green';

/** Localised SayText formats that print their arguments as a whole line (valve/resource/valve_english.txt).
 *  Plugins send grenade radio lines with "#Spec_PlayerItem" and a sender above maxclients. */
const PLAIN_FORMATS = new Map<string, string>([['#Spec_PlayerItem', '%s1']]);

/** A SayText line. raw: complete as printed (no name / prefix to add); spans: colour runs of text. */
export interface RawChat { time: number; slot: number; text: string; fmt: string; raw: boolean; spans?: { text: string; color: ChatColor }[] }

/**
 * SayText arguments -> chat line. A "#..." format is a localised game string (the game's chat is
 * "#Cstrike_Chat_All" etc. with the sender name and the message): text is the message and the HUD adds
 * the prefix and name. Any other format is printed as is, with "%s" / "%s1".."%s4" filled in from the
 * other arguments (AMX Mod X sends "%s" and the whole line). Colour codes: 1 default, 2 and 3 the
 * sender's team colour, 4 green.
 */
export function sayText(parts: string[]): Omit<RawChat, 'time' | 'slot'> {
  const head = (parts[0] ?? '').replace(/[\x01-\x04]/g, '');
  const plain = PLAIN_FORMATS.get(head);
  if (head.startsWith('#') && plain === undefined) {
    const msg = parts.length >= 3 ? parts[2] : parts[parts.length - 1] ?? '';
    return { fmt: head, text: msg.replace(/[\x01-\x04]/g, '').replace(/\n$/, ''), raw: false };
  }
  let next = 1;
  const line = (plain ?? parts[0] ?? '').replace(/%s([1-4])?/g, (_all, n: string | undefined) => parts[n ? Number(n) : next++] ?? '').replace(/\n$/, '');
  const text = line.replace(/[\x01-\x04]/g, '');
  if (!/[\x02-\x04]/.test(line)) return { fmt: '', text, raw: true };
  const spans: { text: string; color: ChatColor }[] = [];
  let color: ChatColor = 'default';
  let run = '';
  for (const ch of line) {
    const c = ch.charCodeAt(0);
    if (c >= 1 && c <= 4) {
      if (run) spans.push({ text: run, color });
      run = '';
      color = c === 1 ? 'default' : c === 4 ? 'green' : 'team';
    } else run += ch;
  }
  if (run) spans.push({ text: run, color });
  return { fmt: '', text, raw: true, spans };
}

/** silenced: M4A1 / USP silencer state from the event args (absent for other weapons, or when the
 *  event came without args). */
export interface RawShot {
  time: number; slot: number; event: string; origin: [number, number, number]; angles: [number, number, number]; own: boolean; packetEntity: number; silenced?: boolean;
  /** Event args of a weapon event: fparam1 / fparam2 (the bullet's spread) and iparam1 / iparam2 (the shooter's punch angle * 100). */
  fparam?: [number, number]; iparam?: [number, number];
  /** bparam1 / bparam2 of a weapon event (pistols: bparam1 = that was the last round in the clip). */
  bparam?: [number, number];
  /** The shooter's velocity in the event args (only the recorder's own events carry it). */
  velocity?: [number, number, number];
}

/** Event script -> the args flag that tells the silencer state (the game's weapon code:
 *  m4a1 fires with bparam1 = silenced, usp with bparam1 = empty clip and bparam2 = silenced). */
const SILENCER_PARAM: Record<string, 'bparam1' | 'bparam2'> = { 'events/m4a1.sc': 'bparam1', 'events/usp.sc': 'bparam2' };
export interface RawSound {
  time: number; entity: number; channel: number; sample: string; volume: number; attenuation: number; pitch: number;
  origin: [number, number, number] | null; stop: boolean; local: boolean;
  /** svc_spawnstaticsound: a sound of the map itself (ambient_generic). time is -Infinity when it came while loading. */
  ambient?: boolean;
  /** Ambient only: this message changes the volume / the pitch of the sound that is playing. */
  changeVolume?: boolean;
  changePitch?: boolean;
}
export interface RawEffect { time: number; type: string; origin: [number, number, number]; end?: [number, number, number]; slot?: number; data?: Record<string, number | string> }

export interface RawDemo {
  fileName: string;
  mapName: string;
  gameDir: string;
  demoProtocol: number;
  netProtocol: number;
  serverName: string;
  mapFile: string;
  maxClients: number;
  recorderSlot: number;
  /** recorded by an HLTV proxy */
  hltv: boolean;
  skyName: string;
  /** sv_skycolor and sv_skyvec from svc_newmovevars (null when not sent). */
  sky: { color: [number, number, number]; vec: [number, number, number] } | null;
  /** The map's own decals (TE_BSPDECAL): decal name, brush entity and its model ("*n") when on one. */
  staticDecals: { origin: [number, number, number]; decal: string; entity: number; model: string }[];
  frameCount: number;
  frameTime: Float64Array;
  serverTime: Float64Array;
  pov: PovRaw;
  tracks: TrackRaw[];
  ents: EntRaw;
  resources: DemoResources;
  msgs: GameMsg[];
  hud: HudRaw;
  shots: RawShot[];
  sounds: RawSound[];
  effects: RawEffect[];
  chat: RawChat[];
  screenFades: { time: number; duration: number; hold: number; flags: number; color: [number, number, number, number] }[];
  /** svc_lightstyle: the brightness pattern of a light style ("m" = normal, "a" = off). */
  lightStyles: { time: number; style: number; pattern: string }[];
  weaponAnims: { time: number; sequence: number; body: number }[];
  corpses: { time: number; model: string; origin: [number, number, number]; angles: [number, number, number]; sequence: number; body?: number; team: number; slot: number }[];
  /** Latency per player as the server reported it (svc_pings), changes only: [time, slot, milliseconds]. */
  pings: [number, number, number][];
  /** The recorder's scoreboard key going down and up ("+showscores" / "-showscores" command frames). */
  scoreKeys: { time: number; down: boolean }[];
  /** The recorder's key commands that drive the weapon menu of the HUD ("slot2", "+attack", "cancelselect", ...). */
  menuKeys: { time: number; command: string }[];
  /** Which weapons the recorder carried (one bit per weapon id, from the client data), changes only. */
  ownWeaponBits: [number, number][];
  errors: number;
  issues: ParseIssue[];
  userMsgErrors: number;
  missingDeltaBase: number;
  /** The file has no segment directory: the recording stopped without being closed (game crash) or the
   *  file was cut. The demo simply ends at its last whole frame. */
  cutOff: boolean;
  /** Bytes of damaged data skipped while reading frames. */
  skippedBytes: number;
  svcCounts: Record<string, number>;
  /** Recorder POV vs his own entity: [frames compared, mean distance, max distance] */
  segments: number;
}

export interface RawOptions {
  fileName?: string;
  onProgress?: (fraction: number) => void;
  /** Stop after this many playback frames (testing). */
  maxFrames?: number;
}

// ------------------------------------------------------------------ helpers

interface EntFrame {
  seq: number;
  nums: number[];
  states: Float64Array[];
  kinds: number[];   // 0 entity_state_t, 1 entity_state_player_t, 2 custom_entity_state_t
}

const EMPTY_FRAME: EntFrame = { seq: -1, nums: [], states: [], kinds: [] };

interface Segment { type: number; desc: string; offset: number; length: number }

function cstr(b: Uint8Array, start: number, max: number): string {
  let e = start;
  const lim = Math.min(b.length, start + max);
  while (e < lim && b[e] !== 0) e++;
  return decodeText(b, start, e);
}

function f32Arr(n: number): Float32Array { return new Float32Array(n); }

class PlayerFieldMap {
  ox: number; oy: number; oz: number; ax: number; ay: number; az: number;
  seq: number; gait: number; frame: number; framerate: number; animtime: number;
  b0: number; b1: number; c0: number; c1: number; c2: number; c3: number;
  model: number; wmodel: number; effects: number; rmode: number; ramt: number; rfx: number;
  skin: number; body: number; usehull: number; solid: number;
  constructor(d: DeltaDesc) {
    this.ox = d.index('origin[0]'); this.oy = d.index('origin[1]'); this.oz = d.index('origin[2]');
    this.ax = d.index('angles[0]'); this.ay = d.index('angles[1]'); this.az = d.index('angles[2]');
    this.seq = d.index('sequence'); this.gait = d.index('gaitsequence'); this.frame = d.index('frame');
    this.framerate = d.index('framerate'); this.animtime = d.index('animtime');
    this.b0 = d.index('blending[0]'); this.b1 = d.index('blending[1]');
    this.c0 = d.index('controller[0]'); this.c1 = d.index('controller[1]');
    this.c2 = d.index('controller[2]'); this.c3 = d.index('controller[3]');
    this.model = d.index('modelindex'); this.wmodel = d.index('weaponmodel'); this.effects = d.index('effects');
    this.rmode = d.index('rendermode'); this.ramt = d.index('renderamt'); this.rfx = d.index('renderfx');
    this.skin = d.index('skin'); this.body = d.index('body'); this.usehull = d.index('usehull');
    this.solid = d.index('solid');
  }
}

class EntFieldMap {
  ox: number; oy: number; oz: number; ax: number; ay: number; az: number;
  model: number; seq: number; frame: number; framerate: number; animtime: number;
  skin: number; body: number; scale: number; effects: number;
  rmode: number; ramt: number; rfx: number; cr: number; cg: number; cb: number;
  movetype: number; owner: number; aiment: number;
  constructor(d: DeltaDesc) {
    this.ox = d.index('origin[0]'); this.oy = d.index('origin[1]'); this.oz = d.index('origin[2]');
    this.ax = d.index('angles[0]'); this.ay = d.index('angles[1]'); this.az = d.index('angles[2]');
    this.model = d.index('modelindex'); this.seq = d.index('sequence'); this.frame = d.index('frame');
    this.framerate = d.index('framerate'); this.animtime = d.index('animtime');
    this.skin = d.index('skin'); this.body = d.index('body'); this.scale = d.index('scale');
    this.effects = d.index('effects'); this.rmode = d.index('rendermode'); this.ramt = d.index('renderamt');
    this.rfx = d.index('renderfx');
    this.cr = d.index('rendercolor.r'); this.cg = d.index('rendercolor.g'); this.cb = d.index('rendercolor.b');
    this.movetype = d.index('movetype'); this.owner = d.index('owner'); this.aiment = d.index('aiment');
  }
}

class EventFieldMap {
  flags: number; entindex: number; ox: number; oy: number; oz: number; ax: number; ay: number; az: number;
  ducking: number; fparam1: number; fparam2: number; iparam1: number; iparam2: number; bparam1: number; bparam2: number;
  constructor(d: DeltaDesc) {
    this.flags = d.index('flags'); this.entindex = d.index('entindex');
    this.ox = d.index('origin[0]'); this.oy = d.index('origin[1]'); this.oz = d.index('origin[2]');
    this.ax = d.index('angles[0]'); this.ay = d.index('angles[1]'); this.az = d.index('angles[2]');
    this.ducking = d.index('ducking'); this.fparam1 = d.index('fparam1'); this.fparam2 = d.index('fparam2');
    this.iparam1 = d.index('iparam1'); this.iparam2 = d.index('iparam2');
    this.bparam1 = d.index('bparam1'); this.bparam2 = d.index('bparam2');
  }
}

/** Key commands the HUD's weapon menu reacts to. */
const MENU_KEYS = /^(slot(10|[1-9])|\+attack|cancelselect|invnext|invprev)$/i;

class ClientFieldMap {
  fov: number; iuser1: number; iuser2: number; health: number; viewmodel: number; weaponId: number; flags: number; weapons: number;
  ox: number; oy: number; oz: number;
  constructor(d: DeltaDesc) {
    this.ox = d.index('origin[0]'); this.oy = d.index('origin[1]'); this.oz = d.index('origin[2]');
    this.fov = d.index('fov'); this.iuser1 = d.index('iuser1'); this.iuser2 = d.index('iuser2');
    this.health = d.index('health'); this.viewmodel = d.index('viewmodel'); this.weaponId = d.index('m_iId');
    this.flags = d.index('flags');
    this.weapons = d.has('weapons') ? d.index('weapons') : -1;
  }
}

const EF_NODRAW = 128;
/** Largest forward step of the frame time accepted in playback (real demos: under 5 s). */
const MAX_TIME_JUMP = 600;
/** A forward time step above this is only kept when the next frame follows it (real demos: at most 3.2 s). */
const SUSPECT_TIME_JUMP = 5;
/** Largest frame-number step between frames of a resync chain (real demos: 0 to 3). */
const MAX_CHAIN_NUMBER_STEP = 1000;
/** Upper bound of one frame's size (a type 9 frame may hold 1 MB). */
const MAX_FRAME_BYTES = 0x100000 + 13;
const FEVENT_ORIGIN = 1;
const FEVENT_ANGLES = 2;

// ------------------------------------------------------------------ the parser

export class DemoParser {
  protected b: Uint8Array;
  protected dv: DataView;
  protected m: Msg;
  protected opts: RawOptions;

  // header
  protected mapName = '';
  protected gameDir = '';
  protected demoProtocol = 0;
  protected netProtocol = 0;
  protected segments: Segment[] = [];
  /** no segment directory at the end of the file */
  protected cutOff = false;
  protected skippedBytes = 0;
  /** damaged spot -> offset of the next readable frame (-1 none); shared by the counting and the parsing walk */
  protected resyncAt = new Map<number, number>();

  // server state
  protected maxClients = 32;
  protected recorderSlot = 0;
  /** svc_hltv HLTV_ACTIVE was seen: an HLTV proxy recorded the demo (no recorder, no clientdata). */
  protected hltv = false;
  protected serverName = '';
  /** hostname from the ServerName user message (an HLTV proxy's serverinfo carries the proxy's own name) */
  protected serverNameMsg = '';
  protected mapFile = '';
  protected skyName = '';
  protected sky: RawDemo['sky'] = null;
  protected staticDecals: { origin: [number, number, number]; index: number; entity: number; model: number }[] = [];
  protected serverTime = 0;
  protected descs = new Map<string, DeltaDesc>();
  protected dEntity: DeltaDesc | null = null;
  protected dPlayer: DeltaDesc | null = null;
  protected dCustom: DeltaDesc | null = null;
  protected dClient: DeltaDesc | null = null;
  protected dWeapon: DeltaDesc | null = null;
  protected dEvent: DeltaDesc | null = null;
  protected pf: PlayerFieldMap | null = null;
  protected efEnt: EntFieldMap | null = null;
  protected efCustom: EntFieldMap | null = null;
  protected evf: EventFieldMap | null = null;
  protected cf: ClientFieldMap | null = null;
  protected userMsgs: ({ name: string; size: number } | null)[] = new Array(256).fill(null);
  protected models: string[] = [];
  protected sounds: string[] = [];
  protected events: string[] = [];
  protected decals: string[] = [];
  protected resourceFiles: ResourceFile[] = [];
  protected downloadUrl = '';
  protected baselines: (Float64Array | null)[] = [];
  protected baselineKinds: number[] = [];
  protected instanced: Float64Array[] = [];
  protected ring: (EntFrame | null)[] = new Array(256).fill(null);
  protected cdRing: (Float64Array | null)[] = new Array(256).fill(null);
  /** Weapon data (64 slots) per incoming sequence, as the game keeps it for client data deltas. */
  protected wRing: ((Float64Array | null)[] | null)[] = new Array(256).fill(null);
  /** Set by onFrame returning true: the walk stops. */
  protected stopped = false;
  protected cur: EntFrame = EMPTY_FRAME;
  protected clientData: Float64Array | null = null;
  protected weaponScratch: Float64Array | null = null;
  protected eventScratch: Float64Array | null = null;
  protected incomingSeq = 0;
  protected frameTimeNow = 0;
  protected frameIndex = -1;       // timeline frame being parsed (-1 during signon)
  protected inPlayback = false;
  protected lastOwnFov = 90;
  /** The demo has the recorder's own view frames (type 4): their zoom wins over the server's. */
  protected ownFovSeen = false;
  protected recLast = new Float64Array(3);
  protected recHasLast = false;

  // output
  protected N = 0;
  protected frameTime: Float64Array = new Float64Array(0);
  protected serverTimes: Float64Array = new Float64Array(0);
  protected pov!: PovRaw;
  protected tracks: (TrackRaw | null)[] = [];
  protected msgs: GameMsg[] = [];
  protected hud: HudRaw = { health: [], armor: [], armorType: [], money: [], curWeapon: [], ammo: [], fov: [], icons: [], weaponList: [] };
  protected shots: RawShot[] = [];
  protected soundsOut: RawSound[] = [];
  protected effects: RawEffect[] = [];
  protected chat: RawDemo['chat'] = [];
  protected screenFades: RawDemo['screenFades'] = [];
  protected lightStyles: RawDemo['lightStyles'] = [];
  protected weaponAnims: RawDemo['weaponAnims'] = [];
  protected corpses: RawDemo['corpses'] = [];
  protected pings: RawDemo['pings'] = [];
  protected lastPing: number[] = [];
  protected scoreKeys: RawDemo['scoreKeys'] = [];
  protected menuKeys: RawDemo['menuKeys'] = [];
  protected ownWeaponBits: RawDemo['ownWeaponBits'] = [];
  protected lastWeaponBits = -1;
  protected errors = 0;
  protected issues: ParseIssue[] = [];
  protected userMsgErrors = 0;
  protected missingDeltaBase = 0;
  protected svcCounts: Record<string, number> = {};
  protected trail: number[] = [];

  // entity lives
  protected prevEnt: EntFrame = EMPTY_FRAME;
  protected openLife = new Map<number, number>();   // entity number -> life id
  protected lifeIndex = new GrowU16();
  protected lifeStart = new GrowU32();
  protected lifeEnd = new GrowU32();
  protected lifeKey0 = new GrowU32();
  protected lifeKeyN = new GrowU32();
  protected lifeCustom = new GrowU8();
  protected lifeLastState: (Float64Array | null)[] = [];
  protected kFrame = new GrowU32(4096);
  /** Life of each key, in arrival order (keys of lives that move at the same time interleave). */
  protected kLife = new GrowU32(4096);
  protected kox = new GrowF32(4096); private koy = new GrowF32(4096); private koz = new GrowF32(4096);
  protected kax = new GrowF32(4096); private kay = new GrowF32(4096); private kaz = new GrowF32(4096);
  protected kModel = new GrowU16(4096); private kSeq = new GrowU16(4096);
  protected kFrameNo = new GrowF32(4096); private kFramerate = new GrowF32(4096); private kAnimtime = new GrowF32(4096);
  protected kSkin = new GrowI16(4096); private kBody = new GrowI16(4096); private kScale = new GrowF32(4096);
  protected kEffects = new GrowI32(4096);
  protected kRmode = new GrowU8(4096); private kRamt = new GrowU8(4096); private kRfx = new GrowU8(4096);
  protected kColor = new GrowU8(4096 * 3);
  protected kMovetype = new GrowU8(4096); private kOwner = new GrowU16(4096); private kAiment = new GrowU16(4096);

  constructor(bytes: Uint8Array, opts: RawOptions = {}) {
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.m = new Msg(bytes);
    this.opts = opts;
  }

  // ---------------------------------------------------------------- hooks (the demo writer's subclass)

  /** Called before each readable frame of segment si is parsed; true stops the walk. */
  protected onFrame(_si: number, _p: number, _size: number, _type: number, _time: number): boolean { return false; }

  /** Called after each server message: its id and byte range [start, end) in the file; fi = timeline frame (-1 in the signon). */
  protected onMessage(_id: number, _start: number, _end: number, _fi: number): void { /* no-op */ }

  // ---------------------------------------------------------------- frames

  protected readHeader(): void {
    const b = this.b;
    if (cstr(b, 0, 8) !== 'HLDEMO') throw new Error('Not a GoldSrc demo (no HLDEMO header)');
    if (b.length < 544) throw new Error(`The demo file is cut off (${b.length} bytes, shorter than the demo header).`);
    this.demoProtocol = this.dv.getInt32(8, true);
    this.netProtocol = this.dv.getInt32(12, true);
    this.mapName = cstr(b, 16, 260);
    this.gameDir = cstr(b, 276, 260);
    if (this.netProtocol !== 48) throw new Error(`Unsupported network protocol ${this.netProtocol} (only 48 is supported)`);
    const dirOff = this.dv.getInt32(540, true);
    let ok = false;
    if (dirOff > 544 && dirOff + 4 <= b.length) {
      const count = this.dv.getInt32(dirOff, true);
      if (count > 0 && count < 1024 && dirOff + 4 + count * 92 <= b.length) {
        ok = true;
        for (let i = 0; i < count; i++) {
          const p = dirOff + 4 + i * 92;
          const seg: Segment = {
            type: this.dv.getInt32(p, true),
            desc: cstr(b, p + 4, 64),
            offset: this.dv.getInt32(p + 84, true),
            length: this.dv.getInt32(p + 88, true),
          };
          if (seg.offset < 544 || seg.offset + seg.length > b.length || seg.length < 0) { ok = false; break; }
          this.segments.push(seg);
        }
      }
    }
    if (!ok) {
      // no usable directory (recording was cut off): walk from the end of the header
      this.cutOff = true;
      this.segments = [];
      let { end, closed } = this.walkSegmentEnd(544, b.length);
      // some signons end with two segment-end frames; the second belongs to the signon too
      while (closed && end + 9 <= b.length && b[end] === 5) end += 9;
      this.segments.push({ type: 0, desc: 'LOADING', offset: 544, length: end - 544 });
      // without the frame that ends the signon the file is cut off before the game starts
      if (closed && end < b.length) this.segments.push({ type: 1, desc: 'Playback', offset: end, length: b.length - end });
    }
  }

  /** Offset just after the frame that ends the segment starting at `start` (closed), or where frames stop making sense. */
  protected walkSegmentEnd(start: number, limit: number): { end: number; closed: boolean } {
    let p = start;
    for (;;) {
      const r = this.frameSize(p, limit);
      if (r < 0) return { end: p, closed: false };
      const type = this.b[p];
      p += r;
      if (type === 5) return { end: p, closed: true };
    }
  }

  /** Total size of the frame at p (header included), -1 when it does not fit / is not a frame. */
  protected frameSize(p: number, limit: number): number {
    if (p + 9 > limit) return -1;
    const type = this.b[p];
    const q = p + 9;
    switch (type) {
      case 0: case 1: {
        if (q + P.INFO_SIZE + P.SEQINFO_SIZE + 4 > limit) return -1;
        const len = this.dv.getInt32(q + P.INFO_SIZE + P.SEQINFO_SIZE, true);
        if (len < 0 || len > 0x40000) return -1;
        const total = 9 + P.INFO_SIZE + P.SEQINFO_SIZE + 4 + len;
        return p + total <= limit ? total : -1;
      }
      case 2: return 9;
      case 3: return p + 9 + 64 <= limit ? 9 + 64 : -1;
      case 4: return p + 9 + 32 <= limit ? 9 + 32 : -1;
      case 5: return 9;
      case 6: return p + 9 + 84 <= limit ? 9 + 84 : -1;
      case 7: return p + 9 + 8 <= limit ? 9 + 8 : -1;
      case 8: {
        if (q + 8 > limit) return -1;
        const sl = this.dv.getInt32(q + 4, true);
        if (sl < 0 || sl > 1024) return -1;
        const total = 9 + 8 + sl + 16;
        return p + total <= limit ? total : -1;
      }
      case 9: {
        if (q + 4 > limit) return -1;
        const bl = this.dv.getInt32(q, true);
        if (bl < 0 || bl > 0x100000) return -1;
        const total = 9 + 4 + bl;
        return p + total <= limit ? total : -1;
      }
      default: return -1;
    }
  }

  /**
   * Size of the frame at p, or -1. In playback the frame time must also follow the previous frame's:
   * in real demos it never goes backwards and never jumps by more than a few seconds. A time more than
   * 1 s back or MAX_TIME_JUMP ahead marks damaged data (e.g. a zero-filled block reads as frames with
   * time 0).
   */
  protected readableFrame(p: number, end: number, last: number, playback: boolean): number {
    const size = this.frameSize(p, end);
    if (size < 0 || !playback) return size;
    const t = this.dv.getFloat32(p + 1, true);
    if (!(t >= -1 && t < 1e7)) return -1;
    if (last !== -Infinity && (t < last - 1 || t > last + MAX_TIME_JUMP)) return -1;
    return size;
  }

  /**
   * Offset of the next readable frame after damaged data at p: three frames in a row (or the frames up to
   * the segment end) must read as frames that follow `last`, with frame numbers that do not go backwards
   * or jump, and not all with a zero header (time 0 and frame 0, what zero-filled data reads as).
   * -1 when there is none.
   */
  protected resync(p: number, end: number, last: number, playback: boolean): number {
    const known = this.resyncAt.get(p);
    if (known !== undefined) return known;
    let found = -1;
    const b = this.b, dv = this.dv;
    for (let q = p + 1; q + 9 <= end && found < 0; q++) {
      if (b[q] > 9) continue;
      let r = q, t = last, num = -1, ok = true, zero = true;
      for (let k = 0; k < 3 && r < end; k++) {
        const size = this.readableFrame(r, end, t, playback);
        // a segment-end frame (type 5) is only real at the end of the segment
        if (size < 0 || (b[r] === 5 && !this.endsSegment(r, end))) { ok = false; break; }
        const n = dv.getInt32(r + 5, true);
        if (dv.getInt32(r + 1, true) !== 0 || n !== 0) zero = false;
        if (playback) {
          if (n < 0 || (num >= 0 && (n < num || n - num > MAX_CHAIN_NUMBER_STEP))) { ok = false; break; }
          t = Math.max(t, dv.getFloat32(r + 1, true));
          num = n;
        }
        r += size;
      }
      if (ok && !zero) found = q;
    }
    this.resyncAt.set(p, found);
    return found;
  }

  /** The segment-end frame at p is followed by nothing but segment-end frames (some LOADING segments
   *  end with two). */
  protected endsSegment(p: number, end: number): boolean {
    for (let r = p + 9; r < end; r += 9) if (this.b[r] !== 5 || r + 9 > end) return false;
    return true;
  }

  /**
   * A frame at time `t` jumped more than SUSPECT_TIME_JUMP past `last`. False when the frame after it
   * (at `next`) follows `last` instead: then the jumped time is a damaged header, not a real gap.
   */
  protected jumpHolds(next: number, end: number, t: number, last: number): boolean {
    if (next >= end || this.readableFrame(next, end, t, true) >= 0) return true;
    return this.readableFrame(next, end, last, true) < 0;
  }

  /**
   * Calls visit(p, size, type, time) for each readable frame of segment si, skipping damaged data.
   * Playback times are kept in order (a frame up to 1 s back gets the previous time, and so does a frame
   * whose time jumps ahead while the next frame does not). visit returns true to stop. report: record
   * skipped data as issues (the parsing walk; the counting walk does not).
   */
  protected walkSegment(si: number, report: boolean, visit: (p: number, size: number, type: number, time: number) => boolean): void {
    const s = this.segments[si];
    const playback = si > 0;
    const end = s.offset + s.length;
    let p = s.offset;
    let last = -Infinity;
    while (p < end) {
      let size = this.readableFrame(p, end, last, playback);
      // With a segment directory only segment-end frames (type 5) follow a segment-end frame; one
      // earlier is a damaged frame type and would end the segment early.
      if (size >= 0 && this.b[p] === 5 && !this.cutOff && !this.endsSegment(p, end)) size = -1;
      if (size < 0) {
        const q = this.resync(p, end, last, playback);
        if (q < 0) {
          // A recording that stopped without closing the file ends inside a frame: not damage.
          const tail = this.cutOff && si === this.segments.length - 1 && end - p <= MAX_FRAME_BYTES;
          if (report && !tail) {
            this.skippedBytes += end - p;
            this.issue('frame', `unreadable demo data at byte ${p}: the last ${end - p} bytes of segment ${s.desc} were skipped`);
          }
          return;
        }
        if (report) {
          this.skippedBytes += q - p;
          this.issue('frame', `damaged demo data at byte ${p}: ${q - p} bytes skipped`);
        }
        p = q;
        size = this.readableFrame(p, end, last, playback);
      }
      const type = this.b[p];
      let time = this.dv.getFloat32(p + 1, true);
      if (playback) {
        if (time < last) time = last;
        else if (last !== -Infinity && time - last > SUSPECT_TIME_JUMP && !this.jumpHolds(p + size, end, time, last)) time = last;
        last = time;
      }
      if (visit(p, size, type, time)) return;
      p += size;
      if (type === 5) return;
    }
  }

  protected countPlaybackFrames(): number {
    let n = 0;
    for (let si = 1; si < this.segments.length; si++) {
      this.walkSegment(si, false, (_p, _size, type) => {
        if (type === 0 || type === 1) n++;
        return false;
      });
    }
    return n;
  }

  run(): RawDemo {
    this.readHeader();
    const maxFrames = this.opts.maxFrames ?? Infinity;
    this.N = Math.min(this.countPlaybackFrames(), maxFrames);
    if (this.N === 0) {
      throw new Error(this.cutOff ? 'The demo file is cut off before the game starts.' : 'The demo has no game frames to play.');
    }
    this.allocFrameArrays(this.N);
    const totalBytes = this.b.length;
    let lastProgress = -1;

    for (let si = 0; si < this.segments.length; si++) {
      this.inPlayback = si > 0;
      if (this.stopped) break;
      this.walkSegment(si, true, (p, size, type, time) => {
        if (this.inPlayback && this.frameIndex + 1 >= maxFrames) return true;
        if (this.onFrame(si, p, size, type, time)) { this.stopped = true; return true; }
        this.frameTimeNow = time;
        const q = p + 9;
        switch (type) {
          case 0: case 1:
            this.netFrame(q, time);
            break;
          case 3: this.ownCommand(q, time); break;   // console command
          case 4: {
            // The recorder's own view as his game drew it: playback takes the zoom from here, and
            // it can end later than the server's (the AWP stays zoomed until its own frame says so).
            const fov = this.dv.getFloat32(q + 28, true);
            if (fov > 0 && fov < 180) {
              this.lastOwnFov = fov;
              this.ownFovSeen = true;
              if (this.frameIndex >= 0 && this.frameIndex < this.N) this.pov.fov[this.frameIndex] = fov;
            }
            break;
          }
          case 6: this.ownEvent(q, time); break;
          case 7: this.weaponAnims.push({ time, sequence: this.dv.getInt32(q, true), body: this.dv.getInt32(q + 4, true) }); break;
          case 8: this.ownSound(q, time); break;
          default: break;
        }
        if (this.opts.onProgress) {
          const f = Math.floor(((p + size) / totalBytes) * 200);
          if (f !== lastProgress) { lastProgress = f; this.opts.onProgress(Math.min(1, (p + size) / totalBytes)); }
        }
        return false;
      });
    }
    // frames counted but not reached (broken tail): repeat the last state
    const reached = this.frameIndex + 1;
    if (reached < this.N) {
      this.N = reached;
      this.trimFrameArrays(reached);
    }
    this.closeAllLives(this.N);
    return this.result();
  }

  protected allocFrameArrays(n: number): void {
    this.frameTime = new Float64Array(n);
    this.serverTimes = new Float64Array(n);
    this.pov = {
      ox: f32Arr(n), oy: f32Arr(n), oz: f32Arr(n), pitch: f32Arr(n), yaw: f32Arr(n), roll: f32Arr(n),
      punchP: f32Arr(n), punchY: f32Arr(n), punchR: f32Arr(n),
      viewEnt: new Uint16Array(n), viewModel: new Uint16Array(n), fov: f32Arr(n),
      obsMode: new Uint8Array(n), obsTarget: new Uint8Array(n), health: new Int16Array(n),
      flags: new Uint8Array(n), buttons: new Uint16Array(n),
      sx: f32Arr(n), sy: f32Arr(n), sz: f32Arr(n), cdx: f32Arr(n), cdy: f32Arr(n), cdz: f32Arr(n), viewHeight: f32Arr(n),
    };
  }

  protected trimFrameArrays(n: number): void {
    this.frameTime = this.frameTime.slice(0, n);
    this.serverTimes = this.serverTimes.slice(0, n);
    const pv = this.pov as unknown as Record<string, Float32Array>;
    for (const k of Object.keys(pv)) pv[k] = pv[k].slice(0, n) as Float32Array;
    for (const t of this.tracks) {
      if (!t) continue;
      const tr = t as unknown as Record<string, Uint8Array | number>;
      for (const k of Object.keys(tr)) {
        const v = tr[k];
        if (typeof v === 'number') continue;
        const per = k === 'blend' ? 2 : k === 'ctrl' ? 4 : 1;
        tr[k] = v.slice(0, n * per);
      }
    }
  }

  protected allocTrack(slot: number): TrackRaw {
    const n = this.N;
    const t: TrackRaw = {
      slot,
      present: new Uint8Array(n),
      ox: f32Arr(n), oy: f32Arr(n), oz: f32Arr(n), pitch: f32Arr(n), yaw: f32Arr(n), roll: f32Arr(n),
      seq: new Uint16Array(n), gait: new Uint16Array(n),
      frame: f32Arr(n), framerate: f32Arr(n), animtime: f32Arr(n),
      blend: new Uint8Array(n * 2), ctrl: new Uint8Array(n * 4),
      model: new Uint16Array(n), wmodel: new Uint16Array(n), effects: new Int32Array(n),
      rmode: new Uint8Array(n), ramt: new Uint8Array(n), rfx: new Uint8Array(n),
      skin: new Int16Array(n), body: new Int16Array(n), flags: new Uint8Array(n),
    };
    this.tracks[slot] = t;
    return t;
  }

  // ---------------------------------------------------------------- network frame

  protected netFrame(q: number, time: number): void {
    const dv = this.dv;
    const seqOff = q + P.INFO_SIZE;
    this.incomingSeq = dv.getInt32(seqOff, true);
    const len = dv.getInt32(seqOff + P.SEQINFO_SIZE, true);
    const msgStart = seqOff + P.SEQINFO_SIZE + 4;
    let fi = -1;
    if (this.inPlayback) {
      if (this.frameIndex + 1 >= this.N) return;
      fi = ++this.frameIndex;
      this.frameTime[fi] = time;
      const pv = this.pov;
      pv.ox[fi] = dv.getFloat32(q + P.RP_VIEWORG, true);
      pv.oy[fi] = dv.getFloat32(q + P.RP_VIEWORG + 4, true);
      pv.oz[fi] = dv.getFloat32(q + P.RP_VIEWORG + 8, true);
      pv.pitch[fi] = dv.getFloat32(q + P.RP_VIEWANGLES, true);
      pv.yaw[fi] = dv.getFloat32(q + P.RP_VIEWANGLES + 4, true);
      pv.roll[fi] = dv.getFloat32(q + P.RP_VIEWANGLES + 8, true);
      pv.punchP[fi] = dv.getFloat32(q + P.RP_PUNCH, true);
      pv.punchY[fi] = dv.getFloat32(q + P.RP_PUNCH + 4, true);
      pv.punchR[fi] = dv.getFloat32(q + P.RP_PUNCH + 8, true);
      pv.viewEnt[fi] = dv.getInt32(q + P.RP_VIEWENTITY, true);
      pv.viewModel[fi] = dv.getInt32(q + P.INFO_VIEWMODEL, true);
      pv.flags[fi] = (dv.getInt32(q + P.RP_SPECTATOR, true) ? 1 : 0) | (dv.getInt32(q + P.RP_ONGROUND, true) ? 2 : 0)
        | (dv.getInt32(q + P.RP_INTERMISSION, true) ? 4 : 0) | (dv.getInt32(q + P.RP_PAUSED, true) ? 8 : 0);
      pv.buttons[fi] = dv.getUint16(q + P.UCMD_BUTTONS, true);
      pv.sx[fi] = dv.getFloat32(q + P.RP_SIMORG, true);
      pv.sy[fi] = dv.getFloat32(q + P.RP_SIMORG + 4, true);
      pv.sz[fi] = dv.getFloat32(q + P.RP_SIMORG + 8, true);
      pv.viewHeight[fi] = dv.getFloat32(q + P.RP_VIEWHEIGHT + 8, true);
      const playernum = dv.getInt32(q + P.RP_PLAYERNUM, true);
      if (!this.recorderSlot && playernum >= 0 && playernum < 64) this.recorderSlot = playernum + 1;
    }
    this.parseMessage(msgStart, msgStart + len, time, fi);
    if (fi >= 0) this.endFrame(fi);
  }

  protected issue(svc: string, message: string): void {
    this.errors++;
    if (this.issues.length < 200) {
      this.issues.push({
        frame: this.frameIndex, time: this.frameTimeNow, svc, message,
        trail: this.trail.map((x) => (x >= 64 ? (this.userMsgs[x]?.name ?? `um${x}`) : P.SVC_NAMES[x] ?? String(x))).join(' '),
      });
    }
  }

  protected parseMessage(start: number, end: number, time: number, fi: number): void {
    const m = this.m;
    m.setRange(start, end);
    this.trail.length = 0;
    let id = -1;
    try {
      while (m.pos < end) {
        const at = m.pos;
        id = m.u8();
        this.trail.push(id);
        if (id >= 64) { this.userMessage(id, time); this.onMessage(id, at, m.pos, fi); continue; }
        const name = P.SVC_NAMES[id];
        this.svcCounts[name ?? id] = (this.svcCounts[name ?? id] ?? 0) + 1;
        switch (id) {
          case 1: break;
          case 2: m.str(); break;
          case 3: this.svcEvent(time); break;
          case 4: m.i32(); break;
          case 5: m.i16(); break;
          case 6: this.svcSound(time); break;
          case 7: this.serverTime = m.f32(); if (fi >= 0) this.serverTimes[fi] = this.serverTime; break;
          case 8: m.str(); break;
          case 9: { const text = m.str(); if (this.inPlayback) this.serverCommand(text, time); break; }
          case 10: m.skip(6); break;
          case 11: this.svcServerInfo(); break;
          case 12: { const style = m.u8(); this.lightStyles.push({ time, style, pattern: m.str() }); break; }
          case 13: this.svcUserInfo(time); break;
          case 14: this.svcDeltaDescription(); break;
          case 15: this.svcClientData(fi); break;
          case 16: m.i16(); break;
          case 17: this.svcPings(); break;
          case 18: m.skip(11); break;
          case 20: this.svcSpawnStatic(); break;
          case 21: this.svcEventReliable(time); break;
          case 22: this.svcSpawnBaseline(); break;
          case 23: this.svcTempEntity(time); break;
          case 24: m.u8(); break;
          case 25: m.u8(); break;
          case 26: m.str(); break;
          case 27: case 28: case 30: case 42: break;
          case 29: this.svcSpawnStaticSound(time); break;
          case 31: m.str(); break;
          case 32: m.skip(2); break;
          case 33: { m.str(); const n = m.u8(); for (let i = 0; i < n; i++) m.str(); break; }
          case 34: m.str(); break;
          case 35: { const seq = m.u8(); const body = m.u8(); this.weaponAnims.push({ time, sequence: seq, body }); break; }
          case 36: m.u8(); m.str(); break;
          case 37: m.i16(); break;
          case 38: m.i16(); break;
          case 39: { const idx = m.u8(); const size = m.u8(); const nm = cstr(this.b, m.pos, 16); m.skip(16); this.userMsgs[idx] = { name: nm, size }; break; }
          case 40: this.svcPacketEntities(false); break;
          case 41: this.svcPacketEntities(true); break;
          case 43: this.svcResourceList(); break;
          case 44: this.svcNewMoveVars(); break;
          case 45: m.skip(8); break;
          case 46: { // customization: a player's spray logo, named by the MD5 of its file
            const who = m.u8(); const kind = m.u8(); m.str(); m.i16(); m.i32(); const fl = m.u8();
            if (fl & 4) {
              let md5 = '';
              for (let k = 0; k < 16; k++) md5 += this.b[m.pos + k].toString(16).padStart(2, '0');
              m.skip(16);
              if (kind === P.RT_DECAL) this.effects.push({ time: Math.max(0, time), type: 'other', origin: [0, 0, 0], slot: who + 1, data: { te: 'logo', md5 } });
            }
            break;
          }
          case 47: m.skip(2); break;
          case 48: m.skip(4); break;
          case 49: m.str(); break;
          case 50: this.svcHltv(); break;
          case 51: { const n = m.u8(); m.skip(n); break; }
          case 52: m.str(); m.u8(); break;
          case 53: { m.u8(); const n = m.u16(); m.skip(n); break; }
          case 54: m.str(); m.u8(); break;
          case 55: m.f32(); break;
          case 56: { const url = m.str(); if (url) this.downloadUrl = url; break; } // resourcelocation: sv_downloadurl
          case 57: m.str(); break;
          case 58: m.i32(); m.str(); break;
          default:
            throw new MsgError(`unknown server message ${id}`);
        }
        this.onMessage(id, at, m.pos, fi);
      }
    } catch (e) {
      if (e instanceof MsgError) {
        const name = id >= 64 ? (this.userMsgs[id]?.name ?? `usermsg ${id}`) : (P.SVC_NAMES[id] ?? String(id));
        this.issue(name, e.message);
      } else {
        throw e;
      }
    }
  }

  // ---------------------------------------------------------------- simple messages

  protected svcServerInfo(): void {
    const m = this.m;
    m.i32(); // protocol
    m.i32(); // spawn count
    m.i32(); // map crc
    m.skip(16);
    this.maxClients = m.u8();
    const playernum = m.u8();
    m.u8(); // deathmatch
    m.str(); // game dir
    this.serverName = m.str();
    this.mapFile = m.str();
    m.str(); // map cycle
    m.u8();
    this.recorderSlot = playernum + 1;
  }

  protected svcUserInfo(time: number): void {
    const m = this.m;
    const slot = m.u8() + 1;
    const userId = m.i32();
    const s = m.str();
    m.skip(16);
    const info: Record<string, string> = {};
    const parts = s.split('\\');
    for (let i = 1; i + 1 < parts.length; i += 2) info[parts[i]] = parts[i + 1];
    this.msgs.push({ t: this.inPlayback ? time : -Infinity, k: 'userinfo', slot, userId, info });
  }

  protected svcDeltaDescription(): void {
    const d = readDeltaDescription(this.m);
    this.descs.set(d.name, d);
    switch (d.name) {
      case 'entity_state_t': this.dEntity = d; this.efEnt = new EntFieldMap(d); break;
      case 'entity_state_player_t': this.dPlayer = d; this.pf = new PlayerFieldMap(d); break;
      case 'custom_entity_state_t': this.dCustom = d; this.efCustom = new EntFieldMap(d); break;
      case 'clientdata_t': this.dClient = d; this.cf = new ClientFieldMap(d); this.clientData = null; break;
      case 'weapon_data_t': this.dWeapon = d; this.weaponScratch = d.record(); break;
      case 'event_t': this.dEvent = d; this.evf = new EventFieldMap(d); this.eventScratch = d.record(); break;
    }
  }

  protected svcNewMoveVars(): void {
    const m = this.m;
    m.skip(16 * 4);
    m.u8();
    m.skip(2 * 4);   // rollangle, rollspeed
    const color: [number, number, number] = [m.f32(), m.f32(), m.f32()];
    const vec: [number, number, number] = [m.f32(), m.f32(), m.f32()];
    this.skyName = m.str();
    // What the server's light_environment really set: the map's own keys can disagree (de_tuscan
    // has "pitch -60" before "angles 0 81 0", and the later key wins, so its sun is flat).
    if ([...color, ...vec].every(Number.isFinite)) this.sky = { color, vec };
  }

  /** svc_pings: per player a 5 bit index (slot - 1), 12 bits of latency in milliseconds, 7 bits of loss. */
  protected svcPings(): void {
    const m = this.m;
    m.startBits();
    while (m.bit1()) {
      const slot = m.bits(5) + 1;
      const ping = m.bits(12);
      m.bits(7);
      if (this.lastPing[slot] !== ping) {
        this.lastPing[slot] = ping;
        this.pings.push([this.inPlayback ? this.frameTimeNow : -Infinity, slot, ping]);
      }
    }
    m.endBits();
  }

  /** A command frame of the demo (what the recorder's keys ran): the scoreboard key and the keys
   *  of the weapon menu are kept. */
  protected ownCommand(q: number, time: number): void {
    if (!this.inPlayback) return;
    const b = this.b;
    let key = '';
    for (let i = q; i < q + 16 && b[i] > 0x20; i++) key += String.fromCharCode(b[i]);
    if (MENU_KEYS.test(key)) this.menuKeys.push({ time, command: key.toLowerCase() });
    // "+showscores" / "-showscores", possibly with the key number the game adds after a space
    const sign = b[q];
    if (sign !== 0x2b && sign !== 0x2d) return;
    const word = 'showscores';
    for (let i = 0; i < word.length; i++) if (b[q + 1 + i] !== word.charCodeAt(i)) return;
    const end = b[q + 1 + word.length];
    if (end !== 0 && end !== 0x20) return;
    this.scoreKeys.push({ time, down: sign === 0x2b });
  }

/** Commands the server runs in the recorder's game (svc_stufftext). The ones that play a sound are
   *  kept: spk / speak (a sentence, or a file given as its only word) and play (one file or more). */
  protected serverCommand(text: string, time: number): void {
    for (const line of text.split(/[;\n]/)) {
      const words: string[] = [];
      for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) words.push(m[1] ?? m[2]);
      const cmd = (words[0] ?? '').toLowerCase();
      if ((cmd === 'spk' || cmd === 'speak') && words[1]) {
        this.msgs.push({ t: time, k: 'cmdsound', command: 'spk', sound: words.slice(1).join(' ') });
      } else if (cmd === 'play') {
        for (const w of words.slice(1)) if (w) this.msgs.push({ t: time, k: 'cmdsound', command: 'play', sound: w });
      }
    }
  }

  protected svcSpawnStatic(): void {
    const m = this.m;
    m.i16(); m.u8(); m.u8(); m.i16(); m.u8();
    m.skip(9);
    const rm = m.u8();
    if (rm) m.skip(5);
  }

  protected svcHltv(): void {
    const m = this.m;
    const mode = m.u8();
    // HLTV_ACTIVE = 0 (no data), HLTV_STATUS = 1, HLTV_LISTEN = 2
    if (mode === 0) this.hltv = true;
    if (mode === 1) { m.i32(); m.i16(); m.i16(); m.i32(); m.i32(); m.i32(); }
    else if (mode !== 0 && mode !== 2) throw new MsgError(`hltv mode ${mode}`);
  }

  protected svcResourceList(): void {
    const m = this.m;
    m.startBits();
    const count = m.bits(12);
    for (let i = 0; i < count; i++) {
      const type = m.bits(4);
      const name = m.bitString();
      const index = m.bits(12);
      const size = m.bits(24);
      const flags = m.bits(3);
      if (flags & 4) for (let k = 0; k < 16; k++) m.bits(8);
      if (m.bit1()) for (let k = 0; k < 32; k++) m.bits(8);
      const n = name.toLowerCase().replace(/\\/g, '/');
      if (name) this.resourceFiles.push({ type, name: name.replace(/\\/g, '/'), size });
      switch (type) {
        case P.RT_SOUND: this.sounds[index] = n; break;
        case P.RT_MODEL: this.models[index] = n; break;
        case P.RT_EVENTSCRIPT: this.events[index] = n; break;
        case P.RT_DECAL: this.decals[index] = n; break;
        case P.RT_SKIN: break;
        default: break;
      }
    }
    if (m.bit1()) {
      while (m.bit1()) {
        if (m.bit1()) m.bits(5);
        else m.bits(10);
      }
    }
    m.endBits();
  }

  // ---------------------------------------------------------------- user messages

  protected userMessage(id: number, time: number): void {
    const m = this.m;
    const um = this.userMsgs[id];
    if (!um) throw new MsgError(`unregistered user message ${id}`);
    this.svcCounts[um.name] = (this.svcCounts[um.name] ?? 0) + 1;
    const len = um.size === 255 ? m.u8() : um.size;
    const start = m.pos;
    const end = start + len;
    if (end > m.end) throw new MsgError(`user message ${um.name} (${len} bytes) runs past the packet end`);
    const saveEnd = m.end;
    m.end = end;
    try {
      this.decodeUserMessage(um.name, time, len);
    } catch (e) {
      if (!(e instanceof MsgError)) throw e;
      this.userMsgErrors++;
      if (this.issues.length < 200) this.issues.push({ frame: this.frameIndex, time, svc: um.name, message: `user message: ${e.message}`, trail: '' });
    }
    m.end = saveEnd;
    m.pos = end;
  }

  protected decodeUserMessage(name: string, t: number, len: number): void {
    const m = this.m;
    const msgs = this.msgs;
    if (!this.inPlayback) t = -Infinity;
    switch (name) {
      case 'DeathMsg': {
        const killer = m.u8(), victim = m.u8(), hs = m.u8();
        const weapon = m.left() > 0 ? m.str() : '';
        msgs.push({ t, k: 'death', killer, victim, hs: hs !== 0, weapon });
        break;
      }
      case 'TeamInfo': msgs.push({ t, k: 'teaminfo', slot: m.u8(), team: m.str() }); break;
      case 'ScoreInfo': {
        const slot = m.u8(), frags = m.i16(), deaths = m.i16();
        m.i16();
        const team = m.i16();
        msgs.push({ t, k: 'scoreinfo', slot, frags, deaths, team });
        break;
      }
      case 'ScoreAttrib': msgs.push({ t, k: 'scoreattrib', slot: m.u8(), flags: m.u8() }); break;
      case 'TeamScore': {
        const team = m.str();
        const score = m.i16();
        msgs.push({ t, k: 'teamscore', team, score });
        break;
      }
      case 'ResetHUD': msgs.push({ t, k: 'resethud' }); break;
      case 'RoundTime': msgs.push({ t, k: 'roundtime', seconds: m.i16() }); break;
      case 'TextMsg': {
        const dest = m.u8();
        const text: string[] = [];
        while (m.left() > 0 && text.length < 5) text.push(m.str());
        msgs.push({ t, k: 'textmsg', dest, text });
        break;
      }
      case 'ShowMenu': {
        // a text menu: which number keys it takes and for how long (0 or less = until answered)
        const slots = m.u16();
        const seconds = m.i8();
        msgs.push({ t, k: 'showmenu', slots, seconds });
        break;
      }
      case 'SendAudio': {
        const sender = m.u8();
        const code = m.str();
        // the pitch came with a later version of the game; older servers end the message at the text
        const pitch = m.left() >= 2 ? m.i16() : 100;
        msgs.push({ t, k: 'sendaudio', sender, code, pitch: pitch > 0 ? pitch : 100 });
        break;
      }
      case 'SayText': {
        const sender = m.u8();
        const parts: string[] = [];
        while (m.left() > 0) parts.push(m.str());
        this.chat.push({ time: t, slot: sender, ...sayText(parts) });
        break;
      }
      case 'ServerName': {
        // the last one of the signon, else the first one after it
        const name = m.str().trim();
        if (name && (!this.inPlayback || !this.serverNameMsg)) this.serverNameMsg = name;
        if (name) msgs.push({ t, k: 'servername', name });
        break;
      }
      case 'Health': this.hud.health.push([t, m.u8()]); break;
      case 'Battery': this.hud.armor.push([t, m.i16()]); break;
      case 'ArmorType': this.hud.armorType.push([t, m.u8()]); break;
      case 'Money': {
        const money = m.i32();
        this.hud.money.push([t, money]);
        msgs.push({ t, k: 'money', money, showDelta: m.left() > 0 && m.u8() !== 0 });
        break;
      }
      case 'ShowTimer': msgs.push({ t, k: 'showtimer' }); break;
      case 'StatusText': {
        const line = m.u8();
        msgs.push({ t, k: 'statustext', line, text: m.left() > 0 ? m.str() : '' });
        break;
      }
      case 'StatusValue': {
        const index = m.u8();
        msgs.push({ t, k: 'statusvalue', index, value: m.left() >= 2 ? m.i16() : 0 });
        break;
      }
      case 'AmmoPickup': {
        const id = m.u8();
        msgs.push({ t, k: 'pickup', kind: 'ammo', id, count: Math.abs(m.left() > 0 ? m.u8() : 0), name: '' });
        break;
      }
      case 'WeapPickup': msgs.push({ t, k: 'pickup', kind: 'weapon', id: m.u8(), count: 0, name: '' }); break;
      case 'ItemPickup': msgs.push({ t, k: 'pickup', kind: 'item', id: 0, count: 0, name: m.str() }); break;
      case 'CurWeapon': {
        const state = m.u8(), wid = m.i8(), clip = m.i8();
        // Weapon number 0 names no weapon: the game leaves what it shows as it is (MsgFunc_CurWeapon
        // returns at once). One pug server sends such a message after every real one.
        if (state && wid !== 0) this.hud.curWeapon.push([t, wid, clip]);
        break;
      }
      case 'AmmoX': this.hud.ammo.push([t, m.u8(), m.u8()]); break;
      case 'WeaponList': {
        const nm = m.str();
        const ammo1 = m.i8(), max1 = m.u8(), ammo2 = m.i8(), max2 = m.u8(), slot = m.u8(), pos = m.u8(), id = m.u8(), flags = m.u8();
        const wl = this.hud.weaponList;
        const existing = wl.findIndex((w) => w.id === id);
        const entry = { name: nm, ammo1, max1, ammo2, max2, slot, pos, id, flags };
        if (existing >= 0) wl[existing] = entry; else wl.push(entry);
        break;
      }
      case 'SetFOV': this.hud.fov.push([t, m.u8()]); break;
      case 'ScreenFade': {
        const duration = m.u16(), hold = m.u16(), flags = m.u16();
        const color: [number, number, number, number] = [m.u8(), m.u8(), m.u8(), m.u8()];
        this.screenFades.push({ time: t, duration: duration / 4096, hold: hold / 4096, flags, color });
        break;
      }
      case 'BombDrop': {
        const o: [number, number, number] = [m.coord(), m.coord(), m.coord()];
        msgs.push({ t, k: 'bombdrop', origin: o, planted: m.u8() });
        break;
      }
      case 'BombPickup': msgs.push({ t, k: 'bombpickup' }); break;
      case 'BarTime': msgs.push({ t, k: 'bartime', seconds: m.i16() }); break;
      case 'BarTime2': {
        const seconds = m.i16();
        msgs.push({ t, k: 'bartime', seconds, start: m.i16() });
        break;
      }
      // armor lost, health lost, damage type bits, where it came from
      case 'Damage': {
        const armor = m.u8(), taken = m.u8();
        m.i32();
        msgs.push({ t, k: 'damage', armor, taken, from: [m.coord(), m.coord(), m.coord()] });
        break;
      }
      // name of the string, a flag, the number of arguments, the arguments
      case 'HudTextArgs': {
        const token = m.str();
        m.u8();
        const n = m.left() > 0 ? Math.min(4, m.u8()) : 0;
        const args: string[] = [];
        for (let i = 0; i < n && m.left() > 0; i++) args.push(m.str());
        msgs.push({ t, k: 'hint', token, args });
        break;
      }
      case 'StatusIcon': {
        const status = m.u8();
        const nm = m.str();
        // an icon switched on comes with its colour
        const rgb = status !== 0 && m.left() >= 3 ? (m.u8() << 16) | (m.u8() << 8) | m.u8() : undefined;
        this.hud.icons.push(rgb === undefined ? [t, nm, status] : [t, nm, status, rgb]);
        break;
      }
      case 'SpecHealth': msgs.push({ t, k: 'spechealth', health: m.u8() }); break;
      // Sent by ReGameDLL servers: health / money of every player, -1 when the server hides it from
      // the recorder (in client demos usually the enemies). Hidden is kept as NaN (unknown).
      case 'HealthInfo': {
        if (len < 5) break;
        const slot = m.u8(), health = m.i32();
        if (slot >= 1 && slot <= 64) msgs.push({ t, k: 'playerhealth', slot, health: health < 0 ? NaN : Math.min(health, 255) });
        break;
      }
      case 'Account': {
        if (len < 5) break;
        const slot = m.u8(), money = m.i32();
        if (slot >= 1 && slot <= 64) msgs.push({ t, k: 'playermoney', slot, money: money < 0 ? NaN : money });
        break;
      }
      // The game's own HLTV message (MSG_SPEC, HLTV proxies only): slot and value. With the top bit
      // (DRC_FLAG_FACEPLAYER) the value is health: a player's after damage, or 100 for slot 0 when the
      // round restarts. Without it the value is a field of view (90, 40 / 10 / 15 / 55 when zoomed;
      // slot 0: back to the default).
      case 'HLTV': {
        if (len < 2) break;
        const slot = m.u8(), v = m.u8();
        if (!(v & 0x80)) {
          if (slot <= 64) msgs.push({ t, k: 'hltvfov', slot, fov: v });
          break;
        }
        if (slot === 0) msgs.push({ t, k: 'roundreset' });
        else if (slot <= 64) msgs.push({ t, k: 'playerhealth', slot, health: v & 0x7f, hltv: true });
        break;
      }
      case 'SpecHealth2': msgs.push({ t, k: 'spechealth2', health: m.u8(), slot: m.u8() }); break;
      case 'Radar': {
        const slot = m.u8();
        msgs.push({ t, k: 'radar', slot, origin: [m.coord(), m.coord(), m.coord()] });
        break;
      }
      case 'Spectator': msgs.push({ t, k: 'spectator', slot: m.u8(), on: m.u8() }); break;
      case 'ClCorpse': {
        const model = m.str();
        const o: [number, number, number] = [m.i32() / 128, m.i32() / 128, m.i32() / 128];
        const a: [number, number, number] = [m.coord(), m.coord(), m.coord()];
        m.i32(); // delay
        const sequence = m.u8();
        const body = m.u8();   // the dead player's body value: 1 = bomb pack or defuse kit on his back
        const team = m.u8();
        const slot = m.u8();
        this.corpses.push({ time: t, model, origin: o, angles: a, sequence, body, team, slot });
        break;
      }
      case 'Brass': {
        // A shell thrown later than the shot (bolt action, pump): TE type, origin, an unused vector,
        // velocity, yaw, model, bounce sound, life in tenths of a second, player.
        m.u8();
        const o: [number, number, number] = [m.coord(), m.coord(), m.coord()];
        m.skip(6);
        const v = [m.coord(), m.coord(), m.coord()];
        const yaw = (m.u8() * 360) / 256;
        const model = this.models[m.i16()] ?? '';
        const sound = m.u8();
        const life = m.u8() / 10;
        const slot = m.left() > 0 ? m.u8() : 0;
        if (this.inPlayback) this.effects.push({ time: t, type: 'other', origin: o, slot, data: { te: 'brass', vx: v[0], vy: v[1], vz: v[2], yaw, model, life, sound } });
        break;
      }
      default:
        void len;
        break;
    }
  }

  // ---------------------------------------------------------------- client data

  protected svcClientData(fi: number): void {
    const m = this.m;
    // The server writes only the message id for an HLTV proxy (SV_WriteClientdataToMessage returns
    // early for proxies), so in HLTV demos svc_clientdata has no body.
    if (this.hltv) return;
    m.startBits();
    let from: Float64Array | null = null;
    let fromW: (Float64Array | null)[] | null = null;
    if (m.bit1()) {
      const ds = m.bits(8);
      from = this.cdRing[ds & 255];
      fromW = this.wRing[ds & 255];
      if (!from) this.missingDeltaBase++;
    }
    const d = this.dClient;
    if (!d) throw new MsgError('clientdata before its delta description');
    const rec = d.record();
    d.decode(m, from, rec, this.serverTime);
    // weapon data deltas from the same frame's weapons (slots not sent keep their values)
    const weapons: (Float64Array | null)[] = fromW ? fromW.slice() : new Array(64).fill(null);
    while (m.bit1()) {
      const idx = m.bits(6);
      if (!this.dWeapon) throw new MsgError('weapon data before its delta description');
      const w = this.dWeapon.record();
      this.dWeapon.decode(m, weapons[idx], w, this.serverTime);
      weapons[idx] = w;
    }
    m.endBits();
    this.clientData = rec;
    this.cdRing[this.incomingSeq & 255] = rec;
    this.wRing[this.incomingSeq & 255] = weapons;
    if (fi >= 0 && this.cf) {
      const cf = this.cf;
      const pv = this.pov;
      pv.obsMode[fi] = rec[cf.iuser1];
      pv.obsTarget[fi] = rec[cf.iuser2];
      pv.health[fi] = rec[cf.health];
      pv.cdx[fi] = rec[cf.ox]; pv.cdy[fi] = rec[cf.oy]; pv.cdz[fi] = rec[cf.oz];
      const fov = rec[cf.fov];
      pv.fov[fi] = fov > 0 && !this.ownFovSeen ? fov : this.lastOwnFov;
      if (cf.weapons >= 0) {
        const bits = rec[cf.weapons] >>> 0;
        if (bits !== this.lastWeaponBits) { this.lastWeaponBits = bits; this.ownWeaponBits.push([this.frameTimeNow, bits]); }
      }
    }
  }

  // ---------------------------------------------------------------- entities

  protected svcSpawnBaseline(): void {
    const m = this.m;
    m.startBits();
    const maxc = this.maxClients;
    for (;;) {
      if (m.peekBits(16) === 0xffff) { m.bits(16); break; }
      const num = m.bits(11);
      const type = m.bits(2);
      let d: DeltaDesc | null;
      let kind: number;
      if (!(type & 1)) { d = this.dCustom; kind = 2; }
      else if (num >= 1 && num <= maxc) { d = this.dPlayer; kind = 1; }
      else { d = this.dEntity; kind = 0; }
      if (!d) throw new MsgError('baseline before delta descriptions');
      const rec = d.record();
      d.decode(m, null, rec, this.serverTime);
      this.baselines[num] = rec;
      this.baselineKinds[num] = kind;
    }
    const nInst = m.bits(6);
    this.instanced = [];
    for (let i = 0; i < nInst; i++) {
      if (!this.dEntity) throw new MsgError('instanced baseline before delta descriptions');
      const rec = this.dEntity.record();
      this.dEntity.decode(m, null, rec, this.serverTime);
      this.instanced.push(rec);
    }
    m.endBits();
  }

  protected descFor(num: number, custom: number): { d: DeltaDesc; kind: number } {
    let d: DeltaDesc | null;
    let kind: number;
    if (num >= 1 && num <= this.maxClients) { d = this.dPlayer; kind = 1; }
    else if (custom) { d = this.dCustom; kind = 2; }
    else { d = this.dEntity; kind = 0; }
    if (!d) throw new MsgError('packet entities before delta descriptions');
    return { d, kind };
  }

  protected svcPacketEntities(isDelta: boolean): void {
    const m = this.m;
    m.u16(); // entity count (informational)
    let base: EntFrame = EMPTY_FRAME;
    if (isDelta) {
      const ds = m.u8();
      const f = this.ring[ds];
      if (f && (f.seq & 255) === ds) base = f;
      else this.missingDeltaBase++;
    }
    m.startBits();
    const nums: number[] = [];
    const states: Float64Array[] = [];
    const kinds: number[] = [];
    const hasInstanced = this.instanced.length > 0;
    const st = this.serverTime;
    let num = 0;
    let oi = 0;
    const bn = base.nums, bs = base.states, bk = base.kinds, bcount = bn.length;
    for (;;) {
      if (m.peekBits(16) === 0) { m.bits(16); break; }
      let remove = 0;
      if (isDelta) {
        remove = m.bit1();
        if (m.bit1()) num = m.bits(11);
        else num += m.bits(6);
      } else {
        if (m.bit1()) num++;
        else if (m.bit1()) num = m.bits(11);
        else num += m.bits(6);
      }
      // carry over unchanged entities below this number
      while (oi < bcount && bn[oi] < num) { nums.push(bn[oi]); states.push(bs[oi]); kinds.push(bk[oi]); oi++; }
      let old: Float64Array | null = null;
      let oldKind = -1;
      if (oi < bcount && bn[oi] === num) { old = bs[oi]; oldKind = bk[oi]; oi++; }
      if (remove) continue;
      const custom = m.bit1();
      let newbl = -1;
      if (hasInstanced && m.bit1()) newbl = m.bits(6);
      let offset = 0;
      if (!isDelta && newbl < 0 && m.bit1()) offset = m.bits(6);
      const { d, kind } = this.descFor(num, custom);
      let from: Float64Array | null;
      if (old && oldKind === kind) from = old;
      else if (newbl >= 0) from = this.instanced[newbl] ?? null;
      else if (offset) {
        const j = nums.length - offset;
        from = j >= 0 && kinds[j] === kind ? states[j] : null;
      } else {
        from = this.baselineKinds[num] === kind ? this.baselines[num] ?? null : null;
      }
      if (from && from.length !== d.size) from = null;
      const rec = d.record();
      d.decode(m, from, rec, st);
      nums.push(num); states.push(rec); kinds.push(kind);
    }
    while (oi < bcount) { nums.push(bn[oi]); states.push(bs[oi]); kinds.push(bk[oi]); oi++; }
    m.endBits();
    const frame: EntFrame = { seq: this.incomingSeq, nums, states, kinds };
    this.ring[this.incomingSeq & 255] = frame;
    this.cur = frame;
  }

  // ---------------------------------------------------------------- end of a timeline frame

  protected endFrame(fi: number): void {
    const cur = this.cur;
    const maxc = this.maxClients;
    const pf = this.pf;
    // players
    if (pf) {
      const nums = cur.nums;
      let i = 0;
      const n = nums.length;
      while (i < n && nums[i] < 1) i++;
      for (; i < n && nums[i] <= maxc; i++) {
        const slot = nums[i];
        if (cur.kinds[i] !== 1) continue;
        const s = cur.states[i];
        const t = this.tracks[slot] ?? this.allocTrack(slot);
        t.present[fi] = 1;
        t.ox[fi] = s[pf.ox]; t.oy[fi] = s[pf.oy]; t.oz[fi] = s[pf.oz];
        t.pitch[fi] = s[pf.ax]; t.yaw[fi] = s[pf.ay]; t.roll[fi] = s[pf.az];
        t.seq[fi] = s[pf.seq]; t.gait[fi] = s[pf.gait];
        t.frame[fi] = s[pf.frame]; t.framerate[fi] = s[pf.framerate]; t.animtime[fi] = s[pf.animtime];
        t.blend[fi * 2] = s[pf.b0]; t.blend[fi * 2 + 1] = s[pf.b1];
        t.ctrl[fi * 4] = s[pf.c0]; t.ctrl[fi * 4 + 1] = s[pf.c1]; t.ctrl[fi * 4 + 2] = s[pf.c2]; t.ctrl[fi * 4 + 3] = s[pf.c3];
        t.model[fi] = s[pf.model]; t.wmodel[fi] = s[pf.wmodel]; t.effects[fi] = s[pf.effects];
        t.rmode[fi] = s[pf.rmode]; t.ramt[fi] = s[pf.ramt]; t.rfx[fi] = s[pf.rfx];
        t.skin[fi] = s[pf.skin]; t.body[fi] = s[pf.body];
        t.flags[fi] = (s[pf.usehull] ? 1 : 0) | (s[pf.solid] ? 2 : 0) | ((s[pf.effects] & EF_NODRAW) ? 4 : 0);
      }
      // slots not in this frame keep their last values
      for (let slot = 1; slot < this.tracks.length; slot++) {
        const t = this.tracks[slot];
        if (!t || t.present[fi] || fi === 0) continue;
        const p = fi - 1;
        t.ox[fi] = t.ox[p]; t.oy[fi] = t.oy[p]; t.oz[fi] = t.oz[p];
        t.pitch[fi] = t.pitch[p]; t.yaw[fi] = t.yaw[p]; t.roll[fi] = t.roll[p];
        t.seq[fi] = t.seq[p]; t.gait[fi] = t.gait[p]; t.frame[fi] = t.frame[p]; t.framerate[fi] = t.framerate[p];
        t.animtime[fi] = t.animtime[p];
        t.blend[fi * 2] = t.blend[p * 2]; t.blend[fi * 2 + 1] = t.blend[p * 2 + 1];
        t.ctrl[fi * 4] = t.ctrl[p * 4]; t.ctrl[fi * 4 + 1] = t.ctrl[p * 4 + 1]; t.ctrl[fi * 4 + 2] = t.ctrl[p * 4 + 2]; t.ctrl[fi * 4 + 3] = t.ctrl[p * 4 + 3];
        t.model[fi] = t.model[p]; t.wmodel[fi] = t.wmodel[p]; t.effects[fi] = t.effects[p];
        t.rmode[fi] = t.rmode[p]; t.ramt[fi] = t.ramt[p]; t.rfx[fi] = t.rfx[p];
        t.skin[fi] = t.skin[p]; t.body[fi] = t.body[p]; t.flags[fi] = t.flags[p];
      }
    }
    if (fi > 0 && this.pov.fov[fi] === 0) this.pov.fov[fi] = this.pov.fov[fi - 1] || this.lastOwnFov;
    if (fi === 0 && this.pov.fov[0] === 0) this.pov.fov[0] = this.lastOwnFov;
    if (this.clientData === null && fi > 0) {
      const pv = this.pov;
      pv.obsMode[fi] = pv.obsMode[fi - 1]; pv.obsTarget[fi] = pv.obsTarget[fi - 1]; pv.health[fi] = pv.health[fi - 1];
    }
    // the server never sends the recorder's own origin (his game predicts it): use the demo's simorg
    const rt = this.recorderSlot > 0 ? this.tracks[this.recorderSlot] : null;
    if (rt && rt.present[fi]) {
      if (this.pov.obsMode[fi] === 0) {
        rt.ox[fi] = this.pov.sx[fi]; rt.oy[fi] = this.pov.sy[fi]; rt.oz[fi] = this.pov.sz[fi];
        this.recLast[0] = rt.ox[fi]; this.recLast[1] = rt.oy[fi]; this.recLast[2] = rt.oz[fi];
        this.recHasLast = true;
      } else if (this.recHasLast) {
        // dead or spectating: his body stays where he was last seen alive
        rt.ox[fi] = this.recLast[0]; rt.oy[fi] = this.recLast[1]; rt.oz[fi] = this.recLast[2];
      } else {
        // never seen alive in first person: there is no real position to show
        rt.present[fi] = 0;
      }
    }
    // other entities: lives and keyframes
    if (cur !== this.prevEnt) this.diffEntities(fi, cur);
    this.prevEnt = cur;
  }

  protected diffEntities(fi: number, cur: EntFrame): void {
    const prev = this.prevEnt;
    const maxc = this.maxClients;
    const pn = prev.nums, cn = cur.nums;
    let i = 0, j = 0;
    while (i < pn.length && pn[i] <= maxc) i++;
    while (j < cn.length && cn[j] <= maxc) j++;
    while (i < pn.length || j < cn.length) {
      const a = i < pn.length ? pn[i] : Infinity;
      const c = j < cn.length ? cn[j] : Infinity;
      if (a < c) { this.closeLife(a, fi); i++; continue; }
      if (c < a) { this.openNewLife(c, cur.states[j], cur.kinds[j], fi); j++; continue; }
      // same number
      const ps = prev.states[i], cs = cur.states[j];
      if (ps !== cs || prev.kinds[i] !== cur.kinds[j]) {
        const life = this.openLife.get(c);
        const kind = cur.kinds[j];
        const ef = kind === 2 ? this.efCustom : this.efEnt;
        const lastKind = life !== undefined ? this.lifeCustom.a[life] : -1;
        if (life === undefined || !ef || (lastKind === 1) !== (kind === 2) || ps[this.modelIdx(prev.kinds[i])] !== cs[ef.model]) {
          this.closeLife(c, fi);
          this.openNewLife(c, cs, kind, fi);
        } else {
          this.maybeKey(life, cs, ef, fi);
        }
      }
      i++; j++;
    }
  }

  protected modelIdx(kind: number): number {
    const ef = kind === 2 ? this.efCustom : this.efEnt;
    return ef ? ef.model : 0;
  }

  protected openNewLife(num: number, s: Float64Array, kind: number, fi: number): void {
    const ef = kind === 2 ? this.efCustom : this.efEnt;
    if (!ef) return;
    const id = this.lifeIndex.n;
    this.lifeIndex.push(num);
    this.lifeStart.push(fi);
    this.lifeEnd.push(0);
    this.lifeKey0.push(this.kFrame.n);
    this.lifeKeyN.push(0);
    this.lifeCustom.push(kind === 2 ? 1 : 0);
    this.lifeLastState[id] = null;
    this.openLife.set(num, id);
    this.addKey(id, s, ef, fi);
  }

  protected closeLife(num: number, fi: number): void {
    const id = this.openLife.get(num);
    if (id === undefined) return;
    this.lifeEnd.a[id] = fi;
    this.openLife.delete(num);
    this.lifeLastState[id] = null;
  }

  protected closeAllLives(n: number): void {
    for (const [, id] of this.openLife) this.lifeEnd.a[id] = n;
    this.openLife.clear();
  }

  protected maybeKey(life: number, s: Float64Array, ef: EntFieldMap, fi: number): void {
    const last = this.lifeLastState[life];
    if (last && last.length === s.length) {
      if (last[ef.ox] === s[ef.ox] && last[ef.oy] === s[ef.oy] && last[ef.oz] === s[ef.oz]
        && last[ef.ax] === s[ef.ax] && last[ef.ay] === s[ef.ay] && last[ef.az] === s[ef.az]
        && last[ef.seq] === s[ef.seq] && last[ef.frame] === s[ef.frame] && last[ef.framerate] === s[ef.framerate]
        && last[ef.animtime] === s[ef.animtime] && last[ef.skin] === s[ef.skin] && last[ef.body] === s[ef.body]
        && last[ef.scale] === s[ef.scale] && last[ef.effects] === s[ef.effects] && last[ef.rmode] === s[ef.rmode]
        && last[ef.ramt] === s[ef.ramt] && last[ef.rfx] === s[ef.rfx] && last[ef.cr] === s[ef.cr]
        && last[ef.cg] === s[ef.cg] && last[ef.cb] === s[ef.cb] && last[ef.movetype] === s[ef.movetype]
        && last[ef.owner] === s[ef.owner] && last[ef.aiment] === s[ef.aiment]) return;
    }
    this.addKey(life, s, ef, fi);
  }

  protected addKey(life: number, s: Float64Array, ef: EntFieldMap, fi: number): void {
    this.lifeKeyN.a[life]++;
    this.lifeLastState[life] = s;
    this.kFrame.push(fi);
    this.kLife.push(life);
    this.kox.push(s[ef.ox]); this.koy.push(s[ef.oy]); this.koz.push(s[ef.oz]);
    this.kax.push(s[ef.ax]); this.kay.push(s[ef.ay]); this.kaz.push(s[ef.az]);
    this.kModel.push(s[ef.model]); this.kSeq.push(s[ef.seq]); this.kFrameNo.push(s[ef.frame]);
    this.kFramerate.push(s[ef.framerate]); this.kAnimtime.push(s[ef.animtime]);
    this.kSkin.push(s[ef.skin]); this.kBody.push(s[ef.body]); this.kScale.push(s[ef.scale]);
    this.kEffects.push(s[ef.effects]);
    this.kRmode.push(s[ef.rmode]); this.kRamt.push(s[ef.ramt]); this.kRfx.push(s[ef.rfx]);
    this.kColor.push(s[ef.cr]); this.kColor.push(s[ef.cg]); this.kColor.push(s[ef.cb]);
    this.kMovetype.push(s[ef.movetype]); this.kOwner.push(s[ef.owner]); this.kAiment.push(s[ef.aiment]);
  }

  // ---------------------------------------------------------------- events, sounds, temp entities

  protected eventName(index: number): string {
    return this.events[index] ?? '';
  }

  protected pushShot(time: number, evIndex: number, args: Float64Array | null, packetIndex: number, own: boolean): void {
    const name = this.eventName(evIndex);
    const ev = this.evf;
    let slot = 0;
    const origin: [number, number, number] = [0, 0, 0];
    const angles: [number, number, number] = [0, 0, 0];
    let flags = 0;
    if (args && ev) {
      slot = args[ev.entindex];
      origin[0] = args[ev.ox]; origin[1] = args[ev.oy]; origin[2] = args[ev.oz];
      angles[0] = args[ev.ax]; angles[1] = args[ev.ay]; angles[2] = args[ev.az];
      flags = args[ev.flags];
    }
    let packetEntity = 0;
    if (packetIndex >= 0 && packetIndex < this.cur.nums.length) {
      packetEntity = this.cur.nums[packetIndex];
      if (!slot) slot = packetEntity;
      const st = this.cur.states[packetIndex];
      const ef = this.cur.kinds[packetIndex] === 1 ? this.pf : this.efEnt;
      // CS plays weapon events with zero origin/angles; the game fills them from the invoking entity
      // (args are often not sent at all when the shooter is in the packet, so flags may be 0 too)
      void FEVENT_ORIGIN; void FEVENT_ANGLES;
      if (st && ef && !origin[0] && !origin[1] && !origin[2]) {
        origin[0] = st[ef.ox]; origin[1] = st[ef.oy]; origin[2] = st[ef.oz];
      }
      if (st && ef && !angles[0] && !angles[1] && !angles[2]) {
        angles[0] = st[ef.ax]; angles[1] = st[ef.ay]; angles[2] = st[ef.az];
        if (this.cur.kinds[packetIndex] === 1) {
          // player model pitch is -view pitch / 3
          const p = angles[0] > 180 ? angles[0] - 360 : angles[0];
          angles[0] = -p * 3;
        }
      }
    }
    if (name === 'events/createsmoke.sc') {
      const data: Record<string, number> = {};
      if (args && ev) {
        data.fparam1 = args[ev.fparam1]; data.fparam2 = args[ev.fparam2];
        data.iparam1 = args[ev.iparam1]; data.iparam2 = args[ev.iparam2];
        data.bparam1 = args[ev.bparam1]; data.bparam2 = args[ev.bparam2];
      }
      this.effects.push({ time, type: 'smoke', origin, slot: slot === 2047 ? 0 : slot, data });
      return;
    }
    if (name === 'events/decal_reset.sc') {
      this.effects.push({ time, type: 'other', origin: [0, 0, 0], data: { te: 'decal_reset' } });
      return;
    }
    const shot: RawShot = { time, slot, event: name, origin, angles, own, packetEntity };
    if (args && ev) {
      shot.fparam = [args[ev.fparam1], args[ev.fparam2]];
      shot.iparam = [args[ev.iparam1], args[ev.iparam2]];
      shot.bparam = [args[ev.bparam1], args[ev.bparam2]];
    }
    const sp = SILENCER_PARAM[name];
    if (sp && args && ev) shot.silenced = args[ev[sp]] !== 0;
    this.shots.push(shot);
  }

  protected svcEvent(time: number): void {
    const m = this.m;
    m.startBits();
    const count = m.bits(5);
    for (let i = 0; i < count; i++) {
      const index = m.bits(10);
      let packetIndex = -1;
      let args: Float64Array | null = null;
      if (m.bit1()) {
        packetIndex = m.bits(11);
        if (m.bit1()) {
          if (!this.dEvent || !this.eventScratch) throw new MsgError('event before its delta description');
          this.dEvent.decode(m, null, this.eventScratch, this.serverTime);
          args = this.eventScratch;
        }
      }
      let delay = 0;
      if (m.bit1()) delay = m.bits(16) / 100;
      if (this.inPlayback) this.pushShot(time + delay, index, args, packetIndex, false);
    }
    m.endBits();
  }

  protected svcEventReliable(time: number): void {
    const m = this.m;
    m.startBits();
    const index = m.bits(10);
    if (!this.dEvent || !this.eventScratch) throw new MsgError('event before its delta description');
    this.dEvent.decode(m, null, this.eventScratch, this.serverTime);
    let delay = 0;
    if (m.bit1()) delay = m.bits(16) / 100;
    m.endBits();
    if (this.inPlayback) this.pushShot(time + delay, index, this.eventScratch, -1, false);
  }

  /** Demo frame type 6: an event the recorder's own game played (his shots). */
  protected ownEvent(q: number, time: number): void {
    if (!this.inPlayback) return;
    const dv = this.dv;
    const index = dv.getInt32(q + 4, true);
    const delay = dv.getFloat32(q + 8, true);
    const a = q + 12;
    const name = this.eventName(index);
    const origin: [number, number, number] = [dv.getFloat32(a + 8, true), dv.getFloat32(a + 12, true), dv.getFloat32(a + 16, true)];
    const angles: [number, number, number] = [dv.getFloat32(a + 20, true), dv.getFloat32(a + 24, true), dv.getFloat32(a + 28, true)];
    let slot = dv.getInt32(a + 4, true);
    if (!slot) slot = this.recorderSlot;
    if (name === 'events/createsmoke.sc') {
      const data = {
        fparam1: dv.getFloat32(a + 48, true), fparam2: dv.getFloat32(a + 52, true),
        iparam1: dv.getInt32(a + 56, true), iparam2: dv.getInt32(a + 60, true),
        bparam1: dv.getInt32(a + 64, true), bparam2: dv.getInt32(a + 68, true),
      };
      this.effects.push({ time: time + delay, type: 'smoke', origin, slot: slot === 2047 ? 0 : slot, data });
      return;
    }
    if (name === 'events/decal_reset.sc') {
      this.effects.push({ time: time + delay, type: 'other', origin: [0, 0, 0], data: { te: 'decal_reset' } });
      return;
    }
    const shot: RawShot = { time: time + delay, slot, event: name, origin, angles, own: true, packetEntity: slot };
    // event_args_t velocity at +32: what his game threw his shells with (EV_GetDefaultShellInfo)
    const velocity: [number, number, number] = [dv.getFloat32(a + 32, true), dv.getFloat32(a + 36, true), dv.getFloat32(a + 40, true)];
    if (velocity.every((v) => Number.isFinite(v) && Math.abs(v) < 10000)) shot.velocity = velocity;
    shot.fparam = [dv.getFloat32(a + 48, true), dv.getFloat32(a + 52, true)];
    shot.iparam = [dv.getInt32(a + 56, true), dv.getInt32(a + 60, true)];
    // event_args_t: bparam1 at +64, bparam2 at +68
    shot.bparam = [dv.getInt32(a + 64, true), dv.getInt32(a + 68, true)];
    const sp = SILENCER_PARAM[name];
    if (sp) shot.silenced = dv.getInt32(a + (sp === 'bparam1' ? 64 : 68), true) !== 0;
    this.shots.push(shot);
  }

  /** Demo frame type 8: a sound the recorder's own game played. */
  protected ownSound(q: number, time: number): void {
    if (!this.inPlayback) return;
    const dv = this.dv;
    const channel = dv.getInt32(q, true);
    const sl = dv.getInt32(q + 4, true);
    let sample = cstr(this.b, q + 8, sl).toLowerCase().replace(/\\/g, '/');
    if (sample.startsWith('sound/')) sample = sample.substring(6);
    const r = q + 8 + sl;
    // volume first, then attenuation: a footstep reads 0.5 and 0.8 here, the numbers the server sends
    // for everybody else's steps
    const volume = dv.getFloat32(r, true);
    const attenuation = dv.getFloat32(r + 4, true);
    const flags = dv.getInt32(r + 8, true);
    const pitch = dv.getInt32(r + 12, true);
    this.soundsOut.push({ time, entity: this.recorderSlot, channel, sample, volume, attenuation, pitch, origin: null, stop: (flags & 32) !== 0, local: true });
  }

  protected svcSound(time: number): void {
    const m = this.m;
    m.startBits();
    const flags = m.bits(9);
    const volume = flags & 1 ? m.bits(8) / 255 : 1;
    const attenuation = flags & 2 ? m.bits(8) / 64 : 1;
    const channel = m.bits(3);
    const entity = m.bits(11);
    const index = m.bits(flags & 4 ? 16 : 8);
    const o = [0, 0, 0];
    m.bitVec3(o);
    const pitch = flags & 8 ? m.bits(8) : 100;
    m.endBits();
    if (!this.inPlayback) return;
    const sample = flags & 16 ? `!${index}` : (this.sounds[index] ?? `#${index}`);
    this.soundsOut.push({
      time, entity, channel, sample: sample.startsWith('sound/') ? sample.substring(6) : sample,
      volume, attenuation, pitch, origin: [o[0], o[1], o[2]], stop: (flags & 32) !== 0, local: false,
    });
  }

  /**
   * svc_spawnstaticsound: the map's own sounds (ambient_generic): wind, machines, birds. Those that
   * play from the start of the map come while loading, the ones a button or a trigger switches
   * come during play. Flags: 16 sentence, 32 stop, 64 change volume, 128 change pitch.
   */
  protected svcSpawnStaticSound(time: number): void {
    const m = this.m;
    const o: [number, number, number] = [m.coord(), m.coord(), m.coord()];
    const index = m.i16() & 0xffff;
    const volume = m.u8() / 255;
    const attenuation = m.u8() / 64;
    const entity = m.i16() & 0xffff;
    const pitch = m.u8();
    const flags = m.u8();
    const sample = flags & 16 ? `!${index}` : (this.sounds[index] ?? `#${index}`);
    this.soundsOut.push({
      time: this.inPlayback ? time : -Infinity, entity, channel: 6, sample: sample.startsWith('sound/') ? sample.substring(6) : sample,
      volume, attenuation, pitch: pitch || 100, origin: o, stop: (flags & 32) !== 0, local: false, ambient: true,
      changeVolume: (flags & 64) !== 0, changePitch: (flags & 128) !== 0,
    });
  }

  protected svcTempEntity(time: number): void {
    const m = this.m;
    const type = m.u8();
    const start = m.pos;
    const size = P.TE_SIZE[type];
    if (size === undefined) throw new MsgError(`unknown temp entity ${type}`);
    if (type === 13) {
      // TE_BSPDECAL: a decal of the map itself (infodecal: signs, painted marks), sent while the
      // game loads; it stays for the whole game (FDECAL_PERMANENT), round restarts included.
      const origin: [number, number, number] = [m.i16() / 8, m.i16() / 8, m.i16() / 8];
      const index = m.i16();
      const entity = m.i16();
      const model = entity ? m.i16() : 0;
      this.staticDecals.push({ origin, index, entity, model });
      return;
    }
    if (type === 29) {
      m.u8(); m.i16(); m.i16();
      const effect = m.u8();
      m.skip(8);
      m.skip(6);
      if (effect === 2) m.skip(2);
      m.str();
      return;
    }
    m.skip(size);
    if (!this.inPlayback) return;
    const dv = this.dv;
    const co = (k: number) => dv.getInt16(start + k, true) / 8;
    const pos = (k: number): [number, number, number] => [co(k), co(k + 2), co(k + 4)];
    switch (type) {
      case 3: { // EXPLOSION: pos, sprite, scale, framerate, flags
        const spr = this.models[dv.getInt16(start + 6, true)] ?? '';
        this.effects.push({ time, type: 'explosion', origin: pos(0), data: { sprite: spr, scale: this.b[start + 8], framerate: this.b[start + 9], flags: this.b[start + 10] } });
        break;
      }
      case 5: { // SMOKE
        const spr = this.models[dv.getInt16(start + 6, true)] ?? '';
        this.effects.push({ time, type: 'other', origin: pos(0), data: { te: 'smoke', sprite: spr, scale: this.b[start + 8], framerate: this.b[start + 9] } });
        break;
      }
      case 6: this.effects.push({ time, type: 'tracer', origin: pos(0), end: pos(6) }); break;
      case 2: this.effects.push({ time, type: 'sparks', origin: pos(0), data: { te: 'gunshot' } }); break;
      case 9: this.effects.push({ time, type: 'sparks', origin: pos(0) }); break;
      case 25: { // STREAK_SPLASH: pos, direction, colour, count, speed, velocity range
        const d = pos(6);
        this.effects.push({ time, type: 'sparks', origin: pos(0), data: { te: 'streak', dx: d[0], dy: d[1], dz: d[2], color: this.b[start + 12], count: dv.getInt16(start + 13, true), speed: dv.getInt16(start + 15, true), range: dv.getInt16(start + 17, true) } });
        break;
      }
      case 111: this.effects.push({ time, type: 'sparks', origin: pos(0), data: { te: 'ricochet' } }); break;
      case 17: { // SPRITE
        const spr = this.models[dv.getInt16(start + 6, true)] ?? '';
        this.effects.push({ time, type: 'other', origin: pos(0), data: { te: 'sprite', sprite: spr, scale: this.b[start + 8], brightness: this.b[start + 9] } });
        break;
      }
      case 27: // DLIGHT: pos, radius, r, g, b, life, decay
        this.effects.push({ time, type: 'other', origin: pos(0), data: { te: 'dlight', radius: this.b[start + 6], r: this.b[start + 7], g: this.b[start + 8], b: this.b[start + 9], life: this.b[start + 10], decay: this.b[start + 11] } });
        break;
      case 101: case 103: { // BLOODSTREAM / BLOOD: pos, direction, colour, speed
        const d = pos(6);
        this.effects.push({ time, type: 'blood', origin: pos(0), data: { te: type === 101 ? 'stream' : 'particles', dx: d[0], dy: d[1], dz: d[2], color: this.b[start + 12], amount: this.b[start + 13] } });
        break;
      }
      case 115: // BLOODSPRITE: pos, spray sprite, drop sprite, colour, scale
        this.effects.push({ time, type: 'blood', origin: pos(0), data: { te: 'sprite', sprite: this.models[dv.getInt16(start + 6, true)] ?? '', drop: this.models[dv.getInt16(start + 8, true)] ?? '', color: this.b[start + 10], scale: this.b[start + 11] } });
        break;
      case 112: // PLAYERDECAL (spray logo): player, pos, entity, decal number
        this.effects.push({ time, type: 'other', origin: pos(1), slot: this.b[start], data: { te: 'spray', entity: dv.getInt16(start + 7, true) } });
        break;
      case 124: // PLAYERATTACHMENT: player, height, model, life in tenths (CS: the radio icon over a team mate)
        this.effects.push({ time, type: 'other', origin: [0, 0, co(1)], slot: this.b[start], data: {
          te: 'attach', sprite: this.models[dv.getInt16(start + 3, true)] ?? '', life: dv.getInt16(start + 5, true) / 10,
        } });
        break;
      case 125: // KILLPLAYERATTACHMENTS: player
        this.effects.push({ time, type: 'other', origin: [0, 0, 0], slot: this.b[start], data: { te: 'unattach' } });
        break;
      case 104: case 118: // DECAL / DECALHIGH: pos, texture, entity
        this.effects.push({ time, type: 'decal', origin: pos(0), data: { decal: this.decalName(this.b[start + 6] + (type === 118 ? 256 : 0)), entity: dv.getInt16(start + 7, true) } });
        break;
      case 116: case 117:
        this.effects.push({ time, type: 'decal', origin: pos(0), data: { decal: this.decalName(this.b[start + 6] + (type === 117 ? 256 : 0)), entity: 0 } });
        break;
      case 109: // GUNSHOTDECAL: pos, entity, decal
        this.effects.push({ time, type: 'bullethole', origin: pos(0), data: { entity: dv.getInt16(start + 6, true), decal: this.decalName(this.b[start + 8]) } });
        break;
      case 127: { // USERTRACER: origin, velocity, life, color, length
        const o = pos(0), v = pos(6);
        const life = this.b[start + 12] / 10;
        this.effects.push({ time, type: 'tracer', origin: o, end: [o[0] + v[0] * life, o[1] + v[1] * life, o[2] + v[2] * life], data: { life, color: this.b[start + 13], length: this.b[start + 14] / 10 } });
        break;
      }
      case 108: { // BREAKMODEL: pos, size, velocity, random speed, model, count, life, flags
        const sz = pos(6), v = pos(12);
        this.effects.push({ time, type: 'other', origin: pos(0), data: {
          te: 'breakmodel', model: this.models[dv.getInt16(start + 19, true)] ?? '', sx: sz[0], sy: sz[1], sz: sz[2], vx: v[0], vy: v[1], vz: v[2],
          random: this.b[start + 18] * 10, count: this.b[start + 21], life: this.b[start + 22] / 10, flags: this.b[start + 23],
        } });
        break;
      }
      default: break;
    }
  }

  protected decalName(index: number): string {
    return this.decals[index] ?? String(index);
  }

  // ---------------------------------------------------------------- result

  protected result(): RawDemo {
    const tracks: TrackRaw[] = [];
    for (const t of this.tracks) if (t) tracks.push(t);
    const fillBrush = (models: string[]): string[] => {
      const out = models.slice();
      for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = '';
      return out;
    };
    return {
      fileName: this.opts.fileName ?? '',
      mapName: this.mapName,
      gameDir: this.gameDir,
      demoProtocol: this.demoProtocol,
      netProtocol: this.netProtocol,
      // an HLTV proxy's serverinfo carries the proxy's own name ("hltv"); the game server's comes in ServerName
      serverName: (this.hltv || this.serverName.toLowerCase() === 'hltv') && this.serverNameMsg ? this.serverNameMsg : this.serverName,
      mapFile: this.mapFile,
      maxClients: this.maxClients,
      // in an HLTV demo the serverinfo player number is the proxy itself, not a player
      recorderSlot: this.hltv ? 0 : this.recorderSlot,
      hltv: this.hltv,
      skyName: this.skyName,
      sky: this.sky,
      staticDecals: this.staticDecals.map((d) => ({ origin: d.origin, decal: this.decalName(d.index), entity: d.entity, model: d.entity ? this.models[d.model] ?? '' : '' })),
      frameCount: this.N,
      frameTime: this.frameTime,
      serverTime: this.serverTimes,
      pov: this.pov,
      tracks,
      ents: groupKeysByLife(this.kLife.done(), {
        lifeIndex: this.lifeIndex.done(), lifeStart: this.lifeStart.done(), lifeEnd: this.lifeEnd.done(),
        lifeKey0: this.lifeKey0.done(), lifeKeyN: this.lifeKeyN.done(), lifeCustom: this.lifeCustom.done(),
        kFrame: this.kFrame.done(), kox: this.kox.done(), koy: this.koy.done(), koz: this.koz.done(),
        kax: this.kax.done(), kay: this.kay.done(), kaz: this.kaz.done(),
        kModel: this.kModel.done(), kSeq: this.kSeq.done(), kFrameNo: this.kFrameNo.done(), kFramerate: this.kFramerate.done(),
        kAnimtime: this.kAnimtime.done(), kSkin: this.kSkin.done(), kBody: this.kBody.done(), kScale: this.kScale.done(),
        kEffects: this.kEffects.done(), kRmode: this.kRmode.done(), kRamt: this.kRamt.done(), kRfx: this.kRfx.done(),
        kColor: this.kColor.done(), kMovetype: this.kMovetype.done(), kOwner: this.kOwner.done(), kAiment: this.kAiment.done(),
      }),
      resources: {
        models: fillBrush(this.models), sounds: fillBrush(this.sounds), events: fillBrush(this.events), decals: fillBrush(this.decals),
        files: this.resourceFiles, downloadUrl: this.downloadUrl,
      },
      msgs: this.msgs,
      hud: this.hud,
      shots: this.shots,
      sounds: this.soundsOut,
      effects: this.effects,
      chat: this.chat,
      screenFades: this.screenFades,
      lightStyles: this.lightStyles,
      weaponAnims: this.weaponAnims,
      corpses: this.corpses,
      pings: this.pings,
      scoreKeys: this.scoreKeys,
      menuKeys: this.menuKeys,
      ownWeaponBits: this.ownWeaponBits,
      errors: this.errors,
      issues: this.issues,
      userMsgErrors: this.userMsgErrors,
      missingDeltaBase: this.missingDeltaBase,
      cutOff: this.cutOff,
      skippedBytes: this.skippedBytes,
      svcCounts: this.svcCounts,
      segments: this.segments.length,
    };
  }

  /** Delta descriptions seen (for the tool's report). */
  descriptions(): DeltaDesc[] {
    return [...this.descs.values()];
  }
}

export function parseRaw(bytes: Uint8Array, opts: RawOptions = {}): RawDemo {
  return new DemoParser(bytes, opts).run();
}

/** Keys arrive in demo order, so two entities moving in the same frames (two guns dropped at once,
 *  a grenade in flight while a gun falls) interleave. The timeline reads a life's keys as the run
 *  lifeKey0 .. lifeKey0 + lifeKeyN - 1, so put each life's keys together, in their original order. */
export function groupKeysByLife(kLife: Uint32Array, e: EntRaw): EntRaw {
  const nLives = e.lifeIndex.length, nKeys = kLife.length;
  const start = new Uint32Array(nLives);
  for (let l = 0, at = 0; l < nLives; l++) { start[l] = at; at += e.lifeKeyN[l]; }
  let sorted = true;
  for (let l = 0; l < nLives && sorted; l++) if (e.lifeKeyN[l] && e.lifeKey0[l] !== start[l]) sorted = false;
  if (sorted) return e;
  const to = new Uint32Array(nKeys);
  const next = start.slice();
  for (let k = 0; k < nKeys; k++) to[k] = next[kLife[k]]++;
  const perm = <T extends Uint8Array | Uint16Array | Int16Array | Uint32Array | Int32Array | Float32Array>(a: T, w = 1): T => {
    const out = new (a.constructor as new (n: number) => T)(a.length);
    for (let k = 0; k < nKeys; k++) for (let c = 0; c < w; c++) out[to[k] * w + c] = a[k * w + c];
    return out;
  };
  return {
    ...e,
    lifeKey0: start,
    kFrame: perm(e.kFrame), kox: perm(e.kox), koy: perm(e.koy), koz: perm(e.koz),
    kax: perm(e.kax), kay: perm(e.kay), kaz: perm(e.kaz),
    kModel: perm(e.kModel), kSeq: perm(e.kSeq), kFrameNo: perm(e.kFrameNo), kFramerate: perm(e.kFramerate),
    kAnimtime: perm(e.kAnimtime), kSkin: perm(e.kSkin), kBody: perm(e.kBody), kScale: perm(e.kScale),
    kEffects: perm(e.kEffects), kRmode: perm(e.kRmode), kRamt: perm(e.kRamt), kRfx: perm(e.kRfx),
    kColor: perm(e.kColor, 3), kMovetype: perm(e.kMovetype), kOwner: perm(e.kOwner), kAiment: perm(e.kAiment),
  };
}
