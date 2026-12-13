// Free camera (WASD + mouse drag, Q/E down/up, Shift faster) and chase camera (drag to orbit,
// wheel for distance). Angles follow GoldSrc: [pitch, yaw, roll], pitch > 0 looks down.
import type { CameraSpec } from '../contract/modules.ts';
import type { Vec3 } from '../contract/types.ts';
import { angleVectors, eyeOrigin } from '../core/goldsrc.ts';
import type { StudioApp } from './app.ts';

const FREE_SPEED = 320;     // units per second (noclip speed in the game)
const FAST_FACTOR = 3;
const MOUSE_SENS = 0.22;    // degrees per pixel
const CHASE_MIN = 40, CHASE_MAX = 800, CHASE_DEFAULT = 140;

export class CameraControl {
  private app: StudioApp;
  private held = new Set<string>();
  private dragging = false;

  constructor(app: StudioApp, viewEl: HTMLElement) {
    this.app = app;
    app.beforeRender = (dt) => this.update(dt);
    this.attach(viewEl);
    window.addEventListener('keydown', (ev) => {
      if (isTyping(ev)) return;
      const k = ev.key.toLowerCase();
      if ('wasdqe'.includes(k) && k.length === 1) this.held.add(k);
      if (ev.key === 'Shift') this.held.add('shift');
    });
    window.addEventListener('keyup', (ev) => {
      const k = ev.key.toLowerCase();
      this.held.delete(k);
      if (ev.key === 'Shift') this.held.delete('shift');
    });
    window.addEventListener('blur', () => this.held.clear());
  }

  /** Current view as a starting point (exact camera when known, else the watched player's eyes). */
  private currentView(): { origin: Vec3; angles: Vec3 } {
    const cam = this.app.lastCamera;
    if (cam) return { origin: [...cam.origin] as Vec3, angles: [cam.angles[0], cam.angles[1], 0] };
    const tl = this.app.timeline;
    const p = tl?.playerAt(this.app.state.watched, this.app.state.time);
    if (p) return { origin: eyeOrigin(p.origin, p.ducking), angles: [p.viewAngles[0], p.viewAngles[1], 0] };
    return { origin: [0, 0, 64], angles: [0, 0, 0] };
  }

  setMode(mode: 'pov' | 'chase' | 'free'): void {
    const app = this.app;
    const slot = app.state.watched;
    let camera: CameraSpec;
    if (mode === 'free') {
      if (app.state.camera.mode === 'free') return;
      const v = this.currentView();
      camera = { mode: 'free', origin: v.origin, angles: v.angles };
    } else if (mode === 'chase') {
      const prev = app.state.camera;
      camera = { mode: 'chase', slot, distance: prev.mode === 'chase' ? prev.distance : CHASE_DEFAULT };
    } else {
      camera = { mode: 'pov', slot };
    }
    app.set({ camera });
  }

  /** F / C keys: switch to the mode, or back to first person when already in it. */
  toggle(mode: 'chase' | 'free'): void {
    this.setMode(this.app.state.camera.mode === mode ? 'pov' : mode);
  }

  private update(dt: number): void {
    const cam = this.app.state.camera;
    if (cam.mode !== 'free' || dt <= 0) return;
    let fx = 0, sx = 0, uz = 0;
    if (this.held.has('w')) fx += 1;
    if (this.held.has('s')) fx -= 1;
    if (this.held.has('d')) sx += 1;
    if (this.held.has('a')) sx -= 1;
    if (this.held.has('e')) uz += 1;
    if (this.held.has('q')) uz -= 1;
    if (!fx && !sx && !uz) return;
    const speed = FREE_SPEED * (this.held.has('shift') ? FAST_FACTOR : 1) * dt;
    const { forward, right } = angleVectors(cam.angles);
    const o = cam.origin;
    const origin: Vec3 = [
      o[0] + (forward[0] * fx + right[0] * sx) * speed,
      o[1] + (forward[1] * fx + right[1] * sx) * speed,
      o[2] + (forward[2] * fx + right[2] * sx + uz) * speed,
    ];
    // moving the camera is not a user-visible state change worth an event per frame
    this.app.state = { ...this.app.state, camera: { ...cam, origin } };
  }

  private attach(el: HTMLElement): void {
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.button !== 2) return;
      const mode = this.app.state.camera.mode;
      if (mode === 'pov' || (ev.target as HTMLElement).closest('button, a, input, .vg-frame')) return;
      // a clip or the movie is on show: the camera is only the view's while the Edit screen flies it
      if (this.app.frameSource && (!this.app.flyPreview || this.app.state.playing)) return;
      this.dragging = true;
      ev.preventDefault();
      try { el.setPointerCapture(ev.pointerId); } catch { /* pointer already gone; dragging still works inside the view */ }
      if (mode === 'chase') {
        // start orbiting from where the camera is now (absolute yaw/pitch, see report)
        const cam = this.app.state.camera;
        if (cam.mode === 'chase' && (cam.yaw === undefined || cam.pitch === undefined)) {
          const a = this.app.lastCamera?.angles ?? [15, 0, 0];
          this.app.state = { ...this.app.state, camera: { ...cam, yaw: a[1], pitch: a[0] } };
        }
      }
    });
    el.addEventListener('pointermove', (ev) => {
      if (!this.dragging) return;
      const cam = this.app.state.camera;
      const dx = ev.movementX * MOUSE_SENS, dy = ev.movementY * MOUSE_SENS;
      if (cam.mode === 'free') {
        const angles: Vec3 = [clamp(cam.angles[0] + dy, -89, 89), wrap(cam.angles[1] - dx), 0];
        this.app.state = { ...this.app.state, camera: { ...cam, angles } };
      } else if (cam.mode === 'chase') {
        const yaw = wrap((cam.yaw ?? 0) - dx);
        const pitch = clamp((cam.pitch ?? 15) + dy, -80, 85);
        this.app.state = { ...this.app.state, camera: { ...cam, yaw, pitch } };
      }
    });
    const end = (ev: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      try { if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId); } catch { /* not captured */ }
      this.app.emit('state');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('contextmenu', (ev) => ev.preventDefault());
    el.addEventListener('wheel', (ev) => {
      const cam = this.app.state.camera;
      if (cam.mode !== 'chase') return;
      ev.preventDefault();
      const d = clamp((cam.distance ?? CHASE_DEFAULT) * Math.exp(ev.deltaY * 0.0015), CHASE_MIN, CHASE_MAX);
      this.app.set({ camera: { ...cam, distance: d } });
    }, { passive: false });
  }
}

export function isTyping(ev: Event): boolean {
  const t = ev.target as HTMLElement | null;
  if (!t) return false;
  return t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox' && (t as HTMLInputElement).type !== 'range'
    || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

function clamp(v: number, lo: number, hi: number): number { return Math.min(hi, Math.max(lo, v)); }
function wrap(a: number): number { return ((a % 360) + 540) % 360 - 180; }
