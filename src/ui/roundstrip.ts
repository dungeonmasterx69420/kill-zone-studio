// Round strip like CS2's demo viewer: one cell per round with the winner's tint, the watched
// player's kills as marks (headshots distinct), and a 3K / 4K / ACE badge. Click = round start.
import type { StudioApp } from '../app/app.ts';
import type { RoundInfo } from '../contract/types.ts';
import { jumpToRound } from '../app/nav.ts';
import { formatClock } from '../core/goldsrc.ts';
import { h, toggleClass } from './dom.ts';
import { gameStrings, localize } from './gameres.ts';
import { roundKillsFor } from './roundkills.ts';
import { roundName } from './roundslist.ts';

export class RoundStrip {
  readonly el: HTMLElement;
  private app: StudioApp;
  private cells: { round: RoundInfo; el: HTMLElement }[] = [];
  private key = '';
  private cur = -2;
  private strings: Map<string, string> | null = null;

  constructor(app: StudioApp) {
    this.app = app;
    this.el = h('div.roundstrip');
    gameStrings(app.fs).then((m) => { this.strings = m; this.key = ''; this.rebuild(); }, () => {});
    app.on('timeline', () => this.rebuild());
    app.on('state', () => this.rebuild());
    app.on('tick', () => this.follow());
    this.rebuild();
  }

  private rebuild(): void {
    const app = this.app, tl = app.timeline, st = app.stats;
    const slot = app.state.watched;
    const marks = app.state.screen === 'trainer' ? app.findingMarks : null;
    const key = `${tl ? tl.info.fileName + tl.info.endTime : ''}|${slot}|${!!app.analysis}|${!!this.strings}|${marks ? app.findingMarksVersion : ''}`;
    if (key === this.key) return;
    this.key = key;
    this.cur = -2;
    this.cells = [];
    if (!tl || !st) {
      this.el.replaceChildren(h('div.roundstrip-empty.vg-label-dim', null, 'No demo open.'));
      return;
    }
    if (!st.rounds.length) {
      this.el.replaceChildren(h('div.roundstrip-empty.vg-label-dim', null, 'This demo has no rounds.'));
      return;
    }
    const byRound = new Map(roundKillsFor(app, slot).rows.map((r) => [r.round, r]));
    const name = slot ? tl.nameAt(slot, app.state.time) || `Player ${slot}` : '';
    const frag: HTMLElement[] = [];
    for (const r of st.rounds) {
      const kills = slot ? st.killsInRound(slot, r.number) : [];
      const rk = byRound.get(r.number);
      const label = rk?.label ?? '';
      const cls = ['rs-cell'];
      if (r.warmup) cls.push('is-warmup');
      else if (r.winner === 'T') cls.push('is-t');
      else if (r.winner === 'CT') cls.push('is-ct');
      const kmarks = h('div.rs-marks', null, ...kills.map((k) => h('i', { class: k.headshot ? 'rs-k is-hs' : 'rs-k' })));
      const lines = [`Round ${roundName(r)}${r.warmup ? '' : ` (${r.scoreT} : ${r.scoreCT})`}`];
      if (r.reason) lines.push(localize(this.strings, r.reason));
      lines.push(`Length ${formatClock(Math.max(0, r.endTime - r.freezeEndTime))}`);
      if (slot) {
        const hs = kills.filter((k) => k.headshot).length;
        lines.push(`${name}: ${kills.length} kill${kills.length === 1 ? '' : 's'}${hs ? `, ${hs} headshot${hs === 1 ? '' : 's'}` : ''}${rk?.died ? ', died' : ''}`);
      }
      // the Trainer's findings in this round, as a second row of marks
      const found = marks ? marks.filter((m) => m.round === r.number) : [];
      if (found.length) lines.push(`${found.length} finding${found.length === 1 ? '' : 's'} of the Trainer`);
      lines.push('Click to jump to the end of freeze time.');
      const el = h('div', { class: cls.join(' '), title: lines.join('\n') },
        h('div.rs-num', null, r.warmup ? 'W' : String(r.liveNumber || r.number)),
        kmarks,
        marks ? h('div.rs-marks.rs-findings', null, ...found.map((m) => h('i', { class: `rs-f is-${m.severity}` }))) : null,
        label === '3K' || label === '4K' || label === 'ACE' ? h('span.vg-badge', { class: label === 'ACE' ? 'is-ace' : null }, label) : h('span.rs-nobadge'),
      );
      el.addEventListener('click', () => jumpToRound(app, r.number));
      this.cells.push({ round: r, el });
      frag.push(el);
    }
    this.el.replaceChildren(...frag);
  }

  private follow(): void {
    const st = this.app.stats;
    if (!st || !this.cells.length) return;
    const r = st.roundAt(this.app.state.time);
    const n = r ? r.number : -1;
    if (n === this.cur) return;
    this.cur = n;
    for (const c of this.cells) toggleClass(c.el, 'is-current', c.round.number === n);
    const cur = this.cells.find((c) => c.round.number === n);
    if (cur) {
      const box = this.el, el = cur.el;
      if (el.offsetLeft < box.scrollLeft || el.offsetLeft + el.offsetWidth > box.scrollLeft + box.clientWidth) {
        box.scrollLeft = Math.max(0, el.offsetLeft - box.clientWidth / 2);
      }
    }
  }
}
