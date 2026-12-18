// Which brush entities of a map are drawn and which stop bullets and sight, from the map's entity
// lump. Shared by the 3D map (./index.ts) and the plain Node line traces (./tracemap.ts). No Three.js.
import type { Vec3 } from '../../contract/types.ts';

/** Brush entities the game never draws (or draws with render amount 0). createBrushModel returns null. */
export function isHiddenBrushClass(cls: string): boolean {
  if (cls.startsWith('trigger_') || cls.startsWith('env_') || cls.startsWith('game_') || cls.startsWith('info_')) return true;
  return HIDDEN_CLASSES.has(cls);
}
const HIDDEN_CLASSES = new Set([
  'func_buyzone', 'func_bomb_target', 'func_hostage_rescue', 'func_escapezone', 'func_vip_safetyzone',
  'func_ladder', 'func_friction', 'func_mortar_field', 'func_monsterclip', 'func_grencatch',
  'func_weaponcheck', 'func_traincontrols', 'func_clip', 'func_nobuild', 'func_noclip',
]);

/** Drawn brush entities that bullets and players pass through. */
export const NON_SOLID_CLASSES = new Set(['func_illusionary', 'func_water', 'func_rain', 'func_snow']);

/** rendermode / renderamt / rendercolor keys of an entity lump entry. */
export function entityRender(e: Record<string, string>): { mode: number; amt: number; color: Vec3 } {
  const mode = parseInt(e.rendermode ?? '0', 10) || 0;
  const amt = parseFloat(e.renderamt ?? '0') || 0;
  const c = (e.rendercolor ?? '0 0 0').trim().split(/\s+/).map((x) => parseFloat(x) || 0);
  return { mode, amt, color: [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0] };
}

