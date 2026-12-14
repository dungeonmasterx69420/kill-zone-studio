// WebCodecs side of the in-page export: finds an H.264 encoder configuration that works on this
// machine (hardware first, then software; High, then Main, then Constrained Baseline), wraps the
// VideoEncoder with back-pressure, and encodes the video's sound (an AudioBuffer) to AAC-LC, checked
// by decoding it again so the decoded sound does not go past full scale.
//
// Bit rates are checked, because encoders do not always spend what they are asked to:
//   - a hardware encoder asked for more than it can do may quietly fall back to a low rate
//     (measured: 9 Mbit/s for 80 asked at 1920 x 1080, 60 fps). Above the normal quality a
//     hardware configuration is tried on half a second of noise first (deliveredRate), and one
//     that gives less than half the rate asked for is passed over for the software encoder;
//   - Chromium's software encoder counts at most 60 frames a second when it shares out the bits,
//     so at 240 fps it spends four times the rate asked for. How much it overspends at a frame
//     rate is measured once on a small picture (softwareOverspend) and the rate asked for is
//     divided by it. The same encoder writes the level of the 60 fps video into the stream; the
//     level the picture really needs is put in its place (raiseAvcLevel).
import { avcCodecString, avcLevel, colorCodes, raiseAvcLevel, toUnits, videoBitrate, type AvcProfile } from './codec.ts';
import type { Mp4Color, Mp4Sample } from './mux.ts';

export interface H264Choice {
  config: VideoEncoderConfig;
  profile: AvcProfile;
  /** hardware was asked for (the browser may still use software) */
  hardware: boolean;
  /** the level the stream declares (level_idc, 42 = 4.2): what the size, frame rate and bit rate need */
  level: number;
  /** for logs and the result, e.g. "H.264 High 4.2 (avc1.64002A), hardware, 20 Mbit/s" */
  label: string;
}

export interface EncodedAudio {
  samples: Mp4Sample[];
  /** AudioSpecificConfig */
  description: Uint8Array;
  sampleRate: number;
  channels: number;
  /** input sample frames */
  length: number;
  /** encoder delay in samples: the decoded sound starts this late, the MP4 edit list skips it */
  priming: number;
}

/** AAC-LC bit rate for the sound track. */
export const AAC_BITRATE = 192_000;
/** Key frame interval in seconds. */
export const KEYFRAME_SECONDS = 2;
/** Frames queued in the video encoder before encode() waits. */
const MAX_VIDEO_QUEUE = 6;

const PROFILE_NAMES: Record<AvcProfile, string> = { high: 'High', main: 'Main', baseline: 'Constrained Baseline' };

export function webCodecsVideoAvailable(): boolean {
  return typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';
}

function copyBytes(src: AllowSharedBufferSource): Uint8Array<ArrayBuffer> {
  if (ArrayBuffer.isView(src)) return new Uint8Array(src.buffer, src.byteOffset, src.byteLength).slice();
  return new Uint8Array(src).slice();
}

function errorOf(e: unknown): Error {
  return e instanceof Error ? e : new Error(String((e as { message?: string })?.message ?? e));
}

/** Resolves on the codec's next "dequeue" event, or after `ms` (older browsers have no event). */
function dequeued(enc: VideoEncoder | AudioEncoder | AudioDecoder, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); enc.removeEventListener('dequeue', done); resolve(); };
    const timer = setTimeout(done, ms);
    enc.addEventListener('dequeue', done);
  });
}

// ------------------------------------------------------------------ choosing the H.264 encoder

const choices = new Map<string, Promise<H264Choice | null>>();

/** The first H.264 configuration that encodes on this machine for this size and frame rate, or
 *  null (no WebCodecs or no H.264 encoder). Cached per size, rate and quality. `allowHardware`
 *  false skips the hardware encoder. */
export function pickH264(width: number, height: number, fps: number, crf = 18, allowHardware = true): Promise<H264Choice | null> {
  const key = `${width}x${height}@${fps}/${crf}/${allowHardware ? 'hw' : 'sw'}`;
  let p = choices.get(key);
  if (!p) {
    p = findH264(width, height, fps, crf, allowHardware).catch((err: unknown) => { console.warn('[export] H.264 check failed', err); return null; });
    choices.set(key, p);
  }
  return p;
}

async function findH264(width: number, height: number, fps: number, crf: number, allowHardware: boolean): Promise<H264Choice | null> {
  if (!webCodecsVideoAvailable()) return null;
  const wanted = videoBitrate(width, height, fps, crf);
  const normal = videoBitrate(width, height, fps);
  // above the normal quality a hardware encoder has to show that it spends the rate
  const choice = await findAtBitrate(width, height, fps, wanted, allowHardware, wanted > normal);
  if (choice) return choice;
  // an encoder that does not take a high bit rate may still take the normal one
  return normal < wanted ? findAtBitrate(width, height, fps, normal, allowHardware, false) : null;
}

/** A hardware encoder that gives less than this share of the rate asked for is passed over. */
const DELIVERED_MIN = 0.5;

async function findAtBitrate(width: number, height: number, fps: number, bitrate: number, allowHardware: boolean, checkRate: boolean): Promise<H264Choice | null> {
  for (const profile of ['high', 'main', 'baseline'] as const) {
    const level = avcLevel(width, height, fps, bitrate, profile);
    for (const hardware of allowHardware ? [true, false] : [false]) {
      const config: VideoEncoderConfig = {
        codec: avcCodecString(profile, level),
        width, height, bitrate, framerate: fps,
        latencyMode: 'quality',
        bitrateMode: 'variable',
        hardwareAcceleration: hardware ? 'prefer-hardware' : 'prefer-software',
        avc: { format: 'avc' },
      };
      let supported = false;
      try { supported = !!(await VideoEncoder.isConfigSupported(config)).supported; } catch { supported = false; }
      if (!supported) continue;
      const fail = await probe(config);
      if (fail) {
        console.warn(`[export] ${config.codec} (${hardware ? 'hardware' : 'software'}) is reported as supported but failed: ${fail}`);
        continue;
      }
      const name = `H.264 ${PROFILE_NAMES[profile]} ${Math.floor(level / 10)}.${level % 10} (${config.codec}), ${hardware ? 'hardware' : 'software'}`;
      if (hardware && checkRate) {
        const got = await deliveredRate(config, noiseTiles(1), 0.5);
        if (got === null || got < bitrate * DELIVERED_MIN) {
          console.warn(`[export] ${name} gives ${got === null ? 'nothing' : `${(got / 1e6).toFixed(1)} Mbit/s`} for ${(bitrate / 1e6).toFixed(1)} asked: not used at this quality`);
          continue;
        }
      }
      if (!hardware && fps > SOFTWARE_HONEST_FPS) {
        // the software encoder spends more than it is asked to at this frame rate: ask for less
        const over = await softwareOverspend(fps);
        if (over > 1) config.bitrate = Math.round(bitrate / over);
      }
      return { config, profile, hardware, level, label: `${name}, ${(bitrate / 1e6).toFixed(1)} Mbit/s` };
    }
  }
  return null;
}

// ------------------------------------------------------------------ what an encoder really spends

/** Squares of random grey values an encoder cannot predict; `strength` 0..1 is how far they stray
 *  from mid grey (1: full noise, which no bit rate is enough for). Made once per strength. */
const tileCache = new Map<number, OffscreenCanvas[]>();
const TILE = 128;

function noiseTiles(strength: number): OffscreenCanvas[] {
  let tiles = tileCache.get(strength);
  if (tiles) return tiles;
  tiles = [];
  let seed = 12345;
  const next = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
  for (let t = 0; t < 6; t++) {
    const c = new OffscreenCanvas(TILE, TILE);
    const g = c.getContext('2d')!;
    const img = g.createImageData(TILE, TILE);
    for (let i = 0; i < img.data.length; i += 4) {
      const grey = strength >= 1 ? -1 : 128 + Math.round((next() - 128) * strength);
      img.data[i] = grey < 0 ? next() : grey;
      img.data[i + 1] = grey < 0 ? next() : grey;
      img.data[i + 2] = grey < 0 ? next() : grey;
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    tiles.push(c);
  }
  tileCache.set(strength, tiles);
  return tiles;
}

/**
 * Bits per second an encoder gives for `seconds` of pictures made of the tiles in a new order
 * every frame, the key frame at the start left out; null when it fails or frames are missing.
 */
async function deliveredRate(config: VideoEncoderConfig, tiles: OffscreenCanvas[], seconds: number): Promise<number | null> {
  if (typeof OffscreenCanvas !== 'function') return null;
  const { width, height } = config;
  const fps = config.framerate ?? 30;
  const frames = Math.max(12, Math.round(seconds * fps));
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext('2d');
  if (!g) return null;
  let bytes = 0, first = 0, count = 0;
  let failed = false;
  const enc = new VideoEncoder({
    output: (chunk) => { if (count++ === 0) first = chunk.byteLength; bytes += chunk.byteLength; },
    error: () => { failed = true; },
  });
  let seed = 7;
  const pick = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) % tiles.length;
  try {
    enc.configure(config);
    for (let i = 0; i < frames && !failed; i++) {
      for (let y = 0; y < height; y += TILE) for (let x = 0; x < width; x += TILE) g.drawImage(tiles[pick()], x, y);
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      try { enc.encode(frame, { keyFrame: i === 0 }); } finally { frame.close(); }
      while (enc.encodeQueueSize > 4 && !failed) await dequeued(enc, 20);
    }
    const timeout = new Promise<false>((resolve) => setTimeout(() => resolve(false), 15000));
    const done = await Promise.race([enc.flush().then(() => true, () => false), timeout]);
    if (!done || failed || count < frames) return null;
    return ((bytes - first) * 8 * fps) / (frames - 1);
  } catch {
    return null;
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
}

/** Up to this frame rate the software encoder spends what it is asked to. */
const SOFTWARE_HONEST_FPS = 60;
const overspends = new Map<number, Promise<number>>();

/**
 * How many times the bit rate asked for the software encoder spends at a frame rate: 1 when it
 * keeps to the rate. Measured once per frame rate on a 640 x 360 picture of faint noise, which
 * takes whatever rate it is given (about a quarter of a second). Chromium's encoder shares the
 * bits out as if there were at most 60 frames a second, which makes this 2 at 120 fps and 4 at
 * 240 fps; an encoder without that limit measures 1 and is left alone.
 */
export function softwareOverspend(fps: number): Promise<number> {
  let p = overspends.get(fps);
  if (!p) {
    p = measureOverspend(fps).catch(() => 1);
    overspends.set(fps, p);
  }
  return p;
}

async function measureOverspend(fps: number): Promise<number> {
  const width = 640, height = 360, bitrate = 8e6;
  const config: VideoEncoderConfig = {
    codec: avcCodecString('high', avcLevel(width, height, fps, bitrate, 'high')),
    width, height, bitrate, framerate: fps,
    latencyMode: 'quality', bitrateMode: 'variable', hardwareAcceleration: 'prefer-software', avc: { format: 'avc' },
  };
  let supported = false;
  try { supported = !!(await VideoEncoder.isConfigSupported(config)).supported; } catch { supported = false; }
  if (!supported) return 1;
  const got = await deliveredRate(config, noiseTiles(0.1), 90 / fps);
  if (got === null) return 1;
  const over = got / bitrate;
  // within a quarter of the rate is keeping to it; more than the frame rate explains is not this
  if (over < 1.25) return 1;
  const most = fps / 30;
  if (over > most) console.warn(`[export] the software encoder spent ${over.toFixed(1)} times the bit rate asked for at ${fps} fps`);
  console.info(`[export] the software encoder spends ${over.toFixed(2)} times the bit rate asked for at ${fps} fps: asking for that much less`);
  return Math.min(over, most);
}

/** Encodes one black frame: some drivers report a configuration as supported and then fail. Returns
 *  an error message, or null when a key frame with an avcC came out. */
async function probe(config: VideoEncoderConfig): Promise<string | null> {
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(config.width, config.height) : Object.assign(document.createElement('canvas'), { width: config.width, height: config.height });
  const g = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!g) return '2D canvas is not available';
  g.fillStyle = '#000';
  g.fillRect(0, 0, config.width, config.height);
  let error: string | null = null;
  let gotConfig = false;
  let chunks = 0;
  const enc = new VideoEncoder({
    output: (chunk, meta) => { chunks++; if (meta?.decoderConfig?.description && chunk.type === 'key') gotConfig = true; },
    error: (e) => { error ??= errorOf(e).message; },
  });
  try {
    enc.configure(config);
    const frame = new VideoFrame(canvas, { timestamp: 0 });
    enc.encode(frame, { keyFrame: true });
    frame.close();
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 8000));
    const r = await Promise.race([enc.flush().then(() => 'ok' as const, (e: unknown) => errorOf(e).message), timeout]);
    if (r === 'timeout') return 'no frame after 8 s';
    if (r !== 'ok') return error ?? r;
    if (error) return error;
    if (!chunks) return 'no output';
    if (!gotConfig) return 'no decoder configuration (avcC) in the output';
    return null;
  } catch (e) {
    return error ?? errorOf(e).message;
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
}

// ------------------------------------------------------------------ what the encoder can do

const offers = new Map<string, Promise<boolean>>();

/**
 * Whether this machine's H.264 encoder (hardware or software) takes a size at a frame rate, found
 * out with a real one-frame encode (pickH264) and remembered while the page lives. Hardware
 * encoders stop at a level (often 5.1: 3840 x 2160 at 30, 1920 x 1080 at 120) and the software
 * encoder has its own limits, and neither can be told from the size alone.
 */
export function encoderOffers(width: number, height: number, fps: number): Promise<boolean> {
  const key = `${width}x${height}@${fps}`;
  let p = offers.get(key);
  if (!p) {
    p = pickH264(width, height, fps).then((c) => !!c, () => false);
    offers.set(key, p);
  }
  return p;
}

// ------------------------------------------------------------------ video

export type VideoSampleHandler = (sample: Mp4Sample, avcC: Uint8Array | null, color: Mp4Color | null) => void;

/** VideoEncoder for the export: frames by index, key frame every KEYFRAME_SECONDS, waits when the
 *  encoder queue is full so memory stays flat. Samples come out in decode order in track units. */
export class H264Encoder {
  private enc: VideoEncoder;
  private fps: number;
  private timescale: number;
  private gop: number;
  private level: number;
  private failure: Error | null = null;
  private onSample: VideoSampleHandler;
  /** encoded frames that came out */
  outputs = 0;
  keyFrames = 0;

  constructor(choice: H264Choice, fps: number, timescale: number, onSample: VideoSampleHandler) {
    this.fps = fps;
    this.timescale = timescale;
    this.gop = Math.max(1, Math.round(KEYFRAME_SECONDS * fps));
    this.level = choice.level;
    this.onSample = onSample;
    this.enc = new VideoEncoder({
      output: (chunk, meta) => this.output(chunk, meta),
      error: (e) => { this.failure ??= new Error(`The video encoder failed: ${errorOf(e).message}`); },
    });
    this.enc.configure(choice.config);
  }

  /** The encoder's error, if it failed. */
  get error(): Error | null { return this.failure; }

  /** Encodes the canvas as frame `index`; resolves when the encoder can take another frame. */
  async encode(canvas: HTMLCanvasElement | OffscreenCanvas, index: number): Promise<void> {
    if (this.failure) throw this.failure;
    const frame = new VideoFrame(canvas, { timestamp: Math.round((index * 1e6) / this.fps), duration: Math.round(1e6 / this.fps) });
    try {
      this.enc.encode(frame, { keyFrame: index % this.gop === 0 });
    } finally {
      frame.close();
    }
    while (this.enc.encodeQueueSize > MAX_VIDEO_QUEUE && !this.failure) await dequeued(this.enc, 50);
    if (this.failure) throw this.failure;
  }

  async flush(): Promise<void> {
    if (this.failure) throw this.failure;
    try {
      await this.enc.flush();
    } catch (e) {
      throw this.failure ?? errorOf(e);
    }
    if (this.failure) throw this.failure;
  }

  close(): void {
    if (this.enc.state !== 'closed') {
      try { this.enc.close(); } catch { /* already closed */ }
    }
  }

  private output(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
    try {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const dc = meta?.decoderConfig;
      // an encoder may write a lower level than the stream needs (see the top of this file)
      const avcC = dc?.description ? raiseAvcLevel(copyBytes(dc.description), this.level) : null;
      const color = dc ? colorCodes(dc.colorSpace) : null;
      const key = chunk.type === 'key';
      this.outputs++;
      if (key) this.keyFrames++;
      this.onSample({
        data,
        pts: toUnits(chunk.timestamp, this.timescale),
        duration: chunk.duration !== null && chunk.duration > 0 ? toUnits(chunk.duration, this.timescale) : undefined,
        key,
      }, avcC, color);
    } catch (e) {
      this.failure ??= errorOf(e);
    }
  }
}

// ------------------------------------------------------------------ audio

export async function aacSupported(sampleRate: number, channels: number, bitrate = AAC_BITRATE): Promise<boolean> {
  if (typeof AudioEncoder !== 'function' || typeof AudioData !== 'function') return false;
  try {
    return !!(await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate, numberOfChannels: channels, bitrate })).supported;
  } catch {
    return false;
  }
}

/** Encodes the whole buffer to AAC-LC. The encoded sound is small (192 kbit/s), so it is kept in
 *  memory and interleaved with the video while the file is written. */
export async function encodeAac(buffer: AudioBuffer, bitrate = AAC_BITRATE, signal?: AbortSignal): Promise<EncodedAudio> {
  const rate = buffer.sampleRate;
  const channels = Math.min(2, buffer.numberOfChannels);
  const samples: Mp4Sample[] = [];
  let description: Uint8Array | null = null;
  let failure: Error | null = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      try {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        if (!description && meta?.decoderConfig?.description) description = copyBytes(meta.decoderConfig.description);
        samples.push({
          data,
          pts: toUnits(chunk.timestamp, rate),
          duration: chunk.duration ? toUnits(chunk.duration, rate) : 1024,
          key: true,
        });
      } catch (e) {
        failure ??= errorOf(e);
      }
    },
    error: (e) => { failure ??= new Error(`The sound encoder failed: ${errorOf(e).message}`); },
  });
  try {
    enc.configure({ codec: 'mp4a.40.2', sampleRate: rate, numberOfChannels: channels, bitrate });
    const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
    const block = 16 * 1024;
    for (let s = 0; s < buffer.length; s += block) {
      if (signal?.aborted) throw new DOMException('The export was cancelled', 'AbortError');
      if (failure) throw failure;
      const n = Math.min(block, buffer.length - s);
      const planar = new Float32Array(n * channels);
      for (let c = 0; c < channels; c++) planar.set(data[c].subarray(s, s + n), c * n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: n, numberOfChannels: channels, timestamp: Math.round((s * 1e6) / rate), data: planar });
      try { enc.encode(ad); } finally { ad.close(); }
      while (enc.encodeQueueSize > 8 && !failure) await dequeued(enc, 50);
    }
    await enc.flush();
    if (failure) throw failure;
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
  if (!description) throw new Error('The sound encoder gave no AudioSpecificConfig');
  if (!samples.length) throw new Error('The sound encoder gave no data');
  // media time starts at the first encoded frame; the measured delay says how much of it to skip
  const first = samples[0].pts;
  for (const x of samples) x.pts -= first;
  const priming = await aacDelay(rate, channels, bitrate);
  return { samples, description, sampleRate: rate, channels, length: buffer.length, priming };
}

// ------------------------------------------------------------------ sound level after AAC

/** Decoded sound beyond this is clipped by a player. */
const AAC_CEILING = 1;
/** Peak the sound is brought down to where the decoded sound went over. */
const AAC_TARGET = 0.95;
/** Encodes at most this many times: the first one and the corrections. */
const AAC_PASSES = 4;

/** A sample position of the input where the decoded sound went over, and its decoded peak. */
export interface AacOver { at: number; peak: number }

/**
 * encodeAac, then the result is decoded once: AAC can go past full scale in loud, dense passages
 * (gunfire) although the mix stays below it, and players clip those samples. Where the decoded
 * sound went over, the mix is turned down around that spot (applyLimiterGain) and encoded again,
 * at most AAC_PASSES times in all. Changes the buffer's samples. Without AudioDecoder, or when the
 * check fails, the encode is used as it is.
 */
export async function encodeAacLimited(buffer: AudioBuffer, bitrate = AAC_BITRATE, signal?: AbortSignal): Promise<EncodedAudio & { overs: number; passes: number }> {
  let enc = await encodeAac(buffer, bitrate, signal);
  if (typeof AudioDecoder !== 'function') return { ...enc, overs: 0, passes: 1 };
  let passes = 1;
  try {
    for (;;) {
      const overs = await decodedOvers(enc, AAC_CEILING, signal);
      if (!overs.length || passes >= AAC_PASSES) return { ...enc, overs: overs.length, passes };
      const channels = Array.from({ length: enc.channels }, (_, c) => buffer.getChannelData(c));
      applyLimiterGain(channels, overs, buffer.sampleRate, AAC_TARGET);
      enc = await encodeAac(buffer, bitrate, signal);
      passes++;
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    console.warn('[export] the encoded sound could not be checked; using it as it is', err);
    return { ...enc, overs: -1, passes };
  }
}

/** Decodes `enc` and returns the input positions (decoded position less the encoder delay) where
 *  any channel goes beyond `ceiling`, with the highest channel's value there. */
async function decodedOvers(enc: EncodedAudio, ceiling: number, signal?: AbortSignal): Promise<AacOver[]> {
  const overs: AacOver[] = [];
  let failure: Error | null = null;
  let pos = 0;
  const planes: Float32Array[] = [];
  const dec = new AudioDecoder({
    output: (ad) => {
      try {
        const n = ad.numberOfFrames, ch = Math.min(ad.numberOfChannels, enc.channels);
        for (let c = 0; c < ch; c++) {
          if (!planes[c] || planes[c].length < n) planes[c] = new Float32Array(n);
          ad.copyTo(planes[c], { planeIndex: c, format: 'f32-planar' });
        }
        for (let i = 0; i < n; i++) {
          let peak = 0;
          for (let c = 0; c < ch; c++) { const v = Math.abs(planes[c][i]); if (v > peak) peak = v; }
          if (peak > ceiling) overs.push({ at: pos + i - enc.priming, peak });
        }
        pos += n;
      } catch (e) {
        failure ??= errorOf(e);
      } finally {
        ad.close();
      }
    },
    error: (e) => { failure ??= new Error(`The sound decoder failed: ${errorOf(e).message}`); },
  });
  try {
    dec.configure({ codec: 'mp4a.40.2', sampleRate: enc.sampleRate, numberOfChannels: enc.channels, description: enc.description as Uint8Array<ArrayBuffer> });
    for (const s of enc.samples) {
      if (signal?.aborted) throw new DOMException('The export was cancelled', 'AbortError');
      if (failure) throw failure;
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((s.pts * 1e6) / enc.sampleRate), data: s.data as Uint8Array<ArrayBuffer> }));
      while (dec.decodeQueueSize > 32 && !failure) await dequeued(dec, 50);
    }
    await dec.flush();
    if (failure) throw failure;
  } finally {
    if (dec.state !== 'closed') dec.close();
  }
  return overs;
}

/**
 * Turns the samples down around each over so its peak becomes `target`: the gain needed there is
 * held for 10 ms either side, recovers towards 1 with a 40 ms time constant after that, and is
 * smoothed by a 10 ms moving average (narrower than the hold, so every over still gets its gain).
 * Only the stretches around overs are touched. Returns the lowest gain used (1: none).
 */
export function applyLimiterGain(channels: Float32Array[], overs: AacOver[], rate: number, target: number): number {
  const n = channels[0]?.length ?? 0;
  const hold = Math.round(rate * 0.010);
  const smooth = Math.round(rate * 0.005);
  const tau = rate * 0.040;
  const decay = Math.exp(-1 / tau);
  const tail = Math.ceil(tau * Math.log(1e4));   // until the gain is within 1e-4 of 1
  const list = overs.filter((o) => o.at >= 0 && o.at < n && o.peak > target).sort((a, b) => a.at - b.at);
  let lowest = 1;
  for (let i = 0; i < list.length;) {
    // overs whose stretches touch are done together
    let j = i;
    while (j + 1 < list.length && list[j + 1].at - list[j].at <= 2 * hold + tail + 2 * smooth) j++;
    const a = Math.max(0, list[i].at - hold - smooth);
    const b = Math.min(n, list[j].at + hold + tail + smooth + 1);
    const len = b - a;
    const g = new Float32Array(len).fill(1);
    for (let k = i; k <= j; k++) {
      const need = target / list[k].peak;
      const from = Math.max(0, list[k].at - hold - a), to = Math.min(len - 1, list[k].at + hold - a);
      for (let x = from; x <= to; x++) if (need < g[x]) g[x] = need;
    }
    for (let x = 1; x < len; x++) {
      const r = 1 - (1 - g[x - 1]) * decay;
      if (r < g[x]) g[x] = r;
    }
    // moving average over 2 * smooth + 1 samples; outside the stretch the gain is 1, beyond the
    // ends of the sound it stays at the end value
    const at = (x: number) => (x < 0 ? (a === 0 ? g[0] : 1) : x >= len ? (b === n ? g[len - 1] : 1) : g[x]);
    const w = 2 * smooth + 1;
    let sum = 0;
    for (let x = -smooth; x <= smooth; x++) sum += at(x);
    for (let x = 0; x < len; x++) {
      const gain = sum / w;
      if (gain < 1) {
        for (const ch of channels) ch[a + x] *= gain;
        if (gain < lowest) lowest = gain;
      }
      sum += at(x + smooth + 1) - at(x - smooth);
    }
    i = j + 1;
  }
  return lowest;
}

const delays = new Map<string, Promise<number>>();

/** Encoder delay of this machine's AAC encoder in samples: a short tone burst is encoded and
 *  decoded again (AudioDecoder), and the decoded burst is found. Encoders differ (some trim their
 *  delay themselves, others report it in negative timestamps, others leave 1024 or 2112 samples),
 *  so it is measured once per page. 0 when it cannot be measured. */
export function aacDelay(sampleRate: number, channels: number, bitrate = AAC_BITRATE): Promise<number> {
  const key = `${sampleRate}/${channels}/${bitrate}`;
  let p = delays.get(key);
  if (!p) {
    p = measureAacDelay(sampleRate, channels, bitrate).catch((err: unknown) => {
      console.warn('[export] could not measure the AAC encoder delay; assuming none', err);
      return 0;
    });
    delays.set(key, p);
  }
  return p;
}

async function measureAacDelay(sampleRate: number, channels: number, bitrate: number): Promise<number> {
  if (typeof AudioDecoder !== 'function') return 0;
  const length = Math.round(sampleRate * 0.5);
  const at = 8192 + 300;   // away from frame edges
  const burst = Math.round(sampleRate / 100);
  const input = new Float32Array(length);
  for (let i = 0; i < burst; i++) input[at + i] = 0.8 * Math.sin((2 * Math.PI * 1000 * (i + 0.25)) / sampleRate);
  const threshold = 0.1;
  const expected = input.findIndex((v) => Math.abs(v) > threshold);
  // encode
  const chunks: { data: Uint8Array; timestamp: number }[] = [];
  let description: Uint8Array | null = null;
  let failure: Error | null = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, timestamp: chunk.timestamp });
      if (!description && meta?.decoderConfig?.description) description = copyBytes(meta.decoderConfig.description);
    },
    error: (e) => { failure ??= errorOf(e); },
  });
  try {
    enc.configure({ codec: 'mp4a.40.2', sampleRate, numberOfChannels: channels, bitrate });
    const planar = new Float32Array(length * channels);
    for (let c = 0; c < channels; c++) planar.set(input, c * length);
    const ad = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: length, numberOfChannels: channels, timestamp: 0, data: planar });
    try { enc.encode(ad); } finally { ad.close(); }
    await enc.flush();
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
  if (failure) throw failure;
  if (!description || !chunks.length) throw new Error('the encoder gave no output');
  // decode and find the burst in the decoded stream
  const decoded: Float32Array[] = [];
  const dec = new AudioDecoder({
    output: (ad) => {
      const d = new Float32Array(ad.numberOfFrames);
      try { ad.copyTo(d, { planeIndex: 0, format: 'f32-planar' }); } finally { ad.close(); }
      decoded.push(d);
    },
    error: (e) => { failure ??= errorOf(e); },
  });
  try {
    dec.configure({ codec: 'mp4a.40.2', sampleRate, numberOfChannels: channels, description: description as Uint8Array<ArrayBuffer> });
    for (const c of chunks) dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: c.timestamp, data: c.data as Uint8Array<ArrayBuffer> }));
    await dec.flush();
  } finally {
    if (dec.state !== 'closed') dec.close();
  }
  if (failure) throw failure;
  let pos = 0;
  for (const d of decoded) {
    for (let i = 0; i < d.length; i++) {
      if (Math.abs(d[i]) > threshold) {
        const delay = pos + i - expected;
        if (delay < -2 || delay > 8192) throw new Error(`implausible delay ${delay}`);
        return Math.max(0, Math.abs(delay) <= 2 ? 0 : delay);
      }
    }
    pos += d.length;
  }
  throw new Error('the test tone was not found after decoding');
}
