// Growable typed arrays used while parsing (final arrays are trimmed copies).
//
// One subclass per element type, each with its own push(): a single shared push() would see
// six typed array kinds at one store and V8 would make it a slow megamorphic store (it was the
// top function in the parser profile on demos with many entity keyframes).

type TA = Float32Array | Float64Array | Uint8Array | Uint16Array | Int16Array | Uint32Array | Int32Array;
type TACtor<T extends TA> = { new (n: number): T };

export class Grow<T extends TA> {
  private ctor: TACtor<T>;
  a: T;
  n = 0;
  constructor(ctor: TACtor<T>, cap = 1024) {
    this.ctor = ctor;
    this.a = new ctor(cap);
  }
  push(v: number): void {
    if (this.n === this.a.length) this.grow(this.n + 1);
    this.a[this.n++] = v;
  }
  /** Make room for `extra` more items without changing n. */
  reserve(extra: number): void {
    if (this.n + extra > this.a.length) this.grow(this.n + extra);
  }
  private grow(min: number): void {
    let cap = this.a.length * 2;
    while (cap < min) cap *= 2;
    const b = new this.ctor(cap);
    b.set(this.a.subarray(0, this.n) as never);
    this.a = b;
  }
  /** Trimmed copy (its own buffer, transferable). */
  done(): T {
    const b = new this.ctor(this.n);
    b.set(this.a.subarray(0, this.n) as never);
    return b;
  }
}

export class GrowF32 extends Grow<Float32Array> {
  constructor(cap?: number) { super(Float32Array, cap); }
  override push(v: number): void { if (this.n === this.a.length) this.reserve(1); this.a[this.n++] = v; }
}
export class GrowU8 extends Grow<Uint8Array> {
  constructor(cap?: number) { super(Uint8Array, cap); }
  override push(v: number): void { if (this.n === this.a.length) this.reserve(1); this.a[this.n++] = v; }
}
export class GrowU16 extends Grow<Uint16Array> {
  constructor(cap?: number) { super(Uint16Array, cap); }
  override push(v: number): void { if (this.n === this.a.length) this.reserve(1); this.a[this.n++] = v; }
}
export class GrowI16 extends Grow<Int16Array> {
  constructor(cap?: number) { super(Int16Array, cap); }
  override push(v: number): void { if (this.n === this.a.length) this.reserve(1); this.a[this.n++] = v; }
}
export class GrowU32 extends Grow<Uint32Array> {
  constructor(cap?: number) { super(Uint32Array, cap); }
  override push(v: number): void { if (this.n === this.a.length) this.reserve(1); this.a[this.n++] = v; }
}
export class GrowI32 extends Grow<Int32Array> {
  constructor(cap?: number) { super(Int32Array, cap); }
  override push(v: number): void { if (this.n === this.a.length) this.reserve(1); this.a[this.n++] = v; }
}
