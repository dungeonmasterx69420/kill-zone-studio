// The camera paths in the 3D view of the Edit screen.
//
// While the fly camera is on (and the movie is not playing), the paths of the clip under the
// playhead are drawn over its picture: a line along each path, a square per key with its number and a short tick the way the
// key looks, and a dot where the path camera is at the playhead. A click on a square picks the
// key and puts the playhead on it; dragging it moves the key sideways and up or down as seen from
// the fly camera (the distance from the camera stays), and the path follows while dragging.
//
// The drawing is handed to the preview as project.flyOverlay, which the compositor only calls
// for the fly camera's picture: an export and the path camera's own preview never get it.
import type { StudioApp } from '../app/app.ts';
import { makePath } from '../clips/campath.ts';
import type { LayerSpec } from '../clips/plan.ts';
import type { Vec3 } from '../contract/types.ts';
import { angleVectors, verticalFov } from '../core/goldsrc.ts';
import { isPath } from '../highlights/edit.ts';
import type { Project } from '../highlights/project.ts';

/** How near a press has to be to a key's square to take it (CSS pixels). */
const GRAB_PX = 9;
/** A press becomes a drag after this many pixels. */
const DRAG_PX = 3;
/** Length of the tick that shows where a key looks (world units). */
const TICK_UNITS = 36;
/** Points the line of a path is drawn through, per second of the path and at most. */
const LINE_PER_SECOND = 30;
const LINE_MAX = 240;

const C = {
  line: 'rgb(255,160,0)', under: 'rgba(31,31,31,0.75)', key: 'rgb(216,222,211)', keyEdge: 'rgb(40,46,34)',
  picked: 'rgb(255,255,255)', text: 'rgb(216,222,211)',
};

/** A key's square in the picture, for the mouse (CSS pixels of the view). */
interface Marker { item: string; effect: string; key: string; x: number; y: number; origin: Vec3 }

interface KeyDrag {
  marker: Marker;
  pointer: number;
  x0: number;
  y0: number;
  /** The fly camera's right and up directions and world units per pixel at the key's distance. */
  right: Vec3;
  up: Vec3;
  perPx: number;
  moved: boolean;
}

export class PathView {
  private app: StudioApp;
  private project: Project;
  private stage: HTMLElement;
  private markers: Marker[] = [];
  private drag: KeyDrag | null = null;

  constructor(app: StudioApp, project: Project, stage: HTMLElement) {
    this.app = app;
    this.project = project;
    this.stage = stage;
    project.flyOverlay = (ctx, w, h, layer) => this.draw(ctx, w, h, layer);
    this.attach();
  }

  // ------------------------------------------------------------ drawing

  /** Draw the paths of the clip on screen over the fly camera's picture (w x h canvas pixels). */
  private draw(ctx: CanvasRenderingContext2D, w: number, _h: number, layer: LayerSpec): void {
    const p = this.project, v = this.app.viewer;
    const markers: Marker[] = [];
    const item = p.item(layer.clip.id);
    // viewer.project answers in the viewer's CSS pixels; the canvas has `scale` pixels for each
    const cssW = this.stage.clientWidth || w;
    const scale = w / cssW;
    const at = (pt: Vec3): { x: number; y: number } | null => {
      const s = v.project(pt);
      return s ? { x: s.x * scale, y: s.y * scale } : null;
    };
    const picked = p.sel?.kind === 'key' ? p.sel : null;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.font = `${Math.round(10 * scale)}px Verdana, Tahoma, sans-serif`;
    ctx.textBaseline = 'middle';
    for (const e of item?.effects ?? []) {
      if (!isPath(e)) continue;
      const path = makePath(e.keys);
      if (!path) continue;

      // the line, in pieces where it goes behind the camera
      if (path.end > path.start) {
        const n = Math.min(LINE_MAX, Math.max(8, Math.ceil((path.end - path.start) * LINE_PER_SECOND)));
        const runs: { x: number; y: number }[][] = [[]];
        for (let i = 0; i <= n; i++) {
          const s = at(path.at(path.start + ((path.end - path.start) * i) / n).origin);
          if (s) runs[runs.length - 1].push(s);
          else if (runs[runs.length - 1].length) runs.push([]);
        }
        for (const [colour, width] of [[C.under, 4], [C.line, 2]] as const) {
          ctx.strokeStyle = colour;
          ctx.lineWidth = width * scale;
          for (const run of runs) {
            if (run.length < 2) continue;
            ctx.beginPath();
            run.forEach((s, i) => (i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y)));
            ctx.stroke();
          }
        }
      }

      // where the path camera is at the playhead
      if (path.end > path.start && layer.demoTime >= path.start && layer.demoTime <= path.end) {
        const s = at(path.at(layer.demoTime).origin);
        if (s) {
          ctx.beginPath();
          ctx.arc(s.x, s.y, 4 * scale, 0, Math.PI * 2);
          ctx.fillStyle = C.line;
          ctx.fill();
          ctx.lineWidth = scale;
          ctx.strokeStyle = C.keyEdge;
          ctx.stroke();
        }
      }

      // the keys: a tick the way each looks, a square, its number
      path.keys.forEach((k, i) => {
        const s = at(k.origin);
        if (!s) return;
        // the path's keys are the effect's own key objects, in time order
        const key = e.keys.find((x) => x === k);
        const on = !!key && !!picked && picked.effect === e.id && picked.key === key.id;
        const f = angleVectors(k.angles).forward;
        const tip = at([k.origin[0] + f[0] * TICK_UNITS, k.origin[1] + f[1] * TICK_UNITS, k.origin[2] + f[2] * TICK_UNITS]);
        if (tip) {
          for (const [colour, width] of [[C.under, 3.5], [on ? C.picked : C.key, 1.5]] as const) {
            ctx.strokeStyle = colour;
            ctx.lineWidth = width * scale;
            ctx.beginPath();
            ctx.moveTo(s.x, s.y);
            ctx.lineTo(tip.x, tip.y);
            ctx.stroke();
          }
        }
        const half = (on ? 5 : 4) * scale;
        ctx.fillStyle = on ? C.picked : C.key;
        ctx.fillRect(s.x - half, s.y - half, half * 2, half * 2);
        ctx.lineWidth = (on ? 2 : 1) * scale;
        ctx.strokeStyle = on ? C.line : C.keyEdge;
        ctx.strokeRect(s.x - half, s.y - half, half * 2, half * 2);
        const label = String(i + 1);
        ctx.lineWidth = 3 * scale;
        ctx.strokeStyle = C.under;
        ctx.strokeText(label, s.x + 8 * scale, s.y - 8 * scale);
        ctx.fillStyle = C.text;
        ctx.fillText(label, s.x + 8 * scale, s.y - 8 * scale);
        if (key && item) markers.push({ item: item.id, effect: e.id, key: key.id, x: s.x / scale, y: s.y / scale, origin: [...k.origin] });
      });
    }
    // while a key is dragged the mouse keeps the one it took
    if (!this.drag) this.markers = markers;
  }

  // ------------------------------------------------------------ mouse

  private pos(ev: MouseEvent): { x: number; y: number } {
    const r = this.stage.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  /** The key square under the mouse (the nearest). */
  private markerAt(x: number, y: number): Marker | null {
    // (while the movie plays the view is the movie, without the paths)
    if (!this.project.fly || this.app.state.playing) return null;
    let best: Marker | null = null, bd = GRAB_PX;
    for (const m of this.markers) {
      const d = Math.hypot(m.x - x, m.y - y);
      if (d <= bd) { bd = d; best = m; }
    }
    return best;
  }

  private attach(): void {
    const el = this.stage;
    // before the camera's own handler (on the view around the stage), which would start looking around
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || this.project.exporting) return;
      const { x, y } = this.pos(ev);
      const m = this.markerAt(x, y);
      const cam = this.app.state.camera;
      if (!m || cam.mode !== 'free') return;
      ev.preventDefault();
      ev.stopPropagation();
      const { forward, right, up } = angleVectors(cam.angles);
      const depth = (m.origin[0] - cam.origin[0]) * forward[0] + (m.origin[1] - cam.origin[1]) * forward[1] + (m.origin[2] - cam.origin[2]) * forward[2];
      const fovY = (verticalFov(cam.fov ?? 90) * Math.PI) / 180;
      const perPx = (2 * Math.max(1, depth) * Math.tan(fovY / 2)) / Math.max(1, el.clientHeight);
      this.drag = { marker: m, pointer: ev.pointerId, x0: x, y0: y, right, up, perPx, moved: false };
      try { el.setPointerCapture(ev.pointerId); } catch { /* the pointer is gone already; the drag still works inside the view */ }
      // picked at once, without the fly camera jumping into the key it is about to move
      this.project.sel = { kind: 'key', item: m.item, effect: m.effect, key: m.key };
      this.project.emit();
    }, true);
    el.addEventListener('pointermove', (ev) => {
      const { x, y } = this.pos(ev);
      const d = this.drag;
      if (!d) {
        const cursor = this.markerAt(x, y) ? 'grab' : '';
        if (el.style.cursor !== cursor) el.style.cursor = cursor;
        return;
      }
      if (ev.pointerId !== d.pointer) return;
      const dx = x - d.x0, dy = y - d.y0;
      if (!d.moved && Math.hypot(dx, dy) < DRAG_PX) return;
      d.moved = true;
      el.style.cursor = 'grabbing';
      const o = d.marker.origin, k = d.perPx;
      this.project.setKeyOrigin(d.marker.item, d.marker.effect, d.marker.key, [
        o[0] + (d.right[0] * dx - d.up[0] * dy) * k,
        o[1] + (d.right[1] * dx - d.up[1] * dy) * k,
        o[2] + (d.right[2] * dx - d.up[2] * dy) * k,
      ]);
    });
    const end = (ev: PointerEvent) => {
      const d = this.drag;
      if (!d || ev.pointerId !== d.pointer) return;
      this.drag = null;
      try { if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId); } catch { /* not captured */ }
      el.style.cursor = '';
      if (d.moved) this.project.commit();
      // a click: the playhead goes to the key, so "Add camera key" would store over it
      else if (ev.type === 'pointerup') this.project.selectKey(d.marker.item, d.marker.effect, d.marker.key, true, false);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}
