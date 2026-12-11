// Writes resources\app-update.yml into release\win-unpacked: the file that tells the installed
// program where to look for updates. electron-builder only writes it while it makes an installer,
// and the release builds the program with --dir first and the installer from that folder after
// (--prepackaged), so neither step writes it. Without it every update check fails with ENOENT.
//   node tools/write-update-config.ts
// Run by npm run dist:program, after electron-builder.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

type Publish = { provider: string; owner: string; repo: string; releaseType?: string };

/** The same text electron-builder writes for a GitHub publish entry. */
export function updateConfigText(pub: Publish, packageName: string): string {
  if (pub.provider !== 'github' || !pub.owner || !pub.repo) throw new Error('build.publish[0] must be a GitHub owner and repo');
  return [
    `owner: ${pub.owner}`,
    `repo: ${pub.repo}`,
    `provider: github`,
    `releaseType: ${pub.releaseType ?? 'release'}`,
    `updaterCacheDirName: ${packageName.toLowerCase()}-updater`,
    '',
  ].join('\n');
}

function main() {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const resources = path.join(ROOT, 'release', 'win-unpacked', 'resources');
  if (!existsSync(path.join(resources, 'app.asar'))) throw new Error(`no built program in ${resources}`);
  const out = path.join(resources, 'app-update.yml');
  writeFileSync(out, updateConfigText(pkg.build.publish[0], pkg.name));
  console.log(`wrote ${path.relative(ROOT, out)}`);
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) main();
