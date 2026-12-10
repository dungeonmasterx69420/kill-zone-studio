// Kill-Zone Demo Studio: boots the app shell and the other modules (see docs/DESIGN.md).
// URL options: ?mute=1 never plays sound, ?demo=<file name> opens that demo at start.
import './ui/vgui.css';
import './ui/app.css';
import { HttpGameFS } from './core/gamefs.ts';
import type { ViewerApi } from './contract/modules.ts';
import { HttpServerApi } from './app/api.ts';
import { StudioApp } from './app/app.ts';
import { openDemo } from './app/loaddemo.ts';
import { loadModule } from './app/modules.ts';
import { StubViewer } from './app/stubviewer.ts';
import { DemoBrowser } from './ui/demobrowser.ts';
import { errorText, h } from './ui/dom.ts';
import { loadMarlett, menuBackground } from './ui/gameres.ts';
import { MainWindow } from './ui/mainwindow.ts';
import { openSettings } from './ui/settings.ts';
import { watchForUpdates } from './ui/updates.ts';
import { messageBox } from './ui/widgets.ts';

async function boot(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const root = document.getElementById('app')!;
  // tell the desktop server this window is open; it quits a few seconds after the last one closes
  const pageId = Math.random().toString(36).slice(2);
  const hello = () => { void fetch(`/api/hello?id=${pageId}`, { method: 'POST' }).catch(() => {}); };
  hello();
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) hello(); });
  window.addEventListener('pagehide', () => navigator.sendBeacon(`/api/bye?id=${pageId}`));
  void loadMarlett();
  const fs = new HttpGameFS();
  const api = new HttpServerApi();

  // the 3D viewer first: AppContext.viewer must exist from the start
  let viewer: ViewerApi;
  let viewerProblem: string | null = null;
  try {
    const mod = await loadModule('viewer');
    viewer = new mod.Viewer(document.createElement('canvas'), fs);
  } catch (err) {
    viewerProblem = errorText(err).startsWith('3D viewer') ? errorText(err) : `3D viewer: ${errorText(err)}`;
    console.error('[studio] viewer unavailable', err);
    viewer = new StubViewer(document.createElement('canvas'));
  }

  const app = new StudioApp(fs, api, viewer, { muted: params.get('mute') === '1' });
  app.problems.viewer = viewerProblem;
  (window as unknown as { studio: StudioApp }).studio = app;

  const browser: DemoBrowser = new DemoBrowser({
    api,
    onOpen: (d) => void openDemo(app, { kind: 'server', entry: d }),
    onFile: (f, sidecar) => void openDemo(app, { kind: 'file', file: f, sidecar }),
    onSettings: () => settings(),
  });
  const settings = () => void openSettings(api, {
    onSaved: (_cfg, gameChanged) => {
      if (browser.isOpen) void browser.refresh();
      if (gameChanged) {
        void messageBox('Settings', 'The game folder changed.', ['Reload now', 'Later'])
          .then((i) => { if (i === 0) location.reload(); });
      }
    },
  });

  const win = new MainWindow(app, {
    openBrowser: () => void browser.show(),
    openSettings: settings,
    openFile: (f, sidecar) => { browser.close(); void openDemo(app, { kind: 'file', file: f, sidecar }); },
  });
  root.replaceChildren(win.el);
  app.start();
  watchForUpdates();

  // the game's main menu picture behind the empty view
  menuBackground(fs).then((url) => win.view.setBackground(url), () => {});

  // HUD (needs only the game files)
  loadModule('hud')
    .then((m) => m.loadHud(fs))
    .then((hud) => { app.hud = hud; app.problems.hud = null; })
    .catch((err) => { app.problems.hud = `HUD: ${errorText(err).replace(/^HUD: /, '')}`; console.error('[studio] HUD unavailable', err); });

  // round analysis (kills per round)
  loadModule('analysis')
    .then((m) => { app.analysis = m; app.problems.analysis = null; app.emit('state'); })
    .catch((err) => { app.problems.analysis = errorText(err); app.emit('state'); console.warn('[studio] analysis unavailable', err); });

  // the Highlights editor (right column and the timeline under the view) is src/highlights/
  loadModule('highlights')
    .then((m) => {
      try {
        // window.studioHighlights next to window.studio, for poking at it from the devtools console
        (window as unknown as { studioHighlights: unknown }).studioHighlights =
          m.mountHighlights({ panel: win.highlightsPanel, timeline: win.timelineHost, view: win.view.stage }, app);
      } catch (err) {
        throw new Error(`Highlights: mountHighlights failed (${errorText(err)}).`);
      }
    })
    .catch((err) => {
      console.error('[studio] highlights panel unavailable', err);
      win.highlightsPanel.replaceChildren(h('div.module-error', null, `The Highlights panel is not available.\n\n${errorText(err)}`));
    });

  // no game files (first run on a PC where the game folder was not found): ask for the folder first
  if (!(await gameFilesFound(api, fs))) {
    await openSettings(api, {
      note: 'Counter-Strike 1.6 was not found. Choose the Half-Life folder.',
      onSaved: (_cfg, gameChanged) => { if (gameChanged) location.reload(); },
    });
  }

  const auto = params.get('demo');
  if (auto) {
    try {
      const list = await api.demos();
      const hit = list.find((d) => d.name === auto || d.path === auto || d.name === `${auto}.dem`);
      if (hit) { void openDemo(app, { kind: 'server', entry: hit }); return; }
      void messageBox('Open Demo', `No demo called "${auto}" in the demo folders.`);
    } catch (err) {
      void messageBox('Open Demo', errorText(err));
    }
  }
  void browser.show();
}

/** Whether the game folder in the settings has Counter-Strike 1.6. The server says so in /api/config
 *  (gameFound); a server without that field is asked for two game files instead. */
async function gameFilesFound(api: HttpServerApi, fs: HttpGameFS): Promise<boolean> {
  try {
    const cfg = await api.config();
    if (typeof cfg.gameFound === 'boolean') return cfg.gameFound;
  } catch (err) {
    console.warn('[studio] /api/config could not be read; looking for the game files instead', err);
  }
  const found = await Promise.all(['liblist.gam', 'sprites/hud.txt'].map((p) => fs.read(p).then((b) => !!b, () => false)));
  return found.some(Boolean);
}

boot().catch((err) => {
  console.error('[studio] boot failed', err);
  document.getElementById('app')!.replaceChildren(h('div.module-error', { style: 'padding:20px' }, `Kill-Zone Demo Studio could not start: ${errorText(err)}`));
});
