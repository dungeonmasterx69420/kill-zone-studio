// Studio bone setup, following the engine's StudioModelRenderer step by step:
// StudioEstimateFrame, StudioCalcBoneAdj, StudioCalcRotations (with CalcBoneQuaternion /
// CalcBonePosition on pre-decoded animation), StudioSlerpBones, the CS 1.6 3x3 aim blend,
// the player gait copy below "Bip01 Spine", StudioSetUpTransform and StudioMergeBones.
//
// Matrices are 3x4 row-major float arrays (12 floats, like the engine's float[3][4]):
// [r0c0 r0c1 r0c2 r0c3  r1c0 .. r1c3  r2c0 .. r2c3], column 3 = translation.
// Pure math, no Three.js.
import {
  STUDIO_LOOPING, STUDIO_TYPES, STUDIO_X, STUDIO_XR, STUDIO_Y, STUDIO_YR, STUDIO_Z, STUDIO_ZR,
} from '../../formats/mdl.ts';
import type { MdlSequence, StudioModel } from '../../formats/mdl.ts';

export const MAX_STUDIO_BONES = 128;

/** Scratch pose: per bone position (3) and quaternion (4, x y z w). */
export interface Pose { pos: Float32Array; q: Float32Array }

export function newPose(): Pose {
  return { pos: new Float32Array(MAX_STUDIO_BONES * 3), q: new Float32Array(MAX_STUDIO_BONES * 4) };
}

/**
 * Frame (float) of a sequence at `time`, like StudioEstimateFrame: entity frame is 0..255 over the
 * sequence, then advanced by (time - animTime) * frameRate * fps; looping sequences wrap,
 * others clamp just before the last frame.
 */
export function estimateFrame(seq: MdlSequence, frame255: number, animTime: number, frameRate: number, time: number): number {
  const n = seq.numFrames;
  let f = n <= 1 ? 0 : (frame255 * (n - 1)) / 256;
  if (time >= animTime) f += (time - animTime) * frameRate * seq.fps;
  return wrapFrame(seq, f);
}

/** Loop or clamp a frame number by the sequence flags. */
export function wrapFrame(seq: MdlSequence, f: number): number {
  const n = seq.numFrames;
  if (seq.flags & STUDIO_LOOPING) {
    if (n > 1) f -= Math.trunc(f / (n - 1)) * (n - 1);
    if (f < 0) f += n - 1;
  } else {
    if (f >= n - 1.001) f = n - 1.001;
    if (f < 0) f = 0;
  }
  return f;
}

/** Bone controller adjustments (StudioCalcBoneAdj without interpolation): radians for rotations, units for moves. */
export function calcBoneAdj(model: StudioModel, controllers: ArrayLike<number>, mouth: number, out: Float32Array): Float32Array {
  const ctls = model.controllers;
  for (let j = 0; j < ctls.length; j++) {
    const c = ctls[j];
    let value: number;
    if (c.index <= 3) {
      const raw = controllers[c.index] ?? 0;
      value = Math.max(0, Math.min(1, raw / 255));
      value = (1 - value) * c.start + value * c.end;
    } else {
      value = Math.min(1, mouth / 64);
      value = (1 - value) * c.start + value * c.end;
    }
    switch (c.type & STUDIO_TYPES) {
      case STUDIO_XR: case STUDIO_YR: case STUDIO_ZR:
        out[j] = value * (Math.PI / 180);
        break;
      case STUDIO_X: case STUDIO_Y: case STUDIO_Z:
        out[j] = value;
        break;
      default:
        out[j] = 0;
    }
  }
  return out;
}

/** AngleQuaternion with radians (studio order: angles[0] = x roll, [1] = y pitch, [2] = z yaw). */
function angleQuaternion(ax: number, ay: number, az: number, q: Float32Array, o: number): void {
  const sy = Math.sin(az * 0.5), cy = Math.cos(az * 0.5);
  const sp = Math.sin(ay * 0.5), cp = Math.cos(ay * 0.5);
  const sr = Math.sin(ax * 0.5), cr = Math.cos(ax * 0.5);
  q[o] = sr * cp * cy - cr * sp * sy;
  q[o + 1] = cr * sp * cy + sr * cp * sy;
  q[o + 2] = cr * cp * sy - sr * sp * cy;
  q[o + 3] = cr * cp * cy + sr * sp * sy;
}

const _q1 = new Float32Array(4), _q2 = new Float32Array(4);

/** QuaternionSlerp of the engine (shortest way), result into out[o..o+3]. */
function quatSlerp(p: Float32Array, po: number, q: Float32Array, qo: number, t: number, out: Float32Array, oo: number): void {
  let a = 0, b = 0;
  for (let i = 0; i < 4; i++) {
    a += (p[po + i] - q[qo + i]) ** 2;
    b += (p[po + i] + q[qo + i]) ** 2;
  }
  const q0 = _q2;
  for (let i = 0; i < 4; i++) q0[i] = a > b ? -q[qo + i] : q[qo + i];
  const cosom = p[po] * q0[0] + p[po + 1] * q0[1] + p[po + 2] * q0[2] + p[po + 3] * q0[3];
  const r = _q1;
  if (1 + cosom > 0.000001) {
    let sclp: number, sclq: number;
    if (1 - cosom > 0.000001) {
      const omega = Math.acos(cosom);
      const sinom = Math.sin(omega);
      sclp = Math.sin((1 - t) * omega) / sinom;
      sclq = Math.sin(t * omega) / sinom;
    } else {
      sclp = 1 - t;
      sclq = t;
    }
    for (let i = 0; i < 4; i++) r[i] = sclp * p[po + i] + sclq * q0[i];
  } else {
    r[0] = -q0[1]; r[1] = q0[0]; r[2] = -q0[3]; r[3] = q0[2];
    const sclp = Math.sin((1 - t) * 0.5 * Math.PI);
    const sclq = Math.sin(t * 0.5 * Math.PI);
    for (let i = 0; i < 3; i++) r[i] = sclp * p[po + i] + sclq * r[i];
  }
  for (let i = 0; i < 4; i++) out[oo + i] = r[i];
}

const _qa = new Float32Array(4), _qb = new Float32Array(4);

/**
 * StudioCalcRotations: local position + quaternion of every bone for one sequence blend at frame f.
 * Returns false when the animation data is missing (pose left untouched).
 */
export function calcRotations(model: StudioModel, seqIndex: number, blend: number, f: number, adj: Float32Array | null, pose: Pose): boolean {
  const seq = model.sequences[seqIndex];
  if (!seq) return false;
  const anim = model.anim(seqIndex, blend);
  if (!anim) return false;
  const n = anim.numFrames;
  if (f > n - 1) f = 0;
  else if (f < 0) f = 0;
  const frame = Math.floor(f);
  const s = f - frame;
  const f2 = Math.min(frame + 1, n - 1);
  const nb = anim.numBones;
  const d = anim.data;
  const { pos, q } = pose;
  const bones = model.bones;
  for (let b = 0; b < nb; b++) {
    const o1 = (frame * nb + b) * 6, o2 = (f2 * nb + b) * 6;
    const ctl = bones[b].controller;
    // rotation
    let ax1 = d[o1 + 3], ay1 = d[o1 + 4], az1 = d[o1 + 5];
    let ax2 = d[o2 + 3], ay2 = d[o2 + 4], az2 = d[o2 + 5];
    if (adj) {
      if (ctl[3] !== -1) { ax1 += adj[ctl[3]]; ax2 += adj[ctl[3]]; }
      if (ctl[4] !== -1) { ay1 += adj[ctl[4]]; ay2 += adj[ctl[4]]; }
      if (ctl[5] !== -1) { az1 += adj[ctl[5]]; az2 += adj[ctl[5]]; }
    }
    if (ax1 !== ax2 || ay1 !== ay2 || az1 !== az2) {
      angleQuaternion(ax1, ay1, az1, _qa, 0);
      angleQuaternion(ax2, ay2, az2, _qb, 0);
      quatSlerp(_qa, 0, _qb, 0, s, q, b * 4);
    } else {
      angleQuaternion(ax1, ay1, az1, q, b * 4);
    }
    // position
    for (let c = 0; c < 3; c++) {
      let v = d[o1 + c] * (1 - s) + d[o2 + c] * s;
      if (adj && ctl[c] !== -1) v += adj[ctl[c]];
      pos[b * 3 + c] = v;
    }
  }
  if (seq.motionType & STUDIO_X) pos[seq.motionBone * 3] = 0;
  if (seq.motionType & STUDIO_Y) pos[seq.motionBone * 3 + 1] = 0;
  if (seq.motionType & STUDIO_Z) pos[seq.motionBone * 3 + 2] = 0;
  return true;
}

/** StudioSlerpBones: blend pose b into pose a by s (0 = a, 1 = b), for bones [0, nb). */
export function slerpBones(a: Pose, b: Pose, s: number, nb: number): void {
  s = Math.max(0, Math.min(1, s));
  const s1 = 1 - s;
  for (let i = 0; i < nb; i++) {
    quatSlerp(a.q, i * 4, b.q, i * 4, s, a.q, i * 4);
    a.pos[i * 3] = a.pos[i * 3] * s1 + b.pos[i * 3] * s;
    a.pos[i * 3 + 1] = a.pos[i * 3 + 1] * s1 + b.pos[i * 3 + 1] * s;
    a.pos[i * 3 + 2] = a.pos[i * 3 + 2] * s1 + b.pos[i * 3 + 2] * s;
  }
}

/** Copy bone i of pose src into pose dst. */
export function copyBone(dst: Pose, src: Pose, i: number): void {
  dst.pos[i * 3] = src.pos[i * 3]; dst.pos[i * 3 + 1] = src.pos[i * 3 + 1]; dst.pos[i * 3 + 2] = src.pos[i * 3 + 2];
  dst.q[i * 4] = src.q[i * 4]; dst.q[i * 4 + 1] = src.q[i * 4 + 1]; dst.q[i * 4 + 2] = src.q[i * 4 + 2]; dst.q[i * 4 + 3] = src.q[i * 4 + 3];
}

const scratch = [newPose(), newPose(), newPose()];

/**
 * Pose of a sequence with its blends:
 *  - 1 blend: plain;
 *  - 2 blends: blending[0] / 255 between the two (StudioSetupBones);
 *  - 9 blends (CS 1.6 player aim grid, 3 x 3): blending[0] = yaw column, blending[1] = pitch row,
 *    bilinear between the four nearest anims like CS's GameStudioModelRenderer;
 *  - 4 blends: the engine's two-axis case.
 */
export function sequencePose(model: StudioModel, seqIndex: number, f: number, blending: ArrayLike<number>, adj: Float32Array | null, out: Pose): boolean {
  const seq = model.sequences[seqIndex];
  if (!seq) return false;
  const nb = model.bones.length;
  const nbl = seq.numBlends;
  if (nbl === 9) {
    let s = blending[0] ?? 127, t = blending[1] ?? 127;
    let i0: number, i1: number, i2: number, i3: number;
    if (s <= 127) {
      s *= 2;
      if (t <= 127) { t *= 2; i0 = 0; i1 = 1; i2 = 3; i3 = 4; }
      else { t = 2 * (t - 127); i0 = 3; i1 = 4; i2 = 6; i3 = 7; }
    } else {
      s = 2 * (s - 127);
      if (t <= 127) { t *= 2; i0 = 1; i1 = 2; i2 = 4; i3 = 5; }
      else { t = 2 * (t - 127); i0 = 4; i1 = 5; i2 = 7; i3 = 8; }
    }
    const [p2, p3, p4] = scratch;
    if (!calcRotations(model, seqIndex, i0, f, adj, out)) return false;
    calcRotations(model, seqIndex, i1, f, adj, p2);
    calcRotations(model, seqIndex, i2, f, adj, p3);
    calcRotations(model, seqIndex, i3, f, adj, p4);
    slerpBones(out, p2, s / 255, nb);
    slerpBones(p3, p4, s / 255, nb);
    slerpBones(out, p3, t / 255, nb);
    return true;
  }
  if (!calcRotations(model, seqIndex, 0, f, adj, out)) return false;
  if (nbl > 1) {
    const [p2, p3, p4] = scratch;
    calcRotations(model, seqIndex, 1, f, adj, p2);
    slerpBones(out, p2, (blending[0] ?? 0) / 255, nb);
    if (nbl === 4) {
      calcRotations(model, seqIndex, 2, f, adj, p3);
      calcRotations(model, seqIndex, 3, f, adj, p4);
      slerpBones(p3, p4, (blending[0] ?? 0) / 255, nb);
      slerpBones(out, p3, (blending[1] ?? 0) / 255, nb);
    }
  }
  return true;
}

const DEG = Math.PI / 180;

/** AngleMatrix (degrees, [pitch, yaw, roll]) with a translation, 3x4 row-major. */
export function angleMatrix(angles: ArrayLike<number>, origin: ArrayLike<number>, out: Float32Array, o = 0): Float32Array {
  const sy = Math.sin(angles[1] * DEG), cy = Math.cos(angles[1] * DEG);
  const sp = Math.sin(angles[0] * DEG), cp = Math.cos(angles[0] * DEG);
  const sr = Math.sin(angles[2] * DEG), cr = Math.cos(angles[2] * DEG);
  out[o] = cp * cy; out[o + 1] = sr * sp * cy + cr * -sy; out[o + 2] = cr * sp * cy + -sr * -sy; out[o + 3] = origin[0];
  out[o + 4] = cp * sy; out[o + 5] = sr * sp * sy + cr * cy; out[o + 6] = cr * sp * sy + -sr * cy; out[o + 7] = origin[1];
  out[o + 8] = -sp; out[o + 9] = sr * cp; out[o + 10] = cr * cp; out[o + 11] = origin[2];
  return out;
}

/** StudioSetUpTransform: entity angles (studio pitch flipped) and origin, optional uniform scale. */
export function entityTransform(origin: ArrayLike<number>, angles: ArrayLike<number>, scale: number, out: Float32Array): Float32Array {
  angleMatrix([-angles[0], angles[1], angles[2]], origin, out);
  if (scale && scale !== 1) {
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 4 + c] *= scale;
  }
  return out;
}

/** a (3x4 at ao) * b (3x4 at bo) -> out at oo (ConcatTransforms). */
export function concat(a: Float32Array, ao: number, b: Float32Array, bo: number, out: Float32Array, oo: number): void {
  for (let r = 0; r < 3; r++) {
    const a0 = a[ao + r * 4], a1 = a[ao + r * 4 + 1], a2 = a[ao + r * 4 + 2], a3 = a[ao + r * 4 + 3];
    out[oo + r * 4] = a0 * b[bo] + a1 * b[bo + 4] + a2 * b[bo + 8];
    out[oo + r * 4 + 1] = a0 * b[bo + 1] + a1 * b[bo + 5] + a2 * b[bo + 9];
    out[oo + r * 4 + 2] = a0 * b[bo + 2] + a1 * b[bo + 6] + a2 * b[bo + 10];
    out[oo + r * 4 + 3] = a0 * b[bo + 3] + a1 * b[bo + 7] + a2 * b[bo + 11] + a3;
  }
}

const _bm = new Float32Array(12);

/** QuaternionMatrix + position into a 3x4 bone matrix. */
function quatMatrix(q: Float32Array, qo: number, pos: Float32Array, po: number, out: Float32Array): void {
  const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
  out[0] = 1 - 2 * y * y - 2 * z * z; out[1] = 2 * x * y - 2 * w * z; out[2] = 2 * x * z + 2 * w * y; out[3] = pos[po];
  out[4] = 2 * x * y + 2 * w * z; out[5] = 1 - 2 * x * x - 2 * z * z; out[6] = 2 * y * z - 2 * w * x; out[7] = pos[po + 1];
  out[8] = 2 * x * z - 2 * w * y; out[9] = 2 * y * z + 2 * w * x; out[10] = 1 - 2 * x * x - 2 * y * y; out[11] = pos[po + 2];
}

/** World bone matrices (nb * 12 floats) from a local pose and the entity transform. */
export function buildBoneMatrices(model: StudioModel, pose: Pose, root: Float32Array, out: Float32Array): void {
  const bones = model.bones;
  for (let i = 0; i < bones.length; i++) {
    quatMatrix(pose.q, i * 4, pose.pos, i * 3, _bm);
    const p = bones[i].parent;
    if (p < 0) concat(root, 0, _bm, 0, out, i * 12);
    else concat(out, p * 12, _bm, 0, out, i * 12);
  }
}

/**
 * StudioMergeBones: bones of `model` named like a bone of the parent take the parent's world matrix;
 * the others are built from the model's own pose.
 */
export function mergeBoneMatrices(model: StudioModel, pose: Pose, root: Float32Array, parent: StudioModel, parentMats: Float32Array, out: Float32Array): void {
  const bones = model.bones;
  for (let i = 0; i < bones.length; i++) {
    const pi = parent.boneByName.get(bones[i].name.toLowerCase());
    if (pi !== undefined) {
      for (let k = 0; k < 12; k++) out[i * 12 + k] = parentMats[pi * 12 + k];
      continue;
    }
    quatMatrix(pose.q, i * 4, pose.pos, i * 3, _bm);
    const p = bones[i].parent;
    if (p < 0) concat(root, 0, _bm, 0, out, i * 12);
    else concat(out, p * 12, _bm, 0, out, i * 12);
  }
}

/** World position of an attachment (bone matrix * attachment origin). */
export function attachmentPosition(model: StudioModel, mats: Float32Array, index: number): [number, number, number] | null {
  const a = model.attachments[index];
  if (!a || a.bone < 0 || a.bone >= model.bones.length) return null;
  const o = a.bone * 12;
  const [x, y, z] = a.org;
  return [
    mats[o] * x + mats[o + 1] * y + mats[o + 2] * z + mats[o + 3],
    mats[o + 4] * x + mats[o + 5] * y + mats[o + 6] * z + mats[o + 7],
    mats[o + 8] * x + mats[o + 9] * y + mats[o + 10] * z + mats[o + 11],
  ];
}
