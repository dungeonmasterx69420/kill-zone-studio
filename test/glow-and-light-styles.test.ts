// Lamp glows and switched lights as the game draws them.  node test/glow-and-light-styles.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glowBlend } from '../src/render/effects.ts';
import { lightStyleScale } from '../src/render/map/lightmap.ts';

const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) <= eps;

test('a glow fades with distance and keeps its size on screen', () => {
  const close = glowBlend(100, 1, 0);
  assert.equal(close.brightness, 1, 'within about 138 units: full');
  assert.ok(near(close.scale, 0.5));
  const mid = glowBlend(200, 1, 0);
  assert.ok(near(mid.brightness, 19000 / 40000));
  assert.ok(near(mid.scale, 1), 'at 200 units the sprite has its own size');
  const far = glowBlend(600, 1, 0);
  assert.ok(near(far.brightness, 19000 / 360000), 'the lamp on de_tuscan seen from 600 units: about a twentieth');
  assert.ok(near(far.scale, 3), 'three times as large in the world, the same on screen');
  assert.equal(glowBlend(5000, 1, 0).brightness, 0.05, 'never below 5 %');
});

test('a glow behind something is not drawn; a constant glow does not fade', () => {
  assert.equal(glowBlend(600, 0.5, 0).brightness, 0, 'half the way blocked');
  assert.ok(glowBlend(600, 0.99, 0).brightness > 0, 'the last 6 units inside the lamp do not count (8 allowed)');
  assert.equal(glowBlend(600, 0.98, 0).brightness, 0, '12 units blocked: hidden');
  assert.deepEqual(glowBlend(600, 1, 14), { brightness: 1, scale: 1 });
});

test('light styles: "m" is normal, "a" is off, no pattern is almost normal', () => {
  assert.equal(lightStyleScale('m'), 1);
  assert.equal(lightStyleScale('a'), 0);
  assert.ok(near(lightStyleScale(''), 256 / 264));
  assert.ok(near(lightStyleScale('z'), (25 * 22) / 264));
  assert.ok(near(lightStyleScale('am'), 0.5), 'a flickering light is steady at its mean');
});
