// Tests for tools/refresh-update-info.ts (latest.yml after the installer is signed). Run with:
//   node test/refresh-update-info.test.ts
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { rewriteLatestYml } from '../tools/refresh-update-info.ts';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').join('\n      ')}`);
  }
}

const NAME = 'Kill-Zone-Demo-Studio-Setup-1.0.0.exe';
const OLD = 'OLDhash==';
const YML = [
  'version: 1.0.0',
  'files:',
  `  - url: ${NAME}`,
  `    sha512: ${OLD}`,
  '    size: 112619940',
  `path: ${NAME}`,
  `sha512: ${OLD}`,
  "releaseDate: '2026-12-11T00:19:14.941Z'",
  '',
].join('\n');

await test('replaces both sha512 lines and the size', () => {
  const out = rewriteLatestYml(YML, NAME, 'NEWhash==', 112630000);
  assert.ok(!out.includes(OLD));
  assert.equal(out.split('sha512: NEWhash==').length - 1, 2);
  assert.ok(out.includes('    size: 112630000'));
  assert.ok(out.includes("releaseDate: '2026-12-11T00:19:14.941Z'"));
  assert.ok(out.startsWith('version: 1.0.0\n'));
});

await test('also reads a file with Windows line endings', () => {
  const out = rewriteLatestYml(YML.replace(/\n/g, '\r\n'), NAME, 'NEWhash==', 5);
  assert.equal(out.split('sha512: NEWhash==').length - 1, 2);
});

await test('refuses a latest.yml for another installer', () => {
  assert.throws(() => rewriteLatestYml(YML, 'Kill-Zone-Demo-Studio-Setup-1.0.1.exe', 'x', 1));
});

await test('refuses a layout it does not know', () => {
  assert.throws(() => rewriteLatestYml('version: 1.0.0\n', NAME, 'x', 1));
});

await test('the block map function gives the file sha512 and size', async () => {
  const require = createRequire(import.meta.url);
  const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap.js');
  const { createHash } = await import('node:crypto');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kzds-blockmap-'));
  try {
    const file = path.join(dir, 'a.exe');
    const data = Buffer.alloc(200_000, 7);
    writeFileSync(file, data);
    const info = await buildBlockMap(file, 'gzip', `${file}.blockmap`);
    assert.equal(info.size, data.length);
    assert.equal(info.sha512, createHash('sha512').update(data).digest('base64'));
    assert.ok(readFileSync(`${file}.blockmap`).length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
