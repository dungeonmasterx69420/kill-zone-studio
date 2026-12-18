// Line traces through a map without drawing it: the world, the brush entities (doors, crates,
// glass) and what the entity lump says about them. The 3D map (./index.ts) answers the same
// questions; this one runs in plain Node for the tools and the Trainer's tests. No Three.js.
import type { Vec3 } from '../../contract/types.ts';
import type { BspFile } from '../../formats/bsp.ts';
import type { BulletMap } from '../bulletworld.ts';
import { entityRender, isHiddenBrushClass, NON_SOLID_CLASSES } from './brushclass.ts';
import { WorldTracer } from './trace.ts';

/** A box of the map, for places such as the bomb sites. */
export interface MapBox { mins: Vec3; maxs: Vec3 }

export interface TraceMap extends Required<Omit<BulletMap, 'textureAt'>> {
  /** The bomb sites (func_bomb_target brushes), in the order of the entity lump. */
  bombTargets: MapBox[];
}

export function traceMap(bsp: BspFile): TraceMap {
  const tracer = new WorldTracer(bsp);
  const cls = new Array<string>(bsp.models.length).fill('');
  const ents = new Array<Record<string, string> | null>(bsp.models.length).fill(null);
  const bombTargets: MapBox[] = [];
  for (const e of bsp.entities) {
    const m = /^\*(\d+)$/.exec(e.model ?? '');
    if (!m) continue;
    const i = Number(m[1]);
    if (i <= 0 || i >= cls.length) continue;
    cls[i] = e.classname ?? '';
    ents[i] = e;
    if (cls[i] === 'func_bomb_target') bombTargets.push({ mins: [...bsp.models[i].mins], maxs: [...bsp.models[i].maxs] });
  }
  return {
    traceLine: (a, b) => tracer.trace(a, b),
    traceModel: (model, a, b) => {
      const head = tracer.modelHead(model);
      if (head < 0) return { fraction: 1, endPos: [b[0], b[1], b[2]], normal: null };
      return tracer.trace(a, b, head);
    },
    brushInfo: (index) => {
      if (!Number.isInteger(index) || index <= 0 || index >= cls.length) return null;
      const c = cls[index];
      const ent = ents[index];
      return { classname: c, solid: !isHiddenBrushClass(c) && !NON_SOLID_CLASSES.has(c), renderMode: ent ? entityRender(ent).mode : 0 };
    },
    pointContents: (p) => tracer.pointContents(p),
    bombTargets,
  };
}
