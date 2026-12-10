// Writes GoldSrc network messages: bytes, and bit fields LSB first (the inverse of Msg in reader.ts).
// Used by the demo writer to build full entity and client data updates.

export class MsgWriter {
  private buf = new Uint8Array(1024);
  private len = 0;
  /** Bit position while writing bits (-1 = byte mode). */
  private bit = -1;

  get length(): number { return this.bit >= 0 ? (this.bit + 7) >>> 3 : this.len; }

  private room(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const nb = new Uint8Array(size);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
  }

  u8(v: number): void {
    if (this.bit >= 0) throw new Error('byte write inside a bit block');
    this.room(1);
    this.buf[this.len++] = v & 0xff;
  }

  u16(v: number): void { this.u8(v); this.u8(v >>> 8); }

  i32(v: number): void { this.u8(v); this.u8(v >>> 8); this.u8(v >>> 16); this.u8(v >>> 24); }

  f32(v: number): void {
    const t = new DataView(new ArrayBuffer(4));
    t.setFloat32(0, v, true);
    for (let i = 0; i < 4; i++) this.u8(t.getUint8(i));
  }

  bytes(b: Uint8Array): void {
    if (this.bit >= 0) throw new Error('byte write inside a bit block');
    this.room(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }

  startBits(): void {
    if (this.bit >= 0) throw new Error('bit block already open');
    this.bit = this.len * 8;
  }

  endBits(): void {
    if (this.bit < 0) throw new Error('no bit block open');
    this.len = (this.bit + 7) >>> 3;
    this.bit = -1;
  }

  /** n bits (0..32) of v, LSB first. */
  bits(v: number, n: number): void {
    if (this.bit < 0) throw new Error('bit write outside a bit block');
    if (n === 0) return;
    this.room(((this.bit + n + 7) >>> 3) - this.len + 1);
    let bp = this.bit;
    let val = n === 32 ? v >>> 0 : (v >>> 0) & (2 ** n - 1);
    let left = n;
    while (left > 0) {
      const off = bp & 7;
      let take = 8 - off;
      if (take > left) take = left;
      const idx = bp >>> 3;
      if (idx >= this.len) { this.buf[idx] = 0; this.len = idx + 1; }
      const part = val & ((1 << take) - 1);
      this.buf[idx] = (this.buf[idx] & ~(((1 << take) - 1) << off)) | (part << off);
      val = Math.floor(val / (1 << take));
      bp += take;
      left -= take;
    }
    this.bit = bp;
  }

  bit1(v: number): void { this.bits(v ? 1 : 0, 1); }

  /** MSG_WriteSBits: sign bit, then (n - 1) magnitude bits. */
  sbits(v: number, n: number): void {
    const neg = v < 0;
    this.bit1(neg ? 1 : 0);
    this.bits(Math.abs(v), n - 1);
  }

  /** MSG_WriteBitString: 8-bit characters, then 0. */
  bitString(s: string): void {
    for (const ch of new TextEncoder().encode(s)) this.bits(ch, 8);
    this.bits(0, 8);
  }

  finish(): Uint8Array {
    if (this.bit >= 0) this.endBits();
    return this.buf.slice(0, this.len);
  }
}
