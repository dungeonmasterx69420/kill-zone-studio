// sprites/hud.txt (and the weapon_*.txt files, same format):
//   <count>
//   <name> <resolution> <sprite file without .spr> <x> <y> <width> <height>
// e.g. "d_ak47  640  640hud1  192 32 32 16". Entries exist for 320 and 640 resolution; the game
// uses the 640 set at 640 pixels wide and above. Lines starting with // are comments.

export interface HudSpriteDef {
  name: string;
  res: number;
  /** Sprite name as written ("640hud1"); the file is sprites/<file>.spr. */
  file: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function parseHudTxt(text: string): HudSpriteDef[] {
  const out: HudSpriteDef[] = [];
  const lines = text.split(/\r?\n/);
  let sawCount = false;
  for (const raw of lines) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    const t = line.split(/\s+/);
    if (!sawCount && t.length === 1 && /^\d+$/.test(t[0])) { sawCount = true; continue; }
    if (t.length < 7) continue;
    const res = parseInt(t[1], 10);
    const x = parseInt(t[3], 10), y = parseInt(t[4], 10), w = parseInt(t[5], 10), h = parseInt(t[6], 10);
    if (![res, x, y, w, h].every(Number.isFinite)) continue;
    out.push({ name: t[0], res, file: t[2], x, y, w, h });
  }
  return out;
}
