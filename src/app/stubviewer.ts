// Stand-in for the 3D viewer while src/render/viewer.ts is missing or failed: draws nothing
// (black) but still works out the camera, so the HUD, free camera and the rest of the app run.
// The view area shows the viewer's error text on top.
import type { CameraResult, CameraSpec, MapModel, RenderOptions, ViewerApi } from '../contract/modules.ts';
import type { DemoTimeline, Snapshot, Vec3 } from '../contract/types.ts';
import { eyeOrigin, verticalFov } from '../core/goldsrc.ts';

export class StubViewer implements ViewerApi {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null = null;
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }
  setMap(_map: MapModel | null): void { /* nothing to draw */ }
  async setTimeline(_tl: DemoTimeline | null): Promise<void> { /* nothing to load */ }
  setSize(width: number, height: number, pixelRatio = 1): void {
    this.canvas.width = Math.max(1, Math.round(width * pixelRatio));
    this.canvas.height = Math.max(1, Math.round(height * pixelRatio));
  }
  render(snap: Snapshot, camera: CameraSpec, opts: RenderOptions): CameraResult {
    this.ctx ??= this.canvas.getContext('2d');
    if (this.ctx) {
      this.ctx.fillStyle = '#000';
      this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    return stubCamera(snap, camera, opts);
  }
  project(_point: Vec3): { x: number; y: number } | null { return null; }
  dispose(): void { /* nothing */ }
}

/** Camera placement without a renderer: exact demo camera for the recorder, eye position for others. */
export function stubCamera(snap: Snapshot, camera: CameraSpec, opts: RenderOptions): CameraResult {
  const fovY = verticalFov(opts.fov);
  if (camera.mode === 'free') return { origin: camera.origin, angles: camera.angles, fovY: verticalFov(camera.fov ?? opts.fov), slot: null, present: true };
  const p = snap.players.find((x) => x.slot === camera.slot);
  if (camera.mode === 'pov' && snap.pov && snap.pov.viewEntity === camera.slot) {
    return { origin: snap.pov.origin, angles: snap.pov.angles, fovY: verticalFov(snap.pov.fov || opts.fov), slot: camera.slot, present: true };
  }
  if (!p) return { origin: [0, 0, 0], angles: [0, 0, 0], fovY, slot: camera.slot, present: false };
  const eye = eyeOrigin(p.origin, p.ducking);
  if (camera.mode === 'pov') return { origin: eye, angles: p.viewAngles, fovY, slot: p.slot, present: p.present };
  const dist = camera.distance ?? 120;
  const yaw = camera.yaw ?? p.viewAngles[1];
  const pitch = camera.pitch ?? 15;
  const r = Math.PI / 180;
  const origin: Vec3 = [
    eye[0] - Math.cos(yaw * r) * Math.cos(pitch * r) * dist,
    eye[1] - Math.sin(yaw * r) * Math.cos(pitch * r) * dist,
    eye[2] + Math.sin(pitch * r) * dist,
  ];
  return { origin, angles: [pitch, yaw, 0], fovY, slot: p.slot, present: p.present };
}
