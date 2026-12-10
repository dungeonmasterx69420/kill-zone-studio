// MP4 (ISO BMFF) writer for one H.264 video track and one AAC-LC audio track.
// Layout: ftyp, [free: space reserved for the moov], free (8 bytes, room for a 64-bit mdat size),
// mdat (samples, written as they come, interleaved in chunks of about half a second). The moov is
// written into the reserved space at the start when it fits (players can start without reading the
// end of the file, like ffmpeg's +faststart), otherwise after the mdat. Sample data goes straight
// to the sink; only the sample tables stay in memory. Plain TypeScript, no DOM: runs in Node.
import { ByteWriter } from './bytes.ts';

/** Where the file goes. append() calls arrive in file order; patch() rewrites bytes already appended. */
export interface Mp4Sink {
  append(bytes: Uint8Array): void;
  patch(offset: number, bytes: Uint8Array): void;
}

export interface Mp4Color {
  /** ISO/IEC 23091-2 code points (1 = BT.709, 13 = sRGB transfer, ...) */
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
}

export interface Mp4VideoTrack {
  width: number;
  height: number;
  /** units per second for sample times (e.g. 90000) */
  timescale: number;
  /** duration of one frame in timescale units, used for the last frame when it has none */
  frameDuration: number;
  /** avcC payload (AVCDecoderConfigurationRecord); may also be given later with setVideoDescription */
  description?: Uint8Array;
  /** written as a colr (nclx) box when given */
  color?: Mp4Color | null;
}

export interface Mp4AudioTrack {
  sampleRate: number;
  channels: number;
  /** AudioSpecificConfig; may also be given later with setAudioDescription */
  description?: Uint8Array;
  /** samples of decoder delay to skip at the start (edit list media_time), in sample-rate units */
  editStart?: number;
  /** samples to present after editStart (edit list duration), default: all that remain */
  editDuration?: number;
}

export interface Mp4Sample {
  data: Uint8Array;
  /** presentation time in the track's timescale (audio: sample rate), integer */
  pts: number;
  /** duration in the track's timescale; video: defaults to the gap to the next frame */
  duration?: number;
  /** sync sample (video key frame); audio samples are always sync */
  key?: boolean;
}

export interface Mp4MuxerOptions {
  sink: Mp4Sink;
  video?: Mp4VideoTrack | null;
  audio?: Mp4AudioTrack | null;
  /** seconds of one track written before switching to the other (default 0.5) */
  chunkDuration?: number;
  /** creation time, Unix seconds (default: now) */
  creationTime?: number;
  /** bytes kept free after ftyp for the moov (see estimateMoovBytes); 0 = moov at the end */
  reserveMoov?: number;
}

export interface Mp4Summary {
  bytes: number;
  /** the moov went into the reserved space at the start */
  moovAtStart: boolean;
  moovBytes: number;
  /** movie duration in seconds (longest track as presented) */
  duration: number;
  tracks: { kind: 'video' | 'audio'; samples: number; chunks: number; mediaDuration: number; presentedDuration: number; bytes: number }[];
}

type Kind = 'video' | 'audio';

interface Track {
  id: number;
  kind: Kind;
  timescale: number;
  description: Uint8Array | null;
  // pending samples (not yet in the file), a queue with a moving head
  queue: Mp4Sample[];
  queueTimes: number[];   // seconds, never decreasing
  head: number;
  lastTime: number;
  ended: boolean;
  // tables of written samples, decode order
  sizes: number[];
  pts: number[];
  durs: number[];         // NaN = not given
  keys: number[];         // 1-based sample numbers of sync samples
  chunkOffsets: number[];
  chunkCounts: number[];
  bytes: number;
}

/** Track timing computed at the end. */
interface Timing {
  sttsDurs: number[];
  ctts: number[] | null;
  mediaDuration: number;
  /** media time where presentation starts (edit list media_time) */
  mediaStart: number;
  /** track units of empty edit before the media starts */
  emptyBefore: number;
  /** track units presented from mediaStart */
  presented: number;
  /** decode time of every sample, for the bitrate numbers */
  dts: number[];
}

const FTYP_SIZE = 32;
const MP4_EPOCH_OFFSET = 2_082_844_800;   // seconds from 1904-01-01 to 1970-01-01
const U32_MAX = 0xffff_ffff;
const UNITY_MATRIX = [0x0001_0000, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000];

/** Bytes that set the mdat size once its payload length is known. free(8) + mdat header(8) sit at
 *  `at`: a 32-bit size goes into the mdat header; a payload over 4 GB turns the 16 bytes into a
 *  mdat header with a 64-bit size (the free box is used up). */
export function mdatSizePatch(at: number, payload: number): { offset: number; bytes: Uint8Array } {
  if (payload + 8 <= U32_MAX) {
    const w = new ByteWriter(4);
    w.u32(payload + 8);
    return { offset: at + 8, bytes: w.finish() };
  }
  const w = new ByteWriter(16);
  w.u32(1).fourcc('mdat').u64(payload + 16);
  return { offset: at, bytes: w.finish() };
}

/** Upper estimate of the moov size for a stream of known length, for Mp4MuxerOptions.reserveMoov.
 *  Assumes frames in presentation order (no composition offsets); counts every video frame as a
 *  possible key frame. A moov that still does not fit simply goes to the end of the file. */
export function estimateMoovBytes(o: { videoFrames: number; audioFrames: number; seconds: number; chunkDuration?: number }): number {
  const chunks = Math.ceil(o.seconds / (o.chunkDuration ?? 0.5)) + 4;
  const fixed = 4096 + 2 * 1024;                       // headers, sample entries with avcC/esds
  const video = o.videoFrames > 0 ? 8 * o.videoFrames + 20 * chunks + 8 * 64 : 0;   // stsz + stss, co64 + stsc, stts
  const audio = o.audioFrames > 0 ? 4 * o.audioFrames + 20 * chunks + 8 * 16 : 0;
  return Math.ceil((fixed + video + audio) * 1.1);
}

export class Mp4Muxer {
  private sink: Mp4Sink;
  private tracks: Track[] = [];
  private video: Track | null = null;
  private audio: Track | null = null;
  private videoCfg: Mp4VideoTrack | null;
  private audioCfg: Mp4AudioTrack | null;
  private chunkDuration: number;
  private creationTime: number;
  private pos = 0;
  private finished = false;
  private readonly reserveAt = FTYP_SIZE;
  private reserve = 0;
  /** start of free(8) + mdat header(8) */
  private mdatAt = FTYP_SIZE;

  constructor(opts: Mp4MuxerOptions) {
    this.sink = opts.sink;
    this.videoCfg = opts.video ?? null;
    this.audioCfg = opts.audio ?? null;
    this.chunkDuration = opts.chunkDuration ?? 0.5;
    this.creationTime = Math.floor(opts.creationTime ?? Date.now() / 1000);
    if (!this.videoCfg && !this.audioCfg) throw new Error('an MP4 needs at least one track');
    if (this.videoCfg) {
      const v = this.videoCfg;
      if (!(v.width > 0 && v.height > 0 && v.width < 65536 && v.height < 65536)) throw new Error(`bad video size ${v.width}x${v.height}`);
      if (!(Number.isInteger(v.timescale) && v.timescale > 0)) throw new Error(`bad video timescale ${v.timescale}`);
      this.video = this.addTrack('video', v.timescale, v.description ?? null);
    }
    if (this.audioCfg) {
      const a = this.audioCfg;
      if (!(Number.isInteger(a.sampleRate) && a.sampleRate > 0 && a.sampleRate < 65536)) throw new Error(`bad audio sample rate ${a.sampleRate}`);
      if (!(a.channels >= 1 && a.channels <= 8)) throw new Error(`bad audio channel count ${a.channels}`);
      this.audio = this.addTrack('audio', a.sampleRate, a.description ?? null);
    }
    const reserve = Math.max(0, Math.round(opts.reserveMoov ?? 0));
    if (reserve && (reserve < 1024 || reserve > 0x7fff_ffff)) throw new Error(`bad moov reserve ${reserve}`);
    this.reserve = reserve;
    this.mdatAt = FTYP_SIZE + reserve;
    const w = new ByteWriter(64 + reserve);
    const ftyp = w.box('ftyp');
    w.fourcc('isom').u32(0x200).fourcc('isom').fourcc('iso2').fourcc('avc1').fourcc('mp41');
    w.end(ftyp);
    if (reserve) w.u32(reserve).fourcc('free').zeros(reserve - 8);
    w.u32(8).fourcc('free');
    w.u32(0).fourcc('mdat');   // size set by finish()
    this.write(w.finish());
  }

  /** Bytes given to the sink so far. */
  get position(): number { return this.pos; }

  /** avcC from the encoder; `color` (when given) replaces the colour of the track options. */
  setVideoDescription(avcC: Uint8Array, color?: Mp4Color | null): void {
    if (!this.video || !this.videoCfg) throw new Error('no video track');
    this.video.description = avcC.slice();
    if (color !== undefined) this.videoCfg = { ...this.videoCfg, color };
  }

  setAudioDescription(asc: Uint8Array): void {
    if (!this.audio) throw new Error('no audio track');
    this.audio.description = asc.slice();
  }

  /** Video samples in decode order (the order the encoder gives them). */
  addVideo(s: Mp4Sample): void {
    if (!this.video) throw new Error('no video track');
    this.add(this.video, s);
  }

  addAudio(s: Mp4Sample): void {
    if (!this.audio) throw new Error('no audio track');
    this.add(this.audio, { ...s, key: true });
  }

  /** No more samples for this track (lets the other track's chunks be written without waiting). */
  endTrack(kind: Kind): void {
    const t = kind === 'video' ? this.video : this.audio;
    if (!t) return;
    t.ended = true;
    this.drain(false);
  }

  /** Writes what is left and the moov box, then patches the mdat size. */
  finish(): Mp4Summary {
    if (this.finished) throw new Error('the MP4 is already finished');
    for (const t of this.tracks) t.ended = true;
    this.drain(true);
    for (const t of this.tracks) {
      if (!t.sizes.length) throw new Error(`the ${t.kind} track has no samples`);
      if (!t.description) throw new Error(`the ${t.kind} track has no decoder configuration`);
    }
    this.finished = true;
    const timings = new Map<Track, Timing>();
    for (const t of this.tracks) timings.set(t, this.timing(t));
    const mdatPayload = this.pos - (this.mdatAt + 16);
    const moov = this.buildMoov(timings);
    // into the reserved space when it fits exactly or leaves room for a free box after it
    const room = this.reserve - moov.length;
    const atStart = this.reserve > 0 && (room === 0 || room >= 8);
    if (atStart) {
      const w = new ByteWriter(moov.length + 8);
      w.bytes(moov);
      if (room) w.u32(room).fourcc('free');
      this.sink.patch(this.reserveAt, w.finish());
    } else {
      this.write(moov);
    }
    const p = mdatSizePatch(this.mdatAt, mdatPayload);
    this.sink.patch(p.offset, p.bytes);
    let duration = 0;
    const tracks: Mp4Summary['tracks'] = [];
    for (const t of this.tracks) {
      const tm = timings.get(t)!;
      const presented = (tm.emptyBefore + tm.presented) / t.timescale;
      duration = Math.max(duration, presented);
      tracks.push({ kind: t.kind, samples: t.sizes.length, chunks: t.chunkOffsets.length, mediaDuration: tm.mediaDuration / t.timescale, presentedDuration: presented, bytes: t.bytes });
    }
    return { bytes: this.pos, moovAtStart: atStart, moovBytes: moov.length, duration, tracks };
  }

  // ---------------------------------------------------------------- writing samples

  private addTrack(kind: Kind, timescale: number, description: Uint8Array | null): Track {
    const t: Track = {
      id: this.tracks.length + 1, kind, timescale, description: description ? description.slice() : null,
      queue: [], queueTimes: [], head: 0, lastTime: -Infinity, ended: false,
      sizes: [], pts: [], durs: [], keys: [], chunkOffsets: [], chunkCounts: [], bytes: 0,
    };
    this.tracks.push(t);
    return t;
  }

  private add(t: Track, s: Mp4Sample): void {
    if (this.finished) throw new Error('the MP4 is already finished');
    if (t.ended) throw new Error(`the ${t.kind} track was already ended`);
    if (!Number.isFinite(s.pts)) throw new Error(`bad ${t.kind} timestamp ${s.pts}`);
    const time = Math.max(t.lastTime, s.pts / t.timescale);
    t.lastTime = time;
    t.queue.push(s);
    t.queueTimes.push(time);
    this.drain(false);
  }

  /** Writes every chunk that is complete. A chunk of track T starting at time t0 is written once no
   *  other track can still add a sample before t0, and T has a sample at or after t0 + chunkDuration
   *  (or T has ended). */
  private drain(final: boolean): void {
    for (;;) {
      let best: Track | null = null;
      for (const t of this.tracks) {
        if (t.head < t.queue.length && (!best || t.queueTimes[t.head] < best.queueTimes[best.head])) best = t;
      }
      if (!best) return;
      const start = best.queueTimes[best.head];
      if (!final) {
        for (const t of this.tracks) {
          if (t !== best && !t.ended && t.head >= t.queue.length && t.lastTime < start) return;
        }
      }
      const limit = start + this.chunkDuration;
      let end = best.head + 1;
      while (end < best.queue.length && best.queueTimes[end] < limit) end++;
      if (!final && !best.ended && end === best.queue.length) return;
      this.writeChunk(best, end);
    }
  }

  private writeChunk(t: Track, end: number): void {
    t.chunkOffsets.push(this.pos);
    t.chunkCounts.push(end - t.head);
    for (let i = t.head; i < end; i++) {
      const s = t.queue[i];
      const n = t.sizes.push(s.data.length);
      t.pts.push(Math.round(s.pts));
      t.durs.push(s.duration !== undefined && Number.isFinite(s.duration) ? Math.round(s.duration) : NaN);
      if (s.key) t.keys.push(n);
      t.bytes += s.data.length;
      this.write(s.data);
    }
    t.head = end;
    // drop written samples from the queue now and then
    if (t.head > 256 && t.head * 2 > t.queue.length) {
      t.queue = t.queue.slice(t.head);
      t.queueTimes = t.queueTimes.slice(t.head);
      t.head = 0;
    }
  }

  private write(bytes: Uint8Array): void {
    this.sink.append(bytes);
    this.pos += bytes.length;
  }

  // ---------------------------------------------------------------- timing

  private timing(t: Track): Timing {
    const n = t.sizes.length;
    if (t.kind === 'audio') {
      const sttsDurs: number[] = new Array(n);
      for (let i = 0; i < n; i++) {
        let d = t.durs[i];
        if (!Number.isFinite(d)) d = i + 1 < n ? t.pts[i + 1] - t.pts[i] : (i > 0 ? sttsDurs[i - 1] : 1024);
        sttsDurs[i] = Math.max(0, d);
      }
      const dts: number[] = new Array(n);
      let acc = 0;
      for (let i = 0; i < n; i++) { dts[i] = acc; acc += sttsDurs[i]; }
      const mediaDuration = acc;
      // presentation time T (stream timestamps) is media time T - pts[0]
      let mediaStart = (this.audioCfg?.editStart ?? 0) - t.pts[0];
      let emptyBefore = 0;
      if (mediaStart < 0) { emptyBefore = -mediaStart; mediaStart = 0; }
      let presented = Math.max(0, mediaDuration - mediaStart);
      const want = this.audioCfg?.editDuration;
      if (want !== undefined && Number.isFinite(want)) presented = Math.max(0, Math.min(presented, Math.round(want)));
      return { sttsDurs, ctts: null, mediaDuration, mediaStart, emptyBefore, presented, dts };
    }

    // video: decode times are the sorted presentation times, so a stream with reordered frames
    // gets composition offsets (ctts) and an edit that hides the decoder delay
    const sorted = Float64Array.from(t.pts).sort();
    const p0 = sorted[0];
    const dts: number[] = new Array(n);
    for (let i = 0; i < n; i++) dts[i] = sorted[i] - p0;
    let shift = 0;
    for (let i = 0; i < n; i++) shift = Math.max(shift, dts[i] - (t.pts[i] - p0));
    // duration of the frame shown last
    let lastIdx = 0;
    for (let i = 1; i < n; i++) if (t.pts[i] >= t.pts[lastIdx]) lastIdx = i;
    let lastDur = t.durs[lastIdx];
    if (!(Number.isFinite(lastDur) && lastDur > 0)) lastDur = this.videoCfg?.frameDuration ?? (n > 1 ? dts[n - 1] - dts[n - 2] : 1);
    const sttsDurs: number[] = new Array(n);
    for (let i = 0; i + 1 < n; i++) sttsDurs[i] = dts[i + 1] - dts[i];
    sttsDurs[n - 1] = lastDur;
    let ctts: number[] | null = null;
    if (shift > 0 || t.pts.some((p, i) => p - p0 !== dts[i])) {
      ctts = new Array(n);
      for (let i = 0; i < n; i++) ctts[i] = t.pts[i] - p0 - dts[i] + shift;
    }
    const mediaDuration = dts[n - 1] + lastDur;
    // presentation time T is composition time T - p0 + shift
    let mediaStart = shift - p0;
    let emptyBefore = 0;
    if (mediaStart < shift) { emptyBefore = shift - mediaStart; mediaStart = shift; }
    const presented = Math.max(0, (sorted[n - 1] - p0 + shift + lastDur) - mediaStart);
    return { sttsDurs, ctts, mediaDuration, mediaStart, emptyBefore, presented, dts };
  }

  private movieTimescale(): number {
    return (this.video ?? this.audio)!.timescale;
  }

  // ---------------------------------------------------------------- moov

  private buildMoov(timings: Map<Track, Timing>): Uint8Array {
    const movieScale = this.movieTimescale();
    const toMovie = (t: Track, v: number) => Math.round((v * movieScale) / t.timescale);
    const trackDur = (t: Track) => {
      const tm = timings.get(t)!;
      return toMovie(t, tm.emptyBefore) + toMovie(t, tm.presented);
    };
    const movieDuration = Math.max(...this.tracks.map(trackDur));
    const time = this.creationTime + MP4_EPOCH_OFFSET;

    const w = new ByteWriter(64 * 1024);
    const moov = w.box('moov');

    // mvhd
    const v1 = movieDuration > U32_MAX || time > U32_MAX;
    const mvhd = w.fullBox('mvhd', v1 ? 1 : 0, 0);
    if (v1) w.u64(time).u64(time).u32(movieScale).u64(movieDuration);
    else w.u32(time).u32(time).u32(movieScale).u32(movieDuration);
    w.u32(0x0001_0000).u16(0x0100).zeros(10);
    for (const m of UNITY_MATRIX) w.u32(m);
    w.zeros(24).u32(this.tracks.length + 1);
    w.end(mvhd);

    for (const t of this.tracks) this.writeTrak(w, t, timings.get(t)!, trackDur(t), toMovie(t, timings.get(t)!.emptyBefore), time);

    w.end(moov);
    return w.finish();
  }

  private writeTrak(w: ByteWriter, t: Track, tm: Timing, tkhdDuration: number, emptyMovie: number, time: number): void {
    const isVideo = t.kind === 'video';
    const trak = w.box('trak');

    // tkhd: enabled, in movie, in preview
    const v1 = tkhdDuration > U32_MAX || time > U32_MAX;
    const tkhd = w.fullBox('tkhd', v1 ? 1 : 0, 0x000003);
    if (v1) w.u64(time).u64(time).u32(t.id).u32(0).u64(tkhdDuration);
    else w.u32(time).u32(time).u32(t.id).u32(0).u32(tkhdDuration);
    w.zeros(8).u16(0).u16(0).u16(isVideo ? 0 : 0x0100).u16(0);
    for (const m of UNITY_MATRIX) w.u32(m);
    if (isVideo) w.u32(this.videoCfg!.width * 0x1_0000).u32(this.videoCfg!.height * 0x1_0000);
    else w.u32(0).u32(0);
    w.end(tkhd);

    // edts / elst
    const edts = w.box('edts');
    const entries: [number, number][] = [];   // [segment duration (movie units), media time (track units)]
    if (emptyMovie > 0) entries.push([emptyMovie, -1]);
    entries.push([tkhdDuration - emptyMovie, tm.mediaStart]);
    const ev1 = entries.some(([d, m]) => d > U32_MAX || m > 0x7fff_ffff);
    const elst = w.fullBox('elst', ev1 ? 1 : 0, 0);
    w.u32(entries.length);
    for (const [d, m] of entries) {
      if (ev1) w.u64(d).i64(m);
      else w.u32(d).i32(m);
      w.u16(1).u16(0);   // media rate 1.0
    }
    w.end(elst);
    w.end(edts);

    const mdia = w.box('mdia');
    const mv1 = tm.mediaDuration > U32_MAX || time > U32_MAX;
    const mdhd = w.fullBox('mdhd', mv1 ? 1 : 0, 0);
    if (mv1) w.u64(time).u64(time).u32(t.timescale).u64(tm.mediaDuration);
    else w.u32(time).u32(time).u32(t.timescale).u32(tm.mediaDuration);
    w.u16(0x55c4).u16(0);  // language "und"
    w.end(mdhd);

    const hdlr = w.fullBox('hdlr', 0, 0);
    w.u32(0).fourcc(isVideo ? 'vide' : 'soun').zeros(12);
    w.bytes(asciiz(isVideo ? 'VideoHandler' : 'SoundHandler'));
    w.end(hdlr);

    const minf = w.box('minf');
    if (isVideo) {
      const vmhd = w.fullBox('vmhd', 0, 1);
      w.u16(0).u16(0).u16(0).u16(0);
      w.end(vmhd);
    } else {
      const smhd = w.fullBox('smhd', 0, 0);
      w.u16(0).u16(0);
      w.end(smhd);
    }
    const dinf = w.box('dinf');
    const dref = w.fullBox('dref', 0, 0);
    w.u32(1);
    const url = w.fullBox('url ', 0, 1);   // media is in this file
    w.end(url);
    w.end(dref);
    w.end(dinf);

    const stbl = w.box('stbl');
    this.writeStsd(w, t, tm);
    writeStts(w, tm.sttsDurs);
    if (tm.ctts) writeCtts(w, tm.ctts);
    if (isVideo && t.keys.length < t.sizes.length) {
      const stss = w.fullBox('stss', 0, 0);
      w.u32(t.keys.length);
      for (const k of t.keys) w.u32(k);
      w.end(stss);
    }
    writeStsc(w, t.chunkCounts);
    const stsz = w.fullBox('stsz', 0, 0);
    w.u32(0).u32(t.sizes.length);
    for (const s of t.sizes) w.u32(s);
    w.end(stsz);
    const co64 = w.fullBox('co64', 0, 0);
    w.u32(t.chunkOffsets.length);
    for (const o of t.chunkOffsets) w.u64(o);
    w.end(co64);
    w.end(stbl);

    w.end(minf);
    w.end(mdia);
    w.end(trak);
  }

  private writeStsd(w: ByteWriter, t: Track, tm: Timing): void {
    const stsd = w.fullBox('stsd', 0, 0);
    w.u32(1);
    if (t.kind === 'video') {
      const v = this.videoCfg!;
      const avc1 = w.box('avc1');
      w.zeros(6).u16(1);                 // reserved, data_reference_index
      w.u16(0).u16(0).zeros(12);         // pre_defined, reserved, pre_defined
      w.u16(v.width).u16(v.height);
      w.u32(0x0048_0000).u32(0x0048_0000).u32(0).u16(1);  // 72 dpi, reserved, frame_count
      w.zeros(32);                       // compressorname
      w.u16(0x0018).i16(-1);             // depth, pre_defined
      const avcC = w.box('avcC');
      w.bytes(t.description!);
      w.end(avcC);
      if (v.color) {
        const colr = w.box('colr');
        w.fourcc('nclx').u16(v.color.primaries).u16(v.color.transfer).u16(v.color.matrix).u8(v.color.fullRange ? 0x80 : 0);
        w.end(colr);
      }
      const pasp = w.box('pasp');
      w.u32(1).u32(1);
      w.end(pasp);
      w.end(avc1);
    } else {
      const a = this.audioCfg!;
      const mp4a = w.box('mp4a');
      w.zeros(6).u16(1);                 // reserved, data_reference_index
      w.zeros(8);                        // reserved
      w.u16(a.channels).u16(16).u16(0).u16(0);
      w.u32(a.sampleRate * 0x1_0000);
      const rates = bitrates(t, tm);
      const esds = w.fullBox('esds', 0, 0);
      const asc = t.description!;
      const dsi = descriptor(0x05, asc);
      const dcdBody = new ByteWriter(32);
      dcdBody.u8(0x40)                   // MPEG-4 audio
        .u8((0x05 << 2) | 1)             // audio stream
        .u24(Math.min(0xff_ffff, rates.maxSample))
        .u32(rates.max).u32(rates.avg)
        .bytes(dsi);
      const dcd = descriptor(0x04, dcdBody.finish());
      const sl = descriptor(0x06, Uint8Array.of(0x02));
      const esBody = new ByteWriter(64);
      esBody.u16(t.id).u8(0).bytes(dcd).bytes(sl);
      w.bytes(descriptor(0x03, esBody.finish()));
      w.end(esds);
      w.end(mp4a);
    }
    w.end(stsd);
  }
}

// ------------------------------------------------------------------ table helpers

function asciiz(s: string): Uint8Array {
  const out = new Uint8Array(s.length + 1);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0x7f;
  return out;
}

/** MPEG-4 descriptor: tag, length (7 bits per byte), payload. */
function descriptor(tag: number, payload: Uint8Array): Uint8Array {
  const len = payload.length;
  const lenBytes: number[] = [len & 0x7f];
  for (let v = len >>> 7; v > 0; v >>>= 7) lenBytes.unshift((v & 0x7f) | 0x80);
  const w = new ByteWriter(payload.length + 6);
  w.u8(tag);
  for (const b of lenBytes) w.u8(b);
  w.bytes(payload);
  return w.finish();
}

function writeStts(w: ByteWriter, durs: number[]): void {
  const runs: [number, number][] = [];
  for (const d of durs) {
    const last = runs[runs.length - 1];
    if (last && last[1] === d) last[0]++;
    else runs.push([1, d]);
  }
  const b = w.fullBox('stts', 0, 0);
  w.u32(runs.length);
  for (const [count, d] of runs) w.u32(count).u32(d);
  w.end(b);
}

function writeCtts(w: ByteWriter, offsets: number[]): void {
  const runs: [number, number][] = [];
  for (const o of offsets) {
    const last = runs[runs.length - 1];
    if (last && last[1] === o) last[0]++;
    else runs.push([1, o]);
  }
  const b = w.fullBox('ctts', 0, 0);
  w.u32(runs.length);
  for (const [count, o] of runs) w.u32(count).u32(o);
  w.end(b);
}

function writeStsc(w: ByteWriter, counts: number[]): void {
  const entries: [number, number][] = [];   // [first chunk (1-based), samples per chunk]
  counts.forEach((c, i) => {
    if (!entries.length || entries[entries.length - 1][1] !== c) entries.push([i + 1, c]);
  });
  const b = w.fullBox('stsc', 0, 0);
  w.u32(entries.length);
  for (const [first, c] of entries) w.u32(first).u32(c).u32(1);
  w.end(b);
}

/** Average and peak (largest one-second window by decode time) bit rates, largest sample. */
function bitrates(t: Track, tm: Timing): { avg: number; max: number; maxSample: number } {
  const seconds = tm.mediaDuration / t.timescale;
  const avg = seconds > 0 ? Math.round((t.bytes * 8) / seconds) : 0;
  let max = 0, maxSample = 0, windowBytes = 0, first = 0;
  for (let i = 0; i < t.sizes.length; i++) {
    windowBytes += t.sizes[i];
    maxSample = Math.max(maxSample, t.sizes[i]);
    while (tm.dts[i] - tm.dts[first] >= t.timescale) windowBytes -= t.sizes[first++];
    max = Math.max(max, windowBytes * 8);
  }
  return { avg: Math.min(U32_MAX, avg), max: Math.min(U32_MAX, Math.max(max, avg)), maxSample };
}
