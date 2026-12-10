// Non-player entities of the snapshot: studio models (dropped weapons, grenades in flight, the
// planted bomb), brush models "*N" (doors, breakables, func_wall) and sprites.
import * as THREE from 'three';
import type { EntityState } from '../contract/types.ts';
import type { MapModel } from '../contract/modules.ts';
import type { StudioCache } from './studio/cache.ts';
import { StudioInstance } from './studio/gpu.ts';
import { entityBones } from './studio/animate.ts';
import { entityTransform } from './studio/bones.ts';
import type { ModelLighting, StudioLight } from './light.ts';
import { newStudioLight } from './light.ts';
import type { EffectsRenderer } from './effects.ts';

const EF_NODRAW = 128;
const _m = new Float32Array(12);

interface EntSlot {
  path: string;
  studio: StudioInstance | null;
  brush: THREE.Object3D | null;
  brushKey: string;
}

export class EntityRenderer {
  private cache: StudioCache;
  private scene: THREE.Object3D;
  private ents = new Map<number, EntSlot>();
  private map: MapModel | null = null;
  private light: StudioLight = newStudioLight();
  /** Planted bomb position this frame (for the blinking light), null if none. */
  bomb: [number, number, number] | null = null;

  constructor(cache: StudioCache, scene: THREE.Object3D) {
    this.cache = cache;
    this.scene = scene;
  }

  setMap(map: MapModel | null): void {
    if (map === this.map) return;
    for (const e of this.ents.values()) this.dropBrush(e);
    this.map = map;
  }

  private dropBrush(e: EntSlot): void {
    if (e.brush) {
      e.brush.removeFromParent();
      e.brush = null;
      e.brushKey = '';
    }
  }

  update(entities: EntityState[], time: number, lighting: ModelLighting, effects: EffectsRenderer): void {
    const seen = new Set<number>();
    this.bomb = null;
    for (const e of entities) {
      if (!e.model || e.kind === 'none' || (e.effects & EF_NODRAW)) continue;
      seen.add(e.index);
      let slot = this.ents.get(e.index);
      if (!slot) {
        slot = { path: '', studio: null, brush: null, brushKey: '' };
        this.ents.set(e.index, slot);
      }
      if (slot.path !== e.model) {
        slot.studio?.dispose();
        slot.studio = null;
        this.dropBrush(slot);
        slot.path = e.model;
      }
      if (e.kind === 'studio' || e.model.toLowerCase().endsWith('.mdl')) {
        const gpu = this.cache.get(e.model);
        if (!gpu) continue;
        if (!slot.studio) {
          slot.studio = new StudioInstance(gpu, { xray: false });
          this.scene.add(slot.studio.object);
        }
        const inst = slot.studio;
        inst.configure(e.body, e.skin, e.renderMode);
        entityBones(gpu.model, {
          origin: e.origin, angles: e.angles, sequence: e.sequence, frame: e.frame, frameRate: e.frameRate,
          animTime: e.animTime, scale: e.scale,
        }, time, inst.bones);
        lighting.light(e.origin, this.light);
        inst.setLight(this.light.ambient, this.light.shade, this.light.dir, this.light.color);
        inst.setOpacity(e.renderMode === 0 ? 1 : e.renderAmt / 255);
        inst.object.visible = true;
        if (/w_c4\.mdl$/i.test(e.model)) this.bomb = [e.origin[0], e.origin[1], e.origin[2]];
      } else if (e.kind === 'brush' || e.model.startsWith('*')) {
        const n = parseInt(e.model.slice(1), 10);
        if (!this.map || !Number.isFinite(n)) continue;
        if (!slot.brush) {
          slot.brush = this.map.createBrushModel(n);
          if (!slot.brush) continue;
          slot.brush.matrixAutoUpdate = false;
          this.scene.add(slot.brush);
        }
        const key = `${e.renderMode}:${e.renderAmt}:${e.renderColor.join(',')}`;
        if (key !== slot.brushKey) {
          this.map.applyRender(slot.brush, e.renderMode, e.renderAmt, e.renderColor);
          slot.brushKey = key;
        }
        entityTransform(e.origin, e.angles, 1, _m);
        slot.brush.matrix.set(
          _m[0], _m[1], _m[2], _m[3],
          _m[4], _m[5], _m[6], _m[7],
          _m[8], _m[9], _m[10], _m[11],
          0, 0, 0, 1,
        );
        slot.brush.matrixWorldNeedsUpdate = true;
        // A brush with render amount 0 in a transparent mode is invisible.
        slot.brush.visible = !(e.renderMode !== 0 && e.renderAmt === 0);
      } else if (e.kind === 'sprite' || e.model.toLowerCase().endsWith('.spr')) {
        effects.spriteEntity(e, time);
      }
    }
    for (const [k, slot] of this.ents) {
      if (seen.has(k)) continue;
      if (slot.studio) slot.studio.object.visible = false;
      if (slot.brush) slot.brush.visible = false;
    }
  }

  preloadPaths(models: string[]): string[] {
    return models.filter((m) => m.toLowerCase().endsWith('.mdl'));
  }

  clear(): void {
    for (const e of this.ents.values()) {
      e.studio?.dispose();
      this.dropBrush(e);
    }
    this.ents.clear();
  }
}
