// "Server files" window: the files the demo's server required that are missing (with what is shown
// in their place and why they are not there) and the files fetched while the demo opened.
import type { ServerFilesReport } from '../app/serverfiles.ts';
import { formatBytes, h } from './dom.ts';
import { button, Dialog } from './widgets.ts';

let open: Dialog | null = null;

export function openServerFiles(report: ServerFilesReport): void {
  open?.close();
  const dlg = new Dialog('Server files', { width: 640, onClose: () => { if (open === dlg) open = null; } });
  open = dlg;
  const parts: (Node | null)[] = [
    h('div.vg-label-dim.sf-line', null, report.address ? `Download address in the demo: ${report.address}` : 'The demo names no download address.'),
  ];
  if (report.missing.length) {
    parts.push(
      h('div.vg-label.sf-head', null, `Missing (${report.missing.length})`),
      h('div.vg-list.sf-list', null,
        h('div.vg-list-header', null, h('span.sf-file', null, 'File'), h('span.sf-instead', null, 'In its place'), h('span.sf-why', null, 'Why')),
        ...report.missing.map((f) => h('div.vg-list-row', null,
          h('span.sf-file', { title: f.path }, f.path), h('span.sf-instead', { title: f.standIn }, f.standIn), h('span.sf-why', { title: f.why }, f.why))),
      ),
    );
  }
  if (report.fetched.length) {
    const total = report.fetched.reduce((sum, f) => sum + f.bytes, 0);
    parts.push(
      h('div.vg-label.sf-head', null, `Fetched (${report.fetched.length}, ${formatBytes(total)})`),
      h('div.vg-list.sf-list', null,
        ...report.fetched.map((f) => h('div.vg-list-row', null, h('span.sf-file', { title: f.path }, f.path), h('span.num.sf-size', null, formatBytes(f.bytes)))),
      ),
    );
  }
  if (!report.missing.length && !report.fetched.length) parts.push(h('div.vg-label.sf-head', null, 'Every file the server required is on this PC.'));
  dlg.body.insertBefore(h('div.sf-body', null, ...parts), dlg.buttons);
  dlg.buttons.append(button('Close', () => dlg.close(), { isDefault: true, cls: 'dlg-btn' }));
  dlg.open();
}
