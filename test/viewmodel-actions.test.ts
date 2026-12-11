// First-person actions worked out from a player's model animation and shots (src/render/vmactions.ts).
//   node test/viewmodel-actions.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionAt, buildVmActions } from '../src/render/vmactions.ts';
import type { PlayerAnimEvent, ShotEvent, SoundEvent } from '../src/contract/types.ts';

const MODEL = 'models/player/leet/leet.mdl';
const LABELS = ['dummy', 'ref_aim_ak47', 'ref_reload_ak47', 'ref_aim_grenade', 'ref_shoot_grenade', 'ref_aim_knife',
  'ref_shoot_knife', 'ref_aim_c4', 'ref_shoot_c4', 'ref_shoot_ak47', 'ref_aim_shotgun', 'ref_reload_shotgun'];
const seq = (name: string) => LABELS.indexOf(name);
const ev = (time: number, name: string, weaponModel: string | null, seen = true): PlayerAnimEvent =>
  ({ time, sequence: seq(name), model: MODEL, weaponModel, seen });
const shot = (time: number, weapon: string, slot = 3): ShotEvent => ({ time, slot, weapon, origin: [0, 0, 0], angles: [0, 0, 0] });
const labels = () => LABELS;

test('weapon switch draws, reload and shots follow the held weapon', () => {
  const a = buildVmActions(3, [
    ev(1, 'ref_aim_knife', 'models/p_knife.mdl', false),
    ev(2, 'ref_aim_ak47', 'models/p_ak47.mdl'),
    ev(3.5, 'ref_shoot_ak47', 'models/p_ak47.mdl'),
    ev(4, 'ref_reload_ak47', 'models/p_ak47.mdl'),
  ], [shot(3.5, 'ak47'), shot(3.6, 'ak47'), shot(9, 'ak47', 4)], [], labels)!;
  assert.deepEqual(a.map((x) => [x.time, x.kind, x.weaponModel]), [
    [1, 'idle', 'models/p_knife.mdl'], [2, 'draw', 'models/p_ak47.mdl'], [3.5, 'shoot', 'models/p_ak47.mdl'],
    [3.6, 'shoot', 'models/p_ak47.mdl'], [4, 'reload', 'models/p_ak47.mdl'],
  ]);
  assert.equal(a[4].n, 2, 'two shots fired before the reload');
  assert.equal(actionAt(a, 3.55), 2);
  assert.equal(actionAt(a, 0.5), -1);
});

test('back into view is not a weapon switch', () => {
  const a = buildVmActions(3, [ev(1, 'ref_aim_knife', 'models/p_knife.mdl'), ev(5, 'ref_aim_ak47', 'models/p_ak47.mdl', false)], [], [], labels)!;
  assert.deepEqual(a.map((x) => x.kind), ['idle', 'idle']);
});

test('grenade throws know whether another grenade follows', () => {
  const a = buildVmActions(3, [
    ev(1, 'ref_aim_grenade', 'models/p_flashbang.mdl', false),
    ev(2, 'ref_shoot_grenade', 'models/p_flashbang.mdl'),
    ev(2.8, 'ref_aim_grenade', 'models/p_flashbang.mdl'),
    ev(4, 'ref_shoot_grenade', 'models/p_flashbang.mdl'),
    ev(4.7, 'ref_aim_ak47', 'models/p_ak47.mdl'),
  ], [], [], labels)!;
  const throws = a.filter((x) => x.kind === 'throw');
  assert.deepEqual(throws.map((x) => [x.time, x.more]), [[2, true], [4, false]]);
  assert.equal(a.at(-1)!.kind, 'draw');
});

test('knife swings alternate, a stab sound makes a stab', () => {
  const stab: SoundEvent = { time: 3.2, entity: 3, channel: 1, sample: 'weapons/knife_stab.wav', volume: 1, attenuation: 0.8, pitch: 100, origin: null, stop: false, local: false };
  const a = buildVmActions(3, [
    ev(1, 'ref_aim_knife', 'models/p_knife.mdl', false),
    ev(2, 'ref_shoot_knife', 'models/p_knife.mdl'),
    ev(2.4, 'ref_shoot_knife', 'models/p_knife.mdl'),
    ev(3.1, 'ref_shoot_knife', 'models/p_knife.mdl'),
  ], [shot(2, 'knife')], [stab], labels)!;
  assert.deepEqual(a.map((x) => [x.kind, x.n]), [['idle', 0], ['knife', 0], ['knife', 1], ['stab', 2]]);
});

test('letting go of the bomb button goes back to idle', () => {
  const a = buildVmActions(3, [
    ev(1, 'ref_aim_c4', 'models/p_c4.mdl', false), ev(2, 'ref_shoot_c4', 'models/p_c4.mdl'), ev(3, 'ref_aim_c4', 'models/p_c4.mdl'),
  ], [], [], labels)!;
  assert.deepEqual(a.map((x) => [x.time, x.kind]), [[1, 'idle'], [2, 'plant'], [3, 'idle']]);
});

test('shotgun reload counts the shells fired since the last one', () => {
  const a = buildVmActions(3, [
    ev(1, 'ref_aim_shotgun', 'models/p_m3.mdl', false), ev(5, 'ref_reload_shotgun', 'models/p_m3.mdl'),
    ev(9, 'ref_reload_shotgun', 'models/p_m3.mdl'),
  ], [shot(2, 'm3'), shot(3, 'm3'), shot(4, 'm3'), shot(8, 'm3')], [], labels)!;
  assert.deepEqual(a.filter((x) => x.kind === 'reload').map((x) => x.n), [3, 1]);
});

test('waits for the player model', () => {
  assert.equal(buildVmActions(3, [ev(1, 'ref_aim_knife', 'models/p_knife.mdl', false)], [], [], () => null), null);
});

test('a long plant and a reload sent twice are one action each', () => {
  const a = buildVmActions(3, [
    ev(1, 'ref_aim_c4', 'models/p_c4.mdl', false), ev(2, 'ref_shoot_c4', 'models/p_c4.mdl'), ev(3, 'ref_shoot_c4', 'models/p_c4.mdl'),
    ev(4, 'ref_shoot_c4', 'models/p_c4.mdl'), ev(6, 'ref_aim_ak47', 'models/p_ak47.mdl'),
    ev(8, 'ref_reload_ak47', 'models/p_ak47.mdl'), ev(8.4, 'ref_reload_ak47', 'models/p_ak47.mdl'),
  ], [], [], labels)!;
  assert.deepEqual(a.map((x) => [x.time, x.kind]), [[1, 'idle'], [2, 'plant'], [6, 'draw'], [8, 'reload']]);
});
