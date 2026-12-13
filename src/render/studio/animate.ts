// Bone setup for the things the viewer draws, as pure functions of the snapshot and time:
// players (CS 1.6 aim blend + gait legs), held weapons (merged onto the player skeleton),
// plain studio entities, corpses and first-person weapons.
import type { StudioModel } from '../../formats/mdl.ts';
import type { PlayerState, Vec3 } from '../../contract/types.ts';
import {
  buildBoneMatrices, calcBoneAdj, calcRotations, copyBone, entityTransform, estimateFrame, mergeBoneMatrices,
  newPose, sequencePose, slerpBones, wrapFrame,
} from './bones.ts';

const pose = newPose();
const gaitPose = newPose();
const oldPose = newPose();
const root = new Float32Array(12);
const adj = new Float32Array(8);

function norm180(a: number): number {
  a %= 360;
  if (a > 180) a -= 360;
  if (a < -180) a += 360;
  return a;
}

/** Index of the first death sequence ("death1"), cached per model. */
const deathStart = new WeakMap<StudioModel, number>();
export function firstDeathSequence(model: StudioModel): number {
  let d = deathStart.get(model);
  if (d === undefined) {
    d = model.findSequence((l) => l === 'death1');
    if (d < 0) d = model.sequences.length;
    deathStart.set(model, d);
  }
  return d;
}

export function isDeathSequence(model: StudioModel, seq: number): boolean {
  return seq >= firstDeathSequence(model) && seq < model.sequences.length;
}

/** Which bones take the gait (legs) animation: CS copies until "Bip01 Spine", resumes at children of "Bip01 Pelvis". */
const gaitMasks = new WeakMap<StudioModel, Uint8Array>();
function gaitMask(model: StudioModel): Uint8Array {
  let m = gaitMasks.get(model);
  if (!m) {
    m = new Uint8Array(model.bones.length);
    let copy = 1;
    for (let i = 0; i < model.bones.length; i++) {
      const b = model.bones[i];
      if (b.name === 'Bip01 Spine') copy = 0;
      else if (b.parent >= 0 && model.bones[b.parent].name === 'Bip01 Pelvis') copy = 1;
      m[i] = copy;
    }
    gaitMasks.set(model, m);
  }
  return m;
}

/** What the game's client adds to a player's state when it draws him (see ../gait.ts). */
export interface PlayerPoseExt {
  /** Legs: the yaw the model is drawn at, the aim blend column and the frame of the leg cycle. */
  gait?: { bodyYaw: number; blendYaw: number; frame: number };
  /** The sequence he was in until a moment ago: `weight` of its last pose is still mixed in. */
  old?: { sequence: number; frame: number; weight: number };
}

/** Seconds the game takes to blend from the old sequence to a new one. */
export const SEQUENCE_BLEND_TIME = 0.2;

export interface PlayerPoseInfo {
  /** Yaw the model is drawn at (legs direction). */
  bodyYaw: number;
  blendYaw: number;
  blendPitch: number;
  gaitFrame: number;
  frame: number;
}

/**
 * Player skeleton. Upper body: PlayerState.sequence at its frame, aim blend from the view angles
 * (yaw column = view yaw relative to the legs, pitch row = view pitch over -45..45, as CS's client
 * computes them). Legs: gait sequence, frame from the distance walked / the sequence's linear
 * movement; legs face the movement direction (or the view when standing), turned around and played
 * backwards when moving backwards. With `ext` the legs come from the game's own running state
 * and the old sequence is blended out, as the game draws it; without, the legs are worked out from
 * the distance walked.
 */
export function playerBones(model: StudioModel, ps: PlayerState, time: number, out: Float32Array, ext?: PlayerPoseExt): PlayerPoseInfo {
  const nseq = model.sequences.length;
  const seqIndex = ps.sequence >= 0 && ps.sequence < nseq ? ps.sequence : 0;
  const seq = model.sequences[seqIndex];
  const f = estimateFrame(seq, ps.frame, ps.animTime, ps.frameRate, time);
  const viewYaw = ps.viewAngles[1];
  const viewPitch = ps.viewAngles[0];
  const death = isDeathSequence(model, seqIndex);
  const swim = seq.label === 'swim' || seq.label === 'treadwater';

  // Pitch blend (CS StudioPlayerBlend): entity pitch * 3 = -view pitch; +45 up -> 0, -45 down -> 255.
  const p3 = -viewPitch;
  const blendPitch = p3 <= -45 ? 255 : p3 >= 45 ? 0 : (255 * (45 - p3)) / 90;

  let bodyYaw = viewYaw;
  let blendYaw = 127;
  let gaitFrame = 0;
  const gaitIndex = ps.gaitSequence > 0 && ps.gaitSequence < nseq ? ps.gaitSequence : 0;
  const useGait = gaitIndex > 0 && !death && !swim;

  if (useGait && ext?.gait) {
    bodyYaw = ext.gait.bodyYaw;
    blendYaw = ext.gait.blendYaw;
    gaitFrame = ext.gait.frame;
  } else if (useGait) {
    const speed = Math.hypot(ps.velocity[0], ps.velocity[1]);
    const moveYaw = speed > 5 ? (Math.atan2(ps.velocity[1], ps.velocity[0]) * 180) / Math.PI : viewYaw;
    let flYaw = norm180(viewYaw - moveYaw);
    let gaitYaw = moveYaw;
    let dir = 1;
    if (flYaw > 120) { gaitYaw -= 180; dir = -1; flYaw -= 180; }
    else if (flYaw < -120) { gaitYaw += 180; dir = -1; flYaw += 180; }
    const by = Math.max(0, Math.min(255, (flYaw / 90) * 128 + 127));
    blendYaw = 255 - by;
    bodyYaw = gaitYaw;
    const gs = model.sequences[gaitIndex];
    const n = Math.max(1, gs.numFrames);
    if (gs.linearMovement[0] > 0) gaitFrame = (dir * ps.distance / gs.linearMovement[0]) * n;
    else gaitFrame = gs.fps * time * (ps.frameRate || 1);
    gaitFrame -= Math.trunc(gaitFrame / n) * n;
    if (gaitFrame < 0) gaitFrame += n;
  }

  calcBoneAdj(model, ps.controller, 0, adj);
  if (!sequencePose(model, seqIndex, f, [blendYaw, blendPitch], adj, pose)) {
    calcRotations(model, 0, 0, 0, adj, pose);
  }
  // blend from the last sequence (StudioSetupBones: the old pose stays as it was and fades out)
  const old = ext?.old;
  if (old && old.weight > 0 && old.sequence >= 0 && old.sequence < nseq
    && sequencePose(model, old.sequence, old.frame, [blendYaw, blendPitch], adj, oldPose)) {
    slerpBones(pose, oldPose, old.weight, model.bones.length);
  }
  if (useGait && calcRotations(model, gaitIndex, 0, gaitFrame, adj, gaitPose)) {
    const mask = gaitMask(model);
    for (let i = 0; i < model.bones.length; i++) if (mask[i]) copyBone(pose, gaitPose, i);
  }
  entityTransform(ps.origin, [0, bodyYaw, 0], 1, root);
  buildBoneMatrices(model, pose, root, out);
  return { bodyYaw, blendYaw, blendPitch, gaitFrame, frame: f };
}

/** Held weapon (p_ model): StudioMergeBones onto the player's world bones. */
export function weaponBones(weapon: StudioModel, ps: PlayerState, time: number, bodyYaw: number, player: StudioModel, playerMats: Float32Array, out: Float32Array): void {
  const nseq = weapon.sequences.length;
  const seqIndex = ps.sequence >= 0 && ps.sequence < nseq ? ps.sequence : 0;
  const seq = weapon.sequences[seqIndex];
  const f = seq ? estimateFrame(seq, ps.frame, ps.animTime, ps.frameRate, time) : 0;
  if (!calcRotations(weapon, seqIndex, 0, f, null, pose)) pose.pos.fill(0);
  entityTransform(ps.origin, [0, bodyYaw, 0], 1, root);
  mergeBoneMatrices(weapon, pose, root, player, playerMats, out);
}

export interface EntityAnimState {
  origin: Vec3;
  angles: Vec3;
  sequence: number;
  frame: number;
  frameRate: number;
  animTime: number;
  scale: number;
  controller?: ArrayLike<number>;
  blending?: ArrayLike<number>;
}

/** Any studio entity (dropped weapons, grenades, the planted bomb): StudioSetupBones with its own sequence. */
export function entityBones(model: StudioModel, e: EntityAnimState, time: number, out: Float32Array): void {
  const nseq = model.sequences.length;
  const seqIndex = e.sequence >= 0 && e.sequence < nseq ? e.sequence : 0;
  const seq = model.sequences[seqIndex];
  const f = seq ? estimateFrame(seq, e.frame, e.animTime, e.frameRate, time) : 0;
  calcBoneAdj(model, e.controller ?? [127, 127, 127, 127], 0, adj);
  if (!sequencePose(model, seqIndex, f, e.blending ?? [0, 0], adj, pose)) pose.pos.fill(0);
  entityTransform(e.origin, e.angles, e.scale, root);
  buildBoneMatrices(model, pose, root, out);
}

/**
 * A model that follows a player (movetype 12 with the player as its aim entity, for example a
 * server's rifle-on-the-back model): the game merges its bones onto the player's, as it does for
 * the weapon in hand, and never draws it at its own origin.
 */
export function followBones(model: StudioModel, e: EntityAnimState, time: number, player: StudioModel, playerMats: Float32Array, out: Float32Array): void {
  const nseq = model.sequences.length;
  const seqIndex = e.sequence >= 0 && e.sequence < nseq ? e.sequence : 0;
  const seq = model.sequences[seqIndex];
  const f = seq ? estimateFrame(seq, e.frame, e.animTime, e.frameRate, time) : 0;
  if (!calcRotations(model, seqIndex, 0, f, null, pose)) pose.pos.fill(0);
  entityTransform(e.origin, e.angles, 1, root);
  mergeBoneMatrices(model, pose, root, player, playerMats, out);
}

/** A corpse: last frame of its death sequence. */
export function corpseBones(model: StudioModel, origin: Vec3, yaw: number, sequence: number, out: Float32Array): void {
  const nseq = model.sequences.length;
  const seqIndex = sequence >= 0 && sequence < nseq ? sequence : Math.min(firstDeathSequence(model), nseq - 1);
  const seq = model.sequences[seqIndex];
  const f = wrapFrame(seq, seq.numFrames);
  if (!calcRotations(model, seqIndex, 0, f, null, pose)) pose.pos.fill(0);
  entityTransform(origin, [0, yaw, 0], 1, root);
  buildBoneMatrices(model, pose, root, out);
}

/**
 * First-person weapon: sequence started at startTime, framerate 1. The view model entity gets
 * angles with the pitch negated, which the studio transform flips back, so it follows the view exactly.
 */
/**
 * Bones of a first-person weapon. CS 1.6 v_ models are built left-handed and the engine mirrors them
 * with cl_righthand 1 (the default): rightHand flips the model's Y axis (draw it with the other winding).
 */
export function viewModelBones(model: StudioModel, origin: Vec3, angles: Vec3, sequence: number, startTime: number, time: number, out: Float32Array, rightHand = true): number {
  const nseq = model.sequences.length;
  const seqIndex = sequence >= 0 && sequence < nseq ? sequence : 0;
  const seq = model.sequences[seqIndex];
  const f = seq ? estimateFrame(seq, 0, startTime, 1, time) : 0;
  if (!calcRotations(model, seqIndex, 0, f, null, pose)) pose.pos.fill(0);
  entityTransform(origin, [-angles[0], angles[1], angles[2]], 1, root);
  if (rightHand) { root[1] = -root[1]; root[5] = -root[5]; root[9] = -root[9]; }
  buildBoneMatrices(model, pose, root, out);
  return f;
}
