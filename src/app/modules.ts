// Loads the other modules by their real paths. import.meta.glob only lists files that exist, so a
// module that is not written yet or fails to load becomes a clear error for its own area while
// the rest of the app keeps working.
import type { GameFS } from '../core/gamefs.ts';
import type {
  CsHud, GameAudioApi, MapModel, ParseOptions, RoundKills, ViewerApi,
} from '../contract/modules.ts';
import type { DemoTimeline } from '../contract/types.ts';
import type { ProjectHosts } from '../highlights/index.ts';
import type { StudioApp } from './app.ts';

const loaders = import.meta.glob([
  '/src/demo/client.ts',
  '/src/demo/analysis.ts',
  '/src/render/map/index.ts',
  '/src/render/viewer.ts',
  '/src/hud/index.ts',
  '/src/audio/gameaudio.ts',
  '/src/highlights/index.ts',
]);

export interface DemoClientModule { parseDemoInWorker(bytes: Uint8Array, opts?: ParseOptions): Promise<DemoTimeline> }
export interface AnalysisModule {
  killsByRound(tl: DemoTimeline, slot: number): RoundKills[];
}
export interface MapModule { loadMap(fs: GameFS, mapName: string, onProgress?: (f: number) => void, opts?: { lightStyles?: Map<number, string> }): Promise<MapModel> }
export interface ViewerModule { Viewer: new (canvas: HTMLCanvasElement, fs: GameFS) => ViewerApi }
export interface HudModule { loadHud(fs: GameFS): Promise<CsHud> }
export interface AudioModule { GameAudio: new (fs: GameFS, tl: DemoTimeline, map?: MapModel | null) => GameAudioApi }
export interface HighlightsModule { mountHighlights(hosts: ProjectHosts, app: StudioApp): unknown }

interface Spec { path: string; label: string; exports: string[] }

export const MODULES = {
  demo: { path: '/src/demo/client.ts', label: 'Demo parser', exports: ['parseDemoInWorker'] },
  analysis: { path: '/src/demo/analysis.ts', label: 'Demo analysis', exports: ['killsByRound'] },
  map: { path: '/src/render/map/index.ts', label: 'Map loader', exports: ['loadMap'] },
  viewer: { path: '/src/render/viewer.ts', label: '3D viewer', exports: ['Viewer'] },
  hud: { path: '/src/hud/index.ts', label: 'HUD', exports: ['loadHud'] },
  audio: { path: '/src/audio/gameaudio.ts', label: 'Game sound', exports: ['GameAudio'] },
  highlights: { path: '/src/highlights/index.ts', label: 'Highlights', exports: ['mountHighlights'] },
} satisfies Record<string, Spec>;

export type ModuleKey = keyof typeof MODULES;
interface ModuleTypes {
  demo: DemoClientModule;
  analysis: AnalysisModule;
  map: MapModule;
  viewer: ViewerModule;
  hud: HudModule;
  audio: AudioModule;
  highlights: HighlightsModule;
}

const cache = new Map<ModuleKey, Promise<unknown>>();

/** Import a module; rejects with a readable message when it is missing, broken or incomplete. */
export function loadModule<K extends ModuleKey>(key: K): Promise<ModuleTypes[K]> {
  let p = cache.get(key);
  if (!p) {
    const spec: Spec = MODULES[key];
    const file = spec.path.slice(1);
    p = (async () => {
      const load = loaders[spec.path];
      if (!load) throw new Error(`${spec.label}: ${file} is not in the project yet.`);
      let mod: Record<string, unknown>;
      try {
        mod = await load() as Record<string, unknown>;
      } catch (err) {
        throw new Error(`${spec.label}: ${file} failed to load (${(err as Error)?.message ?? err}).`);
      }
      const missing = spec.exports.filter((e) => typeof mod[e] !== 'function');
      if (missing.length) throw new Error(`${spec.label}: ${file} does not export ${missing.join(', ')}.`);
      return mod;
    })();
    cache.set(key, p);
  }
  return p as Promise<ModuleTypes[K]>;
}
