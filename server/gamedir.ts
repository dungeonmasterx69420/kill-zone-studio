// Finds the Half-Life folder (the one holding cstrike and valve) on someone else's PC:
// Steam installs (any Steam library), then common non-Steam CS 1.6 folders.
import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { isNetworkPath } from './export.ts';

function regValue(key: string, name: string): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('reg', ['query', key, '/v', name], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      if (err) return resolve(null);
      const m = new RegExp(`${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)`, 'i').exec(String(stdout));
      resolve(m ? m[1].trim() : null);
    });
  });
}

async function isGameDir(dir: string): Promise<boolean> {
  try {
    const st = await fsp.stat(path.join(dir, 'cstrike'));
    if (!st.isDirectory()) return false;
    // a real install has maps or models; an empty cstrike folder does not count
    for (const sub of ['cstrike/maps', 'cstrike/models', 'valve/models']) {
      try { if ((await fsp.stat(path.join(dir, sub))).isDirectory()) return true; } catch { /* next */ }
    }
  } catch { /* no cstrike */ }
  return false;
}

/** Steam library folders from steamapps/libraryfolders.vdf ("path" entries). */
async function steamLibraries(steamRoot: string): Promise<string[]> {
  const libs = [steamRoot];
  try {
    const vdf = await fsp.readFile(path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.push(m[1].replace(/\\\\/g, '\\'));
  } catch { /* old Steam or no file */ }
  return [...new Set(libs.map((l) => path.normalize(l)))];
}

/** Every Half-Life folder found, best first. */
export async function findGameDirs(): Promise<string[]> {
  const candidates: string[] = [];
  const steamRoots = [
    await regValue('HKCU\\Software\\Valve\\Steam', 'SteamPath'),
    await regValue('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'),
    await regValue('HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'),
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
  ].filter((p): p is string => !!p).map((p) => path.normalize(p));
  for (const root of [...new Set(steamRoots)]) {
    for (const lib of await steamLibraries(root)) candidates.push(path.join(lib, 'steamapps', 'common', 'Half-Life'));
  }
  // non-Steam builds keep cstrike next to hl.exe / cstrike.exe
  const nonSteamNames = ['Counter-Strike 1.6', 'Counter-Strike', 'CS 1.6', 'Counter Strike 1.6', 'cs16', 'Half-Life'];
  for (const drive of ['C:', 'D:', 'E:', 'F:']) {
    for (const base of ['', 'Games', 'Program Files (x86)', 'Program Files', 'Program Files (x86)\\Valve', 'Program Files\\Valve']) {
      for (const n of nonSteamNames) candidates.push(path.join(drive + '\\', base, n));
    }
  }
  const nonSteamReg = await regValue('HKCU\\Software\\Valve\\Half-Life', 'InstallPath');
  if (nonSteamReg) candidates.unshift(nonSteamReg);

  const found: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const key = c.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // settings refuse \\server\share folders, and looking there makes Windows contact that computer
    if (isNetworkPath(c)) continue;
    if (!(await isGameDir(c))) continue;
    const dir = onDiskPath(c, await fsp.realpath(c).catch(() => c));
    if (found.some((f) => f.toLowerCase() === dir.toLowerCase())) continue;
    found.push(dir);
  }
  return found;
}

/** `dir` with its folder names as they are on disk (Steam keeps SteamPath in lower case), taken
 *  from `real` (fs.realpath of dir) only when that stays on the same drive: on a mapped network
 *  drive realpath gives the \\server\share path, on a subst drive the folder it stands for. The
 *  drive letter is upper case either way. */
export function onDiskPath(dir: string, real: string): string {
  const sameRoot = !isNetworkPath(real) && path.win32.parse(real).root.toLowerCase() === path.win32.parse(dir).root.toLowerCase();
  return (sameRoot ? real : dir).replace(/^[a-z]:/, (d) => d.toUpperCase());
}

let cached: Promise<string | null> | null = null;

/** The first Half-Life folder found, or null. Cached for the process. */
export function detectGameDir(): Promise<string | null> {
  cached ??= findGameDirs().then((d) => d[0] ?? null, () => null);
  return cached;
}

export { isGameDir };
