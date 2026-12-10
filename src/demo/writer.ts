// Demo writer: cuts a time range out of a GoldSrc demo into a new demo that plays on its own in
// CS 1.6 (playdemo) and in Demo Studio.
//
// Why this is more than copying frames: entity updates (svc_deltapacketentities) and the recorder's
// client data (svc_clientdata) are deltas against earlier frames, named by their sequence number.
// A real demo has one full update right after the signon and deltas for the rest of the game, some
// pointing up to ~50 frames back. So the new demo gets:
//   1. the source's header and LOADING segment, byte for byte (map, resources, delta descriptions,
//      baselines, user message ids);
//   2. lead-in frames: for every earlier frame a delta in the range points to, a frame with that
//      frame's own sequence numbers and ref_params, holding its svc_time and a FULL entity update
//      and client data update, written from the state the parser decoded for it. The first lead-in
//      frame also carries the latest copy of every message the game keeps as state (player info,
//      light styles, teams, scores, HUD values ...) that was sent between the signon and the range.
//   3. the frames of the range, byte for byte, with only the frame times and frame numbers in
//      the 9-byte frame headers moved so the new demo starts at 0;
//   4. a segment end frame and a new segment directory.
// Game data inside the copied frames is never changed.
import { MsgWriter } from './bitwriter.ts';
import { DT_TIMEWINDOW_8, DT_TIMEWINDOW_BIG, type DeltaDesc } from './delta.ts';
import { DemoParser } from './parser.ts';
import { Msg } from './reader.ts';
import * as P from './protocol.ts';

export interface TrimOptions {
  /** Demo time (the timeline's clock) of the first moment to keep. */
  start: number;
  /** Demo time of the last moment to keep. */
  end: number;
  fileName?: string;
  /** Copy the state messages sent before the range (default true; false only for checks). */
  copyState?: boolean;
  /** Which state messages to copy, by key (checks only; default all). */
  stateFilter?: (key: string) => boolean;
}

export interface TrimResult {
  bytes: Uint8Array;
  /** Source demo time of the new demo's first frame (new time = source time - offset). */
  offset: number;
  /** Source demo times of the first and last kept game frame. */
  firstTime: number;
  lastTime: number;
  /** Game (type 1) frames copied from the source. */
  frames: number;
  /** Lead-in frames written with full updates. */
  leadIn: number;
  /** State messages copied into the first lead-in frame. */
  stateMessages: number;
  /** Fields that did not read back as written (0 for a sound result). */
  problems: number;
  /** Animation times older than their field's time window, written as the oldest time it holds
   *  (what a full update from the server would carry too). */
  oldTimes: number;
}

const HEADER = 544;
const DIR_ENTRY = 92;
const SVC_TIME = 7;
const SVC_CLIENTDATA = 15;
const SVC_PACKETENTITIES = 40;
/** How many frames back a delta may point (the game keeps 64 frames). */
const MAX_BACK = 63;

interface SeqState {
  seq: number;
  /** offset of the source frame (type 0/1) */
  p: number;
  serverTime: number;
  ent: { nums: number[]; states: Float64Array[]; kinds: number[] } | null;
  cd: Float64Array | null;
  weapons: (Float64Array | null)[] | null;
}

interface CopyFrame { p: number; size: number; type: number; time: number }

/** Cut [start, end] out of the demo in `src`. Throws with a readable message when it cannot. */
export function trimDemo(src: Uint8Array, opts: TrimOptions): TrimResult {
  if (!(opts.end > opts.start)) throw new Error('The clip has no length.');
  const t = new TrimParser(src, opts);
  t.run();
  return t.build();
}

class TrimParser extends DemoParser {
  private range: TrimOptions;
  private phase: 'before' | 'clip' | 'done' = 'before';
  private clipSeg = -1;
  /** the last MAX_BACK + 1 game frames before the range, by sequence & 255 */
  private window = new Map<number, SeqState>();
  private snapshot = new Map<number, SeqState>();
  private firstClipSeq = -1;
  /** sequences before the range that frames in the range delta from */
  private needed = new Set<number>();
  private lastSeqBefore = -1;
  /** frames since the last game frame (copied too when they share the first game frame's number) */
  private sinceNet: CopyFrame[] = [];
  private clip: CopyFrame[] = [];
  private firstTime = 0;
  private lastTime = 0;
  private gotNet = false;
  /** latest state message per key: [start, end) in the source */
  private state = new Map<string, [number, number]>();
  private cdThisFrame = false;
  /** animation times too old for their time window (written as the oldest they can be) */
  private approx = 0;

  constructor(bytes: Uint8Array, opts: TrimOptions) {
    super(bytes, { fileName: opts.fileName });
    this.range = opts;
  }

  // ------------------------------------------------------------ walk

  protected override onFrame(si: number, p: number, size: number, type: number, time: number): boolean {
    if (si === 0) return false;
    const net = type === 0 || type === 1;
    if (this.phase === 'before') {
      if (!net) { this.sinceNet.push({ p, size, type, time }); return false; }
      if (time < this.range.start) { this.sinceNet.length = 0; return false; }
      // first game frame of the range
      this.phase = 'clip';
      this.clipSeg = si;
      this.snapshot = new Map(this.window);
      this.firstClipSeq = this.dv.getInt32(p + 9 + P.INFO_SIZE, true);
      const num = this.dv.getInt32(p + 5, true);
      for (const f of this.sinceNet) if (this.dv.getInt32(f.p + 5, true) === num && f.type !== 5) this.clip.push(f);
      this.sinceNet.length = 0;
      this.firstTime = time;
    }
    if (this.phase !== 'clip') return true;
    if (si !== this.clipSeg || type === 5) { this.phase = 'done'; return true; }
    if (net && time > this.range.end && this.gotNet) { this.phase = 'done'; return true; }
    this.clip.push({ p, size, type, time });
    if (net) { this.lastTime = time; this.gotNet = true; }
    return false;
  }

  protected override netFrame(q: number, time: number): void {
    this.cdThisFrame = false;
    super.netFrame(q, time);
    if (this.phase !== 'before' || !this.inPlayback) return;
    const seq = this.incomingSeq;
    const e = this.ring[seq & 255];
    this.window.set(seq & 255, {
      seq, p: q - 9, serverTime: this.serverTime,
      ent: e && e.seq === seq ? e : null,
      cd: this.cdThisFrame ? this.cdRing[seq & 255] : null,
      weapons: this.cdThisFrame ? this.wRing[seq & 255] : null,
    });
    this.lastSeqBefore = seq;
  }

  /** The sequence a delta byte names, seen from the current frame. */
  private baseSeq(ds: number): number {
    const cur = this.incomingSeq;
    return cur - ((cur - ds) & 255);
  }

  private need(ds: number): void {
    const s = this.baseSeq(ds);
    if (s < this.firstClipSeq && this.firstClipSeq - s <= MAX_BACK) this.needed.add(s);
  }

  protected override svcPacketEntities(isDelta: boolean): void {
    // u16 count, then the delta sequence byte
    if (isDelta && this.phase === 'clip') this.need(this.b[this.m.pos + 2]);
    super.svcPacketEntities(isDelta);
  }

  protected override svcClientData(fi: number): void {
    if (!this.hltv && this.phase === 'clip') {
      const b0 = this.b[this.m.pos], b1 = this.b[this.m.pos + 1];
      if (b0 & 1) this.need(((b0 >> 1) | ((b1 & 1) << 7)) & 255);
    }
    super.svcClientData(fi);
    if (!this.hltv) this.cdThisFrame = true;
  }

  protected override onMessage(id: number, start: number, end: number, fi: number): void {
    if (fi < 0 || this.phase !== 'before') return;
    const key = this.stateKey(id, start, end);
    if (!key) return;
    this.state.delete(key);   // keep the order of the latest copies
    this.state.set(key, [start, end]);
  }

  /** The key a state message is kept under (a later message with the same key replaces it), or null
   *  for messages that are not state (sounds, events, temp entities, chat ...). */
  private stateKey(id: number, start: number, end: number): string | null {
    const b = this.b;
    const str = (from: number): string => {
      let e = from;
      while (e < end && b[e] !== 0) e++;
      return String.fromCharCode(...b.subarray(from, Math.min(e, from + 64)));
    };
    switch (id) {
      case 5: return 'setview';
      case 12: return `lightstyle:${b[start + 1]}`;
      case 13: return `userinfo:${b[start + 1]}`;
      case 14: return `delta:${str(start + 1)}`;
      case 20: return `static:${start}`;
      case 29: return `staticsound:${this.dv.getInt16(start + 11, true)}:${this.dv.getInt16(start + 7, true)}`;
      case 37: return 'roomtype';
      case 39: return `usermsg:${b[start + 1]}`;
      case 44: return 'movevars';
      case 46: return `customization:${b[start + 1]}:${b[start + 2]}`;
      // HLTV director: the latest command of each kind (camera mode, target ...)
      case 51: return `director:${b[start + 2]}`;
      case 55: return 'timescale';
    }
    if (id < 64) return null;
    const um = this.userMsgs[id];
    if (!um) return null;
    const pl = start + 1 + (um.size === 255 ? 1 : 0);
    const name = um.name;
    switch (name) {
      case 'TeamInfo': case 'ScoreInfo': case 'ScoreAttrib': case 'HealthInfo': case 'Account':
      case 'Spectator': case 'HLTV':
        return `${name}:${b[pl]}`;
      case 'Money': case 'Health': case 'Battery': case 'ArmorType': case 'HideWeapon': case 'Crosshair':
      case 'ServerName': case 'SetFOV': case 'RoundTime': case 'Scenario': case 'AllowSpec': case 'GameMode':
      case 'ViewMode': case 'ForceCam': case 'FlashBat': case 'ShadowIdx': case 'Train': case 'ItemStatus':
      case 'NVGToggle':
        return name;
      case 'BombDrop': case 'BombPickup': return 'bomb';
      case 'CurWeapon': return `CurWeapon:${b[pl + 1]}`;
      case 'AmmoX': return `AmmoX:${b[pl]}`;
      case 'WeaponList': return `WeaponList:${str(pl)}`;
      case 'TeamScore': return `TeamScore:${str(pl)}`;
      case 'StatusIcon': return `StatusIcon:${str(pl + 1)}`;
    }
    return null;
  }

  // ------------------------------------------------------------ output

  build(): TrimResult {
    if (this.phase === 'before' || !this.clip.some((f) => f.type === 0 || f.type === 1)) {
      throw new Error('The demo has no game frames in this range.');
    }
    const b = this.b, dv = this.dv;
    const loading = this.segments[0];
    const parts: Uint8Array[] = [];
    let size = 0;
    const push = (u: Uint8Array): void => { parts.push(u); size += u.length; };

    // 1. header + LOADING segment
    const header = b.slice(0, HEADER);
    push(header);
    push(b.subarray(loading.offset, loading.offset + loading.length));
    const playOffset = size;

    // 2. playback starts with the demo start marker (type 2), as recorded demos do
    const frameHeader = (type: number, time: number, num: number): Uint8Array => {
      const h = new Uint8Array(9);
      const v = new DataView(h.buffer);
      h[0] = type;
      v.setFloat32(1, time, true);
      v.setInt32(5, num, true);
      return h;
    };
    push(frameHeader(2, 0, 0));

    // 3. lead-in frames
    const seqs = new Set(this.needed);
    if (this.lastSeqBefore >= 0 && this.firstClipSeq - this.lastSeqBefore <= MAX_BACK) seqs.add(this.lastSeqBefore);
    const lead = [...seqs].sort((x, y) => x - y).map((s) => this.snapshot.get(s & 255)).filter((s): s is SeqState => !!s && s.ent !== null);
    let problems = 0;
    let stateCount = 0;
    lead.forEach((st, i) => {
      const w = new MsgWriter();
      if (i === 0 && this.range.copyState !== false) {
        for (const [key, [s, e]] of this.state) {
          if (this.range.stateFilter && !this.range.stateFilter(key)) continue;
          w.bytes(b.subarray(s, e));
          stateCount++;
        }
      }
      w.u8(SVC_TIME);
      w.f32(st.serverTime);
      problems += this.writeClientData(w, st);
      problems += this.writeEntities(w, st);
      const msg = w.finish();
      const head = frameHeader(1, 0, 0);
      const info = b.slice(st.p + 9, st.p + 9 + P.INFO_SIZE + P.SEQINFO_SIZE);
      const len = new Uint8Array(4);
      new DataView(len.buffer).setInt32(0, msg.length, true);
      push(head); push(info); push(len); push(msg);
    });

    // 4. the range, byte for byte except the frame headers
    const offset = this.firstTime;
    const firstNum = dv.getInt32(this.clip[0].p + 5, true);
    let games = 0;
    let lastT = 0;
    for (const f of this.clip) {
      const copy = b.slice(f.p, f.p + f.size);
      const v = new DataView(copy.buffer);
      lastT = Math.max(lastT, Math.max(0, f.time - offset));
      v.setFloat32(1, Math.max(0, f.time - offset), true);
      v.setInt32(5, Math.max(0, dv.getInt32(f.p + 5, true) - firstNum) + 1, true);
      push(copy);
      if (f.type === 0 || f.type === 1) games++;
    }
    const lastNum = Math.max(0, dv.getInt32(this.clip[this.clip.length - 1].p + 5, true) - firstNum) + 1;
    push(frameHeader(5, lastT, lastNum));
    const playLength = size - playOffset;

    // 5. directory
    const dirOffset = size;
    const dir = new Uint8Array(4 + 2 * DIR_ENTRY);
    const dd = new DataView(dir.buffer);
    dd.setInt32(0, 2, true);
    const entry = (i: number, type: number, desc: string, time: number, frames: number, off: number, len: number, cd: number): void => {
      const p = 4 + i * DIR_ENTRY;
      dd.setInt32(p, type, true);
      for (let k = 0; k < desc.length; k++) dir[p + 4 + k] = desc.charCodeAt(k);
      dd.setInt32(p + 68, 0, true);
      dd.setInt32(p + 72, cd, true);
      dd.setFloat32(p + 76, time, true);
      dd.setInt32(p + 80, frames, true);
      dd.setInt32(p + 84, off, true);
      dd.setInt32(p + 88, len, true);
    };
    const cd = this.sourceCdTrack();
    entry(0, 0, 'LOADING', 0, 0, HEADER, loading.length, cd);
    entry(1, 1, 'Playback', lastT, games + lead.length, playOffset, playLength, cd);
    push(dir);
    new DataView(header.buffer).setInt32(540, dirOffset, true);

    const out = new Uint8Array(size);
    let at = 0;
    for (const u of parts) { out.set(u, at); at += u.length; }
    return {
      bytes: out, offset, firstTime: this.firstTime, lastTime: this.lastTime, frames: games,
      leadIn: lead.length, stateMessages: stateCount, problems, oldTimes: this.approx,
    };
  }

  private sourceCdTrack(): number {
    if (this.cutOff) return -1;
    const dirOff = this.dv.getInt32(540, true);
    return this.dv.getInt32(dirOff + 4 + 72, true);
  }

  /** svc_clientdata without a delta base, and the weapons that are not all zero. */
  private writeClientData(w: MsgWriter, st: SeqState): number {
    w.u8(SVC_CLIENTDATA);
    if (this.hltv) return 0;   // an HLTV proxy's client data has no body
    const dc = this.dClient;
    if (!dc || !st.cd) throw new Error('The demo has no client data before this range.');
    let problems = 0;
    w.startBits();
    w.bit1(0);
    problems += this.encodeChecked(w, dc, st.cd, null, st.serverTime);
    const dw = this.dWeapon;
    if (dw && st.weapons) {
      for (let i = 0; i < 64; i++) {
        const rec = st.weapons[i];
        if (!rec || !rec.some((x) => x !== 0)) continue;
        w.bit1(1);
        w.bits(i, 6);
        problems += this.encodeChecked(w, dw, rec, null, st.serverTime);
      }
    }
    w.bit1(0);
    w.endBits();
    return problems;
  }

  /** svc_packetentities (a full update): every entity as a delta from its baseline. */
  private writeEntities(w: MsgWriter, st: SeqState): number {
    const ent = st.ent!;
    w.u8(SVC_PACKETENTITIES);
    w.u16(ent.nums.length);
    w.startBits();
    let problems = 0;
    let prev = 0;
    const hasInstanced = this.instanced.length > 0;
    for (let k = 0; k < ent.nums.length; k++) {
      const num = ent.nums[k], kind = ent.kinds[k], rec = ent.states[k];
      if (num === prev + 1) w.bit1(1);
      else {
        w.bit1(0);
        if (num - prev < 64 && num > prev) { w.bit1(0); w.bits(num - prev, 6); }
        else { w.bit1(1); w.bits(num, 11); }
      }
      prev = num;
      const isPlayer = num >= 1 && num <= this.maxClients;
      w.bit1(!isPlayer && kind === 2 ? 1 : 0);
      if (hasInstanced) w.bit1(0);
      w.bit1(0);   // no offset baseline
      const d = isPlayer ? this.dPlayer : kind === 2 ? this.dCustom : this.dEntity;
      if (!d) throw new Error('The demo has no entity delta descriptions.');
      const base = this.baselineKinds[num] === kind ? this.baselines[num] ?? null : null;
      problems += this.encodeChecked(w, d, rec, base && base.length === d.size ? base : null, st.serverTime);
    }
    w.bits(0, 16);
    w.endBits();
    return problems;
  }

  /** Encode, and count the fields that do not read back as the parser has them. */
  private encodeChecked(w: MsgWriter, d: DeltaDesc, rec: Float64Array, base: Float64Array | null, serverTime: number): number {
    const scratch = new MsgWriter();
    scratch.startBits();
    d.encode(scratch, rec, base, serverTime);
    let problems = 0;
    const bytes = scratch.finish();
    const m = new Msg(bytes);
    m.setRange(0, bytes.length);
    m.startBits();
    const back = new Float64Array(d.size);
    d.decode(m, base, back, serverTime);
    for (let i = 0; i < d.n; i++) {
      if (d.fields[i].type === 128) continue;   // strings: not sent
      if (back[i] === rec[i]) continue;
      // a time older than the field's time window cannot be written (a real server's full update
      // has the same limit): the game gets the oldest time the field can hold
      if (d.fields[i].type === DT_TIMEWINDOW_8 || d.fields[i].type === DT_TIMEWINDOW_BIG) { this.approx++; continue; }
      problems++;
    }
    d.encode(w, rec, base, serverTime);
    return problems;
  }
}
