// Sounds the game's client makes on its own, which a demo therefore does not record:
//  - a bullet landing: the sound of the material it hit (EV_HLDM_PlayTextureSound) and, for every
//    second bullet on average, a ricochet (EV_HLDM_GunshotDecalTrace);
//  - a shell casing or a piece of a broken crate / pane / grate bouncing (CL_TempEntPlaySound);
//  - the bang of an explosion (R_Explosion plays one of three on top of the grenade's own sound).
// Where the bullets land and how the shells and pieces fly comes from the same code that draws
// them (render/shotsim.ts), so sound and picture agree. Random picks are hashed from the event's
// number: the same demo always sounds the same.
import type { DemoTimeline, Vec3 } from '../contract/types.ts';
import type { MapModel } from '../contract/modules.ts';
import { hashRand as rand, WEAPON_SHOTS } from '../render/bullets.ts';
import type { TextureTypes } from '../render/bullets.ts';
import { BOUNCE_SHOTSHELL, ShotSim } from '../render/shotsim.ts';
import { BREAK_CONCRETE, BREAK_FLESH, BREAK_GLASS, BREAK_METAL, BREAK_WOOD, breakMaterial, breakPieces } from '../render/shells.ts';
import type { ShellFlight } from '../render/shells.ts';
import { CHAN_AUTO, CHAN_STATIC, type PlannedSound } from './catalog.ts';

const ATTN_NORM = 0.8;
const CHAN_BODY = 4;

const numbered = (stem: string, ...n: number[]): string[] => n.map((k) => `${stem}${k}.wav`);

/** Material letter of materials.txt -> volume and samples of a bullet hitting it. */
const TEXTURE_SOUNDS: Record<string, { volume: number; samples: string[] }> = {
  C: { volume: 0.9, samples: numbered('player/pl_step', 1, 2) },
  M: { volume: 0.9, samples: numbered('player/pl_metal', 1, 2) },
  D: { volume: 0.9, samples: numbered('player/pl_dirt', 1, 2, 3) },
  V: { volume: 0.5, samples: numbered('player/pl_duct', 1) },
  G: { volume: 0.9, samples: numbered('player/pl_grate', 1, 4) },
  T: { volume: 0.8, samples: numbered('player/pl_tile', 1, 3, 2, 4) },
  S: { volume: 0.9, samples: numbered('player/pl_slosh', 1, 3, 2, 4) },
  N: { volume: 0.7, samples: numbered('player/pl_snow', 1, 2, 3) },
  W: { volume: 0.9, samples: numbered('debris/wood', 1, 2, 3) },
  Y: { volume: 0.8, samples: numbered('debris/glass', 1, 2, 3) },
  P: { volume: 0.8, samples: numbered('debris/glass', 1, 2, 3) },
};
const FLESH = { volume: 1, samples: numbered('weapons/bullet_hit', 1, 2) };
const RICOCHET = [...numbered('weapons/ric', 1, 2, 3, 4, 5), 'weapons/ric_conc-1.wav', 'weapons/ric_conc-2.wav'];
const RICOCHET_METAL = ['weapons/ric_metal-1.wav', 'weapons/ric_metal-2.wav'];
const EXPLOSIONS = numbered('weapons/explode', 3, 4, 5);

/** Bounce sounds of a piece, by what it is made of. */
const PIECE_SOUNDS: Record<number, string[]> = {
  [BREAK_GLASS]: numbered('debris/glass', 1, 2, 3, 4),
  [BREAK_METAL]: numbered('debris/metal', 1, 2, 3, 4, 5, 6),
  [BREAK_FLESH]: numbered('debris/flesh', 1, 2, 3, 5, 6, 7),
  [BREAK_WOOD]: numbered('debris/wood', 1, 2, 3, 4),
  [BREAK_CONCRETE]: numbered('debris/concrete', 1, 2, 3),
};
const SHELL_SOUNDS = numbered('player/pl_shell', 1, 2, 3);
const SHOTSHELL_SOUNDS = numbered('weapons/sshell', 1, 2, 3);

function pick<T>(list: T[], r: number): T {
  return list[Math.min(list.length - 1, Math.floor(r * list.length))];
}

function sound(time: number, origin: Vec3, channel: number, sample: string, volume: number, attenuation: number, pitch: number): PlannedSound {
  return { time, entity: 0, channel, sample, volume, attenuation, pitch, origin, stop: false, local: false, global: false, source: 'world' };
}

/** CL_TempEntPlaySound for every bounce of one flight. `shell`: a casing (0 = a piece of `material`). */
function bounceSounds(out: PlannedSound[], f: ShellFlight, start: number, shell: number, material: number, seed: number): void {
  const samples = shell ? (shell === BOUNCE_SHOTSHELL ? SHOTSHELL_SOUNDS : SHELL_SOUNDS) : PIECE_SOUNDS[material];
  if (!samples) return;
  f.bounces.forEach((b, k) => {
    const r = (n: number): number => rand(seed, k * 8 + n);
    let volume = 0.8;
    let pitch = 100;
    if (shell) {
      // a casing: always on a hard landing, else one bounce in four
      if (shell === BOUNCE_SHOTSHELL) volume *= 0.5;
      if (b.zvel < 200 && r(1) >= 0.25) return;
      volume *= Math.min(1, b.zvel / 350);
    } else {
      // a piece: one bounce in six
      if (r(1) >= 1 / 6) return;
      volume *= Math.min(1, b.zvel / 450);
      if (r(2) < 0.25) pitch = 95 + Math.floor(r(3) * 11);
    }
    if (volume < 0.02) return;
    out.push(sound(start + b.t, b.pos, CHAN_BODY, pick(samples, r(4)), volume, ATTN_NORM, pitch));
  });
}

/**
 * Every client-made sound of the demo. Works through the shots in slices and gives the page a
 * turn between them (`onProgress` 0..1).
 */
export async function worldSounds(
  tl: DemoTimeline, map: MapModel | null, texTypes: TextureTypes, onProgress?: (f: number) => void,
): Promise<PlannedSound[]> {
  const out: PlannedSound[] = [];
  const sim = new ShotSim(tl, map, texTypes);
  const shots = tl.shots;
  // blood near a bullet's end says the player in its way was really hit
  const blood = tl.effects.filter((e) => e.type === 'blood');
  const bloodTimes = Float64Array.from(blood, (e) => e.time);
  const hitFlesh = (time: number, pos: Vec3): boolean => {
    let lo = 0, hi = blood.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (bloodTimes[m] < time - 0.05) lo = m + 1; else hi = m; }
    for (let i = lo; i < blood.length && bloodTimes[i] <= time + 0.15; i++) {
      const o = blood[i].origin;
      if (Math.hypot(o[0] - pos[0], o[1] - pos[1], o[2] - pos[2]) < 64) return true;
    }
    return false;
  };

  let last = performance.now();
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (!WEAPON_SHOTS[s.weapon]) continue;
    if (map) {
      sim.shot(i).paths.forEach((path, p) => {
        const id = i * 16 + p;
        path.impacts.forEach((imp, k) => {
          if (imp.exit) return;
          const r = (n: number): number => rand(id * 8 + k, 200 + n);
          const tex = TEXTURE_SOUNDS[imp.texType] ?? TEXTURE_SOUNDS.C;
          out.push(sound(s.time, imp.pos, CHAN_STATIC, pick(tex.samples, r(1)), tex.volume, ATTN_NORM, 96 + Math.floor(r(2) * 16)));
          if (r(3) < 0.5) {
            const metal = imp.texType === 'M' || imp.texType === 'V';
            out.push(sound(s.time, imp.pos, CHAN_AUTO, pick(metal ? RICOCHET_METAL : RICOCHET, r(4)), 1, ATTN_NORM, 100));
          }
        });
        if (path.player && hitFlesh(s.time, path.player.pos)) {
          out.push(sound(s.time, path.player.pos, CHAN_STATIC, pick(FLESH.samples, rand(id, 210)), FLESH.volume, 1, 96 + Math.floor(rand(id, 211) * 16)));
        }
      });
    }
    const shell = sim.shell(i);
    if (shell) bounceSounds(out, shell, s.time, sim.shellSound(i), 0, i);
    if (performance.now() - last > 12) {
      onProgress?.(i / shots.length);
      await new Promise((done) => setTimeout(done, 0));
      last = performance.now();
    }
  }

  tl.effects.forEach((e, i) => {
    const d = e.data ?? {};
    if (e.type === 'explosion') {
      // CS sends an HE grenade's two fireballs as two explosions in the same instant: one bang
      const prev = tl.effects[i - 1];
      const twin = prev && prev.type === 'explosion' && e.time - prev.time < 0.05;
      if (!(Number(d.flags) & 4) && !twin) out.push(sound(e.time, e.origin, CHAN_STATIC, pick(EXPLOSIONS, rand(i, 220)), 1, 0.3, 100));
    } else if (e.type === 'other' && d.te === 'brass') {
      bounceSounds(out, sim.brass(i), e.time, Number(d.sound) || 1, 0, i + 7919);
    } else if (e.type === 'other' && d.te === 'breakmodel') {
      const material = breakMaterial(e);
      breakPieces(map, e, i, 1).forEach((f, k) => bounceSounds(out, f, e.time, 0, material, (i * 131 + k) * 7 + 3));
    }
  });
  onProgress?.(1);
  return out;
}
