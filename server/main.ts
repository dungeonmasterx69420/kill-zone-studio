// Kill-Zone Demo Studio without the installer: serves the built app (dist/) and the local API on
// http://127.0.0.1:27080 and opens it in a Microsoft Edge app window.
//   node server/main.ts [--no-open] [--port 27080] [--build] [--no-build] [--stay]
// The port can also come from KZDS_PORT (.env); --port wins.
// --no-open  do not open Edge
// --build    rebuild dist/ first (otherwise only when it is missing or older than the sources)
// --no-build never build (API only when dist/ is missing; used by test/ui-export.ts)
// --stay     keep running after the last app window closed (default: quit 10 s after it)
import './env.ts';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { promises as fsp, existsSync, createReadStream, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { handleApi, pageEvents } from './api.ts';
import { activeExportCount, cancelAllExports, cleanStaleExports } from './export.ts';
import { cleanStaleDownloads, stopAllDownloads } from './sources/killzone.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const portArg = args.indexOf('--port');
const PORT = portArg >= 0 ? Number(args[portArg + 1]) : Number(process.env.KZDS_PORT) || 27080;
const HOST = '127.0.0.1';
const URL_BASE = `http://${HOST}:${PORT}/`;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function build(): void {
  console.log('Building the app (npx vite build)...');
  const r = spawnSync('npx vite build', { cwd: ROOT, stdio: 'inherit', shell: true });
  if (r.status !== 0 || !existsSync(path.join(DIST, 'index.html'))) {
    console.error('The build failed; see the messages above.');
    process.exit(1);
  }
}

/** Newest modification time of the files the build is made from (src/, index.html, configs). */
function newestSource(): number {
  let newest = 0;
  const visit = (p: string) => {
    let st;
    try { st = statSync(p); } catch { return; }
    if (st.isDirectory()) { for (const n of readdirSync(p)) visit(path.join(p, n)); }
    else newest = Math.max(newest, st.mtimeMs);
  };
  for (const p of ['src', 'public', 'index.html', 'vite.config.ts', 'package.json', 'tsconfig.json']) visit(path.join(ROOT, p));
  return newest;
}

function distIsCurrent(): boolean {
  try { return statSync(path.join(DIST, 'index.html')).mtimeMs >= newestSource(); } catch { return false; }
}

/** True when `file` is `dir` itself or inside it (a sibling such as dist-electron is not). */
function insideDir(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end();
    return;
  }
  const url = new URL(req.url ?? '/', URL_BASE);
  let rel: string;
  try { rel = decodeURIComponent(url.pathname); } catch { rel = '/'; }
  // an encoded "\" or NUL is never part of a real file name here
  if (rel.includes('\\') || rel.includes('\0')) { res.statusCode = 403; res.end(); return; }
  let file = path.resolve(DIST, '.' + rel);
  if (!insideDir(DIST, file)) { res.statusCode = 403; res.end(); return; }
  let st = await fsp.stat(file).catch(() => null);
  if (st?.isDirectory()) { file = path.join(file, 'index.html'); st = await fsp.stat(file).catch(() => null); }
  if (!st || !st.isFile()) {
    // unknown paths without an extension get the app (single page)
    if (path.extname(rel)) { res.statusCode = 404; res.end('Not found'); return; }
    file = path.join(DIST, 'index.html');
    st = await fsp.stat(file).catch(() => null);
    if (!st) { res.statusCode = 500; res.end('dist/index.html is missing: run "npx vite build"'); return; }
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Content-Length', String(st.size));
  // hashed build assets never change; index.html must be re-read after a rebuild
  res.setHeader('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (req.method === 'HEAD') { res.end(); return; }
  await new Promise<void>((resolve) => {
    const s = createReadStream(file);
    s.on('error', () => { res.destroy(); resolve(); });
    s.on('end', () => resolve());
    s.pipe(res);
  });
}

/** Opens the app in an Edge app window (falls back to the default browser). */
function openWindow(): void {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  const edge = candidates.find((p) => existsSync(p));
  const appArgs = [`--app=${URL_BASE}`, '--window-size=1440,900'];
  console.log(`Opening ${edge ? `"${edge}"` : 'msedge'} ${appArgs.join(' ')}`);
  const child = edge
    ? spawn(edge, appArgs, { detached: true, stdio: 'ignore' })
    : spawn('cmd.exe', ['/d', '/c', 'start', '""', 'msedge', ...appArgs], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
  child.on('error', () => {
    spawn('cmd.exe', ['/d', '/c', 'start', '""', URL_BASE], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
  });
  child.unref();
}

/** Is a Kill-Zone Demo Studio server already answering on the port? */
async function ourServerRunning(): Promise<boolean> {
  try {
    const r = await fetch(`${URL_BASE}api/config`, { signal: AbortSignal.timeout(2000) });
    const j = await r.json() as { gameDir?: string };
    return r.ok && typeof j.gameDir === 'string';
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  if (!flag('--no-build') && (flag('--build') || !distIsCurrent())) build();

  const server = http.createServer((req, res) => {
    handleApi(req, res).then(async (handled) => {
      if (!handled) await serveStatic(req, res);
    }).catch((err) => {
      console.error('Request failed:', err);
      if (!res.headersSent) { res.statusCode = 500; res.end(); }
    });
  });
  server.requestTimeout = 0; // exports and big demos can take a while

  server.on('error', async (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      if (await ourServerRunning()) {
        console.log(`Kill-Zone Demo Studio is already running at ${URL_BASE}`);
        if (!flag('--no-open')) openWindow();
        process.exit(0);
      }
      console.error(`Port ${PORT} is used by another program. Start with --port <number> to use another port.`);
      process.exit(1);
    }
    console.error(err);
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    // partial videos and downloads that never finished (program closed by force or crashed)
    void cleanStaleExports();
    void cleanStaleDownloads();
    console.log(`Kill-Zone Demo Studio is running at ${URL_BASE}`);
    console.log('Close the app window to quit (or press Ctrl+C here).');
    if (!flag('--no-open')) openWindow();
  });

  // quit when the last app window has been closed for 10 s (unless an export is still running);
  // a kill-zone download still running is stopped and its partial files deleted
  if (!flag('--stay')) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    pageEvents.onChange = (open) => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (open > 0) return;
      const check = () => {
        if (activeExportCount() > 0) { timer = setTimeout(check, 10_000); return; }
        console.log('The app window was closed; Kill-Zone Demo Studio stops.');
        void stopAllDownloads().finally(() => process.exit(0));
      };
      timer = setTimeout(check, 10_000);
    };
  }

  // Ctrl+C or closing the console window: unfinished videos and downloads are deleted first (a
  // second Ctrl+C quits at once)
  for (const sig of ['SIGINT', 'SIGHUP'] as const) {
    process.once(sig, () => {
      console.log('Kill-Zone Demo Studio stops.');
      void Promise.all([cancelAllExports().catch(() => 0), stopAllDownloads().catch(() => 0)]).finally(() => process.exit(0));
    });
  }
}

void main();
