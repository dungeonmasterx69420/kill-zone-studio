// Mp4Sink that sends the file to the local server while it is being made: bytes are collected into
// pieces of a few MB and appended one request at a time; patches (the mdat size) are sent at the
// end, after every append. Only the pieces not yet sent stay in memory.
import type { Mp4Sink } from './mux.ts';

export interface FileTarget {
  /** Append at byte `at` (= bytes appended before). */
  append(at: number, data: Blob): Promise<void>;
  /** Rewrite bytes already appended. */
  write(at: number, data: Blob): Promise<void>;
}

export interface UploadOptions {
  /** send when this many bytes are waiting (default 4 MB) */
  pieceBytes?: number;
  /** or when the oldest waiting byte is older than this (default 2000 ms) */
  maxDelayMs?: number;
}

export class UploadSink implements Mp4Sink {
  private target: FileTarget;
  private pieceBytes: number;
  private maxDelayMs: number;
  private parts: Uint8Array[] = [];
  private partBytes = 0;
  private firstWaiting = 0;
  private sent = 0;
  private inflight: Promise<void> | null = null;
  private inflightBytes = 0;
  private failure: unknown = null;
  private aborted = false;
  private patches: { offset: number; bytes: Uint8Array }[] = [];
  private waiters: (() => void)[] = [];
  /** requests made, for logs */
  requests = 0;

  constructor(target: FileTarget, opts: UploadOptions = {}) {
    this.target = target;
    this.pieceBytes = opts.pieceBytes ?? 4 * 1024 * 1024;
    this.maxDelayMs = opts.maxDelayMs ?? 2000;
  }

  /** The first failed request, if any. */
  get error(): unknown { return this.failure; }

  /** Bytes made but not yet written by the server. */
  get buffered(): number { return this.partBytes + this.inflightBytes; }

  append(bytes: Uint8Array): void {
    if (this.aborted || this.failure) return;
    if (!bytes.length) return;
    if (!this.partBytes) this.firstWaiting = performance.now();
    this.parts.push(bytes);
    this.partBytes += bytes.length;
    this.pump(false);
  }

  patch(offset: number, bytes: Uint8Array): void {
    this.patches.push({ offset, bytes: bytes.slice() });
  }

  /** Waits until fewer than `limit` bytes are waiting. Throws the upload error, if any. */
  async room(limit: number): Promise<void> {
    this.pump(false);
    while (!this.failure && !this.aborted && this.buffered >= limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    if (this.failure) throw this.failure;
  }

  /** Sends everything that is left, then the patches. */
  async close(): Promise<void> {
    for (;;) {
      if (this.failure) throw this.failure;
      if (this.aborted) throw new Error('the upload was stopped');
      if (!this.inflight && !this.partBytes) break;
      this.pump(true);
      if (this.inflight) await this.inflight;
    }
    for (const p of this.patches) {
      this.requests++;
      await this.target.write(p.offset, new Blob([p.bytes as Uint8Array<ArrayBuffer>]));
    }
    this.patches = [];
  }

  /** Stops sending (cancel); waiting room() calls return. */
  abort(): void {
    this.aborted = true;
    this.parts = [];
    this.partBytes = 0;
    this.wake();
  }

  private pump(force: boolean): void {
    if (this.inflight || this.failure || this.aborted || !this.partBytes) return;
    if (!force && this.partBytes < this.pieceBytes && performance.now() - this.firstWaiting < this.maxDelayMs) return;
    const blob = new Blob(this.parts as Uint8Array<ArrayBuffer>[]);
    const at = this.sent;
    const n = this.partBytes;
    this.parts = [];
    this.partBytes = 0;
    this.sent += n;
    this.inflightBytes = n;
    this.requests++;
    this.inflight = this.target.append(at, blob).then(
      () => {},
      (err: unknown) => { this.failure ??= err; },
    ).finally(() => {
      this.inflight = null;
      this.inflightBytes = 0;
      this.wake();
      this.pump(false);
    });
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }
}
