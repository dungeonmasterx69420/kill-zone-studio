// Studio model lighting from the map, after the engine's StudioDynamicLight:
//  - sky light: when a trace from the model along the sun direction reaches the sky, the light is
//    the sky colour (sv_skycolor) coming along the sun vector. Both come from the demo's
//    svc_newmovevars, which is what the server's light_environment really set; the map's own keys
//    are only the fallback (they can disagree: de_tuscan's sun is flat in the game);
//  - otherwise (no sky colour, or the trace ends on a wall) the lightmap colour of the floor below
//    (MapModel.lightAt), coming from above, tilted towards the brighter side by a 4-sample gradient
//    of the raw light;
//  - dynamic lights add radius minus distance each and pull the direction their way;
//  - shade = 0.9 * the length of the summed light vector, ambient = the total minus that (capped
//    at 128, sum at 255).
import type { MapModel } from '../contract/modules.ts';
import type { Vec3 } from '../contract/types.ts';
import { lightCurveInverse } from './lighting.ts';
import { addDlightsToModel } from './dlights.ts';
import type { DLight } from './dlights.ts';

export interface StudioLight {
  ambient: number;          // 0..255
  shade: number;            // 0..255
  dir: Vec3;                // direction the light travels (unit)
  color: Vec3;              // hue in raw light units, strongest channel = 1
}

interface SkyLight { color: Vec3; vec: Vec3 }

/** sv_skycolor / sv_skyvec the way the game's light_environment entity sets them. */
export function skyLightFromEntities(entities: Record<string, string>[]): SkyLight | null {
  const e = entities.find((x) => x.classname === 'light_environment');
  if (!e) return null;
  const parts = (e._light ?? '255 255 255 200').trim().split(/\s+/).map(Number);
  let [r, g, b] = parts.length >= 3 ? parts : [parts[0], parts[0], parts[0]];
  if (parts.length >= 4) {
    const v = parts[3] / 255;
    r *= v; g *= v; b *= v;
  }
  // "simulate qrad direct, ambient, and gamma adjustments, as well as engine scaling"
  // Not capped at 255: the game keeps what comes out (370 for a full red) and only then takes the
  // hue from it, so a warm sun stays warm on the models. Capping first turned de_mirage's sun
  // (255 152 117) nearly white; the game's own picture shows the arm at the uncapped hue.
  const conv = (c: number) => Math.max(0, Math.pow(Math.max(0, c) / 114, 0.6) * 264);
  const angles = (e.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
  let pitch = angles[0] || 0;
  let yaw = angles[1] || 0;
  if (e.angle !== undefined) yaw = Number(e.angle) || 0;
  if (e.pitch !== undefined) pitch = Number(e.pitch) || 0;
  // UTIL_MakeAimVectors flips the pitch: forward.z = sin(pitch) for qrad's negative-down pitch.
  const p = (-pitch * Math.PI) / 180, y = (yaw * Math.PI) / 180;
  const vec: Vec3 = [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), -Math.sin(p)];
  return { color: [conv(r), conv(g), conv(b)], vec };
}

export class ModelLighting {
  private map: MapModel | null;
  private sky: SkyLight | null;
  private skyTopZ: number;
  /** This frame's dynamic lights (explosions): they light the models near them too. */
  dlights: DLight[] = [];

  constructor(map: MapModel | null, sky?: SkyLight | null) {
    this.map = map;
    this.sky = sky ?? (map ? skyLightFromEntities(map.entities) : null);
    this.skyTopZ = map ? map.bounds.max[2] : 0;
  }

  /** The sun the demo's server sent (svc_newmovevars); null keeps the map's own. */
  useDemoSky(sky: SkyLight | null | undefined): void {
    if (!sky) return;
    const l = Math.hypot(sky.vec[0], sky.vec[1], sky.vec[2]);
    this.sky = { color: [sky.color[0], sky.color[1], sky.color[2]], vec: l > 0 ? [sky.vec[0] / l, sky.vec[1] / l, sky.vec[2] / l] : [0, 0, -1] };
  }

  /** Whether a world trace from `start` along `end` ends on the sky. */
  private hitsSky(start: Vec3, end: Vec3): boolean {
    const map = this.map;
    if (!map) return false;
    const tr = map.traceLine(start, end) as ReturnType<MapModel['traceLine']> & { sky?: boolean; contents?: number; texture?: string };
    if (tr.fraction >= 1) return true;
    if (typeof tr.sky === 'boolean') return tr.sky;
    // Module B's map also answers point contents: look just past the impact point.
    const pc = (map as MapModel & { pointContents?: (p: Vec3) => number }).pointContents;
    if (typeof pc === 'function') {
      const dx = end[0] - start[0], dy = end[1] - start[1], dz = end[2] - start[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      const p: Vec3 = [tr.endPos[0] + (dx / l) * 2, tr.endPos[1] + (dy / l) * 2, tr.endPos[2] + (dz / l) * 2];
      return pc.call(map, p) === -6;
    }
    if (typeof tr.texture === 'string') return tr.texture.toLowerCase() === 'sky';
    if (typeof tr.contents === 'number') return tr.contents === -6;
    // No surface information: a hit on a downward facing plane near the top of the map is the sky ceiling.
    return tr.normal !== null && tr.normal[2] < -0.7 && tr.endPos[2] > this.skyTopZ - 256;
  }

  light(origin: Vec3, out: StudioLight): StudioLight {
    const map = this.map;
    if (!map) {
      // No world: a plain light from above and in front, like an outdoor area.
      out.ambient = 60; out.shade = 160;
      out.dir = normalize([-0.4, 0.3, -0.85]);
      out.color = [1, 1, 1];
      return out;
    }
    // `light` is in the engine's raw light units (0..255) that R_StudioLighting works in.
    let dir: Vec3 = [0, 0, -1];
    let light: Vec3 = [0, 0, 0];
    const src: Vec3 = [origin[0], origin[1], origin[2] + 8];
    if (this.sky && this.sky.color[0] + this.sky.color[1] + this.sky.color[2] !== 0) {
      const v = this.sky.vec;
      const end: Vec3 = [origin[0] - v[0] * 8192, origin[1] - v[1] * 8192, origin[2] - v[2] * 8192];
      if (this.hitsSky(src, end)) {
        dir = [v[0], v[1], v[2]];
        light = [this.sky.color[0], this.sky.color[1], this.sky.color[2]];
      }
    }
    if (light[0] + light[1] + light[2] <= 0) {
      // lightAt gives the floor's light as the walls draw it (after the light curve): undo the curve.
      const raw = (p: Vec3): Vec3 => {
        if (map.lightRawAt) return map.lightRawAt(p);
        const l = map.lightAt(p);
        return [lightCurveInverse(l[0]) * 255, lightCurveInverse(l[1]) * 255, lightCurveInverse(l[2]) * 255];
      };
      light = raw(src);
      // Gradient of the raw floor light around the point gives a sideways tilt.
      const g = (dx: number, dy: number) => {
        const c = raw([src[0] + dx, src[1] + dy, src[2]]);
        return (c[0] + c[1] + c[2]) / 768;
      };
      const g0 = g(-16, -16), g1 = g(16, -16), g2 = g(16, 16), g3 = g(-16, 16);
      dir = normalize([g0 - g1 - g2 + g3, g1 + g0 - g2 - g3, -1]);
    }
    // StudioDynamicLight: the light as a vector (direction times strength) plus each dlight's pull;
    // the total counts every dlight's full amount, the shade only the length of the sum.
    let total = Math.max(light[0], light[1], light[2]);
    if (total === 0) total = 1;
    const vec: Vec3 = [dir[0] * total, dir[1] * total, dir[2] * total];
    if (this.dlights.length) {
      const add = addDlightsToModel(this.dlights, origin, light, vec);
      total += add;
      if (add > 0) dir = normalize(vec);
    }
    // The engine's normalised lightcolor: raw light / strongest channel (a yellow sun stays as yellow
    // on models as in the game; checked on a real CS 1.6 frame (1280x960)).
    const top = Math.max(light[0], light[1], light[2]);
    const hue: Vec3 = top > 0 ? [light[0] / top, light[1] / top, light[2] / top] : [1, 1, 1];
    let shade = Math.hypot(vec[0], vec[1], vec[2]) * 0.9;
    let ambient = total - shade;
    if (ambient > 128) ambient = 128;
    if (ambient + shade > 255) shade = 255 - ambient;
    out.ambient = ambient;
    out.shade = shade;
    out.dir = dir;
    out.color = hue;
    return out;
  }
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function newStudioLight(): StudioLight {
  return { ambient: 0, shade: 0, dir: [0, 0, -1], color: [1, 1, 1] };
}
