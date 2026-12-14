// The sounds the recorder's own game made (src/audio/ownsounds.ts), the engine's channel rule and
// loop position (src/audio/catalog.ts), and the listener of an export while the recorder watches a
// team mate (src/clips/audioplan.ts). Run with:
//   node test/own-sounds.test.ts
import assert from 'node:assert/strict';
import type { DemoTimeline, PovState, RecorderHud, WeaponMenuData } from '../src/contract/types.ts';
import { CHAN_AUTO, CHAN_STATIC, CHAN_WEAPON, loopPhase, silences, type PlannedSound } from '../src/audio/catalog.ts';
import { commandSounds, radioSounds, spokenWords, viewModelNames, viewModelSounds, weaponMenuSounds, type AnimSequence } from '../src/audio/ownsounds.ts';
import { listenerFor } from '../src/clips/audioplan.ts';
import { DemoParser, type GameMsg } from '../src/demo/parser.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`);
  }
}
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `expected ${b}, got ${a}`);

// ------------------------------------------------------------------ a small demo

const RECORDER = 3;
interface Fake {
  anims?: { time: number; sequence: number }[];
  /** Weapon in hand over time: [from, model]. */
  models?: [number, string | null][];
  /** Field of view over time: [from, fov]. */
  fovs?: [number, number][];
  /** Dead and watching from this time on. */
  deadFrom?: number;
  sounds?: DemoTimeline['sounds'];
  audio?: { time: number; sender: number; sound: string; pitch: number }[];
  menu?: WeaponMenuData;
  rounds?: number[];
  /** Who the recorder watches once dead, and where that camera is. */
  watched?: number;
}
function demo(f: Fake): DemoTimeline {
  const at = <T,>(list: [number, T][] | undefined, t: number, first: T): T => {
    let v = first;
    for (const [from, x] of list ?? []) if (from <= t) v = x;
    return v;
  };
  const dead = (t: number) => f.deadFrom !== undefined && t >= f.deadFrom;
  const view = (t: number): PovState => ({
    origin: dead(t) ? [500, 0, 64] : [0, 0, 64], angles: [0, 90, 0], punchAngle: [0, 0, 0], fov: at(f.fovs, t, 90),
    viewEntity: dead(t) && f.watched ? f.watched : RECORDER, viewModel: dead(t) ? null : at(f.models, t, 'models/v_m4a1.mdl'),
    weaponAnim: null, spectating: dead(t), bob: 0,
  });
  const hud = (t: number): RecorderHud => ({
    health: dead(t) ? 0 : 100, armor: 0, helmet: false, money: 800, weapon: null, clip: null, reserve: null, fov: 90,
    hasDefuser: false, hasBomb: false, inBuyZone: false,
  });
  return {
    info: { recorderSlot: RECORDER, maxClients: 32 },
    sounds: f.sounds ?? [],
    rounds: (f.rounds ?? []).map((startTime) => ({ startTime })),
    ownWeaponAnims: f.anims ?? [],
    audioMessages: f.audio ?? [],
    weaponMenu: f.menu,
    recorderViewAt: view,
    recorderHudAt: hud,
    sample: (t: number) => ({ time: t, frameIndex: 0, players: [], entities: [], pov: view(t) }),
    playerAt: () => ({ origin: [0, 0, 0], viewAngles: [0, 0, 0], ducking: false, present: true }),
  } as unknown as DemoTimeline;
}

// v_m4a1: reload (sequence 4) at 37 frames a second, magazine out at frame 25, in at 53, bolt at 88
const M4: AnimSequence[] = [
  { fps: 16, numFrames: 9, events: [] },
  { fps: 20, numFrames: 31, events: [{ frame: 0, event: 5001, options: '11' }] },
  { fps: 20, numFrames: 31, events: [] },
  { fps: 20, numFrames: 31, events: [] },
  { fps: 37, numFrames: 114, events: [
    { frame: 25, event: 5004, options: 'weapons/m4a1_clipout.wav' },
    { frame: 53, event: 5004, options: 'weapons\\M4A1_clipin.wav' },
    { frame: 88, event: 5004, options: 'weapons/m4a1_boltpull.wav' },
  ] },
];
const AWP: AnimSequence[] = [
  { fps: 16, numFrames: 9, events: [] },
  { fps: 35, numFrames: 42, events: [{ frame: 15, event: 5004, options: 'weapons/boltup.wav' }, { frame: 32, event: 5004, options: 'weapons/boltdown.wav' }] },
];
const MODELS = new Map<string, readonly AnimSequence[]>([['models/v_m4a1.mdl', M4], ['models/v_awp.mdl', AWP]]);

// ------------------------------------------------------------------ the weapon in hand

test('weapon in hand: a reload plays its three sounds at their frames', () => {
  const s = viewModelSounds(demo({ anims: [{ time: 10, sequence: 4 }] }), MODELS);
  assert.deepEqual(s.map((x) => x.sample), ['weapons/m4a1_clipout.wav', 'weapons/m4a1_clipin.wav', 'weapons/m4a1_boltpull.wav']);
  near(s[0].time, 10 + 25 / 37);
  near(s[1].time, 10 + 53 / 37);
  near(s[2].time, 10 + 88 / 37);
  assert.ok(s.every((x) => x.entity === RECORDER && x.local && x.volume === 1 && x.channel === CHAN_AUTO && x.source === 'viewmodel'));
});

test('weapon in hand: an animation that is replaced loses the sounds it had not reached', () => {
  // reload started, then the knife comes out 1 s later: only the magazine going out was heard
  const s = viewModelSounds(demo({ anims: [{ time: 10, sequence: 4 }, { time: 11, sequence: 0 }] }), MODELS);
  assert.deepEqual(s.map((x) => x.sample), ['weapons/m4a1_clipout.wav']);
});

test('weapon in hand: the same animation sent twice in one frame plays once', () => {
  const s = viewModelSounds(demo({ anims: [{ time: 10, sequence: 4 }, { time: 10, sequence: 4 }] }), MODELS);
  assert.equal(s.length, 3);
});

test('weapon in hand: only the "play a sound" event counts, and a model that is missing is left out', () => {
  assert.equal(viewModelSounds(demo({ anims: [{ time: 5, sequence: 1 }] }), MODELS).length, 0);
  assert.equal(viewModelSounds(demo({ anims: [{ time: 5, sequence: 4 }], models: [[0, 'models/v_custom.mdl']] }), MODELS).length, 0);
  assert.equal(viewModelSounds(demo({ anims: [{ time: 5, sequence: 99 }] }), MODELS).length, 0);
});

test('weapon in hand: nothing while the weapon is not drawn (scope, dead, another weapon by then)', () => {
  const awp: [number, string | null][] = [[0, 'models/v_awp.mdl']];
  // scoped in until 20.5: the bolt going up (20 + 15/35 = 20.43) is not heard, the bolt going down (20.91) is
  const scoped = viewModelSounds(demo({ anims: [{ time: 20, sequence: 1 }], models: awp, fovs: [[0, 40], [20.5, 90]] }), MODELS);
  assert.deepEqual(scoped.map((x) => x.sample), ['weapons/boltdown.wav']);
  const died = viewModelSounds(demo({ anims: [{ time: 20, sequence: 1 }], models: awp, deadFrom: 20.2 }), MODELS);
  assert.equal(died.length, 0);
  const switched = viewModelSounds(demo({ anims: [{ time: 20, sequence: 1 }], models: [[0, 'models/v_awp.mdl'], [20.6, 'models/v_m4a1.mdl']] }), MODELS);
  assert.deepEqual(switched.map((x) => x.sample), ['weapons/boltup.wav']);
});

test('weapon in hand: a sound the demo already holds for the recorder is not played twice', () => {
  const held = [{ time: 10 + 25 / 37 + 0.05, entity: RECORDER, channel: 3, sample: 'weapons/m4a1_clipout.wav', volume: 1, attenuation: 1, pitch: 100, origin: null, stop: false, local: false }];
  const s = viewModelSounds(demo({ anims: [{ time: 10, sequence: 4 }], sounds: held }), MODELS);
  assert.deepEqual(s.map((x) => x.sample), ['weapons/m4a1_clipin.wav', 'weapons/m4a1_boltpull.wav']);
});

test('weapon in hand: the models to read are the ones held when an animation started', () => {
  const d = demo({ anims: [{ time: 1, sequence: 0 }, { time: 5, sequence: 0 }, { time: 9, sequence: 0 }], models: [[0, 'models/v_usp.mdl'], [4, 'models/v_awp.mdl']] });
  assert.deepEqual(viewModelNames(d).sort(), ['models/v_awp.mdl', 'models/v_usp.mdl']);
});

// ------------------------------------------------------------------ radio

test('radio: every call the demo holds, as the line or the file it names', () => {
  const s = radioSounds(demo({ audio: [
    { time: 4, sender: 7, sound: '%!MRAD_FIREINHOLE', pitch: 100 },
    { time: 9, sender: 0, sound: '%!MRAD_terwin', pitch: 0 },
    { time: 12, sender: 2, sound: 'radio\\Custom_Call.wav', pitch: 110 },
    { time: 15, sender: 2, sound: '', pitch: 100 },
  ] }));
  assert.deepEqual(s.map((x) => x.sample), ['!MRAD_FIREINHOLE', '!MRAD_TERWIN', 'radio/custom_call.wav']);
  assert.deepEqual(s.map((x) => x.pitch), [100, 100, 110]);
  assert.ok(s.every((x) => x.global && x.attenuation === 0 && x.source === 'radio'));
});

// ------------------------------------------------------------------ the weapon menu

const WEAPONS = [
  { id: 29, slot: 2, position: 1 },   // knife
  { id: 16, slot: 1, position: 4 },   // usp
  { id: 22, slot: 0, position: 6 },   // m4a1
  { id: 4, slot: 3, position: 1 },    // he grenade
  { id: 25, slot: 3, position: 2 },   // flashbang
  { id: 9, slot: 3, position: 3 },    // smoke grenade
];
const bitsOf = (...ids: number[]) => ids.reduce((b, id) => b | (1 << id), 0x80000000) >>> 0;
const key = (time: number, command: string) => ({ time, command });
function menuDemo(keys: { time: number; command: string }[], over: Partial<WeaponMenuData> = {}, more: Fake = {}): DemoTimeline {
  return demo({ ...more, menu: { keys, textMenus: [], carried: [{ time: 0, bits: bitsOf(29, 16, 22) }], weapons: WEAPONS, ...over } });
}
const names = (s: PlannedSound[]) => s.map((x) => `${x.time} ${x.sample.replace('common/wpn_', '').replace('.wav', '')}`);

test('weapon menu: with fast switch every number key that changes weapon makes the row sound', () => {
  const s = weaponMenuSounds(menuDemo([key(1, 'slot2'), key(1.08, 'slot1'), key(3, 'slot3'), key(3.5, '+attack')]), true);
  assert.deepEqual(names(s), ['1 hudon', '1.08 hudon', '3 hudon']);
  assert.ok(s.every((x) => x.entity === RECORDER && x.channel === 3 && !x.local && x.source === 'hud'));
});

test('weapon menu: a row with several weapons opens the menu: step through it, fire to choose', () => {
  const carried = [{ time: 0, bits: bitsOf(29, 16, 22, 4, 25) }];
  const s = weaponMenuSounds(menuDemo([key(1, 'slot4'), key(1.2, 'slot4'), key(1.4, '+attack'), key(2, '+attack')], { carried }), true);
  assert.deepEqual(names(s), ['1 hudon', '1.2 moveselect', '1.4 select']);
});

test('weapon menu: without fast switch every row opens the menu', () => {
  const s = weaponMenuSounds(menuDemo([key(1, 'slot1'), key(1.5, '+attack'), key(2, 'slot5'), key(2.5, 'cancelselect'), key(3, 'cancelselect')]), false);
  assert.deepEqual(names(s), ['1 hudon', '1.5 select', '2 hudon', '2.5 hudoff']);
});

test('weapon menu: a grenade that was thrown no longer counts in its row', () => {
  const carried = [{ time: 0, bits: bitsOf(29, 16, 22, 4, 25) }, { time: 5, bits: bitsOf(29, 16, 22, 25) }];
  const s = weaponMenuSounds(menuDemo([key(6, 'slot4'), key(6.5, '+attack')], { carried }), true);
  assert.deepEqual(names(s), ['6 hudon']);
});

test('weapon menu: a text menu of the server takes the number keys', () => {
  const textMenus = [{ time: 2, slots: 0b11, seconds: 0 }, { time: 10, slots: 0b1, seconds: 3 }];
  const keys = [key(3, 'slot5'), key(4, 'slot2'), key(5, 'slot2'), key(11, 'slot3'), key(14, 'slot3')];
  // 3: not a key of the menu, the menu stays and still takes it; 4: answers the menu; 5: the weapon menu again;
  // 11: the second menu is up; 14: it has timed out
  assert.deepEqual(names(weaponMenuSounds(menuDemo(keys, { textMenus }), true)), ['5 hudon', '14 hudon']);
});

test('weapon menu: nothing while dead, nothing past the sixth row, and a new round closes an open menu', () => {
  const dead = weaponMenuSounds(menuDemo([key(1, 'slot1'), key(8, 'slot2')], {}, { deadFrom: 5 }), true);
  assert.deepEqual(names(dead), ['1 hudon']);
  assert.deepEqual(names(weaponMenuSounds(menuDemo([key(1, 'slot7'), key(2, 'slot10')]), true)), []);
  const carried = [{ time: 0, bits: bitsOf(29, 16, 22, 4, 25) }];
  const round = weaponMenuSounds(menuDemo([key(1, 'slot4'), key(9, '+attack')], { carried }, { rounds: [0, 8] }), true);
  assert.deepEqual(names(round), ['1 hudon']);
});

test('weapon menu: no keys in the demo, no sounds', () => {
  assert.equal(weaponMenuSounds(menuDemo([]), true).length, 0);
  assert.equal(weaponMenuSounds(demo({}), true).length, 0);
});

// ------------------------------------------------------------------ the engine's rules

const playing = (over: Partial<PlannedSound> = {}): PlannedSound => ({
  time: 0, entity: 5, channel: CHAN_WEAPON, sample: 'weapons/ak47-1.wav', volume: 1, attenuation: 1, pitch: 100,
  origin: null, stop: false, local: false, global: false, source: 'svc_sound', ...over,
});

test('channel rule: a new sound takes over its entity\'s channel, except where sounds play side by side', () => {
  assert.equal(silences(playing({ sample: 'weapons/ak47-2.wav' }), playing()), true);
  assert.equal(silences(playing({ entity: 6 }), playing()), false);
  assert.equal(silences(playing({ channel: 2 }), playing()), false);
  // the bomb's beeps and bullet impacts share the world's static channel and never cut each other
  const beep = playing({ entity: 0, channel: CHAN_STATIC, sample: 'weapons/c4_beep5.wav' });
  assert.equal(silences(playing({ entity: 0, channel: CHAN_STATIC, sample: 'debris/concrete1.wav' }), beep), false);
  assert.equal(silences(playing({ channel: CHAN_AUTO }), playing({ channel: CHAN_AUTO })), false);
  // the recorder's own sounds of the demo and the server's are told apart
  assert.equal(silences(playing({ local: true }), playing()), false);
});

test('channel rule: a stop ends the sound file it names, a sentence stop any sentence', () => {
  const beep = playing({ entity: 138, channel: CHAN_STATIC, sample: 'weapons/c4_beep5.wav' });
  assert.equal(silences(playing({ entity: 138, channel: CHAN_STATIC, sample: 'weapons/c4_beep5.wav', stop: true }), beep), true);
  assert.equal(silences(playing({ entity: 138, channel: CHAN_STATIC, sample: 'weapons/c4_beep4.wav', stop: true }), beep), false);
  assert.equal(silences(playing({ entity: 0, channel: CHAN_STATIC, sample: 'weapons/c4_beep5.wav', stop: true }), beep), false);
  assert.equal(silences(playing({ sample: '!MRAD_GO', stop: true }), playing({ sample: '!MRAD_BOMBPL' })), true);
  assert.equal(silences(playing({ sample: '!MRAD_GO', stop: true }), playing()), false);
});

test('loop position: a looping sound is joined where it would be by now', () => {
  near(loopPhase(0.4, 1, 3), 0.4);       // still in its first pass
  near(loopPhase(3.5, 1, 3), 1.5);       // past the end: back to the loop start
  near(loopPhase(7.25, 1, 3), 1.25);
  near(loopPhase(120.5, 0, 2), 0.5);
  near(loopPhase(5, 3, 3), 3);           // no loop span: stays at the loop start
});

// ------------------------------------------------------------------ the listener of an export

test('listener: the recorder\'s camera is where the sound is heard from, also while he watches a team mate', () => {
  const d = demo({ deadFrom: 10, watched: 7 });
  const alive = listenerFor(d, { mode: 'pov', slot: RECORDER }, 5);
  assert.deepEqual(alive.origin, [0, 0, 64]);
  assert.equal(alive.slot, RECORDER);
  const watching = listenerFor(d, { mode: 'pov', slot: RECORDER }, 12);
  assert.deepEqual(watching.origin, [500, 0, 64]);
  assert.equal(watching.slot, RECORDER);
});

// ------------------------------------------------------------------ sounds by command of the server

/** The parser's reading of a server command, without a demo file around it. */
class Commands extends DemoParser {
  constructor() { super(new Uint8Array(16)); }
  read(text: string, time: number): GameMsg[] {
    this.msgs.length = 0;
    this.serverCommand(text, time);
    return this.msgs.slice();
  }
}

test('server commands: spk, speak and play are kept, anything else is not', () => {
  const p = new Commands();
  assert.deepEqual(p.read('spk "events/task_complete.wav"\n', 5), [{ t: 5, k: 'cmdsound', command: 'spk', sound: 'events/task_complete.wav' }]);
  assert.deepEqual(p.read('speak !MRAD_GO', 1), [{ t: 1, k: 'cmdsound', command: 'spk', sound: '!MRAD_GO' }]);
  assert.deepEqual(p.read('SPK misc/one two;play misc/win.wav "misc/second one.wav"', 2), [
    { t: 2, k: 'cmdsound', command: 'spk', sound: 'misc/one two' },
    { t: 2, k: 'cmdsound', command: 'play', sound: 'misc/win.wav' },
    { t: 2, k: 'cmdsound', command: 'play', sound: 'misc/second one.wav' },
  ]);
  assert.deepEqual(p.read('cl_cmdrate 101;spk;mp3 play sound/x.mp3;echo spk x;say play', 3), []);
});

test('spk words: files without .wav, each in the folder of the last word that named one', () => {
  assert.deepEqual(spokenWords('buttons/blip1.wav'), ['buttons/blip1.wav']);
  assert.deepEqual(spokenWords('misc/HeadShot'), ['misc/headshot.wav']);
  assert.deepEqual(spokenWords('hello world, misc/one two.'), ['vox/hello.wav', 'vox/world.wav', 'misc/one.wav', 'misc/two.wav']);
  assert.deepEqual(spokenWords('sound/misc/x'), ['misc/x.wav']);
  assert.deepEqual(spokenWords('  '), []);
});

test('command sounds: heard by the recorder at full volume, never cut, a sentence of several words is joined', () => {
  const tl = { commandSounds: [
    { time: 8, command: 'spk', sound: 'events/task_complete.wav' },
    { time: 9, command: 'spk', sound: '!mrad_go' },
    { time: 10, command: 'spk', sound: 'misc/one two' },
    { time: 11, command: 'play', sound: 'misc/win' },
    { time: 12, command: 'play', sound: 'sound/misc/win.wav' },
    { time: 13, command: 'spk', sound: ' ' },
  ] } as unknown as DemoTimeline;
  const { sounds, sentences } = commandSounds(tl);
  assert.deepEqual(sounds.map((s) => [s.time, s.sample]), [
    [8, 'events/task_complete.wav'], [9, '!MRAD_GO'], [10, '!SPK:MISC/ONE.WAV MISC/TWO.WAV'], [11, 'misc/win.wav'], [12, 'misc/win.wav'],
  ]);
  assert.deepEqual(sentences.get('SPK:MISC/ONE.WAV MISC/TWO.WAV'), ['misc/one.wav', 'misc/two.wav']);
  for (const s of sounds) {
    assert.equal(s.volume, 1);
    assert.equal(s.channel, CHAN_STATIC);
    assert.equal(s.origin, null);
    assert.ok(s.local && s.global && !s.stop);
  }
  assert.deepEqual(commandSounds({} as DemoTimeline).sounds, []);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
