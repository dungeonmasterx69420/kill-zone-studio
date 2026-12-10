// Program version and automatic updates. These exist only in the installed program, where
// electron/preload.cjs puts a small bridge on window.kzds; in a plain browser (npm run dev) this
// shows a note instead and nothing else changes.
import { h, setText } from './dom.ts';
import { button, messageBox } from './widgets.ts';

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error' | 'dev' | 'portable';
  current: string;          // installed version
  version?: string;         // the new version, when there is one
  percent?: number;         // download progress 0..100
  notes?: string;           // release notes (plain text)
  error?: string;
}

export interface DesktopBridge {
  version: string;
  pickFolder(start?: string): Promise<string | null>;
  pickFile(filters?: { name: string; extensions: string[] }[]): Promise<string | null>;
  checkForUpdates(): Promise<void>;
  installUpdate(): void;
  getUpdateStatus(): Promise<UpdateStatus>;
  onUpdate(cb: (s: UpdateStatus) => void): () => void;
  openExternal(url: string): void;
}

export function desktop(): DesktopBridge | null {
  return (window as unknown as { kzds?: DesktopBridge }).kzds ?? null;
}

function statusText(s: UpdateStatus): string {
  switch (s.state) {
    case 'checking': return 'Checking for updates...';
    case 'none': return 'This is the newest version.';
    case 'downloading': return `Downloading version ${s.version ?? ''}... ${Math.round(s.percent ?? 0)}%`;
    case 'ready': return `Version ${s.version} is downloaded.`;
    case 'error': return `Could not check for updates: ${s.error ?? 'unknown error'}`;
    case 'dev': return 'Updates are only checked in the installed program.';
    case 'portable': return 'Portable copy: get new versions from the Releases page on GitHub.';
    default: return '';
  }
}

/** The "Program" group for the Settings dialog: version, update state, Check / Restart buttons. */
export function updateSection(): HTMLElement {
  const d = desktop();
  const group = h('div.vg-group.settings-updates', null, h('div.vg-group-title', null, 'Program'));
  if (!d) {
    group.append(h('div.vg-label-dim', null, 'Version: development build'));
    return group;
  }
  const line = h('div.vg-label', null, `Kill-Zone Demo Studio ${d.version}`);
  const state = h('div.vg-label-dim');
  const restart = button('Restart and update', async () => {
    restart.disabled = true;
    try {
      if (!(await restartForUpdate(d))) await messageBox('Restart and update', 'A video is being exported. Restart when it has finished.');
    } finally {
      restart.disabled = false;
    }
  }, { isDefault: true });
  const check = button('Check for updates', () => { void d.checkForUpdates(); });
  restart.hidden = true;
  const show = (s: UpdateStatus) => {
    setText(state, statusText(s));
    restart.hidden = s.state !== 'ready';
    check.disabled = s.state === 'checking' || s.state === 'downloading';
  };
  void d.getUpdateStatus().then(show);
  const off = d.onUpdate(show);
  // stop listening when the dialog is removed
  const obs = new MutationObserver(() => { if (!group.isConnected) { off(); obs.disconnect(); } });
  queueMicrotask(() => obs.observe(document.body, { childList: true, subtree: true }));
  group.append(line, state, h('div.settings-update-buttons', null, check, restart));
  return group;
}

/** Ask once per new version, when it has finished downloading, whether to restart now. While a
 *  video export runs the question waits until it has ended. */
export function watchForUpdates(): void {
  const d = desktop();
  if (!d) return;
  let asked = '';
  d.onUpdate(async (s) => {
    if (s.state !== 'ready' || !s.version || asked === s.version) return;
    asked = s.version;
    const version = s.version;
    const notes = s.notes ? `\n\nWhat's new:\n${s.notes}` : '';
    for (;;) {
      await exportEnded();
      // a newer version may have started downloading in the meantime
      const now = await d.getUpdateStatus().catch(() => s);
      if (now.state !== 'ready' || now.version !== version) return;
      const choice = await messageBox('Update ready',
        `Kill-Zone Demo Studio ${version} is downloaded (you have ${s.current}).${notes}`,
        ['Restart now', 'Later']);
      if (choice !== 0) return;
      // false: an export started while the question was open; ask again after it
      if (await restartForUpdate(d)) return;
    }
  });
}

// ------------------------------------------------------------------ before the restart

/** The parts of the Highlights module a restart has to wait for. */
interface ClipsWork {
  exportRunning(): boolean;
  flushHighlightSaves(): Promise<void>;
}

/** Loaded when needed: the same module instances the Highlights panel uses. Null when they cannot
 *  load (then no export can be running and no edits are waiting). */
async function clipsWork(): Promise<ClipsWork | null> {
  try {
    const [exporter, store] = await Promise.all([import('../clips/exporter.ts'), import('../highlights/store.ts')]);
    return { exportRunning: exporter.exportRunning, flushHighlightSaves: store.flushHighlightSaves };
  } catch (err) {
    console.warn('[updates] the Highlights module could not be loaded', err);
    return null;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Resolves when no video export is running. */
async function exportEnded(): Promise<void> {
  const clips = await clipsWork();
  while (clips?.exportRunning()) await sleep(1000);
}

/** Longest wait for the highlight edits to be written before the restart goes ahead anyway. */
const FLUSH_TIMEOUT_MS = 15_000;

/** Saves the waiting highlight edits and restarts into the downloaded update. Returns false (and does
 *  nothing) while a video export runs. */
async function restartForUpdate(d: DesktopBridge): Promise<boolean> {
  const clips = await clipsWork();
  if (clips?.exportRunning()) return false;
  if (clips) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), FLUSH_TIMEOUT_MS); });
    try {
      const res = await Promise.race([clips.flushHighlightSaves().then(() => 'saved' as const), timeout]);
      if (res === 'timeout') console.warn(`[updates] the highlight edits were not written within ${FLUSH_TIMEOUT_MS / 1000} s; restarting anyway`);
    } catch (err) {
      console.warn('[updates] saving the highlight edits before the restart failed', err);
    } finally {
      clearTimeout(timer);
    }
    // an export may have started while the edits were written
    if (clips.exportRunning()) return false;
  }
  d.installUpdate();
  return true;
}
