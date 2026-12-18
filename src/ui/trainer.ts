// The Trainer screen (docs/DESIGN.md, "The Trainer screen"): Steam sign-in, which player of the open
// demo is the signed-in account, the review of their play round by round with each finding played
// in the 3D view, and the practice tab. Watching demos, Clips, Edit and Export never need any of it.
//
// Left column: the review (Rounds and Practice tabs). Right column: the picked finding with its
// numbers and the buttons that play it, the picked drill card, or the demo next to kill-zone.net
// when neither is picked.
// Entering the screen remembers the time, camera, speed and x-ray; leaving puts them back.
import type { FindingMark, StudioApp } from '../app/app.ts';
import { isTyping } from '../app/cameracontrol.ts';
import { roundPlayStart } from '../app/nav.ts';
import { practiceTarget, savePractice } from '../app/practiceapi.ts';
import { SteamApi, type SiteStats, type SteamStatus } from '../app/steamapi.ts';
import { trainerInput } from '../app/trainerinput.ts';
import type { CameraSpec } from '../contract/modules.ts';
import type { DemoTimeline } from '../contract/types.ts';
import { eyeOrigin } from '../core/angles.ts';
import { formatClock, TEAM_COLOR } from '../core/goldsrc.ts';
import { analyzeInSlices } from '../trainer/analyze.ts';
import { TrainerContext, type TrainerInput } from '../trainer/context.ts';
import { enemyOf, playable, playWindow, project, SLOW, stepFinding, type PlayWindow } from '../trainer/play.ts';
import { costText, drillMinutes, practicePlan, type Habit, type PracticePlan } from '../trainer/practice.ts';
import { NEVER_WRITTEN, practiceCfg, startCommands } from '../trainer/practicecfg.ts';
import { compareWithSite, type SiteComparison } from '../trainer/sitecompare.ts';
import { aimTable } from '../trainer/sitestats.ts';
import { RULE_GROUPS, type DrillId, type Finding, type Measure, type Review, type RuleGroup } from '../trainer/types.ts';
import { findSignedInPlayer, type WhoResult } from '../trainer/who.ts';
import { clear, errorText, h } from './dom.ts';
import { desktop } from './updates.ts';
import { button, checkBox, Dialog, ProgressBar, Tabs } from './widgets.ts';

/** Shown under the sign-in button, word for word. */
export const SIGN_IN_NOTE = 'Opens steamcommunity.com in your browser. This program never sees your password.';

/** What the Trainer can do with the open demo for the signed-in account. */
export type TrainerDemoState =
  | { kind: 'no-demo' }
  | { kind: 'asking-site' }
  | { kind: 'site-error'; message: string }
  | WhoResult;

/** Finds the signed-in player in the open demo; asks kill-zone.net only when the demo has no
 *  Steam IDs. */
export async function trainerDemoState(app: StudioApp, steamId64: string, steam: SteamApi, onAsking?: () => void): Promise<TrainerDemoState> {
  const tl = app.timeline;
  if (!tl) return { kind: 'no-demo' };
  const first = findSignedInPlayer(tl.players, steamId64);
  if (first.kind !== 'no-steam-ids') return first;
  onAsking?.();
  try {
    const r = await steam.siteLink({ name: tl.info.fileName, map: tl.info.mapName, path: demoPathOf(app), players: playerNames(tl) });
    return findSignedInPlayer(tl.players, steamId64, r.link ?? r.reason);
  } catch (err) {
    return { kind: 'site-error', message: `This demo has no Steam IDs, and ${errorText(err).replace(/^./, (c) => c.toLowerCase())}` };
  }
}

const demoPathOf = (app: StudioApp) => (app.state.demoPath && /[\\/]/.test(app.state.demoPath) ? app.state.demoPath : null);
const playerNames = (tl: DemoTimeline) => [...new Set(tl.players.filter((p) => !p.isBot).flatMap((p) => [p.name, ...p.names.map((n) => n.name)]))];

function demoLines(s: TrainerDemoState): [string, string] {
  switch (s.kind) {
    case 'no-demo': return ['Open a demo to review it.', ''];
    case 'asking-site': return ['This demo has no Steam IDs. Asking kill-zone.net which player you are...', ''];
    case 'site-error': return [s.message, 'Try again when the connection works. Demos that have Steam IDs open without it.'];
    case 'found': return [`You are ${s.name} in this demo.`, s.detail];
    case 'not-in-demo': return ['You are not in this demo, so there is no review for it.', s.detail];
    case 'no-steam-ids': return ['This demo has no Steam IDs, so the Trainer cannot tell which player you are.', s.detail];
  }
}

/** What kill-zone.net gave for the demo, in one or two lines. The Trainer never needs it. */
export function siteLines(s: SiteStats | 'reading' | { error: string }): string[] {
  if (s === 'reading') return ['Reading kill-zone.net...'];
  if ('error' in s) return [`kill-zone.net: ${s.error} The review works without it.`];
  const out: string[] = [];
  if (s.match) {
    let t = `kill-zone.net: match ${s.match.id}`;
    if (s.player) {
      const aim = aimTable(s.player.page);
      t += ` and your player page${'rows' in aim && aim.note ? ` (Aim: ${aim.note.replace(/\.$/, '').toLowerCase()})` : ''}`;
    }
    out.push(t + '.');
  }
  out.push(...s.problems);
  return out;
}

const SEVERITY_WORD = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const CONFIDENCE_WORD = {
  measured: 'Measured: the numbers come straight from the demo.',
  estimated: 'Estimated: the numbers rest on a model (sight lines, hitbox heights, the flash formula) or on data the demo has only in part.',
} as const;

/** A measure as one line: value and unit, how many cases a share is out of, and the limit. */
export function measureText(m: Measure): { value: string; limit: string } {
  const v = m.value === null ? 'unknown' : `${m.value}${m.unit ? ` ${m.unit}` : ''}`;
  return { value: m.n !== undefined ? `${v} (of ${m.n})` : v, limit: m.limit ? `limit: ${m.limit}` : '' };
}

interface Saved { tl: DemoTimeline | null; time: number; speed: number; camera: CameraSpec; watched: number; xray: boolean }
interface Reviewed { slot: number; input: TrainerInput; review: Review; compared?: { siteKey: string; rows: SiteComparison[] }; plan?: PracticePlan }

export class TrainerScreen {
  /** The review: Rounds and Practice tabs (left column). */
  readonly left: HTMLElement;
  /** The picked finding and its buttons (right column). */
  readonly right: HTMLElement;
  private app: StudioApp;
  private steam: SteamApi;
  private on = false;
  private saved: Saved | null = null;

  private status: SteamStatus | null = null;
  private error = '';
  private poll: ReturnType<typeof setTimeout> | null = null;
  private who: TrainerDemoState | null = null;
  /** The demo and account `who` was worked out for: another account never sees it. */
  private whoFor: { tl: DemoTimeline | null; steamId64: string } | null = null;
  private site: SiteStats | 'reading' | { error: string } | null = null;
  private siteFor: DemoTimeline | null = null;

  /** Reviews by demo; each is of one player (the slot the signed-in account has in it). */
  private reviews = new WeakMap<DemoTimeline, Reviewed>();
  private running: { tl: DemoTimeline; abort: AbortController } | null = null;
  private progress: { bar: ProgressBar; label: HTMLElement } | null = null;
  private reviewError = '';

  private groups = new Set<RuleGroup>(RULE_GROUPS.map((g) => g.id));
  private selected: Finding | null = null;
  private window: PlayWindow | null = null;
  private slow = false;
  private enemyView = false;
  private proof = true;
  private renderKey = '';
  /** The tab shown in the left column (0 Rounds, 1 Practice). */
  private tab = 0;
  /** The drill card shown in the right column when no finding is picked. */
  private drill: DrillId | null = null;
  /** The drill card a finding was played from ("Back to the drill"). */
  private drillBack: DrillId | null = null;

  constructor(app: StudioApp, steam = new SteamApi()) {
    this.app = app;
    this.steam = steam;
    this.left = h('div.trainer-panel');
    this.right = h('div.trainer-detail.vg-scroll');
    app.on('state', () => this.screenChanged());
    app.on('timeline', () => {
      this.who = null;
      this.site = null;
      this.selected = null;
      this.window = null;
      this.drill = null;
      this.drillBack = null;
      if (this.on) void this.refresh();
    });
    app.on('tick', () => this.tick());
    window.addEventListener('keydown', (ev) => this.key(ev));
  }

  // ------------------------------------------------------------ entering and leaving

  private screenChanged(): void {
    const want = this.app.state.screen === 'trainer';
    if (want === this.on) return;
    this.on = want;
    if (want) this.enter(); else this.leave();
  }

  private enter(): void {
    const s = this.app.state;
    this.saved = { tl: this.app.timeline, time: s.time, speed: s.speed, camera: s.camera, watched: s.watched, xray: s.xray };
    this.app.pause();
    this.app.overlayDraw = (ctx, w, hh, t) => this.drawProof(ctx, w, hh, t);
    this.renderKey = '';
    void this.refresh();
  }

  private leave(): void {
    if (this.poll) clearTimeout(this.poll);
    this.poll = null;
    this.running?.abort.abort();
    this.running = null;
    this.window = null;
    this.slow = false;
    this.enemyView = false;
    this.app.overlayDraw = null;
    this.setMarks(null);
    const sv = this.saved;
    this.saved = null;
    // back to where the demo was, as it was watched, unless another demo was opened meanwhile
    if (sv && sv.tl && sv.tl === this.app.timeline) {
      this.app.set({ time: sv.time, playing: false, speed: sv.speed, camera: sv.camera, watched: sv.watched, xray: sv.xray });
    }
  }

  // ------------------------------------------------------------ sign-in, player and review

  private async refresh(): Promise<void> {
    if (!this.on) return;
    if (this.poll) clearTimeout(this.poll);
    this.poll = null;
    try { this.status = await this.steam.status(); this.error = ''; } catch (err) { this.status = null; this.error = errorText(err); }
    if (!this.on) return;
    const s = this.status;
    if (s?.waiting) { this.render(); this.poll = setTimeout(() => void this.refresh(), 1000); return; }
    if (!s?.steamId64) { this.who = null; this.whoFor = null; this.site = null; this.selected = null; this.setMarks(null); this.render(); return; }
    const tl = this.app.timeline;
    if (!this.who || this.whoFor?.tl !== tl || this.whoFor.steamId64 !== s.steamId64) {
      const asked = { tl, steamId64: s.steamId64 };
      this.whoFor = asked;
      this.who = null;
      this.site = null;
      this.selected = null;
      this.window = null;
      this.setMarks(null);
      const who = await trainerDemoState(this.app, s.steamId64, this.steam, () => { if (this.whoFor === asked) { this.who = { kind: 'asking-site' }; this.render(); } });
      if (!this.on || this.whoFor !== asked || this.app.timeline !== tl) return;
      this.who = who;
    }
    const who = this.who;
    if (who.kind === 'found' && tl) {
      if (!this.selected) this.watchFor(null);
      this.render();
      void this.readSite(tl, who.name);
      await this.runReview(tl, who.slot);
    }
    this.render();
  }

  private async readSite(tl: DemoTimeline, me: string): Promise<void> {
    if (this.siteFor === tl && this.site) return;
    this.siteFor = tl;
    this.site = 'reading';
    try {
      this.site = await this.steam.siteStats({ name: tl.info.fileName, map: tl.info.mapName, path: demoPathOf(this.app), players: playerNames(tl), me });
    } catch (err) { this.site = { error: errorText(err) }; }
    if (this.on && this.siteFor === tl) this.render(true);
  }

  private async runReview(tl: DemoTimeline, slot: number): Promise<void> {
    const have = this.reviews.get(tl);
    if (have && have.slot === slot) { this.setMarks(have.review); return; }
    if (this.running?.tl === tl) return;
    const abort = new AbortController();
    this.running = { tl, abort };
    this.reviewError = '';
    this.render(true);
    try {
      const input = await trainerInput(this.app.fs, tl, slot);
      if (abort.signal.aborted) return;
      const review = await analyzeInSlices(input, (p) => this.showProgress(p.done, p.total, p.label), abort.signal);
      this.reviews.set(tl, { slot, input, review });
      if (this.on && this.app.timeline === tl) this.setMarks(review);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        console.error('[trainer] review failed', err);
        this.reviewError = `The review failed: ${errorText(err)}`;
      }
    } finally {
      if (this.running?.abort === abort) this.running = null;
    }
  }

  private showProgress(done: number, total: number, label: string): void {
    if (!this.progress) return;
    this.progress.bar.set(total ? done / total : 0);
    this.progress.label.textContent = `Reviewing your play: ${label} (${done} of ${total})...`;
  }

  /** The review of the open demo for the signed-in player, once it is done. */
  private current(): Reviewed | null {
    const tl = this.app.timeline;
    const who = this.who;
    if (!tl || who?.kind !== 'found') return null;
    const r = this.reviews.get(tl);
    return r && r.slot === who.slot ? r : null;
  }

  private setMarks(review: Review | null): void {
    const marks: FindingMark[] | null = review
      ? playable(review, this.groups).map((f) => ({ time: f.at, round: f.round, severity: f.severity }))
      : null;
    this.app.findingMarks = marks;
    this.app.findingMarksVersion++;
    this.app.emit('state');
  }

  private act = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (err) { this.error = errorText(err); this.render(true); return; }
    this.who = null;
    this.site = null;
    this.siteFor = null;
    this.selected = null;
    this.window = null;
    this.setMarks(null);
    await this.refresh();
  };

  private signIn = async () => {
    try {
      const { url } = await this.steam.signIn();
      const d = desktop();
      if (d) d.openExternal(url);
      else window.open(url, '_blank', 'noopener');
    } catch (err) { this.error = errorText(err); this.render(true); return; }
    await this.refresh();
  };

  // ------------------------------------------------------------ the left column

  private render(force = false): void {
    if (!this.on) return;
    const r = this.current();
    const key = [this.status?.steamId64, this.status?.waiting, this.status?.result?.code, this.error, this.who?.kind, this.app.timeline?.info.fileName,
      this.site === null ? '' : this.site === 'reading' ? 'r' : 'd', r ? 'review' : this.running ? 'run' : '', this.reviewError].join('|');
    if (!force && key === this.renderKey) return;
    this.renderKey = key;
    const line = (text: string, dim = false) => h(dim ? 'div.vg-label-dim' : 'div.vg-label', { class: 'trainer-line' }, text);
    const head = h('div.trainer-head');
    const s = this.status;
    if (this.error) head.append(line(this.error));
    if (s?.result && s.result.code !== 'signed-in') head.append(line(s.result.message));
    if (s?.waiting) {
      head.append(
        line('Waiting for Steam. Finish signing in in your browser, then come back here.'),
        h('div.trainer-line', null, button('Cancel sign-in', () => void this.act(() => this.steam.cancel()))),
      );
    } else if (s && !s.steamId64) {
      head.append(
        line('Sign in with Steam to see the review of your own play. Only your own Trainer opens.'),
        h('div.trainer-line', null, button('Sign in through Steam', () => void this.signIn())),
        line(SIGN_IN_NOTE, true),
        line('Watching demos, Clips, Edit and Export work without signing in.', true),
      );
    } else if (s?.steamId64) {
      head.append(h('div.trainer-line.trainer-account', null,
        h('span.vg-label', null, `Signed in with Steam as ${s.steamId}.`),
        button('Sign out', () => void this.act(() => this.steam.signOut()), { title: 'Forget the saved Steam ID' })));
      if (this.who) {
        const [text, detail] = demoLines(this.who);
        head.append(line(text));
        if (detail) head.append(line(detail, true));
      }
      if (this.site) for (const t of siteLines(this.site)) head.append(line(t, true));
    }
    const body: HTMLElement[] = [];
    this.progress = null;
    if (this.reviewError) body.push(line(this.reviewError));
    else if (r) body.push(this.reviewTabs(r));
    else if (this.running) {
      const bar = new ProgressBar();
      const label = h('div.vg-label-dim.trainer-line', null, 'Reading the map and the player models...');
      this.progress = { bar, label };
      body.push(h('div.trainer-progress', null, label, bar.el));
    }
    this.left.replaceChildren(head, ...body);
    this.renderDetail();
  }

  private reviewTabs(r: Reviewed): HTMLElement {
    const tabs = new Tabs('trainer-tabs');
    tabs.active = this.tab;
    const rounds = h('div.trainer-tab');
    const practice = h('div.trainer-tab');
    tabs.add('Rounds', rounds, () => { this.tab = 0; });
    tabs.add('Practice', practice, () => { this.tab = 1; });
    this.fillRounds(rounds, r.review);
    this.fillPractice(practice, r);
    return tabs.el;
  }

  private planOf(r: Reviewed): PracticePlan {
    return (r.plan ??= practicePlan(r.review));
  }

  /** The Practice tab: the habits that cost most, the worst three with a drill card. */
  private fillPractice(el: HTMLElement, r: Reviewed): void {
    const plan = this.planOf(r);
    const dim = (t: string) => h('div.vg-label-dim.trainer-line', null, t);
    if (!plan.top.length) {
      el.replaceChildren(h('div.vg-list-empty', null, 'No mistakes found in this match, so there is nothing to practise from it.'));
      return;
    }
    const list = h('div.vg-list.trainer-list.trainer-habits');
    const row = (hb: Habit, rank: number | null) => {
      const el = h('div.vg-list-row', { 'data-drill': hb.drill.id, title: rank ? `${hb.drill.habit}: show the drill` : `${hb.drill.habit} (only the worst three get a drill)` },
        h('span.trainer-what', null, `${rank ? `${rank}. ` : ''}${hb.drill.habit}`),
        h('span.num', null, `${hb.count}x`),
        h('span.num.vg-label-dim', null, `score ${hb.score}`));
      if (rank) {
        if (this.drill === hb.drill.id) el.classList.add('is-selected');
        el.addEventListener('click', () => this.showDrill(hb.drill.id));
      } else el.classList.add('is-dim', 'trainer-none');
      return el;
    };
    plan.top.forEach((hb, i) => list.append(row(hb, i + 1)));
    if (plan.habits.length > plan.top.length) {
      list.append(h('div.vg-list-row.trainer-round.trainer-none', null, h('span', null, 'Other habits')));
      for (const hb of plan.habits.slice(plan.top.length)) list.append(row(hb, null));
    }
    const save = button('Save practice config...', () => this.openSave(r), { title: 'Write kz_practice.cfg for a local server on this map (you see it first)' });
    el.replaceChildren(
      dim('What cost you most in this match, worst first. Each finding counts by its cost: a lost round 3, your death 2, a lost fight 1, no cost seen 0.5. The worst three get a drill.'),
      list,
      plan.teamNotes ? dim(`${plan.teamNotes} team note${plan.teamNotes === 1 ? ' is' : 's are'} not counted: they are about how the team played.`) : '',
      h('div.trainer-buttons.trainer-save', null, save));
  }

  private fillRounds(el: HTMLElement, review: Review): void {
    const counts = new Map<RuleGroup, number>();
    for (const f of review.findings) counts.set(f.group, (counts.get(f.group) ?? 0) + 1);
    const filter = h('div.trainer-filter', null, ...RULE_GROUPS.map((g) =>
      checkBox(`${g.label} (${counts.get(g.id) ?? 0})`, this.groups.has(g.id), (v) => {
        if (v) this.groups.add(g.id); else this.groups.delete(g.id);
        this.setMarks(review);
        this.fillRounds(el, review);
      }, `Show the findings about ${g.label.toLowerCase()}`).el));
    const notes = review.quality.notes.map((n) => h('div.vg-label-dim.trainer-line', null, n));
    const list = h('div.vg-list.trainer-list');
    const titleOf = (f: Finding) => review.checks.find((c) => c.rule === f.rule)?.title ?? f.rule;
    const byId = new Map(review.findings.map((f) => [f.id, f]));
    const tl = this.app.timeline;
    const row = (f: Finding) => {
      const clock = f.scope === 'moment' && tl ? formatClock(Math.max(0, tl.roundClockAt(f.at).secondsLeft)) : '';
      const el = h('div.vg-list-row.trainer-finding', { title: f.happened, 'data-id': f.id },
        h('span.trainer-sev', null, SEVERITY_WORD[f.severity]),
        h('span.trainer-what', null, `${titleOf(f)}${f.count ? ` (${f.count} times)` : ''}${f.teamNote ? ' (team note)' : ''}`),
        h('span.num.vg-label-dim', null, clock));
      if (this.selected?.id === f.id) el.classList.add('is-selected');
      el.addEventListener('click', () => { this.drill = null; this.pick(f, true); });
      return el;
    };
    for (const rs of review.rounds) {
      const res = rs.won === null ? 'no result' : rs.won ? 'won' : 'lost';
      const head = h('div.vg-list-row.trainer-round', { title: 'Click to go to the start of this round' },
        h('span', null, `Round ${rs.liveRound}`),
        h('span', { class: rs.side === 'T' ? 'team-t' : rs.side === 'CT' ? 'team-ct' : null }, rs.side),
        h('span', null, res),
        h('span', null, `${rs.kills} kill${rs.kills === 1 ? '' : 's'}`),
        h('span', null, rs.died ? 'died' : 'survived'));
      head.addEventListener('click', () => {
        const round = this.app.stats?.rounds.find((x) => x.number === rs.round);
        if (round) { this.window = null; this.app.seek(roundPlayStart(round)); }
      });
      list.append(head);
      const shown = rs.findingIds.map((id) => byId.get(id)).filter((f): f is Finding => !!f && this.groups.has(f.group));
      if (!rs.findingIds.length) list.append(h('div.vg-list-row.is-dim.trainer-none', null, h('span', null, 'No mistakes found')));
      else if (!shown.length) list.append(h('div.vg-list-row.is-dim.trainer-none', null, h('span', null, 'None in the groups shown')));
      for (const f of shown) list.append(row(f));
    }
    const habits = review.findings.filter((f) => f.scope === 'match' && this.groups.has(f.group));
    if (habits.length) {
      list.append(h('div.vg-list-row.trainer-round', null, h('span', null, 'Whole match')));
      for (const f of habits) list.append(row(f));
    }
    const not = review.checks.filter((c) => !c.checked);
    const part = review.checks.filter((c) => c.checked && c.reason);
    const checks = h('div.trainer-checks');
    if (not.length) {
      checks.append(h('div.vg-label.trainer-line', null, 'Not checked in this demo'));
      for (const c of not) checks.append(h('div.vg-label-dim.trainer-line', null, `${c.title}: ${c.reason}`));
    }
    if (part.length) {
      checks.append(h('div.vg-label.trainer-line', null, 'Checked in part'));
      for (const c of part) checks.append(h('div.vg-label-dim.trainer-line', null, `${c.title}: ${c.reason}`));
    }
    el.replaceChildren(filter, ...notes, list, checks);
  }

  // ------------------------------------------------------------ the right column

  private renderDetail(): void {
    const r = this.current();
    const el = this.right;
    clear(el);
    if (!r) {
      el.append(h('div.vg-list-empty', null, 'The picked finding shows here, with its numbers and the buttons that play it.'));
      return;
    }
    const f = this.selected;
    if (!f && this.drill) {
      this.appendDrill(el, r, this.drill);
      return;
    }
    if (!f) {
      el.append(h('div.vg-label.trainer-line', null, 'Pick a finding to play it. N plays the next one, Shift+N the one before.'));
      this.appendComparison(el, r);
      return;
    }
    const tl = this.app.timeline!;
    const title = r.review.checks.find((c) => c.rule === f.rule)?.title ?? f.rule;
    const where = f.scope === 'moment'
      ? `Round ${f.liveRound}, ${formatClock(Math.max(0, tl.roundClockAt(f.at).secondsLeft))} on the clock`
      : 'Whole match';
    const section = (head: string, ...kids: (Node | string)[]) => h('div.trainer-section', null, h('div.vg-label-bright', null, head), ...kids);
    const measures = h('div.trainer-measures', null, ...f.measures.map((m) => {
      const t = measureText(m);
      return h('div.trainer-measure', null,
        h('div.vg-label', null, `${m.label}: ${t.value}`),
        t.limit ? h('div.vg-label-dim', null, t.limit) : '');
    }));
    const enemy = enemyOf(f);
    const enemyName = f.others.find((o) => o.slot === enemy)?.name;
    const playBtn = button('Play again', () => this.play(f), { title: 'Play the finding from about 3 s before it' });
    const slowBtn = button('Slow motion', () => this.setSlow(!this.slow), { title: `Play at ${SLOW}x` });
    const enemyBtn = button('Enemy\'s view', () => this.setEnemyView(!this.enemyView), {
      title: enemyName ? `Watch through ${enemyName}'s eyes` : 'No enemy in this finding',
    });
    slowBtn.classList.toggle('is-active', this.slow);
    enemyBtn.classList.toggle('is-active', this.enemyView && !!enemy);
    playBtn.disabled = f.scope !== 'moment';
    enemyBtn.disabled = !enemy;
    const prev = button('Previous finding', () => this.step(-1), { title: 'The finding before this one (Shift+N)' });
    const next = button('Next finding', () => this.step(1), { title: 'The finding after this one (N)' });
    const proof = checkBox('Proof overlay', this.proof, (v) => { this.proof = v; },
      'While a finding plays: its numbers and the players it is about, drawn over the picture. Never in a video.');
    const back = this.drillBack;
    const backBtn = back ? button('Back to the drill', () => this.showDrill(back), { title: 'The drill card this moment is from' }) : null;
    el.append(
      h('div.vg-label-bright.trainer-title', null, `${title}${f.count ? ` (${f.count} times)` : ''}`),
      h('div.vg-label-dim.trainer-line', null, `${where}. ${SEVERITY_WORD[f.severity]} cost.`),
      h('div.trainer-buttons', null, playBtn, slowBtn, enemyBtn),
      h('div.trainer-buttons', null, prev, next),
      h('div.trainer-buttons', null, proof.el, backBtn ?? ''),
      section('What happened', h('div.vg-label', null, f.happened), measures),
      f.costNote ? section('What it cost', h('div.vg-label', null, f.costNote)) : '',
      f.others.length ? section('Players', h('div.vg-label', null, f.others.map((o) => `${o.name} (${o.role})`).join(', '))) : '',
      section('What to do instead', h('div.vg-label', null, f.instead)),
      f.teamNote ? h('div.vg-label-dim.trainer-line', null, 'A team note: this is about how the team played, not only you.') : '',
      h('div.vg-label-dim.trainer-line', null, CONFIDENCE_WORD[f.confidence]),
    );
  }

  /** The demo's counts next to kill-zone.net's, each with its own source. */
  private appendComparison(el: HTMLElement, r: Reviewed): void {
    const site = this.site;
    if (!site || site === 'reading' || 'error' in site || !site.match || !site.player) return;
    const siteKey = `${site.match.id}:${site.player.id}:${site.match.savedAt}`;
    if (r.compared?.siteKey !== siteKey) {
      try {
        r.compared = { siteKey, rows: compareWithSite(new TrainerContext(r.input), site.match.page, site.player.id) };
      } catch (err) {
        console.error('[trainer] comparison failed', err);
        return;
      }
    }
    const table = h('table.vg-list.trainer-compare', null,
      h('tr.vg-list-header', null, h('th', null, ''), h('th', null, 'This demo'), h('th', null, 'kill-zone.net')),
      ...r.compared.rows.map((c) => {
        const siteText = 'missing' in c.site ? 'not on the page' : c.site.text;
        const tip = [c.definition, c.demo.note ? `Demo: ${c.demo.note}` : '', 'where' in c.site ? `Site: ${c.site.where}` : `Site: ${c.site.missing}`].filter(Boolean).join('\n');
        return h('tr.vg-list-row', { title: tip }, h('td', null, c.what), h('td', null, c.demo.text), h('td', null, siteText));
      }));
    el.append(
      h('div.vg-label-bright.trainer-title', null, 'This demo and kill-zone.net'),
      h('div.vg-label-dim.trainer-line', null, 'Each side counts on its own; where they differ both are shown. Point at a row for how each is counted.'),
      table);
  }

  // ------------------------------------------------------------ the practice plan

  private showDrill(id: DrillId): void {
    this.selected = null;
    this.window = null;
    this.drill = id;
    this.drillBack = null;
    for (const row of this.left.querySelectorAll<HTMLElement>('.trainer-habits [data-drill]')) row.classList.toggle('is-selected', row.dataset.drill === id);
    for (const row of this.left.querySelectorAll('.trainer-finding.is-selected')) row.classList.remove('is-selected');
    this.renderDetail();
  }

  /** A drill card: the habit with its count, the player's own moments, the steps, what passes and
   *  what to look for next match. */
  private appendDrill(el: HTMLElement, r: Reviewed, id: DrillId): void {
    const plan = this.planOf(r);
    const rank = plan.top.findIndex((x) => x.drill.id === id);
    const hb = plan.top[rank];
    if (!hb) { this.drill = null; this.renderDetail(); return; }
    const d = hb.drill;
    const tl = this.app.timeline;
    const section = (head: string, ...kids: (Node | string)[]) => h('div.trainer-section', null, h('div.vg-label-bright', null, head), ...kids);
    const label = (t: string, dim = false) => h(dim ? 'div.vg-label-dim' : 'div.vg-label', null, t);
    const where = hb.rounds ? `in ${hb.rounds} of ${plan.rounds} rounds` : 'over the whole match';
    const moments = hb.moments.map((f) => {
      const title = r.review.checks.find((c) => c.rule === f.rule)?.title ?? f.rule;
      const clock = tl ? formatClock(Math.max(0, tl.roundClockAt(f.at).secondsLeft)) : '';
      const row = h('div.vg-list-row.trainer-moment', { title: f.happened },
        h('span', null, `Round ${f.liveRound}`), h('span.num.vg-label-dim', null, clock),
        h('span.trainer-what', null, `${title} (${SEVERITY_WORD[f.severity].toLowerCase()} cost)`));
      row.addEventListener('click', () => this.pick(f, true, id));
      return row;
    });
    const steps = h('ol.trainer-steps', null, ...d.steps.map((s) => h('li.vg-label', null, `${s.text} (${s.minutes} min)`)));
    const target = hb.target ? `at most ${hb.target}` : 'none';
    el.append(
      h('div.vg-label-bright.trainer-title', null, `Drill ${rank + 1}: ${d.habit}`),
      label(`${hb.count} time${hb.count === 1 ? '' : 's'} ${where}: ${costText(hb.costs)}. Score ${hb.score}.`, true),
      label(`Found by: ${hb.rules.map((x) => `${x.title} (${x.count})`).join(', ')}.`, true),
      section('Why it costs', label(d.why)),
      moments.length ? section('Your moments (click to play)', h('div.vg-list.trainer-moments', null, ...moments)) : '',
      section(`Practice, about ${drillMinutes(d)} minutes`,
        label(d.where === 'local' ? `On a local server on ${r.review.map}, with the practice config (no bots needed).` : 'Nothing to do on a server: a habit for the next match.', true),
        steps),
      section('Passed when', label(d.pass)),
      section('Next match', label(`Watch for: ${d.next}`), label(`This match: ${hb.count} ${where}. Next time, in as many rounds: ${target}.`, true)),
      h('div.trainer-buttons.trainer-save', null, button('Save practice config...', () => this.openSave(r), { title: 'Write kz_practice.cfg for a local server on this map (you see it first)' })),
    );
  }

  /** Shows the practice config, where it goes and how to start it; writes it only on Save. */
  private openSave(r: Reviewed): void {
    const plan = this.planOf(r);
    const map = r.review.map;
    const text = practiceCfg(map, plan.top.map((x) => x.drill));
    const d = new Dialog('Save practice config', { width: 640 });
    const status = h('div.vg-label.trainer-line', null, 'Looking for the game folder...');
    const cmds = h('div.trainer-cmds', null, ...startCommands(map).map((c) =>
      h('div.trainer-cmd', null, h('code', null, c.command), h('span.vg-label-dim', null, c.comment))));
    const body = h('div.trainer-savebody', null,
      status,
      h('div.vg-label-bright', null, 'What the file says'),
      h('pre.trainer-cfg', null, text.replace(/\r\n/g, '\n')),
      h('div.vg-label-bright', null, `To practise, type these in the game's console, one at a time`),
      cmds,
      h('div.vg-label-dim.trainer-line', null, 'The console opens with the ~ key once "Enable developer console" is ticked in Options, Keyboard, Advanced.'),
      h('div.vg-label-dim.trainer-line', null, `Nothing is written until you press Save. The program never changes ${NEVER_WRITTEN.join(', ')}, and never your keys, mouse, video or sound.`));
    d.body.insertBefore(body, d.buttons);
    const close = button('Cancel', () => d.close(), { cls: 'dlg-btn' });
    const save = button('Save', () => void go(), { isDefault: true, cls: 'dlg-btn' });
    save.disabled = true;
    d.buttons.append(save, close);
    const go = async () => {
      save.disabled = true;
      try {
        const done = await savePractice(text);
        status.textContent = `Saved as ${done.path}.`;
        save.hidden = true;
        close.textContent = 'Close';
      } catch (err) {
        status.textContent = errorText(err);
        save.disabled = false;
      }
    };
    d.open();
    practiceTarget().then((t) => {
      if (t.state === 'other') {
        status.textContent = `${t.path} is already there and was not written by this program, so it is left as it is. Move or rename it to save a new practice config.`;
        return;
      }
      status.textContent = t.state === 'ours' ? `It replaces the practice config saved before: ${t.path}` : `It is saved as ${t.path}`;
      save.disabled = false;
    }, (err) => { status.textContent = errorText(err); });
  }

  // ------------------------------------------------------------ playing a finding

  private pick(f: Finding, play: boolean, fromDrill: DrillId | null = null): void {
    this.selected = f;
    this.drillBack = fromDrill;
    for (const row of this.left.querySelectorAll('.trainer-finding')) {
      const on = (row as HTMLElement).dataset.id === f.id;
      row.classList.toggle('is-selected', on);
      if (on) row.scrollIntoView({ block: 'nearest' });
    }
    if (play && f.scope === 'moment') this.play(f);
    else { this.window = null; this.watchFor(f); }
    this.renderDetail();
  }

  private play(f: Finding): void {
    const round = this.app.stats?.rounds.find((x) => x.number === f.round) ?? null;
    const w = playWindow(f, round);
    if (!w) return;
    this.window = w;
    this.watchFor(f);
    this.app.set({ time: w.from, speed: this.slow ? SLOW : 1 });
    this.app.play();
  }

  /** First person of the player under review, or of the finding's enemy with "Enemy's view". */
  private watchFor(f: Finding | null): void {
    const me = this.who?.kind === 'found' ? this.who.slot : this.app.state.watched;
    const enemy = f && this.enemyView ? enemyOf(f) : null;
    const slot = enemy ?? me;
    if (slot && (this.app.state.watched !== slot || this.app.state.camera.mode !== 'pov')) this.app.set({ watched: slot, camera: { mode: 'pov', slot } });
  }

  private setSlow(on: boolean): void {
    this.slow = on;
    this.app.set({ speed: on ? SLOW : 1 });
    this.renderDetail();
  }

  private setEnemyView(on: boolean): void {
    this.enemyView = on;
    this.watchFor(this.selected);
    this.renderDetail();
  }

  private step(dir: 1 | -1): void {
    const r = this.current();
    if (!r) return;
    const f = stepFinding(playable(r.review, this.groups), this.selected?.scope === 'moment' ? this.selected : null, this.app.state.time, dir);
    if (f) this.pick(f, true);
  }

  private tick(): void {
    if (!this.on) return;
    const w = this.window;
    if (!w) return;
    const t = this.app.state.time;
    if (this.app.state.playing && t >= w.to) this.app.pause();
    // moved away from the finding (seek, round, kill): it no longer plays
    else if (t < w.from - 1 || t > w.to + 1) this.window = null;
  }

  private key(ev: KeyboardEvent): void {
    if (!this.on || isTyping(ev) || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (document.querySelector('.vg-modal-layer')) return;
    if (ev.key.toLowerCase() !== 'n') return;
    this.step(ev.shiftKey ? -1 : 1);
    ev.preventDefault();
  }

  // ------------------------------------------------------------ proof overlay

  /** Over the picture while a finding plays: what it measured, the key moment, the reviewed
   *  player's speed, and who the finding is about. Only on this screen, never in a video. */
  private drawProof(g: CanvasRenderingContext2D, w: number, hh: number, t: number): void {
    const f = this.selected, win = this.window, tl = this.app.timeline;
    if (!this.on || !this.proof || !f || !win || !tl || t < win.from - 0.05 || t > win.to + 0.5) return;
    const r = this.current();
    if (!r) return;
    const s = Math.max(0.8, hh / 600);
    const px = (n: number) => Math.round(n * s);
    g.save();
    g.textBaseline = 'top';
    // who the finding is about, where they are now
    const cam = this.app.lastCamera;
    if (cam) {
      const marks = f.others.map((o) => ({ slot: o.slot, label: `${o.name} (${o.role})` }));
      if (cam.slot !== r.slot) marks.push({ slot: r.slot, label: `${r.review.player.name} (you)` });
      g.font = `${px(11)}px Tahoma, Verdana, sans-serif`;
      for (const o of marks) {
        if (o.slot === cam.slot) continue;
        const p = tl.playerAt(o.slot, t);
        if (!p || !p.present || !p.alive) continue;
        const at = project(cam.origin, cam.angles, cam.fovY, w, hh, eyeOrigin(p.origin, p.ducking));
        if (!at) continue;
        const color = TEAM_COLOR[p.team] ?? TEAM_COLOR.NONE;
        const b = Math.max(px(10), Math.min(px(48), at.scale * 20));
        g.strokeStyle = color;
        g.lineWidth = Math.max(1, px(1.5));
        g.strokeRect(at.x - b / 2, at.y - b / 2, b, b);
        const tw = g.measureText(o.label).width;
        g.fillStyle = 'rgba(0,0,0,0.6)';
        g.fillRect(at.x - tw / 2 - px(3), at.y - b / 2 - px(16), tw + px(6), px(14));
        g.fillStyle = color;
        g.fillText(o.label, at.x - tw / 2, at.y - b / 2 - px(15));
      }
    }
    // the numbers, top centre (the game's HUD keeps that part of the screen free)
    const title = r.review.checks.find((c) => c.rule === f.rule)?.title ?? f.rule;
    const dt = t - win.at;
    const when = Math.abs(dt) < 0.15 ? 'Key moment' : dt < 0 ? `Key moment in ${(-dt).toFixed(1)} s` : `${dt.toFixed(1)} s after the key moment`;
    const me = tl.playerAt(r.slot, t);
    const speed = me && me.present && me.alive ? Math.round(Math.hypot(me.velocity[0], me.velocity[1])) : null;
    const lines: { text: string; color: string }[] = [
      { text: title, color: 'rgb(255,160,0)' },
      { text: when, color: 'rgb(230,232,226)' },
      ...f.measures.slice(0, 4).map((m) => {
        const x = measureText(m);
        return { text: `${m.label}: ${x.value}${x.limit ? `  (${x.limit})` : ''}`, color: 'rgb(230,232,226)' };
      }),
    ];
    if (speed !== null) lines.push({ text: `${r.review.player.name}'s speed now: ${speed} u/s`, color: 'rgb(190,196,186)' });
    g.font = `${px(12)}px Tahoma, Verdana, sans-serif`;
    const lh = px(16);
    const bw = Math.min(w - px(20), Math.max(...lines.map((l) => g.measureText(l.text).width)) + px(16));
    const bx = Math.round((w - bw) / 2), by = px(8);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(bx, by, bw, lines.length * lh + px(8));
    lines.forEach((l, i) => {
      g.fillStyle = l.color;
      g.fillText(l.text, bx + px(8), by + px(4) + i * lh, bw - px(16));
    });
    // the key moment itself: a frame round the picture for a moment
    if (Math.abs(dt) < 0.3) {
      g.strokeStyle = 'rgb(255,160,0)';
      g.lineWidth = px(3);
      g.strokeRect(px(1.5), px(1.5), w - px(3), hh - px(3));
    }
    g.restore();
  }
}
