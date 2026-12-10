// Unit tests for automatic highlight detection (src/highlights/detect.ts). Run with:
//   node test/highlights-detect.test.ts
import assert from 'node:assert/strict';
import type { DemoTimeline, EffectEvent, KillEvent, PlayerState, RoundInfo, ShotEvent, Team, Vec3 } from '../src/contract/types.ts';
import { detectHighlights, killTags } from '../src/highlights/detect.ts';
import { CLIP_PAD_AFTER, CLIP_PAD_BEFORE, CLUTCH_MAX_LEAD, MULTIKILL_GAP } from '../src/highlights/config.ts';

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
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a} (diff ${a - b})`);

// ---------------------------------------------------------------- fake timeline

// Slots 1..5 are T, 6..10 CT. Everyone is alive from the round start until a kill names him.
const teamOf = (slot: number): Team => (slot <= 5 ? 'T' : 'CT');

function round(over: Partial<RoundInfo> & { number: number }): RoundInfo {
  const start = over.startTime ?? over.number * 200;
  return {
    liveNumber: over.number, warmup: false, startTime: start, freezeEndTime: start + 5, endTime: start + 120,
    winner: 'T', reason: '#Terrorists_Win', scoreT: 0, scoreCT: 0, bombPlantTime: null, ...over,
  };
}

function kill(time: number, killer: number, victim: number, over: Partial<KillEvent> = {}): KillEvent {
  return {
    time, round: 0, killer, victim, headshot: false, weapon: 'ak47', teamKill: false,
    killerTeam: teamOf(killer), victimTeam: teamOf(victim), killerOrigin: null, victimOrigin: null, ...over,
  };
}

interface Fake {
  rounds: RoundInfo[];
  kills: KillEvent[];
  shots?: ShotEvent[];
  effects?: EffectEvent[];
  endTime?: number;
  /** Per player state overrides (origin, ducking, gait, ...). */
  state?: (slot: number, t: number) => Partial<PlayerState> | null;
  fovAt?: (slot: number, t: number) => number | null;
}

function fakeTimeline(f: Fake): DemoTimeline {
  // fill in each kill's round from the round times
  for (const k of f.kills) {
    if (!k.round) k.round = f.rounds.find((r) => k.time >= r.startTime && k.time < r.startTime + 200)?.number ?? 0;
  }
  const roundAt = (t: number) => {
    let cur: RoundInfo | null = null;
    for (const r of f.rounds) if (r.startTime <= t) cur = r;
    return cur;
  };
  const alive = (slot: number, t: number) => {
    const r = roundAt(t);
    if (!r) return false;
    return !f.kills.some((k) => k.victim === slot && k.round === r.number && k.time <= t);
  };
  const slots = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const playerAt = (slot: number, t: number): PlayerState => ({
    slot, present: true, alive: alive(slot, t), team: teamOf(slot), origin: [slot * 100, 0, 0], viewAngles: [0, 0, 0],
    velocity: [0, 0, 0], ducking: false, distance: 0, modelIndex: 0, model: '', sequence: 0, gaitSequence: 3, frame: 0,
    frameRate: 1, animTime: 0, blending: [0, 0], controller: [0, 0, 0, 0], weaponModel: null, weapon: null, effects: 0,
    renderMode: 0, renderAmt: 0, renderFx: 0, skin: 0, body: 0, health: null, armor: null, money: null, hasBomb: false,
    hasDefuser: false, ...(f.state?.(slot, t) ?? {}),
  });
  const tl = {
    info: {
      fileName: 'fake.dem', mapName: 'de_fake', gameDir: 'cstrike', demoProtocol: 5, netProtocol: 48, serverName: '',
      maxClients: 32, recorderSlot: 0, hltv: true, startTime: 0, endTime: f.endTime ?? 2000, frameCount: 0, skyName: '',
    },
    players: slots.map((slot) => ({
      slot, userId: slot, name: `p${slot}`, steamId: null, team: teamOf(slot), isRecorder: false, isBot: false, model: '',
      names: [{ time: 0, name: `p${slot}` }], teams: [{ time: 0, team: teamOf(slot) }], coverage: 1,
    })),
    rounds: f.rounds,
    kills: f.kills,
    shots: f.shots ?? [],
    sounds: [],
    effects: f.effects ?? [],
    chat: [],
    screenFades: [],
    bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    sample: (time: number) => ({ time, frameIndex: 0, players: slots.map((s) => playerAt(s, time)), entities: [], pov: null }),
    playerAt,
    roundAt,
    roundClockAt: () => ({ round: null, phase: 'none' as const, secondsLeft: 0 }),
    teamAt: (slot: number) => teamOf(slot),
    nameAt: (slot: number) => `p${slot}`,
    aliveAt: (team: Team, t: number) => slots.filter((s) => teamOf(s) === team && alive(s, t)),
    recorderHudAt: () => null,
    healthAt: () => null,
    fovAt: f.fovAt ?? (() => null),
  };
  return tl as DemoTimeline;
}

const R1 = round({ number: 1 });  // 200 .. 320, freeze ends 205

// ---------------------------------------------------------------- multi-kills

test('kills within MULTIKILL_GAP make one clip, a bigger gap splits', () => {
  const tl = fakeTimeline({
    rounds: [R1],
    kills: [kill(220, 1, 6), kill(225, 1, 7), kill(225 + MULTIKILL_GAP, 1, 8), kill(225 + MULTIKILL_GAP * 2 + 0.5, 1, 9)],
  });
  const hs = detectHighlights(tl);
  assert.equal(hs.length, 1);
  const h = hs[0];
  assert.equal(h.kind, 'multi');
  assert.deepEqual(h.badges, ['3K']);
  assert.equal(h.kills.length, 3);
  near(h.start, 220 - CLIP_PAD_BEFORE);
  near(h.end, 225 + MULTIKILL_GAP + CLIP_PAD_AFTER);
  assert.equal(h.start, h.autoStart);
  assert.equal(h.end, h.autoEnd);
  assert.deepEqual([h.cuts, h.removed, h.effects], [[], [], []]);
  assert.equal(h.playerName, 'p1');
  assert.equal(h.round, 1);
  assert.equal(h.liveRound, 1);
  near(h.coverage, 1, 0.01);
});

test('two groups in one round give two clips', () => {
  const tl = fakeTimeline({
    rounds: [R1],
    kills: [kill(210, 1, 6), kill(212, 1, 7), kill(250, 1, 8), kill(251, 1, 9)],
  });
  const hs = detectHighlights(tl);
  assert.deepEqual(hs.map((h) => h.badges[0]), ['2K', '2K']);
});

test('five kills are an ACE', () => {
  const tl = fakeTimeline({
    rounds: [R1],
    kills: [6, 7, 8, 9, 10].map((v, i) => kill(220 + i * 3, 1, v)),
  });
  const hs = detectHighlights(tl);
  assert.equal(hs.length, 1);
  assert.deepEqual(hs[0].badges, ['ACE']);
});

test('clips do not start before freeze end - 1 and stay inside the demo', () => {
  const tl = fakeTimeline({
    rounds: [R1],
    kills: [kill(206, 1, 6), kill(207, 1, 7), kill(318.5, 6, 2), kill(319.5, 6, 3)],
    endTime: 320,
  });
  const hs = detectHighlights(tl);
  assert.equal(hs.length, 2);
  near(hs[0].start, R1.freezeEndTime - 1);
  near(hs[1].end, 320);
  const early = fakeTimeline({ rounds: [round({ number: 1, startTime: 0, freezeEndTime: 0.5 })], kills: [kill(1, 1, 6), kill(2, 1, 7)] });
  near(detectHighlights(early)[0].start, 0);
});

// ---------------------------------------------------------------- what does not count

test('team kills, suicides and world kills never count', () => {
  const tl = fakeTimeline({
    rounds: [R1],
    kills: [
      kill(220, 1, 2, { teamKill: true, headshot: true }),
      kill(221, 1, 6, { headshot: false }),
      kill(222, 1, 1, { weapon: 'grenade' }),
      kill(223, 0, 7, { weapon: 'world' }),
    ],
  });
  assert.deepEqual(detectHighlights(tl), []);
});

test('warmup rounds are skipped', () => {
  const tl = fakeTimeline({
    rounds: [round({ number: 1, warmup: true, liveNumber: 0 }), round({ number: 2 })],
    kills: [kill(220, 1, 6), kill(221, 1, 7, { headshot: true }), kill(420, 1, 6), kill(421, 1, 7)],
  });
  const hs = detectHighlights(tl);
  assert.equal(hs.length, 1);
  assert.equal(hs[0].round, 2);
});

// ---------------------------------------------------------------- clutches

// T 2..5 die, leaving slot 1 against CT 8..10 (1v3); then slot 1 kills them.
const clutchKills = () => [
  kill(210, 6, 2), kill(212, 7, 3), kill(214, 6, 4), kill(230, 7, 5),
  kill(222, 1, 6), kill(224, 1, 7),
];

test('a won 1v3 clutch is one clip with the multi-kill badge', () => {
  const kills = [...clutchKills(), kill(237, 1, 8, { headshot: true }), kill(241, 1, 9), kill(244, 1, 10)];
  const tl = fakeTimeline({ rounds: [round({ number: 1, endTime: 245 })], kills });
  const hs = detectHighlights(tl);
  const c = hs.find((h) => h.slot === 1 && h.kind === 'clutch');
  assert.ok(c, 'clutch found');
  assert.deepEqual(c.badges, ['1v3 clutch', '3K']);
  assert.deepEqual(c.kills.map((k) => k.time), [237, 241, 244]);
  assert.deepEqual(c.kills[0].tags, ['headshot']);
  // starts at the clutch moment (230) since the first kill is within CLUTCH_MAX_LEAD
  near(c.start, 230 - CLIP_PAD_BEFORE);
  near(c.end, 245 + CLIP_PAD_AFTER);
  assert.equal(c.id, 'auto:1:1:clutch:237.00');
  // the earlier 2K of slot 1 is its own multi clip (does not overlap)
  const m = hs.find((h) => h.slot === 1 && h.kind === 'multi');
  assert.ok(m);
  assert.deepEqual(m.badges, ['2K']);
});

test('a long wait before the first clutch kill is cut to CLUTCH_MAX_LEAD', () => {
  const kills = [...clutchKills(), kill(280, 1, 8), kill(300, 1, 9), kill(305, 1, 10)];
  const tl = fakeTimeline({ rounds: [round({ number: 1, endTime: 306 })], kills });
  const c = detectHighlights(tl).find((h) => h.kind === 'clutch')!;
  near(c.start, 280 - CLUTCH_MAX_LEAD - CLIP_PAD_BEFORE);
});

test('a lost clutch is no clutch', () => {
  const kills = [...clutchKills(), kill(250, 1, 8), kill(255, 9, 1)];
  const tl = fakeTimeline({ rounds: [round({ number: 1, endTime: 256, winner: 'CT' })], kills });
  assert.ok(!detectHighlights(tl).some((h) => h.kind === 'clutch'));
});

test('a player who dies before the round ends has no clutch even if his team wins', () => {
  const kills = [...clutchKills(), kill(250, 1, 8), kill(255, 9, 1)];
  const tl = fakeTimeline({ rounds: [round({ number: 1, endTime: 290, winner: 'T', reason: '#Target_Bombed' })], kills });
  assert.ok(!detectHighlights(tl).some((h) => h.kind === 'clutch'));
});

test('1v1 clutch counts', () => {
  const kills = [
    kill(210, 1, 6), kill(211, 1, 7), kill(212, 2, 8), kill(213, 3, 9),   // CT 10 left
    kill(220, 10, 2), kill(221, 10, 3), kill(222, 10, 4), kill(223, 10, 5), // T 1 left
    kill(240, 1, 10, { headshot: true }),
  ];
  const tl = fakeTimeline({ rounds: [round({ number: 1, endTime: 240.5 })], kills });
  const c = detectHighlights(tl).find((h) => h.kind === 'clutch')!;
  assert.ok(c);
  assert.equal(c.slot, 1);
  assert.deepEqual(c.badges, ['1v1 clutch']);
  // the earlier 2K (210, 211) is far before the clutch: own clip
  const multi = detectHighlights(tl).filter((h) => h.kind === 'multi' && h.slot === 1);
  assert.equal(multi.length, 1);
});

test('a multi-kill that overlaps the clutch range is merged into it', () => {
  const kills = [
    kill(210, 6, 2), kill(212, 7, 3), kill(214, 6, 4),
    kill(226, 1, 6), kill(229, 1, 7),      // 2K just before the clutch moment
    kill(230, 8, 5),                      // slot 1 alone: 1v3 (8, 9, 10)
    kill(238, 1, 8),
  ];
  const tl = fakeTimeline({ rounds: [round({ number: 1, endTime: 250 })], kills });
  const hs = detectHighlights(tl).filter((h) => h.slot === 1);
  assert.equal(hs.length, 1, hs.map((h) => h.id).join(', '));
  const c = hs[0];
  assert.equal(c.kind, 'clutch');
  // 226 -> 229 -> 238: one group (gaps under MULTIKILL_GAP), all in the clip
  assert.deepEqual(c.badges, ['1v3 clutch', '3K']);
  assert.deepEqual(c.kills.map((k) => k.time), [226, 229, 238]);
  near(c.start, 226 - CLIP_PAD_BEFORE);
  near(c.end, 250 + CLIP_PAD_AFTER);
  assert.equal(c.id, 'auto:1:1:clutch:226.00');
});

test('a clutch without kills (bomb) is "1vN clutch" with the moment as id', () => {
  const kills = [kill(210, 6, 2), kill(212, 7, 3), kill(214, 6, 4), kill(230, 7, 5)];
  const tl = fakeTimeline({ rounds: [round({ number: 1, endTime: 270, reason: '#Target_Bombed' })], kills });
  const c = detectHighlights(tl).find((h) => h.kind === 'clutch')!;
  assert.ok(c);
  assert.deepEqual(c.badges, ['1v5 clutch']);
  assert.deepEqual(c.kills, []);
  assert.equal(c.id, 'auto:1:1:clutch:230.00');
  near(c.start, 227);
  near(c.end, 272);
});

// ---------------------------------------------------------------- special kills

test('a single headshot is special, a plain single kill is not', () => {
  const tl = fakeTimeline({
    rounds: [R1],
    kills: [kill(220, 1, 6, { headshot: true }), kill(260, 2, 7)],
  });
  const hs = detectHighlights(tl);
  assert.equal(hs.length, 1);
  assert.equal(hs[0].kind, 'special');
  assert.deepEqual(hs[0].badges, ['Headshot']);
  assert.deepEqual(hs[0].kills[0].tags, ['headshot']);
  near(hs[0].start, 217);
  near(hs[0].end, 222);
  assert.equal(hs[0].id, 'auto:1:1:special:220.00');
});

test('a headshot inside a multi-kill is not a separate special clip but keeps its tag', () => {
  const tl = fakeTimeline({
    rounds: [R1],
    kills: [kill(220, 1, 6, { headshot: true }), kill(222, 1, 7)],
  });
  const hs = detectHighlights(tl);
  assert.equal(hs.length, 1);
  assert.equal(hs[0].kind, 'multi');
  assert.deepEqual(hs[0].kills.map((k) => k.tags), [['headshot'], []]);
});

// ---------------------------------------------------------------- ids and order

test('ids are stable between runs and highlights are sorted by start, then slot', () => {
  const make = () => fakeTimeline({
    rounds: [R1, round({ number: 2 })],
    kills: [
      kill(420, 7, 1, { headshot: true }),
      kill(230, 2, 8), kill(231, 2, 9),
      kill(220, 6, 3, { headshot: true }), kill(220, 1, 10, { headshot: true }),
    ],
  });
  const a = detectHighlights(make()), b = detectHighlights(make());
  assert.deepEqual(a.map((h) => h.id), b.map((h) => h.id));
  assert.deepEqual(a.map((h) => h.id), [
    'auto:1:1:special:220.00',
    'auto:6:1:special:220.00',
    'auto:2:1:multi:230.00',
    'auto:7:2:special:420.00',
  ]);
  for (const h of a) assert.match(h.id, /^auto:\d+:\d+:(multi|clutch|special):\d+\.\d\d$/);
});

// ---------------------------------------------------------------- kill tags

// A map with one wall: the slab x in [wallX, wallX + thick], everywhere. Floor at z = -36 under x < 1000.
function slabMap(wallX: number, thick: number, floor = true) {
  return {
    traceLine(a: Vec3, b: Vec3) {
      const hits: number[] = [];
      const dx = b[0] - a[0];
      if (dx !== 0) {
        for (const x of [wallX, wallX + thick]) {
          const f = (x - a[0]) / dx;
          if (f > 0 && f < 1) hits.push(f);
        }
        // starting inside the slab
        if (a[0] > wallX && a[0] < wallX + thick) hits.push(0);
      }
      const dz = b[2] - a[2];
      if (floor && dz !== 0) {
        const f = (-36 - a[2]) / dz;
        if (f > 0 && f <= 1) hits.push(f);
      }
      const f = hits.length ? Math.min(...hits) : 1;
      const endPos: Vec3 = [a[0] + dx * f, a[1] + (b[1] - a[1]) * f, a[2] + dz * f];
      return { fraction: f, endPos, normal: f < 1 ? [1, 0, 0] as Vec3 : null };
    },
  };
}

test('wallbang through a thin wall, not through a thick one, not without a map', () => {
  // killer 1 at x=100, victim 6 at x=600
  const k = kill(220, 1, 6, { weapon: 'ak47' });
  const tl = fakeTimeline({ rounds: [R1], kills: [k] });
  assert.ok(killTags(tl, k, slabMap(300, 20)).includes('wallbang'));
  assert.ok(!killTags(tl, k, slabMap(300, 80)).includes('wallbang'), 'too thick for an ak47');
  assert.ok(!killTags(tl, k, slabMap(700, 20)).includes('wallbang'), 'wall behind the victim');
  assert.ok(!killTags(tl, k).includes('wallbang'), 'no map');
  const usp = kill(220, 1, 6, { weapon: 'usp' });
  assert.ok(!killTags(fakeTimeline({ rounds: [R1], kills: [usp] }), usp, slabMap(300, 30)).includes('wallbang'), 'usp gets through 15');
  const knife = kill(220, 1, 6, { weapon: 'knife' });
  assert.ok(!killTags(fakeTimeline({ rounds: [R1], kills: [knife] }), knife, slabMap(300, 10)).includes('wallbang'));
});

test('noscope from HLTV fov: 90 around the shot yes, scoped no, unknown no', () => {
  const k = kill(220, 1, 6, { weapon: 'awp' });
  const shots: ShotEvent[] = [{ time: 220, slot: 1, weapon: 'awp', origin: [100, 0, 0], angles: [0, 0, 0] }];
  const at = (fov: (t: number) => number | null) => killTags(fakeTimeline({ rounds: [R1], kills: [k], shots, fovAt: (_s, t) => fov(t) }), k);
  assert.ok(at(() => 90).includes('noscope'));
  assert.ok(!at((t) => (t < 219.99 ? 40 : 90)).includes('noscope'), 'scoped before the shot');
  // the scope message arrives in the kill's frame (HLTV lag): still scoped
  assert.ok(!at((t) => (t >= 220 && t < 220.05 ? 40 : 90)).includes('noscope'), 'late scope message');
  assert.ok(!at(() => null).includes('noscope'), 'no fov data');
  const ak = kill(220, 1, 6, { weapon: 'ak47' });
  assert.ok(!killTags(fakeTimeline({ rounds: [R1], kills: [ak], fovAt: () => 90 }), ak).includes('noscope'));
});

test('through smoke: a grown cloud on the line counts, one off the line or gone does not', () => {
  const k = kill(220, 1, 6);
  const smoke = (time: number, x: number, y: number): EffectEvent => ({ time, type: 'smoke', origin: [x, y, -36], data: { bparam2: 0 } });
  const tags = (fx: EffectEvent[]) => killTags(fakeTimeline({ rounds: [R1], kills: [k], effects: fx }), k);
  assert.ok(tags([smoke(212, 350, 0)]).includes('smoke'));
  assert.ok(!tags([smoke(212, 350, 400)]).includes('smoke'), 'off the line');
  assert.ok(!tags([smoke(219.5, 350, 0)]).includes('smoke'), 'not grown yet');
  assert.ok(!tags([smoke(190, 350, 0)]).includes('smoke'), 'gone');
});

test('jump shot: jump animation, falling arc and no ground', () => {
  const k = kill(220, 1, 6);
  // slot 1 jumps at 219.7: z = 268 t - 400 t^2 above standing height
  const jump = (slot: number, t: number): Partial<PlayerState> | null => {
    if (slot !== 1) return null;
    const dt = t - 219.7;
    if (dt < 0 || dt > 0.67) return null;
    const z = 268 * dt - 400 * dt * dt;
    return { origin: [100, 0, z], gaitSequence: 6, velocity: [0, 0, 268 - 800 * dt] };
  };
  const tl = fakeTimeline({ rounds: [R1], kills: [k], state: jump });
  assert.ok(killTags(tl, k, slabMap(5000, 10)).includes('jump'));
  assert.ok(killTags(tl, k).includes('jump'), 'without a map');
  // on the ground with the jump animation still playing: no
  const landed = fakeTimeline({ rounds: [R1], kills: [k], state: (s) => (s === 1 ? { gaitSequence: 6 } : null) });
  assert.ok(!killTags(landed, k, slabMap(5000, 10)).includes('jump'));
  assert.ok(!killTags(landed, k).includes('jump'));
  // in the air without the jump animation (ladder, fall): no
  const noGait = fakeTimeline({ rounds: [R1], kills: [k], state: (s, t) => { const j = jump(s, t); return j ? { ...j, gaitSequence: 3 } : null; } });
  assert.ok(!killTags(noGait, k, slabMap(5000, 10)).includes('jump'));
});

test('a special kill with several tags lists the badges in SPECIAL_KILLS order', () => {
  const k = kill(220, 1, 6, { weapon: 'awp', headshot: true });
  const shots: ShotEvent[] = [{ time: 220, slot: 1, weapon: 'awp', origin: [100, 0, 0], angles: [0, 0, 0] }];
  const tl = fakeTimeline({ rounds: [R1], kills: [k], shots, fovAt: () => 90 });
  const hs = detectHighlights(tl, slabMap(300, 20));
  assert.equal(hs.length, 1);
  assert.deepEqual(hs[0].badges, ['Headshot', 'Wallbang', 'Noscope']);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
