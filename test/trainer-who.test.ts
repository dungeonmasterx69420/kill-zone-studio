// Which player of a demo is the signed-in account (src/trainer/who.ts), Steam ID forms
// (src/core/steamid.ts) and the kill-zone.net pages used when a demo has no Steam IDs
// (server/sources/killzone.ts), read from saved pages. No network.  node test/trainer-who.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlayerInfo } from '../src/contract/types.ts';
import { sameSteamAccount, steamId64From, steamIdFrom64 } from '../src/core/steamid.ts';
import { findSignedInPlayer } from '../src/trainer/who.ts';

process.env.KZDS_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'kzds-who-test-'));
process.env.KZDS_KZ_OFFLINE = '1';
const kz = await import('../server/sources/killzone.ts');
const SITE = kz.KZ_SITES[0];
const fixture = (f: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', 'killzone', f), 'utf8');

const ME = '76561197984957085';          // STEAM_0:1:12345678
const player = (slot: number, name: string, steamId: string | null, over: Partial<PlayerInfo> = {}): PlayerInfo => ({
  slot, userId: 100 + slot, name, steamId, team: slot % 2 ? 'T' : 'CT', isRecorder: false, isBot: false, model: 'gign',
  names: [{ time: 0, name }], teams: [], coverage: 1, ...over,
});

test('Steam ID forms', () => {
  assert.equal(steamIdFrom64(ME), 'STEAM_0:1:12345678');
  assert.equal(steamId64From('STEAM_0:1:12345678'), ME);
  assert.equal(steamId64From('STEAM_1:1:12345678'), ME);
  assert.equal(steamId64From('STEAM_0:2:1'), null);
  assert.equal(steamId64From('76561197984957085'), null);
  assert.equal(steamIdFrom64('123'), null);
  assert.ok(sameSteamAccount('STEAM_0:1:12345678', ME));
  assert.ok(sameSteamAccount('STEAM_1:1:12345678', 'STEAM_0:1:12345678'));
  assert.ok(!sameSteamAccount('STEAM_0:0:12345678', ME));
  assert.ok(!sameSteamAccount(null, null));
});

test('found by the Steam ID in the demo', () => {
  const r = findSignedInPlayer([player(1, 'a', 'STEAM_0:0:1'), player(5, 'alex', 'STEAM_0:1:12345678')], ME);
  assert.equal(r.kind, 'found');
  assert.equal(r.kind === 'found' && r.slot, 5);
  assert.equal(r.kind === 'found' && r.via, 'steam-id');
});

test('a reconnect gives two slots with the same ID: the one seen most', () => {
  const r = findSignedInPlayer([player(3, 'alex', 'STEAM_0:1:12345678', { coverage: 0.2 }), player(7, 'alex', 'STEAM_0:1:12345678', { coverage: 0.8 })], ME);
  assert.equal(r.kind === 'found' && r.slot, 7);
});

test('not in the demo: the demo has Steam IDs and none is yours, even with the same name', () => {
  const r = findSignedInPlayer([player(1, 'alex', 'STEAM_0:1:4242'), player(2, 'b', 'STEAM_0:0:2')], ME);
  assert.equal(r.kind, 'not-in-demo');
  assert.match(r.kind === 'not-in-demo' ? r.detail : '', /None of the 2 players .*\(STEAM_0:1:12345678\)/);
  // the site is not asked when the demo has IDs, so a site link changes nothing
  const s = findSignedInPlayer([player(1, 'alex', 'STEAM_0:1:4242')], ME, { site: 'nyc', match: 1, pageUrl: '', name: 'alex' });
  assert.equal(s.kind, 'not-in-demo');
});

test('no Steam IDs in the demo: a name alone is never enough', () => {
  const players = [player(1, 'alex', null), player(2, 'b', null)];
  assert.equal(findSignedInPlayer(players, ME).kind, 'no-steam-ids');
  const why = findSignedInPlayer(players, ME, 'kill-zone.net has no match that this demo is clearly from.');
  assert.equal(why.kind, 'no-steam-ids');
  assert.match(why.kind === 'no-steam-ids' ? why.detail : '', /clearly from/);
});

test('no Steam IDs in the demo: the site link names exactly one player', () => {
  const link = { site: 'nyc', match: 1, pageUrl: 'https://nyc.kill-zone.net/stats/match/1', name: 'alex' };
  const r = findSignedInPlayer([player(1, 'other', null), player(4, 'alex', null), player(6, 'alex', null, { isBot: true })], ME, link);
  assert.equal(r.kind, 'found');
  assert.equal(r.kind === 'found' && r.slot, 4);
  assert.equal(r.kind === 'found' && r.via, 'site');
  // a name used earlier in the demo counts
  const renamed = player(9, 'alex2', null, { names: [{ time: 0, name: 'alex' }, { time: 50, name: 'alex2' }] });
  assert.equal(findSignedInPlayer([renamed], ME, link).kind, 'found');
  // two players used it: not decided
  const two = findSignedInPlayer([player(1, 'alex', null), player(2, 'alex', null)], ME, link);
  assert.equal(two.kind, 'no-steam-ids');
  // nobody used it
  assert.equal(findSignedInPlayer([player(1, 'x', null)], ME, link).kind, 'no-steam-ids');
});

test('match page: the ten players, each once, by their player-name cells', () => {
  const players = kz.parseMatchPlayers(fixture('match-1.html'), SITE);
  assert.equal(players.length, 10);
  assert.deepEqual(players.map((p) => p.playerId).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const two = players.find((p) => p.playerId === 2)!;
  assert.equal(two.name, 'Player 2');
  assert.equal(two.pageUrl, 'https://nyc.kill-zone.net/stats/player/2');
  // changed markup (no player-name cells): no players rather than wrong ones
  assert.deepEqual(kz.parseMatchPlayers(fixture('match-1.html').replace(/class="pl"/g, 'class="name"'), SITE), []);
});

test('player page: the Steam ID in the header', () => {
  const html = fixture('player-2.html');
  const id = kz.parsePlayerSteamId(html);
  assert.equal(id, '76561197962265731');
  assert.equal(steamIdFrom64(id), 'STEAM_0:1:1000001');
  // only the profile link, or only the STEAM_0 text
  assert.equal(kz.parsePlayerSteamId(html.replace(/>STEAM_0:1:1000001</, '><')), id);
  assert.equal(kz.parsePlayerSteamId(html.replace(/steamcommunity\.com\/profiles\/\d+/, 'example.com/')), id);
  // the two disagree: no answer
  assert.equal(kz.parsePlayerSteamId(html.replace(/>STEAM_0:1:1000001</, '>STEAM_0:0:5<')), null);
  // header missing
  assert.equal(kz.parsePlayerSteamId(html.replace('<div class="head profile">', '<div class="head">')), null);
});

test('names a match page shares with a demo', () => {
  const page = kz.parseMatchPlayers(fixture('match-1.html'), SITE);
  assert.equal(kz.namesInCommon(['Player 1', 'Player 2', 'Player 2', ' Player 3 ', 'nobody'], page), 3);
  assert.equal(kz.namesInCommon([], page), 0);
});

test('match date and time from a demo file name', () => {
  assert.equal(kz.demoDateStamp('remix_20261212-210757-2612122107-de_nuke.dem'), '2026-12-12 21:07');
  assert.equal(kz.demoDateStamp('kzpug-nyc-261212-2107-de_nuke.dem'), '2026-12-12 21:07');
  assert.equal(kz.demoDateStamp('remix_20261203-193432-2612031934-de_dust2.dem'), '2026-12-03 19:34');
  assert.equal(kz.demoDateStamp('my-demo.dem'), null);
  assert.equal(kz.demoDateStamp('x-2613122107-de_nuke.dem'), null);
});

test('offline: the site lookup says kill-zone.net could not be reached', async () => {
  // KZDS_KZ_OFFLINE=1 gives an empty match list, so no match is found and nothing is fetched
  const r = await kz.siteLinkFor('nyc', { name: 'kzpug-nyc-261212-2107-de_nuke.dem', map: 'de_nuke', players: ['a', 'b'] }, ME);
  assert.equal(r.link, null);
  assert.match(r.reason, /no match that is clearly/);
});

test('offline after the first time: the saved match and pages answer without the network', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const data = process.env.KZDS_DATA_DIR!;
  mkdirSync(path.join(data, 'kz-pages'), { recursive: true });
  writeFileSync(path.join(data, 'kz-pages', 'nyc-match-1.html'), fixture('match-1.html'));
  // the other nine player pages are missing: an offline lookup that needs one fails plainly
  writeFileSync(path.join(data, 'kz-pages', 'nyc-player-2.html'), fixture('player-2.html'));
  writeFileSync(path.join(data, 'kz-demo-matches.json'), JSON.stringify({ 'nyc/old-demo.dem': 1 }));
  const players = kz.parseMatchPlayers(fixture('match-1.html'), SITE);
  // player 2 comes after other players on the page: put its page first by asking for the first player's account
  const first = players[0].playerId;
  writeFileSync(path.join(data, 'kz-pages', `nyc-player-${first}.html`), fixture('player-2.html'));
  const r = await kz.siteLinkFor('nyc', { name: 'old-demo.dem', map: 'de_dust2', players: [] }, '76561197962265731');
  assert.deepEqual(r.link, { site: 'nyc', match: 1, pageUrl: 'https://nyc.kill-zone.net/stats/match/1', name: players[0].name });
  await assert.rejects(kz.siteLinkFor('nyc', { name: 'old-demo.dem', map: 'de_dust2', players: [] }, '76561197960000000'), /could not be reached/);
});
