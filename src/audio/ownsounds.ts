// Sounds the recorder's own game made that the demo holds no sound for.
//
//  - The weapon in hand. Its model carries sound events inside its animations: magazine out and in
//    while reloading, the bolt of the AWP after a shot, the clicks of the C4 keypad, the slide and
//    the silencer. The game plays them while it draws the animation, so the demo only records which
//    animation started and when (the weapon animation frames). They are worked out here the way
//    the engine does it (R_StudioClientEvents): an event at frame F of a sequence played at `fps`
//    comes F / fps seconds after the animation started, unless another animation or weapon took
//    over before that, or the weapon is not drawn at that moment (dead, or looking through a scope).
//
//  - Radio. Every call the recorder heard came as a SendAudio message with the line to play
//    ("%!MRAD_FIREINHOLE"); the game plays it centred, whoever made the call and wherever they are.
import type { DemoTimeline } from '../contract/types.ts';
import { CHAN_AUTO, type PlannedSound } from './catalog.ts';
import { weaponMenuSteps, type MenuStep } from '../hud/hudlogic.ts';

/** Studio model event number of "play this sound" on the client (HUD_StudioEvent). */
const EVENT_SOUND = 5004;
/** Below this field of view the weapon in hand is not drawn (scopes). */
const SCOPE_FOV = 55;
/** A demo sound of the same file on the recorder this close in time is the same sound. */
const SAME_SOUND = 0.15;

/** What is needed of a weapon model's sequence. */
export interface AnimSequence {
  fps: number;
  numFrames: number;
  events: readonly { frame: number; event: number; options: string }[];
}

/** "weapons/m4a1_clipout.wav" as the sound list names it: lower case, forward slashes, no "sound/". */
export function soundFileName(s: string): string {
  return s.replace(/\\/g, '/').trim().toLowerCase().replace(/^\/+/, '').replace(/^sound\//, '');
}

/** The weapon models the recorder held while an animation started (the files viewModelSounds needs). */
export function viewModelNames(tl: DemoTimeline): string[] {
  const out = new Set<string>();
  if (!tl.recorderViewAt) return [];
  for (const a of tl.ownWeaponAnims ?? []) {
    const name = tl.recorderViewAt(a.time)?.viewModel;
    if (name) out.add(name);
  }
  return [...out];
}

/**
 * The sounds of the recorder's weapon animations. `models` maps a weapon model's path
 * ("models/v_m4a1.mdl") to its sequences; a model that is missing is left out.
 */
export function viewModelSounds(tl: DemoTimeline, models: ReadonlyMap<string, readonly AnimSequence[]>): PlannedSound[] {
  const anims = tl.ownWeaponAnims ?? [];
  const recorder = tl.info.recorderSlot;
  if (!anims.length || !tl.recorderViewAt || !recorder) return [];
  // what the demo already plays on the recorder, to never play a sound twice
  const known = new Map<string, number[]>();
  for (const s of tl.sounds) {
    if (s.stop || !(s.local || s.entity === recorder)) continue;
    const name = soundFileName(s.sample);
    let l = known.get(name);
    if (!l) known.set(name, (l = []));
    l.push(s.time);
  }
  const out: PlannedSound[] = [];
  for (let i = 0; i < anims.length; i++) {
    const a = anims[i];
    const until = i + 1 < anims.length ? anims[i + 1].time : Infinity;
    const model = tl.recorderViewAt(a.time)?.viewModel;
    const seq = model ? models.get(model)?.[a.sequence] : undefined;
    if (!model || !seq || !(seq.fps > 0)) continue;
    for (const ev of seq.events) {
      if (ev.event !== EVENT_SOUND || !ev.options) continue;
      // the animation stops on its last frame, so a later event frame is reached there
      const frame = Math.max(0, Math.min(ev.frame, seq.numFrames - 1));
      const time = a.time + frame / seq.fps;
      if (time >= until) continue;
      const view = tl.recorderViewAt(time);
      if (!view || view.spectating || view.viewModel !== model || view.fov < SCOPE_FOV) continue;
      const sample = soundFileName(ev.options);
      if (known.get(sample)?.some((t) => Math.abs(t - time) < SAME_SOUND)) continue;
      out.push({
        time, entity: recorder, channel: CHAN_AUTO, sample, volume: 1, attenuation: 1, pitch: 100,
        origin: null, stop: false, local: true, global: false, source: 'viewmodel',
      });
    }
  }
  return out;
}

/** Every radio call the server sent the recorder's game (SendAudio), as sounds. */
export function radioSounds(tl: DemoTimeline): PlannedSound[] {
  const out: PlannedSound[] = [];
  for (const m of tl.audioMessages ?? []) {
    let name = m.sound.trim();
    if (name.startsWith('%')) name = name.slice(1);
    if (!name) continue;
    const sample = name.startsWith('!') ? name.toUpperCase() : soundFileName(name);
    out.push({
      time: m.time, entity: 0, channel: CHAN_AUTO, sample, volume: 1, attenuation: 0, pitch: m.pitch > 0 ? m.pitch : 100,
      origin: null, stop: false, local: true, global: true, source: 'radio',
    });
  }
  return out;
}

// ---------------------------------------------------------------- sounds by command of the server
//
// Server add-ons play their own sounds (a round end jingle, a kill sound, an intro) by running a
// command in each player's game: "spk misc/headshot", "speak !SENTENCE", "play misc/win.wav". The
// engine takes the text after spk as a sentence: words of sound files without ".wav", each in the
// folder of the last word that named one ("vox/" before any does), played one after another on the
// player himself at full volume. play takes file names. The demo holds the commands, not the sounds.

/** Never cut by another sound of the same player. */
const CHAN_STATIC = 6;

/** The sound files of the words after spk ("misc/one two" -> misc/one.wav, misc/two.wav). */
export function spokenWords(text: string): string[] {
  const out: string[] = [];
  let dir = 'vox/';
  for (let w of text.replace(/\([^)]*\)/g, ' ').split(/\s+/)) {
    w = soundFileName(w).replace(/[.,]+$/, '');
    if (!w) continue;
    const slash = w.lastIndexOf('/');
    if (slash >= 0) { dir = w.slice(0, slash + 1); w = w.slice(slash + 1); }
    if (w) out.push(dir + (w.endsWith('.wav') ? w : `${w}.wav`));
  }
  return out;
}

/**
 * The sounds the server had the recorder's game play by command. A sentence of several words gets
 * a made-up name; `sentences` holds its words for the sound module to join.
 */
export function commandSounds(tl: DemoTimeline): { sounds: PlannedSound[]; sentences: Map<string, string[]> } {
  const sounds: PlannedSound[] = [];
  const sentences = new Map<string, string[]>();
  for (const c of tl.commandSounds ?? []) {
    const text = c.sound.trim();
    let sample = '';
    if (c.command === 'play') {
      const f = soundFileName(text);
      sample = f && (/\.[a-z0-9]+$/.test(f) ? f : `${f}.wav`);
    } else if (text.startsWith('!')) {
      sample = text.toUpperCase();
    } else {
      const words = spokenWords(text);
      if (words.length === 1) sample = words[0];
      else if (words.length > 1) {
        const key = `SPK:${words.join(' ')}`.toUpperCase();
        sentences.set(key, words);
        sample = `!${key}`;
      }
    }
    if (!sample) continue;
    sounds.push({
      time: c.time, entity: 0, channel: CHAN_STATIC, sample, volume: 1, attenuation: 0, pitch: 100,
      origin: null, stop: false, local: true, global: true, source: 'radio',
    });
  }
  return { sounds, sentences };
}

// ---------------------------------------------------------------- the weapon menu of the HUD
//
// The HUD makes a sound each time a number key reaches its weapon menu (CHudAmmo and
// WeaponsResource::SelectSlot in the game's client): "wpn_hudon" when a row is picked, "wpn_moveselect"
// when the same row is stepped through, "wpn_select" when fire confirms the choice and "wpn_hudoff"
// when the menu is closed. With hud_fastswitch 1 a row holding a single weapon, and the next or
// previous weapon key, switch at once, but the sound of picking a row is played all the same, so
// every weapon change by key is heard. The demo holds the keys (command frames), not the sounds.

const SOUNDS: Record<NonNullable<MenuStep['sound']>, string> = {
  row: 'common/wpn_hudon.wav',
  step: 'common/wpn_moveselect.wav',
  chosen: 'common/wpn_select.wav',
  closed: 'common/wpn_hudoff.wav',
};
/** The engine plays the HUD's sounds on the player's item channel (hudPlaySoundByName). */
const CHAN_ITEM = 3;

/**
 * The sounds of the recorder's weapon menu (the menu itself: weaponMenuSteps in src/hud/hudlogic.ts).
 * `fastSwitch` is the viewer's hud_fastswitch (the game runs the recorded keys through the HUD of
 * whoever plays the demo).
 */
export function weaponMenuSounds(tl: DemoTimeline, fastSwitch: boolean): PlannedSound[] {
  const recorder = tl.info.recorderSlot;
  if (!recorder) return [];
  return weaponMenuSteps(tl, fastSwitch).flatMap((s) => (s.sound ? [{
    time: s.time, entity: recorder, channel: CHAN_ITEM, sample: SOUNDS[s.sound], volume: 1, attenuation: 1, pitch: 100,
    origin: null, stop: false, local: false, global: false, source: 'hud' as const,
  }] : []));
}
