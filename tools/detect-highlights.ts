// Run automatic highlight detection on a demo and print one line per highlight.
// The map is loaded from the installed game (for wallbang, smoke and jump traces).
// Usage:
//   node tools/detect-highlights.ts <demo.dem> [--game <Half-Life folder>] [--no-map] [--kills] [--player <name>]
//   --kills    also print every counted kill with its tags
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DemoParser } from '../src/demo/parser.ts';
import { finalize } from '../src/demo/finalize.ts';
import { Timeline } from '../src/demo/timeline.ts';
import { parseBsp } from '../src/formats/bsp.ts';
import { WorldTracer } from '../src/render/map/trace.ts';
import { findGameDirs } from '../server/gamedir.ts';
import { detectHighlights, killTags } from '../src/highlights/detect.ts';
import type { Vec3 } from '../src/contract/types.ts';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name: string): boolean => args.includes(name);
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && ['--game', '--player'].includes(args[i - 1])));
if (!file) {
  console.error('usage: node tools/detect-highlights.ts <demo.dem> [--game <folder>] [--no-map] [--kills] [--player <name>]');
  process.exit(2);
}

function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}

const t0 = performance.now();
const bytes = new Uint8Array(readFileSync(file));
const raw = new DemoParser(bytes, { fileName: path.basename(file) }).run();
const tl = new Timeline(finalize(raw, performance.now() - t0));
const t1 = performance.now();

let map: { traceLine(a: Vec3, b: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null } } | null = null;
let mapNote = 'no map';
if (!flag('--no-map')) {
  const dirs = opt('--game') ? [opt('--game')!] : await findGameDirs();
  const name = `${tl.info.mapName}.bsp`;
  const gd = tl.info.gameDir || 'cstrike';
  const tries = dirs.flatMap((d) => [gd, `${gd}_downloads`, 'cstrike', 'cstrike_downloads', 'valve'].map((g) => path.join(d, g, 'maps', name)));
  const found = tries.find((p) => existsSync(p));
  if (found) {
    const tracer = new WorldTracer(parseBsp(new Uint8Array(readFileSync(found))));
    map = { traceLine: (a, b) => tracer.trace(a, b) };
    mapNote = found;
  } else {
    mapNote = `map ${name} not found`;
  }
}

const hs = detectHighlights(tl, map);
const t2 = performance.now();
const who = opt('--player')?.toLowerCase();

console.log(`${path.basename(file)}  ${tl.info.mapName}  ${tl.info.hltv ? 'HLTV' : `recorder slot ${tl.info.recorderSlot}`}`);
console.log(`map: ${mapNote}`);
console.log(`parse ${(t1 - t0).toFixed(0)} ms, detect ${(t2 - t1).toFixed(0)} ms`);

if (flag('--kills')) {
  console.log('\nkills:');
  for (const k of tl.kills) {
    if (k.killer <= 0 || k.victim <= 0 || k.killer === k.victim || k.teamKill) continue;
    const r = tl.rounds.find((x) => x.number === k.round);
    if (!r || r.warmup) continue;
    const name = tl.nameAt(k.killer, r.freezeEndTime);
    if (who && !name.toLowerCase().includes(who)) continue;
    const tags = killTags(tl, k, map);
    console.log(`  ${fmtTime(k.time).padStart(7)}  r${String(r.liveNumber).padStart(2)}  ${name.padEnd(20).slice(0, 20)} -> ${tl.nameAt(k.victim, r.freezeEndTime).padEnd(20).slice(0, 20)} ${k.weapon.padEnd(8)} ${tags.join(' ')}`);
  }
}

console.log('\nhighlights:');
const counts: Record<string, number> = {};
const tagCounts: Record<string, number> = {};
for (const h of hs) {
  if (who && !h.playerName.toLowerCase().includes(who)) continue;
  counts[h.kind] = (counts[h.kind] ?? 0) + 1;
  const kills = h.kills.map((k) => `${fmtTime(k.time)}${k.tags.length ? ' [' + k.tags.join(',') + ']' : ''}`).join('; ');
  for (const k of h.kills) for (const t of k.tags) tagCounts[t] = (tagCounts[t] ?? 0) + 1;
  console.log(`  ${h.playerName.padEnd(20).slice(0, 20)} r${String(h.liveRound).padStart(2)}  ${h.kind.padEnd(7)} ${h.badges.join(' + ').padEnd(22)} ${fmtTime(h.start)}-${fmtTime(h.end)} (${(h.end - h.start).toFixed(1)} s, cov ${h.coverage.toFixed(2)})  ${kills}`);
}
console.log(`\n${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
console.log(`kill tags in highlights: ${Object.entries(tagCounts).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
