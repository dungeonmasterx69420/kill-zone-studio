// Big-endian byte writer for MP4 boxes. Grows as needed; box sizes are patched when a box ends.

const TWO_32 = 0x1_0000_0000;

export class ByteWriter {
  private buf: Uint8Array<ArrayBuffer>;
  private dv: DataView;
  pos = 0;

  constructor(capacity = 1024) {
    this.buf = new Uint8Array(capacity);
    this.dv = new DataView(this.buf.buffer);
  }

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.pos + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.dv = new DataView(next.buffer);
  }

  u8(v: number): this { this.ensure(1); this.dv.setUint8(this.pos, v); this.pos += 1; return this; }
  u16(v: number): this { this.ensure(2); this.dv.setUint16(this.pos, v); this.pos += 2; return this; }
  i16(v: number): this { this.ensure(2); this.dv.setInt16(this.pos, v); this.pos += 2; return this; }
  u24(v: number): this { this.u8((v >>> 16) & 0xff); return this.u16(v & 0xffff); }
  u32(v: number): this { this.ensure(4); this.dv.setUint32(this.pos, v >>> 0); this.pos += 4; return this; }
  i32(v: number): this { this.ensure(4); this.dv.setInt32(this.pos, v); this.pos += 4; return this; }

  /** Unsigned 64-bit from a JS number (exact up to 2^53). */
  u64(v: number): this {
    if (!(v >= 0) || !Number.isSafeInteger(v)) throw new RangeError(`u64 out of range: ${v}`);
    this.u32(Math.floor(v / TWO_32));
    return this.u32(v % TWO_32);
  }

  /** Signed 64-bit from a JS number (exact up to +-2^53). */
  i64(v: number): this {
    if (!Number.isSafeInteger(v)) throw new RangeError(`i64 out of range: ${v}`);
    if (v >= 0) return this.u64(v);
    const hi = Math.floor(v / TWO_32);           // negative
    const lo = v - hi * TWO_32;                  // 0 .. 2^32-1
    this.u32(hi + TWO_32);
    return this.u32(lo);
  }

  /** Four-character code. */
  fourcc(s: string): this {
    if (s.length !== 4) throw new Error(`fourcc must be 4 characters: "${s}"`);
    for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i) & 0xff);
    return this;
  }

  bytes(b: Uint8Array): this {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
    return this;
  }

  zeros(n: number): this {
    this.ensure(n);
    this.buf.fill(0, this.pos, this.pos + n);
    this.pos += n;
    return this;
  }

  /** Starts a box: 32-bit size placeholder + type. Returns the start for end(). */
  box(type: string): number {
    const start = this.pos;
    this.u32(0).fourcc(type);
    return start;
  }

  /** Starts a full box (version + 24-bit flags). */
  fullBox(type: string, version: number, flags: number): number {
    const start = this.box(type);
    this.u8(version).u24(flags);
    return start;
  }

  /** Ends the box started at `start` by writing its size. */
  end(start: number): void {
    const size = this.pos - start;
    if (size > 0xffff_ffff) throw new RangeError('box larger than 4 GB');
    this.dv.setUint32(start, size);
  }

  /** The bytes written so far (a copy). */
  finish(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.pos);
  }
}
