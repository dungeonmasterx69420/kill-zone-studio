// kill-zone.net stats pages read into plain data (docs/DESIGN.md, "kill-zone.net stats").
// A match page (/stats/match/<id>) has a scoreboard and the sections Sides, Rounds, Damage, Duels,
// Weapons, Utility, Economy, Bomb and Misc; a player page (/stats/player/<id>) has summary cards
// and sections such as Aim, Duels and Utility. Sections are found by their heading text and
// columns by their header text, never by position, so a moved or added column changes nothing.
// Each section is read on its own: one the site dropped or changed is reported and the rest
// still read. A "-" cell means the site has no data for it, never zero.
// Pure string work: runs in the page and in Node.

/** One table cell: the text as the site shows it and the numbers in it ("1 (6%)" -> [1, 6],
 *  "86% (7)" -> [86, 7], "1/3" -> [1, 3], "$3542" -> [3542], "+11.4" -> [11.4]). `nums` is null
 *  when the site shows no data ("-" or nothing). */
export interface KzCell { text: string; nums: number[] | null; title?: string }

export interface KzRow {
  /** Text of the first cell (a player name, a weapon, "Reaction to first shot", ...). */
  label: string;
  /** Hover text of the first cell: on the Aim table, the site's definition of the measure. */
  labelTitle?: string;
  /** The player the row links to, if any. */
  player?: { id: number; name: string };
  /** Cells by column header text. */
  cells: Record<string, KzCell>;
  /** Trend column: the small chart's points, oldest first, 0 = lowest and 1 = highest value
   *  in the chart. Null when the row has no chart. */
  trend?: number[] | null;
}

export interface KzTable {
  /** Header texts in page order (the first one may be "", "Player" or "Team A · won"). */
  columns: string[];
  /** Header hover texts (the site's definitions), by header text. */
  columnTitles: Record<string, string>;
  rows: KzRow[];
}

export interface KzSection {
  heading: string;
  /** The site's notes under the heading ("Average of the last 20 analyzed matches."). */
  notes: string[];
  tables: KzTable[];
  /** Summary cards ("0.99 Rating"): value cell by label. */
  cards: Record<string, KzCell>;
}

export interface KzStatsPage {
  kind: 'match' | 'player';
  /** Sections by heading. The match page's scoreboard (before the first heading) is
   *  "Scoreboard"; the player page's cards before the first heading are "Summary". */
  sections: Record<string, KzSection>;
  /** Expected sections the page does not have, and sections that could not be read, as plain
   *  sentences. */
  problems: string[];
  /** Match page: "de_dust2 · 2026-12-03 22:34 · new york"; player page: the player's name. */
  headline: string;
}

export const MATCH_SECTIONS = ['Scoreboard', 'Sides', 'Rounds', 'Damage', 'Duels', 'Weapons', 'Utility', 'Economy', 'Bomb', 'Misc'] as const;
export const PLAYER_SECTIONS = ['Summary', 'Aim', 'Duels', 'Utility', 'Misc'] as const;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', nbsp: ' ', deg: '°' };
export function decodeHtml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
const text = (html: string) => decodeHtml(html.replace(/<svg[\s\S]*?<\/svg>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag);
  return m ? decodeHtml(m[1]) : undefined;
};

/** The numbers in a cell's text; null when the site shows no data. A minus is a sign only when
 *  it touches the digits ("-3"), so "8 - 16" is two numbers 8 and 16. */
export function cellNumbers(t: string): number[] | null {
  const s = t.trim();
  if (!s || /^[-\u2013]$/.test(s) || s === 'n/a') return null;
  const nums = [...s.matchAll(/(?<![\d.])-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  return nums.length ? nums : null;
}

function cell(tdOpen: string, inner: string): KzCell {
  const t = text(inner);
  const c: KzCell = { text: t, nums: cellNumbers(t) };
  const title = attr(tdOpen, 'title');
  if (title) c.title = title;
  return c;
}

/** The Trend chart of a row: its polyline points as 0..1 (1 = highest point drawn). */
function trendOf(inner: string): number[] | null {
  const svg = /<svg[^>]*viewBox="0 0 [\d.]+ ([\d.]+)"[^>]*>([\s\S]*?)<\/svg>/i.exec(inner);
  if (!svg) return null;
  const pts = /points="([^"]*)"/.exec(svg[2]);
  if (!pts) return null;
  const ys = pts[1].trim().split(/\s+/).map((p) => Number(p.split(',')[1])).filter(Number.isFinite);
  if (ys.length < 2) return null;
  const lo = Math.min(...ys), hi = Math.max(...ys);
  // SVG y grows downwards: the highest value is the smallest y
  return ys.map((y) => (hi === lo ? 0.5 : (hi - y) / (hi - lo)));
}

export function parseTable(html: string): KzTable {
  const rowsHtml = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  const head = rowsHtml.find((r) => /<th\b/i.test(r));
  if (!head) throw new Error('no header row');
  const ths = [...head.matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/gi)];
  const columns = ths.map((m) => text(m[2]));
  const columnTitles: Record<string, string> = {};
  ths.forEach((m, i) => { const t = attr(m[1], 'title'); if (t && columns[i]) columnTitles[columns[i]] = t; });
  const trendCol = columns.indexOf('Trend');
  const rows: KzRow[] = [];
  for (const r of rowsHtml) {
    if (r === head || !/<td\b/i.test(r)) continue;
    const tds = [...r.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];
    if (!tds.length) continue;
    const row: KzRow = { label: text(tds[0][2]), cells: {} };
    const lt = attr(tds[0][1], 'title');
    if (lt) row.labelTitle = lt;
    const link = /<a href="\/stats\/player\/(\d+)">([^<]*)<\/a>/.exec(r);
    if (link) row.player = { id: Number(link[1]), name: decodeHtml(link[2]).trim() };
    tds.forEach((m, i) => {
      const col = columns[i];
      if (col === undefined || col in row.cells) return;
      row.cells[col] = cell(m[1], m[2]);
    });
    if (trendCol >= 0) row.trend = tds[trendCol] ? trendOf(tds[trendCol][2]) : null;
    rows.push(row);
  }
  return { columns, columnTitles, rows };
}

function parseCards(html: string): Record<string, KzCell> {
  const out: Record<string, KzCell> = {};
  for (const m of html.matchAll(/<div\b([^>]*)>\s*<b\b[^>]*>([\s\S]*?)<\/b>\s*<span\b[^>]*>([\s\S]*?)<\/span>/gi)) {
    const label = text(m[3]);
    // the card's hover text gives the counts behind it ("321 kills, 448 deaths")
    if (label && !(label in out)) out[label] = cell(`<div${m[1]}>`, m[2]);
  }
  return out;
}

function parseSection(heading: string, html: string): KzSection {
  const notes = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => text(m[1])).filter(Boolean);
  const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map((m) => parseTable(m[1]));
  const cards = /class="cards/.test(html) ? parseCards(html) : {};
  if (!tables.length && !Object.keys(cards).length) throw new Error('no table');
  return { heading, notes, tables, cards };
}

function parsePage(html: string, kind: 'match' | 'player'): KzStatsPage {
  const start = html.search(/<main\b/i);
  const end = html.search(/<\/main>/i);
  const main = start >= 0 ? html.slice(start, end > start ? end : undefined) : html;
  const sections: Record<string, KzSection> = {};
  const problems: string[] = [];
  const parts = main.split(/<h2\b[^>]*>/i);
  const first = kind === 'match' ? 'Scoreboard' : 'Summary';
  const chunks: [string, string][] = [[first, parts[0]]];
  for (const p of parts.slice(1)) {
    const close = p.search(/<\/h2>/i);
    chunks.push([text(close >= 0 ? p.slice(0, close) : ''), close >= 0 ? p.slice(close + 5) : p]);
  }
  for (const [heading, body] of chunks) {
    if (!heading) continue;
    // the scoreboard is only the tables before the first heading
    try { sections[heading] = parseSection(heading, body); } catch {
      if (heading !== first || (kind === 'match')) problems.push(`The ${heading} section could not be read.`);
    }
  }
  for (const s of kind === 'match' ? MATCH_SECTIONS : PLAYER_SECTIONS) {
    if (!sections[s] && !problems.some((p) => p.includes(` ${s} section`))) problems.push(`The page has no ${s} section.`);
  }
  let headline = '';
  if (kind === 'match') headline = text(/<div class="meta">([\s\S]*?)<\/div>/i.exec(main)?.[1] ?? '');
  else headline = text(/<div class="score">([\s\S]*?)<\/div>/i.exec(main)?.[1] ?? '');
  return { kind, sections, problems, headline };
}

export function parseMatchStats(html: string): KzStatsPage { return parsePage(html, 'match'); }
export function parsePlayerStats(html: string): KzStatsPage { return parsePage(html, 'player'); }

// ------------------------------------------------------------------ reading values

/** A cell of a player's row in a section, by column header text, or why there is none.
 *  `playerId` null: the first row (the player page's one-row tables). */
export function statCell(page: KzStatsPage, section: string, column: string, playerId: number | null): { cell: KzCell } | { missing: string } {
  const s = page.sections[section];
  if (!s) return { missing: `The site's page has no ${section} section.` };
  // the scoreboard has one table per team
  const tables = s.tables.filter((t) => t.columns.includes(column));
  if (!tables.length) return { missing: `The site's ${section} section has no "${column}" column.` };
  const row = playerId === null ? tables[0].rows[0] : tables.flatMap((t) => t.rows).find((r) => r.player?.id === playerId);
  if (!row) return { missing: `The site's ${section} section has no row for this player.` };
  const c = row.cells[column];
  if (!c) return { missing: `The site's ${section} section has no "${column}" value for this player.` };
  return { cell: c };
}

/** One measure of the player page's Aim table. */
export interface KzAimRow {
  name: string;
  /** The site's definition (hover text). */
  definition: string;
  /** "325.8ms", "3.4°", "59.7%" as shown; null numbers when the site has no data. */
  avg: KzCell;
  /** Samples behind the average. */
  n: number | null;
  /** Percentile: share of ranked players with a worse value. Higher is better. */
  pct: number | null;
  trend: number[] | null;
}

/** The Aim table of a player page and the site's note on how many matches it covers. */
export function aimTable(page: KzStatsPage): { rows: KzAimRow[]; note: string; matches: number | null; pctMeaning: string } | { missing: string } {
  const s = page.sections.Aim;
  if (!s) return { missing: 'The player page has no Aim section.' };
  const t = s.tables.find((x) => x.columns.includes('Avg'));
  if (!t) return { missing: 'The Aim section has no "Avg" column.' };
  const note = s.notes.find((n) => /match/i.test(n)) ?? '';
  const m = /last (\d+)\b/i.exec(note);
  const one = (c: KzCell | undefined) => (c?.nums ? c.nums[0] : null);
  return {
    rows: t.rows.map((r) => ({
      name: r.label, definition: r.labelTitle ?? '', avg: r.cells.Avg ?? { text: '', nums: null },
      n: one(r.cells.N), pct: one(r.cells.Pct), trend: r.trend ?? null,
    })),
    note,
    matches: m ? Number(m[1]) : null,
    pctMeaning: t.columnTitles.Pct ?? 'Share of ranked players with a worse value.',
  };
}
