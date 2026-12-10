// Checks the lightmap extents computed by src/render/map/lightmap.ts against the BSP itself:
// sorting faces by light offset, each face's data must end where the next one starts.
//   node tools/map-lmcheck.ts de_cbble de_dust2 ...
import '../server/env.ts';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { parseBsp } from '../src/formats/bsp.ts';
import { computeSurfaces } from '../src/render/map/lightmap.ts';

const GAME = process.env.CS16_DIR || 'C:/Program Files (x86)/Steam/steamapps/common/Half-Life';
async function readGame(rel: string): Promise<Uint8Array | null> {
  for (const d of ['cstrike', 'cstrike_downloads', 'valve']) {
    try { return new Uint8Array(await fsp.readFile(path.join(GAME, d, rel))); } catch { /* next */ }
  }
  return null;
}
for (const name of process.argv.slice(2)) {
  const b = await readGame(`maps/${name}.bsp`);
  if (!b) { console.log(name, 'missing'); continue; }
  const bsp = parseBsp(b);
  const surf = computeSurfaces(bsp);
  const faces: number[] = [];
  for (let f = 0; f < bsp.faceLightOfs.length; f++) if (bsp.faceLightOfs[f] >= 0 && surf.numStyles[f] > 0) faces.push(f);
  faces.sort((a, c) => bsp.faceLightOfs[a] - bsp.faceLightOfs[c]);
  let ok = 0, shared = 0;
  const bad: string[] = [];
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const size = surf.lmW[f] * surf.lmH[f] * 3 * surf.numStyles[f];
    const next = i + 1 < faces.length ? bsp.faceLightOfs[faces[i + 1]] : bsp.lighting.length;
    const gap = next - bsp.faceLightOfs[f];
    if (gap === 0) { shared++; continue; }
    if (gap === size) ok++;
    else bad.push(`face ${f} tex ${bsp.textures[bsp.texinfoMiptex[bsp.faceTexinfo[f]]].name} ${surf.lmW[f]}x${surf.lmH[f]}x${surf.numStyles[f]} = ${size} bytes, gap ${gap}${bsp.faceLightOfs[f] + size > bsp.lighting.length ? ' PAST END' : ''}`);
  }
  console.log(`${name}: ${faces.length} lit faces, ${ok} exact, ${shared} sharing an offset, ${bad.length} different`);
  for (const s of bad.slice(0, 6)) console.log('   ', s);
}
