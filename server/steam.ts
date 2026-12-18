// Steam sign-in for the Trainer (OpenID 2.0, no Steam Web API key).
//
// The page asks for a sign-in (POST /api/steam/signin) and opens the address it gets in the
// player's own browser. Steam's page asks for the password there; this program never sees it.
// Steam sends the browser back to GET /api/steam/return on this server, the one route another
// site may reach, and only while a sign-in is waiting. The reply is checked, confirmed with Steam
// (check_authentication) and only the SteamID64 is kept, in <data>/steam-account.json, until the
// player signs out. Nothing else from Steam is kept.
//
// Never written anywhere (log, error text, file): the reply, its address, cookies or tokens.
// The SteamID decides whose Trainer opens. That is a rule of the app, not security: the code is
// open source and the demos are public. See docs/DESIGN.md, "Steam sign-in".
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.ts';
import { steamIdFrom64 } from '../src/core/steamid.ts';

export const STEAM_LOGIN = 'https://steamcommunity.com/openid/login';
const OPENID_NS = 'http://specs.openid.net/auth/2.0';
const IDENTIFIER_SELECT = 'http://specs.openid.net/auth/2.0/identifier_select';
/** The only form a Steam claimed id may have. */
const CLAIMED_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656119\d{10})$/;
/** Fields Steam must have signed: without them a reply could be changed on the way. */
const MUST_BE_SIGNED = ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce', 'assoc_handle'];
export const RETURN_PATH = '/api/steam/return';
/** A sign-in waits this long for Steam's reply. */
export const WAIT_MS = 10 * 60_000;
const CHECK_TIMEOUT_MS = 15_000;

const ACCOUNT_FILE = path.join(DATA_DIR, 'steam-account.json');

export type SignInResult = 'signed-in' | 'cancelled' | 'expired' | 'offline' | 'failed';
export interface SteamStatus {
  /** SteamID64 of the signed-in player, or null. */
  steamId64: string | null;
  /** The same account as "STEAM_0:Y:Z", the form demos use. */
  steamId: string | null;
  /** A sign-in is waiting for Steam's reply. */
  waiting: boolean;
  /** How the last sign-in ended (until the next one starts), with a sentence for the page. */
  result: { code: SignInResult; message: string } | null;
}

const MESSAGES: Record<SignInResult, string> = {
  'signed-in': 'Signed in with Steam.',
  cancelled: 'Sign-in cancelled. Nothing was saved.',
  expired: 'The sign-in took longer than 10 minutes and was stopped. Try again.',
  offline: 'Steam could not be reached to confirm the sign-in. Check your internet connection and try again.',
  failed: 'Steam did not confirm the sign-in, so nothing was saved. Try again.',
};

interface Waiting { state: string; returnTo: string; expires: number }
let waiting: Waiting | null = null;
let last: SignInResult | null = null;
/** response_nonce values already accepted (a reply is good once). */
const usedNonces = new Set<string>();

/** Tests: forget the waiting sign-in, the last result and the used nonces. */
export function resetSteamForTests(): void { waiting = null; last = null; usedNonces.clear(); }

function expireWaiting(now = Date.now()): void {
  if (waiting && now > waiting.expires) { waiting = null; last = 'expired'; }
}

/** True while a sign-in waits for Steam's reply: server/api.ts then lets Steam's redirect reach
 *  RETURN_PATH from another site. */
export function steamReturnWaiting(): boolean {
  expireWaiting();
  return !!waiting;
}

/** Starts a sign-in: a new one-time state (any earlier sign-in that still waits is dropped) and
 *  the Steam address to open. `base` is this server's own address as the player's browser
 *  reaches it, e.g. "http://127.0.0.1:52344". */
export function startSignIn(base: string, now = Date.now()): { url: string; expires: number } {
  const state = randomBytes(24).toString('hex');
  const returnTo = `${base}${RETURN_PATH}?state=${state}`;
  waiting = { state, returnTo, expires: now + WAIT_MS };
  last = null;
  const q = new URLSearchParams({
    'openid.ns': OPENID_NS,
    'openid.mode': 'checkid_setup',
    'openid.return_to': returnTo,
    'openid.realm': `${base}/`,
    'openid.identity': IDENTIFIER_SELECT,
    'openid.claimed_id': IDENTIFIER_SELECT,
  });
  return { url: `${STEAM_LOGIN}?${q}`, expires: waiting.expires };
}

/** Stops a waiting sign-in (the player pressed Cancel in the app). */
export function cancelSignIn(): void {
  if (waiting) { waiting = null; last = 'cancelled'; }
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Sends the reply back to Steam to ask whether Steam really sent it. */
export type SteamCheck = (body: URLSearchParams) => Promise<string>;
const askSteam: SteamCheck = async (body) => {
  const r = await fetch(STEAM_LOGIN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Kill-Zone-Demo-Studio' },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
};

export type ReturnOutcome =
  /** No sign-in waits, or the reply is not for it (wrong or missing state): nothing changes. */
  | 'not-waiting'
  | SignInResult;

/** Handles Steam's reply (the query of RETURN_PATH). Any reply carrying the waiting state ends
 *  that sign-in, whatever it says: the state is good once. Only a reply Steam confirms saves the
 *  SteamID. Throws nothing and never puts the reply in an error. */
export async function finishSignIn(q: URLSearchParams, check: SteamCheck = askSteam, now = Date.now()): Promise<ReturnOutcome> {
  expireWaiting(now);
  const w = waiting;
  const state = q.get('state') ?? '';
  if (!w || !sameText(state, w.state)) return 'not-waiting';
  waiting = null;
  const end = (r: SignInResult): SignInResult => { last = r; return r; };

  const mode = q.get('openid.mode');
  if (mode === 'cancel') return end('cancelled');
  if (mode !== 'id_res') return end('failed');
  if (q.get('openid.ns') !== OPENID_NS) return end('failed');
  if (q.get('openid.op_endpoint') !== STEAM_LOGIN) return end('failed');
  if (q.get('openid.return_to') !== w.returnTo) return end('failed');
  const claimed = q.get('openid.claimed_id') ?? '';
  const id = CLAIMED_ID.exec(claimed);
  if (!id || q.get('openid.identity') !== claimed) return end('failed');
  const nonce = q.get('openid.response_nonce') ?? '';
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ./.test(nonce) || usedNonces.has(nonce)) return end('failed');
  const signed = (q.get('openid.signed') ?? '').split(',');
  if (!MUST_BE_SIGNED.every((f) => signed.includes(f)) || !q.get('openid.sig')) return end('failed');

  // ask Steam: the same fields, with the mode changed
  const body = new URLSearchParams();
  for (const [k, v] of q) if (k.startsWith('openid.')) body.append(k, v);
  body.set('openid.mode', 'check_authentication');
  let answer: string;
  try { answer = await check(body); } catch { return end('offline'); }
  const lines = new Map(answer.split('\n').map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] as const; }));
  if (lines.get('ns') !== OPENID_NS || lines.get('is_valid') !== 'true') return end('failed');

  usedNonces.add(nonce);
  try { await saveAccount(id[1]); } catch { return end('failed'); }
  return end('signed-in');
}

// ------------------------------------------------------------------ the saved account

export async function readAccount(): Promise<string | null> {
  try {
    const j = JSON.parse(await fsp.readFile(ACCOUNT_FILE, 'utf8')) as { steamId64?: unknown };
    return typeof j.steamId64 === 'string' && /^7656119\d{10}$/.test(j.steamId64) ? j.steamId64 : null;
  } catch { return null; }
}

async function saveAccount(steamId64: string): Promise<void> {
  const file = ACCOUNT_FILE;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ steamId64 }) + '\n');
  await fsp.rename(tmp, file);
}

export async function signOut(): Promise<void> {
  waiting = null;
  last = null;
  await fsp.rm(ACCOUNT_FILE, { force: true });
}

export async function steamStatus(): Promise<SteamStatus> {
  expireWaiting();
  const id = await readAccount();
  return { steamId64: id, steamId: steamIdFrom64(id), waiting: !!waiting, result: last ? { code: last, message: MESSAGES[last] } : null };
}

// ------------------------------------------------------------------ routes

/** The address the player's browser reaches this server at: the socket's own address and port
 *  (the page itself may be shown at another address, e.g. http://kzds.localhost in the program). */
export function serverBase(req: IncomingMessage): string {
  const a = req.socket.localAddress ?? '127.0.0.1';
  const host = a === '::1' ? '[::1]' : a.replace(/^::ffff:/, '');
  return `http://${host}:${req.socket.localPort}`;
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

const PAGE_TEXT: Record<ReturnOutcome, [string, string]> = {
  'signed-in': ['Signed in', 'You are signed in to Kill-Zone Demo Studio. You can close this tab and go back to the program.'],
  cancelled: ['Sign-in cancelled', 'Nothing was saved. You can close this tab.'],
  expired: ['Sign-in expired', 'The sign-in took too long. Close this tab and start again in the program.'],
  offline: ['Not signed in', 'Steam could not be reached to confirm the sign-in. Close this tab and try again in the program.'],
  failed: ['Not signed in', 'Steam did not confirm the sign-in, so nothing was saved. Close this tab and try again in the program.'],
  'not-waiting': ['No sign-in is waiting', 'Start the sign-in from Kill-Zone Demo Studio. You can close this tab.'],
};

/** The page Steam's redirect lands on. It removes the reply from the address bar, so the tab does
 *  not keep showing it, and sends no referrer if the player clicks anywhere. */
function returnPage(res: ServerResponse, outcome: ReturnOutcome) {
  const [title, text] = PAGE_TEXT[outcome];
  res.statusCode = outcome === 'not-waiting' ? 409 : 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'sha256-" + REPLACE_SCRIPT_HASH + "'; style-src 'unsafe-inline'");
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} - Kill-Zone Demo Studio</title>
<style>body{font:15px/1.5 Tahoma,Verdana,sans-serif;background:#4c5844;color:#d8ded3;margin:0;display:grid;place-items:center;min-height:100vh}main{background:#3e4637;border:1px solid #292c21;padding:20px 28px;max-width:420px}h1{font-size:17px;margin:0 0 8px;color:#fff}</style>
</head><body><main><h1>${title}</h1><p>${text}</p></main>${REPLACE_SCRIPT}</body></html>`);
}
const REPLACE_SCRIPT_BODY = `history.replaceState(null,'','${RETURN_PATH}')`;
const REPLACE_SCRIPT = `<script>${REPLACE_SCRIPT_BODY}</script>`;
const REPLACE_SCRIPT_HASH = createHash('sha256').update(REPLACE_SCRIPT_BODY).digest('base64');

/** GET /api/steam, POST /api/steam/signin, POST /api/steam/cancel, POST /api/steam/signout,
 *  GET /api/steam/return (Steam's redirect). */
export async function steamRoutes(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== '/api/steam' && !url.pathname.startsWith('/api/steam/')) return false;
  if (url.pathname === RETURN_PATH) {
    if (req.method !== 'GET') { json(res, 405, { error: 'GET only' }); return true; }
    // never logged and never put in an error: the query is Steam's reply
    returnPage(res, await finishSignIn(url.searchParams));
    return true;
  }
  if (url.pathname === '/api/steam') {
    json(res, 200, await steamStatus());
    return true;
  }
  if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
  // JSON only, so a page on another site cannot send these without a CORS preflight
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) { json(res, 415, { error: 'The body must be JSON (Content-Type: application/json)' }); return true; }
  switch (url.pathname) {
    case '/api/steam/signin':
      json(res, 200, startSignIn(serverBase(req)));
      return true;
    case '/api/steam/cancel':
      cancelSignIn();
      json(res, 200, await steamStatus());
      return true;
    case '/api/steam/signout':
      await signOut();
      json(res, 200, await steamStatus());
      return true;
  }
  json(res, 404, { error: 'unknown endpoint' });
  return true;
}
