// Unit tests for the MP4 writer (src/clips/mp4/mux.ts), codec helpers (src/clips/mp4/codec.ts) and
// the sound level correction after AAC (applyLimiterGain in src/clips/mp4/webcodecs.ts).
// Run with:  node test/mp4mux.test.ts
import assert from 'node:assert/strict';
import { Mp4Muxer, estimateMoovBytes, mdatSizePatch, type Mp4Sink, type Mp4Sample } from '../src/clips/mp4/mux.ts';
import { avcCodecString, avcLevel, colorCodes, parseAsc, parseAvcC, videoBitrate, videoTimescale, toUnits } from '../src/clips/mp4/codec.ts';
import { applyLimiterGain } from '../src/clips/mp4/webcodecs.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${((e as Error).stack ?? String(e)).split('\n').slice(0, 6).join('\n      ')}`);
  }
}

// ------------------------------------------------------------------ in-memory sink

class MemorySink implements Mp4Sink {
  parts: Uint8Array[] = [];
  length = 0;
  patches: { offset: number; bytes: Uint8Array }[] = [];
  appendCalls = 0;
  append(bytes: Uint8Array): void { this.parts.push(bytes.slice()); this.length += bytes.length; this.appendCalls++; }
  patch(offset: number, bytes: Uint8Array): void {
    assert.ok(offset + bytes.length <= this.length, 'patch must be inside the bytes already appended');
    this.patches.push({ offset, bytes: bytes.slice() });
  }
  file(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    for (const p of this.patches) out.set(p.bytes, p.offset);
    return out;
  }
}

// ------------------------------------------------------------------ box reader

interface Box { type: string; start: number; size: number; body: number; children: Box[] }
const CONTAINERS = new Set(['moov', 'trak', 'edts', 'mdia', 'minf', 'dinf', 'stbl']);

function readBoxes(f: Uint8Array, from: number, to: number): Box[] {
  const dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
  const out: Box[] = [];
  let off = from;
  while (off < to) {
    assert.ok(off + 8 <= to, `box header past the end at ${off}`);
    let size = dv.getUint32(off);
    const type = String.fromCharCode(f[off + 4], f[off + 5], f[off + 6], f[off + 7]);
    let body = off + 8;
    if (size === 1) { size = Number(dv.getBigUint64(off + 8)); body = off + 16; }
    assert.ok(size >= 8 && off + size <= to, `box ${type} at ${off} has bad size ${size} (room ${to - off})`);
    const b: Box = { type, start: off, size, body, children: [] };
    if (CONTAINERS.has(type)) b.children = readBoxes(f, body, off + size);
    out.push(b);
    off += size;
  }
  assert.equal(off, to, 'boxes must fill their parent exactly');
  return out;
}

function child(b: Box, type: string): Box {
  const c = b.children.find((x) => x.type === type);
  assert.ok(c, `${b.type} has no ${type} (has ${b.children.map((x) => x.type).join(', ')})`);
  return c;
}
function maybe(b: Box, type: string): Box | undefined { return b.children.find((x) => x.type === type); }
function path(b: Box, ...types: string[]): Box { return types.reduce((x, t) => child(x, t), b); }

class Reader {
  dv: DataView;
  off: number;
  constructor(f: Uint8Array, off: number) { this.dv = new DataView(f.buffer, f.byteOffset, f.byteLength); this.off = off; }
  u8() { return this.dv.getUint8(this.off++); }
  u16() { const v = this.dv.getUint16(this.off); this.off += 2; return v; }
  u24() { return (this.u8() << 16) | this.u16(); }
  u32() { const v = this.dv.getUint32(this.off); this.off += 4; return v; }
  i32() { const v = this.dv.getInt32(this.off); this.off += 4; return v; }
  u64() { const v = Number(this.dv.getBigUint64(this.off)); this.off += 8; return v; }
  i64() { const v = Number(this.dv.getBigInt64(this.off)); this.off += 8; return v; }
  str(n: number) { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.u8()); return s; }
  skip(n: number) { this.off += n; return this; }
  full() { const v = this.u8(); const flags = this.u24(); return { version: v, flags }; }
}

interface TrackTables {
  handler: string; timescale: number; mediaDuration: number; tkhdDuration: number; width: number; height: number;
  stts: [number, number][]; ctts: [number, number][] | null; stss: number[] | null;
  stsc: [number, number, number][]; sizes: number[]; offsets: number[];
  elst: [number, number][]; entry: Box; f: Uint8Array;
}

function tables(f: Uint8Array, trak: Box): TrackTables {
  const tkhd = new Reader(f, child(trak, 'tkhd').body);
  const tv = tkhd.full();
  let tkhdDuration: number;
  if (tv.version === 1) { tkhd.skip(16).u32(); tkhd.u32(); tkhdDuration = tkhd.u64(); }
  else { tkhd.skip(8).u32(); tkhd.u32(); tkhdDuration = tkhd.u32(); }
  assert.equal(tv.flags, 3, 'tkhd flags: enabled + in movie');
  tkhd.skip(8 + 8 + 36);
  const width = tkhd.u32() / 65536, height = tkhd.u32() / 65536;

  const er = new Reader(f, path(trak, 'edts', 'elst').body);
  const ev = er.full().version;
  const elst: [number, number][] = [];
  for (let n = er.u32(), i = 0; i < n; i++) {
    elst.push(ev === 1 ? [er.u64(), er.i64()] : [er.u32(), er.i32()]);
    assert.equal(er.u16(), 1, 'media rate integer');
    assert.equal(er.u16(), 0, 'media rate fraction');
  }

  const md = new Reader(f, path(trak, 'mdia', 'mdhd').body);
  const mv = md.full().version;
  let timescale: number, mediaDuration: number;
  if (mv === 1) { md.skip(16); timescale = md.u32(); mediaDuration = md.u64(); }
  else { md.skip(8); timescale = md.u32(); mediaDuration = md.u32(); }
  assert.equal(md.u16(), 0x55c4, 'language und');

  const hd = new Reader(f, path(trak, 'mdia', 'hdlr').body);
  hd.full(); hd.u32();
  const handler = hd.str(4);

  const stbl = path(trak, 'mdia', 'minf', 'stbl');
  const rd = (t: string) => { const r = new Reader(f, child(stbl, t).body); r.full(); return r; };
  const stts: [number, number][] = [];
  { const r = rd('stts'); for (let n = r.u32(), i = 0; i < n; i++) stts.push([r.u32(), r.u32()]); }
  let ctts: [number, number][] | null = null;
  if (maybe(stbl, 'ctts')) { ctts = []; const r = rd('ctts'); for (let n = r.u32(), i = 0; i < n; i++) ctts.push([r.u32(), r.u32()]); }
  let stss: number[] | null = null;
  if (maybe(stbl, 'stss')) { stss = []; const r = rd('stss'); for (let n = r.u32(), i = 0; i < n; i++) stss.push(r.u32()); }
  const stsc: [number, number, number][] = [];
  { const r = rd('stsc'); for (let n = r.u32(), i = 0; i < n; i++) stsc.push([r.u32(), r.u32(), r.u32()]); }
  const sizes: number[] = [];
  { const r = rd('stsz'); assert.equal(r.u32(), 0, 'stsz sample_size 0 (sizes listed)'); for (let n = r.u32(), i = 0; i < n; i++) sizes.push(r.u32()); }
  assert.ok(!maybe(stbl, 'stco'), 'uses co64, not stco');
  const offsets: number[] = [];
  { const r = rd('co64'); for (let n = r.u32(), i = 0; i < n; i++) offsets.push(r.u64()); }
  const stsdR = rd('stsd');
  assert.equal(stsdR.u32(), 1, 'one sample entry');
  const stsd = child(stbl, 'stsd');
  const entryStart = stsd.body + 8;
  const entry: Box = { type: String.fromCharCode(...f.subarray(entryStart + 4, entryStart + 8)), start: entryStart, size: new DataView(f.buffer, f.byteOffset).getUint32(entryStart), body: entryStart + 8, children: [] };
  assert.equal(entry.start + entry.size, stsd.start + stsd.size, 'sample entry fills stsd');
  return { handler, timescale, mediaDuration, tkhdDuration, width, height, stts, ctts, stss, stsc, sizes, offsets, elst, entry, f };
}

/** File position of every sample, from stsc + co64 + stsz. */
function samplePositions(t: TrackTables): number[] {
  const out: number[] = [];
  let s = 0;
  for (let c = 0; c < t.offsets.length; c++) {
    let per = 0;
    for (const [first, n] of t.stsc) if (first <= c + 1) per = n;
    let off = t.offsets[c];
    for (let i = 0; i < per; i++) { out.push(off); off += t.sizes[s++]; }
  }
  assert.equal(s, t.sizes.length, 'stsc covers every sample exactly');
  return out;
}

function expandRuns(runs: [number, number][]): number[] {
  const out: number[] = [];
  for (const [n, v] of runs) for (let i = 0; i < n; i++) out.push(v);
  return out;
}

/** Child boxes of a sample entry after its fixed fields. */
function entryChildren(f: Uint8Array, entry: Box, fixed: number): Box[] {
  return readBoxes(f, entry.body + fixed, entry.start + entry.size);
}

// ------------------------------------------------------------------ made-up streams

/** Sample payload that says which track and sample it is, with a length that varies. */
function payload(track: number, index: number, size: number): Uint8Array {
  const b = new Uint8Array(size);
  b[0] = track; b[1] = (index >> 8) & 0xff; b[2] = index & 0xff;
  for (let i = 3; i < size; i++) b[i] = (index * 31 + i * 7 + track) & 0xff;
  return b;
}

const AVCC = Uint8Array.from([0x01, 0x64, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x28, 0x01, 0x00, 0x02, 0x68, 0xee]);
const ASC = Uint8Array.from([0x11, 0x90]);

function makeAv(opts: { frames: number; fps: number; audioSeconds: number; priming: number; keyEvery: number; color?: boolean; reserve?: number }) {
  const sink = new MemorySink();
  const timescale = videoTimescale(opts.fps);
  const frameDur = timescale / opts.fps;
  const rate = 48000;
  const presentSamples = Math.round(opts.frames / opts.fps * rate);
  const mux = new Mp4Muxer({
    sink, creationTime: 1_765_000_000, reserveMoov: opts.reserve,
    video: { width: 1280, height: 720, timescale, frameDuration: frameDur, color: opts.color ? { primaries: 1, transfer: 13, matrix: 1, fullRange: false } : null },
    audio: { sampleRate: rate, channels: 2, editStart: opts.priming, editDuration: presentSamples },
  });
  const aFrames = Math.ceil((opts.audioSeconds * rate + opts.priming) / 1024);
  const audio: Mp4Sample[] = [];
  for (let i = 0; i < aFrames; i++) audio.push({ data: payload(2, i, 300 + (i * 13) % 200), pts: i * 1024, duration: 1024 });
  mux.setAudioDescription(ASC);
  for (const a of audio) mux.addAudio(a);
  mux.endTrack('audio');
  assert.equal(mux.position, 48 + (opts.reserve ?? 0), 'nothing but the header is written before video arrives');
  const video: Mp4Sample[] = [];
  for (let i = 0; i < opts.frames; i++) {
    const s: Mp4Sample = { data: payload(1, i, i % opts.keyEvery === 0 ? 5000 : 800 + (i * 37) % 900), pts: toUnits(Math.round(i * 1e6 / opts.fps), timescale), duration: toUnits(Math.round(1e6 / opts.fps), timescale), key: i % opts.keyEvery === 0 };
    video.push(s);
    if (i === 0) mux.setVideoDescription(AVCC);
    mux.addVideo(s);
  }
  mux.endTrack('video');
  const summary = mux.finish();
  return { sink, file: sink.file(), summary, audio, video, timescale, frameDur, presentSamples, aFrames };
}

// ------------------------------------------------------------------ tests

test('codec: H.264 levels and codec strings', () => {
  assert.equal(avcLevel(1920, 1080, 30, 12e6), 40);
  assert.equal(avcLevel(1920, 1080, 60, 20e6), 42);
  assert.equal(avcLevel(1280, 720, 30, 6.5e6), 31);
  assert.equal(avcLevel(1280, 720, 60, 11e6), 32);
  assert.equal(avcLevel(1440, 1080, 60, 16e6), 42);
  assert.equal(avcLevel(3840, 2160, 60, 40e6), 52);
  assert.equal(avcCodecString('high', 40), 'avc1.640028');
  assert.equal(avcCodecString('high', 42), 'avc1.64002A');
  assert.equal(avcCodecString('main', 31), 'avc1.4D001F');
  assert.equal(avcCodecString('baseline', 32), 'avc1.42E020');
});

test('codec: bit rates, timescales, colours, avcC/ASC parsing', () => {
  assert.equal(videoBitrate(1920, 1080, 30), 12e6);
  assert.equal(videoBitrate(1920, 1080, 60), 20e6);
  const r720 = videoBitrate(1280, 720, 30);
  assert.ok(r720 > 5e6 && r720 < 8e6, `720p30 rate ${r720}`);
  assert.equal(videoBitrate(1920, 1080, 30, 24), 6e6);
  assert.equal(videoTimescale(30), 90000);
  assert.equal(videoTimescale(60), 90000);
  assert.equal(videoTimescale(29.97002997002997), 30000);
  assert.equal(toUnits(16667, 90000), 1500);
  assert.equal(toUnits(33333, 90000), 3000);
  assert.deepEqual(colorCodes({ primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: false }), { primaries: 1, transfer: 13, matrix: 1, fullRange: false });
  assert.equal(colorCodes({ primaries: 'bt709', transfer: 'weird', matrix: 'bt709' }), null);
  assert.deepEqual(parseAvcC(AVCC), { profile: 0x64, compat: 0, level: 0x28, nalLengthSize: 4, sps: 1, pps: 1 });
  assert.deepEqual(parseAsc(ASC), { objectType: 2, sampleRate: 48000, channels: 2 });
});

test('mdat size patch: 32-bit and 64-bit', () => {
  const small = mdatSizePatch(32, 1000);
  assert.equal(small.offset, 40);
  assert.deepEqual([...small.bytes], [0, 0, 0x03, 0xf0]);
  const big = mdatSizePatch(32, 5_000_000_000);
  assert.equal(big.offset, 32);
  assert.equal(big.bytes.length, 16);
  const dv = new DataView(big.bytes.buffer);
  assert.equal(dv.getUint32(0), 1);
  assert.equal(String.fromCharCode(...big.bytes.subarray(4, 8)), 'mdat');
  assert.equal(Number(dv.getBigUint64(8)), 5_000_000_016);
});

test('A/V file: top-level boxes and sizes', () => {
  const { file, summary } = makeAv({ frames: 75, fps: 30, audioSeconds: 2.5, priming: 1024, keyEvery: 60 });
  const top = readBoxes(file, 0, file.length);
  assert.deepEqual(top.map((b) => b.type), ['ftyp', 'free', 'mdat', 'moov']);
  assert.equal(top[0].size, 32);
  assert.equal(String.fromCharCode(...file.subarray(8, 12)), 'isom');
  assert.equal(top[1].size, 8);
  assert.equal(top[2].start, 40);
  assert.equal(top[2].start + top[2].size, top[3].start, 'mdat ends where moov starts');
  assert.equal(summary.bytes, file.length);
  const moov = top[3];
  assert.deepEqual(moov.children.map((b) => b.type), ['mvhd', 'trak', 'trak']);
  for (const trak of moov.children.filter((b) => b.type === 'trak')) {
    assert.deepEqual(trak.children.map((b) => b.type), ['tkhd', 'edts', 'mdia']);
    assert.deepEqual(child(trak, 'mdia').children.map((b) => b.type), ['mdhd', 'hdlr', 'minf']);
  }
});

test('A/V file: video sample tables', () => {
  const { file, video, timescale, frameDur } = makeAv({ frames: 75, fps: 30, audioSeconds: 2.5, priming: 1024, keyEvery: 60 });
  const moov = readBoxes(file, 0, file.length)[3];
  const v = tables(file, moov.children.filter((b) => b.type === 'trak')[0]);
  assert.equal(v.handler, 'vide');
  assert.equal(v.timescale, 90000);
  assert.equal(timescale, 90000);
  assert.equal(v.width, 1280);
  assert.equal(v.height, 720);
  assert.deepEqual(v.stts, [[75, 3000]]);
  assert.equal(frameDur, 3000);
  assert.equal(v.mediaDuration, 75 * 3000);
  assert.equal(v.ctts, null, 'no ctts without reordering');
  assert.deepEqual(v.stss, [1, 61]);
  assert.deepEqual(v.elst, [[225000, 0]]);
  assert.equal(v.tkhdDuration, 225000);
  assert.deepEqual(v.sizes, video.map((s) => s.data.length));
  const pos = samplePositions(v);
  pos.forEach((p, i) => assert.deepEqual(file.subarray(p, p + v.sizes[i]), video[i].data, `video sample ${i} bytes`));
  // sample entry: avc1 with avcC, pasp
  assert.equal(v.entry.type, 'avc1');
  const er = new Reader(file, v.entry.body);
  er.skip(6);
  assert.equal(er.u16(), 1, 'data_reference_index');
  er.skip(16);
  assert.equal(er.u16(), 1280);
  assert.equal(er.u16(), 720);
  const kids = entryChildren(file, v.entry, 78);
  assert.deepEqual(kids.map((k) => k.type), ['avcC', 'pasp']);
  assert.deepEqual(file.subarray(kids[0].body, kids[0].start + kids[0].size), AVCC);
});

test('A/V file: audio sample tables, esds, edit list', () => {
  const { file, audio, presentSamples, aFrames } = makeAv({ frames: 75, fps: 30, audioSeconds: 2.5, priming: 1024, keyEvery: 60 });
  const moov = readBoxes(file, 0, file.length)[3];
  const a = tables(file, moov.children.filter((b) => b.type === 'trak')[1]);
  assert.equal(a.handler, 'soun');
  assert.equal(a.timescale, 48000);
  assert.deepEqual(a.stts, [[aFrames, 1024]]);
  assert.equal(a.mediaDuration, aFrames * 1024);
  assert.equal(a.stss, null, 'audio has no stss');
  assert.equal(presentSamples, 120000);
  // edit: skip 1024 samples of decoder delay, present exactly the video length (movie timescale 90000)
  assert.deepEqual(a.elst, [[225000, 1024]]);
  assert.equal(a.tkhdDuration, 225000);
  const pos = samplePositions(a);
  pos.forEach((p, i) => assert.deepEqual(file.subarray(p, p + a.sizes[i]), audio[i].data, `audio sample ${i} bytes`));
  assert.equal(a.entry.type, 'mp4a');
  const r = new Reader(file, a.entry.body);
  r.skip(6);
  assert.equal(r.u16(), 1);
  r.skip(8);
  assert.equal(r.u16(), 2, 'channels');
  assert.equal(r.u16(), 16, 'sample size');
  r.skip(4);
  assert.equal(r.u32(), 48000 * 65536, 'sample rate 16.16');
  const kids = entryChildren(file, a.entry, 28);
  assert.deepEqual(kids.map((k) => k.type), ['esds']);
  const e = new Reader(file, kids[0].body);
  e.full();
  assert.equal(e.u8(), 0x03, 'ES_Descriptor');
  const esLen = e.u8();
  assert.equal(e.off + esLen, kids[0].start + kids[0].size, 'ES_Descriptor length');
  assert.equal(e.u16(), 2, 'ES_ID = track id');
  e.u8();
  assert.equal(e.u8(), 0x04, 'DecoderConfigDescriptor');
  e.u8();
  assert.equal(e.u8(), 0x40, 'MPEG-4 audio');
  assert.equal(e.u8(), 0x15, 'audio stream');
  const bufferSize = e.u24(), maxBr = e.u32(), avgBr = e.u32();
  assert.equal(bufferSize, Math.max(...a.sizes));
  assert.ok(avgBr > 0 && maxBr >= avgBr, `bit rates ${avgBr} / ${maxBr}`);
  assert.equal(e.u8(), 0x05, 'DecoderSpecificInfo');
  assert.equal(e.u8(), 2);
  assert.deepEqual([e.u8(), e.u8()], [...ASC]);
  assert.equal(e.u8(), 0x06, 'SLConfigDescriptor');
  assert.equal(e.u8(), 1);
  assert.equal(e.u8(), 2);
});

test('A/V file: interleaved chunks of about half a second, inside mdat, in order', () => {
  const { file } = makeAv({ frames: 300, fps: 60, audioSeconds: 5, priming: 1024, keyEvery: 120 });
  const top = readBoxes(file, 0, file.length);
  const mdat = top[2];
  const traks = top[3].children.filter((b) => b.type === 'trak');
  const v = tables(file, traks[0]), a = tables(file, traks[1]);
  const all = [...v.offsets.map((o) => ({ o, k: 'v' })), ...a.offsets.map((o) => ({ o, k: 'a' }))].sort((x, y) => x.o - y.o);
  assert.equal(all[0].o, mdat.body, 'first chunk starts the mdat payload');
  for (let i = 1; i < all.length; i++) assert.notEqual(all[i].k, all[i - 1].k, 'chunks alternate between tracks');
  // video chunks hold 30 frames (0.5 s at 60 fps) except maybe the last
  const vPer = v.stsc;
  assert.equal(vPer[0][1], 30);
  assert.equal(v.offsets.length, 10);
  // every chunk lies inside mdat and samples do not overlap
  const vp = samplePositions(v), ap = samplePositions(a);
  const spans = [...vp.map((p, i) => [p, p + v.sizes[i]]), ...ap.map((p, i) => [p, p + a.sizes[i]])].sort((x, y) => x[0] - y[0]);
  for (let i = 0; i < spans.length; i++) {
    assert.ok(spans[i][0] >= mdat.body && spans[i][1] <= mdat.start + mdat.size, 'sample inside mdat');
    if (i) assert.equal(spans[i][0], spans[i - 1][1], 'samples are packed without gaps');
  }
  assert.equal(spans[spans.length - 1][1], mdat.start + mdat.size, 'mdat holds exactly the samples');
  // durations: video 5 s, audio presented 5 s
  const mvhd = new Reader(file, child(top[3], 'mvhd').body);
  mvhd.full(); mvhd.skip(8);
  assert.equal(mvhd.u32(), 90000, 'movie timescale = video timescale');
  assert.equal(mvhd.u32(), 450000, 'movie duration 5 s');
  const next = new Reader(file, child(top[3], 'mvhd').start + child(top[3], 'mvhd').size - 4).u32();
  assert.equal(next, 3, 'next_track_ID');
  assert.equal(v.tkhdDuration, 450000);
  assert.equal(a.tkhdDuration, 450000);
});

test('colr box from the encoder colour space', () => {
  const { file } = makeAv({ frames: 10, fps: 30, audioSeconds: 10 / 30, priming: 0, keyEvery: 60, color: true });
  const v = tables(file, readBoxes(file, 0, file.length)[3].children.filter((b) => b.type === 'trak')[0]);
  const kids = entryChildren(file, v.entry, 78);
  assert.deepEqual(kids.map((k) => k.type), ['avcC', 'colr', 'pasp']);
  const r = new Reader(file, kids[1].body);
  assert.equal(r.str(4), 'nclx');
  assert.deepEqual([r.u16(), r.u16(), r.u16(), r.u8()], [1, 13, 1, 0]);
});

test('reordered frames (B-frames): ctts, decode times, edit hides the delay', () => {
  const sink = new MemorySink();
  const mux = new Mp4Muxer({ sink, creationTime: 0, video: { width: 640, height: 360, timescale: 30000, frameDuration: 1000, description: AVCC } });
  // display order 0..8, decode order I0 P3 B1 B2 P6 B4 B5 P8 B7
  const order = [0, 3, 1, 2, 6, 4, 5, 8, 7];
  order.forEach((p, i) => mux.addVideo({ data: payload(1, i, 100 + p), pts: p * 1000, duration: 1000, key: p === 0 }));
  mux.finish();
  const file = sink.file();
  const v = tables(file, readBoxes(file, 0, file.length)[3].children.find((b) => b.type === 'trak')!);
  assert.deepEqual(v.stts, [[9, 1000]]);
  const dts = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000];
  const ctts = expandRuns(v.ctts!);
  // composition = pts + shift, shift = 2 frames (P3 decodes at 1000 but shows at 3000 -> offset 2000 ... I0 needs >= 0)
  const comp = dts.map((d, i) => d + ctts[i]);
  const shift = comp[0];
  assert.deepEqual(comp.map((c) => c - shift), order.map((p) => p * 1000), 'composition times follow display order');
  assert.ok(ctts.every((c) => c >= 0));
  assert.deepEqual(v.elst, [[9000, shift]], 'presentation starts at the first displayed frame and lasts 9 frames');
  assert.deepEqual(v.stss, [1]);
});

test('video-only file, samples given late description, errors', () => {
  const sink = new MemorySink();
  const mux = new Mp4Muxer({ sink, video: { width: 320, height: 240, timescale: 90000, frameDuration: 1500 } });
  for (let i = 0; i < 5; i++) mux.addVideo({ data: payload(1, i, 50), pts: i * 1500, key: i === 0 });
  assert.throws(() => mux.finish(), /no decoder configuration/);
  const sink2 = new MemorySink();
  const mux2 = new Mp4Muxer({ sink: sink2, video: { width: 320, height: 240, timescale: 90000, frameDuration: 1500 } });
  for (let i = 0; i < 5; i++) mux2.addVideo({ data: payload(1, i, 50), pts: i * 1500, key: true });
  mux2.setVideoDescription(AVCC);
  const sum = mux2.finish();
  const file = sink2.file();
  const top = readBoxes(file, 0, file.length);
  assert.deepEqual(top.map((b) => b.type), ['ftyp', 'free', 'mdat', 'moov']);
  const v = tables(file, top[3].children.find((b) => b.type === 'trak')!);
  assert.equal(v.stss, null, 'no stss when every sample is a key frame');
  assert.deepEqual(v.stts, [[5, 1500]], 'last frame takes the frame duration');
  assert.equal(sum.duration, 5 * 1500 / 90000);
  assert.throws(() => mux2.addVideo({ data: payload(1, 9, 5), pts: 0 }), /finished/);
  assert.throws(() => new Mp4Muxer({ sink: new MemorySink() }), /at least one track/);
});

test('audio that starts late gets an empty edit; audio with negative start skips it', () => {
  for (const first of [2048, -2048]) {
    const sink = new MemorySink();
    const mux = new Mp4Muxer({ sink, audio: { sampleRate: 48000, channels: 2, description: ASC } });
    for (let i = 0; i < 50; i++) mux.addAudio({ data: payload(2, i, 10), pts: first + i * 1024, duration: 1024 });
    mux.finish();
    const file = sink.file();
    const a = tables(file, readBoxes(file, 0, file.length)[3].children.find((b) => b.type === 'trak')!);
    if (first > 0) assert.deepEqual(a.elst, [[2048, -1], [50 * 1024, 0]]);
    else assert.deepEqual(a.elst, [[50 * 1024 - 2048, 2048]]);
  }
});

test('moov in the reserved space at the start (faststart)', () => {
  const frames = 300, fps = 60, seconds = 5;
  const reserve = estimateMoovBytes({ videoFrames: frames, audioFrames: Math.ceil(seconds * 48000 / 1024) + 1, seconds });
  const { file, summary, video, audio } = makeAv({ frames, fps, audioSeconds: seconds, priming: 0, keyEvery: 120, reserve });
  assert.ok(summary.moovAtStart, 'moov fits');
  assert.ok(summary.moovBytes <= reserve);
  const top = readBoxes(file, 0, file.length);
  assert.deepEqual(top.map((b) => b.type), ['ftyp', 'moov', 'free', 'free', 'mdat']);
  assert.equal(top[1].start, 32);
  assert.equal(top[1].size + top[2].size, reserve, 'moov + free fill the reserved space');
  assert.equal(top[3].size, 8);
  assert.equal(top[4].start + top[4].size, file.length, 'file ends with the mdat');
  const traks = top[1].children.filter((b) => b.type === 'trak');
  const v = tables(file, traks[0]), a = tables(file, traks[1]);
  samplePositions(v).forEach((p, i) => assert.deepEqual(file.subarray(p, p + v.sizes[i]), video[i].data, `video sample ${i}`));
  samplePositions(a).forEach((p, i) => assert.deepEqual(file.subarray(p, p + a.sizes[i]), audio[i].data, `audio sample ${i}`));
});

test('moov that does not fit the reserved space goes to the end', () => {
  const { file, summary, video } = makeAv({ frames: 600, fps: 60, audioSeconds: 10, priming: 0, keyEvery: 120, reserve: 1024 });
  assert.equal(summary.moovAtStart, false);
  const top = readBoxes(file, 0, file.length);
  assert.deepEqual(top.map((b) => b.type), ['ftyp', 'free', 'free', 'mdat', 'moov']);
  assert.equal(top[1].size, 1024);
  const v = tables(file, top[4].children.filter((b) => b.type === 'trak')[0]);
  samplePositions(v).forEach((p, i) => assert.deepEqual(file.subarray(p, p + v.sizes[i]), video[i].data, `video sample ${i}`));
});

test('moov estimate covers real streams (every frame a key frame, 10 s to 20 min)', () => {
  for (const [seconds, fps] of [[1, 30], [10, 30], [54.4, 60], [600, 60], [1200, 30]]) {
    const frames = Math.round(seconds * fps), aFrames = Math.ceil(seconds * 48000 / 1024);
    const sink = new MemorySink();
    const est = estimateMoovBytes({ videoFrames: frames, audioFrames: aFrames, seconds });
    const mux = new Mp4Muxer({ sink, reserveMoov: est, video: { width: 1920, height: 1080, timescale: 90000, frameDuration: 90000 / fps, description: AVCC, color: { primaries: 1, transfer: 13, matrix: 1, fullRange: false } }, audio: { sampleRate: 48000, channels: 2, description: ASC, editDuration: Math.round(seconds * 48000) } });
    for (let i = 0; i < aFrames; i++) mux.addAudio({ data: new Uint8Array(3), pts: i * 1024, duration: 1024 });
    mux.endTrack('audio');
    for (let i = 0; i < frames; i++) mux.addVideo({ data: new Uint8Array(5), pts: i * 90000 / fps, duration: 90000 / fps, key: i % 2 === 0 });
    const sum = mux.finish();
    assert.ok(sum.moovAtStart, `${seconds} s @ ${fps}: moov ${sum.moovBytes} > estimate ${est}`);
    assert.ok(est < sum.moovBytes * 1.6 + 8192, `${seconds} s @ ${fps}: estimate ${est} far above moov ${sum.moovBytes}`);
  }
});

test('many samples: tables stay consistent (10 minutes at 60 fps)', () => {
  const sink = new MemorySink();
  const mux = new Mp4Muxer({ sink, video: { width: 1920, height: 1080, timescale: 90000, frameDuration: 1500, description: AVCC }, audio: { sampleRate: 48000, channels: 2, description: ASC } });
  const frames = 36000, aFrames = Math.ceil(600 * 48000 / 1024);
  for (let i = 0; i < aFrames; i++) mux.addAudio({ data: new Uint8Array(4), pts: i * 1024, duration: 1024 });
  mux.endTrack('audio');
  for (let i = 0; i < frames; i++) mux.addVideo({ data: new Uint8Array(8), pts: i * 1500, duration: 1500, key: i % 120 === 0 });
  const sum = mux.finish();
  assert.equal(sum.tracks[0].samples, frames);
  assert.equal(sum.tracks[1].samples, aFrames);
  assert.equal(sum.tracks[0].chunks, 1200);
  assert.ok(Math.abs(sum.duration - 600) < 1e-9);
  const file = sink.file();
  const traks = readBoxes(file, 0, file.length)[3].children.filter((b) => b.type === 'trak');
  const v = tables(file, traks[0]);
  assert.equal(v.stss!.length, 300);
  assert.deepEqual(v.stsc, [[1, 30, 1]]);
});

// ------------------------------------------------------------------ sound level after AAC

test('applyLimiterGain: each over gets its gain, the rest of the sound stays as it was', () => {
  const rate = 48000, n = rate * 3;
  const make = () => [new Float32Array(n).fill(0.5), new Float32Array(n).fill(-0.25)];
  const ch = make();
  const overs = [{ at: 30000, peak: 1.2 }, { at: 30500, peak: 1.05 }, { at: 100000, peak: 1.1 }, { at: n - 3, peak: 1.3 }, { at: -5, peak: 2 }];
  const lowest = applyLimiterGain(ch, overs, rate, 0.95);
  const gainAt = (i: number) => ch[0][i] / 0.5;
  for (const o of overs.filter((x) => x.at >= 0)) {
    assert.ok(gainAt(o.at) <= 0.95 / o.peak + 1e-6, `over at ${o.at}: gain ${gainAt(o.at)} > ${0.95 / o.peak}`);
    assert.ok(Math.abs(ch[1][o.at] / -0.25 - gainAt(o.at)) < 1e-6, 'both channels get the same gain');
  }
  assert.ok(Math.abs(lowest - 0.95 / 1.3) < 1e-6, `lowest gain ${lowest}`);
  // untouched far from the overs; recovered within 0.5 s after one
  assert.equal(gainAt(0), 1);
  assert.equal(gainAt(20000), 1);
  assert.equal(gainAt(70000), 1);
  assert.equal(gainAt(140000), 1);
  assert.ok(gainAt(30500 + 24000) > 0.9999, `0.5 s after: ${gainAt(30500 + 24000)}`);
  // turned down a little before the over (10 ms hold) and smoothly: no step bigger than 1/240 of the drop
  assert.ok(gainAt(30000 - 400) < 1, 'turned down a little before the over');
  let step = 0;
  for (let i = 1; i < n; i++) step = Math.max(step, Math.abs(gainAt(i) - gainAt(i - 1)));
  assert.ok(step <= (1 - 0.95 / 1.3) / 240 + 1e-6, `largest gain step ${step}`);
  // nothing to do
  const quiet = make();
  assert.equal(applyLimiterGain(quiet, [{ at: 5000, peak: 0.9 }], rate, 0.95), 1);
  assert.deepEqual([quiet[0][5000], quiet[1][5000]], [0.5, -0.25]);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
