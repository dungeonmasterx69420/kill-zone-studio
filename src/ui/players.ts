// Players panel: both teams in team colours with K, D, kills this round and status; click = watch.
// Keys 1-0 watch the players in the order shown here (CT first, then T).
import type { StudioApp } from '../app/app.ts';
import type { DemoInfo, PlayerInfo, Team } from '../contract/types.ts';
import { h, setText, toggleClass } from './dom.ts';

/**
 * Why a player can be missing from the demo at a moment. A client recording only has the players
 * the server sent to the recorder; an HLTV demo has every player, so there is no reason to give.
 */
export function absentReason(info: DemoInfo): string | null {
  return info.hltv ? null : 'the server did not send this player to the recorder';
}

interface Row {
  slot: number;
  el: HTMLElement;
  key: HTMLElement;
  name: HTMLElement;
  k: HTMLElement;
  d: HTMLElement;
  r: HTMLElement;
  status: HTMLElement;
}

const TEAM_TITLE: Record<string, string> = { CT: 'Counter-Terrorists', T: 'Terrorists', SPEC: 'Spectators' };
// column widths (px): two-digit K and D, one-digit R, status up to "not in demo"; the name gets the rest
const W_KD = 24, W_R = 20, W_STATUS = 70;

export class PlayersPanel {
  readonly el: HTMLElement;
  private app: StudioApp;
  private list: HTMLElement;
  private rows = new Map<number, Row>();
  private order: number[] = [];
  private layoutKey = '';
  private lastUpdate = -1;
  private lastTime = NaN;
  private lastWatched = -1;
  /** "All players" row: no player picked, the Highlights panel shows everybody's highlights. */
  private allRow: HTMLElement | null = null;

  constructor(app: StudioApp) {
    this.app = app;
    this.list = h('div.vg-list.players-list');
    this.el = h('div.players', null, this.list);
    app.on('timeline', () => { this.layoutKey = ''; this.update(true); });
    app.on('state', () => this.update(true));
    app.on('tick', () => this.update(false));
    this.update(true);
  }

  /** Slots in the order shown (for keys 1-0). */
  playerOrder(): number[] { return this.order; }

  /** Click on a player: watch them and show their highlights; again on the picked one: everybody's. */
  private pick(slot: number): void {
    const app = this.app;
    if (app.state.highlightPlayer === slot) { app.set({ highlightPlayer: null }); return; }
    app.watch(slot);
    app.set({ highlightPlayer: slot });
  }

  private teamOf(p: PlayerInfo, time: number): Team {
    const tl = this.app.timeline!;
    let t: Team = p.team;
    try { t = tl.teamAt(p.slot, time); } catch { /* keep the main team */ }
    return t;
  }

  private update(force: boolean): void {
    const app = this.app, tl = app.timeline, st = app.stats;
    if (!tl || !st) {
      if (this.layoutKey !== 'empty') {
        this.layoutKey = 'empty';
        this.rows.clear();
        this.order = [];
        this.list.replaceChildren(h('div.vg-list-empty', null, 'No demo open.'));
      }
      return;
    }
    const now = performance.now();
    const time = app.state.time;
    // about 6 updates a second while playing; nothing while paused and unchanged
    if (!force && (now - this.lastUpdate < 150 || (time === this.lastTime && app.state.watched === this.lastWatched))) return;
    this.lastUpdate = now;
    this.lastTime = time;
    this.lastWatched = app.state.watched;

    // group by the team at this moment (teams swap at half time)
    const groups: Record<'CT' | 'T' | 'SPEC', PlayerInfo[]> = { CT: [], T: [], SPEC: [] };
    for (const p of tl.players) {
      const t = this.teamOf(p, time);
      if (t === 'CT' || t === 'T') groups[t].push(p);
      else if (p.team === 'CT' || p.team === 'T') groups.SPEC.push(p);
    }
    for (const g of Object.values(groups)) g.sort((a, b) => nameOf(tl, a, time).localeCompare(nameOf(tl, b, time), undefined, { sensitivity: 'base' }));
    const key = (['CT', 'T', 'SPEC'] as const).map((t) => t + ':' + groups[t].map((p) => p.slot).join(',')).join('|');
    if (key !== this.layoutKey) this.rebuild(groups, key);

    // values
    const score = st.scoreAt(time);
    const snap = safeSample(app, time);
    const round = st.roundAt(time);
    // team scores as the game's scoreboard showed them (the same numbers as the Tab scoreboard)
    const { T: scoreT, CT: scoreCT } = st.teamScoresAt(time);
    for (const h2 of this.list.querySelectorAll<HTMLElement>('[data-team-score]')) {
      setText(h2, String(h2.dataset.teamScore === 'T' ? scoreT : scoreCT));
    }
    for (const row of this.rows.values()) {
      const s = score.get(row.slot) ?? { k: 0, d: 0 };
      setText(row.name, nameOf(tl, tl.players.find((p) => p.slot === row.slot)!, time));
      setText(row.k, String(s.k));
      setText(row.d, String(s.d));
      const rk = round ? st.roundKillsAt(row.slot, time) : 0;
      setText(row.r, rk ? String(rk) : '');
      const ps = snap?.players.find((p) => p.slot === row.slot) ?? null;
      let status = '', dim = false, title = '';
      if (!ps || (ps.alive && !ps.present)) {
        status = 'not in demo'; dim = true;
        const why = absentReason(tl.info);
        title = why ? `Not in this demo right now: ${why}.` : 'Not in this demo right now.';
      } else if (!ps.alive) {
        status = 'dead'; dim = true;
      } else {
        let hp: number | null = null;
        try { hp = tl.healthAt(row.slot, time); } catch { hp = null; }
        status = hp !== null ? `${hp} hp` : 'alive';
      }
      setText(row.status, status);
      row.status.title = title;
      toggleClass(row.el, 'is-dead', dim);
      toggleClass(row.el, 'is-selected', row.slot === app.state.highlightPlayer);
      toggleClass(row.el, 'is-watched', row.slot === app.state.watched);
    }
    if (this.allRow) toggleClass(this.allRow, 'is-selected', app.state.highlightPlayer === null);
  }

  private rebuild(groups: Record<'CT' | 'T' | 'SPEC', PlayerInfo[]>, key: string): void {
    this.layoutKey = key;
    this.rows.clear();
    this.order = [];
    const frag: HTMLElement[] = [];
    frag.push(h('div.vg-list-header', null,
      h('div', { style: 'flex:none;width:18px', title: 'Key to watch this player' }, ''),
      h('div', null, 'Name'),
      h('div.num', { style: `width:${W_KD}px`, title: 'Kills (team kills count -1)' }, 'K'),
      h('div.num', { style: `width:${W_KD}px`, title: 'Deaths' }, 'D'),
      h('div.num', { style: `width:${W_R}px`, title: 'Kills this round' }, 'R'),
      h('div', { style: `flex:none;width:${W_STATUS}px` }, 'Status'),
    ));
    this.allRow = h('div.vg-list-row.players-row.players-all', { title: 'Show the highlights of every player' },
      h('div.players-key', { style: 'flex:none;width:18px' }, ''), h('div', null, 'All players'));
    this.allRow.addEventListener('click', () => this.app.set({ highlightPlayer: null }));
    frag.push(this.allRow);
    for (const team of ['CT', 'T', 'SPEC'] as const) {
      const list = groups[team];
      if (!list.length) continue;
      const cls = team === 'CT' ? 'team-ct' : team === 'T' ? 'team-t' : 'vg-label-dim';
      frag.push(h('div.players-team', { class: cls }, h('span', null, TEAM_TITLE[team]),
        team === 'SPEC' ? null : h('span.players-score', { 'data-team-score': team }, '0')));
      for (const p of list) {
        const n = this.order.length < 10 && team !== 'SPEC' ? this.order.length + 1 : 0;
        if (team !== 'SPEC') this.order.push(p.slot);
        const row: Row = {
          slot: p.slot,
          el: h('div.vg-list-row.players-row', { class: cls }),
          key: h('div.players-key', { style: 'flex:none;width:18px' }, n ? String(n % 10) : ''),
          name: h('div'),
          k: h('div.num', { style: `width:${W_KD}px` }),
          d: h('div.num', { style: `width:${W_KD}px` }),
          r: h('div.num', { style: `width:${W_R}px` }),
          status: h('div.players-status', { style: `flex:none;width:${W_STATUS}px` }),
        };
        row.el.append(row.key, row.name, row.k, row.d, row.r, row.status);
        row.el.title = `${p.name}${p.isRecorder ? ' (recorded this demo)' : ''}${p.isBot ? ' (bot)' : ''}${p.steamId ? '\n' + p.steamId : ''}\nIn the demo ${Math.round(p.coverage * 100)}% of the live rounds.\nClick to watch and show this player's highlights; click again to show everybody's.`;
        row.el.addEventListener('click', () => this.pick(p.slot));
        this.rows.set(p.slot, row);
        frag.push(row.el);
      }
    }
    this.list.replaceChildren(...frag);
  }
}

export function nameOfSlot(tl: NonNullable<StudioApp['timeline']>, slot: number, time: number): string {
  const p = tl.players.find((x) => x.slot === slot);
  try { return tl.nameAt(slot, time) || p?.name || `Player ${slot}`; } catch { return p?.name ?? `Player ${slot}`; }
}

function nameOf(tl: NonNullable<StudioApp['timeline']>, p: PlayerInfo, time: number): string {
  try { return tl.nameAt(p.slot, time) || p.name; } catch { return p.name; }
}

function safeSample(app: StudioApp, time: number) {
  try { return app.timeline!.sample(time); } catch { return null; }
}
