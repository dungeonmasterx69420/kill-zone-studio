// Rebuilds the update files for an installer that was signed after electron-builder finished:
// the installer's .blockmap and the sha512 and size in latest.yml. Signing changes the file, and
// the updater refuses a download whose sha512 does not match latest.yml.
//   node tools/refresh-update-info.ts <version>
// Used by the Release workflow after SignPath has signed the installer. It reads and writes the
// files in release\.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const RELEASE = path.join(ROOT, 'release');

const require = createRequire(import.meta.url);
// The same function electron-builder uses for the installer's block map. Installers built without
// differentialPackage "store-asar" (this project's setting) use it with no extra options.
const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap.js') as {
  buildBlockMap(inFile: string, format: 'gzip' | 'deflate', outFile?: string): Promise<{ size: number; sha512: string }>;
};

export function rewriteLatestYml(text: string, installerName: string, sha512: string, size: number): string {
  const lines = text.split(/\r?\n/);
  let shaLines = 0;
  let sizeLines = 0;
  let inFile = false;
  const out = lines.map((line) => {
    const url = /^\s*- url: (.+)$/.exec(line);
    if (url) inFile = url[1].trim() === installerName;
    else if (/^\S/.test(line)) inFile = false;
    if (/^path: /.test(line) && line.slice(6).trim() !== installerName) {
      throw new Error(`latest.yml points at ${line.slice(6).trim()}, not ${installerName}`);
    }
    if (/^sha512: /.test(line)) { shaLines++; return `sha512: ${sha512}`; }
    if (inFile && /^\s+sha512: /.test(line)) { shaLines++; return line.replace(/sha512: .*/, `sha512: ${sha512}`); }
    if (inFile && /^\s+size: /.test(line)) { sizeLines++; return line.replace(/size: .*/, `size: ${size}`); }
    return line;
  });
  if (shaLines !== 2 || sizeLines !== 1) {
    throw new Error(`latest.yml has an unexpected layout (sha512 lines ${shaLines}, size lines ${sizeLines})`);
  }
  return out.join('\n');
}

async function main(): Promise<void> {
  const version = process.argv[2];
  if (!version) throw new Error('usage: node tools/refresh-update-info.ts <version>');
  const installerName = `Kill-Zone-Demo-Studio-Setup-${version}.exe`;
  const installer = path.join(RELEASE, installerName);
  const latest = path.join(RELEASE, 'latest.yml');
  for (const f of [installer, latest]) if (!existsSync(f)) throw new Error(`Missing ${f}`);

  const info = await buildBlockMap(installer, 'gzip', `${installer}.blockmap`);
  if (info.size !== statSync(installer).size) throw new Error('block map size does not match the installer');
  writeFileSync(latest, rewriteLatestYml(readFileSync(latest, 'utf8'), installerName, info.sha512, info.size));
  console.log(`${installerName}: size ${info.size}, sha512 ${info.sha512}`);
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
