// What the Trainer's rules read besides the demo, loaded in the page the way tools/trainer-review.ts
// loads it from disk: the map's line traces and bomb sites (src/render/map/tracemap.ts, the same code
// the tool and the tests use, so the app and the tool give the same review) and the sequence names of
// the player models (reloads, throws and shots that only the animation shows).
import type { DemoTimeline } from '../contract/types.ts';
import type { GameFS } from '../core/gamefs.ts';
import { parseBsp } from '../formats/bsp.ts';
import { parseMdl } from '../formats/mdl.ts';
import { traceMap } from '../render/map/tracemap.ts';
import type { TrainerInput } from '../trainer/context.ts';

/** The input for one player of an open demo. Missing files leave that part out: the rules that
 *  need it then say "not checked". */
export async function trainerInput(fs: GameFS, tl: DemoTimeline, slot: number): Promise<TrainerInput> {
  const [map, labels] = await Promise.all([mapOf(fs, tl.info.mapName), labelsOf(fs, tl)]);
  return { tl, slot, map, labels };
}

async function mapOf(fs: GameFS, mapName: string) {
  let name = mapName.replace(/\\/g, '/').toLowerCase();
  name = name.substring(name.lastIndexOf('/') + 1).replace(/\.bsp$/, '');
  try {
    const bytes = await fs.read(`maps/${name}.bsp`);
    return bytes ? traceMap(parseBsp(bytes)) : null;
  } catch (err) {
    console.warn('[trainer] map not read', err);
    return null;
  }
}

/** Sequence names of every player model the demo's players wore ([] for a model not found). */
async function labelsOf(fs: GameFS, tl: DemoTimeline) {
  if (!tl.playerAnimEvents) return null;
  const models = new Set<string>();
  for (const p of tl.players) for (const e of tl.playerAnimEvents(p.slot)) if (e.model) models.add(e.model);
  const names = new Map<string, string[]>();
  await Promise.all([...models].map(async (m) => {
    try {
      const bytes = await fs.read(m);
      names.set(m, bytes ? parseMdl(bytes).sequences.map((s) => s.label) : []);
    } catch {
      names.set(m, []);
    }
  }));
  return (model: string) => names.get(model) ?? [];
}
