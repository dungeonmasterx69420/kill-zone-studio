// Kills per round of the watched player (used by the Rounds list and the round strip), and the 3K/4K/ACE badge.
import type { StudioApp } from '../app/app.ts';
import type { RoundKills } from '../contract/modules.ts';
import { h } from './dom.ts';

export function badge(label: string): HTMLElement | string {
  if (label !== '3K' && label !== '4K' && label !== 'ACE') return '';
  return h('span.vg-badge', { class: label === 'ACE' ? 'is-ace' : null }, label);
}

/** killsByRound from src/demo/analysis.ts when it loaded, else counted here. */
export function roundKillsFor(app: StudioApp, slot: number): { rows: RoundKills[]; fromAnalysis: boolean } {
  const tl = app.timeline, st = app.stats;
  if (!tl || !st || !slot) return { rows: [], fromAnalysis: false };
  if (app.analysis) {
    try {
      return { rows: app.analysis.killsByRound(tl, slot), fromAnalysis: true };
    } catch (err) {
      app.problems.analysis = `Demo analysis failed: ${(err as Error).message}`;
    }
  }
  return { rows: st.killsByRoundLocal(slot), fromAnalysis: false };
}
