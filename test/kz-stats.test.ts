// kill-zone.net stats pages (src/trainer/sitestats.ts), the demo against the site
// (src/trainer/sitecompare.ts) and the Trainer's site lookup from saved pages
// (server/sources/killzone.ts trainerStats). Real pages with made-up names and Steam IDs in
// test/fixtures/killzone, plus copies with a section missing and with changed markup. No network.
//   node test/kz-stats.test.ts
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aimTable, cellNumbers, MATCH_SECTIONS, parseMatchStats, parsePlayerStats, statCell, type KzCell, type KzStatsPage } from '../src/trainer/sitestats.ts';
import { compareWithSite } from '../src/trainer/sitecompare.ts';
import { TrainerContext } from '../src/trainer/context.ts';
import { done, fakeTimeline, kill, round, test } from './trainer-fake.ts';

const fixture = (f: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', 'killzone', f), 'utf8');
const value = (page: KzStatsPage, section: string, column: string, player: number | null): KzCell => {
  const c = statCell(page, section, column, player);
  if (!('cell' in c)) throw new Error(c.missing);
  return c.cell;
};
const missing = (page: KzStatsPage, section: string, column: string, player: number | null): string => {
  const c = statCell(page, section, column, player);
  return 'missing' in c ? c.missing : '';
};

test('cell numbers: units, signs, pairs, and "-" is no data', () => {
  assert.deepEqual(cellNumbers('13'), [13]);
  assert.deepEqual(cellNumbers('46.2%'), [46.2]);
  assert.deepEqual(cellNumbers('2 (12%)'), [2, 12]);
  assert.deepEqual(cellNumbers('86% (7)'), [86, 7]);
  assert.deepEqual(cellNumbers('0/5'), [0, 5]);
  assert.deepEqual(cellNumbers('$3542'), [3542]);
  assert.deepEqual(cellNumbers('-4.5'), [-4.5]);
  assert.deepEqual(cellNumbers('+11.4'), [11.4]);
  assert.deepEqual(cellNumbers('8 - 16'), [8, 16]);
  assert.deepEqual(cellNumbers('325.8ms'), [325.8]);
  assert.deepEqual(cellNumbers('68.3 / 190.0 / 101.2'), [68.3, 190, 101.2]);
  assert.equal(cellNumbers('-'), null);
  assert.equal(cellNumbers(''), null);
  assert.equal(cellNumbers('n/a'), null);
});

test('match page: every section, read by heading and column text', () => {
  const p = parseMatchStats(fixture('match-1.html'));
  assert.deepEqual(p.problems, []);
  for (const s of MATCH_SECTIONS) assert.ok(p.sections[s], s);
  assert.equal(p.headline, 'de_dust2 · 2026-12-03 22:34 · new york');
  assert.equal(p.sections.Scoreboard.tables.length, 2, 'one scoreboard table per team');
  assert.equal(value(p, 'Scoreboard', 'K', 2).text, '13');
  assert.equal(value(p, 'Scoreboard', 'K', 1).text, '26', 'the other team\'s table');
  assert.deepEqual(value(p, 'Scoreboard', 'Impact', 1).nums, [11.4]);
  assert.equal(p.sections.Scoreboard.tables[0].columnTitles.Impact, 'Win probability added per round, percentage points');
  assert.deepEqual(value(p, 'Duels', 'Deaths traded', 2).nums, [2, 12]);
  assert.deepEqual(value(p, 'Utility', 'HE', 2).nums, [13]);
  // "-" is no data, never zero
  const reload = statCell(p, 'Misc', 'Died reloading', 2);
  assert.ok('cell' in reload && reload.cell.nums === null && reload.cell.text === '-');
  // Misc lists 9 of the 10 players
  assert.match(missing(p, 'Misc', 'Died reloading', 9999), /no row for this player/);
  assert.match(missing(p, 'Duels', 'Nope', 2), /no "Nope" column/);
});

test('a second real match page reads the same way', () => {
  const p = parseMatchStats(fixture('match-43.html'));
  assert.deepEqual(p.problems, []);
  assert.match(p.headline, /^de_nuke · 2026-12-13 00:08/);
  assert.equal(p.sections.Scoreboard.tables.flatMap((t) => t.rows).length, 10);
});

test('a section missing: reported, and every other section still read', () => {
  const p = parseMatchStats(fixture('match-1-no-duels.html'));
  assert.deepEqual(p.problems, ['The page has no Duels section.']);
  assert.match(missing(p, 'Duels', 'Untraded deaths', 2), /no Duels section/);
  assert.equal(value(p, 'Weapons', 'Kills', 4).text, '24');
});

test('changed markup: columns found by header text, a section that cannot be read is reported', () => {
  const p = parseMatchStats(fixture('match-1-changed.html'));
  assert.deepEqual(p.problems, ['The Bomb section could not be read.']);
  // Kills moved to the front of the Weapons table, cells have new attributes
  assert.equal(p.sections.Weapons.tables[0].columns[1], 'Kills');
  assert.equal(value(p, 'Weapons', 'Kills', 4).text, '24');
  assert.equal(value(p, 'Weapons', 'Shots', 4).text, '476');
  // a new column at the front of Utility moves nothing
  assert.equal(value(p, 'Utility', 'HE', 2).text, '13');
  assert.equal(value(p, 'Utility', 'Decoys', 2).text, '7');
  assert.equal(value(p, 'Economy', 'Spent', 6).text, parseMatchStats(fixture('match-1.html')).sections.Economy.tables[0].rows.find((r) => r.player?.id === 6)!.cells.Spent.text);
});

test('player page: summary cards, the Aim table and how many matches it covers', () => {
  const p = parsePlayerStats(fixture('player-1.html'));
  assert.deepEqual(p.problems, []);
  assert.equal(p.headline, 'Player 1');
  assert.equal(p.sections.Summary.cards['K/D'].text, '0.72');
  assert.match(p.sections.Summary.cards['K/D'].title ?? '', /kills, .* deaths/);
  const a = aimTable(p);
  assert.ok('rows' in a);
  assert.equal(a.note, 'Average of the last 20 analyzed matches.');
  assert.equal(a.matches, 20);
  assert.match(a.pctMeaning, /worse value/);
  assert.equal(a.rows.length, 26);
  const r = a.rows[0];
  assert.equal(r.name, 'Reaction to first shot');
  assert.match(r.definition, /first shot aimed at them/);
  assert.equal(r.avg.text, '393.6ms');
  assert.equal(r.n, 1382);
  assert.equal(r.pct, 44);
  assert.equal(r.trend?.length, 20);
  assert.ok(r.trend!.every((v) => v >= 0 && v <= 1) && r.trend!.includes(0) && r.trend!.includes(1));
  // a row the site has no percentile for
  assert.equal(a.rows.find((x) => x.name === 'Spraying while crouched')?.pct, null);
});

test('player page with the Aim columns moved and no note: same values, unknown coverage', () => {
  const a = aimTable(parsePlayerStats(fixture('player-1-changed.html')));
  const b = aimTable(parsePlayerStats(fixture('player-1.html')));
  assert.ok('rows' in a && 'rows' in b);
  assert.deepEqual(a.rows.map((r) => [r.avg.text, r.n, r.pct]), b.rows.map((r) => [r.avg.text, r.n, r.pct]));
  assert.equal(a.matches, null);
  assert.equal(a.note, '');
});

test('a player with one analysed match', () => {
  const a = aimTable(parsePlayerStats(fixture('player-2.html')));
  assert.ok('rows' in a);
  assert.equal(a.matches, 1);
  assert.equal(a.rows[0].trend, null, 'no chart for one match');
});

// ------------------------------------------------------------------ demo next to site

test('the demo and the site side by side, each with its own number', () => {
  // ME = slot 6 (CT); site row: player 2 of match 1 (13 kills, 17 deaths, 46.2% HS, 15 untraded)
  const R = round({ number: 1 });
  const tl = fakeTimeline({
    rounds: [R],
    kills: [
      kill(220, 6, 1, { headshot: true }), kill(230, 6, 2),
      kill(240, 3, 6),                       // traded: 7 kills 3 two seconds later
      kill(242, 7, 3),
    ],
  });
  const rows = compareWithSite(new TrainerContext({ tl, slot: 6, map: null, labels: null }), parseMatchStats(fixture('match-1.html')), 2);
  const row = (w: string) => rows.find((r) => r.what === w)!;
  const k = row('Kills');
  assert.ok('where' in k.site);
  assert.deepEqual([k.demo.value, k.site.value, k.agree], [2, 13, false]);
  assert.match(k.site.where, /kill-zone\.net, Scoreboard, "K"/);
  assert.equal(row('Headshot kills').demo.text, '50.0%');
  assert.equal(row('Headshot kills').demo.note, 'of 2 kills');
  assert.equal(row('Deaths traded').demo.value, 1);
  assert.equal(row('Untraded deaths').demo.value, 0);
  // "-" on the site: no data, not zero, and no verdict
  const held = row('Died holding a grenade');
  assert.equal('text' in held.site && held.site.text, 'no data');
  assert.equal(held.agree, null);
  // no labels given: reloads are not checked on the demo side
  assert.equal(row('Died reloading').demo.text, 'not checked');
  // the site page without a Duels section
  const noDuels = compareWithSite(new TrainerContext({ tl, slot: 6, map: null, labels: null }), parseMatchStats(fixture('match-1-no-duels.html')), 2);
  const u = noDuels.find((r) => r.what === 'Untraded deaths')!;
  assert.ok('missing' in u.site);
  assert.equal(u.agree, null);
  assert.equal(u.demo.value, 0, 'the demo side is still shown');
});

test('kills after the round was won still count, like in the game and on the site', () => {
  const R1 = round({ number: 1 });                 // 200 .. 320
  const R2 = round({ number: 2, startTime: 330 });
  const tl = fakeTimeline({ rounds: [R1, R2], kills: [kill(323, 6, 1)] });
  const rows = compareWithSite(new TrainerContext({ tl, slot: 6, map: null, labels: null }), parseMatchStats(fixture('match-1.html')), 2);
  assert.equal(rows.find((r) => r.what === 'Kills')!.demo.value, 1);
});

// ------------------------------------------------------------------ the Trainer's lookup, offline

const data = mkdtempSync(path.join(os.tmpdir(), 'kzds-stats-test-'));
process.env.KZDS_DATA_DIR = data;
process.env.KZDS_KZ_OFFLINE = '1';
const kz = await import('../server/sources/killzone.ts');

// test() does not wait for promises: this one is awaited here
async function offlineLookup(): Promise<void> {
  mkdirSync(path.join(data, 'kz-pages'), { recursive: true });
  writeFileSync(path.join(data, 'kz-pages', 'nyc-match-1.html'), fixture('match-1.html'));
  writeFileSync(path.join(data, 'kz-pages', 'nyc-player-2.html'), fixture('player-2.html'));
  writeFileSync(path.join(data, 'kz-demo-matches.json'), JSON.stringify({ 'nyc/m1.dem': 1 }));
  const demo = { name: 'm1.dem', map: 'de_dust2', players: [] };
  const fresh = await kz.trainerStats('nyc', demo, '76561197962265731', 'Player 2');
  assert.deepEqual(fresh.problems, []);
  assert.equal(fresh.match?.id, 1);
  assert.equal(fresh.player?.id, 2);
  assert.equal(fresh.player?.fresh, true);
  assert.ok('rows' in aimTable(fresh.player!.page));
  // the player page is two hours old and the site cannot be reached: the saved copy, with a note
  const old = (Date.now() - 2 * 3600_000) / 1000;
  utimesSync(path.join(data, 'kz-pages', 'nyc-player-2.html'), old, old);
  const stale = await kz.trainerStats('nyc', demo, '76561197962265731', 'Player 2');
  assert.equal(stale.player?.fresh, false);
  assert.match(stale.problems.join(' '), /could not be reached, so your player page is the copy saved on/);
  // nothing saved for another demo: sentences, no error
  const none = await kz.trainerStats('nyc', { name: 'other.dem', map: 'de_dust2', players: ['a'] }, '76561197962265731');
  assert.equal(none.match, null);
  assert.match(none.problems[0], /no match that is clearly/);
}
const OFFLINE = 'offline with saved pages: match and player page from disk, an old player page says so';
try { await offlineLookup(); console.log(`ok    ${OFFLINE}`); } catch (e) {
  console.log(`FAIL  ${OFFLINE}\n      ${(e as Error).message}`);
  process.exitCode = 1;
}

done();
