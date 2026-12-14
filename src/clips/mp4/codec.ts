// Codec numbers for the in-page export: H.264 level and codec string for a size and frame rate,
// bit rate, track timescale, and colour code points for the colr box. No DOM: runs in Node.
import type { Mp4Color } from './mux.ts';

export type AvcProfile = 'high' | 'main' | 'baseline';

/** H.264 levels (Annex A table A-1): level_idc, max macroblocks/s, max frame size (macroblocks),
 *  max video bit rate for Baseline/Main in kbit/s (High allows 1.25 times that). */
const LEVELS: [number, number, number, number][] = [
  [10, 1485, 99, 64], [11, 3000, 396, 192], [12, 6000, 396, 384], [13, 11880, 396, 768],
  [20, 11880, 396, 2000], [21, 19800, 792, 4000], [22, 20250, 1620, 4000],
  [30, 40500, 1620, 10000], [31, 108000, 3600, 14000], [32, 216000, 5120, 20000],
  [40, 245760, 8192, 20000], [41, 245760, 8192, 50000], [42, 522240, 8704, 50000],
  [50, 589824, 22080, 135000], [51, 983040, 36864, 240000], [52, 2073600, 36864, 240000],
  [60, 4177920, 139264, 240000], [61, 8355840, 139264, 480000], [62, 16711680, 139264, 800000],
];

/** Lowest H.264 level_idc that allows this size, frame rate and bit rate (bits/s). */
export function avcLevel(width: number, height: number, fps: number, bitrate = 0, profile: AvcProfile = 'high'): number {
  const mbW = Math.ceil(width / 16), mbH = Math.ceil(height / 16);
  const frameMbs = mbW * mbH;
  const mbps = frameMbs * fps;
  const brFactor = profile === 'high' ? 1.25 : 1;
  for (const [level, maxMbps, maxFs, maxBr] of LEVELS) {
    const side = Math.sqrt(maxFs * 8);
    if (frameMbs <= maxFs && mbW <= side && mbH <= side && mbps <= maxMbps && bitrate <= maxBr * 1000 * brFactor) return level;
  }
  return 62;
}

/** RFC 6381 codec string, e.g. avc1.640028 (High, level 4.0). Baseline is Constrained Baseline. */
export function avcCodecString(profile: AvcProfile, level: number): string {
  const pc = profile === 'high' ? '6400' : profile === 'main' ? '4D00' : '42E0';
  return `avc1.${pc}${level.toString(16).toUpperCase().padStart(2, '0')}`;
}

/** Highest video bit rate (bits/s) a level allows a profile; 0 for a level that does not exist. */
export function avcMaxBitrate(level: number, profile: AvcProfile = 'high'): number {
  const row = LEVELS.find((l) => l[0] === level);
  return row ? row[3] * 1000 * (profile === 'high' ? 1.25 : 1) : 0;
}

/**
 * No video is given a higher bit rate than this: 240 Mbit/s, what levels 5.1 to 6.0 allow the
 * Baseline and Main profiles (High may have 300 there, and more from level 6.1). The level a
 * stream declares follows its bit rate as well as its size (avcLevel), so a small picture at a
 * high rate declares a higher level than its size alone needs. Chromium's software encoder took
 * 253 Mbit/s and refused 300 at every size when this was measured, so the limit is not raised
 * with the level beyond this.
 */
export const MAX_VIDEO_BITRATE = 240e6;

/** Bit rate for the video: 12 Mbit/s at 1920x1080 30 fps and 20 Mbit/s at 60 fps, scaled by
 *  picture area (to the power 0.75) and frame rate. `crf` follows the old ffmpeg setting: 18 is
 *  the default, every 6 lower doubles the rate, every 6 higher halves it. */
export function videoBitrate(width: number, height: number, fps: number, crf = 18): number {
  const area = (width * height) / (1920 * 1080);
  const rate = Math.pow(fps / 30, Math.log2(20 / 12));
  const quality = Math.pow(2, (18 - crf) / 6);
  const bps = 12e6 * Math.pow(area, 0.75) * rate * quality;
  return Math.round(Math.min(MAX_VIDEO_BITRATE, Math.max(500e3, bps)) / 1e4) * 1e4;
}

/** Track timescale that holds whole frame durations: 90000 when the frame rate divides it. */
export function videoTimescale(fps: number): number {
  if (Number.isInteger(fps) && 90000 % fps === 0) return 90000;
  if (Number.isInteger(fps)) return fps * 1000;
  // 29.97 and friends: n/1001
  const n = fps * 1.001;
  if (Math.abs(n - Math.round(n)) < 1e-6) return Math.round(n) * 1000;
  return 90000;
}

/** Microseconds (WebCodecs) to track units. */
export function toUnits(us: number, timescale: number): number {
  return Math.round((us * timescale) / 1e6);
}

const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRANSFER: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 };
const MATRIX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };

/** colr (nclx) code points from a WebCodecs VideoColorSpaceInit; null when anything is unknown. */
export function colorCodes(cs: { primaries?: string | null; transfer?: string | null; matrix?: string | null; fullRange?: boolean | null } | null | undefined): Mp4Color | null {
  if (!cs || !cs.primaries || !cs.transfer || !cs.matrix) return null;
  const primaries = PRIMARIES[cs.primaries], transfer = TRANSFER[cs.transfer], matrix = MATRIX[cs.matrix];
  if (primaries === undefined || transfer === undefined || matrix === undefined) return null;
  return { primaries, transfer, matrix, fullRange: !!cs.fullRange };
}

/** Profile and level from an avcC record (for logs and tests). */
export function parseAvcC(avcC: Uint8Array): { profile: number; compat: number; level: number; nalLengthSize: number; sps: number; pps: number } | null {
  if (avcC.length < 7 || avcC[0] !== 1) return null;
  const sps = avcC[5] & 0x1f;
  let off = 6;
  for (let i = 0; i < sps; i++) off += 2 + ((avcC[off] << 8) | avcC[off + 1]);
  const pps = off < avcC.length ? avcC[off] : 0;
  return { profile: avcC[1], compat: avcC[2], level: avcC[3], nalLengthSize: (avcC[4] & 3) + 1, sps, pps };
}

/**
 * An avcC record that declares at least `level` (level_idc, 42 = 4.2): the level in the record
 * and in each of its parameter sets is raised to it where it is lower. A stream has to declare a
 * level that covers its size, frame rate and bit rate, and some encoders write the level of a
 * slower video than the one they are given. The record itself is changed and returned; one that
 * cannot be read, or already declares enough, is returned as it is.
 */
export function raiseAvcLevel(avcC: Uint8Array, level: number): Uint8Array {
  if (avcC.length < 7 || avcC[0] !== 1 || !(level > 0 && level < 256)) return avcC;
  if (avcC[3] < level) avcC[3] = level;
  const count = avcC[5] & 0x1f;
  let off = 6;
  for (let i = 0; i < count && off + 2 <= avcC.length; i++) {
    const len = (avcC[off] << 8) | avcC[off + 1];
    const nal = off + 2;
    // NAL header, profile_idc, constraint flags, level_idc
    if (len >= 4 && nal + 4 <= avcC.length && (avcC[nal] & 0x1f) === 7 && avcC[nal + 3] < level) avcC[nal + 3] = level;
    off = nal + len;
  }
  return avcC;
}

/** Sample rate and channel count from an AAC AudioSpecificConfig. */
export function parseAsc(asc: Uint8Array): { objectType: number; sampleRate: number; channels: number } | null {
  if (asc.length < 2) return null;
  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const objectType = asc[0] >> 3;
  const fi = ((asc[0] & 7) << 1) | (asc[1] >> 7);
  if (fi === 15) return null;
  const channels = (asc[1] >> 3) & 0x0f;
  return { objectType, sampleRate: RATES[fi] ?? 0, channels };
}
