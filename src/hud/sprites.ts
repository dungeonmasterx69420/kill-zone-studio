// The HUD's sprite sheets (sprites/640hud*.spr via sprites/hud.txt and sprites/weapon_*.txt),
// drawn like the engine's SPR_DrawAdditive: sprite colour x SPR_Set colour, added to the screen.
import type { GameFS } from '../core/gamefs.ts';
import type { Sprite } from '../contract/modules.ts';
import { parseSprite } from '../formats/spr.ts';
import { parseHudTxt, type HudSpriteDef } from '../formats/hudtxt.ts';
import { colorSettings, texGammaTable } from '../render/lighting.ts';

export type RGB = [number, number, number];

/** Every weapon that has a sprites/weapon_<name>.txt in Counter-Strike 1.6. */
export const CS_WEAPONS = [
  'p228', 'scout', 'hegrenade', 'xm1014', 'c4', 'mac10', 'aug', 'smokegrenade', 'elite', 'fiveseven',
  'ump45', 'sg550', 'galil', 'famas', 'usp', 'glock18', 'awp', 'mp5navy', 'm249', 'm3', 'm4a1', 'tmp',
  'g3sg1', 'flashbang', 'deagle', 'sg552', 'ak47', 'knife', 'p90', 'shield',
];

/** Weapon names as they appear in models, events and messages -> the game's weapon name. */
export function canonicalWeapon(w: string | null | undefined): string | null {
  if (!w) return null;
  let n = w.toLowerCase().replace(/^weapon_/, '');
  if (n === 'mp5' || n === 'mp5n') n = 'mp5navy';
  if (n === 'elite_left' || n === 'elite_right') n = 'elite';
  if (n === 'shieldgun') n = 'shield';
  if (n === 'glock') n = 'glock18';
  return n;
}

interface Sheet { sprite: Sprite; tinted: Map<string, HTMLCanvasElement> }

/** The colour settings a tinted sheet was made with (they follow the player's gamma, read with the map). */
function gammaKey(): string {
  const s = colorSettings();
  return `${s.gamma}/${s.texGamma}`;
}

export class HudSprites {
  private defs = new Map<string, HudSpriteDef>();
  private weaponDefs = new Map<string, Map<string, HudSpriteDef>>();
  private sheets = new Map<string, Sheet>();
  /** sprites/640_pain.spr: the four damage direction marks (frame 0 front, 1 right, 2 rear, 3 left). */
  private pain: Sprite | null = null;
  private painTinted = new Map<string, HTMLCanvasElement>();
  readonly missing: string[] = [];

  static async load(fs: GameFS): Promise<HudSprites> {
    const s = new HudSprites();
    const hudTxt = await fs.readText('sprites/hud.txt');
    if (!hudTxt) throw new Error('sprites/hud.txt not found in the game folders');
    for (const d of parseHudTxt(hudTxt)) if (d.res === 640) s.defs.set(d.name.toLowerCase(), d);
    // per-weapon sprite lists (ammo icon etc.)
    await Promise.all(CS_WEAPONS.map(async (w) => {
      const t = await fs.readText(`sprites/weapon_${w}.txt`);
      if (!t) return;
      const m = new Map<string, HudSpriteDef>();
      for (const d of parseHudTxt(t)) if (d.res === 640) m.set(d.name.toLowerCase(), d);
      s.weaponDefs.set(w, m);
    }));
    const files = new Set<string>();
    for (const d of s.defs.values()) files.add(d.file.toLowerCase());
    // the ammo icon, and the weapon's pictures of the weapon menu and the pickup list
    for (const m of s.weaponDefs.values()) {
      for (const k of ['ammo', 'weapon', 'weapon_s']) { const a = m.get(k); if (a) files.add(a.file.toLowerCase()); }
    }
    await Promise.all([...files].map(async (f) => {
      const bytes = await fs.read(`sprites/${f}.spr`);
      if (!bytes) { s.missing.push(`sprites/${f}.spr`); return; }
      try {
        s.sheets.set(f, { sprite: parseSprite(bytes), tinted: new Map() });
      } catch (e) {
        s.missing.push(`sprites/${f}.spr (${(e as Error).message})`);
      }
    }));
    const pain = await fs.read('sprites/640_pain.spr');
    if (pain) {
      try { s.pain = parseSprite(pain); } catch (e) { s.missing.push(`sprites/640_pain.spr (${(e as Error).message})`); }
    } else s.missing.push('sprites/640_pain.spr');
    if (s.missing.length) console.warn('[hud] sprites not loaded:', s.missing.join(', '));
    return s;
  }

  /** Size of a damage direction mark (frame of 640_pain.spr), null when the sprite is missing. */
  painSize(frame: number): { w: number; h: number } | null {
    const fr = this.pain?.frames[frame];
    return fr ? { w: fr.width, h: fr.height } : null;
  }

  /** SPR_Set(rgb scaled by alpha) + SPR_DrawAdditive of one damage direction mark. */
  drawPain(ctx: CanvasRenderingContext2D, frame: number, x: number, y: number, rgb: RGB, alpha: number): void {
    const fr = this.pain?.frames[frame];
    if (!fr || alpha <= 0) return;
    const key = `${frame}:${rgb.join(',')}:${gammaKey()}`;
    let c = this.painTinted.get(key);
    if (!c) {
      c = tintAdditive(fr.rgba, fr.width, fr.height, rgb, true) ?? undefined;
      if (!c) return;
      this.painTinted.set(key, c);
    }
    const prevOp = ctx.globalCompositeOperation, prevA = ctx.globalAlpha;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = Math.min(1, alpha / 255);
    ctx.drawImage(c, x, y);
    ctx.globalCompositeOperation = prevOp;
    ctx.globalAlpha = prevA;
  }

  def(name: string): HudSpriteDef | null {
    return this.defs.get(name.toLowerCase()) ?? null;
  }

  weaponDef(weapon: string, name: string): HudSpriteDef | null {
    const w = canonicalWeapon(weapon);
    return w ? this.weaponDefs.get(w)?.get(name) ?? null : null;
  }

  has(name: string): boolean {
    const d = this.def(name);
    return !!d && this.sheets.has(d.file.toLowerCase());
  }

  width(name: string): number { return this.def(name)?.w ?? 0; }
  height(name: string): number { return this.def(name)?.h ?? 0; }

  /**
   * SPR_Set(r,g,b) + SPR_DrawAdditive: the sprite colour times rgb/255, scaled by alpha/255, added.
   * The tinted sheet stores the added colour premultiplied with alpha = its brightest channel, and is
   * drawn with 'lighter': on an opaque frame that is exactly additive; on a transparent overlay the
   * browser then composites it like a screen-ish blend (the background under bright pixels is dimmed
   * by the same amount instead of brightened), which is the closest a separate layer can get.
   */
  drawAdditive(ctx: CanvasRenderingContext2D, d: HudSpriteDef | null, x: number, y: number, rgb: RGB, alpha: number,
    clip?: { top: number; bottom: number }): void {
    if (!d || alpha <= 0) return;
    const sheet = this.sheetCanvas(d.file, rgb);
    if (!sheet) return;
    let sy = d.y, h = d.h, dy = y;
    if (clip) { sy = d.y + clip.top; h = d.h - clip.top - clip.bottom; dy = y + clip.top; if (h <= 0) return; }
    const prevOp = ctx.globalCompositeOperation, prevA = ctx.globalAlpha;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = Math.min(1, alpha / 255);
    ctx.drawImage(sheet, d.x, sy, d.w, h, x, dy, d.w, h);
    ctx.globalCompositeOperation = prevOp;
    ctx.globalAlpha = prevA;
  }

  /**
   * The sprite's own picture drawn over what is there (the solid radar), its colours times rgb / 255.
   * Like every texture of the game it goes through the texture gamma first.
   */
  drawSolid(ctx: CanvasRenderingContext2D, d: HudSpriteDef | null, x: number, y: number, rgb: RGB): void {
    if (!d) return;
    const sheet = this.sheets.get(d.file.toLowerCase());
    const fr = sheet?.sprite.frames[0];
    if (!sheet || !fr) return;
    const key = `solid:${rgb.join(',')}:${gammaKey()}`;
    let c = sheet.tinted.get(key);
    if (!c) {
      c = document.createElement('canvas');
      c.width = fr.width;
      c.height = fr.height;
      const g = c.getContext('2d');
      if (!g) return;
      const img = g.createImageData(fr.width, fr.height);
      const src = fr.rgba, dst = img.data;
      const table = texGammaTable();
      for (let i = 0; i < src.length; i += 4) {
        dst[i] = table[src[i]] * rgb[0] / 255; dst[i + 1] = table[src[i + 1]] * rgb[1] / 255; dst[i + 2] = table[src[i + 2]] * rgb[2] / 255;
        dst[i + 3] = src[i + 3];
      }
      g.putImageData(img, 0, 0);
      sheet.tinted.set(key, c);
    }
    ctx.drawImage(c, d.x, d.y, d.w, d.h, x, y, d.w, d.h);
  }

  draw(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, rgb: RGB, alpha: number): void {
    this.drawAdditive(ctx, this.def(name), x, y, rgb, alpha);
  }

  /** A standalone canvas of one sprite, tinted and opaque-on-transparent (for UI lists). */
  extract(d: HudSpriteDef | null, rgb: RGB): HTMLCanvasElement | null {
    if (!d) return null;
    const sheet = this.sheetCanvas(d.file, rgb);
    if (!sheet) return null;
    const c = document.createElement('canvas');
    c.width = d.w;
    c.height = d.h;
    const g = c.getContext('2d');
    if (!g) return null;
    g.drawImage(sheet, d.x, d.y, d.w, d.h, 0, 0, d.w, d.h);
    return c;
  }

  private sheetCanvas(file: string, rgb: RGB): HTMLCanvasElement | null {
    const sheet = this.sheets.get(file.toLowerCase());
    if (!sheet) return null;
    const key = `${rgb.join(',')}:${gammaKey()}`;
    let c = sheet.tinted.get(key);
    if (c) {
      // most recently used last (the oldest is dropped first)
      sheet.tinted.delete(key);
      sheet.tinted.set(key, c);
      return c;
    }
    const fr = sheet.sprite.frames[0];
    if (!fr) return null;
    c = tintAdditive(fr.rgba, fr.width, fr.height, rgb, sheet.sprite.texFormat === 1) ?? undefined;
    if (!c) return null;
    // colours that fade (the money after a change) make a new tint every frame: keep the latest
    if (sheet.tinted.size >= MAX_TINTS) sheet.tinted.delete(sheet.tinted.keys().next().value!);
    sheet.tinted.set(key, c);
    return c;
  }
}

const MAX_TINTS = 48;

/**
 * A sprite picture times rgb / 255 as a canvas to draw with 'lighter': the added colour stored
 * with alpha = its brightest channel. The game loads HUD sprites like every other texture, through
 * its texture gamma table: with gamma 3 the green of the solid radar (171 in the file) shows as 153
 * after its tint of 200.
 */
function tintAdditive(src: Uint8ClampedArray, width: number, height: number, rgb: RGB, additive: boolean): HTMLCanvasElement | null {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(width, height);
  const dst = img.data;
  const table = texGammaTable();
  for (let i = 0; i < src.length; i += 4) {
    // additive sprites: black adds nothing, whatever alpha the reader set
    const a0 = additive ? 1 : src[i + 3] / 255;
    const r = (table[src[i]] * rgb[0] / 255) * a0;
    const gg = (table[src[i + 1]] * rgb[1] / 255) * a0;
    const b = (table[src[i + 2]] * rgb[2] / 255) * a0;
    const m = Math.max(r, gg, b);
    if (m < 0.5) { dst[i + 3] = 0; continue; }
    dst[i] = (r / m) * 255; dst[i + 1] = (gg / m) * 255; dst[i + 2] = (b / m) * 255; dst[i + 3] = m;
  }
  g.putImageData(img, 0, 0);
  return c;
}
