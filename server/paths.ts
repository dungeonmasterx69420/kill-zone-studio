// Where the program keeps its own files.
// Development (npm run dev / node server/main.ts): everything under <project>/data.
// Installed program (Electron): electron/main.ts sets KZDS_DATA_DIR to the per-user app data folder
// (%APPDATA%\Kill-Zone Demo Studio) before loading the server, and passes Windows' real Videos and
// Downloads folders in KZDS_VIDEOS_DIR / KZDS_DOWNLOADS_DIR (they follow a moved or OneDrive folder).
import path from 'node:path';
import os from 'node:os';

export const APP_NAME = 'Kill-Zone Demo Studio';

const PROJECT_ROOT = path.resolve(import.meta.dirname ?? '.', '..');
const installed = !!process.env.KZDS_DATA_DIR;

/** Writable folder for settings, temp files and the download index. */
export const DATA_DIR = process.env.KZDS_DATA_DIR || path.join(PROJECT_ROOT, 'data');

/** Default folder for exported videos: Videos\Kill-Zone Demo Studio. */
export const DEFAULT_OUTPUT_DIR = path.join(process.env.KZDS_VIDEOS_DIR || path.join(os.homedir(), 'Videos'), APP_NAME);

/** Default folder for demos downloaded from match sites: Downloads\Kill-Zone Demo Studio when
 *  installed (OneDrive folder backup does not sync Downloads, and HLTV demos are about 100 MB each). */
export const DEFAULT_DOWNLOAD_DIR = installed
  ? path.join(process.env.KZDS_DOWNLOADS_DIR || path.join(os.homedir(), 'Downloads'), APP_NAME)
  : path.join(PROJECT_ROOT, 'data', 'demos');
