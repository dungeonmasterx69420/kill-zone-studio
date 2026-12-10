// Test page for module A (demo parser): http://127.0.0.1:5173/test/demo.html[?demo=<file name>]
// Loads a demo from the local server, parses it with parseDemoInWorker (module worker), and shows
// timings, rounds, players and the 3+ kill highlight candidates. Results also go to window.demoTest.
import { fetchDemo } from '../src/core/gamefs.ts';
import { parseDemoInWorker } from '../src/demo/client.ts';
import { detectHighlights } from '../src/highlights/detect.ts';
import type { DemoEntry } from '../src/contract/modules.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const select = $<HTMLSelectElement>('demo');
const statusEl = $('status');
const prog = $<HTMLProgressElement>('prog');
const out = $('out');

const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

async function run(entry: DemoEntry): Promise<void> {
  out.textContent = '';
  statusEl.textContent = `downloading ${entry.name}...`;
  const t0 = performance.now();
  const bytes = await fetchDemo(entry.path, (a, b) => { prog.value = (a / b) * 0.5; });
  const t1 = performance.now();
  const size = bytes.byteLength;
  statusEl.textContent = 'parsing in the worker...';
  const tl = await parseDemoInWorker(bytes, { fileName: entry.name, onProgress: (f) => { prog.value = 0.5 + f * 0.5; } });
  const t2 = performance.now();
  prog.value = 1;

  // sample() cost on the main thread
  const n = 2000;
  const a = tl.info.startTime, b = tl.info.endTime;
  const s0 = performance.now();
  for (let i = 0; i < n; i++) tl.sample(a + ((b - a) * i) / n);
  const sampleUs = ((performance.now() - s0) / n) * 1000;

  const hl = detectHighlights(tl);
  const lines: string[] = [];
  lines.push(`${entry.name}  ${(size / 1e6).toFixed(1)} MB  map ${tl.info.mapName}  server "${tl.info.serverName}"`);
  lines.push(`download ${((t1 - t0) / 1000).toFixed(2)} s, worker parse + transfer + timeline ${((t2 - t1) / 1000).toFixed(2)} s, sample() ${sampleUs.toFixed(1)} us`);
  lines.push(`frames ${tl.info.frameCount}, demo time ${clock(tl.info.startTime)} - ${clock(tl.info.endTime)}, kills ${tl.kills.length}, shots ${tl.shots.length}, sounds ${tl.sounds.length}`);
  lines.push('');
  lines.push('Players');
  for (const p of tl.players) lines.push(`  ${String(p.slot).padStart(2)} ${p.team.padEnd(4)} ${p.name.padEnd(24)} coverage ${(p.coverage * 100).toFixed(0).padStart(3)}%${p.isRecorder ? '  RECORDER' : ''}`);
  lines.push('');
  lines.push('Rounds');
  for (const r of tl.rounds) lines.push(`  ${String(r.number).padStart(3)} ${r.warmup ? 'warm' : String(r.liveNumber).padStart(4)}  ${clock(r.startTime)} - ${clock(r.endTime)}  ${(r.winner ?? '-').padEnd(2)} ${r.reason.padEnd(22)} ${r.scoreT}-${r.scoreCT}`);
  lines.push('');
  lines.push(`Highlights (no map, so no wallbangs): ${hl.length}`);
  for (const h of hl) lines.push(`  ${h.playerName.padEnd(22)} round ${String(h.liveRound).padStart(2)}  ${h.badges.join(', ').padEnd(24)} ${clock(h.start)} - ${clock(h.end)}  coverage ${(h.coverage * 100).toFixed(0)}%`);
  out.textContent = lines.join('\n');
  statusEl.textContent = 'done';
  (window as unknown as { demoTimeline: unknown }).demoTimeline = tl;
  (window as unknown as { demoTest: unknown }).demoTest = {
    name: entry.name, sizeMB: size / 1e6, downloadMs: t1 - t0, workerMs: t2 - t1, sampleUs,
    frames: tl.info.frameCount, rounds: tl.rounds.length, liveRounds: tl.rounds.filter((r) => !r.warmup).length,
    players: tl.players.length, kills: tl.kills.length, highlights: hl.length,
  };
}

async function main(): Promise<void> {
  const r = await fetch('/api/demos');
  const demos = (await r.json()) as DemoEntry[];
  demos.sort((x, y) => x.name.localeCompare(y.name));
  for (const d of demos) {
    const o = document.createElement('option');
    o.value = d.path;
    o.textContent = `${d.name} (${(d.size / 1e6).toFixed(1)} MB)`;
    select.append(o);
  }
  statusEl.textContent = `${demos.length} demos`;
  const pick = () => demos.find((d) => d.path === select.value);
  $('go').addEventListener('click', () => { const d = pick(); if (d) run(d).catch(fail); });
  const want = new URLSearchParams(location.search).get('demo');
  const auto = want ? demos.find((d) => d.name === want) : undefined;
  if (auto) { select.value = auto.path; await run(auto); }
}

function fail(e: unknown): void {
  statusEl.textContent = 'error';
  out.textContent = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
  (window as unknown as { demoTest: unknown }).demoTest = { error: String(e) };
}

main().catch(fail);
