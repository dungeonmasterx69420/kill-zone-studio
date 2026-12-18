// What the demo data can carry for the Trainer: frame rate, how often players' places and angles
// really change, Steam IDs, health and money, shot details, reloads and weapon switches, grenades
// and their throwers, damage. With --player it also works out, for that player, the numbers the
// kill-zone.net player page shows in its Aim table (definitions from the page's hover text), so the
// two can be compared.
// Usage:
//   node tools/trainer-audit.ts <demo.dem> [<demo.dem> ...] [--game <Half-Life folder>]
//                               [--player <STEAM_0:x:y>] [--site-player <saved player page .html>]
//   node tools/trainer-audit.ts --pair <HLTV demo> <the recorder's own demo of the same match>
//     how far the HLTV demo's view angles, place, speed and shots are from the recorder's own
// The map and the player models are read from the installed game (traces, sequence names).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DemoParser } from '../src/demo/parser.ts';
import { finalize } from '../src/demo/finalize.ts';
import { Timeline } from '../src/demo/timeline.ts';
import type { Series, TLData } from '../src/demo/data.ts';
import { parseBsp } from '../src/formats/bsp.ts';
import { parseMdl } from '../src/formats/mdl.ts';
import { WorldTracer } from '../src/render/map/trace.ts';
import { buildVmActions, type VmAction } from '../src/render/vmactions.ts';
import { isLiveRound } from '../src/app/nav.ts';
import { findGameDirs } from '../server/gamedir.ts';
import type { KillEvent, PlayerState, RoundInfo, ShotEvent, Team, Vec3 } from '../src/contract/types.ts';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const valued = new Set(['--game', '--player', '--site-player']);
const files = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && valued.has(args[i - 1])));
if (!files.length) {
  console.error('usage: node tools/trainer-audit.ts <demo.dem> [...] [--game <folder>] [--player <STEAM_0:x:y>] [--site-player <page.html>]');
  process.exit(2);
}

// ------------------------------------------------------------------ small helpers

const DEG = Math.PI / 180;
const pct = (a: number, b: number): string => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const f1 = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : '-');
const f2 = (x: number): string => (Number.isFinite(x) ? x.toFixed(2) : '-');
const maxOf = (v: number[]): number => v.reduce((a, b) => (b > a ? b : a), -Infinity);
const mean = (v: number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
function quantile(v: number[], q: number): number {
  if (!v.length) return NaN;
  const s = v.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
}
function bsearchLE(t: ArrayLike<number>, x: number): number {
  let lo = 0, hi = t.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] <= x) lo = m + 1; else hi = m; }
  return lo - 1;
}
function seriesAt(s: Series | undefined, t: number): number {
  if (!s) return NaN;
  const i = bsearchLE(s.t, t);
  return i >= 0 ? s.v[i] : NaN;
}
function forward(pitch: number, yaw: number): Vec3 {
  const cp = Math.cos(pitch * DEG);
  return [cp * Math.cos(yaw * DEG), cp * Math.sin(yaw * DEG), -Math.sin(pitch * DEG)];
}
/** GoldSrc angles (pitch > 0 = down) of the line from a to b. */
function anglesTo(a: Vec3, b: Vec3): [number, number] {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  return [-Math.atan2(dz, Math.hypot(dx, dy)) / DEG, Math.atan2(dy, dx) / DEG];
}
function angleBetween(p1: number, y1: number, p2: number, y2: number): number {
  const a = forward(p1, y1), b = forward(p2, y2);
  return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / DEG;
}
const wrap = (d: number): number => ((((d % 360) + 540) % 360) - 180);
/** Smallest step between the distinct values of a list (the precision it was sent with). */
function step(values: Iterable<number>): { step: number; common: number; distinct: number } {
  const u = [...new Set([...values].map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b);
  const diffs = new Map<number, number>();
  let min = Infinity;
  for (let i = 1; i < u.length; i++) {
    const d = Math.round((u[i] - u[i - 1]) * 1e5) / 1e5;
    if (d <= 0) continue;
    min = Math.min(min, d);
    diffs.set(d, (diffs.get(d) ?? 0) + 1);
  }
  const common = [...diffs].sort((a, b) => b[1] - a[1])[0]?.[0] ?? NaN;
  return { step: min, common, distinct: u.length };
}
/** Where the segment a->b first enters the box around c (half sizes hx, hy, hz), as 0..1, or null. */
function segmentBox(a: Vec3, b: Vec3, c: Vec3, hx: number, hy: number, hz: number): number | null {
  let t0 = 0, t1 = 1;
  const h = [hx, hy, hz];
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    const lo = c[i] - h[i] - a[i], hi = c[i] + h[i] - a[i];
    if (Math.abs(d) < 1e-9) { if (lo > 0 || hi < 0) return null; continue; }
    let ta = lo / d, tb = hi / d;
    if (ta > tb) { const x = ta; ta = tb; tb = x; }
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return t0;
}

// ------------------------------------------------------------------ game files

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
const labelCache = new Map<string, string[]>();
function sequenceLabels(model: string): string[] {
  let l = labelCache.get(model);
  if (l) return l;
  l = [];
  const p = gameFile(model);
  if (p) { try { l = parseMdl(new Uint8Array(readFileSync(p))).sequences.map((s) => s.label); } catch { /* unreadable: no names */ } }
  labelCache.set(model, l);
  return l;
}

type Tracer = { trace(a: Vec3, b: Vec3): { fraction: number; endPos: Vec3; normal: Vec3 | null } };

// ------------------------------------------------------------------ one demo

interface Demo { file: string; data: TLData; tl: Timeline; map: Tracer | null; mapNote: string; live: RoundInfo[] }

function load(file: string): Demo {
  const bytes = new Uint8Array(readFileSync(file));
  const t0 = performance.now();
  const raw = new DemoParser(bytes, { fileName: path.basename(file) }).run();
  const data = finalize(raw, performance.now() - t0);
  const tl = new Timeline(data);
  const bsp = gameFile(`maps/${data.info.mapName}.bsp`, data.info.gameDir || 'cstrike');
  const map = bsp ? new WorldTracer(parseBsp(new Uint8Array(readFileSync(bsp)))) : null;
  return { file, data, tl, map, mapNote: bsp ?? 'map not found: no traces', live: data.rounds.filter(isLiveRound) };
}

const inLive = (d: Demo, t: number): RoundInfo | null => d.live.find((r) => t >= r.freezeEndTime && t <= r.endTime) ?? null;
const sides = (d: Demo) => d.data.players.filter((p) => p.team === 'T' || p.team === 'CT');
const enemyOf = (t: Team): Team | null => (t === 'T' ? 'CT' : t === 'CT' ? 'T' : null);
const countsAsKill = (k: KillEvent): boolean => k.killer > 0 && k.killer !== k.victim && !k.teamKill;
const eyeOf = (p: PlayerState): Vec3 => [p.origin[0], p.origin[1], p.origin[2] + (p.ducking ? 12 : 17)];
// Estimates until Phase 1 measures them from the player models' hitboxes.
const HEAD_UP = 25, HEAD_UP_DUCKED = 12, CHEST_UP = 8, CHEST_UP_DUCKED = 2;
const headOf = (p: PlayerState): Vec3 => [p.origin[0], p.origin[1], p.origin[2] + (p.ducking ? HEAD_UP_DUCKED : HEAD_UP)];
const chestOf = (p: PlayerState): Vec3 => [p.origin[0], p.origin[1], p.origin[2] + (p.ducking ? CHEST_UP_DUCKED : CHEST_UP)];
const clear = (m: Tracer, a: Vec3, b: Vec3): boolean => m.trace(a, b).fraction >= 1;

function section(title: string) { console.log(`\n-- ${title}`); }

/** 1. Frames per second and how often places and angles change. */
function frames(d: Demo) {
  const { data } = d;
  const ft = data.frameTime;
  const dts: number[] = [];
  for (let f = 1; f < ft.length; f++) if (inLive(d, ft[f])) dts.push(ft[f] - ft[f - 1]);
  section('Frames');
  console.log(`  ${d.data.info.hltv ? 'HLTV demo' : `client recording, recorder slot ${d.data.info.recorderSlot} (${d.tl.nameAt(d.data.info.recorderSlot, d.data.info.endTime)})`}; map traces: ${d.mapNote}`);
  console.log(`  live rounds ${d.live.length}; frames in live rounds ${dts.length + 1}, ${f1(1 / mean(dts))} per second (median gap ${f1(quantile(dts, 0.5) * 1000)} ms, 95% ${f1(quantile(dts, 0.95) * 1000)} ms, longest ${f1(maxOf(dts) * 1000)} ms)`);
  console.log('  per player, live rounds, alive and in the demo, while moving (>= 20 u/s):');
  console.log('    slot name                   frames  origin changed  median gap   yaw changed  pitch changed  view pitch step (deg)  yaw step (deg)');
  for (const p of sides(d)) {
    const tr = data.tracks.find((t) => t.slot === p.slot);
    if (!tr) { console.log(`    ${String(p.slot).padStart(4)} ${p.name.padEnd(22)} no entity track`); continue; }
    const alive = data.alive.find((a) => a.slot === p.slot)?.s;
    let n = 0, oc = 0, yc = 0, pc = 0, lastChange = NaN;
    const gaps: number[] = [];
    const pitches: number[] = [], yaws: number[] = [];
    for (let f = 3; f < ft.length; f++) {
      if (!tr.present[f] || !tr.present[f - 1] || !tr.present[f - 3]) continue;
      if (!inLive(d, ft[f]) || seriesAt(alive, ft[f]) !== 1) continue;
      pitches.push(tr.pitch[f]); yaws.push(tr.yaw[f]);
      const sp = Math.hypot(tr.ox[f] - tr.ox[f - 3], tr.oy[f] - tr.oy[f - 3]) / (ft[f] - ft[f - 3]);
      if (sp < 20) { lastChange = NaN; continue; }
      n++;
      const moved = tr.ox[f] !== tr.ox[f - 1] || tr.oy[f] !== tr.oy[f - 1] || tr.oz[f] !== tr.oz[f - 1];
      if (moved) { oc++; if (Number.isFinite(lastChange)) gaps.push(ft[f] - lastChange); lastChange = ft[f]; }
      if (tr.yaw[f] !== tr.yaw[f - 1]) yc++;
      if (tr.pitch[f] !== tr.pitch[f - 1]) pc++;
    }
    const ps = step(pitches), ys = step(yaws);
    console.log(`    ${String(p.slot).padStart(4)} ${p.name.slice(0, 22).padEnd(22)} ${String(n).padStart(6)}  ${pct(oc, n).padStart(14)}  ${f1(quantile(gaps, 0.5) * 1000).padStart(7)} ms  ${pct(yc, n).padStart(11)}  ${pct(pc, n).padStart(13)}  ${`${f2(ps.step * 3)} (common ${f2(ps.common * 3)}, ${ps.distinct} values)`.padStart(21)}  ${f2(ys.step)}`);
  }
}

/** The recorder's model pitch against his exact eye pitch: how good -3 * model pitch is. */
function pitchCheck(d: Demo) {
  const { data } = d;
  const rec = data.info.recorderSlot;
  if (!rec) return;
  const tr = data.tracks.find((t) => t.slot === rec);
  section('Pitch from the model (recorder: -3 * model pitch against the exact view pitch)');
  if (!tr) { console.log('  the recorder has no entity track'); return; }
  const err: number[] = [];
  const pov = data.pov;
  for (let f = 0; f < data.frameTime.length; f++) {
    if (!tr.present[f] || pov.obsMode[f] !== 0 || pov.health[f] <= 0 || !inLive(d, data.frameTime[f])) continue;
    err.push(Math.abs(wrap(-3 * tr.pitch[f] - pov.pitch[f])));
  }
  console.log(`  ${err.length} frames: mean ${f2(mean(err))} deg, median ${f2(quantile(err, 0.5))}, 95% ${f2(quantile(err, 0.95))}, 99% ${f2(quantile(err, 0.99))}, max ${f2(maxOf(err))}`);
  // the model's pitch may trail the view by an update: compare with the view one frame earlier too
  const lag: number[] = [];
  for (let f = 1; f < data.frameTime.length; f++) {
    if (!tr.present[f] || pov.obsMode[f] !== 0 || pov.health[f] <= 0 || !inLive(d, data.frameTime[f])) continue;
    lag.push(Math.abs(wrap(-3 * tr.pitch[f] - pov.pitch[f - 1])));
  }
  console.log(`  against the view pitch one frame earlier: mean ${f2(mean(lag))} deg, median ${f2(quantile(lag, 0.5))}, 95% ${f2(quantile(lag, 0.95))}`);
}

/** 2. Steam IDs. */
function steamIds(d: Demo) {
  const ps = sides(d);
  const have = ps.filter((p) => p.steamId && /^STEAM_\d:[01]:\d+$/.test(p.steamId));
  section('Steam IDs');
  console.log(`  ${have.length} of ${ps.length} players on a team have PlayerInfo.steamId${have.length < ps.length ? `; missing: ${ps.filter((p) => !have.includes(p)).map((p) => `${p.name} (${JSON.stringify(p.steamId)})`).join(', ')}` : ''}`);
  const odd = d.data.players.filter((p) => p.steamId && !/^STEAM_\d:[01]:\d+$/.test(p.steamId));
  if (odd.length) console.log(`  other forms: ${odd.map((p) => `${p.name}=${p.steamId}`).join(', ')}`);
}

/** 3. Health, money and armour for every player. */
function healthMoney(d: Demo) {
  const { tl, data } = d;
  const rec = data.info.recorderSlot;
  const recTeam = rec ? tl.teamAt(rec, data.info.endTime) : null;
  section('Health, money, armour (sampled every 0.25 s while alive in live rounds)');
  console.log('    slot name                   group     samples  healthAt  scoreboard health  money  armour  health updates/round');
  for (const p of sides(d)) {
    let n = 0, h = 0, sh = 0, m = 0, a = 0;
    for (const r of d.live) {
      for (let t = r.freezeEndTime + 0.1; t < r.endTime; t += 0.25) {
        const s = tl.playerAt(p.slot, t);
        if (!s?.alive) continue;
        n++;
        if (tl.healthAt(p.slot, t) !== null) h++;
        const sb = tl.scoreboardInfoAt(p.slot, t);
        if (sb.health !== null) sh++;
        if (sb.money !== null || s.money !== null) m++;
        if (s.armor !== null) a++;
      }
    }
    const hs = data.playerHealth.find((x) => x.slot === p.slot)?.s;
    let ups = 0;
    if (hs) for (let i = 0; i < hs.t.length; i++) if (inLive(d, hs.t[i]) && !Number.isNaN(hs.v[i])) ups++;
    const group = p.slot === rec ? 'recorder' : !rec ? 'player' : tl.teamAt(p.slot, data.info.endTime) === recTeam ? 'teammate' : 'enemy';
    console.log(`    ${String(p.slot).padStart(4)} ${p.name.slice(0, 22).padEnd(22)} ${group.padEnd(9)} ${String(n).padStart(7)}  ${pct(h, n).padStart(8)}  ${pct(sh, n).padStart(17)}  ${pct(m, n).padStart(5)}  ${pct(a, n).padStart(6)}  ${f1(ups / Math.max(1, d.live.length)).padStart(8)}`);
  }
}

/** 4. Shots: spread, punch, velocity, angle precision, and shots the events left out. */
function shotsCheck(d: Demo) {
  const { data, tl } = d;
  const shots = data.shots.filter((s) => inLive(d, s.time));
  section('Shots (live rounds)');
  const withSpread = shots.filter((s) => s.spread).length, withPunch = shots.filter((s) => s.punch).length, withVel = shots.filter((s) => s.velocity).length;
  console.log(`  ${shots.length} shot events: spread on ${pct(withSpread, shots.length)}, punch on ${pct(withPunch, shots.length)}, velocity on ${pct(withVel, shots.length)}; shooter unknown (dropped) ${data.stats.shotsDropped}, given back ${data.stats.shotsReassigned}`);
  const sp = step(shots.map((s) => s.angles[0])), sy = step(shots.map((s) => s.angles[1]));
  console.log(`  shot angle precision: pitch step ${sp.step} deg (common ${sp.common}), yaw step ${sy.step} deg (common ${sy.common})`);
  // the player model restarts its shoot sequence for every shot: count those against the events
  console.log('  per player: shot events, shoot animations started (model sequence *_shoot_* or restart), events per animation');
  for (const p of sides(d)) {
    const ev = shots.filter((s) => s.slot === p.slot && s.weapon !== 'knife').length;
    let anims = 0;
    for (const a of tl.playerAnimEvents(p.slot)) {
      if (!inLive(d, a.time)) continue;
      const label = (sequenceLabels(a.model)[a.sequence] ?? '').toLowerCase();
      if (/_shoot_/.test(label) && !/(grenade|knife|c4)$/.test(label)) anims++;
    }
    console.log(`    ${String(p.slot).padStart(4)} ${p.name.slice(0, 22).padEnd(22)} ${String(ev).padStart(5)} ${String(anims).padStart(6)}  ${anims ? f2(ev / anims) : '-'}`);
  }
}

/** 5. Reloads and weapon switches from the player model; the recorder's own clip as a check. */
function reloads(d: Demo, actions: Map<number, VmAction[]>) {
  const { data } = d;
  section('Reloads, weapon switches, throws from the player model (live rounds)');
  console.log('    slot name                   reloads  switches  throws  knife');
  for (const p of sides(d)) {
    const a = (actions.get(p.slot) ?? []).filter((x) => inLive(d, x.time));
    const c = (k: string) => a.filter((x) => x.kind === k).length;
    console.log(`    ${String(p.slot).padStart(4)} ${p.name.slice(0, 22).padEnd(22)} ${String(c('reload')).padStart(7)}  ${String(c('draw')).padStart(8)}  ${String(c('throw')).padStart(6)}  ${String(c('knife') + c('stab')).padStart(5)}`);
  }
  const rec = data.info.recorderSlot, hud = data.hud;
  if (!rec || !hud) return;
  // the recorder's real reloads: the clip goes up while the same weapon stays in hand
  const real: number[] = [];
  for (let i = 1; i < hud.clip.t.length; i++) {
    const t = hud.clip.t[i];
    if (!inLive(d, t)) continue;
    if (hud.clip.v[i] > hud.clip.v[i - 1] && seriesAt(hud.weaponId, t) === seriesAt(hud.weaponId, t - 0.05)) real.push(t);
  }
  const fromModel = (actions.get(rec) ?? []).filter((x) => x.kind === 'reload' && inLive(d, x.time)).map((x) => x.time);
  const matched = fromModel.filter((t) => real.some((r) => r >= t && r <= t + 4)).length;
  const found = real.filter((r) => fromModel.some((t) => r >= t && r <= t + 4)).length;
  console.log(`  recorder check: ${real.length} clip refills in the HUD, ${fromModel.length} reloads from the model; ${found} of the refills have a model reload before them, ${matched} of the model reloads end in a refill`);
}

/** 6. Grenades: their entities, owners and the throw that started them. */
function grenades(d: Demo, actions: Map<number, VmAction[]>) {
  const { tl, data } = d;
  section('Grenades (entities seen in live rounds, sampled every 0.05 s)');
  interface Life { index: number; model: string; first: number; last: number; owner: number }
  const lives: Life[] = [];
  const open = new Map<number, Life>();
  for (const r of d.live) {
    for (let t = r.freezeEndTime; t <= r.endTime + 3; t += 0.05) {
      const seen = new Set<number>();
      for (const e of tl.sample(t).entities) {
        if (!/w_(flashbang|hegrenade|smokegrenade)\.mdl$/.test(e.model)) continue;
        seen.add(e.index);
        const l = open.get(e.index);
        if (l && l.model === e.model && t - l.last < 0.5) { l.last = t; if (!l.owner && e.owner) l.owner = e.owner; continue; }
        const n: Life = { index: e.index, model: e.model, first: t, last: t, owner: e.owner };
        open.set(e.index, n);
        lives.push(n);
      }
      for (const [i, l] of open) if (!seen.has(i) && t - l.last > 0.5) open.delete(i);
    }
  }
  // dropped grenades lie still on the floor: a thrown one is new and moves
  const kinds = ['flashbang', 'hegrenade', 'smokegrenade'];
  const throws = [...actions].flatMap(([slot, a]) => a.filter((x) => x.kind === 'throw').map((x) => ({ slot, t: x.time, w: x.weaponModel ?? '' })));
  for (const k of kinds) {
    const ls = lives.filter((l) => l.model.includes(k));
    const owned = ls.filter((l) => l.owner >= 1 && l.owner <= data.info.maxClients);
    let one = 0, agree = 0, withThrow = 0;
    for (const l of ls) {
      const cand = throws.filter((x) => x.w.includes(k.replace('grenade', '')) && l.first - x.t >= -0.1 && l.first - x.t <= 1.0);
      if (cand.length) withThrow++;
      if (cand.length === 1) { one++; if (cand[0].slot === l.owner) agree++; }
    }
    console.log(`  ${k.padEnd(13)} ${String(ls.length).padStart(4)} grenades: owner set on ${pct(owned.length, ls.length)}; a throw animation of that kind within 1 s before on ${pct(withThrow, ls.length)} (exactly one thrower ${one}, of those the owner agrees ${agree})`);
  }
  const flashes = data.effects.filter((e) => e.type === 'flashbang' && inLive(d, e.time));
  let flashOwned = 0;
  for (const f of flashes) {
    const ent = Number(f.data?.entity ?? 0);
    const g = lives.find((l) => l.index === ent && l.model.includes('flashbang') && f.time >= l.first - 0.1 && f.time <= l.last + 0.3);
    if (g && g.owner) flashOwned++;
  }
  console.log(`  ${flashes.length} flashbang pops: tied to a grenade entity with an owner on ${pct(flashOwned, flashes.length)}`);
}

/** 7. What a player carries, damage. */
function carriedDamage(d: Demo) {
  const { tl, data } = d;
  section('Carried weapons, damage');
  const wm = tl.weaponMenu;
  console.log(`  weaponMenu.carried: ${wm ? `${wm.carried.length} changes` : 'none'}${data.info.hltv ? ' (HLTV)' : ' (the recorder only)'}`);
  console.log(`  Damage messages (the recorder only): ${tl.damages?.length ?? 0}`);
  // health drops of everybody and the enemy shots just before them
  let drops = 0, none = 0, one = 0, many = 0;
  for (const p of sides(d)) {
    const hs = data.playerHealth.find((x) => x.slot === p.slot)?.s;
    if (!hs) continue;
    for (let i = 1; i < hs.t.length; i++) {
      const t = hs.t[i];
      if (!inLive(d, t) || Number.isNaN(hs.v[i]) || Number.isNaN(hs.v[i - 1]) || hs.v[i] >= hs.v[i - 1] || hs.v[i] <= 0) continue;
      drops++;
      const team = tl.teamAt(p.slot, t);
      const shooters = new Set(data.shots.filter((s) => s.time >= t - 0.3 && s.time <= t + 0.02 && tl.teamAt(s.slot, t) !== team).map((s) => s.slot));
      if (shooters.size === 0) none++; else if (shooters.size === 1) one++; else many++;
    }
  }
  console.log(`  health drops (not deaths) of all players: ${drops}; enemy shots in the 0.3 s before: none ${pct(none, drops)}, one shooter ${pct(one, drops)}, two or more ${pct(many, drops)}`);
}

// ------------------------------------------------------------------ the site's Aim numbers for one player

/** Weapon's accurate speed (horizontal units/s) as the site's hover text gives it; null = left out. */
function accurateSpeed(w: string): number | null {
  if (['ak47', 'm4a1', 'famas', 'galil', 'aug', 'sg552', 'm249'].includes(w)) return 140;
  if (w === 'scout' || w === 'p90') return 170;
  if (w === 'awp') return 10;
  if (['glock18', 'usp', 'p228', 'deagle', 'fiveseven', 'elite', 'sg550', 'g3sg1'].includes(w)) return 0;
  return null; // SMGs, shotguns, knife, grenades
}

function compare(d: Demo, steamId: string, actions: Map<number, VmAction[]>, site: Map<string, { avg: string; n: string }> | null) {
  const { tl, data, map } = d;
  const me = data.players.find((p) => p.steamId === steamId);
  section(`The site's numbers for ${steamId}`);
  if (!me) { console.log('  not in this demo'); return; }
  if (!map) { console.log('  no map: skipped'); return; }
  const slot = me.slot;
  const kills = data.kills.filter((k) => inLive(d, k.time) || d.live.some((r) => k.time >= r.startTime && k.time <= r.endTime + 0.5));
  const liveK = kills.filter((k) => countsAsKill(k) && k.killer === slot).length;
  const liveD = kills.filter((k) => k.victim === slot).length;
  const allK = data.kills.filter((k) => countsAsKill(k) && k.killer === slot).length;
  const allD = data.kills.filter((k) => k.victim === slot).length;

  const speedAt = (t: number): number => {
    const p = tl.playerAt(slot, t);
    return p ? Math.hypot(p.velocity[0], p.velocity[1]) : NaN;
  };
  const grounded = (p: PlayerState): boolean => {
    const down = p.ducking ? 18 : 36;
    for (const [dx, dy] of [[0, 0], [15, 15], [-15, 15], [15, -15], [-15, -15]]) {
      const a: Vec3 = [p.origin[0] + dx, p.origin[1] + dy, p.origin[2] - down + 2];
      const b: Vec3 = [a[0], a[1], a[2] - 6];
      if (map.trace(a, b).fraction < 1) return true;
    }
    return false;
  };

  const myShots = data.shots.filter((s) => s.slot === slot && inLive(d, s.time) && s.weapon !== 'knife');
  const first: ShotEvent[] = [];
  let prevT = -Infinity;
  for (const s of myShots) {
    const reset = s.punch ? s.punch[0] === 0 && s.punch[1] === 0 : s.time - prevT > 0.5;
    if (reset) first.push(s);
    prevT = s.time;
  }
  // first shots while moving; stopped before the first shot
  let fm = 0, fmN = 0, st = 0, stN = 0, allMoving = 0, allN = 0, inAir = 0;
  for (const s of myShots) {
    const lim = accurateSpeed(s.weapon);
    const p = tl.playerAt(slot, s.time);
    if (!p) continue;
    const g = grounded(p);
    if (!g) inAir++;
    if (lim === null || !g) continue;
    allN++;
    const v = s.velocity ? Math.hypot(s.velocity[0], s.velocity[1]) : speedAt(s.time);
    if (v > lim + (lim === 0 ? 1 : 0)) allMoving++;
  }
  for (const s of first) {
    const lim = accurateSpeed(s.weapon);
    const p = tl.playerAt(slot, s.time);
    if (lim === null || !p || !grounded(p)) continue;
    const thr = lim + (lim === 0 ? 1 : 0);
    const v = s.velocity ? Math.hypot(s.velocity[0], s.velocity[1]) : speedAt(s.time);
    fmN++;
    if (v > thr) fm++;
    let fast = false;
    for (let t = s.time - 0.3; t < s.time; t += 0.02) if (speedAt(t) > thr) { fast = true; break; }
    if (fast) { stN++; if (v <= thr) st++; }
  }

  // enemies coming into view: head or chest in line of sight and inside the 90 degree view
  interface Spot { t: number; enemy: number; err: number; height: number; reaction: number | null; move: number | null }
  const spots: Spot[] = [];
  const lastSeen = new Map<number, number>();
  const ft = data.frameTime;
  const DEBOUNCE = 1.0;
  for (let f = 0; f < ft.length; f++) {
    const t = ft[f];
    if (!inLive(d, t)) continue;
    const meNow = tl.playerAt(slot, t);
    if (!meNow?.alive || !meNow.present) continue;
    const eye = eyeOf(meNow);
    const [vp, vy] = meNow.viewAngles;
    const enemy = enemyOf(meNow.team);
    for (const e of data.players) {
      if (!enemy || tl.teamAt(e.slot, t) !== enemy) continue;
      const ep = tl.playerAt(e.slot, t);
      if (!ep?.alive || !ep.present) continue;
      const head = headOf(ep), chest = chestOf(ep);
      const [hp, hy] = anglesTo(eye, head);
      const inView = Math.abs(wrap(hy - vy)) <= 45 && Math.abs(hp - vp) <= 37;
      if (!inView) continue;
      if (!clear(map, eye, head) && !clear(map, eye, chest)) continue;
      const prev = lastSeen.get(e.slot);
      lastSeen.set(e.slot, t);
      if (prev !== undefined && t - prev <= DEBOUNCE) continue;
      spots.push({ t, enemy: e.slot, err: angleBetween(vp, vy, hp, hy), height: Math.abs(vp - hp), reaction: null, move: null });
    }
  }
  for (const sp of spots) {
    // first shot aimed at them within 1 s: the shot's line passes within 4 degrees of head or chest
    for (const s of myShots) {
      if (s.time <= sp.t || s.time > sp.t + 1) continue;
      const a = tl.playerAt(slot, s.time), b = tl.playerAt(sp.enemy, s.time);
      if (!a || !b?.alive) continue;
      const eye = eyeOf(a);
      const [hp, hy] = anglesTo(eye, headOf(b)), [cp, cy] = anglesTo(eye, chestOf(b));
      const ap = s.angles[0] + (s.punch?.[0] ?? 0), ay = s.angles[1] + (s.punch?.[1] ?? 0);
      if (Math.min(angleBetween(ap, ay, hp, hy), angleBetween(ap, ay, cp, cy)) <= 4) { sp.reaction = s.time - sp.t; break; }
    }
    if (sp.err >= 3) {
      for (let f = bsearchLE(ft, sp.t) + 1; f < ft.length && ft[f] <= sp.t + 1; f++) {
        const a = tl.playerAt(slot, ft[f]), b = tl.playerAt(sp.enemy, ft[f]);
        if (!a?.alive || !b?.alive) break;
        const [hp, hy] = anglesTo(eyeOf(a), headOf(b));
        if (angleBetween(a.viewAngles[0], a.viewAngles[1], hp, hy) < sp.err - 1) { sp.move = ft[f] - sp.t; break; }
      }
    }
  }
  const shotAt = spots.filter((s) => s.reaction !== null);

  // first bullet on target: first bullets within 2 degrees of a visible enemy, aim traced onto a box
  let onN = 0, on = 0;
  for (const s of first) {
    const a = tl.playerAt(slot, s.time);
    if (!a) continue;
    const eye = eyeOf(a);
    const ap = s.angles[0] + (s.punch?.[0] ?? 0), ay = s.angles[1] + (s.punch?.[1] ?? 0);
    const fwd = forward(ap, ay);
    const end: Vec3 = [eye[0] + fwd[0] * 8192, eye[1] + fwd[1] * 8192, eye[2] + fwd[2] * 8192];
    const wall = map.trace(eye, end).fraction;
    let near = false, hit = false;
    for (const e of data.players) {
      const b = tl.playerAt(e.slot, s.time);
      if (!b?.alive || !b.present || b.team === a.team || (b.team !== 'T' && b.team !== 'CT')) continue;
      const head = headOf(b), chest = chestOf(b);
      const [hp, hy] = anglesTo(eye, head), [cp, cy] = anglesTo(eye, chest);
      const visible = clear(map, eye, head) || clear(map, eye, chest);
      if (visible && Math.min(angleBetween(ap, ay, hp, hy), angleBetween(ap, ay, cp, cy)) <= 2) near = true;
      const tb = segmentBox(eye, end, b.origin, 16, 16, b.ducking ? 18 : 36);
      if (tb !== null && tb < wall) hit = true;
    }
    if (near) { onN++; if (hit) on++; }
  }

  // trades: the killer killed by a teammate within 3 s / 5 s
  const deaths = data.kills.filter((k) => k.victim === slot && inLive(d, k.time) || (k.victim === slot && d.live.some((r) => k.time >= r.freezeEndTime && k.time <= r.endTime + 0.5)));
  const traded = (w: number) => deaths.filter((k) => k.killer > 0 && data.kills.some((x) => countsAsKill(x) && x.victim === k.killer && x.time > k.time && x.time <= k.time + w && tl.teamAt(x.killer, x.time) === tl.teamAt(slot, k.time))).length;

  const reloadsN = (actions.get(slot) ?? []).filter((x) => x.kind === 'reload' && inLive(d, x.time)).length;
  const row = (name: string, ours: string, n: string | number, siteKey?: string) => {
    const s = siteKey ? site?.get(siteKey) : undefined;
    console.log(`  ${name.padEnd(34)} ${ours.padStart(10)} ${`(${n})`.padStart(7)}   ${s ? `${s.avg.padStart(9)} (${s.n})` : ''}`);
  };
  console.log(`  slot ${slot} ${me.name}; demo ${''.padEnd(26)}      ${site ? 'site' : ''}`);
  row('kills (live rounds / whole demo)', `${liveK} / ${allK}`, '-');
  row('deaths (live rounds / whole demo)', `${liveD} / ${allD}`, '-');
  row('deaths traded within 3 s / 5 s', `${traded(3)} / ${traded(5)}`, deaths.length);
  row('shot events (not knife)', String(myShots.length), '-');
  row('first bullets (recoil reset)', String(first.length), '-');
  row('First shots while moving', pct(fm, fmN), fmN, 'First shots while moving');
  row('Stopped before first shot', pct(st, stN), stN, 'Stopped before first shot');
  row('Fire while moving', pct(allMoving, allN), allN, 'Fire while moving');
  row('Fire while jumping (shots in air)', pct(inAir, myShots.length), myShots.length, 'Fire while jumping');
  row('First bullet on target', pct(on, onN), onN, 'First bullet on target');
  row('Crosshair placement error, all', `${f1(mean(spots.map((s) => s.err)))}°`, spots.length, 'Crosshair placement error');
  row('  median', `${f1(quantile(spots.map((s) => s.err), 0.5))}°`, spots.length);
  row('  only spots shot at within 1 s', `${f1(mean(shotAt.map((s) => s.err)))}°`, shotAt.length);
  row('Crosshair height error, all', `${f1(mean(spots.map((s) => s.height)))}°`, spots.length, 'Crosshair height error');
  row('  only spots shot at within 1 s', `${f1(mean(shotAt.map((s) => s.height)))}°`, shotAt.length);
  row('Placement within 5°, all', pct(spots.filter((s) => s.err <= 5).length, spots.length), spots.length, 'Placement within 5°');
  row('Reaction to first shot', `${f1(mean(shotAt.map((s) => s.reaction! * 1000)))}ms`, shotAt.length, 'Reaction to first shot');
  const moves = spots.filter((s) => s.move !== null);
  row('Reaction to first move', `${f1(mean(moves.map((s) => s.move! * 1000)))}ms`, moves.length, 'Reaction to first move');
  row('reloads (player model)', String(reloadsN), '-');
}

function readSiteAim(file: string | undefined): Map<string, { avg: string; n: string }> | null {
  if (!file) return null;
  const h = readFileSync(file, 'utf8');
  const i = h.indexOf('>Aim<');
  if (i < 0) return null;
  const part = h.slice(i, h.indexOf('</table>', i));
  const out = new Map<string, { avg: string; n: string }>();
  for (const m of part.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => c[1].replace(/<[^>]*>/g, ' ').replace(/&deg;/g, '°').replace(/\s+/g, ' ').trim());
    if (cells.length >= 3 && cells[0]) out.set(cells[0], { avg: cells[1], n: cells[2] });
  }
  return out;
}

// ------------------------------------------------------------------ HLTV demo against the player's own recording of the same match

/** The recorder of `c` as the HLTV demo `h` shows him, against what his own demo says exactly. */
function pair(h: Demo, c: Demo) {
  const rec = c.data.info.recorderSlot;
  const steam = c.data.players.find((p) => p.slot === rec)?.steamId;
  const hs = h.data.players.find((p) => p.steamId === steam)?.slot;
  section(`HLTV ${path.basename(h.file)} against the recording ${path.basename(c.file)}`);
  if (!steam || !hs) { console.log('  the recorder is not in the HLTV demo'); return; }
  // clock offset from the kills both demos have (same killer and victim, in order)
  const sid = (d: Demo, slot: number) => d.data.players.find((p) => p.slot === slot)?.steamId ?? '';
  const hk = h.data.kills.map((k) => ({ key: `${sid(h, k.killer)}>${sid(h, k.victim)}`, t: k.time }));
  const diffs: number[] = [];
  let j = 0;
  for (const k of c.data.kills) {
    const key = `${sid(c, k.killer)}>${sid(c, k.victim)}`;
    while (j < hk.length && hk[j].key !== key) j++;
    if (j < hk.length) { diffs.push(k.time - hk[j].t); j++; }
  }
  let off = quantile(diffs, 0.5);
  console.log(`  ${diffs.length} kills in both; recording clock - HLTV clock: median ${f2(off)} s (spread ${f2(quantile(diffs, 0.1))} .. ${f2(quantile(diffs, 0.9))})`);
  const pov = c.data.pov, ft = c.data.frameTime;
  const frames: number[] = [];
  for (let f = 0; f < ft.length; f += 5) if (pov.obsMode[f] === 0 && pov.health[f] > 0 && inLive(c, ft[f])) frames.push(f);
  const yawErr = (o: number) => {
    const e: number[] = [];
    for (let i = 0; i < frames.length; i += 4) {
      const p = h.tl.playerAt(hs, ft[frames[i]] - o);
      if (p?.alive) e.push(Math.abs(wrap(p.viewAngles[1] - pov.yaw[frames[i]])));
    }
    return quantile(e, 0.5);
  };
  // the kill messages and the view do not reach the two demos with the same delay: fit the view
  let best = off, bestErr = yawErr(off);
  for (let o = off - 0.5; o <= off + 0.5; o += 0.005) { const e = yawErr(o); if (e < bestErr) { bestErr = e; best = o; } }
  off = best;
  const dp: number[] = [], dy: number[] = [], dpos: number[] = [];
  for (const f of frames) {
    const p = h.tl.playerAt(hs, ft[f] - off), q = c.tl.playerAt(rec, ft[f]);
    if (!p?.alive || !q) continue;
    dp.push(Math.abs(wrap(p.viewAngles[0] - pov.pitch[f])));
    dy.push(Math.abs(wrap(p.viewAngles[1] - pov.yaw[f])));
    dpos.push(Math.hypot(p.origin[0] - q.origin[0], p.origin[1] - q.origin[1], p.origin[2] - q.origin[2]));
  }
  const q3 = (v: number[], u: string) => `median ${f2(quantile(v, 0.5))}${u}, 90% ${f2(quantile(v, 0.9))}${u}, 99% ${f2(quantile(v, 0.99))}${u}`;
  console.log(`  view fitted at offset ${f2(off)} s; ${dp.length} moments while alive`);
  console.log(`  pitch (HLTV -3 * model pitch vs exact): ${q3(dp, ' deg')}`);
  console.log(`  yaw: ${q3(dy, ' deg')}`);
  console.log(`  place: ${q3(dpos, ' u')}`);
  // speed at the recorder's own shots: his game's velocity against the HLTV positions
  const own = c.data.shots.filter((s) => s.slot === rec && s.velocity && inLive(c, s.time));
  const dv: number[] = [];
  let agree = 0, n = 0;
  for (const s of own) {
    const p = h.tl.playerAt(hs, s.time - off);
    if (!p?.alive) continue;
    const vt = Math.hypot(s.velocity![0], s.velocity![1]), vh = Math.hypot(p.velocity[0], p.velocity[1]);
    dv.push(Math.abs(vt - vh));
    n++;
    if ((vt > 140) === (vh > 140)) agree++;
  }
  console.log(`  horizontal speed at ${n} own shots: error ${q3(dv, ' u/s')}; same side of 140 u/s on ${pct(agree, n)}`);
  // the recorder's shots that the HLTV demo also has
  const mine = c.data.shots.filter((s) => s.slot === rec && inLive(c, s.time) && s.weapon !== 'knife');
  const theirs = h.data.shots.filter((s) => s.slot === hs && s.weapon !== 'knife').map((s) => s.time + off);
  const found = mine.filter((s) => theirs.some((t) => Math.abs(t - s.time) < 0.06)).length;
  console.log(`  own shots ${mine.length}; also in the HLTV demo ${found} (${pct(found, mine.length)})`);
}

// ------------------------------------------------------------------ run

const pairIdx = args.indexOf('--pair');
if (pairIdx >= 0) {
  pair(load(args[pairIdx + 1]), load(args[pairIdx + 2]));
  process.exit(0);
}
const player = opt('--player');
const site = readSiteAim(opt('--site-player'));
for (const file of files) {
  const t0 = performance.now();
  const d = load(file);
  console.log(`\n==== ${path.basename(file)}  ${d.data.info.mapName}  ${(performance.now() - t0).toFixed(0)} ms to parse`);
  const actions = new Map<number, VmAction[]>();
  for (const p of sides(d)) actions.set(p.slot, buildVmActions(p.slot, d.tl.playerAnimEvents(p.slot), d.data.shots, d.data.sounds, sequenceLabels) ?? []);
  frames(d);
  pitchCheck(d);
  steamIds(d);
  healthMoney(d);
  shotsCheck(d);
  reloads(d, actions);
  grenades(d, actions);
  carriedDamage(d);
  if (player) compare(d, player, actions, site);
}
