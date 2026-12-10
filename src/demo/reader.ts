// Byte and bit reader over one network message of a GoldSrc demo.
// Bytes are little endian. Bit reading (MSG_StartBitReading .. MSG_EndBitReading) is LSB-first
// inside each byte, starting at the current byte; ending moves on to the next whole byte.
// Runs in plain Node and in a worker: no DOM or Node APIs.

/** Thrown when a message reads past its end or contains something impossible. */
export class MsgError extends Error {}

const utf8 = new TextDecoder('utf-8');

/** Decode bytes [start, end) as text: plain ASCII fast path, UTF-8 otherwise (player names, chat). */
export function decodeText(b: Uint8Array, start: number, end: number): string {
  let ascii = true;
  for (let i = start; i < end; i++) if (b[i] >= 0x80) { ascii = false; break; }
  if (ascii) {
    let s = '';
    for (let i = start; i < end; i++) s += String.fromCharCode(b[i]);
    return s;
  }
  return utf8.decode(b.subarray(start, end));
}

export class Msg {
  buf: Uint8Array;
  dv: DataView;
  /** Current byte position. */
  pos = 0;
  /** End of the readable range (exclusive). */
  end = 0;
  /** Absolute bit position while bit reading. */
  bit = 0;
  /** Bit limit (end * 8) while bit reading. */
  bitEnd = 0;

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  setRange(start: number, end: number): void {
    this.pos = start;
    this.end = end;
  }

  left(): number {
    return this.end - this.pos;
  }

  private need(n: number): void {
    if (this.pos + n > this.end) throw new MsgError(`read past end (${n} bytes at ${this.pos}, end ${this.end})`);
  }

  u8(): number {
    if (this.pos >= this.end) throw new MsgError('read past end');
    return this.buf[this.pos++];
  }
  i8(): number {
    const v = this.u8();
    return v > 127 ? v - 256 : v;
  }
  u16(): number {
    this.need(2);
    const v = this.dv.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }
  i16(): number {
    this.need(2);
    const v = this.dv.getInt16(this.pos, true);
    this.pos += 2;
    return v;
  }
  i32(): number {
    this.need(4);
    const v = this.dv.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }
  u32(): number {
    this.need(4);
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f32(): number {
    this.need(4);
    const v = this.dv.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
  /** MSG_ReadCoord: short / 8. */
  coord(): number {
    return this.i16() / 8;
  }
  skip(n: number): void {
    this.need(n);
    this.pos += n;
  }
  /** Zero-terminated string (the terminator is consumed). A missing terminator is an error. */
  str(): string {
    const b = this.buf;
    const start = this.pos;
    let i = start;
    const end = this.end;
    while (i < end && b[i] !== 0) i++;
    if (i >= end) throw new MsgError('unterminated string');
    this.pos = i + 1;
    return decodeText(b, start, i);
  }

  // ------------------------------------------------------------------ bits

  startBits(): void {
    this.bit = this.pos * 8;
    this.bitEnd = this.end * 8;
  }
  endBits(): void {
    this.pos = (this.bit + 7) >>> 3;
    if (this.pos > this.end) throw new MsgError('bit read past end');
  }

  /** Unsigned value of n bits (0..32), LSB first. */
  bits(n: number): number {
    let bp = this.bit;
    if (bp + n > this.bitEnd) throw new MsgError(`bit read past end (${n} bits)`);
    const b = this.buf;
    let result = 0;
    let shift = 0;
    while (n > 0) {
      const off = bp & 7;
      let take = 8 - off;
      if (take > n) take = n;
      const v = (b[bp >>> 3] >>> off) & ((1 << take) - 1);
      result |= v << shift;
      shift += take;
      bp += take;
      n -= take;
    }
    this.bit = bp;
    return result >>> 0;
  }

  bit1(): number {
    const bp = this.bit;
    if (bp >= this.bitEnd) throw new MsgError('bit read past end');
    this.bit = bp + 1;
    return (this.buf[bp >>> 3] >>> (bp & 7)) & 1;
  }

  /** Next n bits without consuming them. */
  peekBits(n: number): number {
    const save = this.bit;
    const v = this.bits(n);
    this.bit = save;
    return v;
  }

  /** MSG_ReadSBits: sign bit, then (n - 1) magnitude bits. */
  sbits(n: number): number {
    const sign = this.bit1();
    const v = this.bits(n - 1);
    return sign ? -v : v;
  }

  /** MSG_ReadBitCoord. */
  bitCoord(): number {
    const hasInt = this.bit1();
    const hasFrac = this.bit1();
    if (!hasInt && !hasFrac) return 0;
    const sign = this.bit1();
    const iv = hasInt ? this.bits(12) : 0;
    const fv = hasFrac ? this.bits(3) : 0;
    const v = iv + fv / 8;
    return sign ? -v : v;
  }

  /** MSG_ReadBitVec3Coord into out (axes not sent stay 0). */
  bitVec3(out: number[]): void {
    const fx = this.bit1(), fy = this.bit1(), fz = this.bit1();
    out[0] = fx ? this.bitCoord() : 0;
    out[1] = fy ? this.bitCoord() : 0;
    out[2] = fz ? this.bitCoord() : 0;
  }

  /** MSG_ReadBitString: 8-bit characters until 0. */
  bitString(): string {
    const chars: number[] = [];
    for (;;) {
      const c = this.bits(8);
      if (c === 0) break;
      chars.push(c);
      if (chars.length > 8192) throw new MsgError('bit string too long');
    }
    return decodeText(Uint8Array.from(chars), 0, chars.length);
  }
}
