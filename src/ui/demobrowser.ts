// "Open Demo" dialog with two tabs:
//  - kill-zone.net: the match list of the kill-zone pug stats site; "Download and open" fetches the
//    match's HLTV demo into the download folder and opens it.
//  - On this PC: the demos from /api/demos (game folder, demo folders, downloads), sortable,
//    double-click to open. A .dem file dropped anywhere on the window is opened too (mainwindow.ts).
import type { DemoEntry, ServerApiClient } from '../contract/modules.ts';
import { KillZoneApi, type KzJob, type KzMatch, type KzSite } from '../app/kzapi.ts';
import { errorText, formatBytes, formatDate, h, pickDemoFiles, setText } from './dom.ts';
import { button, Dialog, ListView, messageBox, ProgressBar, Tabs } from './widgets.ts';
import { desktop } from './updates.ts';

export interface DemoBrowserOptions {
  api: ServerApiClient;
  onOpen: (d: DemoEntry) => void;
  onSettings: () => void;
  /** Called with a File chosen with the "Browse..." button. */
  onFile: (f: File, sidecar?: File) => void;
}

const TAB_KEY = 'kzds.openDemoTab';
const TAB_KZ = 0;
const TAB_LOCAL = 1;

export class DemoBrowser {
  private dlg: Dialog;
  private tabs: Tabs;
  private opts: DemoBrowserOptions;
  private kz = new KillZoneApi();
  private openBtn: HTMLButtonElement;
  private pageBtn: HTMLButtonElement;
  private browseBtn: HTMLButtonElement;

  // On this PC
  private list: ListView<DemoEntry>;
  private status: HTMLElement;
  private filter: HTMLInputElement;
  private all: DemoEntry[] = [];

  // kill-zone.net
  private sites: KzSite[] = [];
  private site = 'nyc';
  private siteSelect: HTMLSelectElement;
  private kzList: ListView<KzMatch>;
  private kzStatus: HTMLElement;
  private kzFilter: HTMLInputElement;
  private kzProgress: ProgressBar;
  /** Progress bar and Stop button, shown while a download runs. */
  private kzDownloadRow: HTMLElement;
  private kzStop: HTMLButtonElement;
  private kzAll: KzMatch[] = [];
  private kzLoaded = false;
  private downloading = new Map<string, KzJob>(); // "site/id" -> job
  private stops = new Map<string, AbortController>(); // "site/id" -> its Stop

  constructor(opts: DemoBrowserOptions) {
    this.opts = opts;
    this.dlg = new Dialog('Open Demo', { width: 760, height: 520 });

    // ---------------------------------------------------------------- kill-zone.net tab
    this.kzList = new ListView<KzMatch>([
      { key: 'id', title: 'Match', width: 62, value: (m) => `#${m.id}`, sort: (m) => m.id, title_: (m) => m.pageUrl },
      { key: 'date', title: 'Date', width: 128, value: (m) => m.date, sort: (m) => m.date },
      { key: 'map', title: 'Map', value: (m) => m.map, sort: (m) => m.map.toLowerCase() },
      { key: 'score', title: 'Score', width: 70, align: 'center', value: (m) => `${m.scoreA} : ${m.scoreB}`, sort: (m) => m.scoreA + m.scoreB },
      { key: 'server', title: 'Server', width: 110, value: (m) => m.server, sort: (m) => m.server.toLowerCase() },
      { key: 'local', title: 'Demo', width: 96, value: (m) => this.kzState(m), sort: (m) => (m.localFile ? 1 : 0), title_: (m) => this.kzStateTitle(m) },
    ], {
      onSelect: () => this.updateButtons(),
      // a match on this PC opens at once; a download is a deliberate choice
      onActivate: (m) => void (m.localFile ? this.openMatch(m) : this.askDownload(m)),
      emptyText: 'No matches.',
      sortKey: 'id',
      sortAsc: false,
    });
    this.kzList.el.classList.add('demobrowser-list');
    this.kzStatus = h('div.vg-label-dim.demobrowser-status');
    this.kzProgress = new ProgressBar('demobrowser-progress');
    this.kzStop = button('Stop', () => this.stopDownloads(), { cls: 'dlg-btn', title: 'Stop the download' });
    this.kzDownloadRow = h('div.demobrowser-download', { hidden: true }, this.kzProgress.el, this.kzStop);
    this.kzFilter = h('input.vg-input.demobrowser-filter', { type: 'text', placeholder: 'Map or match #' });
    this.kzFilter.addEventListener('input', () => this.applyKzFilter());
    this.siteSelect = h('select.vg-select.demobrowser-site');
    this.siteSelect.addEventListener('change', () => { this.site = this.siteSelect.value; void this.refreshKz(); });
    const kzPanel = h('div.demobrowser-main', null,
      h('div.demobrowser-row', null,
        h('div.vg-field', null, h('label.vg-label', { style: 'width:auto' }, 'Site:'), this.siteSelect),
        h('div.vg-field', null, h('label.vg-label', { style: 'width:auto' }, 'Find:'), this.kzFilter)),
      this.kzList.el,
      this.kzDownloadRow,
      this.kzStatus,
    );

    // ---------------------------------------------------------------- On this PC tab
    this.list = new ListView<DemoEntry>([
      { key: 'name', title: 'Demo', value: (d) => d.name.replace(/\.dem$/i, ''), sort: (d) => d.name.toLowerCase(), title_: (d) => d.path },
      { key: 'map', title: 'Map', width: 130, value: (d) => d.map || '?', sort: (d) => d.map.toLowerCase() },
      { key: 'date', title: 'Date', width: 130, value: (d) => formatDate(d.mtime), sort: (d) => d.mtime },
      { key: 'size', title: 'Size', width: 74, align: 'right', value: (d) => formatBytes(d.size), sort: (d) => d.size },
    ], {
      onSelect: () => this.updateButtons(),
      onActivate: (d) => this.open(d),
      emptyText: 'No demos found.',
      sortKey: 'date',
      sortAsc: false,
    });
    this.list.el.classList.add('demobrowser-list');
    this.status = h('div.vg-label-dim.demobrowser-status');
    this.filter = h('input.vg-input.demobrowser-filter', { type: 'text', placeholder: 'Name or map' });
    this.filter.addEventListener('input', () => this.applyFilter());
    const localPanel = h('div.demobrowser-main', null,
      h('div.vg-field', null, h('label.vg-label', { style: 'width:auto' }, 'Find:'), this.filter),
      this.list.el,
      this.status,
    );

    // ---------------------------------------------------------------- tabs and buttons
    // a demo, or a demo and its .studio.json edits file picked together
    const fileInput = h('input', { type: 'file', accept: '.dem,.json', multiple: true, style: 'display:none' });
    fileInput.addEventListener('change', () => {
      const { dem, sidecar } = pickDemoFiles([...(fileInput.files ?? [])]);
      fileInput.value = '';
      if (dem) { this.close(); opts.onFile(dem, sidecar); }
    });
    this.tabs = new Tabs('demobrowser-tabs');
    this.tabs.add('kill-zone.net', kzPanel, () => this.tabShown(TAB_KZ));
    this.tabs.add('On this PC', localPanel, () => this.tabShown(TAB_LOCAL));

    this.openBtn = button('Open', () => this.activate(), { isDefault: true, cls: 'dlg-btn' });
    this.pageBtn = button('Match page', () => this.showMatchPage(), { cls: 'dlg-btn', title: 'Open the match stats in your web browser' });
    this.browseBtn = button('Browse...', () => fileInput.click(), { cls: 'dlg-btn', title: 'Open a .dem file from anywhere' });
    this.dlg.body.classList.add('demobrowser-body');
    this.dlg.body.insertBefore(this.tabs.el, this.dlg.buttons);
    this.dlg.buttons.append(
      button('Settings...', () => opts.onSettings(), { cls: 'dlg-btn', title: 'Game folder, demo folders, download and video folders' }),
      this.browseBtn,
      this.pageBtn,
      button('Refresh', () => void (this.tabs.active === TAB_KZ ? this.refreshKz(true) : this.refresh()), { cls: 'dlg-btn' }),
      h('span', { style: 'flex:1' }),
      this.openBtn,
      button('Cancel', () => this.close(), { cls: 'dlg-btn' }),
      fileInput,
    );
    const saved = Number(localStorage.getItem(TAB_KEY));
    this.tabs.show(saved === TAB_LOCAL ? TAB_LOCAL : TAB_KZ);
  }

  get isOpen(): boolean { return this.dlg.isOpen; }

  async show(): Promise<void> {
    this.dlg.open();
    if (this.tabs.active === TAB_KZ) {
      this.kzList.el.focus();
      await Promise.all([this.refreshKz(), this.refresh()]);
    } else {
      this.list.el.focus();
      await this.refresh();
    }
  }

  close(): void { this.dlg.close(); }

  /** Reload the "On this PC" list (also after settings change). */
  async refresh(): Promise<void> {
    setText(this.status, 'Looking for demos...');
    try {
      this.all = await this.opts.api.demos();
      this.applyFilter();
    } catch (err) {
      this.all = [];
      this.list.setRows([]);
      setText(this.status, errorText(err));
    }
  }

  private tabShown(idx: number): void {
    localStorage.setItem(TAB_KEY, String(idx));
    if (idx === TAB_KZ && !this.kzLoaded && this.dlg.isOpen) void this.refreshKz();
    this.updateButtons();
  }

  private updateButtons(): void {
    if (!this.openBtn) return; // during construction
    const kzTab = this.tabs.active === TAB_KZ;
    this.pageBtn.hidden = !kzTab;
    this.browseBtn.hidden = kzTab;
    if (kzTab) {
      const m = this.kzList.selected;
      const busy = !!m && this.downloading.has(`${m.site}/${m.id}`);
      setText(this.openBtn, m && !m.localFile ? 'Download and open' : 'Open');
      this.openBtn.disabled = !m || busy;
      this.pageBtn.disabled = !m;
    } else {
      setText(this.openBtn, 'Open');
      this.openBtn.disabled = !this.list.selected;
    }
  }

  private activate(): void {
    if (this.tabs.active === TAB_KZ) {
      if (this.kzList.selected) void this.openMatch(this.kzList.selected);
    } else if (this.list.selected) {
      this.open(this.list.selected);
    }
  }

  private open(d: DemoEntry): void {
    this.close();
    this.opts.onOpen(d);
  }

  private applyFilter(): void {
    const q = this.filter.value.trim().toLowerCase();
    const rows = q ? this.all.filter((d) => d.name.toLowerCase().includes(q) || d.map.toLowerCase().includes(q)) : this.all;
    this.list.setRows(rows, (a, b) => a.path === b.path);
    this.updateButtons();
    const total = this.all.reduce((s, d) => s + d.size, 0);
    setText(this.status, q
      ? `${rows.length} of ${this.all.length} demos match.`
      : `${this.all.length} demo${this.all.length === 1 ? '' : 's'}, ${formatBytes(total)}.`);
  }

  // ---------------------------------------------------------------- kill-zone.net

  private kzState(m: KzMatch): string {
    const job = this.downloading.get(`${m.site}/${m.id}`);
    if (job) {
      if (job.state === 'unpacking') return 'Unpacking...';
      return job.total > 0 ? `${Math.floor((job.received / job.total) * 100)}%` : formatBytes(job.received);
    }
    return m.localFile ? 'On this PC' : '';
  }

  private kzStateTitle(m: KzMatch): string {
    const job = this.downloading.get(`${m.site}/${m.id}`);
    return job && job.state === 'downloading' ? downloadSize(job) : '';
  }

  private siteHost(): string {
    const site = this.sites.find((s) => s.id === this.site);
    try { return site ? new URL(site.url).host : 'kill-zone.net'; } catch { return 'kill-zone.net'; }
  }

  /** The row object for a match in the current list (the list is replaced on every refresh). */
  private currentRow(m: KzMatch): KzMatch | undefined {
    return this.kzAll.find((x) => x.site === m.site && x.id === m.id);
  }

  private async refreshKz(force = false): Promise<void> {
    setText(this.kzStatus, 'Reading the match list...');
    this.kzStatus.title = '';
    try {
      if (!this.sites.length) {
        this.sites = await this.kz.sites();
        this.siteSelect.replaceChildren(...this.sites.map((s) => h('option', { value: s.id }, s.name)));
        if (!this.sites.some((s) => s.id === this.site) && this.sites[0]) this.site = this.sites[0].id;
        this.siteSelect.value = this.site;
        this.siteSelect.disabled = this.sites.length < 2;
      }
      this.kzAll = await this.kz.matches(this.site, force);
      this.kzLoaded = true;
      this.applyKzFilter();
    } catch (err) {
      // keep the rows of the last good read, so a match on this PC can still be opened here
      this.kzLoaded = false;
      if (!this.kzAll.length) this.kzList.setRows([]);
      setText(this.kzStatus, `Could not read the match list from ${this.siteHost()}. Check your internet connection and press Refresh.`);
      this.kzStatus.title = errorText(err);
    }
  }

  private applyKzFilter(): void {
    const q = this.kzFilter.value.trim().toLowerCase().replace(/^#/, '');
    const rows = q ? this.kzAll.filter((m) => m.map.toLowerCase().includes(q) || String(m.id) === q) : this.kzAll;
    this.kzList.setRows(rows, (a, b) => a.site === b.site && a.id === b.id);
    this.updateButtons();
    if (this.downloading.size) return; // the download line stays
    const have = this.kzAll.filter((m) => m.localFile).length;
    this.kzStatus.title = '';
    setText(this.kzStatus, q
      ? `${rows.length} of ${this.kzAll.length} matches.`
      : `${this.kzAll.length} match${this.kzAll.length === 1 ? '' : 'es'} on ${this.siteHost()}${have ? `, ${have} downloaded` : ''}.`);
  }

  private showMatchPage(): void {
    const m = this.kzList.selected;
    if (!m) return;
    const d = desktop();
    if (d) d.openExternal(m.pageUrl);
    else window.open(m.pageUrl, '_blank', 'noopener');
  }

  /** Double-click or Enter on a match that is not on this PC: ask before downloading it. */
  private async askDownload(m: KzMatch): Promise<void> {
    if (this.downloading.has(`${m.site}/${m.id}`)) return;
    const choice = await messageBox('Open Demo', `Download the demo of match #${m.id} (${m.map}) and open it?`, ['Download and open', 'Cancel']);
    if (choice === 0 && this.dlg.isOpen) await this.openMatch(m);
  }

  private async openMatch(m: KzMatch): Promise<void> {
    const key = `${m.site}/${m.id}`;
    if (this.downloading.has(key)) return;
    if (m.localFile) {
      const entry = await this.entryFor(m.localFile, m);
      this.open(entry);
      return;
    }
    const startJob: KzJob = { id: '', site: m.site, match: m.id, state: 'downloading', received: 0, total: 0, file: null, error: null };
    const stop = new AbortController();
    this.downloading.set(key, startJob);
    this.stops.set(key, stop);
    this.kzDownloadRow.hidden = false;
    this.kzStop.disabled = false;
    this.kzProgress.set(0);
    this.updateButtons();
    const ended = () => {
      this.downloading.delete(key);
      this.stops.delete(key);
      this.kzDownloadRow.hidden = this.downloading.size === 0;
      this.applyKzFilter();
    };
    try {
      const file = await this.kz.fetchDemo(m.site, m.id, (job) => {
        if (stop.signal.aborted) return; // "Stopping..." stays until it has stopped
        this.downloading.set(key, job);
        this.kzProgress.set(job.state === 'unpacking' ? 1 : job.total > 0 ? job.received / job.total : 0);
        setText(this.kzStatus, job.state === 'unpacking'
          ? `Unpacking the demo of match #${m.id}...`
          : `Downloading match #${m.id} (${m.map}): ${downloadSize(job)}`);
        this.kzStatus.title = '';
        // the list may have been read again since the download started: update the row shown now
        const row = this.currentRow(m);
        if (row) this.kzList.refreshRow(row);
      }, stop.signal);
      m.localFile = file;
      const row = this.currentRow(m);
      if (row) row.localFile = file;
      ended();
      void this.refresh();
      // open it unless the dialog was closed in the meantime
      if (this.dlg.isOpen) this.open(await this.entryFor(file, m));
    } catch (err) {
      ended();
      // Stop here (AbortError), or the server stopped the job ("Stopped.")
      const stopped = (err as Error)?.name === 'AbortError' || /^stopped\.?$/i.test(errorText(err).trim());
      setText(this.kzStatus, stopped ? `Match #${m.id}: download stopped.` : `Match #${m.id}: ${errorText(err)}`);
    }
  }

  /** Stop button: stops the running downloads (the server deletes their part files). */
  private stopDownloads(): void {
    if (!this.stops.size) return;
    for (const s of this.stops.values()) s.abort();
    this.kzStop.disabled = true;
    setText(this.kzStatus, 'Stopping the download...');
    this.kzStatus.title = '';
  }

  /** The demo list entry for a downloaded file (falls back to what the match list knows). */
  private async entryFor(file: string, m: KzMatch): Promise<DemoEntry> {
    const norm = (p: string) => p.replace(/\//g, '\\').toLowerCase();
    let hit = this.all.find((d) => norm(d.path) === norm(file));
    if (!hit) {
      try { this.all = await this.opts.api.demos(); } catch { /* use the fallback */ }
      hit = this.all.find((d) => norm(d.path) === norm(file));
    }
    return hit ?? { name: file.split(/[\\/]/).pop() ?? file, path: file, size: 0, mtime: Date.now(), map: m.map };
  }
}

/** "12.3 of 87.6 MB" once the size is known (job.total), before that what has arrived ("12.3 MB"). */
export function downloadSize(job: Pick<KzJob, 'received' | 'total'>): string {
  const MB = 1024 * 1024;
  if (!(job.total > 0)) return formatBytes(job.received);
  if (job.total < MB) return `${formatBytes(job.received)} of ${formatBytes(job.total)}`;
  return `${(job.received / MB).toFixed(1)} of ${(job.total / MB).toFixed(1)} MB`;
}
