// Kill-Zone Demo Studio, the installed program (Electron main process).
// It runs the same local API as the development server on 127.0.0.1 at a free port, serves the
// built app from dist/, opens one window, and keeps the program up to date from GitHub Releases.
// The window shows the page at a fixed address (http://kzds.localhost/) whose requests are passed to
// that server, so the page's saved choices (localStorage, kept per address) survive a restart.
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell } from 'electron';
import electronUpdater from 'electron-updater';
import http from 'node:http';
import path from 'node:path';
import { promises as fsp, createReadStream, appendFile, readdirSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AddressInfo } from 'node:net';
import { updateProblem } from './updatetext.ts';

const { autoUpdater } = electronUpdater;
const APP_NAME = 'Kill-Zone Demo Studio';
app.setName(APP_NAME);
app.setAppUserModelId('io.github.dungeonmasterx69420.killzonedemostudio');

// KZDS_SMOKE=1: start without showing a window, load the app page (muted), print a short report and
// quit. KZDS_SMOKE=hold: same, but keep running hidden for a test that drives the page over
// --remote-debugging-port. Both are for checking a build: each run gets its own throwaway settings
// folder (KZDS_SMOKE_DIR, or %TEMP%\kzds-smoke-<pid>), no single-instance lock, no updates, no
// request to kill-zone.net (KZDS_KZ_OFFLINE: empty match list; KZDS_KZ_OFFLINE=0 allows them), and
// never a window or a message box.
const SMOKE = !!process.env.KZDS_SMOKE;
const SMOKE_HOLD = process.env.KZDS_SMOKE === 'hold';
const SMOKE_AUTO_DIR = SMOKE && !process.env.KZDS_SMOKE_DIR;
if (SMOKE) {
  app.setPath('userData', process.env.KZDS_SMOKE_DIR || path.join(app.getPath('temp'), `kzds-smoke-${process.pid}`));
  process.env.KZDS_KZ_OFFLINE ??= '1';
}

// The server modules read these when they load, so they are set before they are imported.
process.env.KZDS_DATA_DIR = app.getPath('userData');
// Windows' own Videos and Downloads folders, also when they were moved or OneDrive keeps them
// (getPath throws when Windows has no such folder; server/paths.ts then uses the home folder)
for (const [env, name] of [['KZDS_VIDEOS_DIR', 'videos'], ['KZDS_DOWNLOADS_DIR', 'downloads']] as const) {
  try { process.env[env] ||= app.getPath(name); } catch { /* keep the fallback */ }
}

const APP_ROOT = app.getAppPath(); // ...\resources\app.asar when installed
const DIST = path.join(APP_ROOT, 'dist');
const ICON = path.join(APP_ROOT, 'build', 'icon.ico');
const PAGE_ORIGIN = 'http://kzds.localhost';
const PAGE_URL = `${PAGE_ORIGIN}/`;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};

// The page only talks to this local server; pictures, sound and workers may come from blob:/data:
// URLs the page makes itself. Inline styles are used by the UI code.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

let win: BrowserWindow | null = null;
let serverUrl = '';
let serverPort = 0;
/** Export routes of the local server (loaded with it). */
let exportsApi: { activeExportCount(): number; cancelAllExports(): Promise<number>; cleanStaleExports(): Promise<void> } | null = null;
/** kill-zone downloads of the local server (loaded with it). */
let downloadsApi: { activeDownloadCount(): number; stopAllDownloads(): Promise<number>; cleanStaleDownloads(): Promise<void> } | null = null;
/** Set once closing may go ahead although exports run (the player said so, or a test run). */
let allowQuit = false;

function runningExports(): number { return exportsApi?.activeExportCount() ?? 0; }

/** Stops running exports and kill-zone downloads and deletes their partial files (the program is
 *  closing or restarting for an update). */
async function stopAllWork(): Promise<void> {
  await Promise.all([exportsApi?.cancelAllExports().catch(() => 0), downloadsApi?.stopAllDownloads().catch(() => 0)]);
}

// ------------------------------------------------------------------ local server

/** True when `file` is `dir` itself or inside it (a sibling such as dist-electron is not). */
function insideDir(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.end(); return; }
  const url = new URL(req.url ?? '/', 'http://localhost');
  let rel: string;
  try { rel = decodeURIComponent(url.pathname); } catch { res.statusCode = 400; res.end(); return; }
  // an encoded "\" or NUL is never part of a real file name here
  if (rel.includes('\\') || rel.includes('\0')) { res.statusCode = 403; res.end(); return; }
  let target = path.resolve(DIST, '.' + rel);
  if (!insideDir(DIST, target)) { res.statusCode = 403; res.end(); return; }
  try {
    if (!(await fsp.stat(target)).isFile()) target = path.join(DIST, 'index.html');
  } catch {
    // a missing file with an extension (e.g. a script of an older build) is a 404, as in
    // server/main.ts; other paths get the app
    if (path.extname(rel)) { res.statusCode = 404; res.end(); return; }
    target = path.join(DIST, 'index.html');
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', target.endsWith('index.html') ? 'no-store' : 'max-age=31536000, immutable');
  if (target.endsWith('.html')) res.setHeader('Content-Security-Policy', CSP);
  if (req.method === 'HEAD') { res.end(); return; }
  // pipeline closes the file also when the page stops reading
  await pipeline(createReadStream(target), res).catch(() => { res.destroy(); });
}

async function startServer(): Promise<number> {
  const api = await import('../server/api.ts');
  exportsApi = await import('../server/export.ts');
  downloadsApi = await import('../server/sources/killzone.ts');
  api.allowPageOrigin(PAGE_ORIGIN);
  const server = http.createServer((req, res) => {
    api.handleApi(req, res)
      .then((handled) => (handled ? undefined : serveStatic(req, res)))
      .catch(() => { if (!res.headersSent) res.statusCode = 500; res.end(); });
  });
  server.requestTimeout = 0; // exports and big demos can take a while
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  // partial videos and downloads that never finished (program closed by force or crashed)
  void exportsApi.cleanStaleExports();
  void downloadsApi.cleanStaleDownloads();
  return (server.address() as AddressInfo).port;
}

/** Headers about one connection, not the request or answer: each side sets its own. */
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade']);

/** Passes a request for the page address to the local server and streams the answer back. */
function forwardToServer(req: Request): Promise<Response> {
  const u = new URL(req.url);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => { if (!HOP_HEADERS.has(k)) headers[k] = v; });
    headers.host = `127.0.0.1:${serverPort}`;
    const out = http.request({ host: '127.0.0.1', port: serverPort, method: req.method, path: u.pathname + u.search, headers }, (r) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !HOP_HEADERS.has(k)) h.set(k, Array.isArray(v) ? v.join(', ') : v);
      // a connection lost mid-answer reaches the page through the body stream; without a listener
      // it would be an uncaught error in this process
      r.on('error', () => {});
      const empty = req.method === 'HEAD' || r.statusCode === 204 || r.statusCode === 304;
      if (empty) r.resume();
      resolve(new Response(empty ? null : (Readable.toWeb(r) as unknown as ReadableStream), { status: r.statusCode ?? 502, statusText: r.statusMessage, headers: h }));
    });
    out.on('error', reject);
    if (req.body) Readable.fromWeb(req.body as never).on('error', (err) => out.destroy(err)).pipe(out);
    else out.end();
  });
}

// ------------------------------------------------------------------ updates

type UpdateState = 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error' | 'dev' | 'portable';

/** The portable zip has no uninstaller next to the program; the installer puts one there. Updates
 *  install with the installer, so a portable copy only says where new versions are. */
function isPortable(): boolean {
  if (!app.isPackaged) return false;
  try { return !readdirSync(path.dirname(process.execPath)).some((n) => /^uninstall .*\.exe$/i.test(n)); } catch { return false; }
}
const PORTABLE = isPortable();
const UPDATES = app.isPackaged && !SMOKE && !PORTABLE;
const update: { state: UpdateState; current: string; version?: string; percent?: number; notes?: string; error?: string } = {
  state: UPDATES ? 'idle' : PORTABLE ? 'portable' : 'dev',
  current: app.getVersion(),
};
if (!UPDATES) {
  // nothing may download or install an update outside the installed program (test runs included)
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
}

function sendUpdate() {
  win?.webContents.send('kzds:update', { ...update });
}

/** The updater's own messages, with the full error texts the Settings line leaves out. */
const UPDATE_LOG = path.join(app.getPath('userData'), 'updates.log');
function logUpdate(level: string, msg: unknown) {
  const text = msg instanceof Error ? (msg.stack ?? msg.message) : String(msg);
  appendFile(UPDATE_LOG, `${new Date().toISOString()} ${level} ${text}\n`, () => {});
}

function checkForUpdates() {
  // a downloaded update installs when the program closes; checking again would hide "Restart and update"
  if (update.state === 'ready') { sendUpdate(); return; }
  autoUpdater.checkForUpdates().catch(() => { /* reported through 'error' */ });
}

function setupUpdates() {
  if (!UPDATES) return;
  try { if (statSync(UPDATE_LOG).size > 256 * 1024) writeFileSync(UPDATE_LOG, ''); } catch { /* no log yet */ }
  autoUpdater.logger = { info: (m: unknown) => logUpdate('info', m), warn: (m: unknown) => logUpdate('warn', m), error: (m: unknown) => logUpdate('error', m) };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const ready = () => update.state === 'ready';
  autoUpdater.on('checking-for-update', () => { if (ready()) return; update.state = 'checking'; sendUpdate(); });
  autoUpdater.on('update-not-available', () => { if (ready()) return; update.state = 'none'; sendUpdate(); });
  autoUpdater.on('update-available', (info) => {
    if (ready()) return;
    update.state = 'downloading'; update.version = info.version; update.percent = 0; update.notes = notesText(info.releaseNotes); sendUpdate();
  });
  autoUpdater.on('download-progress', (p) => { if (ready()) return; update.state = 'downloading'; update.percent = p.percent; sendUpdate(); });
  autoUpdater.on('update-downloaded', (info) => {
    update.state = 'ready'; update.version = info.version; update.notes = notesText(info.releaseNotes) ?? update.notes; update.error = undefined; sendUpdate();
  });
  autoUpdater.on('error', (err) => {
    logUpdate('error', err);
    if (ready()) return;
    const p = updateProblem(err);
    update.state = p.state;
    update.error = p.state === 'error' ? p.text : undefined;
    sendUpdate();
  });
  setTimeout(checkForUpdates, 3000);
  setInterval(checkForUpdates, 4 * 60 * 60 * 1000); // and every 4 hours while it stays open
}

function notesText(n: unknown): string | undefined {
  if (!n) return undefined;
  const raw = Array.isArray(n) ? n.map((x) => (x as { note?: string }).note ?? '').join('\n') : String(n);
  // GitHub release notes arrive as HTML; the dialog shows plain text
  return raw.replace(/<li>/gi, '- ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n').trim() || undefined;
}

// ------------------------------------------------------------------ running exports

/** Asks whether to stop running exports. true: go ahead (also when none run). */
async function confirmStopExports(action: 'quit' | 'update'): Promise<boolean> {
  if (!runningExports()) return true;
  if (SMOKE || !win) return true; // test runs never show a message box
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    title: APP_NAME,
    message: 'A video is still being exported.',
    detail: action === 'update' ? 'Restart and update now? The unfinished video is deleted.' : 'Quit now? The unfinished video is deleted.',
    buttons: ['Keep exporting', action === 'update' ? 'Restart and update' : 'Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return r.response === 1;
}

// ------------------------------------------------------------------ window

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#4c5844',
    title: APP_NAME,
    icon: ICON,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(APP_ROOT, 'electron', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false, // exports keep full speed when the window is behind others
      spellcheck: false,
      additionalArguments: [`--kzds-version=${app.getVersion()}`],
    },
  });
  const w = win;
  // the page has no text to spell-check; this also keeps Chromium from downloading dictionaries
  w.webContents.session.setSpellCheckerEnabled(false);
  if (SMOKE_HOLD) {
    // stays hidden and running so a test can drive it over --remote-debugging-port; the line gives
    // the local server (for requests from the test) and the page address
    w.webContents.once('did-finish-load', () => process.stdout.write(`KZDS_SMOKE_READY ${serverUrl}?mute=1 page=${PAGE_URL}?mute=1\n`));
  } else if (SMOKE) smokeTest(w);
  else w.once('ready-to-show', () => { w.maximize(); w.show(); });
  // links to web sites (kill-zone.net match pages) open in the user's browser
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (ev, url) => {
    if (!url.startsWith(PAGE_URL)) { ev.preventDefault(); if (/^https?:\/\//i.test(url)) void shell.openExternal(url); }
  });
  // closing during an export: ask first; the unfinished video is deleted when the program quits
  w.on('close', (ev) => {
    if (allowQuit || !runningExports()) return;
    ev.preventDefault();
    void confirmStopExports('quit').then((ok) => {
      if (!ok) return;
      allowQuit = true;
      w.close();
    });
  });
  // the page process crashed or was killed: its exports are lost; offer to load the page again
  w.webContents.on('render-process-gone', (_ev, d) => {
    if (d.reason === 'clean-exit' || w.isDestroyed()) return;
    void exportsApi?.cancelAllExports().catch(() => 0);
    if (SMOKE) {
      process.stdout.write(`KZDS_SMOKE_PAGE_GONE ${d.reason}\n`);
      w.webContents.reload();
      return;
    }
    const why = d.reason === 'oom' ? 'It ran out of memory.' : d.reason === 'crashed' ? 'It crashed.' : `Reason: ${d.reason}.`;
    void dialog.showMessageBox(w, {
      type: 'error',
      title: APP_NAME,
      message: 'The program window stopped working.',
      detail: `${why} Reload it to go on; open the demo again after that.`,
      buttons: ['Reload', 'Quit'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }).then((r) => {
      if (w.isDestroyed()) return;
      if (r.response === 0) w.webContents.reload();
      else { allowQuit = true; app.quit(); }
    });
  });
  w.on('closed', () => { if (win === w) win = null; });
  void w.loadURL(SMOKE ? `${PAGE_URL}?mute=1` : PAGE_URL);
}

function smokeTest(w: BrowserWindow) {
  const log: string[] = [];
  w.webContents.on('console-message', (ev) => { if (ev.level === 'error' || ev.level === 'warning') log.push(`${ev.level}: ${ev.message}`); });
  w.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      const page = await w.webContents.executeJavaScript(`(async () => ({
        title: document.title,
        origin: location.origin,
        bridge: typeof window.kzds === 'object' && window.kzds.version,
        dialogs: [...document.querySelectorAll('.vg-dialog .vg-title, .vg-dialog-title, .vg-frame-title')].map((e) => e.textContent),
        text: document.body.innerText.slice(0, 300),
        config: await fetch('/api/config').then((r) => r.json()),
        kzSites: await fetch('/api/kz/sites').then((r) => r.json()).catch((e) => String(e)),
      }))()`).catch((err) => ({ error: String(err) }));
      process.stdout.write(`KZDS_SMOKE ${JSON.stringify({ url: PAGE_URL, server: serverUrl, version: app.getVersion(), userData: app.getPath('userData'), page, log })}\n`);
      app.quit();
    }, 6000);
  });
}

/** Test runs: remove the settings folders of earlier test runs that have ended. */
async function removeOldSmokeFolders(): Promise<void> {
  const temp = app.getPath('temp');
  let names: string[] = [];
  try { names = await fsp.readdir(temp); } catch { return; }
  for (const n of names) {
    const m = /^kzds-smoke-(\d+)$/.exec(n);
    if (!m || Number(m[1]) === process.pid) continue;
    try { process.kill(Number(m[1]), 0); continue; } catch (err) { if ((err as NodeJS.ErrnoException).code === 'EPERM') continue; }
    await fsp.rm(path.join(temp, n), { recursive: true, force: true }).catch(() => {});
  }
}

ipcMain.handle('kzds:version', () => app.getVersion());
ipcMain.handle('kzds:updateStatus', () => ({ ...update }));
ipcMain.handle('kzds:checkForUpdates', async () => {
  if (!UPDATES) { update.state = PORTABLE ? 'portable' : 'dev'; sendUpdate(); return; }
  checkForUpdates();
});
ipcMain.on('kzds:installUpdate', () => {
  if (!UPDATES || update.state !== 'ready') return;
  void confirmStopExports('update').then(async (ok) => {
    if (!ok) return;
    allowQuit = true;
    await stopAllWork();
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
  });
});
ipcMain.handle('kzds:pickFolder', async (_ev, start?: string) => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], defaultPath: start || undefined });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});
ipcMain.handle('kzds:pickFile', async (_ev, filters?: { name: string; extensions: string[] }[]) => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});
ipcMain.on('kzds:openExternal', (_ev, url: string) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) void shell.openExternal(url);
});

function main() {
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // no spell checking anywhere: nothing to check, and no dictionary download
    session.defaultSession.setSpellCheckerEnabled(false);
    if (SMOKE_AUTO_DIR) void removeOldSmokeFolders();
    try {
      serverPort = await startServer();
      serverUrl = `http://127.0.0.1:${serverPort}/`;
    } catch (err) {
      if (!SMOKE) dialog.showErrorBox(APP_NAME, `The program could not start its local server:\n${String((err as Error)?.message ?? err)}`);
      else process.stdout.write(`KZDS_SMOKE_FAILED ${String((err as Error)?.message ?? err)}\n`);
      app.quit();
      return;
    }
    // the page address is handled here; anything else over http goes out as usual (the page itself
    // only uses its own address). A request that fails reaches the page as a network error
    // (net::ERR_FAILED) instead of an error logged here.
    protocol.handle('http', (req) => {
      const answer = new URL(req.url).origin === PAGE_ORIGIN ? forwardToServer(req) : net.fetch(req, { bypassCustomProtocolHandlers: true });
      return answer.catch(() => Response.error());
    });
    createWindow();
    setupUpdates();
  });
  app.on('window-all-closed', () => app.quit());
  // unfinished videos and kill-zone downloads are stopped and their partial files deleted before
  // the program exits (the page cannot do it any more)
  let cleaned = false;
  app.on('will-quit', (ev) => {
    if (cleaned || (!runningExports() && !(downloadsApi?.activeDownloadCount() ?? 0))) return;
    ev.preventDefault();
    void stopAllWork().finally(() => { cleaned = true; app.quit(); });
  });
}

if (SMOKE) {
  // test runs: own settings folder, so no lock; several may run at once
  main();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  main();
}
