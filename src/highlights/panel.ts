// The right panel: "Highlights" label, the thumbnails of the picked player's highlights (everybody's
// when no player is picked), then the tools for the selected highlight (effects, reset, export) and
// the stitch list of ticked highlights.
import type { StudioApp } from '../app/app.ts';
import type { Vec3 } from '../contract/types.ts';
import { askChoice, clearEl, el, fmtLength, vgButton, vgCheck, vgGroup, vgSelect } from '../clips/dom.ts';
import { nameOfSlot } from '../ui/players.ts';
import {
  cameraBehind, EFFECT_LABEL, EFFECT_ORDER, EFFECT_TITLE, effectSummary, fmtSpeed, isEdited, keptLength, makeEffect, removeEffect,
  resetToRaw, roundText, victimsOf,
} from './edit.ts';
import type { HighlightEditor } from './editor.ts';
import { highlightName } from './edit.ts';
import type { Thumbs } from './thumbs.ts';
import { runDemoExport, runExport } from './exportdialog.ts';
import { demoRangeOf } from './demoexport.ts';
import type { ExportFormat } from './editor.ts';
import {
  TRANSITION_LABEL, TRANSITION_ORDER,
  type CameraMode, type EffectOf, type Highlight, type HighlightEffect, type StitchTransition, type XrayLook,
} from './types.ts';

const SIZES: [string, string][] = [['1920x1080', '1920 x 1080'], ['1280x720', '1280 x 720'], ['1440x1080', '1440 x 1080 (4:3)']];
const FPS: [string, string][] = [['60', '60 fps'], ['30', '30 fps']];
const FORMATS: [ExportFormat, string][] = [['mp4', 'MP4'], ['dem', 'Demo file (.dem)']];
const DEMO_NOTE = 'A demo holds raw game data, so effects, speed changes, zoom and transitions are not included.';
const CUTS_NOTE = 'This clip has cuts inside it. A demo cannot skip time, so it plays from the first kept moment to the last.';
const SPEEDS = [0.1, 0.2, 0.25, 0.35, 0.5, 0.75, 1.5, 2, 3, 4];
const CAMERA_LABEL: Record<CameraMode, string> = { pov: 'First person', victim: 'Victim POV', free: 'Free cam' };

export class HighlightsPanel {
  readonly el: HTMLElement;
  private app: StudioApp;
  private ed: HighlightEditor;
  private thumbs: Thumbs;
  private head: HTMLElement;
  private grid: HTMLElement;
  private tools: HTMLElement;
  private gridKey = '';
  private toolsKey = '';
  /** The next emit came from a control in the tools: do not rebuild them under the user's mouse. */
  private quiet = false;
  /** Last thumbnail clicked (shift-click ticks everything between). */
  private anchor: string | null = null;

  constructor(app: StudioApp, ed: HighlightEditor, thumbs: Thumbs) {
    this.app = app;
    this.ed = ed;
    this.thumbs = thumbs;
    this.head = el('div.hl-head.vg-label-dim');
    this.grid = el('div.hl-grid.vg-scroll');
    this.tools = el('div.hl-tools.vg-scroll');
    this.el = el('div.hl-panel', null, el('div.hl-label', null, 'Highlights'), this.head, this.grid, this.tools);
    ed.on(() => this.render());
    app.on('state', () => this.render());
    this.render();
  }

  // ------------------------------------------------------------ render

  private render(): void {
    const quiet = this.quiet;
    this.quiet = false;
    this.renderGrid();
    if (quiet) return;
    this.renderTools();
  }

  private renderGrid(): void {
    const ed = this.ed, tl = this.app.timeline;
    const { list, hidden } = ed.visible();
    const slot = ed.player();
    const key = JSON.stringify([
      !!tl, ed.ready, ed.message, slot, ed.showHidden, hidden, ed.selected()?.id ?? null, ed.checked(),
      list.map((h) => [h.id, h.badges, Math.round(keptLength(h) * 10)]),
    ]);
    if (key === this.gridKey) return;
    this.gridKey = key;

    if (!tl) { this.head.textContent = 'No demo open.'; clearEl(this.grid); return; }
    if (!ed.ready) { this.head.textContent = 'Looking for highlights...'; clearEl(this.grid); return; }
    const who = slot === null ? 'All players' : nameOfSlot(tl, slot, this.app.state.time);
    this.head.replaceChildren(el('span', null, `${who}: ${list.length} highlight${list.length === 1 ? '' : 's'}`));
    if (hidden || ed.showHidden) {
      this.head.append(vgCheck(`Show ${hidden ? `${hidden} ` : ''}outside view`, ed.showHidden, (v) => { ed.showHidden = v; ed.emit(); },
        'Highlights where the player was mostly outside the recorder\'s view (client recordings only have the players the server sent to the recorder)').label);
    }
    if (ed.message) this.head.append(el('div', { style: 'white-space:normal' }, ed.message));

    const keepScroll = this.grid.scrollTop;
    clearEl(this.grid);
    if (!list.length) {
      this.grid.append(el('div.vg-label-dim.hl-empty', null,
        slot === null ? 'No highlights in this demo. Mark a part of the demo on the timeline and press "Add highlight".' : 'No highlights for this player. Mark a part of the demo on the timeline and press "Add highlight".'));
      return;
    }
    let selectedCard: HTMLElement | null = null;
    for (const h of list) {
      const card = this.card(h, slot === null);
      if (h.id === ed.selected()?.id) selectedCard = card;
      this.grid.append(card);
    }
    this.grid.scrollTop = keepScroll;
    selectedCard?.scrollIntoView({ block: 'nearest' });
  }

  private card(h: Highlight, withName: boolean): HTMLElement {
    const ed = this.ed;
    const img = el('img', { alt: '', draggable: 'false' });
    this.thumbs.show(h, img);
    const badges = el('div.hl-badges', null, ...h.badges.map((b) => el('span.vg-badge', { class: b === 'ACE' ? 'is-ace' : null }, b)));
    const check = el('input.hl-check', { type: 'checkbox', title: 'Tick to put this highlight in a stitched video (shift-click ticks a run)' });
    check.checked = ed.isChecked(h.id);
    check.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if ((ev as MouseEvent).shiftKey && this.anchor && check.checked) ed.checkRange(this.anchor, h.id);
      else ed.toggleCheck(h.id, check.checked);
      this.anchor = h.id;
    });
    const length = keptLength(h);
    const card = el('div.hl-card',
      {
        title: `${h.playerName}, ${roundText(h)}: ${h.badges.join(', ')}\n${fmtLength(length)} long${h.coverage < 0.95 ? `\nThe player is in the demo ${Math.round(h.coverage * 100)}% of this clip.` : ''}${isEdited(h) ? '\nEdited' : ''}\nClick to play, shift-click to tick a run for stitching`,
      },
      el('div.hl-pic', null, img, badges, check, isEdited(h) ? el('span.hl-edited', null, 'Edited') : null),
      el('div.hl-meta', null, el('span', null, h.liveRound ? `R${h.liveRound}` : 'W'), el('span', null, fmtLength(length))),
      withName ? el('div.hl-player', null, h.playerName) : null,
    );
    if (h.id === ed.selected()?.id) card.classList.add('is-selected');
    if (h.coverage < 0.5 && h.kind !== 'manual') card.classList.add('is-dim');
    card.addEventListener('click', (ev) => {
      if (ev.shiftKey && this.anchor) { ed.checkRange(this.anchor, h.id); this.anchor = h.id; return; }
      this.anchor = h.id;
      ed.select(h.id);
    });
    return card;
  }

  private renderTools(): void {
    const ed = this.ed, h = ed.selected();
    const sel = ed.sel;
    const key = JSON.stringify([
      !!this.app.timeline, ed.ready, ed.exporting, ed.output, ed.format, ed.checked(),
      ed.format === 'dem' ? ed.checked().map((id) => { const x = ed.byId(id); return !!x && demoRangeOf(x).hasCuts; }) : null, ed.checked().map((id, i, a) => (i ? ed.transition(a[i - 1], id) : '')),
      h ? [h.id, h.start, h.end, h.cuts, h.removed, h.effects] : null, sel, ed.range, ed.pickingZoom, this.app.state.camera.mode,
    ]);
    if (key === this.toolsKey) return;
    this.toolsKey = key;
    const keep = this.tools.scrollTop;
    clearEl(this.tools);
    if (!this.app.timeline || !ed.ready) return;
    if (h) this.tools.append(this.editGroup(h));
    else {
      this.tools.append(el('div.vg-label-dim.hl-hint', null,
        'Click a thumbnail to play it and edit it here. Effects, trims and cuts stay on the highlight until you export.'));
    }
    this.tools.append(this.exportGroup(h));
    const stitch = this.stitchGroup();
    if (stitch) this.tools.append(stitch);
    this.tools.scrollTop = keep;
  }

  /** A control changed a value: redraw the preview but keep the tools as they are. */
  private edited(h: Highlight): void {
    this.quiet = true;
    this.ed.changed(h);
  }

  // ------------------------------------------------------------ edit tools

  private editGroup(h: Highlight): HTMLElement {
    const ed = this.ed, tl = this.app.timeline!;
    const r = ed.range;
    const hasRange = r.a !== null && r.b !== null && Math.abs(r.b - r.a) > 0.05;
    const from = hasRange ? Math.min(r.a!, r.b!) : h.start, to = hasRange ? Math.max(r.a!, r.b!) : h.end;
    const add = el('div.hl-row', null, ...EFFECT_ORDER.map((t) => vgButton(EFFECT_LABEL[t], () => {
      const freeCam = this.app.state.camera.mode === 'free' ? { origin: [...this.app.state.camera.origin] as Vec3, angles: [...this.app.state.camera.angles] as Vec3 } : null;
      const e = makeEffect(t, h, from, to, tl, freeCam);
      h.effects.push(e);
      ed.sel = { kind: 'effect', id: e.id };
      ed.changed(h);
    }, { small: true, disabled: ed.exporting, title: `${EFFECT_TITLE[t]}. Adds it to ${hasRange ? 'the selected range' : 'the whole clip'}.` })));
    // + 0 turns -0 (an effect a hair before the clip start) into 0
    const rel = (t: number) => `${(Math.round((t - h.start) * 10) / 10 + 0).toFixed(1)} s`;
    const scope = el('div.vg-label-dim.hl-note', null, hasRange
      ? `New effects cover the selected range, ${rel(from)} to ${rel(to)}.`
      : 'New effects cover the whole clip. Drag on the timeline (or press I and O) to pick a range.');

    const list = el('div.vg-list.hl-effects');
    if (!h.effects.length) list.append(el('div.vg-list-empty', null, 'No effects. The clip is raw.'));
    const name = (slot: number) => nameOfSlot(tl, slot, h.start);
    for (const e of h.effects) {
      const row = el('div.vg-list-row', { title: 'Click to select; drag it on the timeline to move or resize' },
        el('span', { style: 'width:58px;flex:none' }, EFFECT_LABEL[e.type]),
        el('span', { style: 'flex:1 1 auto;overflow:hidden;text-overflow:ellipsis' }, effectSummary(e, name)),
        el('span.num', { style: 'width:78px;flex:none' }, `${rel(e.start)} - ${rel(e.end)}`));
      if (ed.sel?.kind === 'effect' && ed.sel.id === e.id) row.classList.add('is-selected');
      row.addEventListener('click', () => {
        ed.sel = { kind: 'effect', id: e.id };
        ed.seekDemo(e.start);
        ed.emit();
      });
      list.append(row);
    }
    const chosen = ed.sel?.kind === 'effect' ? h.effects.find((e) => e.id === (ed.sel as { id: string }).id) ?? null : null;

    const reset = vgButton('Reset to raw', () => { void this.resetRaw(h); }, {
      disabled: ed.exporting || !isEdited(h),
      title: 'Remove every trim, cut and effect from this highlight',
    });
    const remove = h.kind === 'manual'
      ? vgButton('Remove highlight', () => { void this.removeManual(h); }, { disabled: ed.exporting, title: 'Delete this highlight you added' })
      : null;

    const kills = h.kills.length;
    return vgGroup(`${h.playerName}, ${roundText(h)}`,
      el('div.vg-label-dim.hl-note', null, `${h.badges.join(', ')} · ${fmtLength(keptLength(h))}${kills ? ` · ${kills} kill${kills === 1 ? '' : 's'}` : ''}`),
      el('div.vg-label.hl-sub', null, 'Add effect'),
      add,
      scope,
      list,
      chosen ? this.effectSettings(h, chosen) : null,
      el('div.hl-row', { style: 'margin-top:8px' }, reset, remove),
    );
  }

  private async resetRaw(h: Highlight): Promise<void> {
    const n = await askChoice('Reset to raw', 'Remove every trim, cut and effect from this highlight?', ['Reset', 'Cancel']);
    if (n !== 0 || this.ed.selected() !== h) return;
    resetToRaw(h);
    this.ed.sel = null;
    this.ed.range = { a: null, b: null };
    this.ed.changed(h);
  }

  private async removeManual(h: Highlight): Promise<void> {
    const n = await askChoice('Remove highlight', 'Delete this highlight you added?', ['Remove', 'Cancel']);
    if (n === 0) this.ed.removeManual(h.id);
  }

  private effectSettings(h: Highlight, e: HighlightEffect): HTMLElement {
    const body: (Node | null)[] = [];
    switch (e.type) {
      case 'xray': body.push(...this.xraySettings(h, e)); break;
      case 'zoom': body.push(...this.zoomSettings(h, e)); break;
      case 'speed': body.push(...this.speedSettings(h, e)); break;
      case 'hud': body.push(...this.hudSettings(h, e)); break;
      case 'camera': body.push(...this.cameraSettings(h, e)); break;
    }
    const remove = vgButton('Remove effect', () => {
      removeEffect(h, e.id);
      this.ed.sel = null;
      this.ed.changed(h);
    }, { small: true, title: 'Take this effect off the clip (Delete key on the timeline does the same)' });
    return el('div.vg-inset.hl-settings', null, el('div.vg-label-bright', null, `${EFFECT_LABEL[e.type]} settings`), ...body, el('div.hl-row', { style: 'margin-top:6px' }, remove));
  }

  /** Label, slider and the value as text. */
  private slider(label: string, min: number, max: number, step: number, value: number, text: (v: number) => string, onInput: (v: number) => void): HTMLElement {
    const out = el('span.hl-val', null, text(value));
    const input = el('input.vg-slider', { type: 'range', min, max, step });
    input.value = String(value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      out.textContent = text(v);
      onInput(v);
    });
    return el('div.hl-field', null, el('label', null, label), input, out);
  }

  private field(label: string, ...controls: (Node | null)[]): HTMLElement {
    return el('div.hl-field', null, el('label', null, label), ...controls);
  }

  private xraySettings(h: Highlight, e: EffectOf<'xray'>): HTMLElement[] {
    return [
      this.slider('Strength', 0.1, 1, 0.05, e.strength, (v) => `${Math.round(v * 100)}%`, (v) => { e.strength = v; this.edited(h); }),
      this.field('Look', vgSelect<XrayLook>([['steady', 'Steady'], ['flash', 'Flash']], e.look, (v) => { e.look = v; this.edited(h); },
        'Steady: on for the whole range. Flash: pops in bright and fades out, to show how close it was.')),
    ];
  }

  private zoomSettings(h: Highlight, e: EffectOf<'zoom'>): HTMLElement[] {
    const ed = this.ed;
    const picking = ed.pickingZoom === e.id;
    return [
      this.slider('Amount', 1.1, 4, 0.05, e.amount, (v) => `${v.toFixed(2)}x`, (v) => { e.amount = v; this.edited(h); }),
      this.field('Target',
        vgButton(picking ? 'Click the view...' : 'Pick on view', () => { ed.pickingZoom = picking ? null : e.id; ed.emit(); },
          { small: true, title: 'Then click the point of the picture to zoom into' }),
        vgButton('Centre', () => { e.x = 0.5; e.y = 0.5; ed.changed(h); }, { small: true, title: 'Zoom into the crosshair' }),
        el('span.hl-val', null, `${Math.round(e.x * 100)}%, ${Math.round(e.y * 100)}%`)),
      this.slider('Ease', 0, 1, 0.05, e.ease, (v) => `${v.toFixed(2)} s`, (v) => { e.ease = v; this.edited(h); }),
    ];
  }

  private speedSettings(h: Highlight, e: EffectOf<'speed'>): HTMLElement[] {
    const opts = SPEEDS.map((s) => [String(s), `${fmtSpeed(s)}${s < 1 ? ' (slow)' : ' (fast)'}`] as [string, string]);
    if (!SPEEDS.includes(e.speed)) opts.push([String(e.speed), fmtSpeed(e.speed)]);
    return [
      this.field('Speed', vgSelect(opts, String(e.speed), (v) => { e.speed = Number(v); this.edited(h); })),
      this.slider('Ramp', 0, 1, 0.05, e.ramp, (v) => `${v.toFixed(2)} s`, (v) => { e.ramp = v; this.edited(h); }),
    ];
  }

  private hudSettings(h: Highlight, e: EffectOf<'hud'>): HTMLElement[] {
    const box = (label: string, k: 'hud' | 'killFeed' | 'crosshair', title: string) =>
      vgCheck(label, e[k], (v) => { e[k] = v; this.edited(h); }, title).label;
    return [
      el('div.vg-label-dim.hl-note', null, 'Ticked parts show during the range, the others are hidden.'),
      el('div.hl-row', null,
        box('HUD', 'hud', 'Health, armour, money, ammo and the round timer'),
        box('Kill feed', 'killFeed', 'Kill messages at the top right'),
        box('Crosshair', 'crosshair', 'Crosshair and the scope in first person')),
    ];
  }

  private cameraSettings(h: Highlight, e: EffectOf<'camera'>): HTMLElement[] {
    const ed = this.ed, tl = this.app.timeline!;
    const victims = victimsOf(h);
    const modes: [CameraMode, string][] = [['pov', CAMERA_LABEL.pov], ['victim', CAMERA_LABEL.victim], ['free', CAMERA_LABEL.free]];
    const out: HTMLElement[] = [
      this.field('Camera', vgSelect<CameraMode>(modes, e.mode, (m) => {
        e.mode = m;
        if (m === 'victim') e.slot = victims[0] ?? e.slot;
        if (m === 'pov' && !e.slot) e.slot = h.slot;
        if (m === 'free' && (!e.origin || !e.angles)) Object.assign(e, cameraBehind(tl, h.slot, e.start));
        ed.changed(h);
      })),
    ];
    const name = (s: number) => nameOfSlot(tl, s, e.start);
    if (e.mode === 'pov') {
      const players = tl.players.filter((p) => p.team === 'T' || p.team === 'CT').map((p) => [String(p.slot), name(p.slot)] as [string, string]);
      out.push(this.field('Player', vgSelect(players, String(e.slot), (v) => { e.slot = Number(v); this.edited(h); })));
    } else if (e.mode === 'victim') {
      if (victims.length) {
        out.push(this.field('Victim', vgSelect(victims.map((s) => [String(s), name(s)] as [string, string]), String(victims.includes(e.slot) ? e.slot : victims[0]),
          (v) => { e.slot = Number(v); this.edited(h); })));
      } else {
        out.push(el('div.vg-label-dim.hl-note', null, 'Nobody was killed in this highlight; pick first person or free cam.'));
      }
    } else {
      const free = this.app.state.camera.mode === 'free';
      out.push(this.field('Position',
        vgButton('Use free camera', () => {
          const c = this.app.state.camera;
          if (c.mode !== 'free') return;
          e.origin = [...c.origin] as Vec3;
          e.angles = [...c.angles] as Vec3;
          ed.changed(h);
        }, { small: true, disabled: !free, title: 'Take the position of the free camera in the demo view' }),
        vgButton('Behind player', () => { Object.assign(e, cameraBehind(tl, h.slot, e.start)); ed.changed(h); }, { small: true, title: 'A still camera behind and above the player' })));
      if (!free) out.push(el('div.vg-label-dim.hl-note', null, 'To place it yourself: go back to the demo, fly the free camera (F), come back and press "Use free camera".'));
    }
    return out;
  }

  // ------------------------------------------------------------ export and stitch

  private exportGroup(h: Highlight | null): HTMLElement {
    const ed = this.ed, o = ed.output;
    const size = vgSelect(SIZES.map(([v, t]) => [v, t] as [string, string]), `${o.width}x${o.height}`, (v) => {
      const [w, hh] = v.split('x').map(Number);
      ed.setOutput({ width: w, height: hh });
    });
    const fps = vgSelect(FPS, String(o.fps), (v) => ed.setOutput({ fps: Number(v) }));
    const format = vgSelect(FORMATS, ed.format, (v) => ed.setFormat(v), 'What the export makes');
    format.disabled = ed.exporting;
    const dem = ed.format === 'dem';
    const one = vgButton('Export clip', () => {
      const cur = ed.selected();
      if (!cur) return;
      if (ed.format === 'dem') void this.exportDemos([cur], highlightName(cur), 'Exporting demo');
      else void this.exportJob(ed.jobOf(cur), 'Exporting clip');
    }, {
      isDefault: !!h, disabled: !h || ed.exporting,
      title: !h ? 'Click a thumbnail first' : dem ? 'Save the selected highlight\'s part of the demo as a .dem file' : 'Render the selected highlight with its edits to an MP4',
    });
    return vgGroup('Export',
      this.field('Format', format),
      dem ? null : this.field('Size', size),
      dem ? null : this.field('Frame rate', fps),
      dem ? el('div.vg-label-dim.hl-note', null, DEMO_NOTE) : null,
      dem && h && demoRangeOf(h).hasCuts ? el('div.vg-label-dim.hl-note', null, CUTS_NOTE) : null,
      el('div.hl-row', { style: 'margin-top:6px' }, one),
      dem || this.app.audio ? null : el('div.vg-label-dim.hl-note', null, 'The game sound module is not loaded: videos are exported without sound.'));
  }

  private async exportDemos(hs: Highlight[], name: string, title: string): Promise<void> {
    const ed = this.ed;
    if (ed.exporting) return;
    ed.exporting = true;
    ed.emit();
    try {
      await runDemoExport(this.app, hs, name, title);
    } finally {
      ed.exporting = false;
      ed.emit();
    }
  }

  private async exportJob(job: ReturnType<HighlightEditor['jobOf']>, title: string): Promise<void> {
    const ed = this.ed;
    if (ed.exporting) return;
    // the export renders through the main view's viewer: stop the preview from playing meanwhile
    this.app.pause();
    ed.exporting = true;
    ed.emit();
    try {
      await runExport(this.app, job, title);
    } finally {
      ed.exporting = false;
      ed.emit();
    }
  }

  private stitchGroup(): HTMLElement | null {
    const ed = this.ed;
    const ids = ed.checked();
    if (!ids.length) {
      return vgGroup('Stitch clips', el('div.vg-label-dim.hl-note', null, 'Tick two or more thumbnails (shift-click ticks a run) to join them into one video.'));
    }
    const list = el('div.hl-stitch');
    ids.forEach((id, i) => {
      const h = ed.byId(id);
      if (!h) return;
      if (i > 0) {
        const prev = ids[i - 1];
        const sel = vgSelect<StitchTransition>(TRANSITION_ORDER.map((t) => [t, TRANSITION_LABEL[t]] as [StitchTransition, string]), ed.transition(prev, id),
          (v) => ed.setTransition(prev, id, v), ed.format === 'dem' ? 'Transitions are not part of a demo export' : 'How the next clip comes in');
        sel.disabled = ed.format === 'dem';
        list.append(el('div.hl-trans', null, sel));
      }
      const row = el('div.vg-list-row.hl-stitch-row', { draggable: 'true', title: 'Drag to change the order' },
        el('span.hl-grip', null, String(i + 1)),
        el('span', { style: 'flex:1 1 auto;overflow:hidden;text-overflow:ellipsis' }, `${h.playerName}, ${roundText(h)}`),
        el('span', { style: 'flex:none' }, h.badges[0] ?? ''),
        el('span.num', { style: 'width:36px;flex:none' }, fmtLength(keptLength(h))));
      const x = el('button.vg-button.is-small.hl-x', { type: 'button', title: 'Take it out of the stitched video' }, 'x');
      x.addEventListener('click', (ev) => { ev.stopPropagation(); ed.toggleCheck(id, false); });
      row.append(x);
      row.addEventListener('dragstart', (ev) => { ev.dataTransfer?.setData('text/x-hl-index', String(i)); row.classList.add('is-dragging'); });
      row.addEventListener('dragend', () => row.classList.remove('is-dragging'));
      row.addEventListener('dragover', (ev) => { ev.preventDefault(); row.classList.add('is-drop'); });
      row.addEventListener('dragleave', () => row.classList.remove('is-drop'));
      row.addEventListener('drop', (ev) => {
        ev.preventDefault();
        row.classList.remove('is-drop');
        const from = Number(ev.dataTransfer?.getData('text/x-hl-index'));
        if (Number.isInteger(from)) ed.moveChecked(from, i);
      });
      row.addEventListener('click', () => ed.select(id));
      list.append(row);
    });
    const job = ed.stitchJob();
    const dem = ed.format === 'dem';
    const go = vgButton(dem ? 'Export demos (.zip)' : 'Export stitched video', () => {
      if (ed.format === 'dem') {
        const s = ed.stitchList();
        if (s) void this.exportDemos(s.list, s.name, `Exporting ${s.list.length} demos`);
        return;
      }
      const j = ed.stitchJob();
      if (j) void this.exportJob(j, `Exporting ${ed.checked().length} clips`);
    }, {
      isDefault: true, disabled: !job || ed.exporting,
      title: !job ? 'Tick at least two highlights' : dem ? 'Save each ticked highlight as its own demo, numbered in this order, in one .zip' : 'Render the ticked highlights, in this order, to one MP4',
    });
    const clear = vgButton('Clear', () => ed.clearChecked(), { disabled: ed.exporting, title: 'Untick every highlight' });
    const cuts = dem && ids.some((id) => { const x = ed.byId(id); return !!x && demoRangeOf(x).hasCuts; });
    return vgGroup(`Stitch clips (${ids.length})`, list,
      dem ? el('div.vg-label-dim.hl-note', null, 'Each clip is saved as its own demo, numbered in this order, in one .zip. Transitions are not included.') : null,
      cuts ? el('div.vg-label-dim.hl-note', null, 'Some clips have cuts inside them. A demo cannot skip time, so each plays from its first kept moment to its last.') : null,
      el('div.hl-row', { style: 'margin-top:6px' }, go, clear));
  }
}

