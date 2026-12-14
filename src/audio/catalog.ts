// What the Counter-Strike 1.6 client plays for things the demo only records as events:
// weapon fire (client-side event scripts events/<weapon>.sc) and the radio messages the server sends
// with SendAudio (round start / end, bomb planted / defused), plus sound/sentences.txt lookups.
import type { DemoTimeline, Vec3 } from '../contract/types.ts';

export const CHAN_AUTO = 0;
export const CHAN_WEAPON = 1;
export const CHAN_VOICE = 2;
export const CHAN_STATIC = 6;
/** Engine constant: a sound with attenuation 1 fades to nothing at 1000 units. */
export const SOUND_NOMINAL_CLIP_DIST = 1000;

/** One sound to play, in demo time, after events were turned into samples. */
export interface PlannedSound {
  time: number;
  entity: number;
  channel: number;
  /** Sound file relative to sound/ ("weapons/ak47-1.wav") or a sentence key ("!MRAD_GO"). */
  sample: string;
  volume: number;
  attenuation: number;
  pitch: number;
  origin: Vec3 | null;
  stop: boolean;
  /** The recorder's own client-side sound (demo "sound" frame). */
  local: boolean;
  /** Not positional: radio, announcer (played centred at full volume for everyone). */
  global: boolean;
  source: 'svc_sound' | 'shot' | 'radio' | 'world' | 'viewmodel' | 'hud' | 'ambient';
  /** A sound of the map itself: when its file loops it plays until the server stops it. */
  ambient?: boolean;
}

/**
 * Whether a new sound event silences one that is playing (S_StartDynamicSound, S_StartStaticSound,
 * S_AlterChannel). A stop names the sound file it ends (any sentence, for a sentence). Otherwise a
 * new sound takes over its entity's channel, except on CHAN_AUTO and CHAN_STATIC: those play
 * next to whatever is there.
 */
export function silences(ev: PlannedSound, playing: PlannedSound): boolean {
  if (playing.entity !== ev.entity || playing.channel !== ev.channel || playing.local !== ev.local) return false;
  if (ev.stop) return ev.sample.startsWith('!') ? playing.sample.startsWith('!') : playing.sample === ev.sample;
  return ev.channel !== CHAN_AUTO && ev.channel !== CHAN_STATIC;
}

/** Where in a looping sound playback is after `into` seconds of it (the loop runs from loopStart to the end). */
export function loopPhase(into: number, loopStart: number, duration: number): number {
  if (into < duration) return Math.max(0, into);
  const span = duration - loopStart;
  return span > 1e-4 ? loopStart + ((into - loopStart) % span) : loopStart;
}

interface FireSound { samples: string[]; attenuation: number; volume?: number }

// Event script name -> fire sound. Samples are the ones the client's event code plays; the
// attenuation values are estimates ordered like the game (loud rifles and the AWP carry further,
// suppressed weapons fade fastest); the demo does not record them.
const FIRE: Record<string, FireSound> = {
  ak47: { samples: ['weapons/ak47-1.wav', 'weapons/ak47-2.wav'], attenuation: 0.4 },
  aug: { samples: ['weapons/aug-1.wav'], attenuation: 0.48 },
  awp: { samples: ['weapons/awp1.wav'], attenuation: 0.28 },
  deagle: { samples: ['weapons/deagle-1.wav', 'weapons/deagle-2.wav'], attenuation: 0.6 },
  elite_left: { samples: ['weapons/elite_fire.wav'], attenuation: 0.8 },
  elite_right: { samples: ['weapons/elite_fire.wav'], attenuation: 0.8 },
  famas: { samples: ['weapons/famas-1.wav', 'weapons/famas-2.wav'], attenuation: 0.48 },
  fiveseven: { samples: ['weapons/fiveseven-1.wav'], attenuation: 0.8 },
  g3sg1: { samples: ['weapons/g3sg1-1.wav'], attenuation: 0.4 },
  galil: { samples: ['weapons/galil-1.wav', 'weapons/galil-2.wav'], attenuation: 0.48 },
  glock18: { samples: ['weapons/glock18-1.wav', 'weapons/glock18-2.wav'], attenuation: 0.8 },
  m249: { samples: ['weapons/m249-1.wav', 'weapons/m249-2.wav'], attenuation: 0.52 },
  m3: { samples: ['weapons/m3-1.wav'], attenuation: 0.48 },
  m4a1: { samples: ['weapons/m4a1-1.wav'], attenuation: 1.4 },                   // silenced
  m4a1_unsil: { samples: ['weapons/m4a1_unsil-1.wav', 'weapons/m4a1_unsil-2.wav'], attenuation: 0.52 },
  mac10: { samples: ['weapons/mac10-1.wav'], attenuation: 0.72 },
  mp5n: { samples: ['weapons/mp5-1.wav', 'weapons/mp5-2.wav'], attenuation: 0.64 },
  p228: { samples: ['weapons/p228-1.wav'], attenuation: 0.8 },
  p90: { samples: ['weapons/p90-1.wav'], attenuation: 0.64 },
  scout: { samples: ['weapons/scout_fire-1.wav'], attenuation: 0.48 },
  sg550: { samples: ['weapons/sg550-1.wav'], attenuation: 0.4 },
  sg552: { samples: ['weapons/sg552-1.wav', 'weapons/sg552-2.wav'], attenuation: 0.48 },
  tmp: { samples: ['weapons/tmp-1.wav', 'weapons/tmp-2.wav'], attenuation: 1.6 },
  ump45: { samples: ['weapons/ump45-1.wav'], attenuation: 0.64 },
  usp: { samples: ['weapons/usp1.wav', 'weapons/usp2.wav'], attenuation: 1.6 },   // silenced
  usp_unsil: { samples: ['weapons/usp_unsil-1.wav'], attenuation: 0.8 },
  xm1014: { samples: ['weapons/xm1014-1.wav'], attenuation: 0.52 },
  // knife.sc only animates; the slash/hit sounds come from the server as svc_sound.
  // createsmoke.sc / createexplo.sc / decal_reset.sc / vehicle.sc make no fire sound.
};
const ALIASES: Record<string, string> = { mp5navy: 'mp5n', mp5: 'mp5n', elite: 'elite_left', glock: 'glock18' };

/** Deterministic 0..1 value for a time and slot (sample choice and pitch must not change between renders). */
export function hash01(a: number, b: number): number {
  let h = Math.imul(Math.round(a * 1000) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * Silencer state of the recorder's M4A1 / USP from the view model animation playing at the shot
 * (v_m4a1.mdl: sequences 7-13 are the unsilenced set; v_usp.mdl: 8-15). null = unknown.
 */
export function recorderSilenced(tl: DemoTimeline, weapon: string, time: number): boolean | null {
  const pov = tl.sample(time).pov;
  const anim = pov?.weaponAnim;
  if (!pov || !anim || !pov.viewModel) return null;
  const vm = pov.viewModel.toLowerCase();
  if (weapon === 'm4a1' && vm.endsWith('v_m4a1.mdl')) return anim.sequence < 7;
  if (weapon === 'usp' && vm.endsWith('v_usp.mdl')) return anim.sequence < 8;
  return null;
}

/** The fire sound of one shot. `silenced` = null picks the common choice (silencer on). */
export function fireSound(weapon: string, time: number, slot: number, silenced: boolean | null): { sample: string; attenuation: number; volume: number; pitch: number } | null {
  let key = (ALIASES[weapon] ?? weapon).toLowerCase();
  if ((key === 'm4a1' || key === 'usp') && silenced === false) key += '_unsil';
  const f = FIRE[key];
  if (!f) return null;
  const r = hash01(time, slot);
  const sample = f.samples[Math.min(f.samples.length - 1, Math.floor(r * f.samples.length))];
  // the event code plays 94 + RandomLong(0, 15)
  const pitch = 94 + Math.floor(hash01(time + 0.5, slot * 7 + 3) * 16);
  return { sample, attenuation: f.attenuation, volume: f.volume ?? 1, pitch };
}

/** Every fire sample a list of event weapons can use (for preloading). */
export function fireSamples(weapons: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const w of weapons) {
    const key = (ALIASES[w] ?? w).toLowerCase();
    for (const k of [key, key + '_unsil']) for (const s of FIRE[k]?.samples ?? []) out.add(s);
  }
  return [...out];
}

/** sound/sentences.txt: NAME -> words ("radio/com_go"), comments and option groups removed. */
export function parseSentences(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    const m = /^(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const words: string[] = [];
    let dir = '';
    for (let w of m[2].replace(/\([^)]*\)/g, ' ').split(/\s+/)) {
      w = w.replace(/[.,!?]+$/, '');
      if (!w) continue;
      const slash = w.lastIndexOf('/');
      if (slash >= 0) { dir = w.slice(0, slash + 1); words.push(w + '.wav'); }
      else words.push(dir + w + '.wav');
    }
    if (words.length) out.set(m[1].toUpperCase(), words);
  }
  return out;
}

/**
 * Radio messages the server sends as SendAudio user messages (not in the timeline): "Go go go"-type
 * line at the end of freeze time, the win/draw line at round end, bomb planted / defused.
 * Only used when the demo's own sounds contain no radio samples.
 */
export function radioEvents(tl: DemoTimeline): PlannedSound[] {
  const out: PlannedSound[] = [];
  const add = (time: number, name: string) => out.push({
    time, entity: 0, channel: CHAN_AUTO, sample: `!${name}`, volume: 1, attenuation: 0, pitch: 100,
    origin: null, stop: false, local: true, global: true, source: 'radio',
  });
  const starts = ['MRAD_GO', 'MRAD_LOCKNLOAD', 'MRAD_LETSGO', 'MRAD_MOVEOUT'];
  for (const r of tl.rounds) {
    if (r.freezeEndTime > r.startTime) add(r.freezeEndTime, starts[Math.floor(hash01(r.number, 77) * starts.length)]);
    const defused = tl.bombEvents.some((b) => b.type === 'defused' && Math.abs(b.time - r.endTime) < 1);
    if (r.reason === '#Bomb_Defused' || defused) continue; // the defuse line below is what plays
    if (r.winner === 'T') add(r.endTime, 'MRAD_TERWIN');
    else if (r.winner === 'CT') add(r.endTime, 'MRAD_CTWIN');
    else if (r.reason === '#Round_Draw') add(r.endTime, 'MRAD_ROUNDDRAW');
  }
  for (const b of tl.bombEvents) {
    if (b.type === 'planted') add(b.time, 'MRAD_BOMBPL');
    else if (b.type === 'defused') add(b.time, 'MRAD_BOMBDEF');
  }
  return out;
}
