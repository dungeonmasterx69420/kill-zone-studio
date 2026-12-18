// HUD module entry: loadHud(fs) -> CsHud (see src/contract/modules.ts).
import type { GameFS } from '../core/gamefs.ts';
import type { CsHud } from '../contract/modules.ts';
import { CsHudImpl, type HudConfig, type HudImages, type ScopeArcs } from './hud.ts';
import { HudSprites, type RGB } from './sprites.ts';
import { readCvars, readLocalization } from './formats.ts';
import { decodeTga } from '../formats/tga.ts';

export type { HudConfig } from './hud.ts';
export { CsHudImpl } from './hud.ts';

function parseRgb(s: string | undefined, fallback: RGB): RGB {
  if (!s) return fallback;
  const p = s.trim().split(/\s+/).map(Number);
  if (p.length < 3 || p.some((v) => !Number.isFinite(v))) return fallback;
  return [p[0], p[1], p[2]].map((v) => Math.max(0, Math.min(255, Math.round(v)))) as RGB;
}

/** The user's HUD settings from cstrike's autoexec.cfg, config.cfg and userconfig.cfg (in exec order).
 *  Any of them may be missing: read with readTextIfExists when the file system has it (no 404 logged). */
export async function loadHudConfig(fs: GameFS): Promise<HudConfig> {
  const texts = await Promise.all(['autoexec.cfg', 'config.cfg', 'userconfig.cfg'].map((f) => (fs.readTextIfExists ? fs.readTextIfExists(f) : fs.readText(f))));
  const cv = readCvars(texts);
  const num = (k: string, d: number) => { const v = Number(cv.get(k)); return Number.isFinite(v) && cv.has(k) ? v : d; };
  const size = (cv.get('cl_crosshair_size') ?? 'auto').toLowerCase();
  return {
    crosshair: num('crosshair', 1) !== 0,
    crosshairColor: parseRgb(cv.get('cl_crosshair_color'), [50, 250, 50]),
    crosshairSize: size === 'small' || size === 'medium' || size === 'large' ? size : 'auto',
    crosshairTranslucent: num('cl_crosshair_translucent', 1) !== 0,
    dynamicCrosshair: num('cl_dynamiccrosshair', 1) !== 0,
    // How long a kill feed line stays is the player's own setting (the game's default is 6 s).
    deathNoticeTime: Math.max(1, num('hud_deathnotice_time', 6)),
    userDeathNoticeTime: Math.max(1, num('hud_deathnotice_time', 6)),
    conColor: parseRgb(cv.get('con_color'), [255, 180, 30]),
    sayTextTime: Math.max(1, num('hud_saytext_time', 5)),
    radarOpaque: num('cl_radartype', 0) !== 0,
    centerId: num('hud_centerid', 0),
    fastSwitch: num('hud_fastswitch', 0) !== 0,
    historyTime: num('hud_drawhistory_time', 5),
  };
}

async function loadScopeArcs(fs: GameFS): Promise<ScopeArcs | null> {
  const names = { nw: 'scope_arc_nw', ne: 'scope_arc_ne', sw: 'scope_arc_sw', se: 'scope_arc' } as const;
  const out: Partial<ScopeArcs> = {};
  for (const [k, file] of Object.entries(names) as [keyof ScopeArcs, string][]) {
    const bytes = await fs.read(`sprites/${file}.tga`);
    if (!bytes) { console.warn(`[hud] sprites/${file}.tga missing, scope drawn without it`); return null; }
    try {
      const img = decodeTga(bytes);
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      if (!g) return null;
      const data = g.createImageData(img.width, img.height);
      data.data.set(img.rgba);
      g.putImageData(data, 0, 0);
      out[k] = c;
    } catch (e) {
      console.warn(`[hud] sprites/${file}.tga unreadable: ${(e as Error).message}`);
      return null;
    }
  }
  return out as ScopeArcs;
}

function tgaCanvas(bytes: Uint8Array): HTMLCanvasElement | null {
  const img = decodeTga(bytes);
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d');
  if (!g) return null;
  const data = g.createImageData(img.width, img.height);
  data.data.set(img.rgba);
  g.putImageData(data, 0, 0);
  return c;
}

/** The stopwatch of the spectator panel (gfx/vgui/timer.tga); the panel is drawn without it when the file is missing. */
async function loadHudImages(fs: GameFS): Promise<HudImages> {
  let timer: HTMLCanvasElement | null = null;
  try {
    const bytes = await fs.read('gfx/vgui/timer.tga');
    if (bytes) timer = tgaCanvas(bytes);
  } catch (e) {
    console.warn(`[hud] gfx/vgui/timer.tga unreadable: ${(e as Error).message}`);
  }
  return { timer };
}

/** Load the HUD sprites, strings and the user's crosshair settings from the game files. */
export async function loadHud(fs: GameFS, config?: Partial<HudConfig>): Promise<CsHud & CsHudImpl> {
  const [sprites, loc, cfg, scope, images] = await Promise.all([
    HudSprites.load(fs),
    fs.read('resource/cstrike_english.txt'),
    loadHudConfig(fs),
    loadScopeArcs(fs),
    loadHudImages(fs),
  ]);
  const strings = loc ? readLocalization(loc) : new Map<string, string>();
  if (!loc) console.warn('[hud] resource/cstrike_english.txt missing; round messages use their key names');
  return new CsHudImpl(sprites, strings, { ...cfg, ...config }, scope, images);
}
