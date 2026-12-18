// Names and number formats for the Trainer's sentences.

const WEAPON_NAMES: Record<string, string> = {
  ak47: 'AK-47', m4a1: 'M4A1', awp: 'AWP', famas: 'FAMAS', galil: 'Galil', aug: 'AUG', sg552: 'SG 552',
  scout: 'Scout', g3sg1: 'G3SG1', sg550: 'SG 550', m249: 'M249', mp5navy: 'MP5', tmp: 'TMP', mac10: 'MAC-10',
  ump45: 'UMP45', p90: 'P90', m3: 'M3', xm1014: 'XM1014', deagle: 'Desert Eagle', usp: 'USP', glock18: 'Glock',
  p228: 'P228', fiveseven: 'Five-SeveN', elite: 'Dual Elites', knife: 'knife', flashbang: 'flashbang',
  hegrenade: 'HE grenade', smokegrenade: 'smoke grenade', c4: 'bomb',
};

export function weaponName(w: string | null | undefined): string {
  if (!w) return 'weapon';
  return WEAPON_NAMES[w] ?? w;
}

/** Whole units. */
export const u = (x: number): number => Math.round(x);
/** One decimal. */
export const d1 = (x: number): number => Math.round(x * 10) / 10;
/** Milliseconds from seconds. */
export const ms = (s: number): number => Math.round(s * 1000);
