// Loading dialog laid out like the game's LoadingDialog.res: dull info label, segmented
// progress bar with Cancel beside it, and a second label for the step.
import { h, setText } from './dom.ts';
import { button, Dialog, ProgressBar } from './widgets.ts';

export class LoadingDialog {
  private dlg: Dialog;
  private info: HTMLElement;
  private step: HTMLElement;
  private bar: ProgressBar;
  private cancelBtn: HTMLButtonElement;
  private warnings: HTMLElement;
  private onCancel: () => void;
  private done = false;
  private locked = false;

  constructor(title: string, onCancel: () => void) {
    this.onCancel = onCancel;
    this.dlg = new Dialog(title, { width: 420, onClose: () => this.cancel() });
    this.info = h('div.vg-label-dim.loading-info', null, 'Starting...');
    this.bar = new ProgressBar();
    this.cancelBtn = button('Cancel', () => this.cancel(), { cls: 'dlg-btn' });
    this.step = h('div.vg-label-dim.loading-step');
    this.warnings = h('div.loading-warnings');
    this.dlg.buttons.remove();
    this.dlg.body.append(
      this.info,
      h('div.loading-row', null, this.bar.el, this.cancelBtn),
      this.step,
      this.warnings,
    );
  }

  open(): void { this.dlg.open(); }

  /** One line of progress: text, fraction 0..1 (or null = unknown), step number. */
  set(text: string, fraction: number | null, step: number, steps: number): void {
    setText(this.info, fraction === null ? text : `${text} ${Math.floor(fraction * 100)}%`);
    this.bar.set(fraction ?? 0);
    setText(this.step, `Step ${step} of ${steps}`);
  }

  /** Something optional failed (map, sound): keep going, but say it. */
  warn(text: string): void {
    this.warnings.append(h('div', null, text));
  }

  /** From here on the load cannot be stopped: Cancel, the close box and Escape do nothing. */
  lockCancel(): void {
    this.locked = true;
    this.cancelBtn.disabled = true;
    this.dlg.setClosable(false);
  }

  /** A fatal error: show it and turn Cancel into Close. */
  fail(text: string): void {
    this.done = true;
    this.cancelBtn.disabled = false;
    this.dlg.setClosable(true);
    setText(this.info, text);
    this.info.className = 'vg-label loading-info is-error';
    this.bar.set(0);
    this.cancelBtn.textContent = 'Close';
    this.cancelBtn.classList.add('is-default');
    this.cancelBtn.focus();
  }

  close(): void {
    this.done = true;
    this.dlg.close();
  }

  private cancel(): void {
    if (this.done) { this.dlg.close(); return; }
    if (this.locked) return;
    this.done = true;
    this.dlg.close();
    this.onCancel();
  }
}
