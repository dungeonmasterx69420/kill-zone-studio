// Settings dialog: game folder, extra demo folders, download and video folders, whether missing
// server files are fetched (saved via /api/config), plus the program version and update check when
// running as the installed program.
import type { ServerApiClient, StudioConfig } from '../contract/modules.ts';
import { errorText, formatBytes, h, setText } from './dom.ts';
import { button, checkBox, Dialog, messageBox } from './widgets.ts';
import { clearContent, contentUsage } from '../app/serverfiles.ts';
import { desktop, updateSection } from './updates.ts';

export interface SettingsOptions {
  /** One line at the top of the dialog, e.g. that the game was not found. */
  note?: string;
  onSaved?: (cfg: StudioConfig, gameDirChanged: boolean) => void;
}

/** Windows folder paths: case, slash direction and a trailing slash do not matter. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** The dialog being opened or shown; a second call (double-click) gets the same one. */
let current: Promise<void> | null = null;

/** Opens the Settings dialog (one at a time); resolves when it is closed. */
export function openSettings(api: ServerApiClient, opts: SettingsOptions = {}): Promise<void> {
  current ??= showSettings(api, opts).finally(() => { current = null; });
  return current;
}

async function showSettings(api: ServerApiClient, opts: SettingsOptions): Promise<void> {
  let cfg: StudioConfig;
  try {
    cfg = await api.config();
  } catch (err) {
    await messageBox('Settings', `The settings could not be read: ${errorText(err)}`);
    return;
  }

  let closed!: () => void;
  const whenClosed = new Promise<void>((r) => { closed = r; });
  const dlg = new Dialog('Settings', { width: 560, onClose: () => closed() });
  const close = () => { dlg.close(); closed(); };
  const game = h('input.vg-input', { type: 'text', spellcheck: false, title: 'The Half-Life folder with cstrike and valve' });
  const demos = h('textarea.vg-input', { rows: 4, spellcheck: false, placeholder: 'One folder per line', title: 'The cstrike folder is always listed' });
  const out = h('input.vg-input', { type: 'text', spellcheck: false, title: 'Exported highlight videos' });
  const dl = h('input.vg-input', { type: 'text', spellcheck: false, title: 'Demos downloaded from kill-zone.net' });
  const status = h('div.vg-label-dim.settings-status');
  // server files: fetch on or off, how much has been fetched, and a button to delete it
  const fetchFiles = checkBox('Get missing server files', cfg.fetchServerFiles !== false, () => {},
    'A demo lists the maps, models, sounds and sprites its server required. Files that are in no game folder are fetched from the download address in the demo into this program\'s own folder. Nothing is written into the game folders.');
  const fetched = h('div.vg-label-dim');
  // the start-up splash (installed program only); saved with OK like the rest
  const d = desktop();
  const splash = d ? checkBox('Show the splash at start', true, () => {},
    'The camcorder screen when the program starts. It also checks for a new version and asks whether to install it.') : null;
  if (d && splash) void d.getSplash().then((on) => { splash.checked = on; }, () => {});
  const removeFetched = button('Delete fetched files', async () => {
    removeFetched.disabled = true;
    try { await clearContent(); } catch (err) { setText(status, errorText(err)); status.className = 'vg-label settings-status is-error'; }
    await showFetched();
  }, { title: 'Delete every file this program fetched for demos. They are fetched again when a demo needs them.' });
  const showFetched = async () => {
    try {
      const u = await contentUsage();
      setText(fetched, u.files ? `${u.files} file${u.files === 1 ? '' : 's'} fetched, ${formatBytes(u.bytes)}` : 'Nothing fetched yet');
      removeFetched.disabled = !u.files;
    } catch {
      setText(fetched, '');
      removeFetched.disabled = true;
    }
  };
  removeFetched.disabled = true;
  void showFetched();
  // "Browse..." opens the system folder picker in the installed program (not in a plain browser).
  const browse = (input: HTMLInputElement | HTMLTextAreaElement, append = false) => {
    const d = desktop();
    if (!d) return null;
    return button('Browse...', async () => {
      const picked = await d.pickFolder(input.value.split(/\r?\n/)[0] || undefined);
      if (!picked) return;
      input.value = append && input.value.trim() ? input.value.trimEnd() + '\n' + picked : picked;
    }, { cls: 'settings-browse' });
  };
  const field = (label: string, ctl: HTMLInputElement | HTMLTextAreaElement, append = false) => h('div.settings-field', null,
    h('div.vg-field', null, h('label.vg-label', null, label), ctl, browse(ctl, append)));
  dlg.body.insertBefore(h('div.settings-body', null,
    opts.note ? h('div.vg-label.settings-note', null, opts.note) : null,
    field('Game folder', game),
    field('Demo folders', demos, true),
    field('Download folder', dl),
    field('Video folder', out),
    h('div.settings-files', null, fetchFiles.el, fetched, removeFetched),
    updateSection(splash?.el),
    status,
  ), dlg.buttons);
  game.value = cfg.gameDir;
  demos.value = cfg.demoDirs.join('\n');
  out.value = cfg.outputDir;
  dl.value = cfg.downloadDir;

  const save = async () => {
    const patch: StudioConfig = {
      gameDir: game.value.trim(),
      demoDirs: demos.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      outputDir: out.value.trim(),
      downloadDir: dl.value.trim(),
      fetchServerFiles: fetchFiles.checked,
    };
    if (d && splash) d.setSplash(splash.checked);
    setText(status, 'Saving...');
    status.className = 'vg-label-dim settings-status';
    ok.disabled = true;
    try {
      const saved = await api.saveConfig(patch);
      close();
      opts.onSaved?.(saved, !samePath(saved.gameDir, cfg.gameDir));
    } catch (err) {
      setText(status, errorText(err));
      status.className = 'vg-label settings-status is-error';
    } finally {
      ok.disabled = false;
    }
  };
  const ok = button('OK', () => void save(), { isDefault: true, cls: 'dlg-btn' });
  dlg.buttons.append(ok, button('Cancel', () => close(), { cls: 'dlg-btn' }));
  dlg.open();
  game.focus();
  return whenClosed;
}
