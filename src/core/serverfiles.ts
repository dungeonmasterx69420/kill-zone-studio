// A server's own files: which files of the list in a demo the program shows or plays, the address
// a missing one is fetched from, how fetched bytes are checked, and which stock file stands in for
// one that cannot be found. No DOM and no Node here: the page, the local server and the tests use it.
import type { DemoResources } from '../contract/types.ts';

/** The only kinds of file that are ever fetched: maps, models, sounds and sprites, with the texture
 *  files and sky pictures a map needs. Never programs, scripts or config files. */
export type ServerFileKind = 'map' | 'wad' | 'model' | 'sprite' | 'sound' | 'sky';

export interface ServerFile {
  /** Game path, lower case with forward slashes: where the file is looked for ("sound/misc/hit.wav"). */
  path: string;
  /** The same path as the server wrote it. Its case matters on the server's file host. */
  name: string;
  kind: ServerFileKind;
  /** Size in bytes as the server gave it, 0 when it gave none. */
  size: number;
}

/** No fetched file may be larger than this. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** All files fetched for one demo together. */
export const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
/** Files asked for in one go. */
export const MAX_FILES = 4000;

const RT_SOUND = 0, RT_MODEL = 2, RT_DECAL = 3, RT_GENERIC = 4, RT_EVENTSCRIPT = 5;

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

/** What a game path is, or null for anything the program never fetches. */
export function kindOf(path: string): ServerFileKind | null {
  const p = normalizePath(path);
  if (/^maps\/[^/]+\.bsp$/.test(p)) return 'map';
  if (/^[^/]+\.wad$/.test(p)) return 'wad';
  if (/^models\/.+\.mdl$/.test(p)) return 'model';
  if (/^sprites\/.+\.spr$/.test(p)) return 'sprite';
  if (/^sound\/.+\.wav$/.test(p)) return 'sound';
  if (/^gfx\/env\/[^/]+\.(tga|bmp)$/.test(p)) return 'sky';
  return null;
}

/**
 * The files of the server's list that the program can use, each once, in list order. Sounds are
 * listed without their "sound/" folder; names starting with "*" are parts of the map and "!" lines
 * of sentences.txt, not files.
 */
export function neededFiles(res: DemoResources): ServerFile[] {
  const out: ServerFile[] = [];
  const seen = new Set<string>();
  const add = (type: number, raw: string, size: number) => {
    if (type === RT_DECAL || type === RT_EVENTSCRIPT) return;
    let name = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name || name.startsWith('!') || name.startsWith('?')) return;
    if (type === RT_SOUND) {
      name = name.replace(/^\*+/, '');
      if (!/^sound\//i.test(name)) name = `sound/${name}`;
    } else if (name.startsWith('*')) return;
    const path = name.toLowerCase();
    const kind = kindOf(path);
    if (!kind || seen.has(path)) return;
    seen.add(path);
    out.push({ path, name, kind, size: size > 0 && size < 0xffffff ? size : 0 });
  };
  if (res.files?.length) {
    for (const f of res.files) add(f.type, f.name, f.size);
  } else {
    // data from a version that kept only the tables
    for (const m of res.models) if (m) add(RT_MODEL, m, 0);
    for (const s of res.sounds) if (s) add(RT_SOUND, s, 0);
  }
  return out;
}

/** The http or https address in a demo, tidied, or '' when it is not one. */
export function cleanAddress(address: string | undefined | null): string {
  const a = (address ?? '').trim();
  if (!/^https?:\/\/[^/\s]+/i.test(a)) return '';
  return a.replace(/\/+$/, '');
}

/** Where a file is fetched from: the address, then the path exactly as the server wrote it. */
export function fetchUrl(address: string, name: string): string {
  const base = cleanAddress(address);
  if (!base) return '';
  return `${base}/${name.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
}

function ascii(b: Uint8Array, at: number, text: string): boolean {
  if (b.length < at + text.length) return false;
  for (let i = 0; i < text.length; i++) if (b[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/** How many of a file's first bytes looksLike needs. */
export const HEAD_BYTES = 20;

/**
 * Whether a fetched file starts the way its kind must (a web server's error page, or anything else
 * sent under the wrong name, does not). `path` tells .tga from .bmp for sky pictures.
 */
export function looksLike(kind: ServerFileKind, head: Uint8Array, path = ''): boolean {
  switch (kind) {
    case 'map': return head.length >= 4 && (head[0] === 30 || head[0] === 29) && head[1] === 0 && head[2] === 0 && head[3] === 0;
    case 'wad': return ascii(head, 0, 'WAD3') || ascii(head, 0, 'WAD2');
    case 'model': return ascii(head, 0, 'IDST') || ascii(head, 0, 'IDSQ');
    case 'sprite': return ascii(head, 0, 'IDSP');
    case 'sound': return ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE');
    case 'sky':
      if (/\.bmp$/i.test(path)) return ascii(head, 0, 'BM');
      // TGA has no signature: colour map flag, picture type and bits per pixel must make sense
      return head.length >= 18 && head[1] <= 1 && [1, 2, 3, 9, 10, 11].includes(head[2]) && [8, 15, 16, 24, 32].includes(head[16]);
  }
}

/** Weapons with stock models/v_<name>.mdl, p_<name>.mdl and w_<name>.mdl in cstrike. */
export const STOCK_WEAPONS: ReadonlySet<string> = new Set([
  'ak47', 'aug', 'awp', 'c4', 'deagle', 'elite', 'famas', 'fiveseven', 'flashbang', 'g3sg1', 'galil', 'glock18',
  'hegrenade', 'knife', 'm249', 'm3', 'm4a1', 'mac10', 'mp5', 'p228', 'p90', 'scout', 'sg550', 'sg552',
  'smokegrenade', 'tmp', 'ump45', 'usp', 'xm1014',
]);

/**
 * The stock model that stands in for a weapon model that is not there: v_, p_ or w_ of the weapon it
 * is named after ("models/custom/p_knife_gold.mdl" -> "models/p_knife.mdl"). null when the path is
 * no weapon model, names no stock weapon, or is the stock file itself.
 */
export function stockModelPath(path: string): string | null {
  const p = normalizePath(path);
  const m = /(?:^|\/)([vpw])_([^/]+)\.mdl$/.exec(p);
  if (!m) return null;
  const name = m[2] === 'mp5navy' ? 'mp5' : m[2] === 'glock' ? 'glock18' : m[2];
  const base = STOCK_WEAPONS.has(name) ? name : STOCK_WEAPONS.has(name.split('_')[0]) ? name.split('_')[0] : null;
  if (!base) return null;
  const stock = `models/${m[1]}_${base}.mdl`;
  return stock === p ? null : stock;
}

/** Stock player model of a team, drawn when a player's own model is not there. */
export function teamModelPath(team: string): string | null {
  return team === 'CT' ? 'models/player/urban/urban.mdl' : team === 'T' ? 'models/player/terror/terror.mdl' : null;
}

/** For the list of missing files: what is on screen (or heard) in the file's place. */
export function standIn(file: Pick<ServerFile, 'path' | 'kind'>): string {
  switch (file.kind) {
    case 'map': return 'The map is not shown';
    case 'wad': return 'Its textures are left blank';
    case 'sky': return 'The sky is left plain';
    case 'sound': return 'Not played';
    case 'sprite': return 'Not shown';
    case 'model': {
      if (/^models\/player\//.test(file.path)) return "The team's stock player model";
      const stock = stockModelPath(file.path);
      return stock ? stock.replace(/^models\//, '') : 'Not shown';
    }
  }
}
