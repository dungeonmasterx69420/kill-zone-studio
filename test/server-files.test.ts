// A server's own files: which files of a demo's list count, the address checks, and the fetch into
// the program's own folder (against a web server started here).  node test/server-files.test.ts
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cleanAddress, fetchUrl, kindOf, looksLike, neededFiles, standIn, stockModelPath, teamModelPath,
} from '../src/core/serverfiles.ts';
import { reportNote, settleReport, whyText, type ServerFilesReport } from '../src/app/serverfiles.ts';
import { playerModelStandIns } from '../src/render/players.ts';

// the server keeps its files under KZDS_DATA_DIR: point it at a folder of this run before it loads
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'kzds-content-test-'));
process.env.KZDS_DATA_DIR = dataDir;
process.env.KZDS_KZ_OFFLINE = '0';
const content = await import('../server/content.ts');

const bytes = (text: string, size = 64) => { const b = Buffer.alloc(size); b.write(text, 'latin1'); return b; };
const MODEL = bytes('IDST\x0a\x00\x00\x00');
const SPRITE = bytes('IDSP\x02\x00\x00\x00');
const WAVE = Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'), Buffer.alloc(40)]);
const MAP = Buffer.concat([Buffer.from([30, 0, 0, 0]), Buffer.alloc(60)]);
const PAGE = Buffer.from('<html><body>404 Not Found, but sent with status 200</body></html>');

// ------------------------------------------------------------------ the rules (no server)

test('only maps, models, sounds, sprites, texture files and sky pictures are files to fetch', () => {
  assert.equal(kindOf('maps/de_lite.bsp'), 'map');
  assert.equal(kindOf('de_lite.wad'), 'wad');
  assert.equal(kindOf('models/player/kz/kz.mdl'), 'model');
  assert.equal(kindOf('sprites/kz/hit.spr'), 'sprite');
  assert.equal(kindOf('sound/kz/headshot.wav'), 'sound');
  assert.equal(kindOf('gfx/env/nightup.tga'), 'sky');
  for (const p of ['addons/amxmodx/plugins/x.amxx', 'cl_dlls/client.dll', 'config.cfg', 'maps/de_lite.res', 'hl.exe',
    'models/x.dll', 'sound/x.mp3', 'sprites/hud.txt', 'gfx/shell/kb_act.lst', 'maps/de_lite.bsp.exe', 'x/de_lite.wad']) {
    assert.equal(kindOf(p), null, p);
  }
});

test('the list in a demo: sounds get their folder, decals, events and map parts are left out', () => {
  const files = neededFiles({
    models: [], sounds: [], events: [], decals: [],
    files: [
      { type: 2, name: 'maps/de_Lite.bsp', size: 1234 },
      { type: 2, name: '*12', size: 0 },
      { type: 2, name: 'models/Player/KZ/kz.mdl', size: 0xffffff },
      { type: 2, name: 'sprites/kz/hit.spr', size: 50 },
      { type: 0, name: 'kz/HeadShot.wav', size: 900 },
      { type: 0, name: '!MRAD_GO', size: 0 },
      { type: 0, name: '*ambience/wind.wav', size: 10 },
      { type: 3, name: '{shot1', size: 0 },
      { type: 5, name: 'events/ak47.sc', size: 0 },
      { type: 4, name: 'de_lite.wad', size: 2000 },
      { type: 4, name: 'maps/de_lite.res', size: 20 },
      { type: 4, name: 'gfx/env/nightup.tga', size: 30 },
      { type: 2, name: 'models/player/kz/kz.mdl', size: 77 },
    ],
  });
  assert.deepEqual(files.map((f) => f.path), [
    'maps/de_lite.bsp', 'models/player/kz/kz.mdl', 'sprites/kz/hit.spr', 'sound/kz/headshot.wav',
    'sound/ambience/wind.wav', 'de_lite.wad', 'gfx/env/nightup.tga',
  ]);
  // the server's own spelling is kept for the request, and an unknown size is 0
  assert.equal(files[0].name, 'maps/de_Lite.bsp');
  assert.equal(files[1].name, 'models/Player/KZ/kz.mdl');
  assert.equal(files[1].size, 0);
  assert.equal(files[3].name, 'sound/kz/HeadShot.wav');
});

test('data without the full list falls back to the model and sound tables', () => {
  const files = neededFiles({ models: ['', 'maps/de_dust2.bsp', '*1', 'models/w_ak47.mdl'], sounds: ['', 'weapons/ak47-1.wav'], events: [], decals: [] });
  assert.deepEqual(files.map((f) => f.path), ['maps/de_dust2.bsp', 'models/w_ak47.mdl', 'sound/weapons/ak47-1.wav']);
});

test('the address is http or https, and a file is asked for under the name the server wrote', () => {
  assert.equal(cleanAddress(' http://nyc.example.net:6942/cstrike/ '), 'http://nyc.example.net:6942/cstrike');
  assert.equal(cleanAddress('ftp://example.net/cstrike'), '');
  assert.equal(cleanAddress('example.net/cstrike'), '');
  assert.equal(cleanAddress(''), '');
  assert.equal(fetchUrl('http://example.net/cs/', 'sound/kz/Head Shot#1.wav'), 'http://example.net/cs/sound/kz/Head%20Shot%231.wav');
  assert.equal(fetchUrl('file:///c:/x', 'maps/a.bsp'), '');
});

test('a fetched file must start the way its kind does', () => {
  assert.ok(looksLike('model', MODEL));
  assert.ok(looksLike('model', bytes('IDSQ')));
  assert.ok(looksLike('sprite', SPRITE));
  assert.ok(looksLike('sound', WAVE));
  assert.ok(looksLike('map', MAP));
  assert.ok(looksLike('wad', bytes('WAD3')));
  assert.ok(looksLike('sky', bytes('BM'), 'gfx/env/x.bmp'));
  assert.ok(looksLike('sky', Buffer.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 24, 0, 0, 0]), 'gfx/env/x.tga'));
  for (const kind of ['map', 'wad', 'model', 'sprite', 'sound', 'sky'] as const) assert.equal(looksLike(kind, PAGE, 'gfx/env/x.tga'), false, kind);
  assert.equal(looksLike('model', bytes('MZ\x90')), false);
});

test('a missing weapon model is drawn as the stock model of that weapon', () => {
  assert.equal(stockModelPath('models/kz/p_knife_gold.mdl'), 'models/p_knife.mdl');
  assert.equal(stockModelPath('models/v_ak47_red.mdl'), 'models/v_ak47.mdl');
  assert.equal(stockModelPath('models/custom/w_mp5navy.mdl'), 'models/w_mp5.mdl');
  assert.equal(stockModelPath('models/w_ak47.mdl'), null);
  assert.equal(stockModelPath('models/backweapons.mdl'), null);
  assert.equal(stockModelPath('models/p_shield.mdl'), null);
  assert.equal(teamModelPath('CT'), 'models/player/urban/urban.mdl');
  assert.equal(teamModelPath('T'), 'models/player/terror/terror.mdl');
  assert.equal(teamModelPath('SPECTATOR'), null);
  assert.equal(standIn({ path: 'models/kz/p_knife_gold.mdl', kind: 'model' }), 'p_knife.mdl');
  assert.equal(standIn({ path: 'models/player/kz/kz.mdl', kind: 'model' }), "The team's stock player model");
  assert.equal(standIn({ path: 'models/hat.mdl', kind: 'model' }), 'Not shown');
});

test('a player whose model is not there is drawn as his entity model, then the stock model of his team', () => {
  assert.deepEqual(playerModelStandIns('models/player/kz/kz.mdl', 'models/player/gign/gign.mdl', 'CT'), ['models/player/gign/gign.mdl', 'models/player/urban/urban.mdl']);
  assert.deepEqual(playerModelStandIns('models/player/kz/kz.mdl', 'models/player/kz/kz.mdl', 'T'), ['models/player/terror/terror.mdl']);
  assert.deepEqual(playerModelStandIns('models/player/urban/urban.mdl', null, 'CT'), []);
  assert.deepEqual(playerModelStandIns('models/player/kz/kz.mdl', 'models/w_ak47.mdl', 'SPEC'), []);
});

test('the list of missing files: texture files count only when the map lacks textures', () => {
  const report: ServerFilesReport = {
    address: 'http://example.net/cs',
    missing: [
      { path: 'arctic.wad', kind: 'wad', why: '', standIn: '' },
      { path: 'gfx/env/nightup.tga', kind: 'sky', why: '', standIn: '' },
      { path: 'models/kz/p_knife_gold.mdl', kind: 'model', why: '', standIn: '' },
    ],
    fetched: [],
  };
  const paths = (r: ServerFilesReport) => r.missing.map((f) => f.path);
  assert.deepEqual(paths(settleReport(report, { loaded: true, missingTextures: 0 })), ['gfx/env/nightup.tga', 'models/kz/p_knife_gold.mdl']);
  assert.deepEqual(paths(settleReport(report, { loaded: true, missingTextures: 3 })), ['arctic.wad', 'gfx/env/nightup.tga', 'models/kz/p_knife_gold.mdl']);
  assert.deepEqual(paths(settleReport(report, { loaded: false, missingTextures: 0 })), ['models/kz/p_knife_gold.mdl']);
  assert.equal(reportNote(report), '3 server files missing');
  assert.equal(reportNote({ ...report, missing: report.missing.slice(0, 1) }), '1 server file missing');
  assert.equal(reportNote({ address: '', missing: [], fetched: [{ path: 'a', bytes: 1 }, { path: 'b', bytes: 1 }] }), '2 server files fetched');
  assert.equal(reportNote({ address: '', missing: [], fetched: [] }), '');
  assert.equal(reportNote(null), '');
});

test('why a file was not fetched, as a line of the list', () => {
  assert.equal(whyText('HTTP 404'), 'Not at the address (HTTP 404)');
  assert.equal(whyText('HTTP 403'), 'The address refused (HTTP 403)');
  assert.equal(whyText('HTTP 500'), 'The address answered HTTP 500');
  assert.equal(whyText('no connection'), 'The address does not answer');
  assert.equal(whyText('not a model file'), 'Not fetched: not a model file');
});

// ------------------------------------------------------------------ addresses and paths

test('addresses of this PC and of the local network are refused', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.10', '172.16.0.1', '172.31.255.255', '169.254.1.1', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:192.168.0.1']) {
    assert.equal(content.isPublicAddress(ip), false, ip);
  }
  for (const ip of ['8.8.8.8', '74.91.113.117', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) assert.equal(content.isPublicAddress(ip), true, ip);
  for (const a of ['http://127.0.0.1:8080/cstrike', 'http://localhost/cstrike', 'http://x.localhost/', 'http://192.168.0.5/fastdl', 'http://[::1]/x',
    'ftp://example.net/', 'file:///c:/windows', 'http://user:pw@example.net/', 'not an address']) {
    assert.equal(typeof content.checkAddress(a), 'string', a);
  }
  assert.ok(content.checkAddress('http://nyc.example.net:6942/cstrike') instanceof URL);
});

test('a fetched file can only be saved under its own game path inside the folder', () => {
  assert.deepEqual(content.safeContentPath('Models\\Player\\KZ\\kz.mdl'), { rel: 'models/player/kz/kz.mdl', kind: 'model' });
  for (const p of ['../maps/a.bsp', 'maps/../../a.bsp', 'maps/..\\..\\a.bsp', 'c:/windows/a.mdl', 'models/con.mdl', 'models/a?.mdl',
    'models/x/../../../a.mdl', 'addons/x.dll', 'models/a.mdl.', 'sound/nul/x.wav', '']) {
    assert.equal(content.safeContentPath(p), null, p);
  }
});

// ------------------------------------------------------------------ fetching

let server: http.Server;
let base = '';
const asked: string[] = [];
const agents = new Set<string>();

before(async () => {
  server = http.createServer((req, res) => {
    asked.push(req.url ?? '');
    agents.add(`${req.headers['user-agent']} / ${req.headers['cache-control']}`);
    const send = (code: number, body: Buffer, headers: Record<string, string> = {}) => { res.writeHead(code, headers); res.end(body); };
    switch (req.url) {
      case '/cs/models/Player/KZ/kz.mdl': send(200, MODEL); break;
      case '/cs/sprites/kz/hit.spr': send(200, SPRITE); break;
      case '/cs/sound/kz/Head%20Shot.wav': send(200, WAVE); break;
      case '/cs/models/page.mdl': send(200, PAGE); break;
      case '/cs/models/empty.mdl': send(200, Buffer.alloc(0)); break;
      case '/cs/maps/moved.bsp': send(302, Buffer.alloc(0), { Location: '/other/moved.bsp' }); break;
      case '/other/moved.bsp': send(200, MAP); break;
      case '/cs/maps/loop.bsp': send(302, Buffer.alloc(0), { Location: '/cs/maps/loop.bsp' }); break;
      case '/cs/maps/huge.bsp': send(200, MAP, { 'Content-Length': String(200 * 1024 * 1024) }); break;
      default: send(404, Buffer.from('nope'));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/cs/`;
});

after(() => {
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const has = async (rel: string) => !!(await content.contentFile(rel)) || rel === 'models/w_ak47.mdl';

test('missing files are fetched under the name the server wrote and saved under the game path', async () => {
  const job = content.startContentJob(base, [
    { path: 'models/player/kz/kz.mdl', name: 'models/Player/KZ/kz.mdl' },
    { path: 'sprites/kz/hit.spr', name: 'sprites/kz/hit.spr' },
    { path: 'sound/kz/head shot.wav', name: 'sound/kz/Head Shot.wav' },
    { path: 'maps/moved.bsp', name: 'maps/moved.bsp' },
    { path: 'models/w_ak47.mdl', name: 'models/w_ak47.mdl' },           // a game folder has it: no request
    { path: 'models/page.mdl', name: 'models/page.mdl' },                 // a web page under a model's name
    { path: 'models/empty.mdl', name: 'models/empty.mdl' },
    { path: 'models/gone.mdl', name: 'models/gone.mdl' },
    { path: 'maps/loop.bsp', name: 'maps/loop.bsp' },
    { path: 'maps/huge.bsp', name: 'maps/huge.bsp' },
    { path: 'addons/x.dll', name: 'addons/x.dll' },                       // never a kind to fetch
    { path: 'models/a.mdl', name: 'models/b.mdl' },                       // name and path disagree
    { path: '../maps/up.bsp', name: '../maps/up.bsp' },
  ], has, { allowLocal: true });
  assert.equal(typeof job, 'object');
  if (typeof job === 'string') return;
  assert.equal(job.total, 10);
  await content.contentJobFinished(job.id);
  assert.equal(job.state, 'done');
  assert.deepEqual(job.fetched.map((f) => f.path).sort(), ['maps/moved.bsp', 'models/player/kz/kz.mdl', 'sound/kz/head shot.wav', 'sprites/kz/hit.spr']);
  const why = Object.fromEntries(job.failed.map((f) => [f.path, f.reason]));
  assert.deepEqual(why, {
    'models/page.mdl': 'not a model file',
    'models/empty.mdl': 'empty file',
    'models/gone.mdl': 'HTTP 404',
    'maps/loop.bsp': 'too many redirects',
    'maps/huge.bsp': 'larger than 64 MB',
  });
  assert.deepEqual(readFileSync(path.join(content.CONTENT_DIR, 'models', 'player', 'kz', 'kz.mdl')), MODEL);
  assert.deepEqual(readFileSync(path.join(content.CONTENT_DIR, 'maps', 'moved.bsp')), MAP);
  assert.equal(await content.contentFile('MODELS/Player/kz/KZ.mdl') !== null, true);
  // nothing is left of the refused files, and nothing was asked for that should not be
  for (const p of ['models/page.mdl', 'models/page.mdl.part', 'models/empty.mdl', 'maps/huge.bsp', 'maps/huge.bsp.part']) {
    assert.equal(existsSync(path.join(content.CONTENT_DIR, p)), false, p);
  }
  assert.equal(asked.includes('/cs/models/w_ak47.mdl'), false);
  assert.equal(asked.some((u) => /x\.dll|b\.mdl|up\.bsp/.test(u)), false);
  assert.ok(asked.includes('/cs/models/Player/KZ/kz.mdl'));
  // every request is made the way the game makes it
  assert.deepEqual([...agents], ['Half-Life / no-cache']);
  const idx = JSON.parse(readFileSync(path.join(dataDir, 'server-files.json'), 'utf8'));
  assert.equal(idx['models/player/kz/kz.mdl'].from, base.replace(/\/$/, ''));
  assert.deepEqual(await content.contentUsage(), { files: 4, bytes: MODEL.length + SPRITE.length + WAVE.length + MAP.length });
});

test('a second run asks for nothing it already has', async () => {
  asked.length = 0;
  const job = content.startContentJob(base, [{ path: 'models/player/kz/kz.mdl', name: 'models/Player/KZ/kz.mdl' }], has, { allowLocal: true });
  if (typeof job === 'string') throw new Error(job);
  await content.contentJobFinished(job.id);
  assert.deepEqual(asked, []);
  assert.deepEqual(job.fetched, []);
  assert.deepEqual(job.failed, []);
});

test('an address of this PC is refused outright, and so is a demo without one', async () => {
  assert.equal(typeof content.startContentJob(base, [{ path: 'models/x.mdl', name: 'models/x.mdl' }], has), 'string');
  assert.equal(typeof content.startContentJob('', [], has), 'string');
});

test('which files are missing is asked of the same search as the files themselves', async () => {
  assert.deepEqual(await content.missingFiles(['Models/Player/KZ/kz.mdl', 'models/w_ak47.mdl', 'sound/kz/none.wav'], has), ['sound/kz/none.wav']);
});

test('the fetched files can be deleted', async () => {
  assert.equal(await content.clearContent(), true);
  assert.deepEqual(await content.contentUsage(), { files: 0, bytes: 0 });
  assert.equal(await content.contentFile('models/player/kz/kz.mdl'), null);
});
