// The right column of the Clips screen: the "Clips" label, the thumbnails of the picked player's
// clips (everybody's when no player is picked), then the picked clip (keep it for the movie, throw
// it away, reset its trim, send it straight to Export) and the way on to the Edit screen.
import type { StudioApp } from '../app/app.ts';
import { askChoice, clearEl, el, fmtLength, vgButton, vgCheck, vgGroup } from '../clips/dom.ts';
import { nameOfSlot } from '../ui/players.ts';
import { clipLength, isTrimmed, roundText } from './edit.ts';
import type { Project } from './project.ts';
import type { Thumbs } from './thumbs.ts';
import type { Highlight } from './types.ts';

export class ClipsPanel {
  readonly el: HTMLElement;
  private app: StudioApp;
  private project: Project;
  private thumbs: Thumbs;
  private head: HTMLElement;
  private grid: HTMLElement;
  private tools: HTMLElement;
  private gridKey = '';
  private toolsKey = '';
  /** Last thumbnail clicked (shift-click keeps everything between). */
  private anchor: string | null = null;
  /** The picked clip the list last scrolled to. */
  private shownPick: string | null = null;

  constructor(app: StudioApp, project: Project, thumbs: Thumbs) {
    this.app = app;
    this.project = project;
    this.thumbs = thumbs;
    this.head = el('div.hl-head.vg-label-dim');
    this.grid = el('div.hl-grid.vg-scroll');
    this.tools = el('div.hl-tools.vg-scroll');
    this.el = el('div.hl-panel.is-clips', null, el('div.hl-label', null, 'Clips'), this.head, this.grid, this.tools);
    project.on(() => this.render());
    app.on('state', () => this.render());
    this.render();
  }

  private render(): void {
    this.renderGrid();
    this.renderTools();
    // a newly picked clip comes into view, once the tools under the list have their new height
    const picked = this.project.selected()?.id ?? null;
    if (picked !== this.shownPick) {
      this.shownPick = picked;
      this.grid.querySelector('.hl-card.is-selected')?.scrollIntoView({ block: 'nearest' });
    }
  }

  // ------------------------------------------------------------ the clip list

  private renderGrid(): void {
    const p = this.project, tl = this.app.timeline;
    const { list, hidden, discarded } = p.visible();
    const slot = p.player();
    const key = JSON.stringify([
      !!tl, p.ready, p.message, slot, p.showHidden, p.showDiscarded, hidden, discarded, p.selected()?.id ?? null,
      list.map((h) => [h.id, h.badges, Math.round(clipLength(h) * 10), p.kept(h.id), p.clipEdited(h.id), p.isDiscarded(h.id)]),
    ]);
    if (key === this.gridKey) return;
    this.gridKey = key;

    if (!tl) { this.head.textContent = 'No demo open.'; clearEl(this.grid); return; }
    if (!p.ready) { this.head.textContent = 'Looking for highlights...'; clearEl(this.grid); return; }
    const who = slot === null ? 'All players' : nameOfSlot(tl, slot, this.app.state.time);
    const shown = list.filter((h) => !p.isDiscarded(h.id)).length;
    this.head.replaceChildren(el('span', null, `${who}: ${shown} clip${shown === 1 ? '' : 's'}`));
    if (hidden || p.showHidden) {
      this.head.append(vgCheck(`Show ${hidden ? `${hidden} ` : ''}outside view`, p.showHidden, (v) => { p.showHidden = v; p.emit(); },
        'Clips where the player was mostly outside the recorder\'s view (client recordings only have the players the server sent to the recorder)').label);
    }
    if (discarded || p.showDiscarded) {
      this.head.append(vgCheck(`Show ${discarded ? `${discarded} ` : ''}thrown away`, p.showDiscarded, (v) => { p.showDiscarded = v; p.emit(); },
        'Clips you threw away. Pick one and press "Bring back" to use it again.').label);
    }
    if (p.message) this.head.append(el('div', { style: 'white-space:normal' }, p.message));

    const keepScroll = this.grid.scrollTop;
    clearEl(this.grid);
    if (!list.length) {
      this.grid.append(el('div.vg-label-dim.hl-empty', null,
        slot === null ? 'No clips in this demo. Mark a part of the demo on the timeline and press "Add clip".' : 'No clips for this player. Mark a part of the demo on the timeline and press "Add clip".'));
      return;
    }
    for (const h of list) this.grid.append(this.card(h, slot === null));
    this.grid.scrollTop = keepScroll;
  }

  private card(h: Highlight, withName: boolean): HTMLElement {
    const p = this.project;
    const thrown = p.isDiscarded(h.id);
    const img = el('img', { alt: '', draggable: 'false' });
    this.thumbs.show(h, img);
    const badges = el('div.hl-badges', null, ...h.badges.map((b) => el('span.vg-badge', { class: b === 'ACE' ? 'is-ace' : null }, b)));
    const check = el('input.hl-check', { type: 'checkbox', title: 'Keep: tick to put this clip in the movie (shift-click keeps a run)' });
    check.checked = p.kept(h.id);
    check.disabled = p.exporting;
    check.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if ((ev as MouseEvent).shiftKey && this.anchor && check.checked) p.keepRange(this.anchor, h.id);
      else p.keep(h.id, check.checked);
      this.anchor = h.id;
    });
    const length = clipLength(h);
    const state = thrown ? 'Thrown away' : p.clipEdited(h.id) ? 'Edited' : isTrimmed(h) ? 'Trimmed' : '';
    const card = el('div.hl-card',
      {
        title: `${h.playerName}, ${roundText(h)}: ${h.badges.join(', ')}\n${fmtLength(length)} long${h.coverage < 0.95 ? `\nThe player is in the demo ${Math.round(h.coverage * 100)}% of this clip.` : ''}${state ? `\n${state}` : ''}\nClick to play, tick to keep it for the movie`,
      },
      el('div.hl-pic', null, img, badges, thrown ? null : check, state ? el('span.hl-edited', null, state) : null),
      el('div.hl-meta', null, el('span', null, h.liveRound ? `R${h.liveRound}` : 'W'), el('span', null, fmtLength(length))),
      withName ? el('div.hl-player', null, h.playerName) : null,
    );
    if (h.id === p.selected()?.id) card.classList.add('is-selected');
    if (p.kept(h.id)) card.classList.add('is-kept');
    if (thrown || (h.coverage < 0.5 && h.kind !== 'manual')) card.classList.add('is-dim');
    card.addEventListener('click', (ev) => {
      if (ev.shiftKey && this.anchor && !thrown) { p.keepRange(this.anchor, h.id); this.anchor = h.id; return; }
      this.anchor = h.id;
      p.select(h.id);
    });
    return card;
  }

  // ------------------------------------------------------------ the picked clip and the movie

  private renderTools(): void {
    const p = this.project, h = p.selected();
    const kept = new Set(p.items().map((it) => it.clipId)).size;
    const key = JSON.stringify([
      !!this.app.timeline, p.ready, p.exporting, kept, p.items().length, p.convertedNow,
      h ? [h.id, h.start, h.end, p.kept(h.id), p.isDiscarded(h.id), p.clipEdited(h.id)] : null,
    ]);
    if (key === this.toolsKey) return;
    this.toolsKey = key;
    const keep = this.tools.scrollTop;
    clearEl(this.tools);
    if (!this.app.timeline || !p.ready) return;
    if (p.convertedNow) {
      this.tools.append(el('div.vg-label-dim.hl-hint', null, 'Edits made in an earlier version were converted. The old data is still on this PC.'));
    }
    if (h) this.tools.append(this.clipGroup(h));
    else this.tools.append(el('div.vg-label-dim.hl-hint', null, 'Click a clip to play it. Set its start and end on the timeline, then keep it for the movie or throw it away.'));
    this.tools.append(this.movieGroup(kept));
    this.tools.scrollTop = keep;
  }

  private clipGroup(h: Highlight): HTMLElement {
    const p = this.project;
    const thrown = p.isDiscarded(h.id);
    const kills = h.kills.length;
    const keepBox = vgCheck('Keep for the movie', p.kept(h.id), (v) => p.keep(h.id, v), 'Put this clip on the movie timeline of the Edit screen');
    keepBox.input.disabled = p.exporting || thrown;
    const toss = thrown
      ? vgButton('Bring back', () => p.discard(h.id, false), { disabled: p.exporting, title: 'Put this clip back in the list' })
      : vgButton('Throw away', () => p.discard(h.id), { disabled: p.exporting, title: 'Take this clip out of the list and off the movie. It can be brought back.' });
    const reset = vgButton('Reset trim', () => p.resetClip(h), {
      disabled: p.exporting || !isTrimmed(h),
      title: 'Back to the start and end the clip was found with',
    });
    const remove = h.kind === 'manual'
      ? vgButton('Remove clip', () => { void this.removeManual(h); }, { disabled: p.exporting, title: 'Delete this clip you added' })
      : null;
    const send = vgButton('Export this clip...', () => p.exportClip(h.id), {
      disabled: p.exporting || thrown,
      title: 'Go to the Export screen with only this clip',
    });
    const edited = p.clipEdited(h.id);
    return vgGroup(`${h.playerName}, ${roundText(h)}`,
      el('div.vg-label-dim.hl-note', null, `${h.badges.join(', ')} · ${fmtLength(clipLength(h))}${kills ? ` · ${kills} kill${kills === 1 ? '' : 's'}` : ''}${edited ? ' · edited' : ''}`),
      el('div.hl-row', { style: 'margin-top:4px' }, keepBox.label),
      el('div.hl-row', { style: 'margin-top:6px' }, toss, reset, remove),
      el('div.hl-row', { style: 'margin-top:6px' }, send),
    );
  }

  private async removeManual(h: Highlight): Promise<void> {
    const n = await askChoice('Remove clip', 'Delete this clip you added?', ['Remove', 'Cancel']);
    if (n === 0) this.project.removeManual(h.id);
  }

  private movieGroup(kept: number): HTMLElement {
    const p = this.project;
    const go = vgButton('Edit movie', () => this.app.set({ screen: 'edit' }), {
      isDefault: kept > 0, disabled: p.exporting,
      title: 'Go to the Edit screen: the kept clips on one timeline',
    });
    return vgGroup('Movie',
      el('div.vg-label-dim.hl-note', null, kept
        ? `${kept} clip${kept === 1 ? '' : 's'} kept, ${fmtLength(p.movieLength())} long.`
        : 'No clips kept yet. Tick a clip to keep it.'),
      el('div.hl-row', { style: 'margin-top:6px' }, go));
  }
}
