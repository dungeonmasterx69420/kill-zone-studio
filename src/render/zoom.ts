// Sniper zoom of players the demo has no camera data for (every player of an HLTV demo). An HLTV
// demo can carry each player's fov in the game's HLTV message (tl.fovAt); that is used when present.
// Otherwise the zoom is replayed from what the demo does carry, with the weapon code's rules
// (CS 1.6 / ReGameDLL):
//  - weapons/zoom.wav from the player: SecondaryAttack, the next step of the weapon's zoom cycle;
//    while the player model plays a reload sequence it is Reload's unzoom (fov 10 + SecondaryAttack = 90);
//  - a shot of an AWP or Scout while zoomed: fov 90 at once, back to the last zoom level after the
//    bolt (m_bResumeZoom once m_flNextPrimaryAttack has passed);
//  - another weapon in hand, death or a new life: fov 90.
// A pure function of the timeline, built once per player.
import type { DemoTimeline, PlayerState } from '../contract/types.ts';

interface Sniper { cycle: number[]; bolt: number | null }
const SNIPERS: Record<string, Sniper> = {
  awp: { cycle: [90, 40, 10], bolt: 1.45 },
  scout: { cycle: [90, 40, 15], bolt: 1.25 },
  g3sg1: { cycle: [90, 40, 15], bolt: null },
  sg550: { cycle: [90, 40, 15], bolt: null },
};
/** Reload sequences of the CS player models (the same list in every stock model). */
const RELOAD_SEQUENCES = new Set([12, 15, 18, 21, 25, 29, 32, 35, 38, 41, 44, 47, 50, 53, 64, 68, 72, 79, 82, 93, 96]);
const ZOOM_SAMPLE = 'weapons/zoom.wav';
/** Weapon and life are checked this often while a player is zoomed. */
const CHECK_STEP = 0.1;

/** fov from `times[i]` on (90 before the first). */
interface ZoomTrack { times: number[]; fovs: number[] }
const cache = new WeakMap<DemoTimeline, Map<number, ZoomTrack>>();

function holds(p: PlayerState | null, weapon: string): boolean {
  return !!p && p.alive && p.weapon === weapon;
}

function buildTrack(tl: DemoTimeline, slot: number): ZoomTrack {
  const track: ZoomTrack = { times: [], fovs: [] };
  type Ev = { t: number; kind: 'zoom' | 'shot'; weapon: string };
  const evs: Ev[] = [];
  for (const s of tl.sounds) {
    if (s.entity !== slot || s.stop || s.sample.replace(/\\/g, '/').toLowerCase().replace(/^sound\//, '') !== ZOOM_SAMPLE) continue;
    const p = tl.playerAt(slot, s.time);
    if (p?.weapon && SNIPERS[p.weapon]) evs.push({ t: s.time, kind: 'zoom', weapon: p.weapon });
  }
  if (!evs.length) return track;
  for (const s of tl.shots) if (s.slot === slot && SNIPERS[s.weapon]?.bolt) evs.push({ t: s.time, kind: 'shot', weapon: s.weapon });
  evs.sort((a, b) => a.t - b.t);

  let fov = 90, weapon = '', resumeAt: number | null = null, lastZoom = 90;
  const set = (t: number, f: number) => {
    if (f === fov) return;
    fov = f;
    track.times.push(t);
    track.fovs.push(f);
  };
  /** Follow the player from `from` to `to` while something can change: weapon switch, death, resume. */
  const advance = (from: number, until: number) => {
    const to = Math.min(until, tl.info.endTime);
    let t = from;
    while ((fov !== 90 || resumeAt !== null) && t < to) {
      const next = Math.min(to, t + CHECK_STEP);
      if (resumeAt !== null && resumeAt <= next) {
        if (!holds(tl.playerAt(slot, resumeAt), weapon)) { set(t, 90); resumeAt = null; break; }
        set(resumeAt, lastZoom);
        resumeAt = null;
      }
      if (!holds(tl.playerAt(slot, next), weapon)) {
        set(next, 90);
        resumeAt = null;
        break;
      }
      t = next;
    }
  };
  let last = evs[0].t;
  for (const ev of evs) {
    advance(last, ev.t);
    last = ev.t;
    const sn = SNIPERS[ev.weapon];
    if (ev.weapon !== weapon) { set(ev.t, 90); resumeAt = null; weapon = ev.weapon; }
    if (ev.kind === 'zoom') {
      const p = tl.playerAt(slot, ev.t + 0.02);
      if (p && RELOAD_SEQUENCES.has(p.sequence)) set(ev.t, 90);
      else {
        const i = sn.cycle.indexOf(fov);
        set(ev.t, i < 0 ? 90 : sn.cycle[(i + 1) % sn.cycle.length]);
      }
    } else if (fov !== 90 && sn.bolt !== null) {
      lastZoom = fov;
      set(ev.t, 90);
      resumeAt = ev.t + sn.bolt;
    }
  }
  advance(last, Infinity);
  return track;
}

/** CS fov of a player at a time (90 when not zoomed or unknown). */
export function zoomFovAt(tl: DemoTimeline, slot: number, time: number): number {
  const sent = tl.fovAt?.(slot, time);
  // 0 is the round restart's "back to the default"
  if (typeof sent === 'number' && Number.isFinite(sent)) return sent > 0 && sent < 90 ? sent : 90;
  let m = cache.get(tl);
  if (!m) cache.set(tl, (m = new Map()));
  let tr = m.get(slot);
  if (!tr) m.set(slot, (tr = buildTrack(tl, slot)));
  const a = tr.times;
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] <= time) lo = mid + 1; else hi = mid; }
  return lo > 0 ? tr.fovs[lo - 1] : 90;
}
