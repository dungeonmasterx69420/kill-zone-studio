// Camera keys and field of view keys through the project (src/highlights/project.ts): the fly
// camera, adding, replacing, moving and deleting keys, undo and redo, split. The project runs here
// against a small stand-in for the app and the page (no 3D view, no storage).
// Run with:  node test/project-keys.test.ts
import assert from 'node:assert/strict';
import type { CameraSpec, FrameSource } from '../src/contract/modules.ts';
import type { DemoTimeline, PlayerState, Vec3 } from '../src/contract/types.ts';

// ---------------------------------------------------------------- the page the project expects

const g = globalThis as unknown as Record<string, unknown>;
g.addEventListener ??= () => {};
g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
g.document ??= {
  visibilityState: 'visible',
  addEventListener: () => {},
  createElement: () => ({ width: 2, height: 2, getContext: () => ({}) }),
};

const { Project } = await import('../src/highlights/project.ts');
const { MIN_KEY_GAP, isPath } = await import('../src/highlights/edit.ts');
type ProjectT = InstanceType<typeof Project>;

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`);
  }
}
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a}`);
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- a stand-in for the app

function fakeTimeline(): DemoTimeline {
  const playerAt = (slot: number): PlayerState => ({
    slot, present: true, alive: true, team: 'T', origin: [slot * 100, 0, 0], viewAngles: [0, 30, 0], ducking: false,
  } as unknown as PlayerState);
  return {
    info: { fileName: 'fake.dem', mapName: 'de_fake', recorderSlot: 0, hltv: true, startTime: 0, endTime: 900, maxClients: 32 },
    players: [{ slot: 3, name: 'rook', team: 'T' }],
    rounds: [], kills: [], shots: [], sounds: [], effects: [], chat: [], screenFades: [], bombEvents: [],
    resources: { models: [], sounds: [], events: [], decals: [] },
    sample: (time: number) => ({ time, frameIndex: 0, players: [playerAt(3)], entities: [], pov: null }),
    playerAt,
    roundAt: () => null,
    teamAt: () => 'T',
    nameAt: () => 'rook',
    aliveAt: () => [3],
    fovAt: () => null,
  } as unknown as DemoTimeline;
}

class FakeApp {
  timeline: DemoTimeline | null = fakeTimeline();
  map = null;
  hud = null;
  audio = null;
  demoSidecar: unknown = null;
  viewer = { canvas: { width: 2, height: 2 }, setSize() {}, render: () => ({ origin: [0, 0, 0], angles: [0, 0, 0], fovY: 74, slot: 3, present: true }), project: () => null };
  state = {
    demoPath: 'fake.dem' as string | null, time: 0, playing: false, speed: 1, watched: 3, camera: { mode: 'pov', slot: 3 } as CameraSpec,
    xray: false, showHud: true, showViewModel: true, volume: 0, showRadar: false, highlightPlayer: null as number | null, screen: 'edit',
  };
  frameSource: FrameSource | null = null;
  frameTime = 0;
  frameRate = 1;
  flyPreview = false;
  viewShape: number | null = null;
  setViewShape(shape: number | null) { this.viewShape = shape; }
  private listeners: Record<string, Set<() => void>> = { timeline: new Set(), state: new Set(), tick: new Set() };
  on(event: string, cb: () => void) { this.listeners[event].add(cb); return () => { this.listeners[event].delete(cb); }; }
  emit(event: string) { for (const cb of [...this.listeners[event]]) cb(); }
  set(patch: Record<string, unknown>) { this.state = { ...this.state, ...patch }; this.emit('state'); }
  seek(t: number) {
    if (this.frameSource) this.frameTime = Math.min(this.frameSource.duration, Math.max(0, t));
    else this.state = { ...this.state, time: t };
    this.emit('state');
  }
  play() { this.set({ playing: true }); }
  pause() { if (this.state.playing) this.set({ playing: false }); }
  setFrameSource(src: FrameSource | null, from = 0) {
    this.frameSource = src;
    this.frameTime = src ? Math.min(src.duration, Math.max(0, from)) : 0;
    this.set({ playing: !!src });
  }
}

/** A project with one clip of the demo's 100 .. 110 on the movie timeline, shown on the Edit screen. */
async function movie(): Promise<{ app: FakeApp; p: ProjectT; itemId: string }> {
  const app = new FakeApp();
  const p = new Project(app as never);
  for (let i = 0; i < 40 && !p.ready; i++) await wait(10);
  assert.ok(p.ready, 'the project is ready');
  const h = p.addManual(100, 110)!;
  p.keep(h.id, true);
  await wait();
  assert.ok(p.previewing(), 'the movie plays in the view');
  app.pause();
  return { app, p, itemId: p.items()[0].id };
}

const at = (p: ProjectT, t: number) => p.seekOut(t - 100);
const fly = (p: ProjectT, origin: Vec3, yaw = 0, fov = 90) => p.setFlyPose({ origin, angles: [0, yaw, 0], fov });
const paths = (p: ProjectT) => p.items()[0].effects.filter(isPath);
const keyTimes = (p: ProjectT) => paths(p).map((e) => e.keys.map((k) => k.time));

// ---------------------------------------------------------------- the fly camera

await test('the fly camera starts at the movie\'s camera, takes over the view, and goes off with the screen', async () => {
  const { app, p } = await movie();
  assert.equal(p.fly, false);
  assert.equal(p.addCameraKey(), null, 'no camera key without the fly camera');
  p.setFly(true);
  assert.equal(p.fly, true);
  assert.equal(app.flyPreview, true);
  assert.equal(app.state.camera.mode, 'free');
  const pose = p.flyPose()!;
  // no frame was drawn yet, so it starts behind and above the clip's player (at 300 0 0, looking along yaw 30)
  near(pose.origin[0], 300 - Math.cos(Math.PI / 6) * 120, 1e-3);
  near(pose.origin[1], -60, 1e-3);
  near(pose.origin[2], 60, 1e-3);
  assert.deepEqual(pose.angles, [20, 30, 0]);
  assert.equal(pose.fov, 90);
  p.setFly(false);
  assert.deepEqual(app.state.camera, { mode: 'pov', slot: 3 }, 'the camera the Clips screen had is back');
  assert.equal(app.flyPreview, false);
  assert.equal(p.flyPose(), null);
  // leaving the Edit screen turns it off
  p.setFly(true);
  app.set({ screen: 'clips' });
  assert.equal(p.fly, false);
  assert.equal(app.state.camera.mode, 'pov');
  p.setFly(true);
  assert.equal(p.fly, false, 'only on the Edit screen');
});

// ---------------------------------------------------------------- camera keys

await test('add: the first key makes a still camera to the end of the clip, more keys make the path', async () => {
  const { p, itemId } = await movie();
  p.setFly(true);
  at(p, 102);
  fly(p, [10, 20, 30], 45, 80);
  const k1 = p.addCameraKey()!;
  assert.deepEqual([k1.time, k1.origin, k1.angles, k1.fov], [102, [10, 20, 30], [0, 45, 0], 80]);
  assert.equal(paths(p).length, 1);
  assert.deepEqual([paths(p)[0].start, paths(p)[0].end], [102, 110], 'a still camera from the key to the end of the clip');
  assert.deepEqual(p.sel, { kind: 'key', item: itemId, effect: paths(p)[0].id, key: k1.id }, 'the new key is picked');

  at(p, 104);
  fly(p, [200, 0, 60], 90);
  const k2 = p.addCameraKey()!;
  assert.equal(paths(p).length, 1, 'the second key joins the path');
  assert.deepEqual(keyTimes(p), [[102, 104]]);
  assert.deepEqual([paths(p)[0].start, paths(p)[0].end], [102, 104], 'the path runs from the first key to the last');
  assert.equal(p.selectedKey()?.key.id, k2.id);

  // a key before the first one, and one after the clip's path ended: both join it
  at(p, 101);
  p.addCameraKey();
  at(p, 108);
  p.sel = null;
  p.addCameraKey();
  assert.deepEqual(keyTimes(p), [[101, 102, 104, 108]], 'with nothing picked a key joins the clip\'s path');
  // the plan plays it
  await wait();
  const cam = p.moviePlan()!.at(3).layers[0].camera;
  assert.equal(cam.mode, 'free');
});

await test('replace: with the playhead on a key, the key takes the fly camera\'s place', async () => {
  const { app, p } = await movie();
  p.setFly(true);
  at(p, 102); fly(p, [0, 0, 0]);
  const k1 = p.addCameraKey()!;
  at(p, 104); fly(p, [100, 0, 0]);
  p.addCameraKey();
  at(p, 102 + MIN_KEY_GAP / 2);
  fly(p, [5, 6, 7], 120, 40);
  const again = p.addCameraKey()!;
  assert.equal(again.id, k1.id, 'the same key');
  assert.deepEqual(keyTimes(p), [[102, 104]], 'no new key');
  assert.deepEqual([again.time, again.origin, again.angles, again.fov], [102, [5, 6, 7], [0, 120, 0], 40]);
  // one frame further on it is a new key
  at(p, 102 + 1 / 60);
  p.addCameraKey();
  assert.equal(paths(p)[0].keys.length, 3);
  // while the movie plays the view is the movie, not the fly camera: no key is taken
  app.play();
  at(p, 106);
  assert.equal(p.addCameraKey(), null);
  app.pause();
  assert.ok(p.addCameraKey());
  assert.equal(paths(p)[0].keys.length, 4);
});

await test('pick: the playhead goes to the key and the fly camera goes to its place', async () => {
  const { app, p, itemId } = await movie();
  p.setFly(true);
  at(p, 102); fly(p, [1, 2, 3], 10, 70);
  const k1 = p.addCameraKey()!;
  at(p, 105); fly(p, [400, 0, 0], 200, 100);
  p.addCameraKey();
  await wait();
  const e = paths(p)[0];
  p.selectKey(itemId, e.id, k1.id);
  near(app.frameTime, 2, 1e-9, 'playhead');
  assert.deepEqual(p.flyPose(), { origin: [1, 2, 3], angles: [0, 10, 0], fov: 70 });
  assert.equal(p.selectedKey()?.key.id, k1.id);
  assert.equal(p.selectedEffect()?.effect.id, e.id, 'the key\'s effect counts as picked too');
  assert.equal(p.selectedItem()?.id, itemId);
  // from the 3D view: picked without the camera jumping into the key
  fly(p, [9, 9, 9]);
  p.selectKey(itemId, e.id, k1.id, true, false);
  assert.deepEqual(p.flyPose()!.origin, [9, 9, 9]);
});

await test('move: a key moves in time as far as its neighbours; its place can be dragged', async () => {
  const { p, itemId } = await movie();
  p.setFly(true);
  for (const [t, x] of [[102, 0], [104, 100], [106, 200]] as const) { at(p, t); fly(p, [x, 0, 0]); p.addCameraKey(); }
  const e = paths(p)[0];
  const [a, b, c] = e.keys.map((k) => k.id);
  assert.equal(p.moveKeyTime(itemId, e.id, b, 105), true);
  assert.deepEqual(keyTimes(p), [[102, 105, 106]]);
  assert.equal(p.moveKeyTime(itemId, e.id, b, 300), true);
  near(e.keys[1].time, 106 - MIN_KEY_GAP, 1e-9, 'stops at the key after it');
  assert.equal(p.moveKeyTime(itemId, e.id, b, 0), true);
  near(e.keys[1].time, 102 + MIN_KEY_GAP, 1e-9, 'stops at the key before it');
  assert.deepEqual(e.keys.map((k) => k.id), [a, b, c], 'the order of the keys never changes');
  assert.equal(p.moveKeyTime(itemId, e.id, c, 107.5), true);
  assert.deepEqual([e.start, e.end], [102, 107.5], 'the last key is the end of the path');
  assert.equal(p.moveKeyTime(itemId, e.id, 'nope', 104), false);
  p.commit();
  assert.equal(p.setKeyOrigin(itemId, e.id, b, [1.23456, 2, 3]), true);
  assert.deepEqual(e.keys[1].origin, [1.235, 2, 3]);
  assert.equal(p.setKeyOrigin(itemId, e.id, b, [NaN, 0, 0]), false);
  assert.equal(p.setKeyFov(itemId, e.id, b, 500), true);
  assert.equal(e.keys[1].fov, 150, 'held to the limits');
});

await test('delete: a key goes, the path closes up; the last key takes the path with it', async () => {
  const { p, itemId } = await movie();
  p.setFly(true);
  for (const t of [102, 104, 106]) { at(p, t); fly(p, [t, 0, 0]); p.addCameraKey(); }
  const e = paths(p)[0];
  assert.equal(p.sel?.kind, 'key');
  assert.equal(p.deleteSelection(), true, 'Delete removes the picked key');
  assert.deepEqual(keyTimes(p), [[102, 104]]);
  assert.deepEqual(p.sel, { kind: 'effect', item: itemId, id: e.id }, 'the path stays picked');
  assert.equal(p.removeKey(itemId, e.id, e.keys[0].id), true);
  assert.deepEqual([paths(p)[0].keys.length, paths(p)[0].start, paths(p)[0].end], [1, 102, 104], 'one key left: a still camera');
  assert.equal(p.removeKey(itemId, e.id, e.keys[0].id), true);
  assert.equal(paths(p).length, 0, 'no keys, no path');
  assert.deepEqual(p.sel, { kind: 'item', id: itemId });
  assert.equal(p.removeKey(itemId, e.id, 'gone'), false);
});

await test('undo and redo cover every key change', async () => {
  const { p, itemId } = await movie();
  p.setFly(true);
  at(p, 102); fly(p, [0, 0, 0]);
  p.addCameraKey();
  at(p, 104); fly(p, [100, 0, 0]);
  p.addCameraKey();
  at(p, 106); fly(p, [200, 0, 0]);
  p.addCameraKey();
  const e = () => paths(p)[0];
  // a drag: several moves, one undo step
  const mid = e().keys[1].id;
  p.moveKeyTime(itemId, e().id, mid, 104.5);
  p.moveKeyTime(itemId, e().id, mid, 105);
  p.commit();
  p.setKeyFov(itemId, e().id, mid, 50);
  p.commit();
  p.removeKey(itemId, e().id, mid);
  assert.deepEqual(keyTimes(p), [[102, 106]]);

  p.undo();
  assert.deepEqual(keyTimes(p), [[102, 105, 106]], 'the deleted key is back');
  assert.equal(e().keys[1].fov, 50);
  p.undo();
  assert.equal(e().keys[1].fov, 90, 'the field of view change is undone');
  p.undo();
  assert.deepEqual(keyTimes(p), [[102, 104, 106]], 'the whole drag is one step');
  p.undo();
  assert.deepEqual(keyTimes(p), [[102, 104]], 'the third key is gone');
  p.undo();
  assert.deepEqual(keyTimes(p), [[102]]);
  assert.deepEqual([e().start, e().end], [102, 110], 'back to the still camera');
  p.undo();
  assert.equal(paths(p).length, 0, 'and to no path');
  assert.equal(p.sel, null, 'a pick of something that is gone is dropped');
  for (let i = 0; i < 6; i++) p.redo();
  assert.deepEqual(keyTimes(p), [[102, 106]], 'redo brings everything back');
  assert.equal(p.canRedo(), false);
  p.undo();
  assert.deepEqual(e().keys.map((k) => [k.time, k.fov]), [[102, 90], [105, 50], [106, 90]]);
});

await test('split and trim: the keys stay with the clip they are on', async () => {
  const { app, p } = await movie();
  p.setFly(true);
  for (const t of [102, 104, 106]) { at(p, t); fly(p, [t, 0, 0]); p.addCameraKey(); }
  await wait();
  at(p, 105);
  assert.equal(p.splitAtPlayhead(), true);
  await wait();
  const [first, second] = p.items();
  assert.deepEqual([first.start, first.end, second.start, second.end], [100, 105, 105, 110]);
  assert.deepEqual(first.effects.filter(isPath).map((e) => e.keys.map((k) => k.time)), [[102, 104, 106]], 'the first half has the path');
  assert.deepEqual(second.effects.filter(isPath).map((e) => e.keys.map((k) => k.time)), [[102, 104, 106]], 'and so has the second');
  // the picture goes on over the cut: the same camera on both sides of it
  const plan = p.moviePlan()!;
  const before = plan.at(5 - 1e-4).layers[0].camera, after = plan.at(5).layers[0].camera;
  assert.ok(before.mode === 'free' && after.mode === 'free');
  near(before.origin[0], after.origin[0], 0.01);
  // a key added to the second half goes into the second half's path only
  at(p, 108);
  near(app.frameTime, 8, 1e-9);
  p.sel = null;
  fly(p, [999, 0, 0]);
  p.addCameraKey();
  assert.equal(first.effects.filter(isPath)[0].keys.length, 3);
  assert.equal(p.items()[1].effects.filter(isPath)[0].keys.length, 4);
  // trimming the first half does not move its keys
  p.trimItem(p.items()[0].id, 'end', 103);
  assert.deepEqual(p.items()[0].effects.filter(isPath)[0].keys.map((k) => k.time), [102, 104, 106]);
});

// ---------------------------------------------------------------- field of view keys

await test('field of view keys: for the first person view, with the value the picture has at the playhead', async () => {
  const { p, itemId } = await movie();
  const fovs = () => p.items()[0].effects.filter((e) => e.type === 'fov');
  p.setFly(true);
  at(p, 102);
  p.setFly(false);
  const k1 = p.addFovKey()!;
  assert.deepEqual([k1.time, k1.fov], [102, 90], 'the picture is at 90: the key changes nothing yet');
  assert.deepEqual([fovs()[0].start, fovs()[0].end], [102, 110]);
  assert.equal(p.selectedKey()?.key.id, k1.id);
  assert.equal(p.setKeyFov(itemId, fovs()[0].id, k1.id, 40), true);
  p.commit();
  await wait();
  near(p.moviePlan()!.at(5).layers[0].fov, 40, 1e-9, 'one key: that value to the end of the clip');
  at(p, 104);
  const k2 = p.addFovKey()!;
  assert.equal(k2.fov, 40, 'the value the picture has there');
  at(p, 106);
  const k3 = p.addFovKey()!;
  assert.equal(k3.fov, 90, 'after the last key the picture is back at 90');
  assert.deepEqual(fovs()[0].keys.map((k) => [k.time, k.fov]), [[102, 40], [104, 40], [106, 90]]);
  assert.equal(fovs().length, 1);
  // on a key: it is picked and keeps its value
  at(p, 104);
  assert.equal(p.addFovKey()!.id, k2.id);
  assert.equal(fovs()[0].keys.length, 3);
  // undo steps back through them
  p.undo();
  assert.equal(fovs()[0].keys.length, 2);
  // delete with the last key picked
  p.selectKey(itemId, fovs()[0].id, fovs()[0].keys[1].id);
  assert.equal(p.deleteSelection(), true);
  assert.equal(fovs()[0].keys.length, 1);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
