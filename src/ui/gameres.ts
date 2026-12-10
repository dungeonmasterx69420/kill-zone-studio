// Pictures, fonts and strings from the game's own resource folders, for the UI:
// the demo player's button icons (valve/resource/icon_*.tga), the main menu background
// (cstrike/resource/background/800_*_loading.tga), Marlett (valve/resource/marlett.ttf) and
// the localised strings (cstrike/resource/cstrike_english.txt).
import type { GameFS } from '../core/gamefs.ts';

export interface RgbaImage { width: number; height: number; rgba: Uint8ClampedArray }

/** Minimal TGA reader for the UI pictures (types 2 and 10, 24/32 bit). */
export function readTga(b: Uint8Array): RgbaImage | null {
  if (b.length < 18) return null;
  const idLen = b[0], cmapType = b[1], type = b[2];
  const w = b[12] | (b[13] << 8), h = b[14] | (b[15] << 8), bpp = b[16], desc = b[17];
  if (cmapType !== 0 || (type !== 2 && type !== 10) || (bpp !== 24 && bpp !== 32) || !w || !h) return null;
  const px = bpp / 8;
  const out = new Uint8ClampedArray(w * h * 4);
  let off = 18 + idLen;
  let n = 0;
  const put = (o: number) => {
    // pixels are stored bottom-up unless bit 5 of the descriptor is set
    const x = n % w, yy = Math.floor(n / w);
    const y = desc & 0x20 ? yy : h - 1 - yy;
    const d = (y * w + x) * 4;
    out[d] = b[o + 2]; out[d + 1] = b[o + 1]; out[d + 2] = b[o]; out[d + 3] = px === 4 ? b[o + 3] : 255;
    n++;
  };
  const total = w * h;
  if (type === 2) {
    while (n < total && off + px <= b.length) { put(off); off += px; }
  } else {
    while (n < total && off < b.length) {
      const hdr = b[off++];
      const count = (hdr & 0x7f) + 1;
      if (hdr & 0x80) {
        for (let i = 0; i < count && n < total; i++) put(off);
        off += px;
      } else {
        for (let i = 0; i < count && n < total; i++) { put(off); off += px; }
      }
    }
  }
  return { width: w, height: h, rgba: out };
}

export function imageToCanvas(img: RgbaImage): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.width, img.height), 0, 0);
  return c;
}

// ------------------------------------------------------------------ demo player icons

export type IconName = 'play' | 'pause' | 'start' | 'end' | 'stepb' | 'stepf' | 'slower' | 'faster' | 'stop' | 'load';
const iconCache = new Map<IconName, Promise<string | null>>();

/** Data URL of a demo player icon with its ControlBG background made transparent; null if missing. */
export function iconUrl(fs: GameFS, name: IconName): Promise<string | null> {
  let p = iconCache.get(name);
  if (!p) {
    p = fs.read(`resource/icon_${name}.tga`).then((bytes) => {
      const img = bytes ? readTga(bytes) : null;
      if (!img) return null;
      const d = img.rgba;
      for (let i = 0; i < d.length; i += 4) {
        // the icons are drawn on ControlBG (76 88 68); key it out so they work on any button state
        if (Math.abs(d[i] - 76) < 3 && Math.abs(d[i + 1] - 88) < 3 && Math.abs(d[i + 2] - 68) < 3) d[i + 3] = 0;
      }
      return imageToCanvas(img).toDataURL();
    }, () => null);
    iconCache.set(name, p);
  }
  return p;
}

/** An <img> for a game icon; until/unless it loads, the button shows its text label only. */
export function iconImg(fs: GameFS, name: IconName): HTMLImageElement {
  const img = document.createElement('img');
  img.width = 13;
  img.height = 18;
  img.alt = '';
  img.style.display = 'none';
  iconUrl(fs, name).then((url) => {
    if (url) { img.src = url; img.style.display = ''; }
  });
  return img;
}

// ------------------------------------------------------------------ main menu background

/** The game's 800x600 main menu background, assembled from the tiles listed in BackgroundLayout.txt. */
export async function menuBackground(fs: GameFS): Promise<string | null> {
  const cols = [['a', 0, 256], ['b', 256, 256], ['c', 512, 256], ['d', 768, 32]] as const;
  const rows = [[1, 0], [2, 256], [3, 512]] as const;
  const c = document.createElement('canvas');
  c.width = 800;
  c.height = 600;
  const ctx = c.getContext('2d')!;
  let found = 0;
  await Promise.all(rows.flatMap(([r, y]) => cols.map(async ([col, x]) => {
    const bytes = await fs.read(`resource/background/800_${r}_${col}_loading.tga`);
    const img = bytes ? readTga(bytes) : null;
    if (!img) return;
    ctx.drawImage(imageToCanvas(img), x, y);
    found++;
  })));
  if (found < 12) return null;
  return await new Promise<string | null>((resolve) => c.toBlob((b) => resolve(b ? URL.createObjectURL(b) : null), 'image/png'));
}

// ------------------------------------------------------------------ fonts

/** Registers the game's Marlett (check marks, arrows, close box). Windows' own Marlett is the fallback. */
export async function loadMarlett(): Promise<void> {
  try {
    const face = new FontFace('VGUI Marlett', 'url(/api/file?path=resource/marlett.ttf)');
    await face.load();
    document.fonts.add(face);
  } catch {
    /* Windows ships Marlett, the CSS falls back to it */
  }
}

// ------------------------------------------------------------------ localised strings

let strings: Promise<Map<string, string>> | null = null;

/** Strings from resource/cstrike_english.txt (UTF-16 or latin1 "key" "value" pairs). */
export function gameStrings(fs: GameFS): Promise<Map<string, string>> {
  if (!strings) {
    strings = (async () => {
      const map = new Map<string, string>();
      for (const file of ['resource/cstrike_english.txt', 'resource/valve_english.txt', 'resource/gameui_english.txt']) {
        const b = await fs.read(file);
        if (!b) continue;
        let text: string;
        if (b[0] === 0xff && b[1] === 0xfe) text = new TextDecoder('utf-16le').decode(b.subarray(2));
        else text = new TextDecoder('latin1').decode(b);
        const re = /"([^"\r\n]+)"\s+"([^"\r\n]*)"/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) if (!map.has(m[1].toLowerCase())) map.set(m[1].toLowerCase(), m[2]);
      }
      return map;
    })();
  }
  return strings;
}

/** "#Terrorists_Win" -> "Terrorists Win!" using the game's strings when loaded. */
export function localize(map: Map<string, string> | null, token: string): string {
  const key = token.replace(/^#/, '');
  // messages whose game text needs arguments the round list does not have ("restart in %s1 %s2")
  const fixed = FIXED_TEXT[key.toLowerCase()];
  if (fixed) return fixed;
  // round-end messages are "#Terrorists_Win" -> "Cstrike_TitlesTXT_Terrorists_Win"
  const hit = map?.get(('cstrike_titlestxt_' + key).toLowerCase()) ?? map?.get(key.toLowerCase());
  if (hit) return hit.replace(/\\n/g, ' ').replace(/\s*%s\d/g, '').replace(/\s+/g, ' ').trim();
  return key.replace(/_/g, ' ');
}

const FIXED_TEXT: Record<string, string> = {
  game_will_restart_in: 'Game restart',
};
