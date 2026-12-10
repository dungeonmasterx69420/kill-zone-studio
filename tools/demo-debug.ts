// Low-level check of the demo parser: message counts, stream errors, delta descriptions.
// Usage: node tools/demo-debug.ts <demo.dem> [--descs] [--frames N] [--issues]
import { readFileSync } from 'node:fs';
import { DemoParser } from '../src/demo/parser.ts';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) { console.log('usage: node tools/demo-debug.ts <demo.dem> [--descs] [--frames N] [--issues]'); process.exit(1); }
const fi = args.indexOf('--frames');
const maxFrames = fi >= 0 ? Number(args[fi + 1]) : undefined;
const bytes = new Uint8Array(readFileSync(file));
const t0 = performance.now();
const p = new DemoParser(bytes, { fileName: file, maxFrames });
const raw = p.run();
const t1 = performance.now();
console.log(`${file}: ${(bytes.length / 1e6).toFixed(1)} MB, ${raw.frameCount} frames, parse ${((t1 - t0) / 1000).toFixed(2)} s`);
console.log(`map ${raw.mapName} server "${raw.serverName}" maxclients ${raw.maxClients} recorder slot ${raw.recorderSlot} sky ${raw.skyName}`);
console.log(`stream errors ${raw.errors}, user message errors ${raw.userMsgErrors}, missing delta bases ${raw.missingDeltaBase}`);
console.log('messages:', Object.entries(raw.svcCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' '));
console.log(`tracks: ${raw.tracks.map((t) => t.slot).join(',')}; entity lives ${raw.ents.lifeIndex.length}, keys ${raw.ents.kFrame.length}`);
console.log(`shots ${raw.shots.length}, sounds ${raw.sounds.length}, effects ${raw.effects.length}, msgs ${raw.msgs.length}, chat ${raw.chat.length}`);
if (args.includes('--descs')) {
  for (const d of p.descriptions()) {
    console.log(`\n${d.name} (${d.n} fields)`);
    console.log(d.fields.map((f) => `${f.name}:${f.type}${f.signed ? 's' : ''}/${f.bits}${f.pre !== 1 ? ' pre' + f.pre : ''}${f.post !== 1 ? ' post' + f.post : ''}`).join('  '));
  }
}
if (args.includes('--issues') || raw.errors) {
  for (const i of raw.issues.slice(0, 30)) console.log(`issue frame ${i.frame} t=${i.time.toFixed(3)} ${i.svc}: ${i.message} | ${i.trail}`);
}
