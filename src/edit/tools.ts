// The right column of the Edit screen: the movie's clips in order (drag to reorder, the transition
// between each pair), the camera tools (the fly camera, a camera key or a field of view key at the
// playhead) and the tools of the clip picked on the timeline: add effects, the settings of the
// picked effect with its keys, take the clip off the movie.
import './tools.css';
import type { StudioApp } from '../app/app.ts';
import { FOV_MAX, FOV_MIN, FOV_NORMAL } from '../clips/campath.ts';
import { clearEl, el, fmtLength, vgButton, vgCheck, vgGroup, vgSelect } from '../clips/dom.ts';
import {
  cameraBehind, cameraKey, EFFECT_LABEL, EFFECT_ORDER, EFFECT_TITLE, effectSummary, fitKeys, fmtFov, fmtSpeed, isKeyed, itemLength,
  roundText, victimsOf,
} from '../highlights/edit.ts';
import type { Project } from '../highlights/project.ts';
import {
  TRANSITION_LABEL, TRANSITION_ORDER,
  type CameraKey, type CameraMode, type EffectOf, type FovKey, type Highlight, type HighlightEffect, type KeyedEffect, type MovieItem,
  type StitchTransition, type XrayLook,
} from '../highlights/types.ts';
import { nameOfSlot } from '../ui/players.ts';

const SPEEDS = [0.1, 0.2, 0.25, 0.35, 0.5, 0.75, 1.5, 2, 3, 4];
const CAMERA_LABEL: Record<CameraMode, string> = { pov: 'First person', victim: 'Victim POV', path: 'Camera path' };
const FLY_TITLE = 'Look at the scene from a camera you fly (F): W A S D to move, Q and E down and up, Shift faster, drag the view to look around. '
  + 'The camera paths are drawn in the view; drag a key\'s square to move it. Play shows the movie as it will be exported. '
  + 'While the fly camera is on, the Q, W and S keys move it and do not trim or split.';
const CAMERA_KEY_TITLE = 'Put a camera key at the playhead with the fly camera\'s place, direction and field of view (C). '
  + 'On a key of the path it replaces that key. The first key makes a still camera, more keys make a path.';
const FOV_KEY_TITLE = 'Put a field of view key at the playhead for the first person view (V). Set its value in the key\'s settings.';
const EMPTY_HINT = 'The movie is empty. Keep clips on the Clips screen to put them on the timeline.';
const PICK_HINT = 'Click a clip on the timeline to pick it. Effects and transitions stay on the clip until you export.';

export class EditTools {
  readonly el: HTMLElement;
  private app: StudioApp;
  private project: Project;
  /** The dim line under the label: how many clips, how long. */
  private head: HTMLElement;
  /** Everything under it; scrolls. */
  private body: HTMLElement;
  private hint: HTMLElement;
  private movieGroup: HTMLElement;
  private movieList: HTMLElement;
  private cameraGroup: HTMLElement;
  private flyBtn: HTMLButtonElement;
  private cameraKeyBtn: HTMLButtonElement;
  private fovKeyBtn: HTMLButtonElement;
  private itemGroup: HTMLElement;
  private itemTitle: HTMLElement;
  /** The picked item's facts, the add buttons and its effect list. */
  private itemTop: HTMLElement;
  /** The settings of the picked effect. */
  private settings: HTMLElement;
  private itemFoot: HTMLElement;
  // what each part shows now, as JSON: a part is rebuilt only when this changes
  private headKey = '';
  private movieKey = '';
  private cameraKey = '';
  private itemKey = '';
  private settingsKey = '';
  /** The effect the settings were built for. Undo puts new objects in the project, and the
   *  controls must change the live one. */
  private settingsOf: HighlightEffect | null = null;
  /** A control of the settings is changing its effect: keep the settings as they are, so a slider
   *  is not rebuilt under the mouse. */
  private quiet = false;
  /** The same for a transition select of the movie list. */
  private movieQuiet = false;
  /** The row being dragged in the movie list. */
  private dragId: string | null = null;
  /** The picked item the movie list last scrolled to. */
  private shownPick: string | null = null;

  constructor(app: StudioApp, project: Project) {
    this.app = app;
    this.project = project;
    this.head = el('div.et-head.vg-label-dim');
    this.hint = el('div.vg-label-dim.hl-hint');
    this.movieList = el('div.hl-stitch.et-movie');
    this.movieGroup = vgGroup('Movie', this.movieList);
    this.flyBtn = vgButton('Fly camera', () => project.setFly(!project.fly), { small: true, title: FLY_TITLE });
    this.cameraKeyBtn = vgButton('Add camera key', () => { project.addCameraKey(); }, { small: true });
    this.fovKeyBtn = vgButton('Add field of view key', () => { project.addFovKey(); }, { small: true });
    this.cameraGroup = vgGroup('Camera', el('div.hl-row', null, this.flyBtn, this.cameraKeyBtn, this.fovKeyBtn));
    this.itemTitle = el('div.vg-group-title');
    this.itemTop = el('div');
    this.settings = el('div.vg-inset.hl-settings');
    this.settings.hidden = true;
    this.itemFoot = el('div.hl-row.et-foot');
    this.itemGroup = el('div.vg-group', null, this.itemTitle, this.itemTop, this.settings, this.itemFoot);
    this.body = el('div.hl-tools.vg-scroll', null, this.movieGroup, this.cameraGroup, this.hint, this.itemGroup);
    this.el = el('div.et-panel', null, el('div.hl-label', null, 'Edit'), this.head, this.body);
    project.on(() => this.render());
    app.on('state', () => this.render());
    this.render();
  }

  // ------------------------------------------------------------ render

  private render(): void {
    const keep = this.body.scrollTop;
    this.renderHead();
    this.renderMovie();
    this.renderCamera();
    this.renderItem();
    this.renderSettings();
    if (this.body.scrollTop !== keep) this.body.scrollTop = keep;
  }

  /** The line under the label, the hint, and which groups show at all. */
  private renderHead(): void {
    const p = this.project;
    const n = p.items().length;
    const state = !this.app.timeline ? 'none' : !p.ready ? 'loading' : n ? 'movie' : 'empty';
    const picked = !!p.selectedItem();
    const length = fmtLength(p.movieLength());
    const key = JSON.stringify([state, n, length, picked]);
    if (key === this.headKey) return;
    this.headKey = key;
    this.head.hidden = state === 'empty';
    this.head.textContent = state === 'none' ? 'No demo open.'
      : state === 'loading' ? 'Looking for highlights...'
      : state === 'movie' ? `${n} clip${n === 1 ? '' : 's'} · ${length}` : '';
    const hint = state === 'empty' ? EMPTY_HINT : state === 'movie' && !picked ? PICK_HINT : '';
    this.hint.hidden = !hint;
    this.hint.textContent = hint;
    this.movieGroup.hidden = state !== 'movie';
    this.cameraGroup.hidden = state !== 'movie';
    this.itemGroup.hidden = state !== 'movie' || !picked;
  }

  // ------------------------------------------------------------ the camera: fly, keys at the playhead

  private renderCamera(): void {
    const p = this.project;
    const playing = this.app.state.playing;
    const key = JSON.stringify([p.fly, p.exporting, !!p.previewing(), playing]);
    if (key === this.cameraKey) return;
    this.cameraKey = key;
    const off = p.exporting || !p.previewing();
    this.flyBtn.classList.toggle('is-active', p.fly);
    this.flyBtn.disabled = off;
    this.cameraKeyBtn.disabled = off || !p.fly || playing;
    this.cameraKeyBtn.title = p.fly ? CAMERA_KEY_TITLE : `Turn on the fly camera first (F). ${CAMERA_KEY_TITLE}`;
    this.fovKeyBtn.disabled = off || p.fly;
    this.fovKeyBtn.title = p.fly ? `For the first person view: turn off the fly camera first (F). ${FOV_KEY_TITLE}` : FOV_KEY_TITLE;
  }

  // ------------------------------------------------------------ the movie: its clips in order

  private renderMovie(): void {
    const p = this.project;
    const items = p.items();
    const picked = p.selectedItem()?.id ?? null;
    const rows = items.map((it) => {
      const h = p.clipOf(it);
      return { id: it.id, name: h ? `${h.playerName}, ${roundText(h)}` : 'Clip', badge: h?.badges[0] ?? '', length: fmtLength(itemLength(it)), transition: it.transitionIn };
    });
    const key = JSON.stringify([p.exporting, picked, rows]);
    if (this.movieQuiet) { this.movieKey = key; return; }
    if (key === this.movieKey) return;
    this.movieKey = key;

    const list = this.movieList;
    const keep = list.scrollTop;
    this.dragId = null;
    clearEl(list);
    let pickedRow: HTMLElement | null = null;
    rows.forEach((r, i) => {
      if (i > 0) {
        const sel = vgSelect<StitchTransition>(TRANSITION_ORDER.map((t) => [t, TRANSITION_LABEL[t]] as [StitchTransition, string]), r.transition,
          (v) => {
            // the select already shows the new value: leave the list as it is
            this.movieQuiet = true;
            try { p.setTransition(r.id, v); } finally { this.movieQuiet = false; }
          }, 'How this clip comes in after the one before it');
        sel.disabled = p.exporting;
        list.append(el('div.hl-trans', null, sel));
      }
      const row = el('div.vg-list-row.hl-stitch-row', { draggable: p.exporting ? null : 'true', title: 'Click to pick it and go there, drag to change the order' },
        el('span.hl-grip', null, String(i + 1)),
        el('span.et-name', null, r.name),
        r.badge ? el('span.et-badge', null, r.badge) : null,
        el('span.num.et-len', null, r.length));
      if (r.id === picked) { row.classList.add('is-selected'); pickedRow = row; }
      const x = el('button.vg-button.is-small.hl-x', { type: 'button', title: 'Take this clip off the movie' }, 'x');
      x.disabled = p.exporting;
      x.addEventListener('click', (ev) => { ev.stopPropagation(); p.removeItem(r.id); });
      row.append(x);
      row.addEventListener('click', () => {
        const it = p.item(r.id);
        if (!it) return;
        p.sel = { kind: 'item', id: it.id };
        p.seekItem(it.id, it.start);
        p.emit();
      });
      this.dragRow(row, r.id, i);
      list.append(row);
    });
    list.scrollTop = keep;
    // an item picked on the timeline comes into view in the list (the list only, not the column)
    const shown = pickedRow as HTMLElement | null;
    if (shown && picked !== this.shownPick && list.clientHeight > 0) {
      const top = shown.offsetTop, bottom = top + shown.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
    this.shownPick = picked;
  }

  /** Drag a row of the movie list onto another to put its item there. */
  private dragRow(row: HTMLElement, id: string, index: number): void {
    const p = this.project;
    const marks = ['is-drop', 'is-drop-after'];
    row.addEventListener('dragstart', (ev) => {
      this.dragId = id;
      if (ev.dataTransfer) {
        ev.dataTransfer.setData('text/x-et-item', id);
        ev.dataTransfer.effectAllowed = 'move';
      }
      row.classList.add('is-dragging');
    });
    row.addEventListener('dragend', () => { this.dragId = null; row.classList.remove('is-dragging'); });
    row.addEventListener('dragover', (ev) => {
      const from = this.dragId;
      if (!from || from === id || !ev.dataTransfer?.types.includes('text/x-et-item')) return;
      ev.preventDefault();
      // dragged down, the item lands under this row; dragged up, above it
      const down = p.items().findIndex((it) => it.id === from) < index;
      row.classList.add(down ? 'is-drop-after' : 'is-drop');
    });
    row.addEventListener('dragleave', () => row.classList.remove(...marks));
    row.addEventListener('drop', (ev) => {
      ev.preventDefault();
      row.classList.remove(...marks);
      const from = this.dragId;
      this.dragId = null;
      if (from && from !== id) p.moveItem(from, index);
    });
  }

  // ------------------------------------------------------------ the picked item

  private renderItem(): void {
    const p = this.project, tl = this.app.timeline;
    const item = p.selectedItem();
    const h = p.clipOf(item);
    if (!item || !tl) {
      if (this.itemKey === '') return;
      this.itemKey = '';
      clearEl(this.itemTop);
      clearEl(this.itemFoot);
      return;
    }
    const r = p.range;
    const hasRange = r.a !== null && r.b !== null && Math.abs(r.b - r.a) > 0.05;
    const kills = h ? h.kills.filter((k) => k.time >= item.start && k.time <= item.end).length : 0;
    const chosen = p.sel?.kind === 'effect' ? p.sel.id : p.sel?.kind === 'key' ? p.sel.effect : null;
    const key = JSON.stringify([
      item.id, item.start, item.end, h ? [h.id, h.playerName, roundText(h), h.badges] : null, kills, item.effects, chosen, hasRange, p.exporting,
    ]);
    if (key === this.itemKey) return;
    this.itemKey = key;

    const itemId = item.id;
    this.itemTitle.textContent = h ? `${h.playerName}, ${roundText(h)}` : 'Clip';
    const facts = [h?.badges.join(', ') ?? '', fmtLength(itemLength(item)), kills ? `${kills} kill${kills === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    const add = el('div.hl-row', null, ...EFFECT_ORDER.map((t) => vgButton(EFFECT_LABEL[t], () => { p.addEffect(t); },
      { small: true, disabled: p.exporting, title: `${EFFECT_TITLE[t]}. Adds it to ${hasRange ? 'the picked range' : 'the whole clip'}.` })));
    const scope = el('div.vg-label-dim.hl-note', null, hasRange
      ? 'New effects cover the picked range.'
      : 'New effects cover the whole clip. Drag on the timeline (or press I and O) to pick a range.');

    // an effect's span, counted from the start of the item (the part of it that shows);
    // + 0 turns -0 into 0
    const rel = (t: number) => `${(Math.round((Math.min(item.end, Math.max(item.start, t)) - item.start) * 10) / 10 + 0).toFixed(1)} s`;
    const name = (slot: number) => nameOfSlot(tl, slot, item.start);
    const old = this.itemTop.querySelector('.hl-effects');
    const keep = old ? old.scrollTop : 0;
    const list = el('div.vg-list.hl-effects.et-effects');
    if (!item.effects.length) list.append(el('div.vg-list-empty', null, 'No effects. The clip is raw.'));
    for (const e of item.effects) {
      const row = el('div.vg-list-row', { title: 'Click to pick it; drag it on the timeline to move or resize' },
        el('span.et-fx-type', null, EFFECT_LABEL[e.type]),
        el('span.et-fx-what', null, effectSummary(e, name)),
        el('span.num.et-fx-span', null, `${rel(e.start)} - ${rel(e.end)}`));
      if (e.id === chosen) row.classList.add('is-selected');
      const effectId = e.id;
      row.addEventListener('click', () => {
        const cur = p.item(itemId)?.effects.find((x) => x.id === effectId);
        if (!cur) return;
        p.sel = { kind: 'effect', item: itemId, id: effectId };
        p.seekItem(itemId, cur.start);
        p.emit();
      });
      list.append(row);
    }

    this.itemTop.replaceChildren(
      el('div.vg-label-dim.hl-note', null, facts),
      el('div.vg-label.hl-sub', null, 'Add effect'),
      add,
      scope,
      list,
    );
    list.scrollTop = keep;
    this.itemFoot.replaceChildren(vgButton('Remove from movie', () => { p.removeItem(itemId); },
      { disabled: p.exporting, title: 'Take this clip off the movie timeline' }));
  }

  // ------------------------------------------------------------ the picked effect's settings

  private renderSettings(): void {
    const p = this.project, tl = this.app.timeline;
    const pick = p.selectedEffect();
    const h = pick ? p.clipOf(pick.item) : null;
    const e = pick && h && tl ? pick.effect : null;
    const key = e && pick && h ? JSON.stringify([
      pick.item.id, pick.item.start, e, p.sel?.kind === 'key' ? p.sel.key : null, p.fly, h.slot, victimsOf(h),
    ]) : '';
    if (this.quiet && e === this.settingsOf) { this.settingsKey = key; return; }
    if (key === this.settingsKey && e === this.settingsOf) return;
    this.settingsKey = key;
    this.settingsOf = e;
    this.settings.hidden = !e;
    clearEl(this.settings);
    if (!e || !pick || !h) return;

    const item = pick.item;
    const body: HTMLElement[] = [];
    switch (e.type) {
      case 'xray': body.push(...this.xraySettings(e)); break;
      case 'fov': body.push(...this.keySettings(item, e)); break;
      case 'speed': body.push(...this.speedSettings(e)); break;
      case 'hud': body.push(...this.hudSettings(e)); break;
      case 'camera': body.push(...this.cameraSettings(item, h, e)); break;
    }
    const remove = vgButton('Remove effect', () => { p.removeEffect(item.id, e.id); },
      { small: true, title: 'Take this effect off the clip (Delete key on the timeline does the same)' });
    this.settings.append(
      el('div.vg-label-bright', null, `${EFFECT_LABEL[e.type]} settings`),
      ...body,
      el('div.hl-row.et-remove', null, remove));
  }

  /**
   * A control changed a value of its effect and already shows it: save, redraw the preview and the
   * rest of the panel, but leave the settings alone. `commit` closes the undo step (a select, a
   * tick box); a slider closes it when it is let go.
   */
  private edited(commit: boolean): void {
    this.quiet = true;
    try { this.project.changed(); } finally { this.quiet = false; }
    if (commit) this.project.commit();
  }

  /** A button changed the effect in a way the settings have to show: rebuild them too. */
  private changed(): void {
    this.project.changed();
    this.project.commit();
  }

  /** Label, slider and the value as text. */
  private slider(label: string, min: number, max: number, step: number, value: number, text: (v: number) => string, set: (v: number) => void): HTMLElement {
    const out = el('span.hl-val', null, text(value));
    const input = el('input.vg-slider', { type: 'range', min, max, step });
    input.value = String(value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      out.textContent = text(v);
      set(v);
      this.edited(false);
    });
    // let go: the whole drag is one undo step
    input.addEventListener('change', () => this.project.commit());
    return el('div.hl-field', null, el('label', null, label), input, out);
  }

  private field(label: string, ...controls: (Node | null)[]): HTMLElement {
    return el('div.hl-field', null, el('label', null, label), ...controls);
  }

  private xraySettings(e: EffectOf<'xray'>): HTMLElement[] {
    return [
      this.slider('Strength', 0.1, 1, 0.05, e.strength, (v) => `${Math.round(v * 100)}%`, (v) => { e.strength = v; }),
      this.field('Look', vgSelect<XrayLook>([['steady', 'Steady'], ['flash', 'Flash']], e.look, (v) => { e.look = v; this.edited(true); },
        'Steady: on for the whole range. Flash: pops in bright and fades out, to show how close it was.')),
    ];
  }

  /**
   * The keys of a camera path or a field of view effect: the list (a click picks a key and goes to
   * it), and for the picked key its field of view and a button to take it out.
   */
  private keySettings(item: MovieItem, e: KeyedEffect): HTMLElement[] {
    const p = this.project;
    const keys: (CameraKey | FovKey)[] = e.keys;
    const picked = p.sel?.kind === 'key' && p.sel.effect === e.id ? keys.find((k) => k.id === (p.sel as { key: string }).key) ?? null : null;
    const rel = (t: number) => `${(Math.round((t - item.start) * 100) / 100 + 0).toFixed(2)} s`;
    const list = el('div.vg-list.et-keys', null,
      el('div.vg-list-header', null, el('span.et-key-n', null, 'Key'), el('span.et-key-time', null, 'Time'), el('span.et-key-fov', null, 'Field of view')));
    const fovCells = new Map<string, HTMLElement>();
    keys.forEach((k, i) => {
      const fov = el('span.et-key-fov', null, fmtFov(k.fov));
      fovCells.set(k.id, fov);
      const row = el('div.vg-list-row', { title: 'Click to pick this key and go to it. Drag its diamond on the timeline to move it in time.' },
        el('span.et-key-n', null, String(i + 1)),
        el('span.et-key-time', null, rel(k.time)),
        fov);
      if (k === picked) row.classList.add('is-selected');
      row.addEventListener('click', () => p.selectKey(item.id, e.id, k.id));
      list.append(row);
    });
    const out: HTMLElement[] = [list];
    if (!picked) {
      out.push(el('div.vg-label-dim.hl-note', null, 'Pick a key to change it.'));
      return out;
    }
    const key = picked;
    const slider = el('input.vg-slider', { type: 'range', min: FOV_MIN, max: FOV_MAX, step: 1 });
    const number = el('input.vg-input.et-fov', { type: 'number', min: FOV_MIN, max: FOV_MAX, step: 1, title: `${FOV_MIN} to ${FOV_MAX}. ${FOV_NORMAL} is the game's normal view, less is zoomed in.` });
    slider.value = String(key.fov);
    number.value = fmtFov(key.fov);
    const set = (v: number, from: HTMLInputElement): void => {
      const fov = Math.round(Math.min(FOV_MAX, Math.max(FOV_MIN, v)) * 10) / 10;
      if (from !== slider) slider.value = String(fov);
      if (from !== number) number.value = fmtFov(fov);
      const cell = fovCells.get(key.id);
      if (cell) cell.textContent = fmtFov(fov);
      if (key.fov === fov) return;
      key.fov = fov;
      this.edited(false);
      // the fly camera shows what a camera key will look like
      if ('origin' in key) p.setFlyPose({ fov });
    };
    slider.addEventListener('input', () => set(Number(slider.value), slider));
    slider.addEventListener('change', () => p.commit());
    number.addEventListener('input', () => { if (number.value !== '' && Number.isFinite(Number(number.value))) set(Number(number.value), number); });
    number.addEventListener('change', () => { number.value = fmtFov(key.fov); p.commit(); });
    out.push(
      el('div.hl-field.et-fov-field', null, el('label', null, 'Field of view'), slider, number),
      el('div.hl-row.et-remove', null, vgButton('Remove key', () => { p.removeKey(item.id, e.id, key.id); },
        { small: true, title: 'Take this key out (Delete key does the same)' })));
    return out;
  }

  private speedSettings(e: EffectOf<'speed'>): HTMLElement[] {
    const opts = SPEEDS.map((s) => [String(s), `${fmtSpeed(s)}${s < 1 ? ' (slow)' : ' (fast)'}`] as [string, string]);
    if (!SPEEDS.includes(e.speed)) opts.push([String(e.speed), fmtSpeed(e.speed)]);
    return [
      this.field('Speed', vgSelect(opts, String(e.speed), (v) => { e.speed = Number(v); this.edited(true); })),
      this.slider('Ramp', 0, 1, 0.05, e.ramp, (v) => `${v.toFixed(2)} s`, (v) => { e.ramp = v; }),
    ];
  }

  private hudSettings(e: EffectOf<'hud'>): HTMLElement[] {
    const box = (label: string, k: 'hud' | 'killFeed' | 'crosshair', title: string) =>
      vgCheck(label, e[k], (v) => { e[k] = v; this.edited(true); }, title).label;
    return [
      el('div.vg-label-dim.hl-note', null, 'Ticked parts show during the range, the others are hidden.'),
      el('div.hl-row', null,
        box('HUD', 'hud', 'Health, armour, money, ammo and the round timer'),
        box('Kill feed', 'killFeed', 'Kill messages at the top right'),
        box('Crosshair', 'crosshair', 'Crosshair and the scope in first person')),
    ];
  }

  private cameraSettings(item: MovieItem, h: Highlight, e: EffectOf<'camera'>): HTMLElement[] {
    const tl = this.app.timeline!;
    const p = this.project;
    const victims = victimsOf(h);
    const modes: [CameraMode, string][] = [['pov', CAMERA_LABEL.pov], ['victim', CAMERA_LABEL.victim], ['path', CAMERA_LABEL.path]];
    const out: HTMLElement[] = [
      this.field('Camera', vgSelect<CameraMode>(modes, e.mode, (m) => {
        e.mode = m;
        if (m === 'victim') e.slot = victims[0] ?? e.slot;
        if (m === 'pov' && !e.slot) e.slot = h.slot;
        // a path starts as a still camera: where the fly camera is, else behind the player
        if (m === 'path' && !e.keys?.length) e.keys = [cameraKey(e.start, p.flyPose() ?? cameraBehind(tl, h.slot, e.start))];
        if (isKeyed(e)) fitKeys(e);
        if (p.sel?.kind === 'key') p.sel = { kind: 'effect', item: item.id, id: e.id };
        this.changed();
      })),
    ];
    const name = (s: number) => nameOfSlot(tl, s, e.start);
    if (e.mode === 'pov') {
      const players = tl.players.filter((pl) => pl.team === 'T' || pl.team === 'CT').map((pl) => [String(pl.slot), name(pl.slot)] as [string, string]);
      out.push(this.field('Player', vgSelect(players, String(e.slot), (v) => { e.slot = Number(v); this.edited(true); })));
    } else if (e.mode === 'victim') {
      if (victims.length) {
        out.push(this.field('Victim', vgSelect(victims.map((s) => [String(s), name(s)] as [string, string]), String(victims.includes(e.slot) ? e.slot : victims[0]),
          (v) => { e.slot = Number(v); this.edited(true); })));
      } else {
        out.push(el('div.vg-label-dim.hl-note', null, 'Nobody was killed in this clip; pick first person or a camera path.'));
      }
    } else if (isKeyed(e)) {
      out.push(...this.keySettings(item, e));
    }
    return out;
  }
}
