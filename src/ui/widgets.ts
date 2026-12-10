// VGUI-style widgets: dialogs (Frame), message box, list panel, tabs, progress bar, check boxes.
import { h, clear, toggleClass } from './dom.ts';

// ------------------------------------------------------------------ buttons and checks

export function button(text: string | Node | (string | Node)[], onClick: (ev: MouseEvent) => void, opts: { title?: string; cls?: string; isDefault?: boolean } = {}): HTMLButtonElement {
  const b = h('button.vg-button', { type: 'button', title: opts.title });
  if (opts.cls) b.className += ' ' + opts.cls;
  if (opts.isDefault) b.classList.add('is-default');
  for (const part of Array.isArray(text) ? text : [text]) b.append(part);
  b.addEventListener('click', (ev) => onClick(ev));
  return b;
}

export interface CheckBox { el: HTMLLabelElement; input: HTMLInputElement; get checked(): boolean; set checked(v: boolean) }

export function checkBox(label: string, checked: boolean, onChange: (v: boolean) => void, title?: string): CheckBox {
  const input = h('input', { type: 'checkbox' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const el = h('label.vg-check', { title }, input, h('span', null, label));
  return {
    el, input,
    get checked() { return input.checked; },
    set checked(v: boolean) { input.checked = v; },
  };
}

/** A row of toggle buttons where one is active (speed, camera mode, aspect). */
export class ToggleGroup<T extends string | number> {
  readonly el: HTMLElement;
  private buttons = new Map<T, HTMLButtonElement>();
  private value: T;
  constructor(items: { value: T; label: string | Node; title?: string }[], value: T, onPick: (v: T) => void, cls = '') {
    this.value = value;
    this.el = h('span.vg-button-group');
    for (const it of items) {
      const b = button(it.label, () => onPick(it.value), { title: it.title, cls: 'is-small ' + cls });
      this.buttons.set(it.value, b);
      this.el.append(b);
    }
    this.set(value);
  }
  set(v: T): void {
    this.value = v;
    for (const [k, b] of this.buttons) toggleClass(b, 'is-active', k === v);
  }
  get(): T { return this.value; }
  setEnabled(on: boolean): void { for (const b of this.buttons.values()) b.disabled = !on; }
}

// ------------------------------------------------------------------ dialogs (vgui Frame)

let topZ = 100;

export interface DialogOptions {
  width: number;
  height?: number;
  closable?: boolean;
  /** Called when the user closes the dialog (close box or Escape). */
  onClose?: () => void;
}

export class Dialog {
  readonly layer: HTMLElement;
  readonly frame: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly body: HTMLElement;
  readonly buttons: HTMLElement;
  private opts: DialogOptions;
  private closeBox: HTMLButtonElement | null = null;
  private onKey = (ev: KeyboardEvent) => {
    // Escape closes only the topmost dialog (a message box over the Open Demo dialog, for example)
    if (ev.key !== 'Escape' || ev.defaultPrevented || !this.isTop()) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (this.opts.closable !== false) this.close(true);
  };
  private onResize = () => this.clampIntoView();
  isOpen = false;

  constructor(title: string, opts: DialogOptions) {
    this.opts = opts;
    this.titleEl = h('div.vg-frame-title', null, title);
    if (opts.closable !== false) {
      const close = h('button.vg-frame-close', { type: 'button', title: 'Close' });
      close.addEventListener('click', () => this.close(true));
      this.titleEl.append(close);
      this.closeBox = close;
    }
    this.body = h('div.vg-frame-body');
    this.buttons = h('div.vg-frame-buttons');
    this.frame = h('div.vg-frame', { style: `width:${opts.width}px;${opts.height ? `height:${opts.height}px;` : ''}` }, this.titleEl, this.body);
    this.body.append(this.buttons);
    this.layer = h('div.vg-modal-layer', null, this.frame);
    this.makeDraggable();
  }

  setTitle(t: string): void { this.titleEl.firstChild!.textContent = t; }

  /** Turn the close box and Escape off or back on (a dialog made with closable: false has no close box). */
  setClosable(on: boolean): void {
    this.opts = { ...this.opts, closable: on };
    if (this.closeBox) this.closeBox.hidden = !on;
  }

  open(): this {
    if (this.isOpen) return this;
    this.isOpen = true;
    this.layer.style.zIndex = String(++topZ);
    document.body.append(this.layer);
    // centre (slightly above the middle, like the game's dialogs)
    const r = this.frame.getBoundingClientRect();
    this.frame.style.left = `${Math.max(0, Math.round((innerWidth - r.width) / 2))}px`;
    this.frame.style.top = `${Math.max(0, Math.round((innerHeight - r.height) / 2.4))}px`;
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('resize', this.onResize);
    const def = this.frame.querySelector<HTMLElement>('.is-default, input, select');
    def?.focus();
    return this;
  }

  close(byUser = false): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.layer.remove();
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('resize', this.onResize);
    if (byUser) this.opts.onClose?.();
  }

  private isTop(): boolean {
    let top: HTMLElement | null = null;
    for (const el of document.querySelectorAll<HTMLElement>('.vg-modal-layer')) {
      if (!top || Number(el.style.zIndex) >= Number(top.style.zIndex)) top = el;
    }
    return top === this.layer;
  }

  private clampIntoView(): void {
    const r = this.frame.getBoundingClientRect();
    const x = Math.min(Math.max(0, r.left), Math.max(0, innerWidth - r.width));
    const y = Math.min(Math.max(0, r.top), Math.max(0, innerHeight - r.height));
    this.frame.style.left = `${x}px`;
    this.frame.style.top = `${y}px`;
  }

  private makeDraggable(): void {
    this.titleEl.addEventListener('pointerdown', (ev) => {
      if ((ev.target as HTMLElement).closest('button')) return;
      const r = this.frame.getBoundingClientRect();
      const dx = ev.clientX - r.left, dy = ev.clientY - r.top;
      this.titleEl.setPointerCapture(ev.pointerId);
      const move = (e: PointerEvent) => {
        this.frame.style.left = `${Math.min(Math.max(0, e.clientX - dx), innerWidth - 40)}px`;
        this.frame.style.top = `${Math.min(Math.max(0, e.clientY - dy), innerHeight - 26)}px`;
      };
      const up = () => {
        this.titleEl.removeEventListener('pointermove', move);
        this.titleEl.removeEventListener('pointerup', up);
      };
      this.titleEl.addEventListener('pointermove', move);
      this.titleEl.addEventListener('pointerup', up);
    });
  }
}

/** A message box with buttons; resolves with the index of the button pressed (-1 = closed). */
export function messageBox(title: string, text: string | Node, buttons: string[] = ['OK'], width = 400): Promise<number> {
  return new Promise((resolve) => {
    const d = new Dialog(title, { width, onClose: () => resolve(-1) });
    const msg = h('div.vg-label', { style: 'white-space:pre-wrap;user-select:text;-webkit-user-select:text;line-height:17px;padding:6px 0 2px;max-height:60vh;overflow:auto' });
    msg.append(text);
    d.body.insertBefore(msg, d.buttons);
    buttons.forEach((label, i) => {
      d.buttons.append(button(label, () => { d.close(); resolve(i); }, { isDefault: i === 0, cls: 'dlg-btn' }));
    });
    d.open();
  });
}

// ------------------------------------------------------------------ progress bar

/** Segmented progress bar as drawn by vgui2 ProgressBar (6 px segments, 2 px gaps). */
export class ProgressBar {
  readonly el: HTMLElement;
  private bar: HTMLElement;
  private value = -1;
  constructor(cls = '') {
    this.bar = h('div.vg-progress-bar', { style: 'width:0' });
    this.el = h('div.vg-progress', { class: cls || null }, this.bar);
  }
  set(fraction: number): void {
    const f = Math.max(0, Math.min(1, fraction || 0));
    if (Math.abs(f - this.value) < 0.001) return;
    this.value = f;
    const inner = this.el.clientWidth - 6;
    if (inner > 0) {
      const segs = Math.floor((inner + 2) / 8);
      this.bar.style.width = `${Math.round(segs * f) * 8}px`;
    } else {
      this.bar.style.width = `${f * 100}%`;
    }
  }
}

// ------------------------------------------------------------------ property sheet

export class Tabs {
  readonly el: HTMLElement;
  readonly strip: HTMLElement;
  private tabs: { button: HTMLButtonElement; panel: HTMLElement; onShow?: () => void }[] = [];
  active = 0;
  constructor(cls = '') {
    this.strip = h('div.vg-tabs');
    this.el = h('div', { class: cls || null }, this.strip);
  }
  add(title: string, panel: HTMLElement, onShow?: () => void): number {
    const idx = this.tabs.length;
    const button = h('button.vg-tab', { type: 'button' }, title);
    button.addEventListener('click', () => this.show(idx));
    panel.classList.add('vg-tabpanel');
    this.strip.append(button);
    this.el.append(panel);
    this.tabs.push({ button, panel, onShow });
    this.show(this.active === idx ? idx : this.active);
    return idx;
  }
  show(idx: number): void {
    this.active = idx;
    this.tabs.forEach((t, i) => {
      toggleClass(t.button, 'is-active', i === idx);
      t.panel.hidden = i !== idx;
    });
    this.tabs[idx]?.onShow?.();
  }
}

// ------------------------------------------------------------------ list panel

export interface Column<T> {
  key: string;
  title: string;
  /** Fixed width in px; omit for a flexible column. */
  width?: number;
  align?: 'left' | 'right' | 'center';
  value: (row: T) => string | Node;
  /** Sort key; omit to make the column not sortable. */
  sort?: (row: T) => string | number;
  title_?: (row: T) => string;
  cls?: (row: T) => string;
}

export interface ListOptions<T> {
  onSelect?: (row: T | null) => void;
  onActivate?: (row: T) => void;
  rowClass?: (row: T) => string;
  rowTitle?: (row: T) => string;
  emptyText?: string;
  sortKey?: string;
  sortAsc?: boolean;
}

/** vgui2 ListPanel: raised column headers (click to sort), sunken ListBG body, SelectionBG rows. */
export class ListView<T> {
  readonly el: HTMLElement;
  private header: HTMLElement;
  private body: HTMLElement;
  private rows: T[] = [];
  private rowEls: HTMLElement[] = [];
  private cols: Column<T>[];
  private opts: ListOptions<T>;
  private sortKey: string | null;
  private sortAsc: boolean;
  selected: T | null = null;

  constructor(cols: Column<T>[], opts: ListOptions<T> = {}) {
    this.cols = cols;
    this.opts = opts;
    this.sortKey = opts.sortKey ?? null;
    this.sortAsc = opts.sortAsc ?? true;
    this.header = h('div.vg-list-header');
    this.body = h('div');
    this.el = h('div.vg-list', { tabIndex: 0 }, this.header, this.body);
    for (const c of cols) {
      const cell = h('div', { class: c.sort ? 'is-sortable' : null }, c.title);
      this.styleCell(cell, c);
      if (c.sort) cell.addEventListener('click', () => this.sortBy(c.key, this.sortKey === c.key ? !this.sortAsc : c.align !== 'right'));
      this.header.append(cell);
    }
    this.el.addEventListener('keydown', (ev) => this.onKey(ev));
    this.updateHeader();
  }

  private styleCell(cell: HTMLElement, c: Column<T>): void {
    if (c.width) { cell.style.flex = 'none'; cell.style.width = `${c.width}px`; }
    if (c.align) cell.style.textAlign = c.align;
  }

  private updateHeader(): void {
    this.cols.forEach((c, i) => {
      const cell = this.header.children[i] as HTMLElement;
      toggleClass(cell, 'is-sorted', this.sortKey === c.key);
      toggleClass(cell, 'is-asc', this.sortKey === c.key && this.sortAsc);
    });
  }

  sortBy(key: string, asc: boolean): void {
    this.sortKey = key;
    this.sortAsc = asc;
    this.updateHeader();
    this.render();
  }

  setRows(rows: T[], keepSelection?: (a: T, b: T) => boolean): void {
    const prev = this.selected;
    this.rows = rows.slice();
    this.selected = null;
    if (prev && keepSelection) this.selected = this.rows.find((r) => keepSelection(r, prev)) ?? null;
    this.render();
  }

  getRows(): readonly T[] { return this.rows; }

  private sorted(): T[] {
    const col = this.cols.find((c) => c.key === this.sortKey);
    if (!col?.sort) return this.rows;
    const f = col.sort, dir = this.sortAsc ? 1 : -1;
    return this.rows.slice().sort((a, b) => {
      const x = f(a), y = f(b);
      return (x < y ? -1 : x > y ? 1 : 0) * dir;
    });
  }

  render(): void {
    clear(this.body);
    this.rowEls = [];
    const list = this.sorted();
    this.rows = list;
    if (!list.length && this.opts.emptyText) {
      this.body.append(h('div.vg-list-empty', null, this.opts.emptyText));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const row of list) {
      const r = h('div.vg-list-row', { title: this.opts.rowTitle?.(row) });
      const extra = this.opts.rowClass?.(row);
      if (extra) r.className += ' ' + extra;
      for (const c of this.cols) {
        const cell = h('div', { title: c.title_?.(row), class: c.cls?.(row) || null });
        cell.append(c.value(row));
        this.styleCell(cell, c);
        r.append(cell);
      }
      r.addEventListener('mousedown', () => this.select(row));
      r.addEventListener('dblclick', () => this.opts.onActivate?.(row));
      if (row === this.selected) r.classList.add('is-selected');
      this.rowEls.push(r);
      frag.append(r);
    }
    this.body.append(frag);
  }

  select(row: T | null, scroll = false): void {
    this.selected = row;
    const idx = row ? this.rows.indexOf(row) : -1;
    this.rowEls.forEach((el, i) => toggleClass(el, 'is-selected', i === idx));
    if (scroll && idx >= 0) this.rowEls[idx].scrollIntoView({ block: 'nearest' });
    this.opts.onSelect?.(row);
  }

  /** Redraw one row's cells in place (e.g. a download percentage), keeping order and selection. */
  refreshRow(row: T): void {
    const el = this.rowEls[this.rows.indexOf(row)];
    if (!el) return;
    this.cols.forEach((c, i) => {
      const cell = el.children[i] as HTMLElement | undefined;
      if (!cell) return;
      cell.replaceChildren(c.value(row));
      const t = c.title_?.(row);
      if (t) cell.title = t; else cell.removeAttribute('title');
    });
  }

  /** Mark a row without firing onSelect (e.g. follow the playback position). */
  highlight(pred: (row: T) => boolean, scroll = true): void {
    let hit = -1;
    this.rows.forEach((r, i) => { if (hit < 0 && pred(r)) hit = i; });
    this.rowEls.forEach((el, i) => toggleClass(el, 'is-selected', i === hit));
    this.selected = hit >= 0 ? this.rows[hit] : null;
    if (scroll && hit >= 0) {
      const el = this.rowEls[hit], box = this.el;
      const top = el.offsetTop - this.header.offsetHeight, bottom = el.offsetTop + el.offsetHeight;
      if (top < box.scrollTop || bottom > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, top - box.clientHeight / 2);
    }
  }

  private onKey(ev: KeyboardEvent): void {
    if (!this.rows.length) return;
    const idx = this.selected ? this.rows.indexOf(this.selected) : -1;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      const next = Math.max(0, Math.min(this.rows.length - 1, idx + (ev.key === 'ArrowDown' ? 1 : -1)));
      this.select(this.rows[next], true);
    } else if (ev.key === 'Enter' && this.selected) {
      ev.preventDefault();
      ev.stopPropagation();
      this.opts.onActivate?.(this.selected);
    }
  }
}
