// Demo writer (src/demo/writer.ts): bit writer and delta encoder round trips, then trimmed demos cut
// from real demos (start, middle, end, across a round change, a clip with internal cuts), each parsed
// again and compared frame by frame with the source.
//   node test/demo-writer.test.ts [demo.dem ...]
// Without arguments it uses the demos in data/demos and the game's cstrike folder (up to two, on
// different maps); the demo tests are skipped when there are none.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { MsgWriter } from '../src/demo/bitwriter.ts';
import { DeltaDesc, DT_ANGLE, DT_FLOAT, DT_INTEGER, DT_SHORT, DT_TIMEWINDOW_8, DT_TIMEWINDOW_BIG, DT_BYTE } from '../src/demo/delta.ts';
import { DemoParser, type RawDemo } from '../src/demo/parser.ts';
import { Msg } from '../src/demo/reader.ts';
import { finalize } from '../src/demo/finalize.ts';
import { Timeline } from '../src/demo/timeline.ts';
import { trimDemo, type TrimResult } from '../src/demo/writer.ts';
import { demoRangeOf } from '../src/highlights/demoexport.ts';
import type { Highlight } from '../src/highlights/types.ts';

let passed = 0;
let failed = 0;
let skipped = 0;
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

// ------------------------------------------------------------------ bits and deltas

test('bit writer: values read back LSB first, across byte edges', () => {
  const w = new MsgWriter();
  w.u8(0xab);
  w.startBits();
  const vals: [number, number][] = [[1, 1], [5, 3], [0x3ff, 10], [0xdeadbeef, 32], [0, 7], [77, 8], [123456, 17]];
  for (const [v, n] of vals) w.bits(v, n);
  w.sbits(-300, 12);
  w.sbits(45, 9);
  w.endBits();
  w.u16(0x1234);
  const b = w.finish();
  const m = new Msg(b);
  m.setRange(0, b.length);
  assert.equal(m.u8(), 0xab);
  m.startBits();
  for (const [v, n] of vals) assert.equal(m.bits(n), v >>> 0);
  assert.equal(m.sbits(12), -300);
  assert.equal(m.sbits(9), 45);
  m.endBits();
  assert.equal(m.u16(), 0x1234);
});

function desc(): DeltaDesc {
  const f = (name: string, type: number, bits: number, pre = 1, signed = false) => ({ name, type, signed, bits, pre, post: 1, offset: 0, size: 4 });
  return new DeltaDesc('test_t', [
    f('origin[0]', DT_FLOAT, 21, 8, true), f('angles[1]', DT_ANGLE, 16), f('modelindex', DT_SHORT, 10),
    f('effects', DT_INTEGER, 32), f('renderamt', DT_BYTE, 8), f('frame', DT_FLOAT, 10, 1),
    f('animtime', DT_TIMEWINDOW_8, 8), f('fuser1', DT_TIMEWINDOW_BIG, 22, 1000, true), f('health', DT_FLOAT, 10, 1, true),
  ]);
}

test('delta encode: decode(encode(x)) gives x back, from zero and from a base', () => {
  const d = desc();
  const st = 1234.567;
  for (let k = 0; k < 200; k++) {
    // values as the decoder makes them: decode random raw bits first
    const raw = new MsgWriter();
    raw.startBits();
    raw.bits(2, 3); raw.bits(0xff, 8); raw.bits(0x01, 8);
    raw.sbits(Math.floor(Math.random() * 2 ** 20) * (Math.random() < 0.5 ? -1 : 1), 21);
    raw.bits(Math.floor(Math.random() * 65536), 16);
    raw.bits(Math.floor(Math.random() * 1024), 10);
    raw.bits(Math.floor(Math.random() * 2 ** 32), 32);
    raw.bits(Math.floor(Math.random() * 256), 8);
    raw.bits(Math.floor(Math.random() * 1024), 10);
    raw.sbits(Math.floor(Math.random() * 120), 8);
    raw.sbits(Math.floor(Math.random() * 2 ** 20), 22);
    raw.sbits(-Math.floor(Math.random() * 500), 10);
    const rb = raw.finish();
    const mr = new Msg(rb); mr.setRange(0, rb.length); mr.startBits();
    const x = new Float64Array(d.size);
    d.decode(mr, null, x, st);
    const base = k % 2 ? null : x.map((v, i) => (i % 3 === 0 ? v : 0));
    const w = new MsgWriter();
    w.startBits();
    assert.equal(d.encode(w, x, base, st), 0, 'no clamped fields');
    const b = w.finish();
    const m = new Msg(b); m.setRange(0, b.length); m.startBits();
    const back = new Float64Array(d.size);
    d.decode(m, base, back, st);
    assert.deepEqual([...back], [...x]);
  }
});

test('delta encode: fields equal to the base are not sent', () => {
  const d = desc();
  const x = new Float64Array(d.size);
  x[2] = 17;
  const w = new MsgWriter();
  w.startBits();
  d.encode(w, x, x, 0);
  assert.equal(w.finish().length, 1, 'only the 3-bit empty mask');
});

// ------------------------------------------------------------------ real demos

function findDemos(): string[] {
  const args = process.argv.slice(2).filter((a) => a.endsWith('.dem'));
  if (args.length) return args;
  const dirs = [path.join(import.meta.dirname, '..', 'data', 'demos'), 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Half-Life\\cstrike'];
  const out: string[] = [];
  const maps = new Set<string>();
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((n) => n.toLowerCase().endsWith('.dem')).sort()) {
      const map = f.replace(/\.dem$/i, '').split('_').slice(-2).join('_');
      if (maps.has(map)) continue;
      maps.add(map);
      out.push(path.join(d, f));
      if (out.length >= 2) return out;
    }
  }
  return out;
}

/** Index of the first source frame at or after time t. */
function frameAt(raw: RawDemo, t: number): number {
  let i = 0;
  while (i < raw.frameCount && raw.frameTime[i] < t) i++;
  return i;
}

/** Parse a trimmed demo and compare it with the source frame by frame. */
function check(src: RawDemo, r: TrimResult, start: number, end: number): RawDemo {
  const out = new DemoParser(r.bytes, { fileName: 'trimmed.dem' }).run();
  assert.equal(out.errors, 0, `parse errors: ${JSON.stringify(out.issues.slice(0, 3))}`);
  assert.equal(out.missingDeltaBase, 0, 'every delta finds its base');
  assert.equal(out.cutOff, false, 'the new demo has a segment directory');
  assert.equal(r.problems, 0, 'every written field reads back');
  assert.equal(out.mapName, src.mapName);
  // the directory: two segments, the playback one ends where the directory starts
  const dv = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
  const dir = dv.getInt32(540, true);
  assert.equal(dv.getInt32(dir, true), 2);
  assert.equal(dir + 4 + 2 * 92, r.bytes.length, 'the directory is the end of the file');
  const pOff = dv.getInt32(dir + 4 + 92 + 84, true), pLen = dv.getInt32(dir + 4 + 92 + 88, true);
  assert.equal(pOff + pLen, dir);
  assert.equal(dv.getInt32(dir + 4 + 92 + 80, true), out.frameCount, 'frame count = game frames');
  // starts at 0, covers the range
  assert.ok(out.frameTime[0] === 0, 'starts at time 0');
  assert.ok(r.firstTime >= start - 1e-3 && r.firstTime < start + 0.1, `first kept frame ${r.firstTime} for start ${start}`);
  assert.ok(r.lastTime <= end + 1e-3 && r.lastTime > end - 0.2, `last kept frame ${r.lastTime} for end ${end}`);
  // frame by frame: players, the recorder's view
  const s0 = frameAt(src, r.firstTime);
  assert.equal(out.frameCount - r.leadIn, r.frames);
  let compared = 0;
  for (let k = r.leadIn; k < out.frameCount; k++) {
    const fi = s0 + (k - r.leadIn);
    assert.ok(Math.abs(out.frameTime[k] + r.offset - src.frameTime[fi]) < 1e-3, `frame ${k} time`);
    for (const tr of src.tracks) {
      if (!tr) continue;
      // the parser shows a dead recorder's body where he was last alive in first person, which a
      // demo that starts while he is dead does not have
      if (tr.slot === src.recorderSlot && src.pov.obsMode[fi] !== 0) continue;
      const o = out.tracks.find((x) => x && x.slot === tr.slot);
      const here = tr.present[fi];
      assert.equal(o ? o.present[k] : 0, here, `slot ${tr.slot} present at ${src.frameTime[fi]}`);
      if (!here || !o) continue;
      for (const key of ['ox', 'oy', 'oz', 'pitch', 'yaw', 'seq', 'gait', 'model', 'wmodel'] as const) {
        assert.equal(o[key][k], tr[key][fi], `slot ${tr.slot} ${key} at ${src.frameTime[fi]}`);
      }
      compared++;
    }
    for (const key of ['ox', 'oy', 'oz', 'pitch', 'yaw', 'health', 'fov', 'obsMode', 'obsTarget'] as const) {
      assert.equal(out.pov[key][k], src.pov[key][fi], `view ${key} at ${src.frameTime[fi]}`);
    }
  }
  assert.ok(compared > 0, 'some players compared');
  // kills in the range are all there, at the same moments
  const deaths = (raw: RawDemo, a: number, b: number, shift: number) => raw.msgs
    .filter((m) => m.k === 'death' && m.t >= a && m.t <= b)
    .map((m) => m.k === 'death' ? `${(m.t + shift).toFixed(3)} ${m.killer}>${m.victim} ${m.weapon}` : '');
  assert.deepEqual(deaths(out, 0, Infinity, r.offset), deaths(src, r.firstTime, r.lastTime, 0));
  return out;
}

const demos = findDemos();
if (!demos.length) { console.log('skip  no demos found for the trimming tests'); skipped++; }

for (const file of demos) {
  const name = path.basename(file);
  const bytes = new Uint8Array(readFileSync(file));
  const src = new DemoParser(bytes, { fileName: name }).run();
  const tl = new Timeline(finalize(src, 0));
  const t0 = tl.info.startTime, t1 = tl.info.endTime;
  const names = (raw: RawDemo) => {
    const last = new Map<number, string>();
    // the latest player info per slot (a player who left has an empty one)
    for (const m of raw.msgs) if (m.k === 'userinfo') { if (m.info.name) last.set(m.slot, m.info.name); else last.delete(m.slot); }
    return last;
  };

  test(`${name}: clip at the start`, () => {
    const r = trimDemo(bytes, { start: t0, end: t0 + 15 });
    check(src, r, t0, t0 + 15);
  });

  test(`${name}: clip in the middle keeps the players' names`, () => {
    const mid = (t0 + t1) / 2;
    const r = trimDemo(bytes, { start: mid, end: mid + 20 });
    assert.ok(r.leadIn >= 1, 'lead-in frames written');
    assert.ok(r.stateMessages > 0, 'state carried over');
    const out = check(src, r, mid, mid + 20);
    // everyone on the scoreboard at the clip start has the name they had in the source
    const want = names({ ...src, msgs: src.msgs.filter((m) => m.t <= r.firstTime) });
    const got = names(out);
    for (const [slot, n] of want) assert.equal(got.get(slot), n, `name of slot ${slot}`);
  });

  test(`${name}: clip at the end`, () => {
    const r = trimDemo(bytes, { start: t1 - 15, end: t1 });
    check(src, r, t1 - 15, t1);
  });

  test(`${name}: clip across a round change`, () => {
    const rounds = tl.rounds.filter((x) => x.startTime > t0 + 30 && x.startTime < t1 - 30);
    assert.ok(rounds.length > 0, 'the demo has a round start to cross');
    const rs = rounds[Math.floor(rounds.length / 2)].startTime;
    const r = trimDemo(bytes, { start: rs - 8, end: rs + 8 });
    const out = check(src, r, rs - 8, rs + 8);
    const otl = new Timeline(finalize(out, 0));
    assert.ok(otl.rounds.some((x) => Math.abs(x.startTime + r.offset - rs) < 0.05), 'the round start is in the new demo at the same moment');
  });

  test(`${name}: clip with internal cuts exports first kept to last kept`, () => {
    const mid = (t0 + t1) / 2 + 37;
    const h = {
      start: mid, end: mid + 30, cuts: [mid + 5, mid + 12, mid + 18, mid + 25], removed: [[mid, mid + 5], [mid + 13, mid + 17], [mid + 26, mid + 29]] as [number, number][],
    } as Highlight;
    const range = demoRangeOf(h);
    assert.equal(range.hasCuts, true);
    assert.ok(Math.abs(range.start - (mid + 5)) < 1e-9 && Math.abs(range.end - (mid + 25)) < 1e-9, `range ${range.start - mid}..${range.end - mid}`);
    const r = trimDemo(bytes, { start: range.start, end: range.end });
    check(src, r, range.start, range.end);
  });
}

console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`);
if (failed) process.exitCode = 1;
