// Parse a CS 1.6 demo and print what the timeline knows, plus sanity checks.
// Usage:
//   node tools/parse-demo.ts <demo.dem> [--json out.json]
//   node tools/parse-demo.ts --all <folder>          one line per demo (errors, time, checks)
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DemoParser } from '../src/demo/parser.ts';
import type { RawDemo } from '../src/demo/parser.ts';
import { finalize } from '../src/demo/finalize.ts';
import { Timeline } from '../src/demo/timeline.ts';
import type { TLData } from '../src/demo/data.ts';
import { killsByRound } from '../src/demo/analysis.ts';
import { detectHighlights } from '../src/highlights/detect.ts';
import { timelineTransferables } from '../src/demo/index.ts';
import type { TimelineData } from '../src/contract/modules.ts';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name: string): boolean => args.includes(name);

function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}

interface Loaded { raw: RawDemo; data: TLData; tl: Timeline; parseMs: number; finalizeMs: number; bytes: number }

function load(file: string): Loaded {
  const bytes = new Uint8Array(readFileSync(file));
  const t0 = performance.now();
  const raw = new DemoParser(bytes, { fileName: path.basename(file) }).run();
  const t1 = performance.now();
  const data = finalize(raw, t1 - t0);
  const t2 = performance.now();
  data.stats.parseMs = t2 - t0;
  return { raw, data, tl: new Timeline(data), parseMs: t1 - t0, finalizeMs: t2 - t1, bytes: bytes.length };
}

// ------------------------------------------------------------------ checks

interface Checks {
  povVsServer: { frames: number; mean: number; p99: number };
  spectate: { frames: number; mean: number; p95: number };
  jumps: { total: number; unexplained: number; outsideRounds: number; examples: string[] };
  frags: { intervals: number; mismatched: number; serverChanges: number; examples: string[] };
  rounds: { liveWon: number; scoreDelta: number; ok: boolean };
  names: { bad: string[] };
  sampleMs: { mean: number; max: number };
  bytesPerFramePlayer: number;
}

function percentile(v: number[], p: number): number {
  if (!v.length) return 0;
  const s = v.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

function runChecks(L: Loaded): Checks {
  const { raw, data, tl } = L;
  const N = raw.frameCount;
  const ft = raw.frameTime;
  const pv = raw.pov;
  // 1. recorder: predicted origin (simorg) vs the server's clientdata origin while alive and playing
  const d1: number[] = [];
  for (let f = 0; f < N; f++) {
    if (pv.obsMode[f] !== 0 || pv.health[f] <= 0) continue;
    if (!pv.cdx[f] && !pv.cdy[f] && !pv.cdz[f]) continue;
    d1.push(Math.hypot(pv.sx[f] - pv.cdx[f], pv.sy[f] - pv.cdy[f], pv.sz[f] - pv.cdz[f]));
  }
  // 2. recorder spectating in first person: camera vs the watched player's entity origin + eye height
  const d2: number[] = [];
  const bySlot = new Map(raw.tracks.map((t) => [t.slot, t]));
  for (let f = 0; f < N; f++) {
    if (pv.obsMode[f] !== 4) continue;
    const tr = bySlot.get(pv.obsTarget[f]);
    if (!tr || !tr.present[f] || (tr.flags[f] & 4)) continue;
    // a dead player's view sits 8 units below his origin (death cam): only compare living ones
    if (!tl.playerAt(tr.slot, ft[f])?.alive) continue;
    const eye = tr.flags[f] & 1 ? 12 : 17;
    d2.push(Math.hypot(pv.ox[f] - tr.ox[f], pv.oy[f] - tr.oy[f], pv.oz[f] - (tr.oz[f] + eye)));
  }
  // 3. origin jumps > 250 units between consecutive present frames, except respawns
  let total = 0, unexplained = 0, outsideRounds = 0;
  const examples: string[] = [];
  const roundStarts = data.rounds.map((r) => r.startTime);
  for (const tr of data.tracks) {
    for (let f = 1; f < N; f++) {
      if (!tr.present[f] || !tr.present[f - 1]) continue;
      const d = Math.hypot(tr.ox[f] - tr.ox[f - 1], tr.oy[f] - tr.oy[f - 1], tr.oz[f] - tr.oz[f - 1]);
      // allow for real movement when the demo has a gap (recording paused for a few seconds)
      if (d <= 250 + 500 * (ft[f] - ft[f - 1])) continue;
      total++;
      const t = ft[f];
      const nearStart = roundStarts.some((s) => Math.abs(t - s) < 1.5);
      // dead at some point in the 3 s before (deathmatch warmups respawn without a new round)
      let wasDead = !tl.playerAt(tr.slot, t)?.alive;
      for (let back = 0; back <= 3 && !wasDead; back += 0.25) wasDead = !tl.playerAt(tr.slot, ft[f - 1] - back)?.alive;
      // between the end of a round and the next start (or after the match) plugins may teleport players
      const inRound = data.rounds.some((r) => t >= r.startTime && t <= r.endTime + 0.5);
      if (!nearStart && !wasDead && !inRound) outsideRounds++;
      else if (!nearStart && !wasDead) {
        unexplained++;
        if (examples.length < 5) examples.push(`slot ${tr.slot} t=${t.toFixed(2)} ${d.toFixed(0)} units`);
      }
    }
  }
  // 4. kill feed vs scoreboard frags, interval by interval
  const fragIntervals = { intervals: 0, mismatched: 0, serverChanges: 0, examples: [] as string[] };
  const restarts = raw.msgs.filter((x) => x.k === 'textmsg' && /^#Game_(will_restart_in|Commencing)/.test(x.text[0] ?? '')).map((x) => x.t);
  const teamChanges = raw.msgs.filter((x) => x.k === 'teaminfo').map((x) => x as Extract<RawDemo['msgs'][number], { k: 'teaminfo' }>);
  const lastInfo = new Map<number, { t: number; frags: number }>();
  const pending = new Map<number, number>();
  // self-kills with weapon "world" (falls, the kill command) cost a frag on some servers, not on others
  const flex = new Map<number, number>();
  // kill-assist plugins give the assister 1 frag
  const assistsFor = (slot: number, a: number, b: number): number => {
    let n = 0;
    for (let i = 0; i < data.kills.length; i++) if (data.killAssister[i] === slot && data.kills[i].time >= a && data.kills[i].time <= b) n++;
    return n;
  };
  const flashAssist = (slot: number, t: number): boolean => {
    const mine = tl.nameAt(slot, t);
    return raw.msgs.some((u) => u.k === 'userinfo' && Math.abs(u.t - t) < 0.001 && u.slot !== slot && (u.info.name ?? '').includes(' + ')
      && mine.startsWith((u.info.name ?? '').slice((u.info.name ?? '').lastIndexOf(' + ') + 3).replace(/\.+$/, '')));
  };
  for (const m of raw.msgs) {
    if (m.k === 'death' && m.t !== -Infinity) {
      const k = m.killer, v = m.victim;
      if (k === v || k === 0) {
        if (v) pending.set(v, (pending.get(v) ?? 0) - 1);
        if (v && m.weapon === 'world') flex.set(v, (flex.get(v) ?? 0) + 1);
        continue;
      }
      const kt = tl.teamAt(k, m.t - 0.001), vt = tl.teamAt(v, m.t - 0.001);
      pending.set(k, (pending.get(k) ?? 0) + (kt === vt && (kt === 'T' || kt === 'CT') ? -1 : 1));
    } else if (m.k === 'scoreinfo') {
      const prev = lastInfo.get(m.slot);
      const p = pending.get(m.slot) ?? 0;
      if (prev && m.t !== -Infinity && m.frags !== 0) {
        fragIntervals.intervals++;
        const inside = (t: number) => t >= prev.t - 0.01 && t <= m.t + 0.01;
        let extra = m.frags - prev.frags - p;
        // the assist frag comes just before its kill message, in the same frame
        if (extra > 0) extra -= assistsFor(m.slot, prev.t + 0.001, m.t + 0.001);
        // the plugin sometimes gives the assist frag (with its "killer + assister" rename) for a
        // death that has no kill message, e.g. a player killed by the bomb explosion
        if (extra === 1 && flashAssist(m.slot, m.t)) extra = 0;
        // CS gives the planter (bomb explodes) or the defuser 3 frags without a kill message
        const bombBonus = extra === 3
          && (data.bombEvents.some((b) => (b.type === 'exploded' || b.type === 'defused') && inside(b.time))
            || data.effects.some((e) => e.type === 'bomb_explosion' && inside(e.time))
            // the explosion itself may be out of the recorder's hearing range after the round was won
            || data.rounds.some((r) => r.bombPlantTime !== null && r.bombPlantTime + data.c4Seconds >= prev.t - 1 && r.bombPlantTime + data.c4Seconds <= m.t + 1));
        const flexOk = extra > 0 && extra <= (flex.get(m.slot) ?? 0);
        // changes the server makes without a kill message: -1 frag for leaving a team while alive,
        // scores restored after a reconnect, scores reset by a restart
        const serverChange = extra !== 0 && !bombBonus && !flexOk && (
          (extra === -1 && teamChanges.some((x) => x.slot === m.slot && Math.abs(x.t - m.t) < 0.1))
          || (Math.abs(extra) >= 4 && (prev.frags === 0 || prev.t === -Infinity || restarts.some((r) => m.t >= r - 1 && prev.t <= r + 5))));
        if (serverChange) fragIntervals.serverChanges++;
        else if (extra !== 0 && !bombBonus && !flexOk) {
          fragIntervals.mismatched++;
          if (fragIntervals.examples.length < 5) fragIntervals.examples.push(`slot ${m.slot} t=${m.t.toFixed(1)} scoreboard ${prev.frags}->${m.frags}, kill feed ${p >= 0 ? '+' : ''}${p}`);
        }
      }
      lastInfo.set(m.slot, { t: m.t, frags: m.frags });
      pending.set(m.slot, 0);
      flex.set(m.slot, 0);
    }
  }
  // 5. live rounds with a winner vs the change of the team score total over the live rounds
  const liveRounds = data.rounds.filter((r) => !r.warmup);
  const liveWon = liveRounds.filter((r) => r.winner !== null).length;
  let scoreDelta = 0;
  if (liveRounds.length) {
    const first = liveRounds[0];
    const last = liveRounds[liveRounds.length - 1];
    const startSum = first.liveNumber - 1;
    scoreDelta = last.scoreT + last.scoreCT - startSum;
  }
  // 6. names
  const bad: string[] = [];
  for (const p of data.players) for (const n of p.names) if (/[\x00-\x1f�]/.test(n.name) || !n.name.trim()) bad.push(JSON.stringify(n.name));
  // 7. sample() cost
  const times: number[] = [];
  const t0 = data.info.startTime, t1 = data.info.endTime;
  for (let i = 0; i < 2000; i++) {
    const t = t0 + ((t1 - t0) * i) / 2000;
    const a = performance.now();
    tl.sample(t);
    times.push(performance.now() - a);
  }
  // memory of the per-player tracks
  let trackBytes = 0;
  for (const tr of data.tracks) for (const v of Object.values(tr)) if (ArrayBuffer.isView(v)) trackBytes += v.byteLength;
  return {
    povVsServer: { frames: d1.length, mean: d1.reduce((a, b) => a + b, 0) / Math.max(1, d1.length), p99: percentile(d1, 0.99) },
    spectate: { frames: d2.length, mean: d2.reduce((a, b) => a + b, 0) / Math.max(1, d2.length), p95: percentile(d2, 0.95) },
    jumps: { total, unexplained, outsideRounds, examples },
    frags: fragIntervals,
    rounds: { liveWon, scoreDelta, ok: liveWon === scoreDelta },
    names: { bad },
    sampleMs: { mean: times.slice(10).reduce((a, b) => a + b, 0) / Math.max(1, times.length - 10), max: Math.max(...times.slice(10)) },
    bytesPerFramePlayer: trackBytes / Math.max(1, N * data.tracks.length),
  };
}

// ------------------------------------------------------------------ report

function report(file: string): void {
  const L = load(file);
  const { data, tl } = L;
  const i = data.info;
  console.log(`== ${i.fileName}`);
  console.log(`map ${i.mapName}  game ${i.gameDir}  protocol ${i.demoProtocol}/${i.netProtocol}  server "${i.serverName}"  sky ${i.skyName || '-'}`);
  console.log(`${(L.bytes / 1e6).toFixed(1)} MB  parse ${(L.parseMs / 1000).toFixed(2)} s + finalize ${(L.finalizeMs / 1000).toFixed(2)} s  frames ${i.frameCount}  demo time ${fmtTime(i.startTime)} - ${fmtTime(i.endTime)}`);
  console.log(`errors: stream ${data.stats.errors}, user messages ${data.stats.userMsgErrors}, missing delta bases ${data.stats.missingDeltaBase}`
    + `${i.cutOff ? '; file not closed (cut off)' : ''}${i.skippedBytes ? `; ${i.skippedBytes} damaged bytes skipped` : ''}`);
  for (const is of data.stats.issues.slice(0, 10)) console.log(`  issue frame ${is.frame} t=${is.time.toFixed(2)} ${is.svc}: ${is.message}`);
  console.log(`events: kills ${data.kills.length}, shots ${data.shots.length}, sounds ${data.sounds.length}, effects ${data.effects.length}, chat ${data.chat.length}, bomb ${data.bombEvents.length}, fades ${data.screenFades.length}`);
  if (data.stats.fakeEntityNumbers || data.stats.shotsDropped) console.log(`fake entity numbers (anti-wallhack plugin): ${data.stats.fakeEntityNumbers} resolved; shots given back ${data.stats.shotsReassigned}, shooter unknown ${data.stats.shotsDropped}; sounds given back ${data.stats.soundsReassigned}`);
  console.log(`recorder slot ${i.recorderSlot} (${tl.nameAt(i.recorderSlot, i.endTime)}), max clients ${i.maxClients}`);
  const fovs = new Map<number, number>();
  for (const f of data.hltvFov ?? []) for (const v of f.s.v) fovs.set(v, (fovs.get(v) ?? 0) + 1);
  const sil = (w: string) => { const s = data.shots.filter((x) => x.weapon === w && x.silenced !== undefined); return `${s.filter((x) => x.silenced).length}/${s.length}`; };
  console.log(`ScoreInfo slots ${data.scoreInfo?.length ?? 0}; silencer on: m4a1 ${sil('m4a1')}, usp ${sil('usp')} shots; HLTV fov ${fovs.size ? [...fovs].sort((a, b) => a[0] - b[0]).map(([v, n]) => `${v}:${n}`).join(' ') : 'none'}`);

  console.log('\nPlayers');
  for (const p of [...data.players].sort((a, b) => a.team.localeCompare(b.team) || a.slot - b.slot)) {
    const k = data.kills.filter((x) => x.killer === p.slot && x.victim !== p.slot && !x.teamKill).length;
    const d = data.kills.filter((x) => x.victim === p.slot).length;
    // other names, without the short "killer + assister" names kill-assist plugins use
    const other = [...new Set(p.names.map((n) => n.name))].filter((n) => n !== p.name && !p.names.some((o) => n.startsWith(o.name + ' + ')));
    const names = other.length ? `  (also: ${other.join(', ')})` : '';
    console.log(`  ${String(p.slot).padStart(2)} ${p.team.padEnd(4)} ${p.name.padEnd(22)} ${(p.steamId ?? '').padEnd(20)} K ${String(k).padStart(3)} D ${String(d).padStart(3)}  coverage ${(p.coverage * 100).toFixed(0).padStart(3)}%${p.isRecorder ? '  RECORDER' : ''}${p.isBot ? '  BOT' : ''}${names}`);
  }

  console.log('\nRounds (#, live #, start, freeze end, end, length, winner, reason, score T-CT, plant)');
  for (const r of data.rounds) {
    console.log(`  ${String(r.number).padStart(3)} ${r.warmup ? ' warm' : String(r.liveNumber).padStart(5)}  ${fmtTime(r.startTime).padStart(7)} ${fmtTime(r.freezeEndTime).padStart(7)} ${fmtTime(r.endTime).padStart(7)} ${(r.endTime - r.freezeEndTime).toFixed(0).padStart(4)}s  ${(r.winner ?? '-').padEnd(3)} ${r.reason.padEnd(24)} ${String(r.scoreT).padStart(2)}-${String(r.scoreCT).padEnd(2)} ${r.bombPlantTime !== null ? 'plant ' + fmtTime(r.bombPlantTime) : ''}`);
  }

  console.log('\nKills per player per live round (round:kills, * = died)');
  for (const p of data.players) {
    const kr = killsByRound(tl, p.slot).filter((r) => r.liveRound > 0 && (r.kills > 0 || r.died));
    if (!kr.length) continue;
    console.log(`  ${p.name.padEnd(22)} ${kr.map((r) => `${r.liveRound}:${r.kills}${r.died ? '*' : ''}`).join(' ')}`);
  }

  // no map here, so no wallbangs (tools/detect-highlights.ts loads the map)
  const hl = detectHighlights(tl);
  console.log(`\nHighlights: ${hl.length}`);
  for (const h of hl) {
    console.log(`  ${h.playerName.padEnd(22)} round ${String(h.round).padStart(2)} (live ${String(h.liveRound).padStart(2)})  ${h.kind.padEnd(7)} ${h.badges.join(', ').padEnd(22)} ${fmtTime(h.start)}-${fmtTime(h.end)}  coverage ${(h.coverage * 100).toFixed(0).padStart(3)}%  [${h.kills.map((k) => `${k.weapon}${k.tags.length ? `(${k.tags.join(',')})` : ''}`).join(', ')}]`);
  }

  const c = runChecks(L);
  console.log('\nChecks');
  console.log(`  recorder predicted origin vs server origin: ${c.povVsServer.frames} frames, mean ${c.povVsServer.mean.toFixed(2)} u, p99 ${c.povVsServer.p99.toFixed(1)} u`);
  console.log(`  first-person spectating: camera vs watched player's entity eye: ${c.spectate.frames} frames, mean ${c.spectate.mean.toFixed(2)} u, p95 ${c.spectate.p95.toFixed(1)} u`);
  console.log(`  origin jumps > 250 u: ${c.jumps.total}, not explained by respawn/death: ${c.jumps.unexplained} ${c.jumps.examples.join('; ')}${c.jumps.outsideRounds ? ` (plus ${c.jumps.outsideRounds} while no round was running)` : ''}`);
  console.log(`  kill feed vs scoreboard frags: ${c.frags.intervals} intervals, ${c.frags.mismatched} mismatched ${c.frags.examples.join('; ')}${c.frags.serverChanges ? ` (plus ${c.frags.serverChanges} score changes made by the server: team switch, restore, reset)` : ''}`);
  console.log(`  live rounds with a winner ${c.rounds.liveWon} vs team score change ${c.rounds.scoreDelta}: ${c.rounds.ok ? 'OK' : 'MISMATCH'}`);
  console.log(`  unreadable names: ${c.names.bad.length ? c.names.bad.join(', ') : 'none'}`);
  console.log(`  sample(t): mean ${(c.sampleMs.mean * 1000).toFixed(1)} us, max ${c.sampleMs.max.toFixed(3)} ms; tracks ${c.bytesPerFramePlayer.toFixed(0)} bytes per frame per player`);
  const tr = timelineTransferables(data as unknown as TimelineData);
  console.log(`  transferable buffers: ${tr.length}, ${(tr.reduce((a, b) => a + b.byteLength, 0) / 1e6).toFixed(1)} MB`);

  const out = opt('--json');
  if (out) {
    writeFileSync(out, JSON.stringify({ info: data.info, players: data.players, rounds: data.rounds, kills: data.kills, highlights: hl, bombEvents: data.bombEvents, stats: data.stats, checks: c }, null, 1));
    console.log(`\nwrote ${out}`);
  }
}

function all(dir: string): void {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.dem')).sort();
  console.log('file | MB | parse s | frames | errors (stream/usermsg/base) | rounds live/all | won vs score | frag mismatches | unexplained jumps | spectate p95 | highlights');
  let totalErr = 0;
  for (const f of files) {
    const full = path.join(dir, f);
    try {
      const L = load(full);
      const c = runChecks(L);
      const d = L.data;
      totalErr += d.stats.errors;
      const live = d.rounds.filter((r) => !r.warmup).length;
      const hl = detectHighlights(L.tl).length;
      console.log(`${f} | ${(statSync(full).size / 1e6).toFixed(1)} | ${((L.parseMs + L.finalizeMs) / 1000).toFixed(2)} | ${d.info.frameCount} | ${d.stats.errors}/${d.stats.userMsgErrors}/${d.stats.missingDeltaBase} | ${live}/${d.rounds.length} | ${c.rounds.liveWon} vs ${c.rounds.scoreDelta} ${c.rounds.ok ? 'OK' : 'MISMATCH'} | ${c.frags.mismatched}/${c.frags.intervals} | ${c.jumps.unexplained}/${c.jumps.total} | ${c.spectate.p95.toFixed(1)} (${c.spectate.frames}) | ${hl}`);
    } catch (e) {
      console.log(`${f} | FAILED: ${e instanceof Error ? e.stack : e}`);
    }
  }
  console.log(`total stream errors: ${totalErr}`);
}

const allDir = opt('--all');
if (allDir) all(allDir);
else {
  const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && args[i - 1] !== '--warmup'));
  if (!file) {
    console.log('usage: node tools/parse-demo.ts <demo.dem> [--json out.json]\n       node tools/parse-demo.ts --all <folder>');
    process.exit(1);
  }
  report(file);
}
