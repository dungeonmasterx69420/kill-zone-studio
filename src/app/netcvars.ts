// The viewer's network settings that change the picture.
import type { GameFS } from '../core/gamefs.ts';
import { readCvars } from '../hud/formats.ts';

/**
 * ex_interp as the game uses it: how many seconds behind its clock other players are drawn.
 * From the viewer's cstrike autoexec.cfg, config.cfg and userconfig.cfg (the last one setting a
 * cvar wins). The game raises it to one update interval (1 / cl_updaterate, at least 10 updates a
 * second) and caps it at 0.1; its defaults are ex_interp 0.1 and cl_updaterate 60.
 */
export async function readInterp(fs: GameFS): Promise<number> {
  let interp = 0.1, rate = 60;
  try {
    const texts = await Promise.all(['autoexec.cfg', 'config.cfg', 'userconfig.cfg'].map((f) => (fs.readTextIfExists ? fs.readTextIfExists(f) : fs.readText(f).catch(() => null))));
    const cvars = readCvars(texts);
    const i = Number(cvars.get('ex_interp'));
    const r = Number(cvars.get('cl_updaterate'));
    if (Number.isFinite(i) && cvars.has('ex_interp')) interp = i;
    if (Number.isFinite(r) && cvars.has('cl_updaterate')) rate = r;
  } catch { /* no config: the game's defaults */ }
  return interpFromCvars(interp, rate);
}

export function interpFromCvars(exInterp: number, updateRate: number): number {
  const min = 1 / Math.max(10, updateRate);
  return Math.min(0.1, Math.max(min, exInterp));
}
