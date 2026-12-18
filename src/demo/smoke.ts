// Smoke clouds of a demo, from its smoke events, grouped the way the renderer groups them
// (src/render/effects.ts, the game's own layout), and how much of a line runs through their dense
// part. Shared by the highlight tags (through smoke) and the Trainer (what a player could see).
// Pure: no DOM, no Three.js.
import type { DemoTimeline, Vec3 } from '../contract/types.ts';

type Tracer = { traceLine(a: Vec3, b: Vec3): { fraction: number } };

/** A ring of puffs 90..110 units around the grenade at 45..60 units up lasts 30.2 s from its first
 *  smoke event, each 175..225 across; the thrown puffs further out are thinner and not counted. */
export const SMOKE_LIFE = 30.2;
const SMOKE_ANCHOR_SPAN = 3.5;
/** The dense part of a cloud: a cylinder around the grenade. Smaller than the drawn puffs on purpose. */
export const SMOKE_RADIUS = 150;
export const SMOKE_BOTTOM = -30;
export const SMOKE_TOP = 150;
/** A cloud counts once it has grown (seconds after its first event) and until this long before it thins out. */
export const SMOKE_GROWN = 1;
export const SMOKE_THIN = 5;
/** Lines are sampled every this many units. */
const STEP = 4;

export interface SmokeCloud { start: number; anchors: { t: number; o: Vec3 }[]; grounded: { t: number; o: Vec3 }[] | null }

/** Smoke grenades from the smoke events, grouped the same way the renderer groups them. */
export function smokeClouds(tl: Pick<DemoTimeline, 'effects'>): SmokeCloud[] {
  const clouds: (SmokeCloud & { lastT: number; lastO: Vec3 })[] = [];
  const events = tl.effects.filter((e) => e.type === 'smoke').sort((a, b) => a.time - b.time);
  for (const e of events) {
    const d = e.data ?? {};
    const first = Number(d.bparam2 ?? 1) === 0;
    let c = first ? undefined : clouds.find((k) => e.time - k.lastT <= 1.6
      && Math.hypot(e.origin[0] - k.lastO[0], e.origin[1] - k.lastO[1]) <= 400);
    if (!c) {
      c = { start: e.time, anchors: [], grounded: null, lastT: e.time, lastO: e.origin };
      clouds.push(c);
    }
    c.lastT = e.time;
    c.lastO = e.origin;
    if (e.time - c.start <= SMOKE_ANCHOR_SPAN || c.anchors.length === 0) {
      const ox = Number(d.fparam1 ?? 0) || 0, oy = Number(d.fparam2 ?? 0) || 0;
      c.anchors.push({ t: e.time, o: [e.origin[0] + ox, e.origin[1] + oy, e.origin[2]] });
    }
  }
  return clouds.map(({ start, anchors }) => ({ start, anchors, grounded: null }));
}

/** The clouds of one demo with the ground under them worked out once per map. */
export class SmokeIndex {
  readonly clouds: SmokeCloud[];
  private groundedFor: Tracer | null = null;

  constructor(tl: Pick<DemoTimeline, 'effects'>) {
    this.clouds = smokeClouds(tl);
  }

  /** Centres of the clouds that are dense at time t (where each grenade went off). */
  centresAt(t: number, map: Tracer | null): Vec3[] {
    const active = this.clouds.filter((s) => t >= s.start + SMOKE_GROWN && t <= s.start + SMOKE_LIFE - SMOKE_THIN);
    if (!active.length) return [];
    if (map && this.groundedFor !== map) {
      for (const s of this.clouds) s.grounded = null;
      this.groundedFor = map;
    }
    const out: Vec3[] = [];
    for (const s of active) {
      if (map && !s.grounded) {
        // like the renderer: puffs do not start in mid-air
        const g = s.anchors.filter((a) => map.traceLine([a.o[0], a.o[1], a.o[2] + 8], [a.o[0], a.o[1], a.o[2] - 48]).fraction < 1);
        s.grounded = g.length ? g : [s.anchors[s.anchors.length - 1]];
      }
      out.push((s.grounded ?? s.anchors)[0].o);
    }
    return out;
  }

  /** Units of the line a -> b that run through the dense part of a cloud at time t. */
  insideLength(a: Vec3, b: Vec3, t: number, map: Tracer | null): number {
    const centres = this.centresAt(t, map);
    return centres.length ? lengthInside(a, b, centres) : 0;
  }
}

/** Units of the line a -> b inside the dense cylinder of any of the cloud centres. */
export function lengthInside(a: Vec3, b: Vec3, centres: readonly Vec3[]): number {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const n = Math.max(1, Math.ceil(len / STEP));
  let inside = 0;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f, z = a[2] + (b[2] - a[2]) * f;
    for (const c of centres) {
      const dz = z - c[2];
      if (dz < SMOKE_BOTTOM || dz > SMOKE_TOP) continue;
      if ((x - c[0]) ** 2 + (y - c[1]) ** 2 <= SMOKE_RADIUS * SMOKE_RADIUS) { inside++; break; }
    }
  }
  return inside * (len / n);
}
