// Keyboard shortcuts (docs/DESIGN.md): Space play/pause on every screen; on the Clips screen also
// Left/Right 5 s, Shift+Left/Right kill, PgUp/PgDn round, X x-ray, H HUD, F free camera, C chase
// camera, 1-0 watch player, Tab scoreboard (the same on the Trainer screen). The Edit screen's
// keys are in src/edit/timeline.ts.
import type { StudioApp } from './app.ts';
import type { CameraControl } from './cameracontrol.ts';
import { isTyping } from './cameracontrol.ts';
import { nextKill, nextRound, prevKill, prevRound, skipSeconds } from './nav.ts';

export function installKeys(app: StudioApp, cams: CameraControl, playerOrder: () => number[]): void {
  window.addEventListener('keydown', (ev) => {
    if (isTyping(ev) || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    // a dialog is open: leave the keys to it
    if (document.querySelector('.vg-modal-layer')) return;
    const k = ev.key;
    let handled = true;
    // the Edit and Export screens play the movie: only Space is shared. The Trainer shows the demo
    // and keeps these keys (its own N and Shift+N are in src/ui/trainer.ts).
    if (app.state.screen !== 'clips' && app.state.screen !== 'trainer' && k !== ' ') return;
    switch (k) {
      case ' ':
        app.togglePlay();
        break;
      case 'ArrowLeft':
        if (ev.shiftKey) prevKill(app); else skipSeconds(app, -5);
        break;
      case 'ArrowRight':
        if (ev.shiftKey) nextKill(app); else skipSeconds(app, 5);
        break;
      case 'PageUp':
        prevRound(app);
        break;
      case 'PageDown':
        nextRound(app);
        break;
      case 'Tab':
        app.scoreboardHeld = true;
        break;
      default: {
        const lower = k.toLowerCase();
        if (lower === 'x') app.set({ xray: !app.state.xray });
        else if (lower === 'h') app.set({ showHud: !app.state.showHud });
        else if (lower === 'f') cams.toggle('free');
        else if (lower === 'c') cams.toggle('chase');
        else if (/^[0-9]$/.test(k)) {
          const idx = k === '0' ? 9 : Number(k) - 1;
          const slot = playerOrder()[idx];
          if (slot) app.watch(slot);
        } else handled = false;
      }
    }
    if (handled) {
      ev.preventDefault();
      // keep buttons that had focus from also reacting to Space
      if (k === ' ' && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
  });
  window.addEventListener('keyup', (ev) => {
    if (ev.key === 'Tab') app.scoreboardHeld = false;
  });
  window.addEventListener('blur', () => { app.scoreboardHeld = false; });
}
