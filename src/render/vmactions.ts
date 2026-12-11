// First-person weapon actions of a player the demo has no view model data for (everyone but the
// recorder, and everyone in HLTV demos). The server never sends another player's view model
// animation, but it does send their player model animation and held p_ model, and those say what the
// view model was doing: a new p_ model is a weapon switch (draw), ref_reload_* a reload,
// ref_shoot_grenade a grenade throw, ref_shoot_knife a knife swing, ref_shoot_c4 pressing the bomb
// button. Gun shots come from the demo's shot events, which also carry the silencer state.
import type { PlayerAnimEvent, ShotEvent, SoundEvent } from '../contract/types.ts';

export type VmActionKind = 'draw' | 'idle' | 'shoot' | 'reload' | 'throw' | 'knife' | 'stab' | 'plant';

export interface VmAction {
  time: number;
  kind: VmActionKind;
  /** Held p_ model the action belongs to. */
  weaponModel: string | null;
  /** shoot: shot number of this player (picks shoot1 / shoot2 / ...); knife: swing number;
   *  reload: shots fired with this weapon since its last reload (shotgun shells to load). */
  n: number;
  /** throw: the player still holds a grenade of this kind afterwards (the next one is drawn). */
  more?: boolean;
}

/** Player model sequence names by model path, or null while the model is not loaded. */
export type SequenceLabels = (model: string) => readonly string[] | null;

function category(label: string): VmActionKind | null {
  if (label.includes('_reload_')) return 'reload';
  if (label.endsWith('_shoot_grenade')) return 'throw';
  if (label.endsWith('_shoot_knife')) return 'knife';
  if (label.endsWith('_shoot_c4')) return 'plant';
  return null;
}

/** A knife swing that hit with a stab plays weapons/knife_stab.wav from the player within this time. */
const STAB_SOUND_WINDOW = 0.5;
/** A grenade of the same kind still held this long after the throw: the player had another one. */
const NEXT_GRENADE_GAP = 1.2;
/** A reload of the same weapon this soon after another, with nothing in between, is the same one. */
const RELOAD_REPEAT = 2;

/**
 * Actions of one player in time order, or null when a player model needed to name the sequences is
 * not loaded yet (try again later).
 */
export function buildVmActions(
  slot: number, events: readonly PlayerAnimEvent[], shots: readonly ShotEvent[], sounds: readonly SoundEvent[],
  labels: SequenceLabels,
): VmAction[] | null {
  const out: VmAction[] = [];
  const stabs: number[] = [];
  for (const s of sounds) if (s.entity === slot && !s.stop && /knife_stab/i.test(s.sample)) stabs.push(s.time);
  let prev: PlayerAnimEvent | null = null;
  let prevKind: VmActionKind | null = null;
  let swings = 0;
  const weaponChanges: number[] = [];
  for (const ev of events) {
    let names: readonly string[] | null = null;
    if (ev.model) {
      names = labels(ev.model);
      if (!names) return null;
    }
    const label = (names?.[ev.sequence] ?? '').toLowerCase();
    const kind = category(label);
    if (!prev || ev.weaponModel !== prev.weaponModel || !ev.seen) {
      // A new p_ model while the player was in view is a weapon switch; anything else (first sight,
      // back into view) just shows the weapon at rest.
      const draw = prev !== null && ev.seen && ev.weaponModel !== prev.weaponModel && ev.weaponModel !== null;
      out.push({ time: ev.time, kind: draw ? 'draw' : 'idle', weaponModel: ev.weaponModel, n: 0 });
      if (ev.weaponModel !== prev?.weaponModel) weaponChanges.push(ev.time);
    } else if (kind === 'knife') {
      const stab = stabs.some((t) => t >= ev.time - 0.05 && t <= ev.time + STAB_SOUND_WINDOW);
      out.push({ time: ev.time, kind: stab ? 'stab' : 'knife', weaponModel: ev.weaponModel, n: swings++ });
    } else if (kind === 'plant' && prevKind === 'plant') {
      // The player model loops its button press while the plant goes on: still the same plant.
    } else if (kind) {
      out.push({ time: ev.time, kind, weaponModel: ev.weaponModel, n: 0 });
    } else if (prevKind === 'plant') {
      // Let go of the button before the bomb was down.
      out.push({ time: ev.time, kind: 'idle', weaponModel: ev.weaponModel, n: 0 });
    }
    prevKind = kind;
    prev = ev;
  }

  // Gun shots (the knife is a sequence above), with the weapon held at the time.
  let shotNo = 0;
  for (const s of shots) {
    if (s.slot !== slot || s.weapon === 'knife') continue;
    out.push({ time: s.time, kind: 'shoot', weaponModel: null, n: shotNo++ });
  }
  out.sort((a, b) => a.time - b.time);

  // Weapon of each shot, shells per reload, more grenades after a throw.
  let held: string | null = null;
  const firedSinceReload = new Map<string, number>();
  let last: VmAction | null = null;
  const keep: VmAction[] = [];
  for (const a of out) {
    if (a.kind === 'shoot') {
      a.weaponModel = held;
      if (held) firedSinceReload.set(held, (firedSinceReload.get(held) ?? 0) + 1);
      keep.push((last = a));
      continue;
    }
    held = a.weaponModel;
    if (a.kind === 'reload' && held) {
      // The same reload sent again (nothing fired, nothing else done since): not a second reload.
      if (last?.kind === 'reload' && last.weaponModel === held && a.time - last.time < RELOAD_REPEAT) continue;
      a.n = firedSinceReload.get(held) ?? 0;
      firedSinceReload.set(held, 0);
    } else if (a.kind === 'throw') {
      const next = weaponChanges.find((t) => t > a.time);
      a.more = next === undefined || next - a.time > NEXT_GRENADE_GAP;
    }
    keep.push((last = a));
  }
  return keep;
}

/** Last action at or before a time (index), -1 before the first. */
export function actionAt(actions: readonly VmAction[], time: number): number {
  let lo = 0, hi = actions.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (actions[m].time <= time) lo = m + 1; else hi = m; }
  return lo - 1;
}
