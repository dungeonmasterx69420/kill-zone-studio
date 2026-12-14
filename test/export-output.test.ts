// Unit tests for what an export makes (src/clips/output.ts): the sizes, frame rates and quality
// steps, the HUD of a whole export, the view of a vertical picture, what is offered when the
// encoder refuses a format, saved settings, and the HUD's size on a tall picture
// (src/hud/hudlogic.ts). Run with:  node test/export-output.test.ts
import assert from 'node:assert/strict';
import type { RenderClip, RenderJob } from '../src/highlights/types.ts';
import { DEFAULT_OUTPUT } from '../src/highlights/types.ts';
import { avcLevel, avcMaxBitrate, MAX_VIDEO_BITRATE, parseAvcC, raiseAvcLevel, videoBitrate, videoTimescale } from '../src/clips/mp4/codec.ts';
import {
  degreesAcross, formatOffered, HUD_MODES, hudForMode, isVertical, nearestOffered, nothingOffered, OUTPUT_FPS, OUTPUT_SIZES, outputText,
  QUALITY_STEPS, qualityStep, readOutput, sizeOf, sizeOffered, supportKey, thumbSize, VIEW_STEPS, viewWiden,
} from '../src/clips/output.ts';
import { planJob } from '../src/clips/plan.ts';
import { hudLines, hudScale } from '../src/hud/hudlogic.ts';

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
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a}`);

// ---------------------------------------------------------------- sizes and frame rates

test('sizes: up to 4K, both 4:3 sizes, both vertical sizes, each with its shape', () => {
  const list = OUTPUT_SIZES.map((s) => `${s.width}x${s.height}:${s.shape}`);
  assert.deepEqual(list, [
    '1280x720:wide', '1920x1080:wide', '2560x1440:wide', '3840x2160:wide',
    '1440x1080:classic', '2880x2160:classic', '1080x1920:vertical', '2160x3840:vertical',
  ]);
  for (const s of OUTPUT_SIZES) {
    assert.equal(s.width % 2, 0, `${s.label} is even wide`);
    assert.equal(s.height % 2, 0, `${s.label} is even high`);
    const r = s.width / s.height;
    near(r, s.shape === 'wide' ? 16 / 9 : s.shape === 'classic' ? 4 / 3 : 9 / 16, 1e-9, s.label);
    assert.equal(isVertical(s), s.shape === 'vertical');
    assert.ok(s.label.startsWith(`${s.width} x ${s.height}`), s.label);
  }
  assert.ok(OUTPUT_SIZES.filter((s) => s.shape === 'vertical').every((s) => s.label.includes('vertical')));
  assert.ok(OUTPUT_SIZES.filter((s) => s.shape === 'classic').every((s) => s.label.includes('4:3')));
  assert.equal(sizeOf(1920, 1080)?.label, '1920 x 1080');
  assert.equal(sizeOf(1000, 1000), null);
});

test('frame rates: 30 to 240, each a whole number of track units', () => {
  assert.deepEqual([...OUTPUT_FPS], [30, 60, 120, 240]);
  for (const fps of OUTPUT_FPS) {
    const scale = videoTimescale(fps);
    assert.equal(scale % fps, 0, `${fps} fps divides ${scale}`);
  }
  assert.equal(outputText({ width: 1080, height: 1920, fps: 120 }), '1080 x 1920, 120 fps');
});

// ---------------------------------------------------------------- quality

test('quality: three steps, the first is what exports had before, each doubles the bit rate', () => {
  assert.deepEqual(QUALITY_STEPS.map((q) => q.crf), [18, 12, 6]);
  assert.equal(QUALITY_STEPS[0].crf, DEFAULT_OUTPUT.crf);
  assert.equal(videoBitrate(1920, 1080, 60, 18), 20e6);
  assert.equal(videoBitrate(1920, 1080, 60, 12), 40e6);
  assert.equal(videoBitrate(1920, 1080, 60, 6), 80e6);
  assert.equal(videoBitrate(1920, 1080, 30, 6), 48e6);
  assert.equal(qualityStep(18), 18);
  assert.equal(qualityStep(13), 12);
  assert.equal(qualityStep(0), 6);
  assert.equal(qualityStep(40), 18);
  assert.equal(qualityStep('12'), 18);
  assert.equal(qualityStep(NaN), 18);
});

test('bit rate: never above the limit, and the declared level always allows it', () => {
  assert.equal(MAX_VIDEO_BITRATE, 240e6);
  for (const s of OUTPUT_SIZES) {
    for (const fps of OUTPUT_FPS) {
      for (const q of QUALITY_STEPS) {
        const rate = videoBitrate(s.width, s.height, fps, q.crf);
        assert.ok(rate <= MAX_VIDEO_BITRATE, `${s.label} ${fps} ${q.label}: ${rate}`);
        for (const profile of ['high', 'main', 'baseline'] as const) {
          const level = avcLevel(s.width, s.height, fps, rate, profile);
          assert.ok(rate <= avcMaxBitrate(level, profile), `${s.label} ${fps} ${q.label} ${profile}: ${rate} at level ${level}`);
          // the picture itself fits the level too
          assert.ok(level >= avcLevel(s.width, s.height, fps, 0, profile));
        }
      }
    }
  }
  // the limit is reached where the old one of 120 Mbit/s cut the rate short
  assert.equal(videoBitrate(3840, 2160, 240, 18), 157_130_000);
  assert.equal(videoBitrate(3840, 2160, 120, 6), 240e6);
  // what exports made before is unchanged
  assert.equal(videoBitrate(1920, 1080, 30), 12e6);
  assert.equal(videoBitrate(1280, 720, 60), 10_890_000);
  assert.equal(videoBitrate(1440, 1080, 60), 16_120_000);
});

test('levels: what each new format declares', () => {
  const level = (w: number, h: number, fps: number) => avcLevel(w, h, fps, videoBitrate(w, h, fps), 'high');
  assert.equal(level(1920, 1080, 120), 51);
  assert.equal(level(1920, 1080, 240), 52);
  assert.equal(level(2560, 1440, 60), 51);
  assert.equal(level(3840, 2160, 30), 51);
  assert.equal(level(3840, 2160, 60), 52);
  assert.equal(level(3840, 2160, 120), 60);
  assert.equal(level(3840, 2160, 240), 61);
  assert.equal(level(1080, 1920, 60), 42);
  assert.equal(level(2160, 3840, 60), 52);
  assert.equal(avcMaxBitrate(51), 300e6);
  assert.equal(avcMaxBitrate(51, 'main'), 240e6);
  assert.equal(avcMaxBitrate(99), 0);
});

test('level: a record that declares too little is raised, in the record and in its parameter set', () => {
  // High profile, level 4.2, one SPS of 8 bytes and one PPS of 4
  const make = () => Uint8Array.from([
    1, 0x64, 0x00, 42, 0xff, 0xe1, 0, 8, 0x67, 0x64, 0x00, 42, 0xac, 0xd9, 0x40, 0x78, 1, 0, 4, 0x68, 0xeb, 0xe3, 0xcb,
  ]);
  const up = raiseAvcLevel(make(), 52);
  assert.equal(parseAvcC(up)?.level, 52);
  assert.equal(up[11], 52, 'level_idc of the SPS');
  // everything else is as it was
  const was = make();
  for (let i = 0; i < was.length; i++) if (i !== 3 && i !== 11) assert.equal(up[i], was[i], `byte ${i}`);
  assert.equal(parseAvcC(up)?.sps, 1);
  assert.equal(parseAvcC(up)?.pps, 1);
  // a record that declares enough, or more, is left alone
  assert.deepEqual(raiseAvcLevel(make(), 42), make());
  assert.deepEqual(raiseAvcLevel(make(), 31), make());
  // something that is not an avcC is returned as it is
  assert.deepEqual(raiseAvcLevel(Uint8Array.from([0, 1, 2]), 52), Uint8Array.from([0, 1, 2]));
  assert.deepEqual(raiseAvcLevel(Uint8Array.from([2, 0x64, 0, 42, 0xff, 0xe1, 0, 8]), 52), Uint8Array.from([2, 0x64, 0, 42, 0xff, 0xe1, 0, 8]));
  // a record cut short does not throw
  assert.equal(raiseAvcLevel(make().slice(0, 9), 61)[3], 61);
});

// ---------------------------------------------------------------- HUD of the whole export

test('hud rule: only takes parts away', () => {
  assert.deepEqual(HUD_MODES.map((m) => m.id), ['edit', 'feed', 'off']);
  const all = { status: true, killFeed: true, crosshair: true };
  assert.deepEqual(hudForMode(all, 'edit'), all);
  assert.deepEqual(hudForMode(all, undefined), all);
  assert.deepEqual(hudForMode(all, 'feed'), { status: false, killFeed: true, crosshair: true });
  assert.deepEqual(hudForMode(all, 'off'), { status: false, killFeed: false, crosshair: false });
  // a part the clip's own HUD effect hides stays hidden
  const noFeed = { status: true, killFeed: false, crosshair: true };
  assert.deepEqual(hudForMode(noFeed, 'feed'), { status: false, killFeed: false, crosshair: true });
  assert.deepEqual(hudForMode(noFeed, 'edit'), noFeed);
});

let ids = 0;
function clip(over: Partial<RenderClip> = {}): RenderClip {
  const n = ids++;
  return { id: `h${n}#0`, highlightId: `h${n}`, slot: 1, demoStart: 100, demoEnd: 110, killTimes: [], effects: [], transitionIn: { type: 'cut', duration: 0 }, ...over };
}
function job(clips: RenderClip[], output: Partial<RenderJob['output']> = {}): RenderJob {
  return { name: 'x', demoPath: 'x.dem', clips, output: { width: 1920, height: 1080, fps: 60, crf: 18, ...output } };
}

test('hud rule: the plan applies it to every frame, on top of the clip\'s HUD effects', () => {
  const hideStatus = clip({ effects: [{ id: 'e1', type: 'hud', start: 102, end: 104, hud: false, killFeed: true, crosshair: true }] });
  const hud = (j: RenderJob, t: number) => planJob(j).at(t).layers[0].hud;
  // as edited: the effect decides inside its span
  assert.deepEqual(hud(job([hideStatus]), 1), { status: true, killFeed: true, crosshair: true });
  assert.deepEqual(hud(job([hideStatus]), 3), { status: false, killFeed: true, crosshair: true });
  // kill feed and crosshair only: no status anywhere
  assert.deepEqual(hud(job([hideStatus], { hud: 'feed' }), 1), { status: false, killFeed: true, crosshair: true });
  assert.deepEqual(hud(job([hideStatus], { hud: 'feed' }), 3), { status: false, killFeed: true, crosshair: true });
  // off: nothing, whatever the effect says
  const showAll = clip({ effects: [{ id: 'e2', type: 'hud', start: 100, end: 110, hud: true, killFeed: true, crosshair: true }] });
  assert.deepEqual(hud(job([showAll], { hud: 'off' }), 5), { status: false, killFeed: false, crosshair: false });
  // both layers of a transition
  const two = job([clip(), clip({ transitionIn: { type: 'fade', duration: 0.6 } })], { hud: 'off' });
  const mid = planJob(two).at(9.7);
  assert.ok(mid.transition, 'in the transition');
  for (const l of mid.layers) assert.deepEqual(l.hud, { status: false, killFeed: false, crosshair: false });
  // the samples of a blurred frame follow the same rule
  const plan = planJob(job([clip()], { hud: 'feed' }));
  assert.equal(plan.sampleLayer(plan.at(2).layers[0], 1.99).hud.status, false);
});

test('hud rule: a camera that is not first person still has no crosshair', () => {
  const path = clip({ effects: [{ id: 'c', type: 'camera', mode: 'path', slot: 0, start: 100, end: 110, keys: [{ id: 'k', time: 100, origin: [0, 0, 0], angles: [0, 0, 0], fov: 90 }] }] });
  assert.deepEqual(planJob(job([path], { hud: 'feed' })).at(1).layers[0].hud, { status: false, killFeed: true, crosshair: false });
});

// ---------------------------------------------------------------- the view of a vertical picture

test('view: only a vertical picture is widened', () => {
  assert.deepEqual(VIEW_STEPS.map((v) => v.id), ['game', 'wide', 'widest']);
  assert.equal(VIEW_STEPS[0].widen, 1);
  assert.equal(viewWiden({ width: 1080, height: 1920 }), 1);
  assert.equal(viewWiden({ width: 1080, height: 1920, view: 'game' }), 1);
  near(viewWiden({ width: 1080, height: 1920, view: 'wide' }), 4 / 3);
  near(viewWiden({ width: 2160, height: 3840, view: 'widest' }), 16 / 9);
  // a wide or 4:3 picture keeps the game's angle whatever the setting says
  assert.equal(viewWiden({ width: 1920, height: 1080, view: 'widest' }), 1);
  assert.equal(viewWiden({ width: 1440, height: 1080, view: 'wide' }), 1);
  // the preview drawn into a view of another shape decides by that shape
  assert.equal(viewWiden({ width: 800, height: 450, view: 'widest' }), 1);
  near(viewWiden({ width: 356, height: 632, view: 'widest' }), 16 / 9);
});

test('view: the angles each step shows', () => {
  // the game: 90 across at 4:3, about 106 at 16:9
  near(degreesAcross(1440, 1080), 90, 1e-9);
  near(degreesAcross(1920, 1080), 106.26, 0.01);
  // vertical: the middle 46 degrees, then 59, then 74 (the game's own height, turned on its side)
  near(degreesAcross(1080, 1920), 45.75, 0.01);
  near(degreesAcross(1080, 1920, 4 / 3), 58.72, 0.01);
  near(degreesAcross(1080, 1920, 16 / 9), 73.74, 0.01);
  // at the widest step the picture is as tall as a 16:9 game picture is wide
  const tall = (2 * Math.atan(0.75 * (16 / 9)) * 180) / Math.PI;
  near(tall, degreesAcross(1920, 1080), 1e-9);
});

// ---------------------------------------------------------------- what the encoder takes

function support(refused: (w: number, h: number, fps: number) => boolean): Map<string, boolean> {
  const m = new Map<string, boolean>();
  for (const s of OUTPUT_SIZES) for (const fps of OUTPUT_FPS) m.set(supportKey(s.width, s.height, fps), !refused(s.width, s.height, fps));
  return m;
}

test('offered: what the encoder has not refused', () => {
  const none = new Map<string, boolean>();
  assert.equal(formatOffered(none, 3840, 2160, 240), true, 'not asked yet');
  assert.equal(nothingOffered(none), false);
  // a hardware encoder that stops at level 5.1: 4K at 30 only, 1080p up to 120
  const hw = support((w, h, fps) => avcLevel(w, h, fps) > 51);
  assert.equal(formatOffered(hw, 3840, 2160, 30), true);
  assert.equal(formatOffered(hw, 3840, 2160, 60), false);
  assert.equal(formatOffered(hw, 1920, 1080, 120), true);
  assert.equal(formatOffered(hw, 1920, 1080, 240), false);
  assert.equal(sizeOffered(hw, 3840, 2160), true);
  assert.equal(nothingOffered(hw), false);
  // an encoder that cannot do 4K at all
  const small = support((w, h) => w * h > 2560 * 1440);
  assert.equal(sizeOffered(small, 3840, 2160), false);
  assert.equal(sizeOffered(small, 2160, 3840), false);
  assert.equal(sizeOffered(small, 2560, 1440), true);
  // no encoder: everything was refused, which means "do not grey anything out"
  const dead = support(() => true);
  assert.equal(nothingOffered(dead), true);
});

test('offered: the nearest format that works', () => {
  const hw = support((w, h, fps) => avcLevel(w, h, fps) > 51);
  const o = (width: number, height: number, fps: number) => ({ width, height, fps, crf: 12 });
  // fine as it is
  assert.deepEqual(nearestOffered(hw, o(1920, 1080, 120)), o(1920, 1080, 120));
  // the same size at the highest rate that works and is not above the one asked for
  assert.deepEqual(nearestOffered(hw, o(3840, 2160, 120)), o(3840, 2160, 30));
  assert.deepEqual(nearestOffered(hw, o(1920, 1080, 240)), o(1920, 1080, 120));
  // a size that does not work at all: 1920 x 1080
  const small = support((w, h) => w * h > 2560 * 1440);
  assert.deepEqual(nearestOffered(small, o(3840, 2160, 60)), o(1920, 1080, 60));
  // only higher rates work: the lowest of them
  const odd = support((w, _h, fps) => w === 1280 && fps < 120);
  assert.deepEqual(nearestOffered(odd, o(1280, 720, 30)), o(1280, 720, 120));
  // nothing known, or no encoder at all: left alone
  assert.deepEqual(nearestOffered(new Map(), o(3840, 2160, 240)), o(3840, 2160, 240));
  assert.deepEqual(nearestOffered(support(() => true), o(3840, 2160, 240)), o(3840, 2160, 240));
});

// ---------------------------------------------------------------- saved settings

test('saved settings: what 1.6 saved comes back as it was', () => {
  assert.deepEqual(readOutput({ width: 1920, height: 1080, fps: 60, crf: 18 }), { width: 1920, height: 1080, fps: 60, crf: 18 });
  assert.deepEqual(readOutput({ width: 1280, height: 720, fps: 30, crf: 18, samples: 64 }), { width: 1280, height: 720, fps: 30, crf: 18, samples: 64 });
  assert.deepEqual(readOutput({ width: 1440, height: 1080, fps: 60, crf: 18, samples: 16 }), { width: 1440, height: 1080, fps: 60, crf: 18, samples: 16 });
});

test('saved settings: missing or unknown fields get their defaults', () => {
  assert.deepEqual(readOutput(null), DEFAULT_OUTPUT);
  assert.deepEqual(readOutput('nonsense'), DEFAULT_OUTPUT);
  assert.deepEqual(readOutput({}), DEFAULT_OUTPUT);
  // a size that is not on the list: the default size, the rest kept
  assert.deepEqual(readOutput({ width: 1000, height: 1000, fps: 120, crf: 6 }), { width: 1920, height: 1080, fps: 120, crf: 6 });
  // width and height are only taken together
  assert.deepEqual(readOutput({ width: 1280, height: 1080, fps: 30 }), { width: 1920, height: 1080, fps: 30, crf: 18 });
  assert.deepEqual(readOutput({ width: 1080, height: 1920, fps: 25, crf: 'high', samples: 5, hud: 'none', view: 'fish' }), { width: 1080, height: 1920, fps: 60, crf: 18 });
  // the new fields
  assert.deepEqual(readOutput({ width: 1080, height: 1920, fps: 240, crf: 12, samples: 32, hud: 'feed', view: 'widest' }),
    { width: 1080, height: 1920, fps: 240, crf: 12, samples: 32, hud: 'feed', view: 'widest' });
  // the defaults of the new fields are not written out
  assert.deepEqual(readOutput({ width: 1080, height: 1920, fps: 60, crf: 18, hud: 'edit', view: 'game' }), { width: 1080, height: 1920, fps: 60, crf: 18 });
});

// ---------------------------------------------------------------- the HUD on a tall picture

test('hud size: wide and 4:3 pictures are measured by their height, as before', () => {
  for (const [w, h] of [[1920, 1080], [1280, 720], [1440, 1080], [2560, 1440], [3840, 2160], [2880, 2160], [800, 600], [640, 480]]) {
    assert.equal(hudScale(w, h, 1), h / 600, `${w}x${h}`);
    const k = hudScale(w, h, 1);
    // the same numbers the HUD had before there were vertical pictures
    assert.equal(hudLines(w / k, h / k), h / k, `${w}x${h} lines`);
  }
  assert.equal(hudScale(1920, 1080, 2), 3.6);
  assert.equal(hudScale(1920, 1080, 0), 1.8);
});

test('hud size: a vertical picture is measured by its width, and laid out as an 800 wide screen', () => {
  for (const [w, h] of [[1080, 1920], [2160, 3840], [356, 632], [360, 640]]) {
    const k = hudScale(w, h, 1);
    assert.equal(k, w / 800, `${w}x${h}`);
    near(w / k, 800, 1e-9);
    near(h / k, (800 * h) / w, 1e-9);
    // fonts and panels are those of the 800 x 600 game, exactly (the font tables step at 600)
    assert.equal(hudLines(w / k, h / k), 600, `${w}x${h} lines`);
  }
  // the HUD of 1080 x 1920 is as large as on a 1080 x 810 picture, not 3.2 times the game's
  assert.equal(hudScale(1080, 1920), 1.35);
  assert.equal(hudScale(1080, 810), 1.35);
});

// ---------------------------------------------------------------- the small picture of an export

test('small picture: tall for a vertical frame', () => {
  assert.deepEqual(thumbSize(1920, 1080), { width: 256, height: 144 });
  assert.deepEqual(thumbSize(1440, 1080), { width: 256, height: 144 });
  assert.deepEqual(thumbSize(1080, 1920), { width: 144, height: 256 });
  assert.deepEqual(thumbSize(2160, 3840), { width: 144, height: 256 });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
