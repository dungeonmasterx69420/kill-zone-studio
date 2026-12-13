// What the recorder's own view takes from the demo: the punch angle in a weapon event, the view bob
// in a recorded frame, and how long a one-frame effect stays.  node test/first-person.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventPunch, recordedBob } from '../src/demo/finalize.ts';
import { oneFrameTime, smokeAlpha } from '../src/render/effects.ts';
import { skyLightFromEntities } from '../src/render/light.ts';
import { shellThrow } from '../src/render/shotsim.ts';
import type { ShotEvent } from '../src/contract/types.ts';

test('the Galil and the Famas send their punch angle times ten million, the others times a hundred', () => {
  assert.deepEqual(eventPunch('ak47', [-78, -23]), [-0.78, -0.23]);
  const galil = eventPunch('galil', [-9036865, -4066162]);
  assert.ok(Math.abs(galil[0] + 0.9036865) < 1e-9 && Math.abs(galil[1] + 0.4066162) < 1e-9, 'the recorded punch of that shot was -0.904, -0.407');
  assert.ok(Math.abs(eventPunch('famas', [-35000000, 0])[0] + 3.5) < 1e-9);
});

test('the view bob is read from the recorded eye height and kept to what the speed allows', () => {
  assert.equal(recordedBob(0, 1 / 32), 0, 'standing still: none');
  assert.ok(Math.abs(recordedBob(250, 1.5 + 1 / 32) - 1.5) < 1e-6, 'running: as recorded');
  assert.equal(recordedBob(250, 9), 2.5, 'the death camera rising is not bob');
  assert.equal(recordedBob(250, -15), -1, 'a crouch going down is not bob');
  assert.equal(recordedBob(0, -15), 0, 'crouching on the spot: none');
  assert.equal(recordedBob(900, 30), 4, 'never above the game\'s limit');
});

test('a one-frame effect stays one frame, and at least the game\'s hundredth of a second', () => {
  assert.equal(oneFrameTime(1 / 60), 1 / 60);
  assert.equal(oneFrameTime(1 / 30), 1 / 30);
  assert.equal(oneFrameTime(1 / 240), 0.01, 'slow motion: the flash lives 0.01 s of demo time');
  assert.equal(oneFrameTime(0), 1 / 60, 'a paused frame');
  assert.equal(oneFrameTime(3), 1 / 60, 'after a seek');
  assert.equal(oneFrameTime(-1), 1 / 60, 'playing backwards');
});

test('the sun keeps its colour: what the map sets is not capped before the hue is taken', () => {
  // de_mirage: a full red, so the game's own number for it goes past 255
  const sky = skyLightFromEntities([{ classname: 'light_environment', _light: '255 152 117 200', angles: '0 50 0', pitch: '-60' }]);
  assert.ok(sky);
  assert.ok(Math.abs(sky.color[0] - 370) < 1, `red ${sky.color[0]}`);
  assert.ok(Math.abs(sky.color[1] / sky.color[0] - 0.733) < 0.005, 'green stays at 0.73 of red');
  assert.ok(Math.abs(sky.color[2] / sky.color[0] - 0.626) < 0.005, 'blue stays at 0.63 of red');
});

test('each weapon throws its shell the game\'s way; bolt action and pump throw none with the shot', () => {
  const shot = (weapon: string, more: Partial<ShotEvent> = {}): ShotEvent => ({ time: 0, slot: 1, weapon, origin: [0, 0, 0], angles: [0, 0, 0], ...more });
  assert.equal(shellThrow(shot('ak47'))?.side, -1, 'to the left of the shooter');
  assert.equal(shellThrow(shot('famas'))?.side, 1, 'one of the four the game throws to the right');
  assert.deepEqual([shellThrow(shot('usp'))?.scale, shellThrow(shot('usp'))?.lift], [0.5, 45]);
  assert.equal(shellThrow(shot('elite'))?.port, 3);
  assert.deepEqual([shellThrow(shot('elite', { leftHand: true }))?.port, shellThrow(shot('elite', { leftHand: true }))?.side], [2, 1]);
  for (const w of ['awp', 'scout', 'm3', 'knife']) assert.equal(shellThrow(shot(w)), null, w);
});

test('a smoke puff stays at 190 of 255 and is gone when the game\'s frame count says so', () => {
  assert.equal(smokeAlpha(0, 20), 190 / 255, 'no fade in');
  assert.equal(smokeAlpha(15, 20), 190 / 255, 'full until five seconds before its end');
  assert.ok(smokeAlpha(16, 20) > 0.1 && smokeAlpha(16, 20) < 0.2, 'nearly gone at 16 s');
  assert.equal(smokeAlpha(16.3, 20), 0, 'a thrown puff is gone 16.2 s after the burst');
  assert.equal(smokeAlpha(25, 30), 190 / 255);
  assert.ok(smokeAlpha(25.6, 30) > 0 && smokeAlpha(25.8, 30) === 0, 'a staying puff is gone after 25.7 s');
});
