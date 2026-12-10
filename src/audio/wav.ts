// WAV reading (the game's 8/16-bit PCM sounds, kept at their own sample rate) and writing
// (16-bit PCM for the video exporter).

export interface PcmSound {
  sampleRate: number;
  /** Mono samples in -1..1 (stereo files are mixed down: the engine plays every sound mono). */
  data: Float32Array<ArrayBuffer>;
  /** Sample index the sound loops back to (from a "cue " chunk), or null for a one-shot sound. */
  loopStart: number | null;
}

/** Parse a RIFF/WAVE PCM file. Returns null for anything that is not uncompressed PCM. */
export function decodeWav(bytes: Uint8Array): PcmSound | null {
  if (bytes.length < 12) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let fmt: { format: number; channels: number; rate: number; bits: number; align: number } | null = null;
  let dataOff = -1, dataLen = 0;
  let loopStart: number | null = null;
  let off = 12;
  while (off + 8 <= bytes.length) {
    const id = tag(off);
    const size = dv.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16) {
      fmt = {
        format: dv.getUint16(body, true), channels: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true),
        align: dv.getUint16(body + 12, true), bits: dv.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      dataOff = body;
      dataLen = Math.min(size, bytes.length - body);
    } else if (id === 'cue ' && size >= 4 + 24 && dv.getUint32(body, true) > 0) {
      loopStart = dv.getUint32(body + 4 + 20, true); // first cue point: dwSampleOffset
    }
    off = body + size + (size & 1);
  }
  if (!fmt || dataOff < 0 || fmt.format !== 1 || fmt.channels < 1) return null;
  const bytesPer = fmt.bits / 8;
  if (bytesPer !== 1 && bytesPer !== 2 && bytesPer !== 3 && bytesPer !== 4) return null;
  const frame = fmt.align || bytesPer * fmt.channels;
  const n = Math.floor(dataLen / frame);
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const o = dataOff + i * frame + c * bytesPer;
      let v: number;
      if (bytesPer === 1) v = (bytes[o] - 128) / 128;
      else if (bytesPer === 2) v = dv.getInt16(o, true) / 32768;
      else if (bytesPer === 3) v = ((bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16)) << 8 >> 8) / 8388608;
      else v = dv.getInt32(o, true) / 2147483648;
      sum += v;
    }
    data[i] = sum / fmt.channels;
  }
  if (loopStart !== null && loopStart >= n) loopStart = null;
  return { sampleRate: fmt.rate, data, loopStart };
}

/** 16-bit PCM WAV of an AudioBuffer (all channels, interleaved), for /api/export/audio. */
export function encodeWav(buffer: AudioBuffer): Blob {
  const ch = buffer.numberOfChannels;
  const n = buffer.length;
  const out = new ArrayBuffer(44 + n * ch * 2);
  const dv = new DataView(out);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * ch * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, buffer.sampleRate, true); dv.setUint32(28, buffer.sampleRate * ch * 2, true);
  dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, n * ch * 2, true);
  const chans: Float32Array[] = [];
  for (let c = 0; c < ch; c++) chans.push(buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, chans[c][i]));
      dv.setInt16(o, v < 0 ? Math.round(v * 32768) : Math.round(v * 32767), true);
      o += 2;
    }
  }
  return new Blob([out], { type: 'audio/wav' });
}
