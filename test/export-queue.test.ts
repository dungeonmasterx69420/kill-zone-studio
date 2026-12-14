// Unit tests for the render queue as data (src/export/queue.ts): entries are frozen copies, the
// changes of the list, which entry a run renders next, and reading a saved queue back.
// Run with:  node test/export-queue.test.ts
import assert from 'node:assert/strict';
import type { DemoPart } from '../src/highlights/demoexport.ts';
import type { Highlight, RenderJob } from '../src/highlights/types.ts';
import {
  blockedReason, countState, demoIsOpen, entryMakes, fileNameOf, makeEntry, moveEntry, nextToRender, patchEntry, QUEUE_VERSION, removeEntry, requeue,
  restoreQueue, runSummary, saveQueue, stateText, withoutDone,
  type OpenDemo, type QueueEntry, type QueueRequest,
} from '../src/export/queue.ts';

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

const DEMO_A = 'C:\\demos\\a.dem';
const DEMO_B = 'C:\\demos\\b.dem';

function job(name = 'rook round 14 3K', output: Partial<RenderJob['output']> = {}): RenderJob {
  return {
    name, demoPath: DEMO_A,
    clips: [{
      id: 'h1#0', highlightId: 'h1', slot: 3, demoStart: 100, demoEnd: 110, killTimes: [104],
      effects: [{ id: 'e1', type: 'xray', start: 103, end: 105, strength: 1, look: 'flash' }],
      transitionIn: { type: 'cut', duration: 0 },
    }],
    output: { width: 1920, height: 1080, fps: 60, crf: 18, ...output },
  };
}

function part(): DemoPart {
  const clip: Highlight = {
    id: 'h1', kind: 'multi', badges: ['3K'], slot: 3, playerName: 'rook', round: 14, liveRound: 14,
    kills: [{ time: 104, victim: 5, weapon: 'ak47', headshot: true, tags: [] }], autoStart: 100, autoEnd: 110, start: 100, end: 110, coverage: 1,
  };
  return { clip, items: [{ start: 100, end: 110, effects: [] }] };
}

function video(over: Partial<QueueRequest> = {}): QueueRequest {
  return { name: 'rook round 14 3K', format: 'mp4', demoPath: DEMO_A, demoName: 'a.dem', reopen: true, job: job(), ...over };
}

/** n waiting video entries of DEMO_A with ids q0, q1, ... */
function list(n: number): QueueEntry[] {
  return Array.from({ length: n }, (_, i) => makeEntry(video({ name: `clip ${i}` }), `q${i}`)!);
}

const openA: OpenDemo = { path: DEMO_A, fromFile: false, size: 0 };
const openB: OpenDemo = { path: DEMO_B, fromFile: false, size: 0 };
const nothingOpen: OpenDemo = { path: null, fromFile: false, size: 0 };
const ids = (l: QueueEntry[]) => l.map((e) => e.id).join(' ');

// ---------------------------------------------------------------- entries

test('an entry is a frozen copy: later changes of the job do not reach it', () => {
  const j = job();
  const e = makeEntry(video({ job: j }))!;
  assert.equal(e.state, 'waiting');
  assert.equal(e.format, 'mp4');
  assert.match(e.id, /^q-/);
  assert.notEqual(e.job, j);
  assert.deepEqual(e.job, j);
  // the project goes on being edited
  j.clips[0].demoEnd = 120;
  j.clips[0].effects.length = 0;
  j.output.width = 1280;
  j.name = 'something else';
  assert.equal(e.job!.clips[0].demoEnd, 110);
  assert.equal(e.job!.clips[0].effects.length, 1);
  assert.equal(e.job!.output.width, 1920);
  assert.equal(e.job!.name, 'rook round 14 3K');
});

test('a demo file entry holds its own copy of the parts', () => {
  const p = part();
  const e = makeEntry({ name: 'rook round 14 3K', format: 'dem', demoPath: DEMO_A, demoName: 'a.dem', reopen: true, parts: [p] })!;
  assert.equal(e.job, null);
  p.items[0].end = 200;
  p.clip.playerName = 'other';
  assert.equal(e.parts![0].items[0].end, 110);
  assert.equal(e.parts![0].clip.playerName, 'rook');
});

test('nothing to render: no entry', () => {
  assert.equal(makeEntry(video({ job: null })), null);
  assert.equal(makeEntry(video({ job: { ...job(), clips: [] } })), null);
  assert.equal(makeEntry({ name: 'x', format: 'dem', demoPath: DEMO_A, demoName: 'a.dem', reopen: true, parts: [] }), null);
});

// ---------------------------------------------------------------- the list

test('move up and down, remove', () => {
  const l = list(4);
  assert.equal(ids(moveEntry(l, 'q2', -1)), 'q0 q2 q1 q3');
  assert.equal(ids(moveEntry(l, 'q2', 1)), 'q0 q1 q3 q2');
  // at an end, or unknown: the list as it was
  assert.equal(moveEntry(l, 'q0', -1), l);
  assert.equal(moveEntry(l, 'q3', 1), l);
  assert.equal(moveEntry(l, 'nope', 1), l);
  assert.equal(ids(removeEntry(l, 'q1')), 'q0 q2 q3');
  assert.equal(ids(l), 'q0 q1 q2 q3', 'the old list is not changed');
});

test('states: rendering, done, failed, back in line', () => {
  let l = list(3);
  l = patchEntry(l, 'q0', { state: 'rendering', progress: 0.424 });
  assert.equal(stateText(l[0]), 'Rendering 42%');
  l = patchEntry(l, 'q0', { state: 'done', progress: 1, file: 'C:\\Videos\\clip 0.mp4' });
  l = patchEntry(l, 'q1', { state: 'failed', note: 'The video encoder failed: out of memory' });
  assert.equal(stateText(l[0]), 'Done');
  assert.equal(stateText(l[1]), 'Failed: The video encoder failed: out of memory');
  assert.equal(stateText(l[2]), 'Waiting');
  assert.equal(stateText({ ...l[2], state: 'cancelled' }), 'Cancelled');
  assert.equal(countState(l, 'waiting'), 1);
  assert.equal(countState(l, 'done'), 1);
  // try again
  l = requeue(l, 'q1');
  assert.equal(l[1].state, 'waiting');
  assert.equal(l[1].note, '');
  assert.equal(ids(withoutDone(l)), 'q1 q2');
  // the entry that is rendering is left alone
  const busy = patchEntry(list(1), 'q0', { state: 'rendering', progress: 0.5 });
  assert.equal(requeue(busy, 'q0')[0].state, 'rendering');
});

test('what an entry makes, in words', () => {
  assert.equal(entryMakes(makeEntry(video())!), '1920 x 1080, 60 fps, MP4');
  assert.equal(entryMakes(makeEntry(video({ job: job('x', { width: 2160, height: 3840, fps: 120 }) }))!), '2160 x 3840, 120 fps, MP4');
  assert.equal(entryMakes(makeEntry({ name: 'x', format: 'dem', demoPath: DEMO_A, demoName: 'a.dem', reopen: true, parts: [part()] })!), 'Demo file (.dem)');
  assert.equal(entryMakes(makeEntry({ name: 'x', format: 'dem', demoPath: DEMO_A, demoName: 'a.dem', reopen: true, parts: [part(), part(), part()] })!), '3 demos (.zip)');
  assert.equal(runSummary(3, 0, 0), '3 done');
  assert.equal(runSummary(2, 1, 4), '2 done, 1 failed, 4 waiting');
});

// ---------------------------------------------------------------- which demo

test('the open demo: by path, and a dropped file only as a dropped file', () => {
  const e = makeEntry(video())!;
  assert.equal(demoIsOpen(e, openA), true);
  assert.equal(demoIsOpen(e, openB), false);
  assert.equal(demoIsOpen(e, nothingOpen), false);
  // a demo of the same name dropped in is not the listed one
  assert.equal(demoIsOpen(e, { path: DEMO_A, fromFile: true, size: 10 }), false);
  const dropped = makeEntry(video({ demoPath: 'x.dem', demoName: 'x.dem', reopen: false, demoSize: 5000 }))!;
  assert.equal(demoIsOpen(dropped, { path: 'x.dem', fromFile: true, size: 5000 }), true);
  assert.equal(demoIsOpen(dropped, { path: 'x.dem', fromFile: true, size: 6000 }), false, 'another file of the same name');
  assert.equal(demoIsOpen(dropped, { path: 'x.dem', fromFile: false, size: 0 }), false);
  // an entry that can be opened again is never blocked; a dropped one is until its demo is open
  assert.equal(blockedReason(e, nothingOpen), '');
  assert.equal(blockedReason(dropped, { path: 'x.dem', fromFile: true, size: 5000 }), '');
  assert.match(blockedReason(dropped, openA), /^Open x\.dem again/);
  assert.match(blockedReason(dropped, nothingOpen), /dropped in as a file/);
});

test('a run takes the entries of the open demo first, then the others in list order', () => {
  const a0 = makeEntry(video({ name: 'a0' }), 'a0')!;
  const b0 = makeEntry(video({ name: 'b0', demoPath: DEMO_B, demoName: 'b.dem' }), 'b0')!;
  const a1 = makeEntry(video({ name: 'a1' }), 'a1')!;
  const dropped = makeEntry(video({ name: 'd0', demoPath: 'x.dem', demoName: 'x.dem', reopen: false }), 'd0')!;
  let l = [b0, dropped, a0, a1];
  const order: string[] = [];
  let open = openA;
  for (let i = 0; i < 10; i++) {
    const next = nextToRender(l, open);
    if (!next) break;
    order.push(next.id);
    // the run opens the entry's demo and renders it
    open = { path: next.demoPath, fromFile: !next.reopen, size: 0 };
    l = patchEntry(l, next.id, { state: 'done', file: 'x.mp4' });
  }
  // both entries of the open demo, then the other demo; the dropped one waits
  assert.deepEqual(order, ['a0', 'a1', 'b0']);
  assert.equal(l.find((e) => e.id === 'd0')!.state, 'waiting');
  // with the dropped demo open it goes first
  assert.equal(nextToRender([b0, dropped, a0], { path: 'x.dem', fromFile: true, size: 0 })!.id, 'd0');
  // failed, cancelled and done entries are not taken
  const none = [a0, a1].map((e, i) => ({ ...e, state: (['failed', 'cancelled'] as const)[i] }));
  assert.equal(nextToRender(none, openA), null);
  assert.equal(nextToRender([], openA), null);
});

test('one failed entry does not stop the rest', () => {
  let l = list(3);
  const done: string[] = [];
  for (;;) {
    const next = nextToRender(l, openA);
    if (!next) break;
    l = patchEntry(l, next.id, { state: 'rendering' });
    if (next.id === 'q1') l = patchEntry(l, next.id, { state: 'failed', note: 'no disk space' });
    else { l = patchEntry(l, next.id, { state: 'done', file: `${next.name}.mp4` }); done.push(next.id); }
  }
  assert.deepEqual(done, ['q0', 'q2']);
  assert.deepEqual(l.map((e) => e.state), ['done', 'failed', 'done']);
});

// ---------------------------------------------------------------- saving

test('saved and read back: the same queue', () => {
  let l = list(3);
  l = patchEntry(l, 'q0', { state: 'done', progress: 1, file: 'C:\\Videos\\clip 0.mp4', note: 'No sound: this PC has no AAC sound encoder.' });
  l = patchEntry(l, 'q1', { state: 'failed', note: 'no disk space' });
  l.push(makeEntry({ name: 'demo movie', format: 'dem', demoPath: DEMO_B, demoName: 'b.dem', reopen: false, demoSize: 123, parts: [part(), part()] }, 'q9')!);
  const saved = saveQueue(l);
  assert.equal(saved.version, QUEUE_VERSION);
  const back = restoreQueue(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(back, l);
});

test('an entry that was rendering when the program closed waits again', () => {
  let l = list(2);
  l = patchEntry(l, 'q0', { state: 'rendering', progress: 0.61 });
  const back = restoreQueue(JSON.parse(JSON.stringify(saveQueue(l))));
  assert.deepEqual(back.map((e) => [e.state, e.progress]), [['waiting', 0], ['waiting', 0]]);
});

test('a saved queue that is damaged, or of another version, is read safely', () => {
  assert.deepEqual(restoreQueue(null), []);
  assert.deepEqual(restoreQueue('queue'), []);
  assert.deepEqual(restoreQueue({ version: 99, entries: list(2) }), []);
  assert.deepEqual(restoreQueue({ version: QUEUE_VERSION }), []);
  const good = list(1)[0];
  const raw = {
    version: QUEUE_VERSION,
    entries: [
      null,
      'x',
      { ...good, id: 7 },                                         // no id
      { ...good, id: 'a', demoPath: '' },                         // no demo
      { ...good, id: 'b', format: 'avi' },                        // unknown format
      { ...good, id: 'c', job: null },                            // a video without its job
      { ...good, id: 'd', job: { ...good.job, clips: [] } },      // nothing to render
      { ...good, id: 'e', format: 'dem', parts: [{ clip: null, items: [] }] },
      { ...good, id: 'f' },
      { ...good, id: 'f' },                                       // the same id twice
      // fields missing or wrong: defaults
      { id: 'g', format: 'mp4', demoPath: 'C:\\demos\\g.dem', job: { clips: good.job!.clips, output: { width: 5, height: 5, fps: 999, hud: 'feed' } }, state: 'paused', progress: 'x' },
      // done without its file: rendered again
      { ...good, id: 'h', state: 'done', file: '' },
    ],
  };
  const back = restoreQueue(raw);
  assert.equal(ids(back), 'f g h');
  const g = back[1];
  assert.equal(g.name, 'highlights');
  assert.equal(g.demoName, 'g.dem');
  assert.equal(g.reopen, true);
  assert.equal(g.state, 'waiting');
  assert.equal(g.progress, 0);
  assert.equal(g.file, null);
  assert.equal(g.note, '');
  assert.equal(g.job!.demoPath, 'C:\\demos\\g.dem');
  // output settings are checked like the saved settings: bad ones get defaults, good ones stay
  assert.deepEqual(g.job!.output, { width: 1920, height: 1080, fps: 60, crf: 18, hud: 'feed' });
  assert.equal(back[2].state, 'waiting');
});

test('file names from paths', () => {
  assert.equal(fileNameOf('C:\\Program Files\\cstrike\\pug.dem'), 'pug.dem');
  assert.equal(fileNameOf('/home/x/pug.dem'), 'pug.dem');
  assert.equal(fileNameOf('pug.dem'), 'pug.dem');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
