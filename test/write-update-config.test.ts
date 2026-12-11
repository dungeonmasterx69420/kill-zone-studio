// Tests for tools/write-update-config.ts (the installed program's app-update.yml). Run with:
//   node test/write-update-config.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { updateConfigText } from '../tools/write-update-config.ts';

const pkg = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${(e as Error).message}`); }
}

test('matches what electron-builder writes for this project', () => {
  assert.equal(updateConfigText(pkg.build.publish[0], pkg.name), [
    'owner: dungeonmasterx69420',
    'repo: kill-zone-studio',
    'provider: github',
    'releaseType: release',
    'updaterCacheDirName: killzone-demo-studio-updater',
    '',
  ].join('\n'));
});

test('refuses a publish entry that is not a GitHub repo', () => {
  assert.throws(() => updateConfigText({ provider: 'generic', owner: '', repo: '' }, 'x'));
});

test('dist:program writes it after the program is built', () => {
  assert.match(pkg.scripts['dist:program'], /--dir --publish never && node tools\/write-update-config\.ts$/);
});

if (failed) process.exit(1);
