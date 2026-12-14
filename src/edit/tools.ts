// The right column of the Edit screen: the movie's clips in order (drag to reorder, the transition
// between each pair), the camera tools (the fly camera, a camera key, a field of view key or a
// focus key at the playhead, and the ready-made camera moves: orbit, follow from behind, push in
// on a kill, the victim's view) and the tools of the clip picked on the timeline: add effects, its
// speed line, the settings of the picked effect with its keys or of the picked speed point, take
// the clip off the movie.
import './tools.css';
import type { StudioApp } from '../app/app.ts';
import { FOV_MAX, FOV_MIN, FOV_NORMAL } from '../clips/campath.ts';
import { clearEl, el, fmtLength, vgButton, vgCheck, vgGroup, vgSelect } from '../clips/dom.ts';
import { clampFocusDistance, FOCUS_MAX, FOCUS_MIN } from '../clips/focus.ts';
import { BAKE_STEP, isMoveMode, MOVE_DEFAULTS, MOVE_LIMITS, moveSettings, type MoveMode } from '../clips/moves.ts';
import { SPEED_MAX, SPEED_MIN } from '../clips/speed.ts';
import {
  cameraBehind, cameraKey, EFFECT_LABEL, EFFECT_ORDER, EFFECT_TITLE, effectSummary, fitKeys, fmtFov, fmtSpeed, focusAimText, isKeyed, isMove,
  itemLength, MOVE_LABEL, MOVE_ORDER, MOVE_TITLE, nearestKill, roundText, victimsOf, type CameraMoveKind,
} from '../highlights/edit.ts';
import type { Project, SpeedEdit } from '../highlights/project.ts';
import { easeRoom, roundSpeed, setPointEase, setPointSpeed, speedSummary } from '../highlights/speedline.ts';
import {
  TRANSITION_LABEL, TRANSITION_ORDER,
  type CameraKey, type CameraMode, type EffectOf, type FovKey, type Highlight, type HighlightEffect, type KeyedEffect, type MovieItem,
  type SpeedLine, type SpeedPoint, type StitchTransition, type XrayLook,
} from '../highlights/types.ts';
import { nameOfSlot } from '../ui/players.ts';

const CAMERA_LABEL: Record<CameraMode, string> = {
  pov: 'First person', victim: 'Victim POV', path: 'Camera path', orbit: MOVE_LABEL.orbit, follow: MOVE_LABEL.follow,
};
const NO_KILL_TITLE = 'There is no kill in the clip under the playhead';
const TO_PATH_TITLE = `Make this move a camera path that flies the same way, with a key about every ${BAKE_STEP} seconds, to change it by hand`;
const START_ANGLE_TITLE = 'Where on the circle the camera starts: 0 is behind the player, 90 at their right, 180 in front, -90 at their left';
const FLY_TITLE = 'Look at the scene from a camera you fly (F): W A S D to move, Q and E down and up, Shift faster, drag the view to look around. '
  + 'The camera paths are drawn in the view; drag a key\'s square to move it. Play shows the movie as it will be exported. '
  + 'While the fly camera is on, the Q, W and S keys move it and do not trim or split.';
const CAMERA_KEY_TITLE = 'Put a camera key at the playhead with the fly camera\'s place, direction and field of view (C). '
  + 'On a key of the path it replaces that key. The first key makes a still camera, more keys make a path.';
const FOV_KEY_TITLE = 'Put a field of view key at the playhead for the first person view (V). Set its value in the key\'s settings.';
const FOCUS_KEY_TITLE = 'Put a focus key at the playhead (G). It is on what the focus is on there: pick another player or a distance in the key\'s settings, '
  + 'and the focus is pulled from the key before it. The first key makes the focus effect.';
const SHUTTER_TITLE = 'How long the shutter is open in each frame. 50% is the look of a film camera, 100% the most blur, 0% none.';
const FOCUS_STRENGTH_TITLE = 'How much things nearer and farther than the focus blur. 0% leaves everything sharp.';
const FOCUS_ON_TITLE = 'What is sharp: a player (the focus follows their head) or a fixed distance in front of the camera';
/** Motion blur and focus take many pictures per frame, so playback leaves them out. */
const PAUSED_NOTE = 'Shows while the movie is paused and in the exported video. Playback here leaves it out.';
const SPEED_POINT_TITLE = 'Put a point on the speed line at the playhead (R). It has the speed the line has there: '
  + 'drag it up or down on the timeline\'s speed lane, or set its speed here.';
const SLOW_TITLE = 'Slow motion: play the picked range at half the speed it has, easing in and out. Without a range the whole clip plays at half its speed.';
const RESET_SPEED_TITLE = 'Take every point off the speed line: the clip plays at normal speed again';
const KEEP_LENGTH_TITLE = 'Changing the speed line leaves the clip as long on screen as it is now: '
  + 'the points you are not changing all get faster or slower by one factor to make up for it, as far as 0.1x and 4x allow.';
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
  private focusKeyBtn: HTMLButtonElement;
  /** One button per ready-made camera move. */
  private moveBtns: Record<CameraMoveKind, HTMLButtonElement>;
  private itemGroup: HTMLElement;
  private itemTitle: HTMLElement;
  /** The picked item's facts, the add buttons and its effect list. */
  private itemTop: HTMLElement;
  /** The picked item's speed line: what it is, its buttons, "keep the clip's length". */
  private speedBox: HTMLElement;
  /** The settings of the picked effect or speed point. */
  private settings: HTMLElement;
  private itemFoot: HTMLElement;
  // what each part shows now, as JSON: a part is rebuilt only when this changes
  private headKey = '';
  private movieKey = '';
  private cameraKey = '';
  private itemKey = '';
  private speedKey = '';
  private settingsKey = '';
  /** The effect the settings were built for. Undo puts new objects in the project, and the
   *  controls must change the live one. */
  private settingsOf: HighlightEffect | null = null;
  /** The speed point the settings were built for, as "<item id>/<point id>" (its controls find
   *  the live point by id: every edit of a speed line puts a new line on the item). */
  private settingsPoint = '';
  /** The slider of a speed point that is being dragged: its steps are one edit of the line. */
  private speedEdit: SpeedEdit | null = null;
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
    this.focusKeyBtn = vgButton('Add focus key', () => { project.addFocusKey(); }, { small: true, title: FOCUS_KEY_TITLE });
    const moveBtn = (kind: CameraMoveKind) => vgButton(MOVE_LABEL[kind], () => { project.addMove(kind); }, { small: true, title: MOVE_TITLE[kind] });
    this.moveBtns = { orbit: moveBtn('orbit'), follow: moveBtn('follow'), push: moveBtn('push'), victim: moveBtn('victim') };
    this.cameraGroup = vgGroup('Camera',
      el('div.hl-row', null, this.flyBtn, this.cameraKeyBtn, this.fovKeyBtn, this.focusKeyBtn),
      el('div.vg-label.hl-sub', null, 'Camera moves'),
      el('div.hl-row', null, ...MOVE_ORDER.map((kind) => this.moveBtns[kind])));
    this.itemTitle = el('div.vg-group-title');
    this.itemTop = el('div');
    this.speedBox = el('div.et-speed');
    this.settings = el('div.vg-inset.hl-settings');
    this.settings.hidden = true;
    this.itemFoot = el('div.hl-row.et-foot');
    this.itemGroup = el('div.vg-group', null, this.itemTitle, this.itemTop, this.speedBox, this.settings, this.itemFoot);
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
    this.renderSpeed();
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

  // ------------------------------------------------------------ the camera: fly, keys at the playhead, moves

  private renderCamera(): void {
    const p = this.project;
    const playing = this.app.state.playing;
    // a victim's view needs a kill in the clip under the playhead
    const at = p.previewing() ? p.itemAt(p.outTime()) : null;
    const clip = at ? p.clipOf(at.item) : null;
    const hasKill = !!at && !!clip && !!nearestKill(clip, at.item, at.demo);
    const key = JSON.stringify([p.fly, p.exporting, !!p.previewing(), playing, hasKill]);
    if (key === this.cameraKey) return;
    this.cameraKey = key;
    const off = p.exporting || !p.previewing();
    for (const kind of MOVE_ORDER) this.moveBtns[kind].disabled = off || (kind === 'victim' && !hasKill);
    this.moveBtns.victim.title = hasKill || off ? MOVE_TITLE.victim : NO_KILL_TITLE;
    this.flyBtn.classList.toggle('is-active', p.fly);
    this.flyBtn.disabled = off;
    this.cameraKeyBtn.disabled = off || !p.fly || playing;
    this.cameraKeyBtn.title = p.fly ? CAMERA_KEY_TITLE : `Turn on the fly camera first (F). ${CAMERA_KEY_TITLE}`;
    this.fovKeyBtn.disabled = off || p.fly;
    this.focusKeyBtn.disabled = off;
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
    const length = p.itemOutLength(item).toFixed(1);
    const key = JSON.stringify([
      item.id, item.start, item.end, h ? [h.id, h.playerName, roundText(h), h.badges] : null, kills, item.effects, chosen, hasRange, p.exporting, length,
    ]);
    if (key === this.itemKey) return;
    this.itemKey = key;

    const itemId = item.id;
    this.itemTitle.textContent = h ? `${h.playerName}, ${roundText(h)}` : 'Clip';
    // a clip whose speed was changed: how long it is on screen, and how much of the demo that is
    const demoLength = fmtLength(itemLength(item)), shown = fmtLength(p.itemOutLength(item));
    const lengthText = shown === demoLength ? demoLength : `${shown} (${demoLength} of the demo)`;
    const facts = [h?.badges.join(', ') ?? '', lengthText, kills ? `${kills} kill${kills === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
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

  // ------------------------------------------------------------ the picked item's speed line

  private renderSpeed(): void {
    const p = this.project;
    const item = this.app.timeline ? p.selectedItem() : null;
    if (!item) {
      if (this.speedKey === '') return;
      this.speedKey = '';
      clearEl(this.speedBox);
      return;
    }
    const r = p.range;
    const hasRange = r.a !== null && r.b !== null && Math.abs(r.b - r.a) > 0.05;
    const line = item.speed;
    const points = line?.points ?? [];
    const note = p.speedNote && p.speedNote.item === item.id ? p.speedNote : null;
    const summary = speedSummary(line, fmtSpeed);
    const key = JSON.stringify([item.id, summary, points.length, !!line?.keepLength, hasRange, p.exporting, !!p.previewing(), note]);
    if (key === this.speedKey) return;
    this.speedKey = key;
    const itemId = item.id;
    const off = p.exporting;
    const keep = vgCheck('Keep the clip\'s length', !!line?.keepLength, (v) => p.setKeepLength(itemId, v), KEEP_LENGTH_TITLE);
    keep.input.disabled = off;
    const rows: (HTMLElement | null)[] = [
      el('div.vg-label.hl-sub', null, 'Speed'),
      el('div.vg-label-dim.hl-note', null, `${summary}.`),
      el('div.hl-row', null,
        vgButton('Add point', () => { p.addSpeedPoint(); }, { small: true, disabled: off || !p.previewing(), title: SPEED_POINT_TITLE }),
        vgButton(hasRange ? 'Slow the range' : 'Slow the clip', () => { p.slowDown(); }, { small: true, disabled: off, title: SLOW_TITLE }),
        vgButton('Reset', () => { p.resetSpeed(itemId); }, { small: true, disabled: off || !points.length, title: RESET_SPEED_TITLE })),
      el('div.hl-row', null, keep.label),
      note ? el('div.hl-note.et-speed-warn', null,
        `The length could not be kept: the clip is ${note.got.toFixed(2)} s now, it was ${note.wanted.toFixed(2)} s. `
        + 'The other points are at the 0.1x or 4x limit, or there is no other point to change.') : null,
    ];
    this.speedBox.replaceChildren(...rows.filter((x): x is HTMLElement => !!x));
  }

  // ------------------------------------------------------------ the picked effect's settings

  private renderSettings(): void {
    const p = this.project, tl = this.app.timeline;
    const speed = tl ? p.selectedSpeedPoint() : null;
    if (speed) { this.renderPointSettings(speed.item, speed.point); return; }
    const pick = p.selectedEffect();
    const h = pick ? p.clipOf(pick.item) : null;
    const e = pick && h && tl ? pick.effect : null;
    const key = e && pick && h ? JSON.stringify([
      pick.item.id, pick.item.start, e, p.sel?.kind === 'key' ? p.sel.key : null, p.fly, h.slot, victimsOf(h),
    ]) : '';
    if (this.quiet && e === this.settingsOf) { this.settingsKey = key; return; }
    if (key === this.settingsKey && e === this.settingsOf && !this.settingsPoint) return;
    this.settingsKey = key;
    this.settingsOf = e;
    this.settingsPoint = '';
    this.settings.hidden = !e;
    clearEl(this.settings);
    if (!e || !pick || !h) return;

    const item = pick.item;
    const body: HTMLElement[] = [];
    switch (e.type) {
      case 'xray': body.push(...this.xraySettings(e)); break;
      case 'fov': body.push(...this.keySettings(item, e)); break;
      case 'hud': body.push(...this.hudSettings(e)); break;
      case 'camera': body.push(...this.cameraSettings(item, h, e)); break;
      case 'blur': body.push(...this.blurSettings(e)); break;
      case 'focus': body.push(...this.focusSettings(item, h, e)); break;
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
  private keySettings(item: MovieItem, e: Exclude<KeyedEffect, EffectOf<'focus'>>): HTMLElement[] {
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

  /**
   * The settings of the picked speed point: its speed (a slider on the lane's scale and a number),
   * the length of its two handles, and a button to take it out.
   */
  private renderPointSettings(item: MovieItem, point: SpeedPoint): void {
    const p = this.project;
    const line = item.speed as SpeedLine;
    const rooms = [easeRoom(line, point.id, 'in'), easeRoom(line, point.id, 'out')];
    const ident = `${item.id}/${point.id}`;
    const key = JSON.stringify(['speed', item.id, item.start, point, line.points.length, line.points.indexOf(point), rooms, p.exporting]);
    if (this.quiet && ident === this.settingsPoint) { this.settingsKey = key; return; }
    if (key === this.settingsKey && ident === this.settingsPoint) return;
    this.settingsKey = key;
    this.settingsOf = null;
    this.settingsPoint = ident;
    this.speedEdit = null;
    this.settings.hidden = false;
    clearEl(this.settings);
    const itemId = item.id, id = point.id;

    /** One step of a control of this point; the steps of one drag are one edit of the line. */
    const step = (change: (line: SpeedLine) => boolean): void => {
      this.speedEdit ??= p.speedEditStart(itemId);
      if (!this.speedEdit) return;
      this.quiet = true;
      try { p.speedEditStep(this.speedEdit, (l) => (change(l) ? [id] : null)); } finally { this.quiet = false; }
    };
    const done = (): void => { this.speedEdit = null; p.commit(); };
    const live = (): SpeedPoint => p.item(itemId)?.speed?.points.find((x) => x.id === id) ?? point;

    // speed: the slider is on the lane's scale (half and double speed the same distance from normal)
    const span = Math.log(SPEED_MAX / SPEED_MIN);
    const toSlider = (s: number): number => Math.round((Math.log(s / SPEED_MIN) / span) * 1000);
    const slider = el('input.vg-slider', { type: 'range', min: 0, max: 1000, step: 1 });
    const number = el('input.vg-input.et-fov', { type: 'number', min: SPEED_MIN, max: SPEED_MAX, step: 0.05, title: `${SPEED_MIN} to ${SPEED_MAX}. 1 is normal speed, less is slow motion.` });
    slider.value = String(toSlider(point.speed));
    number.value = String(point.speed);
    const setSpeed = (v: number, from: HTMLInputElement): void => {
      const speed = roundSpeed(v);
      if (from !== slider) slider.value = String(toSlider(speed));
      if (from !== number) number.value = String(speed);
      step((l) => setPointSpeed(l, id, speed));
    };
    slider.addEventListener('input', () => setSpeed(SPEED_MIN * Math.exp((Number(slider.value) / 1000) * span), slider));
    slider.addEventListener('change', done);
    number.addEventListener('input', () => { if (number.value !== '' && Number(number.value) > 0) setSpeed(Number(number.value), number); });
    number.addEventListener('change', () => { number.value = String(live().speed); done(); });

    /** A handle: how long the ease is on that side, as far as the neighbour. */
    const ease = (label: string, side: 'in' | 'out', room: number, title: string): HTMLElement => {
      const value = Math.min(room, side === 'in' ? point.easeIn : point.easeOut);
      const out = el('span.hl-val', null, `${value.toFixed(2)} s`);
      const input = el('input.vg-slider', { type: 'range', min: 0, max: Math.max(0.01, Math.round(room * 100) / 100), step: 0.01, title });
      input.value = String(value);
      input.disabled = !(room > 0);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        out.textContent = `${v.toFixed(2)} s`;
        step((l) => setPointEase(l, id, side, v));
      });
      input.addEventListener('change', done);
      return el('div.hl-field', null, el('label', null, label), input, out);
    };

    const n = line.points.indexOf(point) + 1;
    const at = `${(Math.round((point.time - item.start) * 100) / 100 + 0).toFixed(2)} s`;
    this.settings.append(
      el('div.vg-label-bright', null, `Speed point ${n} of ${line.points.length}`),
      el('div.vg-label-dim.hl-note', null, `At ${at} of the clip. Drag it on the timeline's speed lane to move it.`),
      el('div.hl-field.et-fov-field', null, el('label', null, 'Speed'), slider, number),
      ease('Ease in', 'in', rooms[0], 'How long the speed eases into this point, coming from the point before it. 0 is a straight ramp.'),
      ease('Ease out', 'out', rooms[1], 'How long the speed eases out of this point, on the way to the point after it. 0 is a straight ramp.'),
      el('div.hl-row.et-remove', null, vgButton('Remove point', () => { p.removeSpeedPoint(itemId, id); },
        { small: true, title: 'Take this point off the speed line (Delete key does the same)' })));
  }

  private blurSettings(e: EffectOf<'blur'>): HTMLElement[] {
    const amount = this.slider('Amount', 0, 1, 0.05, e.shutter, (v) => `${Math.round(v * 100)}%`, (v) => { e.shutter = v; });
    amount.title = SHUTTER_TITLE;
    return [amount, el('div.vg-label-dim.hl-note', null, PAUSED_NOTE)];
  }

  /**
   * The keys of a focus effect: the list (a click picks a key and goes to it), and for the picked
   * key what it is on (a player or a distance), its strength and a button to take it out. The one
   * key of an effect that has no other needs no picking.
   */
  private focusSettings(item: MovieItem, h: Highlight, e: EffectOf<'focus'>): HTMLElement[] {
    const tl = this.app.timeline!;
    const p = this.project;
    const keys = e.keys;
    const sel = p.sel?.kind === 'key' && p.sel.effect === e.id ? p.sel.key : null;
    const picked = keys.find((k) => k.id === sel) ?? (keys.length === 1 ? keys[0] : null);
    const rel = (t: number) => `${(Math.round((t - item.start) * 100) / 100 + 0).toFixed(2)} s`;
    const name = (slot: number) => nameOfSlot(tl, slot, e.start);
    const percent = (v: number) => `${Math.round(v * 100)}%`;
    const list = el('div.vg-list.et-keys', null,
      el('div.vg-list-header', null, el('span.et-key-n', null, 'Key'), el('span.et-key-time', null, 'Time'),
        el('span.et-key-fov', null, 'Focus'), el('span.et-key-str', null, 'Strength')));
    const onCells = new Map<string, HTMLElement>(), strengthCells = new Map<string, HTMLElement>();
    keys.forEach((k, i) => {
      const on = el('span.et-key-fov', null, focusAimText(k, name));
      const strength = el('span.et-key-str', null, percent(k.strength));
      onCells.set(k.id, on);
      strengthCells.set(k.id, strength);
      const row = el('div.vg-list-row', { title: 'Click to pick this key and go to it. Drag its diamond on the timeline to move it in time.' },
        el('span.et-key-n', null, String(i + 1)), el('span.et-key-time', null, rel(k.time)), on, strength);
      if (k === picked) row.classList.add('is-selected');
      row.addEventListener('click', () => p.selectKey(item.id, e.id, k.id));
      list.append(row);
    });
    const out: HTMLElement[] = [list];
    if (!picked) {
      out.push(el('div.vg-label-dim.hl-note', null, 'Pick a key to change it.'), el('div.vg-label-dim.hl-note', null, PAUSED_NOTE));
      return out;
    }
    const key = picked;

    // what it is on: the players killed in the clip first, then the clip's player, then the rest
    const playing = tl.players.filter((pl) => pl.team === 'T' || pl.team === 'CT').map((pl) => pl.slot);
    const slots = [...new Set([...victimsOf(h), h.slot, ...playing, ...(key.slot > 0 ? [key.slot] : [])])];
    const options: [string, string][] = [['0', 'A distance'], ...slots.map((s) => [String(s), name(s)] as [string, string])];
    const target = vgSelect(options, String(key.slot > 0 ? key.slot : 0), (v) => {
      const slot = Number(v);
      // from a player to a distance: start where that player is
      const there = slot === 0 ? p.focusDistanceOf(item.id, key.slot, key.time) : null;
      if (there !== null) key.distance = Math.round(clampFocusDistance(there));
      key.slot = slot;
      this.changed();
    }, FOCUS_ON_TITLE);
    out.push(this.field('Focus on', target));

    if (key.slot > 0) {
      const d = p.focusDistanceOf(item.id, key.slot, key.time);
      if (d !== null) out.push(el('div.vg-label-dim.hl-note', null, `${name(key.slot)} is ${Math.round(d)} units from the camera at this key.`));
    } else {
      // the slider is even in the factor: near distances need the finer steps
      const span = Math.log(FOCUS_MAX / FOCUS_MIN);
      const toSlider = (d: number): number => Math.round((Math.log(d / FOCUS_MIN) / span) * 1000);
      const slider = el('input.vg-slider', { type: 'range', min: 0, max: 1000, step: 1 });
      const number = el('input.vg-input.et-fov', { type: 'number', min: FOCUS_MIN, max: FOCUS_MAX, step: 10, title: `${FOCUS_MIN} to ${FOCUS_MAX} units in front of the camera. A player is 72 units tall.` });
      slider.value = String(toSlider(key.distance));
      number.value = String(key.distance);
      const set = (v: number, from: HTMLInputElement): void => {
        const d = Math.round(clampFocusDistance(v));
        if (from !== slider) slider.value = String(toSlider(d));
        if (from !== number) number.value = String(d);
        const cell = onCells.get(key.id);
        if (cell) cell.textContent = focusAimText({ slot: 0, distance: d }, name);
        if (key.distance === d) return;
        key.distance = d;
        this.edited(false);
      };
      slider.addEventListener('input', () => set(FOCUS_MIN * Math.exp((Number(slider.value) / 1000) * span), slider));
      slider.addEventListener('change', () => p.commit());
      number.addEventListener('input', () => { if (number.value !== '' && Number(number.value) > 0) set(Number(number.value), number); });
      number.addEventListener('change', () => { number.value = String(key.distance); p.commit(); });
      out.push(el('div.hl-field.et-fov-field', null, el('label', null, 'Distance'), slider, number));
    }

    const strength = this.slider('Strength', 0, 1, 0.05, key.strength, percent, (v) => {
      key.strength = v;
      const cell = strengthCells.get(key.id);
      if (cell) cell.textContent = percent(v);
    });
    strength.title = FOCUS_STRENGTH_TITLE;
    out.push(strength, el('div.vg-label-dim.hl-note', null, PAUSED_NOTE));
    if (keys.length > 1) {
      out.push(el('div.hl-row.et-remove', null, vgButton('Remove key', () => { p.removeKey(item.id, e.id, key.id); },
        { small: true, title: 'Take this key out (Delete key does the same)' })));
    }
    return out;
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
    const modes = (['pov', 'victim', 'path', 'orbit', 'follow'] as CameraMode[]).map((m) => [m, CAMERA_LABEL[m]] as [CameraMode, string]);
    const out: HTMLElement[] = [
      this.field('Camera', vgSelect<CameraMode>(modes, e.mode, (m) => {
        // an orbit or a follow camera that has no keys yet becomes the path it flies
        if (m === 'path' && isMove(e) && !e.keys?.length && p.moveToPath(item.id, e.id)) return;
        e.mode = m;
        if (m === 'victim') e.slot = victims[0] ?? e.slot;
        if (m === 'pov' && !e.slot) e.slot = h.slot;
        // a move starts with its own settings and keeps the ones it has (orbit to follow and back)
        if (isMoveMode(m)) {
          const d = MOVE_DEFAULTS[m];
          e.move = m === 'orbit' ? { ...d, ...e.move } : { distance: d.distance, height: d.height, ...e.move };
          if (!e.slot) e.slot = h.slot;
        }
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
    } else if (isMove(e)) {
      out.push(...this.moveSettings(item, h, e));
    }
    return out;
  }

  /**
   * The settings of an orbit or a follow camera: the player it is on (the clip's player or one of
   * the players killed in it), how far away and how high it is, for an orbit how far it turns, from
   * where and which way round, and the button that makes a camera path of it.
   */
  private moveSettings(item: MovieItem, h: Highlight, e: EffectOf<'camera'> & { mode: MoveMode }): HTMLElement[] {
    const tl = this.app.timeline!;
    const p = this.project;
    const L = MOVE_LIMITS;
    const now = moveSettings(e.mode, e.move);
    const set = (change: (m: NonNullable<typeof e.move>) => void): void => { change(e.move ??= {}); };
    const slots = [h.slot, ...victimsOf(h).filter((s) => s !== h.slot)];
    if (!slots.includes(e.slot)) slots.push(e.slot);
    const units = (v: number): string => String(Math.round(v));
    const degrees = (v: number): string => `${Math.round(v)}\u00b0`;
    const out: HTMLElement[] = [
      this.field('Player', vgSelect(slots.map((s) => [String(s), nameOfSlot(tl, s, e.start)] as [string, string]), String(e.slot),
        (v) => { e.slot = Number(v); this.edited(true); }, 'The player the camera is on: the clip\'s player or a player killed in the clip')),
      this.slider('Distance', L.distance.min, L.distance.max, 2, Math.round(now.distance), units, (v) => set((m) => { m.distance = v; })),
      this.slider('Height', L.height.min, L.height.max, 2, Math.round(now.height), units, (v) => set((m) => { m.height = v; })),
    ];
    if (e.mode === 'orbit') {
      // the turn is saved with its direction as its sign: positive is counter-clockwise
      let clockwise = now.turn < 0;
      let size = Math.max(5, Math.round(Math.abs(now.turn)));
      const turn = (): void => set((m) => { m.turn = clockwise ? -size : size; });
      const startsAt = this.slider('Starts at', -180, 180, 5, Math.round(now.startAngle), degrees, (v) => set((m) => { m.startAngle = v; }));
      startsAt.title = START_ANGLE_TITLE;
      out.push(
        this.slider('Degrees', 5, L.turn, 5, size, degrees, (v) => { size = v; turn(); }),
        startsAt,
        this.field('Direction', vgSelect<'ccw' | 'cw'>([['ccw', 'Counter-clockwise'], ['cw', 'Clockwise']], clockwise ? 'cw' : 'ccw',
          (v) => { clockwise = v === 'cw'; turn(); this.edited(true); }, 'Which way round the camera goes, seen from above')));
    }
    out.push(el('div.hl-row.et-remove', null, vgButton('Turn into a camera path', () => { p.moveToPath(item.id, e.id); },
      { small: true, title: TO_PATH_TITLE })));
    return out;
  }
}
