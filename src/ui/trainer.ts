// The Trainer window: Steam sign-in and which player of the open demo is the signed-in account
// (docs/DESIGN.md, "Steam sign-in"). The review itself comes with the Trainer screen.
// Watching demos, Clips, Edit and Export never need any of this.
import type { StudioApp } from '../app/app.ts';
import { SteamApi, type SiteStats, type SteamStatus } from '../app/steamapi.ts';
import { aimTable } from '../trainer/sitestats.ts';
import { findSignedInPlayer, type WhoResult } from '../trainer/who.ts';
import { clear, errorText, h } from './dom.ts';
import { desktop } from './updates.ts';
import { button, Dialog } from './widgets.ts';

/** Shown under the sign-in button, word for word. */
export const SIGN_IN_NOTE = 'Opens steamcommunity.com in your browser. This program never sees your password.';

let open: Dialog | null = null;

/** What the Trainer can do with the open demo for the signed-in account. */
export type TrainerDemoState =
  | { kind: 'no-demo' }
  | { kind: 'asking-site' }
  | { kind: 'site-error'; message: string }
  | WhoResult;

/** Finds the signed-in player in the open demo; asks kill-zone.net only when the demo has no
 *  Steam IDs. */
export async function trainerDemoState(app: StudioApp, steamId64: string, steam: SteamApi, onAsking?: () => void): Promise<TrainerDemoState> {
  const tl = app.timeline;
  if (!tl) return { kind: 'no-demo' };
  const first = findSignedInPlayer(tl.players, steamId64);
  if (first.kind !== 'no-steam-ids') return first;
  onAsking?.();
  try {
    const path = app.state.demoPath && /[\\/]/.test(app.state.demoPath) ? app.state.demoPath : null;
    const players = [...new Set(tl.players.filter((p) => !p.isBot).flatMap((p) => [p.name, ...p.names.map((n) => n.name)]))];
    const r = await steam.siteLink({ name: tl.info.fileName, map: tl.info.mapName, path, players });
    return findSignedInPlayer(tl.players, steamId64, r.link ?? r.reason);
  } catch (err) {
    return { kind: 'site-error', message: `This demo has no Steam IDs, and ${errorText(err).replace(/^./, (c) => c.toLowerCase())}` };
  }
}

/** What kill-zone.net gave for the demo, in one or two lines. The Trainer never needs it. */
export function siteLines(s: SiteStats | 'reading' | { error: string }): string[] {
  if (s === 'reading') return ['Reading kill-zone.net...'];
  if ('error' in s) return [`kill-zone.net: ${s.error} The review works without it.`];
  const out: string[] = [];
  if (s.match) {
    let t = `kill-zone.net: match ${s.match.id}`;
    if (s.player) {
      const aim = aimTable(s.player.page);
      t += ` and your player page${'rows' in aim && aim.note ? ` (Aim: ${aim.note.replace(/\.$/, '').toLowerCase()})` : ''}`;
    }
    out.push(t + '.');
  }
  out.push(...s.problems);
  return out;
}

function demoLines(s: TrainerDemoState): [string, string] {
  switch (s.kind) {
    case 'no-demo': return ['Open a demo to review it.', ''];
    case 'asking-site': return ['This demo has no Steam IDs. Asking kill-zone.net which player you are...', ''];
    case 'site-error': return [s.message, 'Try again when the connection works. Demos that have Steam IDs open without it.'];
    case 'found': return [`You are ${s.name} in this demo.`, s.detail];
    case 'not-in-demo': return ['You are not in this demo, so there is no review for it.', s.detail];
    case 'no-steam-ids': return ['This demo has no Steam IDs, so the Trainer cannot tell which player you are.', s.detail];
  }
}

export function openTrainer(app: StudioApp, steam = new SteamApi()): void {
  open?.close();
  const dlg = new Dialog('Trainer', { width: 480, onClose: () => { stop(); if (open === dlg) open = null; } });
  open = dlg;
  const content = h('div');
  dlg.body.insertBefore(content, dlg.buttons);
  dlg.buttons.append(button('Close', () => { stop(); dlg.close(); }, { isDefault: true, cls: 'dlg-btn' }));

  let poll: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let demo: TrainerDemoState | null = null;
  let demoFor: unknown = null;   // the timeline `demo` was worked out for
  let site: SiteStats | 'reading' | { error: string } | null = null;
  let siteFor: unknown = null;   // the timeline `site` was read for
  const stop = () => { closed = true; if (poll) clearTimeout(poll); poll = null; offTimeline(); };
  const offTimeline = app.on('timeline', () => { demo = null; site = null; void refresh(); });

  const line = (text: string, dim = false) => h(dim ? 'div.vg-label-dim' : 'div.vg-label', { style: 'margin:0 0 8px' }, text);

  const render = (s: SteamStatus | null, error = '') => {
    clear(content);
    if (error) content.append(line(error));
    if (!s) return;
    if (s.result && s.result.code !== 'signed-in') content.append(line(s.result.message));
    if (s.waiting) {
      content.append(
        line('Waiting for Steam. Finish signing in in your browser, then come back here.'),
        h('div', { style: 'margin:0 0 8px' }, button('Cancel sign-in', () => void act(() => steam.cancel()))),
      );
      return;
    }
    if (!s.steamId64) {
      content.append(
        line('Sign in with Steam to see the review of your own play. Only your own Trainer opens.'),
        h('div', { style: 'margin:0 0 4px' }, button('Sign in through Steam', () => void signIn())),
        line(SIGN_IN_NOTE, true),
        line('Watching demos, Clips, Edit and Export work without signing in.', true),
      );
      return;
    }
    content.append(
      line(`Signed in with Steam as ${s.steamId}.`),
      h('div', { style: 'margin:0 0 12px' }, button('Sign out', () => void act(() => steam.signOut()), { title: 'Forget the saved Steam ID' })),
    );
    if (demo) {
      const [text, detail] = demoLines(demo);
      content.append(line(text));
      if (detail) content.append(line(detail, true));
    }
    if (site) for (const t of siteLines(site)) content.append(line(t, true));
  };

  const refresh = async (): Promise<void> => {
    if (closed) return;
    let s: SteamStatus;
    try { s = await steam.status(); } catch (err) { render(null, errorText(err)); return; }
    if (closed) return;
    if (s.steamId64 && !s.waiting && (!demo || demoFor !== app.timeline)) {
      demoFor = app.timeline;
      demo = await trainerDemoState(app, s.steamId64, steam, () => { demo = { kind: 'asking-site' }; render(s); });
      if (closed) return;
    }
    if (!s.steamId64) { demo = null; site = null; }
    render(s);
    // kill-zone.net is read when the Trainer opens, once per demo, and only for a demo you are in
    const tl = app.timeline;
    if (demo?.kind === 'found' && tl && siteFor !== tl) {
      siteFor = tl;
      site = 'reading';
      render(s);
      const path = app.state.demoPath && /[\\/]/.test(app.state.demoPath) ? app.state.demoPath : null;
      const players = [...new Set(tl.players.filter((p) => !p.isBot).flatMap((p) => [p.name, ...p.names.map((n) => n.name)]))];
      try {
        site = await steam.siteStats({ name: tl.info.fileName, map: tl.info.mapName, path, players, me: demo.name });
      } catch (err) { site = { error: errorText(err) }; }
      if (closed || siteFor !== tl) return;
      render(s);
    }
    if (s.waiting) poll = setTimeout(() => void refresh(), 1000);
  };

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (err) { render(null, errorText(err)); return; }
    demo = null;
    site = null;
    siteFor = null;
    await refresh();
  };

  const signIn = async () => {
    try {
      const { url } = await steam.signIn();
      const d = desktop();
      if (d) d.openExternal(url);
      else window.open(url, '_blank', 'noopener');
    } catch (err) { render(null, errorText(err)); return; }
    await refresh();
  };

  dlg.open();
  void refresh();
}
