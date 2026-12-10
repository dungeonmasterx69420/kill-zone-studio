// Jumps used by the transport bar and the keyboard: rounds, kills of the watched player, seconds.
import type { StudioApp } from './app.ts';

/** Seconds shown before a kill when jumping to it. */
export const KILL_LEAD = 3;

export function skipSeconds(app: StudioApp, s: number): void {
  if (app.frameSource) { app.seek(app.frameTime + s); return; }
  if (!app.timeline) return;
  app.seek(app.state.time + s);
}

/** Start of the round (end of freeze time), as the round strip uses it. */
export function roundPlayStart(r: { startTime: number; freezeEndTime: number }): number {
  return Number.isFinite(r.freezeEndTime) && r.freezeEndTime >= r.startTime ? r.freezeEndTime : r.startTime;
}

/** A round of the match itself (not warmup, knife round or a restart before the match went live). */
export function isLiveRound(r: { warmup: boolean; liveNumber: number }): boolean {
  return !r.warmup && r.liveNumber > 0;
}

/** The first live round of `list`, or the first round when `list` has no live round. */
function pickRound<R extends { warmup: boolean; liveNumber: number }>(list: R[]): R | undefined {
  return list.find(isLiveRound) ?? list[0];
}

/** Previous round. Warmup and restart rounds are skipped while there is a live round before them. */
export function prevRound(app: StudioApp): void {
  const st = app.stats;
  if (!st || !st.rounds.length) return;
  const t = app.state.time;
  const i = st.roundIndexAt(t);
  if (i < 0) return;
  const cur = roundPlayStart(st.rounds[i]);
  // well into this round: its own start comes first; pressed shortly after it: the round before
  const before = st.rounds.slice(0, i).reverse();
  const candidates = t > cur + 2 ? [st.rounds[i], ...before] : before;
  const r = pickRound(candidates);
  app.seek(r ? roundPlayStart(r) : cur);
}

/** Next round. Warmup and restart rounds are skipped while there is a live round after them. */
export function nextRound(app: StudioApp): void {
  const st = app.stats;
  if (!st || !st.rounds.length) return;
  const t = app.state.time;
  const i = st.roundIndexAt(t);
  // before the first round, or still in the freeze time of this one: this round counts too
  const from = i < 0 ? 0 : t < roundPlayStart(st.rounds[i]) - 0.05 ? i : i + 1;
  const r = pickRound(st.rounds.slice(from));
  if (r) app.seek(roundPlayStart(r));
}

export function jumpToRound(app: StudioApp, roundNumber: number): void {
  const r = app.stats?.rounds.find((x) => x.number === roundNumber);
  if (r) app.seek(roundPlayStart(r));
}

export function nextKill(app: StudioApp): void {
  const st = app.stats;
  if (!st || !app.state.watched) return;
  const t = app.state.time;
  const k = st.killsOf(app.state.watched).find((x) => x.time - KILL_LEAD > t + 0.05);
  if (k) app.seek(k.time - KILL_LEAD);
}

export function prevKill(app: StudioApp): void {
  const st = app.stats;
  if (!st || !app.state.watched) return;
  const t = app.state.time;
  const ks = st.killsOf(app.state.watched).filter((x) => x.time - KILL_LEAD < t - 0.5);
  const k = ks[ks.length - 1];
  if (k) app.seek(Math.max(k.time - KILL_LEAD, app.timeline!.info.startTime));
}
