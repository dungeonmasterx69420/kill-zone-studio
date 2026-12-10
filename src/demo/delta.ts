// GoldSrc delta compression (svc_deltadescription + DELTA_ParseDelta).
// Each description ("entity_state_t", "clientdata_t", ...) is compiled once into flat typed arrays;
// a decoded record is a Float64Array with one number per field (strings live in a side table).
import { Msg, MsgError } from './reader.ts';
import type { MsgWriter } from './bitwriter.ts';

export const DT_BYTE = 1;
export const DT_SHORT = 2;
export const DT_FLOAT = 4;
export const DT_INTEGER = 8;
export const DT_ANGLE = 16;
export const DT_TIMEWINDOW_8 = 32;
export const DT_TIMEWINDOW_BIG = 64;
export const DT_STRING = 128;
export const DT_SIGNED = 0x80000000;

// compiled op codes
const OP_INT = 0;
const OP_FLOAT = 1;
const OP_ANGLE = 2;
const OP_TW8 = 3;
const OP_TWBIG = 4;
const OP_STRING = 5;

export interface DeltaField {
  name: string;
  type: number;        // DT_* without DT_SIGNED
  signed: boolean;
  bits: number;
  pre: number;
  post: number;
  offset: number;
  size: number;
}

/** Size of the buffers records are cut from. */
const SLAB_BYTES = 32 * 1024;

export class DeltaDesc {
  readonly name: string;
  readonly fields: DeltaField[];
  readonly n: number;
  /** Record length: n fields plus one spare slot that always holds 0 (index() of a missing field). */
  readonly size: number;
  private op: Uint8Array;
  private signed: Uint8Array;
  private nbits: Uint8Array;
  private pre: Float64Array;
  private post: Float64Array;
  private usePre: Uint8Array;
  private usePost: Uint8Array;
  /** Integer storage size for truncation: 1, 2 or 4 bytes. */
  private intSize: Uint8Array;
  private hasStrings: boolean;
  private nameToIndex = new Map<string, number>();
  /** Last decoded string values per field (strings are rare: only a few clientdata/event fields). */
  readonly strings: (string | null)[];

  constructor(name: string, fields: DeltaField[]) {
    this.name = name;
    this.fields = fields;
    const n = (this.n = fields.length);
    this.size = n + 1;
    this.op = new Uint8Array(n);
    this.signed = new Uint8Array(n);
    this.nbits = new Uint8Array(n);
    this.pre = new Float64Array(n);
    this.post = new Float64Array(n);
    this.usePre = new Uint8Array(n);
    this.usePost = new Uint8Array(n);
    this.intSize = new Uint8Array(n);
    this.strings = new Array(n).fill(null);
    let hasStrings = false;
    for (let i = 0; i < n; i++) {
      const f = fields[i];
      this.nameToIndex.set(f.name, i);
      let op: number;
      switch (f.type) {
        case DT_BYTE: op = OP_INT; this.intSize[i] = 1; break;
        case DT_SHORT: op = OP_INT; this.intSize[i] = 2; break;
        case DT_INTEGER: op = OP_INT; this.intSize[i] = 4; break;
        case DT_FLOAT: op = OP_FLOAT; break;
        case DT_ANGLE: op = OP_ANGLE; break;
        case DT_TIMEWINDOW_8: op = OP_TW8; break;
        case DT_TIMEWINDOW_BIG: op = OP_TWBIG; break;
        case DT_STRING: op = OP_STRING; hasStrings = true; break;
        default: throw new MsgError(`delta ${name}: unknown field type ${f.type} for ${f.name}`);
      }
      this.op[i] = op;
      this.signed[i] = f.signed ? 1 : 0;
      this.nbits[i] = f.bits;
      const pre = f.pre === 0 ? 1 : f.pre;
      const post = f.post === 0 ? 1 : f.post;
      this.pre[i] = pre;
      this.post[i] = post;
      this.usePre[i] = pre < 0.9999 || pre > 1.0001 ? 1 : 0;
      this.usePost[i] = post < 0.9999 || post > 1.0001 ? 1 : 0;
      if (f.bits > 32 && op !== OP_STRING) throw new MsgError(`delta ${name}: ${f.name} has ${f.bits} bits`);
    }
    this.hasStrings = hasStrings;
  }

  /** Field index by name ("origin[0]"); a missing field gets the spare slot n, which always reads 0. */
  index(name: string): number {
    return this.nameToIndex.get(name) ?? this.n;
  }

  has(name: string): boolean {
    return this.nameToIndex.has(name);
  }

  /**
   * A zeroed record for this description. Records are views into shared 32 KB buffers: one
   * `new Float64Array(n)` per changed entity per frame was the slowest part of the parser
   * (each one is a separate off-heap allocation).
   */
  record(): Float64Array {
    const bytes = this.size * 8;
    if (this.slab === null || this.slabOff + bytes > this.slab.byteLength) {
      this.slab = new ArrayBuffer(Math.max(SLAB_BYTES, bytes));
      this.slabOff = 0;
    }
    const r = new Float64Array(this.slab, this.slabOff, this.size);
    this.slabOff += bytes;
    return r;
  }
  private slab: ArrayBuffer | null = null;
  private slabOff = 0;

  /**
   * DELTA_ParseDelta: decode into `to` (length size) starting from `from` (null = all zero).
   * `serverTime` is the time of the current packet (svc_time) for the TIMEWINDOW fields.
   * Returns the number of fields that were sent.
   */
  decode(m: Msg, from: Float64Array | null, to: Float64Array, serverTime: number): number {
    const n = this.n;
    if (from && from.length === to.length) to.set(from);
    else to.fill(0);
    const maskBytes = m.bits(3);
    if (maskBytes === 0) return 0;
    let mask0 = 0, mask1 = 0;
    // up to 7 mask bytes (56 fields); keep them in two 32-bit words
    for (let i = 0; i < maskBytes; i++) {
      const v = m.bits(8);
      if (i < 4) mask0 |= v << (i * 8);
      else mask1 |= v << ((i - 4) * 8);
    }
    const limit = Math.min(n, maskBytes * 8);
    let sent = 0;
    for (let i = 0; i < limit; i++) {
      const on = i < 32 ? (mask0 >>> i) & 1 : (mask1 >>> (i - 32)) & 1;
      if (!on) continue;
      sent++;
      const bits = this.nbits[i];
      switch (this.op[i]) {
        case OP_INT: {
          let v = this.signed[i] ? m.sbits(bits) : m.bits(bits);
          if (this.usePre[i]) v = Math.trunc(v / this.pre[i]);
          if (this.usePost[i]) v = Math.trunc(v * this.post[i]);
          const sz = this.intSize[i];
          if (this.signed[i]) v = sz === 1 ? (v << 24) >> 24 : sz === 2 ? (v << 16) >> 16 : v | 0;
          else v = sz === 1 ? v & 0xff : sz === 2 ? v & 0xffff : v >>> 0;
          to[i] = v;
          break;
        }
        case OP_FLOAT: {
          let v = this.signed[i] ? m.sbits(bits) : m.bits(bits);
          if (this.usePre[i]) v = v / this.pre[i];
          if (this.usePost[i]) v = v * this.post[i];
          to[i] = Math.fround(v);
          break;
        }
        case OP_ANGLE:
          to[i] = Math.fround(m.bits(bits) * (360 / 2 ** bits));
          break;
        case OP_TW8: {
          const v = m.sbits(8);
          const t = Math.fround(serverTime * 100);
          to[i] = Math.fround((Math.trunc(t) - v) / 100);
          break;
        }
        case OP_TWBIG: {
          const v = m.sbits(bits);
          if (this.usePre[i]) {
            const t = Math.fround(serverTime * this.pre[i]);
            to[i] = Math.fround((Math.trunc(t) - v) / this.pre[i]);
          } else {
            to[i] = Math.trunc(serverTime) - v;
          }
          break;
        }
        case OP_STRING: {
          const s = m.bitString();
          this.strings[i] = s;
          to[i] = s.length;
          break;
        }
      }
    }
    // mask bits for fields past the end of the description would be a broken stream
    if (maskBytes * 8 > n) {
      for (let i = n; i < maskBytes * 8; i++) {
        const on = i < 32 ? (mask0 >>> i) & 1 : (mask1 >>> (i - 32)) & 1;
        if (on) throw new MsgError(`delta ${this.name}: mask bit ${i} beyond ${n} fields`);
      }
    }
    void this.hasStrings;
    return sent;
  }

  /**
   * DELTA_WriteDelta: writes rec as a delta from `base` (null = all zero, what the game uses for a
   * full update without a baseline). A field is sent when it differs from the base; string fields
   * are never sent (records keep only their length). Returns the number of fields whose value did
   * not fit the field's bits (written clamped; 0 for any record this description decoded).
   */
  encode(w: MsgWriter, rec: Float64Array, base: Float64Array | null, serverTime: number): number {
    const n = this.n;
    const send = new Uint8Array(n);
    let last = -1;
    for (let i = 0; i < n; i++) {
      if (this.op[i] === OP_STRING) continue;
      const b = base && base.length === rec.length ? base[i] : 0;
      if (rec[i] !== b) { send[i] = 1; last = i; }
    }
    const maskBytes = last < 0 ? 0 : (last >> 3) + 1;
    w.bits(maskBytes, 3);
    for (let b = 0; b < maskBytes; b++) {
      let v = 0;
      for (let k = 0; k < 8; k++) if (send[b * 8 + k]) v |= 1 << k;
      w.bits(v, 8);
    }
    let clamped = 0;
    for (let i = 0; i <= last; i++) {
      if (!send[i]) continue;
      const op = this.op[i];
      const bits = this.nbits[i];
      const v = rec[i];
      let raw: number;
      let signed = this.signed[i] === 1;
      switch (op) {
        case OP_INT:
        case OP_FLOAT: {
          let r = v;
          if (this.usePost[i]) r /= this.post[i];
          if (this.usePre[i]) r *= this.pre[i];
          raw = Math.round(r);
          // an unsigned integer field holds the stored bits (an int read back as unsigned)
          if (op === OP_INT && !signed) raw = raw >>> 0;
          break;
        }
        case OP_ANGLE: {
          const steps = 2 ** bits;
          raw = ((Math.round((v * steps) / 360) % steps) + steps) % steps;
          signed = false;
          break;
        }
        case OP_TW8:
          raw = Math.trunc(Math.fround(serverTime * 100)) - Math.round(v * 100);
          signed = true;
          w.sbits(clamp(raw, 8, true, () => clamped++), 8);
          continue;
        case OP_TWBIG:
          raw = this.usePre[i]
            ? Math.trunc(Math.fround(serverTime * this.pre[i])) - Math.round(v * this.pre[i])
            : Math.trunc(serverTime) - Math.round(v);
          w.sbits(clamp(raw, bits, true, () => clamped++), bits);
          continue;
        default:
          continue;
      }
      if (signed) w.sbits(clamp(raw, bits, true, () => clamped++), bits);
      else w.bits(clamp(raw, bits, false, () => clamped++), bits);
    }
    return clamped;
  }
}

/** raw limited to what `bits` can carry (sign + magnitude when signed); calls over() when it did not fit. */
function clamp(raw: number, bits: number, signed: boolean, over: () => void): number {
  const max = signed ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
  const min = signed ? -max : 0;
  if (raw > max) { over(); return max; }
  if (raw < min) { over(); return min; }
  return raw;
}

/** The fixed description used to read the field descriptors of svc_deltadescription. */
const META = new DeltaDesc('delta_description_t', [
  { name: 'fieldType', type: DT_INTEGER, signed: false, bits: 32, pre: 1, post: 1, offset: 0, size: 1 },
  { name: 'fieldName', type: DT_STRING, signed: false, bits: 1, pre: 1, post: 1, offset: 4, size: 1 },
  { name: 'fieldOffset', type: DT_INTEGER, signed: false, bits: 16, pre: 1, post: 1, offset: 36, size: 1 },
  { name: 'fieldSize', type: DT_INTEGER, signed: false, bits: 8, pre: 1, post: 1, offset: 40, size: 1 },
  { name: 'significant_bits', type: DT_INTEGER, signed: false, bits: 8, pre: 1, post: 1, offset: 44, size: 1 },
  { name: 'premultiply', type: DT_FLOAT, signed: false, bits: 32, pre: 4000, post: 1, offset: 48, size: 4 },
  { name: 'postmultiply', type: DT_FLOAT, signed: false, bits: 32, pre: 4000, post: 1, offset: 52, size: 4 },
]);

/** svc_deltadescription body (after the svc byte). */
export function readDeltaDescription(m: Msg): DeltaDesc {
  const name = m.str();
  const count = m.u16();
  m.startBits();
  const fields: DeltaField[] = [];
  const rec = META.record();
  for (let i = 0; i < count; i++) {
    META.strings[1] = '';
    META.decode(m, null, rec, 0);
    const fieldType = rec[0] >>> 0;
    fields.push({
      name: META.strings[1] ?? '',
      type: (fieldType & 0x7fffffff) >>> 0,
      signed: (fieldType & DT_SIGNED) !== 0,
      offset: rec[2],
      size: rec[3],
      bits: rec[4],
      pre: rec[5],
      post: rec[6],
    });
    META.strings[1] = null;
  }
  m.endBits();
  return new DeltaDesc(name, fields);
}
