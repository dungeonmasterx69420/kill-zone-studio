// Match list and HLTV demo downloads from the kill-zone.net pug stats sites
// (https://nyc.kill-zone.net/stats/). The match list is read from the site's HTML table; a demo
// link serves a zip holding one HLTV .dem, which is unpacked into the download folder. A download
// can be stopped (POST /api/kz/cancel); its partial files are deleted. Quitting the program stops
// running downloads the same way (stopAllDownloads), and markers in <data>/kz-parts name the
// partial files of each running download so the next start deletes what a crash left behind.
// With KZDS_KZ_OFFLINE=1 (test runs of the installed program) kill-zone.net is never contacted.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promises as fsp, createReadStream, createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw, crc32 } from 'node:zlib';
import path from 'node:path';

export interface KzSite { id: string; name: string; url: string }
export interface KzMatch {
  site: string;
  id: number;
  date: string;          // "2026-12-05 23:46" (site time)
  map: string;
  scoreA: number;        // team that started T
  scoreB: number;
  server: string;
  demoUrls: string[];    // absolute
  pageUrl: string;
  localFile: string | null;   // downloaded .dem on this PC
}
export interface KzJob {
  id: string;
  site: string;
  match: number;
  state: 'downloading' | 'unpacking' | 'done' | 'error';
  received: number;      // bytes so far
  total: number;         // byte size once known, 0 before (or when the site does not say)
  file: string | null;
  error: string | null;  // a plain sentence; "Stopped." when the download was stopped
}

export const KZ_SITES: KzSite[] = [
  { id: 'nyc', name: 'kill-zone nyc pugs', url: 'https://nyc.kill-zone.net/stats/' },
];

import { DATA_DIR, DEFAULT_DOWNLOAD_DIR } from '../paths.ts';
import { steamId64From } from '../../src/core/steamid.ts';
import { readAccount } from '../steam.ts';
import { parseMatchStats, parsePlayerStats, type KzStatsPage } from '../../src/trainer/sitestats.ts';

const INDEX_FILE = path.join(DATA_DIR, 'killzone-downloads.json');
/** <pid>-<job id>.json per running download: { parts: [absolute .part paths] } */
const PART_MARKS = path.join(DATA_DIR, 'kz-parts');
let downloadDir = DEFAULT_DOWNLOAD_DIR;

/** Test runs: no request to kill-zone.net (empty match list, downloads fail). */
function siteOff(): boolean { return process.env.KZDS_KZ_OFFLINE === '1'; }

export function setKzDownloadDir(dir: string) { downloadDir = dir; }
export function kzDownloadDir() { return downloadDir; }

type DownloadIndex = Record<string, string>; // "nyc/12" -> absolute .dem path

async function readIndex(): Promise<DownloadIndex> {
  try {
    const idx = JSON.parse(await fsp.readFile(INDEX_FILE, 'utf8')) as unknown;
    return idx && typeof idx === 'object' && !Array.isArray(idx) ? idx as DownloadIndex : {};
  } catch { return {}; }
}
async function writeIndex(idx: DownloadIndex) {
  await fsp.mkdir(path.dirname(INDEX_FILE), { recursive: true });
  await fsp.writeFile(INDEX_FILE, JSON.stringify(idx, null, 2));
}
async function existing(file: unknown): Promise<string | null> {
  if (typeof file !== 'string' || !file.toLowerCase().endsWith('.dem')) return null;
  try { return (await fsp.stat(file)).isFile() ? file : null; } catch { return null; }
}

/** Downloaded demos that are still on disk, wherever the download folder was at the time. The demo
 *  list includes them, so they stay openable after the download folder changes. */
export async function downloadedDemoFiles(): Promise<string[]> {
  const idx = await readIndex();
  const files = await Promise.all(Object.values(idx).map((f) => existing(f)));
  return files.filter((f): f is string => !!f);
}

/** An error whose message is a plain sentence for the Open Demo dialog. */
class KzError extends Error {}

function siteById(id: string): KzSite {
  const s = KZ_SITES.find((x) => x.id === id);
  if (!s) throw new KzError(`There is no match site called "${id}".`);
  return s;
}

const LIST_TIMEOUT_MS = 20_000;
/** A download stops when the site sends nothing for this long. */
const STALL_MS = 30_000;
/** HLTV demos of a whole match are about 100 MB; anything far bigger is not a match demo. */
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
const MAX_DEMO_BYTES = 2 * 1024 * 1024 * 1024;

const NO_CONNECTION = 'kill-zone.net could not be reached. Check your internet connection.';
const BROKEN_ZIP = 'The downloaded zip file is damaged. Try again.';
/** KzJob.error of a download stopped by the player. */
export const STOPPED = 'Stopped.';

/** Plain sentence for a failed request, stream or file operation. */
function plainError(err: unknown, folder: string, what: 'download' | 'list'): string {
  if (err instanceof KzError) return err.message;
  const e = err as (Error & { code?: string; cause?: { code?: string; name?: string } }) | undefined;
  const code = e?.code ?? e?.cause?.code ?? '';
  const msg = String(e?.message ?? err);
  if (e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError') return 'kill-zone.net did not answer. Check your internet connection and try again.';
  if (code === 'ENOSPC') return `There is not enough free disk space in ${folder}.`;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return `The program cannot write to ${folder}. Choose another download folder in Settings.`;
  if (code.startsWith('Z_')) return BROKEN_ZIP;
  if (msg === 'terminated' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || e?.name === 'AbortError') {
    return what === 'download' ? 'The download was interrupted. Try again.' : 'The connection to kill-zone.net was interrupted. Try again.';
  }
  if (msg === 'fetch failed' || /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)$/.test(code)) return NO_CONNECTION;
  return `${what === 'download' ? 'The download' : 'Reading the match list'} failed (${msg.replace(/[.\s]+$/, '')}).`;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&middot;/g, '·').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}
function stripTags(s: string): string { return decodeEntities(s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')); }

let listCache: { at: number; site: string; matches: KzMatch[] } | null = null;

/** Parse the "Recent matches" table of a stats page. */
export function parseMatchTable(html: string, site: KzSite): Omit<KzMatch, 'localFile'>[] {
  const out: Omit<KzMatch, 'localFile'>[] = [];
  const rowRe = /<tr>([\s\S]*?)<\/tr>/g;
  let m: RegExpExecArray | null;
  while ((m = rowRe.exec(html))) {
    const row = m[1];
    const link = /<a href="(\/stats\/match\/(\d+))">([^<]+)<\/a>/.exec(row);
    if (!link) continue;
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
    if (cells.length < 4) continue;
    const scores = /(\d+)\s*<\/span>\s*-\s*<span[^>]*>\s*(\d+)/.exec(cells[2]) ?? /(\d+)\s*-\s*(\d+)/.exec(stripTags(cells[2]));
    const demoUrls = [...row.matchAll(/href="(\/stats\/match\/\d+\/demo\/\d+)"/g)].map((d) => new URL(d[1], site.url).href);
    out.push({
      site: site.id,
      id: Number(link[2]),
      date: decodeEntities(link[3]),
      map: stripTags(cells[1]),
      scoreA: scores ? Number(scores[1]) : 0,
      scoreB: scores ? Number(scores[2]) : 0,
      server: stripTags(cells[3]),
      demoUrls,
      pageUrl: new URL(link[1], site.url).href,
    });
  }
  return out;
}

/** `stop` ends the request early (a download that reads the list was stopped). */
export async function listMatches(siteId: string, force = false, stop?: AbortSignal): Promise<KzMatch[]> {
  const site = siteById(siteId);
  if (siteOff()) return [];
  if (!force && listCache && listCache.site === siteId && Date.now() - listCache.at < 60_000) {
    return attachLocal(listCache.matches);
  }
  let html: string;
  try {
    const timeout = AbortSignal.timeout(LIST_TIMEOUT_MS);
    const r = await fetch(site.url, { headers: { 'User-Agent': 'Kill-Zone-Demo-Studio' }, signal: stop ? AbortSignal.any([timeout, stop]) : timeout });
    if (!r.ok) throw new KzError(`${new URL(site.url).host} answered with an error (HTTP ${r.status}). Try again later.`);
    html = await r.text();
  } catch (err) {
    throw new KzError(plainError(err, downloadDir, 'list'));
  }
  const rows = parseMatchTable(html, site).map((x) => ({ ...x, localFile: null }));
  listCache = { at: Date.now(), site: siteId, matches: rows };
  return attachLocal(rows);
}

async function attachLocal(matches: KzMatch[]): Promise<KzMatch[]> {
  const idx = await readIndex();
  return Promise.all(matches.map(async (mt) => ({ ...mt, localFile: await existing(idx[`${mt.site}/${mt.id}`]) })));
}

// ------------------------------------------------------------------ match and player pages

/** One player row of a match page: the player page it links to and the name shown. */
export interface KzMatchPlayer { playerId: number; name: string; pageUrl: string }
/** What kill-zone.net says about a Steam account in one match (src/trainer/who.ts SiteLink). */
export interface KzSiteLink { site: string; match: number; pageUrl: string; name: string }

const PAGE_TIMEOUT_MS = 20_000;
/** Saved match and player pages: <data>/kz-pages/<site>-match-<id>.html, <site>-player-<id>.html. */
const PAGE_DIR = path.join(DATA_DIR, 'kz-pages');
/** Matches found for demos by their player names: { "<site>/<demo file name>": match id }, so the
 *  next time needs neither the match list nor the network. */
const DEMO_MATCHES = path.join(DATA_DIR, 'kz-demo-matches.json');

async function readDemoMatches(): Promise<Record<string, number>> {
  try {
    const j = JSON.parse(await fsp.readFile(DEMO_MATCHES, 'utf8')) as unknown;
    return j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, number> : {};
  } catch { return {}; }
}

/** The players a match page links to, in page order, each once (the page lists them in several
 *  tables). Read from the player-name cells, so a link elsewhere on the page is not a player. */
export function parseMatchPlayers(html: string, site: KzSite): KzMatchPlayer[] {
  const out: KzMatchPlayer[] = [];
  const seen = new Set<number>();
  for (const m of html.matchAll(/<td class="pl">\s*<a href="(\/stats\/player\/(\d+))">([^<]+)<\/a>/g)) {
    const id = Number(m[2]);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ playerId: id, name: decodeEntities(m[3]), pageUrl: new URL(m[1], site.url).href });
  }
  return out;
}

/** The SteamID64 a player page names in its header: the Steam profile link and the STEAM_0 text.
 *  When both are there they must name the same account; null when neither is found. */
export function parsePlayerSteamId(html: string): string | null {
  const head = /<div class="head profile">([\s\S]*?)<div class="cards/.exec(html)?.[1] ?? '';
  const profile = /href="https:\/\/steamcommunity\.com\/profiles\/(7656119\d{10})"/.exec(head)?.[1] ?? null;
  const text = steamId64From(/>\s*(STEAM_[0-5]:[01]:\d+)\s*</.exec(head)?.[1]);
  if (profile && text && profile !== text) return null;
  return profile ?? text;
}

/** A demo on disk, as the Trainer knows it: file name, map and the names its players used. */
export interface KzDemoRef { path?: string; name: string; map: string; players: string[] }

/** How many different names of `names` a match page lists for its players. */
export function namesInCommon(names: readonly string[], page: readonly KzMatchPlayer[]): number {
  const listed = new Set(page.map((p) => p.name.trim()));
  return new Set(names.map((n) => n.trim()).filter((n) => listed.has(n))).size;
}

/** Fewest player names a match page must share with a demo to be its match. */
const MATCH_NAMES = 6;
/** The site shows times in its own time zone (3 hours after the time in a nyc demo's file name),
 *  so only the day is close: matches this many hours either side of the file name's time count. */
const MATCH_HOURS = 48;

/** The match a demo on disk is from. The download index names it for a demo downloaded here.
 *  Otherwise the matches on the same map in the site's match list (near the date in the file
 *  name, when it has one) whose match page lists at least MATCH_NAMES of the demo's player names,
 *  clearly more than any other match. Null when no match is that clear. */
export async function matchOfDemo(siteId: string, demo: KzDemoRef): Promise<KzMatch | null> {
  const site = siteById(siteId);
  const idx = await readIndex();
  const wanted = demo.path ? path.normalize(demo.path).toLowerCase() : null;
  const indexed = wanted ? Object.entries(idx).find(([key, f]) => key.startsWith(`${siteId}/`) && typeof f === 'string' && path.normalize(f).toLowerCase() === wanted) : undefined;
  const found = await readDemoMatches();
  const known = indexed ? Number(indexed[0].split('/')[1]) : found[`${siteId}/${demo.name}`];
  if (Number.isInteger(known) && known > 0) {
    return { site: siteId, id: known, date: '', map: demo.map, scoreA: 0, scoreB: 0, server: '', demoUrls: [], pageUrl: new URL(`match/${known}`, site.url).href, localFile: demo.path ?? null };
  }
  const list = await listMatches(siteId);
  const stamp = demoDateStamp(demo.name);
  const at = (d: string) => Date.parse(d.replace(' ', 'T') + ':00Z');
  const near = list.filter((m) => m.map.toLowerCase() === demo.map.toLowerCase()
    && (!stamp || Math.abs(at(m.date) - at(stamp)) <= MATCH_HOURS * 3600_000));
  const scored: { m: KzMatch; n: number }[] = [];
  for (const m of near) scored.push({ m, n: namesInCommon(demo.players, parseMatchPlayers(await sitePage(site, 'match', m.id), site)) });
  scored.sort((a, b) => b.n - a.n);
  if (!scored.length || scored[0].n < MATCH_NAMES || (scored[1] && scored[1].n >= scored[0].n)) return null;
  try {
    await fsp.mkdir(path.dirname(DEMO_MATCHES), { recursive: true });
    await fsp.writeFile(DEMO_MATCHES, JSON.stringify({ ...await readDemoMatches(), [`${siteId}/${demo.name}`]: scored[0].m.id }, null, 2));
  } catch { /* found again next time */ }
  return scored[0].m;
}

/** The match date and time in a kill-zone demo file name, as the match list writes it:
 *  "remix_20261212-210757-2612122107-de_nuke.dem" (HLTV) and "kzpug-nyc-261212-2107-de_nuke.dem"
 *  (a player's own recording) both give "2026-12-12 21:07". */
export function demoDateStamp(name: string): string | null {
  const m = /-(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/.exec(name) ?? /-(\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})-/.exec(name);
  if (!m) return null;
  const [mo, d, hh, mm] = [m[2], m[3], m[4], m[5]].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
  return `20${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
}

/** A saved match or player page and when it was fetched. */
interface SavedPage { html: string; savedAt: number; fresh: boolean }

/** A match or player page: the saved copy when it is younger than `maxAgeMs`, otherwise fetched
 *  from the site (same host only) and saved. When the site cannot be reached, an older saved copy
 *  is used (fresh: false); with none the error is a plain sentence. Match pages never change once
 *  the match is over, and the Steam ID on a player page does not change either: both are read
 *  with no age limit. A player's stats change after each match: the Trainer asks for a copy at
 *  most PLAYER_PAGE_AGE old. */
async function savedPage(site: KzSite, kind: 'match' | 'player', id: number, maxAgeMs = Infinity): Promise<SavedPage> {
  const file = path.join(PAGE_DIR, `${site.id}-${kind}-${id}.html`);
  let saved: SavedPage | null = null;
  try {
    const [html, st] = await Promise.all([fsp.readFile(file, 'utf8'), fsp.stat(file)]);
    saved = { html, savedAt: st.mtimeMs, fresh: false };
    if (Date.now() - st.mtimeMs < maxAgeMs) return { ...saved, fresh: true };
  } catch { /* not saved yet */ }
  try {
    if (siteOff()) throw new KzError(NO_CONNECTION);
    const url = new URL(`${kind}/${id}`, site.url);
    if (url.host !== new URL(site.url).host) throw new KzError('That page is not on the match site.');
    let html: string;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Kill-Zone-Demo-Studio' }, redirect: 'error', signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
      if (!r.ok) throw new KzError(`${url.host} answered with an error (HTTP ${r.status}). Try again later.`);
      html = await r.text();
    } catch (err) {
      throw new KzError(plainError(err, PAGE_DIR, 'list'));
    }
    try {
      await fsp.mkdir(PAGE_DIR, { recursive: true });
      await fsp.writeFile(file, html);
    } catch { /* used without saving */ }
    return { html, savedAt: Date.now(), fresh: true };
  } catch (err) {
    if (saved) return saved;
    throw err;
  }
}
async function sitePage(site: KzSite, kind: 'match' | 'player', id: number): Promise<string> {
  return (await savedPage(site, kind, id)).html;
}

/** A player's stats change after every match: a saved player page older than this is fetched
 *  again when the Trainer opens. */
export const PLAYER_PAGE_AGE = 30 * 60_000;

/** The site's player whose page shows `steamId64`, among the players of `match`. The player
 *  named `nameHint` (the name in the demo) is tried first, so usually one page is read. */
async function sitePlayerOf(site: KzSite, matchId: number, steamId64: string, nameHint?: string): Promise<{ players: KzMatchPlayer[]; me: KzMatchPlayer | null }> {
  const players = parseMatchPlayers(await sitePage(site, 'match', matchId), site);
  const order = nameHint ? [...players].sort((a, b) => Number(b.name === nameHint) - Number(a.name === nameHint)) : players;
  for (const p of order) {
    if (parsePlayerSteamId(await sitePage(site, 'player', p.playerId)) === steamId64) return { players, me: p };
  }
  return { players, me: null };
}

/** For a demo with no Steam IDs: which name the demo's match page shows for the player page of
 *  `steamId64`. Reads the match page and the player pages it links to (saved after the first
 *  time). Answers null with a sentence when the match or the account is not found. */
export async function siteLinkFor(siteId: string, demo: KzDemoRef, steamId64: string): Promise<{ link: KzSiteLink | null; reason: string }> {
  const site = siteById(siteId);
  const match = await matchOfDemo(siteId, demo);
  if (!match) return { link: null, reason: noMatchReason() };
  const { players, me } = await sitePlayerOf(site, match.id, steamId64);
  if (me) return { link: { site: site.id, match: match.id, pageUrl: match.pageUrl, name: me.name }, reason: '' };
  return { link: null, reason: `Your Steam account is not among the ${players.length} players kill-zone.net lists for match ${match.id}.` };
}
const noMatchReason = () => `kill-zone.net lists no match that is clearly this demo's (same map and at least ${MATCH_NAMES} of its player names, among the matches its stats page lists).`;

/** What the Trainer shows from kill-zone.net for one demo. */
export interface KzTrainerStats {
  match: { id: number; pageUrl: string; page: KzStatsPage; savedAt: number } | null;
  player: { id: number; name: string; pageUrl: string; page: KzStatsPage; savedAt: number; fresh: boolean } | null;
  /** Why something is missing, as plain sentences. The Trainer works without any of it. */
  problems: string[];
}

/** The match page of a demo and the signed-in player's own page, read when the Trainer opens.
 *  Never throws: a site that cannot be reached is a sentence in `problems`. */
export async function trainerStats(siteId: string, demo: KzDemoRef, steamId64: string, nameHint?: string): Promise<KzTrainerStats> {
  const out: KzTrainerStats = { match: null, player: null, problems: [] };
  const site = siteById(siteId);
  try {
    const match = await matchOfDemo(siteId, demo);
    if (!match) { out.problems.push(noMatchReason()); return out; }
    const m = await savedPage(site, 'match', match.id);
    out.match = { id: match.id, pageUrl: match.pageUrl, page: parseMatchStats(m.html), savedAt: m.savedAt };
    const { me } = await sitePlayerOf(site, match.id, steamId64, nameHint);
    if (!me) { out.problems.push(`kill-zone.net does not list your Steam account in match ${match.id}.`); return out; }
    const p = await savedPage(site, 'player', me.playerId, PLAYER_PAGE_AGE);
    out.player = { id: me.playerId, name: me.name, pageUrl: me.pageUrl, page: parsePlayerStats(p.html), savedAt: p.savedAt, fresh: p.fresh };
    if (!p.fresh) out.problems.push(`kill-zone.net could not be reached, so your player page is the copy saved on ${new Date(p.savedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
  } catch (err) {
    out.problems.push(plainError(err, PAGE_DIR, 'list'));
  }
  return out;
}

// ------------------------------------------------------------------ zip

interface ZipEntry { name: string; method: number; crc: number; compSize: number; size: number; localOffset: number }

/** The central directory of a zip file on disk. */
async function zipEntries(file: string): Promise<ZipEntry[]> {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 22) throw new KzError(BROKEN_ZIP);
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new KzError(BROKEN_ZIP);
    const count = tail.readUInt16LE(eocd + 10);
    const dirSize = tail.readUInt32LE(eocd + 12);
    const dirOffset = tail.readUInt32LE(eocd + 16);
    if (dirOffset + dirSize > size || dirSize > 16 * 1024 * 1024) throw new KzError(BROKEN_ZIP);
    const dir = Buffer.alloc(dirSize);
    await fh.read(dir, 0, dirSize, dirOffset);
    const out: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) throw new KzError(BROKEN_ZIP);
      const nameLen = dir.readUInt16LE(p + 28);
      const extraLen = dir.readUInt16LE(p + 30);
      const commentLen = dir.readUInt16LE(p + 32);
      if (p + 46 + nameLen > dir.length) throw new KzError(BROKEN_ZIP);
      out.push({
        name: dir.toString('latin1', p + 46, p + 46 + nameLen),
        method: dir.readUInt16LE(p + 10),
        crc: dir.readUInt32LE(p + 16),
        compSize: dir.readUInt32LE(p + 20),
        size: dir.readUInt32LE(p + 24),
        localOffset: dir.readUInt32LE(p + 42),
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
  } finally {
    await fh.close();
  }
}

/** Unpacks one entry to `dest`, streaming (the inflate runs off the main thread). The output may
 *  not grow past the size in the zip directory, and its size and CRC must match it. `signal`
 *  stops it. */
async function unpackEntry(file: string, e: ZipEntry, dest: string, signal: AbortSignal): Promise<void> {
  if (e.method !== 0 && e.method !== 8) throw new KzError(`The zip file uses a packing method the program cannot read (${e.method}).`);
  if (e.size === 0xffffffff || e.compSize === 0xffffffff || e.size > MAX_DEMO_BYTES) throw new KzError('The demo in the zip file is too big to be a match demo.');
  const fh = await fsp.open(file, 'r');
  let start: number;
  let fileSize: number;
  try {
    fileSize = (await fh.stat()).size;
    const lh = Buffer.alloc(30);
    const { bytesRead } = await fh.read(lh, 0, 30, e.localOffset);
    if (bytesRead < 30 || lh.readUInt32LE(0) !== 0x04034b50) throw new KzError(BROKEN_ZIP);
    start = e.localOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  } finally {
    await fh.close();
  }
  if (start + e.compSize > fileSize) throw new KzError(BROKEN_ZIP);
  let written = 0;
  let crc = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      written += chunk.length;
      if (written > e.size) { cb(new KzError(BROKEN_ZIP)); return; }
      crc = crc32(chunk, crc);
      cb(null, chunk);
    },
  });
  const src = e.compSize > 0 ? createReadStream(file, { start, end: start + e.compSize - 1 }) : Readable.from([]);
  if (e.method === 8) await pipeline(src, createInflateRaw(), check, createWriteStream(dest), { signal });
  else await pipeline(src, check, createWriteStream(dest), { signal });
  if (written !== e.size || crc !== e.crc) throw new KzError(BROKEN_ZIP);
}

/** Only a plain file name: no folders, no drive letters, no "..". */
function safeName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  const clean = base.replace(/[<>:"|?*\x00-\x1f]/g, '_');
  if (!clean || clean === '.' || clean === '..') throw new KzError('The zip file holds a demo with an unusable file name.');
  return clean;
}

// ------------------------------------------------------------------ downloads

const jobs = new Map<string, KzJob>();

/** A download that has not ended yet. `ctrl` aborts its requests and file streams (stop, stall);
 *  `done` settles once its partial files are deleted and the job has its final state. `marker`
 *  names its partial files for cleanStaleDownloads. */
interface Run { key: string; ctrl: AbortController; stopped: boolean; done: Promise<void>; marker: string }
const runs = new Map<string, Run>(); // job id -> run

export function getJob(id: string): KzJob | null { return jobs.get(id) ?? null; }

/** Downloads that have not ended yet. */
export function activeDownloadCount(): number { return runs.size; }

export function startDownload(siteId: string, matchId: number): KzJob {
  const key = `${siteId}/${matchId}`;
  // a second request for the same match gets the running job (unless that one is being stopped)
  const running = [...jobs.values()].find((j) => `${j.site}/${j.match}` === key && (j.state === 'downloading' || j.state === 'unpacking') && !runs.get(j.id)?.stopped);
  if (running) return running;
  const job: KzJob = { id: `${siteId}-${matchId}-${jobs.size + 1}`, site: siteId, match: matchId, state: 'downloading', received: 0, total: 0, file: null, error: null };
  jobs.set(job.id, job);
  const folder = downloadDir;
  // a stopped download of this match may still be deleting its partial files, which have the
  // same names as this one's: start after it, and after the partial files of an earlier program
  // run that ended without deleting them
  const before = [cleanStaleDownloads(), ...[...runs.values()].filter((r) => r.key === key).map((r) => r.done)];
  const marker = path.join(PART_MARKS, `${process.pid}-${job.id.replace(/[^\w.-]/g, '_')}.json`);
  const run: Run = { key, ctrl: new AbortController(), stopped: false, done: Promise.resolve(), marker };
  runs.set(job.id, run);
  run.done = Promise.all(before).then(() => runDownload(job, run)).catch((err) => {
    job.state = 'error';
    job.error = run.stopped ? STOPPED : plainError(err, folder, 'download');
    if (!run.stopped && !(err instanceof KzError)) console.warn(`[kz] download of ${job.site}/${job.match} failed: ${String((err as Error)?.message ?? err)} -> ${job.error}`);
  }).finally(() => { runs.delete(job.id); });
  return job;
}

/** Stops a download: the transfer or unpacking ends, its partial files are deleted and the job ends
 *  as an error with the text STOPPED. Answers once that is done (at most 15 s). A job that has
 *  already ended stays as it is. null: no such job. */
export async function stopDownload(id: string): Promise<KzJob | null> {
  const job = jobs.get(id);
  if (!job) return null;
  const run = runs.get(id);
  if (run) await stopRuns([run], 15_000);
  return job;
}

/** Stops every running download like stopDownload (the program is quitting). Answers once their
 *  partial files are deleted, or after `waitMs`. Returns how many were stopped. */
export async function stopAllDownloads(waitMs = 5_000): Promise<number> {
  const all = [...runs.values()];
  await stopRuns(all, waitMs);
  return all.length;
}

async function stopRuns(list: Run[], waitMs: number): Promise<void> {
  if (!list.length) return;
  for (const run of list) { run.stopped = true; run.ctrl.abort(); }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(list.map((r) => r.done)), new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  clearTimeout(timer);
}

/** Deletes a partial file. Windows can refuse for a moment after the stream writing it was stopped.
 *  false: it is still there. */
async function removePart(file: string): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rm(file, { force: true });
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== 'EBUSY' && code !== 'EPERM')) {
        console.warn(`[kz] could not delete ${file}: ${(err as Error).message}`);
        return false;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/** Notes the partial files of a running download (see cleanStaleDownloads). */
async function writeMarker(run: Run, parts: string[]): Promise<void> {
  try {
    await fsp.mkdir(PART_MARKS, { recursive: true });
    await fsp.writeFile(run.marker, JSON.stringify({ parts }));
  } catch (err) {
    console.warn(`[kz] could not write ${run.marker}: ${(err as Error).message}`);
  }
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

let staleCleanup: Promise<void> | null = null;

/** Deletes the partial files named by markers of program runs that are no longer running (closed
 *  by force or crashed during a download). A file that a running program's marker also names is
 *  kept. Runs once; downloads start after it. */
export function cleanStaleDownloads(): Promise<void> {
  staleCleanup ??= (async () => {
    let names: string[] = [];
    try { names = await fsp.readdir(PART_MARKS); } catch { return; }
    const own = new Set([...runs.values()].map((r) => path.basename(r.marker)));
    const marks: { file: string; parts: string[]; live: boolean }[] = [];
    for (const n of names) {
      const pid = Number(/^(\d+)-/.exec(n)?.[1]);
      if (!n.endsWith('.json') || !pid) continue;
      const file = path.join(PART_MARKS, n);
      let parts: string[] = [];
      try {
        const j = JSON.parse(await fsp.readFile(file, 'utf8')) as { parts?: unknown };
        if (Array.isArray(j.parts)) parts = j.parts.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p) && p.toLowerCase().endsWith('.part'));
      } catch { /* unreadable marker: removed below */ }
      marks.push({ file, parts, live: pid === process.pid ? own.has(n) : processAlive(pid) });
    }
    const inUse = new Set(marks.filter((m) => m.live).flatMap((m) => m.parts.map((p) => p.toLowerCase())));
    for (const m of marks) {
      if (m.live) continue;
      let clean = true;
      for (const p of m.parts) {
        if (inUse.has(p.toLowerCase()) || !(await fsp.stat(p).then(() => true, () => false))) continue;
        if (await removePart(p)) console.log(`[kz] removed the partial file of a download that did not finish: ${p}`);
        else clean = false;
      }
      if (clean) await fsp.rm(m.file, { force: true }).catch(() => {});
    }
  })().catch((err) => { console.warn(`[kz] cleaning up partial downloads failed: ${(err as Error).message}`); });
  return staleCleanup;
}

async function runDownload(job: KzJob, run: Run) {
  // the download was stopped: end here (the caller turns any error into STOPPED)
  const checkStop = () => { if (run.stopped) throw new KzError(STOPPED); };
  checkStop();
  const site = siteById(job.site);
  const idx = await readIndex();
  const have = await existing(idx[`${job.site}/${job.match}`]);
  if (have) { job.file = have; job.state = 'done'; return; }
  if (siteOff()) throw new KzError('Test run: kill-zone.net is not contacted.');

  const matches = await listMatches(job.site, false, run.ctrl.signal);
  checkStop();
  const match = matches.find((x) => x.id === job.match);
  const url = match?.demoUrls[0] ?? new URL(`match/${job.match}/demo/1`, site.url).href;
  if (new URL(url).host !== new URL(site.url).host) throw new KzError('The demo link of this match points to another site.');

  // no answer for LIST_TIMEOUT_MS, or no data for STALL_MS once the download runs: give up
  const ctrl = run.ctrl;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stalled = false;
  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { stalled = true; ctrl.abort(); }, ms);
  };
  const dir = downloadDir;
  let zipPath: string | null = null;
  let demPart: string | null = null;
  try {
    arm(LIST_TIMEOUT_MS);
    const r = await fetch(url, { headers: { 'User-Agent': 'Kill-Zone-Demo-Studio' }, signal: ctrl.signal });
    if (r.status === 404) throw new KzError('kill-zone.net has no demo file for this match.');
    if (!r.ok || !r.body) throw new KzError(`kill-zone.net answered with an error (HTTP ${r.status}). Try again later.`);
    // with a Content-Encoding the length is that of the packed bytes, not of what arrives here
    job.total = r.headers.get('content-encoding') ? 0 : Number(r.headers.get('content-length') ?? 0);
    if (job.total > MAX_DOWNLOAD_BYTES) throw new KzError('The demo file on the site is too big to be a match demo.');
    const disp = r.headers.get('content-disposition') ?? '';
    const fname = safeName(/filename="?([^";]+)"?/.exec(disp)?.[1] ?? `${job.site}-match-${job.match}.zip`);

    await fsp.mkdir(dir, { recursive: true });
    zipPath = path.join(dir, fname + '.part');
    await writeMarker(run, [zipPath]);
    arm(STALL_MS);
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        job.received += chunk.length;
        if (job.received > MAX_DOWNLOAD_BYTES) { cb(new KzError('The demo file on the site is too big to be a match demo.')); return; }
        arm(STALL_MS);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(r.body as never), counter, createWriteStream(zipPath));
    } catch (err) {
      if (stalled) throw new KzError(`The download stopped: kill-zone.net sent nothing for ${STALL_MS / 1000} seconds. Try again.`);
      throw err;
    }
    if (timer) clearTimeout(timer);
    checkStop();
    if (job.total && job.received !== job.total) throw new KzError('The download was interrupted. Try again.');

    job.state = 'unpacking';
    const head = Buffer.alloc(8);
    const fh = await fsp.open(zipPath, 'r');
    const { bytesRead } = await fh.read(head, 0, 8, 0).finally(() => fh.close());
    let demFile: string;
    if (bytesRead >= 4 && head.readUInt32LE(0) === 0x04034b50) {
      const entries = (await zipEntries(zipPath)).filter((e) => e.name.toLowerCase().endsWith('.dem'));
      if (!entries.length) throw new KzError('The zip file from the site holds no demo.');
      demFile = path.join(dir, safeName(entries[0].name));
      demPart = demFile + '.part';
      await writeMarker(run, [zipPath, demPart]);
      await unpackEntry(zipPath, entries[0], demPart, ctrl.signal);
      // last point where a stop counts; after the rename the demo is complete and kept
      checkStop();
      await fsp.rename(demPart, demFile);
      demPart = null;
    } else if (bytesRead >= 6 && head.toString('latin1', 0, 6) === 'HLDEMO') {
      demFile = path.join(dir, safeName(fname.replace(/\.zip$/i, '') + (fname.toLowerCase().endsWith('.dem') ? '' : '.dem')));
      checkStop();
      await fsp.rename(zipPath, demFile);
      zipPath = null;
    } else if (!bytesRead) {
      throw new KzError('kill-zone.net sent an empty file. Try again later.');
    } else {
      throw new KzError('kill-zone.net sent something that is neither a zip file nor a demo.');
    }
    const idx2 = await readIndex();
    idx2[`${job.site}/${job.match}`] = demFile;
    await writeIndex(idx2);
    job.file = demFile;
    job.state = 'done';
  } catch (err) {
    if (stalled && !(err instanceof KzError)) throw new KzError('kill-zone.net did not answer. Check your internet connection and try again.');
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    // the zip is not kept, and nothing half-written stays in the download folder; the marker stays
    // when a file could not be deleted, so the next start tries again
    let clean = true;
    if (zipPath) clean = (await removePart(zipPath)) && clean;
    if (demPart) clean = (await removePart(demPart)) && clean;
    if (clean) await fsp.rm(run.marker, { force: true }).catch(() => {});
  }
}

// ------------------------------------------------------------------ routes

function json(res: ServerResponse, code: number, body: unknown) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** GET /api/kz/sites, GET /api/kz/matches?site=nyc[&refresh=1], POST /api/kz/download?site=nyc&id=12,
 *  GET /api/kz/job?id=, POST /api/kz/cancel?id=,
 *  GET /api/kz/sitelink?site=nyc&name=<demo file name>&map=<map>&player=<name>...[&path=<demo path>],
 *  GET /api/kz/trainer?site=nyc&name=&map=&player=...[&path=][&me=<name in the demo>] */
export async function killzoneRoutes(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith('/api/kz/')) return false;
  try {
    const site = url.searchParams.get('site') ?? 'nyc';
    switch (url.pathname) {
      case '/api/kz/sites':
        json(res, 200, KZ_SITES);
        return true;
      case '/api/kz/matches':
        json(res, 200, await listMatches(site, url.searchParams.get('refresh') === '1'));
        return true;
      case '/api/kz/download': {
        if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
        // JSON only, so a page on another site cannot start downloads without a CORS preflight
        if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) { json(res, 415, { error: 'The body must be JSON (Content-Type: application/json)' }); return true; }
        const id = Number(url.searchParams.get('id'));
        if (!Number.isInteger(id) || id <= 0) { json(res, 400, { error: 'bad match id' }); return true; }
        json(res, 200, startDownload(site, id));
        return true;
      }
      case '/api/kz/sitelink': {
        // the signed-in account is read here, so the page never sends it
        const steamId64 = await readAccount();
        if (!steamId64) { json(res, 409, { error: 'Sign in with Steam first.' }); return true; }
        const name = url.searchParams.get('name') ?? '';
        const map = url.searchParams.get('map') ?? '';
        if (!name || !map) { json(res, 400, { error: 'name and map are needed' }); return true; }
        json(res, 200, await siteLinkFor(site, { path: url.searchParams.get('path') ?? undefined, name, map, players: url.searchParams.getAll('player').slice(0, 64) }, steamId64));
        return true;
      }
      case '/api/kz/trainer': {
        // the match page and the signed-in player's page, read when the Trainer opens
        const steamId64 = await readAccount();
        if (!steamId64) { json(res, 409, { error: 'Sign in with Steam first.' }); return true; }
        const name = url.searchParams.get('name') ?? '';
        const map = url.searchParams.get('map') ?? '';
        if (!name || !map) { json(res, 400, { error: 'name and map are needed' }); return true; }
        const demo = { path: url.searchParams.get('path') ?? undefined, name, map, players: url.searchParams.getAll('player').slice(0, 64) };
        json(res, 200, await trainerStats(site, demo, steamId64, url.searchParams.get('me') ?? undefined));
        return true;
      }
      case '/api/kz/job': {
        const job = getJob(url.searchParams.get('id') ?? '');
        json(res, job ? 200 : 404, job ?? { error: 'no such job' });
        return true;
      }
      case '/api/kz/cancel': {
        if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
        // JSON only, like /api/kz/download
        if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) { json(res, 415, { error: 'The body must be JSON (Content-Type: application/json)' }); return true; }
        const job = await stopDownload(url.searchParams.get('id') ?? '');
        json(res, job ? 200 : 404, job ?? { error: 'no such job' });
        return true;
      }
    }
    json(res, 404, { error: 'unknown endpoint' });
    return true;
  } catch (err) {
    json(res, 502, { error: plainError(err, downloadDir, 'list') });
    return true;
  }
}
