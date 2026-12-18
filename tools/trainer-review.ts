// Prints the Trainer's review of one player in a demo as text, round by round:
//   node tools/trainer-review.ts <demo.dem> (--player STEAM_0:x:y | --slot N) [--game <Half-Life dir>]
// Without --player or --slot it lists the players. Uses the map and player models from the game
// folder when found (sight lines, flashes, reloads); without them those rules say "not checked".
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DemoParser } from '../src/demo/parser.ts';
import { finalize } from '../src/demo/finalize.ts';
import { Timeline } from '../src/demo/timeline.ts';
import { parseBsp } from '../src/formats/bsp.ts';
import { parseMdl } from '../src/formats/mdl.ts';
import { traceMap } from '../src/render/map/tracemap.ts';
import { findGameDirs } from '../server/gamedir.ts';
import { analyze } from '../src/trainer/analyze.ts';
import { RULE_GROUPS, type Finding } from '../src/trainer/types.ts';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!file) {
  console.log('usage: node tools/trainer-review.ts <demo.dem> (--player STEAM_ID | --slot N) [--game dir]');
  process.exit(1);
}

const gameDirs = opt('--game') ? [opt('--game')!] : await findGameDirs();
function gameFile(rel: string, gameDir = 'cstrike'): string | null {
  for (const d of gameDirs) {
    for (const g of [gameDir, `${gameDir}_downloads`, 'cstrike', 'cstrike_downloads', 'valve']) {
      const p = path.join(d, g, rel);
      if (existsSync(p)) return p;
    }
  }
  return null;
}
const labelCache = new Map<string, string[] | null>();
function labels(model: string): string[] | null {
  if (labelCache.has(model)) return labelCache.get(model)!;
  const p = gameFile(model);
  let l: string[] | null = null;
  if (p) { try { l = parseMdl(new Uint8Array(readFileSync(p))).sequences.map((s) => s.label); } catch { l = null; } }
  labelCache.set(model, l ?? []);
  return l ?? [];
}

const t0 = performance.now();
const bytes = new Uint8Array(readFileSync(file));
const data = finalize(new DemoParser(bytes, { fileName: path.basename(file) }).run(), 0);
const tl = new Timeline(data);
const bsp = gameFile(`maps/${data.info.mapName}.bsp`, data.info.gameDir || 'cstrike');
const map = bsp ? traceMap(parseBsp(new Uint8Array(readFileSync(bsp)))) : null;
const t1 = performance.now();

const wanted = opt('--player');
const slotArg = opt('--slot');
const player = wanted ? data.players.find((p) => p.steamId === wanted) : slotArg ? data.players.find((p) => p.slot === Number(slotArg)) : null;
if (!player) {
  if (wanted || slotArg) console.log(`Not in this demo: ${wanted ?? `slot ${slotArg}`}`);
  console.log('Players:');
  for (const p of data.players) if (p.team === 'T' || p.team === 'CT') console.log(`  slot ${String(p.slot).padStart(2)}  ${p.team.padEnd(2)}  ${(p.steamId ?? '(no Steam ID)').padEnd(22)} ${p.name}`);
  process.exit(wanted || slotArg ? 1 : 0);
}

const review = analyze({ tl, slot: player.slot, map, labels });
const t2 = performance.now();

const ro = (x: number) => Math.round(x * 10) / 10;
const clock = (t: number) => { const c = tl.roundClockAt(t); const s = Math.max(0, Math.round(c.secondsLeft)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
console.log(`${path.basename(file)}  ${data.info.mapName}  ${data.info.hltv ? 'HLTV' : 'player recording'}`);
console.log(`Player: ${review.player.name} (${review.player.steamId ?? 'no Steam ID'}), slot ${review.player.slot}`);
console.log(`Map: ${bsp ?? 'not found'}`);
console.log(`Read ${ro((t1 - t0) / 1000)} s, analysed ${ro((t2 - t1) / 1000)} s`);
const q = review.quality;
console.log(`Data: ${q.fps} frames a second, ${q.shotEvents} shot events, ${q.shootAnimations ?? '?'} shoot animations, in the data ${Math.round(q.presence * 100)}% of the time`);
for (const n of q.notes) console.log(`  note: ${n}`);

console.log('\nNot checked:');
const not = review.checks.filter((c) => !c.checked);
if (!not.length) console.log('  (none)');
for (const c of not) console.log(`  ${c.rule}: ${c.reason}`);
const partial = review.checks.filter((c) => c.checked && c.reason);
if (partial.length) {
  console.log('Limits:');
  for (const c of partial) console.log(`  ${c.rule}: ${c.reason}`);
}

const byId = new Map(review.findings.map((f) => [f.id, f]));
function show(f: Finding) {
  const grp = RULE_GROUPS.find((g) => g.id === f.group)?.label ?? f.group;
  console.log(`  [${f.severity}] ${f.rule}${f.count ? ` (x${f.count})` : ''}${f.teamNote ? ' (team note)' : ''}  at ${ro(f.at)} s (${f.scope === 'moment' ? clock(f.at) : 'match'})  ${grp}, ${f.confidence}`);
  console.log(`      What happened: ${f.happened}`);
  for (const m of f.measures) console.log(`        ${m.label}: ${m.value ?? 'unknown'}${m.unit ? ` ${m.unit}` : ''}${m.n !== undefined ? ` (n=${m.n})` : ''}${m.limit ? `   [limit: ${m.limit}]` : ''}`);
  if (f.costNote) console.log(`      Cost: ${f.costNote}`);
  console.log(`      Instead: ${f.instead}`);
  if (f.others.length) console.log(`      Others: ${f.others.map((o) => `${o.name} (${o.role})`).join(', ')}`);
  console.log(`      Drill: ${f.drill}   id ${f.id}`);
}
console.log('');
for (const r of review.rounds) {
  const res = r.won === null ? 'no result' : r.won ? 'won' : 'lost';
  console.log(`Round ${r.liveRound}  ${r.side}  ${res} (${r.reason})  kills ${r.kills}, ${r.died ? `died at ${ro(r.deathTime!)} s` : 'survived'}`);
  if (!r.findingIds.length) console.log('  No mistakes found');
  for (const id of r.findingIds) show(byId.get(id)!);
}
const habits = review.findings.filter((f) => f.scope === 'match');
if (habits.length) {
  console.log('\nMatch habits');
  for (const f of habits) show(f);
}
console.log('\nPer rule:');
for (const c of review.checks) console.log(`  ${c.rule.padEnd(16)} ${c.checked ? String(c.findings).padStart(3) : '  -'}`);
