// Node check for module B's file readers: parses maps, WADs, sky TGAs, sprites and hud.txt straight
// from the game folder and prints what it found (missing textures, sky files, timings).
//   node tools/map-check.ts [de_inferno de_dust2 ...]
import '../server/env.ts';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { parseBsp } from '../src/formats/bsp.ts';
import { parseWad, decodeMiptex, type Wad } from '../src/formats/wad.ts';
import { decodeTga } from '../src/formats/tga.ts';
import { parseSprite } from '../src/formats/spr.ts';
import { parseHudTxt } from '../src/formats/hudtxt.ts';

const GAME = process.env.CS16_DIR || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Half-Life';
const DIRS = ['cstrike', 'cstrike_downloads', 'valve', 'valve_downloads'];

async function readGame(rel: string): Promise<Uint8Array | null> {
  for (const d of DIRS) {
    try { return new Uint8Array(await fsp.readFile(path.join(GAME, d, rel))); } catch { /* next */ }
  }
  return null;
}

const FALLBACK_WADS = ['decals.wad', 'halflife.wad', 'cstrike.wad', 'liquids.wad'];

async function checkMap(name: string) {
  const t0 = performance.now();
  const bytes = await readGame(`maps/${name}.bsp`);
  if (!bytes) { console.log(`${name}: no BSP`); return; }
  const bsp = parseBsp(bytes);
  const t1 = performance.now();
  const ws = bsp.entities[0] ?? {};
  const wadNames = (ws.wad ?? '').split(';').map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\\/g, '/').split('/').pop()!.toLowerCase());
  const wads: { name: string; wad: Wad }[] = [];
  const missingWads: string[] = [];
  for (const w of [...wadNames, ...FALLBACK_WADS.filter((f) => !wadNames.includes(f))]) {
    const b = await readGame(w);
    if (!b) { if (wadNames.includes(w)) missingWads.push(w); continue; }
    wads.push({ name: w, wad: parseWad(b) });
  }
  // textures used by faces of all models
  const used = new Set<number>();
  for (let f = 0; f < bsp.faceTexinfo.length; f++) used.add(bsp.texinfoMiptex[bsp.faceTexinfo[f]]);
  let embedded = 0, fromWad = 0;
  const missing: string[] = [];
  const bySource = new Map<string, number>();
  for (const i of used) {
    const t = bsp.textures[i];
    if (!t) { missing.push(`#${i}`); continue; }
    if (t.embedded) { decodeMiptex(t.embedded); embedded++; continue; }
    const hit = wads.find((w) => w.wad.miptex(t.name));
    if (hit) { decodeMiptex(hit.wad.miptex(t.name)!); fromWad++; bySource.set(hit.name, (bySource.get(hit.name) ?? 0) + 1); }
    else missing.push(t.name);
  }
  const t2 = performance.now();
  const sky = ws.skyname ?? '';
  const skyFiles: string[] = [];
  for (const s of ['rt', 'bk', 'lf', 'ft', 'up', 'dn']) {
    const b = await readGame(`gfx/env/${sky}${s}.tga`);
    if (!b) { skyFiles.push(`${s}:MISSING`); continue; }
    const img = decodeTga(b);
    skyFiles.push(`${s}:${img.width}x${img.height}`);
  }
  const classes = new Map<string, number>();
  for (const e of bsp.entities) classes.set(e.classname, (classes.get(e.classname) ?? 0) + 1);
  const brushEnts = bsp.entities.filter((e) => /^\*\d+$/.test(e.model ?? ''));
  console.log(`\n== ${name}: ${(bytes.length / 1e6).toFixed(1)} MB, parse ${(t1 - t0).toFixed(0)} ms, textures ${(t2 - t1).toFixed(0)} ms`);
  console.log(`  faces ${bsp.faceTexinfo.length}, world faces ${bsp.models[0].numFaces}, models ${bsp.models.length}, leaves ${bsp.leafContents.length}, nodes ${bsp.nodePlane.length}, lighting ${(bsp.lighting.length / 1e6).toFixed(2)} MB`);
  console.log(`  wad key: ${ws.wad}`);
  console.log(`  missing WADs: ${missingWads.join(', ') || 'none'}`);
  console.log(`  textures used ${used.size}: embedded ${embedded}, from WAD ${fromWad} (${[...bySource].map(([k, v]) => `${k} ${v}`).join(', ')}), missing ${missing.length} ${missing.join(' ')}`);
  console.log(`  sky "${sky}": ${skyFiles.join(' ')}`);
  console.log(`  bounds ${bsp.models[0].mins.map((v) => v.toFixed(0))} .. ${bsp.models[0].maxs.map((v) => v.toFixed(0))}`);
  console.log(`  brush entities: ${brushEnts.map((e) => `${e.model}=${e.classname}${e.rendermode ? `(rm${e.rendermode} amt${e.renderamt})` : ''}`).join(' ')}`);
  const special = [...used].map((i) => bsp.textures[i]?.name ?? '').filter((n) => /^[{!*+]|^sky/.test(n));
  console.log(`  special textures: ${special.join(' ')}`);
}

async function checkSprites() {
  const hud = await readGame('sprites/hud.txt');
  if (hud) {
    const defs = parseHudTxt(Buffer.from(hud).toString('latin1'));
    const r640 = defs.filter((d) => d.res === 640);
    console.log(`\nhud.txt: ${defs.length} entries, ${r640.length} at 640; first 640: ${JSON.stringify(r640[0])}`);
    const files = [...new Set(r640.map((d) => d.file))];
    for (const f of files) {
      const b = await readGame(`sprites/${f}.spr`);
      if (!b) { console.log(`  sprites/${f}.spr MISSING`); continue; }
      const s = parseSprite(b);
      console.log(`  ${f}.spr type ${s.type} texFormat ${s.texFormat} ${s.maxWidth}x${s.maxHeight} frames ${s.frames.length}`);
    }
  }
  for (const f of ['sprites/muzzleflash1.spr', 'sprites/smoke.spr', 'sprites/gas_puff_01.spr', 'sprites/zerogxplode.spr', 'sprites/laserbeam.spr', 'sprites/radio.spr']) {
    const b = await readGame(f);
    if (!b) { console.log(`  ${f} MISSING`); continue; }
    const s = parseSprite(b);
    const fr = s.frames[0];
    let opaque = 0;
    for (let i = 3; i < fr.rgba.length; i += 4) if (fr.rgba[i] > 0) opaque++;
    console.log(`  ${f}: type ${s.type} texFormat ${s.texFormat} ${s.maxWidth}x${s.maxHeight} frames ${s.frames.length}, frame0 ${fr.width}x${fr.height} origin ${fr.originX},${fr.originY}, alpha>0 ${opaque}/${fr.width * fr.height}`);
  }
}

const maps = process.argv.slice(2);
for (const m of maps.length ? maps : ['de_inferno', 'de_dust2', 'de_nuke', 'de_mirage', 'css_mirage_go', 'de_aztec', 'de_train', 'cs_office']) {
  try { await checkMap(m); } catch (e) { console.log(`${m}: ERROR ${(e as Error).stack}`); }
}
await checkSprites();
