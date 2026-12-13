// GPU side of studio models: one shared geometry per submodel and one texture per studio texture
// (StudioGpuModel), and StudioInstance = one drawn entity with its own bone matrices, light and
// materials, re-using the shared geometry.
import * as THREE from 'three';
import { STUDIO_NF_NOMIPS, textureRgba } from '../../formats/mdl.ts';
import type { StudioModel } from '../../formats/mdl.ts';
import { MAX_STUDIO_BONES } from './bones.ts';
import { createStudioMaterial, newInstanceUniforms, setXrayStencil, xrayDepthMaterial } from './shader.ts';
import type { InstanceUniforms } from './shader.ts';

export class StudioGpuModel {
  readonly model: StudioModel;
  readonly path: string;
  /** [bodypart][submodel] geometry, null for empty submodels. Groups = meshes (materialIndex = mesh index). */
  readonly geometries: (THREE.BufferGeometry | null)[][];
  private textures: (THREE.DataTexture | null)[] = [];

  constructor(path: string, model: StudioModel) {
    this.path = path;
    this.model = model;
    this.geometries = model.bodyParts.map((bp) => bp.models.map((sm) => buildGeometry(sm)));
  }

  texture(index: number): THREE.DataTexture | null {
    if (index < 0 || index >= this.model.textures.length) return null;
    let t = this.textures[index];
    if (t === undefined) {
      const src = this.model.textures[index];
      // Raw palette colours: the shader applies texgamma (colorUniforms), so it follows the map's settings.
      const rgba = textureRgba(src);
      t = new THREE.DataTexture(rgba, src.width, src.height, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.magFilter = THREE.LinearFilter;
      if (src.flags & STUDIO_NF_NOMIPS) {
        t.minFilter = THREE.LinearFilter;
        t.generateMipmaps = false;
      } else {
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.generateMipmaps = true;
      }
      t.anisotropy = 4;
      t.colorSpace = THREE.NoColorSpace;
      t.needsUpdate = true;
      t.name = src.name;
      this.textures[index] = t;
    }
    return t;
  }

  dispose(): void {
    for (const row of this.geometries) for (const g of row) g?.dispose();
    for (const t of this.textures) t?.dispose();
  }
}

function buildGeometry(sm: StudioModel['bodyParts'][number]['models'][number]): THREE.BufferGeometry | null {
  let tris = 0;
  for (const m of sm.meshes) tris += m.numTris;
  if (tris === 0) return null;
  const n = tris * 3;
  const pos = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  const st = new Float32Array(n * 2);
  const bi = new Float32Array(n * 2);
  const g = new THREE.BufferGeometry();
  let k = 0;
  for (let mi = 0; mi < sm.meshes.length; mi++) {
    const mesh = sm.meshes[mi];
    const start = k;
    const t = mesh.tris;
    for (let i = 0; i < mesh.numTris * 3; i++, k++) {
      const v = t[i * 4], nn = t[i * 4 + 1];
      pos[k * 3] = sm.vertices[v * 3]; pos[k * 3 + 1] = sm.vertices[v * 3 + 1]; pos[k * 3 + 2] = sm.vertices[v * 3 + 2];
      nrm[k * 3] = sm.normals[nn * 3]; nrm[k * 3 + 1] = sm.normals[nn * 3 + 1]; nrm[k * 3 + 2] = sm.normals[nn * 3 + 2];
      st[k * 2] = t[i * 4 + 2]; st[k * 2 + 1] = t[i * 4 + 3];
      bi[k * 2] = sm.vertBones[v] ?? 0; bi[k * 2 + 1] = sm.normBones[nn] ?? 0;
    }
    g.addGroup(start, k - start, mi);
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('st', new THREE.BufferAttribute(st, 2));
  g.setAttribute('boneIndex', new THREE.BufferAttribute(bi, 2));
  // Bone-space positions mean nothing to Three's culling: instances are culled by the viewer.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  return g;
}

export interface InstanceOptions {
  /** Make x-ray meshes (players and their weapons): stencil marker, depth and colour, per body part. */
  xray: boolean;
  /** The bone matrices are mirrored (right-handed view model): the triangle winding flips. */
  mirrored?: boolean;
}

/**
 * One drawn studio entity. `object` goes into the main scene, `xrayObject` into the x-ray scene.
 * Call setPose() with world bone matrices, then setLight(); body/skin/render mode can change any time.
 */
export class StudioInstance {
  readonly gpu: StudioGpuModel;
  readonly object = new THREE.Group();
  readonly xrayObject = new THREE.Group();
  readonly uniforms: InstanceUniforms = newInstanceUniforms();
  /** World bone matrices, 12 floats per bone (shared with the shader uniform). */
  readonly bones: Float32Array;
  private opts: InstanceOptions;
  private meshes: THREE.Mesh[] = [];
  private xrayMeshes: THREE.Mesh[] = [];
  private materials = new Map<string, THREE.ShaderMaterial>();
  private xrayColor: THREE.ShaderMaterial | null = null;
  private xrayDepth: THREE.ShaderMaterial | null = null;
  private xrayMark: THREE.ShaderMaterial | null = null;
  private body = -1;
  private skin = -1;
  private renderMode = -1;

  constructor(gpu: StudioGpuModel, opts: InstanceOptions) {
    this.gpu = gpu;
    this.opts = opts;
    this.bones = this.uniforms.boneRows.value;
    this.object.matrixAutoUpdate = false;
    this.xrayObject.matrixAutoUpdate = false;
    const parts = gpu.model.bodyParts.length;
    for (let i = 0; i < parts; i++) {
      const m = new THREE.Mesh(new THREE.BufferGeometry(), []);
      m.matrixAutoUpdate = false;
      m.frustumCulled = false;
      this.meshes.push(m);
      this.object.add(m);
      if (opts.xray) {
        // Marker first (before the viewer's depth reset), then depth prepass, then colour.
        for (let k = 0; k < 3; k++) {
          const x = new THREE.Mesh(new THREE.BufferGeometry(), []);
          x.matrixAutoUpdate = false;
          x.frustumCulled = false;
          if (k === 0) x.renderOrder = -2000;
          this.xrayMeshes.push(x);
          this.xrayObject.add(x);
        }
      }
    }
    this.configure(0, 0, 0);
  }

  get model(): StudioModel { return this.gpu.model; }

  /** Select submodels (body), skin family and entity render mode. Cheap when nothing changes. */
  configure(body: number, skin: number, renderMode: number): void {
    const rm = renderMode === 5 ? 5 : renderMode === 1 || renderMode === 2 ? 2 : 0;
    if (body === this.body && skin === this.skin && rm === this.renderMode) return;
    this.body = body;
    this.skin = skin;
    this.renderMode = rm;
    const model = this.gpu.model;
    const fam = model.skinFamilies[skin > 0 && skin < model.skinFamilies.length ? skin : 0];
    for (let p = 0; p < model.bodyParts.length; p++) {
      const bp = model.bodyParts[p];
      const index = Math.floor(body / bp.base) % Math.max(1, bp.models.length);
      const geo = this.gpu.geometries[p][index] ?? null;
      const mesh = this.meshes[p];
      if (!geo) {
        mesh.visible = false;
        if (this.opts.xray) for (let k = 0; k < 3; k++) this.xrayMeshes[p * 3 + k].visible = false;
        continue;
      }
      mesh.visible = true;
      mesh.geometry = geo;
      const sm = bp.models[index];
      mesh.material = sm.meshes.map((m) => this.material(fam ? fam[m.skinRef] ?? m.skinRef : m.skinRef, rm));
      if (this.opts.xray) {
        const mats = this.xrayMaterials();
        for (let k = 0; k < 3; k++) {
          const x = this.xrayMeshes[p * 3 + k];
          x.visible = true;
          x.geometry = geo;
          x.material = mats[k];
        }
      }
    }
  }

  private material(texIndex: number, renderMode: number): THREE.ShaderMaterial {
    const key = `${texIndex}:${renderMode}`;
    let m = this.materials.get(key);
    if (!m) {
      const t = this.gpu.model.textures[texIndex];
      m = createStudioMaterial({
        pass: 'normal',
        texture: this.gpu.texture(texIndex),
        texWidth: t?.width ?? 1,
        texHeight: t?.height ?? 1,
        flags: t?.flags ?? 0,
        renderMode,
        uniforms: this.uniforms,
        mirrored: this.opts.mirrored,
      });
      if (this.opts.mirrored) m.side = THREE.FrontSide;
      this.materials.set(key, m);
    }
    return m;
  }

  private xrayMaterials(): [THREE.ShaderMaterial, THREE.ShaderMaterial, THREE.ShaderMaterial] {
    if (!this.xrayColor || !this.xrayDepth || !this.xrayMark) {
      const base = { texture: null, texWidth: 1, texHeight: 1, flags: 0, renderMode: 0, uniforms: this.uniforms };
      this.xrayColor = createStudioMaterial({ pass: 'xray', ...base });
      this.xrayMark = createStudioMaterial({ pass: 'mark', ...base });
      this.xrayDepth = xrayDepthMaterial(this.xrayColor);
      setXrayStencil(this.xrayColor);
      setXrayStencil(this.xrayDepth);
    }
    return [this.xrayMark, this.xrayDepth, this.xrayColor];
  }

  /** Set the x-ray colour (0..1 rgb). */
  setXrayColor(r: number, g: number, b: number): void {
    this.uniforms.xrayColor.value.set(r, g, b);
  }

  /** Light from StudioDynamicLight: ambient and shade in 0..255, light direction (travel direction), colour hue. */
  setLight(ambient: number, shade: number, dir: ArrayLike<number>, color: ArrayLike<number>): void {
    this.uniforms.ambient.value = ambient;
    this.uniforms.shade.value = shade;
    this.uniforms.lightVec.value.set(dir[0], dir[1], dir[2]);
    this.uniforms.lightColor.value.set(color[0], color[1], color[2]);
  }

  setOpacity(a: number): void {
    this.uniforms.opacity.value = a;
  }

  /** Number of bones the instance can hold. */
  static readonly maxBones = MAX_STUDIO_BONES;

  dispose(): void {
    for (const m of this.materials.values()) m.dispose();
    this.xrayColor?.dispose();
    this.xrayDepth?.dispose();
    this.xrayMark?.dispose();
    this.object.removeFromParent();
    this.xrayObject.removeFromParent();
  }
}
