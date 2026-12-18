// Steam sign-in (server/steam.ts): the address sent to Steam, every check on Steam's reply, the
// saved account, and the one route another site may reach (server/api.ts). Steam is never
// contacted: the check with Steam is a made-up answer.  node test/steam-signin.test.ts
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// the server keeps its files under KZDS_DATA_DIR: point it at a folder of this run before it loads
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'kzds-steam-test-'));
process.env.KZDS_DATA_DIR = dataDir;
process.env.KZDS_KZ_OFFLINE = '1';
const steam = await import('../server/steam.ts');
const api = await import('../server/api.ts');
after(() => rmSync(dataDir, { recursive: true, force: true }));

const BASE = 'http://127.0.0.1:52344';
const ID64 = '76561198000000001';
const CLAIMED = `https://steamcommunity.com/openid/id/${ID64}`;
const ACCOUNT = path.join(dataDir, 'steam-account.json');

/** Starts a sign-in and builds the reply Steam would send for it. */
function begin(over: Record<string, string | null> = {}, now = Date.now()) {
  const { url } = steam.startSignIn(BASE, now);
  const sent = new URL(url).searchParams;
  const returnTo = sent.get('openid.return_to')!;
  const state = new URL(returnTo).searchParams.get('state')!;
  const reply: Record<string, string | null> = {
    state,
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'id_res',
    'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
    'openid.claimed_id': CLAIMED,
    'openid.identity': CLAIMED,
    'openid.return_to': returnTo,
    'openid.response_nonce': `2026-12-18T10:00:00Z${Math.random().toString(36).slice(2)}`,
    'openid.assoc_handle': '1234567890',
    'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
    'openid.sig': 'c2lnbmF0dXJl',
    ...over,
  };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(reply)) if (v !== null) q.set(k, v);
  return { url, sent, state, q };
}
const valid = async () => 'ns:http://specs.openid.net/auth/2.0\nis_valid:true\n';
const invalid = async () => 'ns:http://specs.openid.net/auth/2.0\nis_valid:false\n';

test('the address sent to Steam: checkid_setup, our realm, a return address with a fresh state', () => {
  steam.resetSteamForTests();
  const a = begin(), b = begin();
  assert.ok(a.url.startsWith('https://steamcommunity.com/openid/login?'));
  assert.equal(a.sent.get('openid.ns'), 'http://specs.openid.net/auth/2.0');
  assert.equal(a.sent.get('openid.mode'), 'checkid_setup');
  assert.equal(a.sent.get('openid.realm'), `${BASE}/`);
  assert.equal(a.sent.get('openid.identity'), 'http://specs.openid.net/auth/2.0/identifier_select');
  assert.equal(a.sent.get('openid.claimed_id'), 'http://specs.openid.net/auth/2.0/identifier_select');
  assert.match(a.sent.get('openid.return_to')!, /^http:\/\/127\.0\.0\.1:52344\/api\/steam\/return\?state=[0-9a-f]{48}$/);
  assert.notEqual(a.state, b.state);
});

test('a confirmed reply saves only the SteamID64, and the state works once', async () => {
  steam.resetSteamForTests();
  const r = begin();
  let asked: URLSearchParams | null = null;
  assert.equal(await steam.finishSignIn(r.q, async (body) => { asked = body; return valid(); }), 'signed-in');
  // Steam is asked with the same fields and mode check_authentication
  assert.equal(asked!.get('openid.mode'), 'check_authentication');
  assert.equal(asked!.get('openid.sig'), 'c2lnbmF0dXJl');
  assert.equal(asked!.get('openid.claimed_id'), CLAIMED);
  assert.equal(asked!.has('state'), false);
  assert.deepEqual(JSON.parse(readFileSync(ACCOUNT, 'utf8')), { steamId64: ID64 });
  const st = await steam.steamStatus();
  assert.equal(st.steamId64, ID64);
  assert.equal(st.steamId, 'STEAM_0:1:19867136');
  assert.equal(st.waiting, false);
  assert.equal(st.result?.code, 'signed-in');
  // the same reply again: no sign-in waits any more
  assert.equal(await steam.finishSignIn(r.q, valid), 'not-waiting');
  await steam.signOut();
  assert.equal(existsSync(ACCOUNT), false);
  assert.equal((await steam.steamStatus()).steamId64, null);
});

test('a reply with a wrong or missing state changes nothing', async () => {
  steam.resetSteamForTests();
  const r = begin();
  const wrong = new URLSearchParams(r.q);
  wrong.set('state', 'f'.repeat(48));
  assert.equal(await steam.finishSignIn(wrong, valid), 'not-waiting');
  wrong.delete('state');
  assert.equal(await steam.finishSignIn(wrong, valid), 'not-waiting');
  assert.equal(steam.steamReturnWaiting(), true);
  assert.equal(await steam.finishSignIn(r.q, valid), 'signed-in');
  await steam.signOut();
});

test('every check on the reply: each bad field ends the sign-in and saves nothing', async () => {
  const bad: [string, Record<string, string | null>][] = [
    ['mode error', { 'openid.mode': 'error' }],
    ['other namespace', { 'openid.ns': 'http://openid.net/signon/1.1' }],
    ['other op_endpoint', { 'openid.op_endpoint': 'https://steamcommunity.com.evil.example/openid/login' }],
    ['other return_to', { 'openid.return_to': `${BASE}/api/steam/return?state=0` }],
    ['claimed id over http', { 'openid.claimed_id': `http://steamcommunity.com/openid/id/${ID64}`, 'openid.identity': `http://steamcommunity.com/openid/id/${ID64}` }],
    ['claimed id on another host', { 'openid.claimed_id': `https://evil.example/openid/id/${ID64}`, 'openid.identity': `https://evil.example/openid/id/${ID64}` }],
    ['claimed id not a SteamID64', { 'openid.claimed_id': 'https://steamcommunity.com/openid/id/123', 'openid.identity': 'https://steamcommunity.com/openid/id/123' }],
    ['claimed id with a tail', { 'openid.claimed_id': `${CLAIMED}/x`, 'openid.identity': `${CLAIMED}/x` }],
    ['identity differs', { 'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000003' }],
    ['no nonce', { 'openid.response_nonce': null }],
    ['nonce without a time', { 'openid.response_nonce': 'abc' }],
    ['return_to not signed', { 'openid.signed': 'signed,op_endpoint,claimed_id,identity,response_nonce,assoc_handle' }],
    ['no signature', { 'openid.sig': null }],
  ];
  for (const [what, over] of bad) {
    steam.resetSteamForTests();
    let asked = false;
    const r = begin(over);
    assert.equal(await steam.finishSignIn(r.q, async () => { asked = true; return valid(); }), 'failed', what);
    assert.equal(asked, false, `${what}: Steam is not asked`);
    assert.equal(existsSync(ACCOUNT), false, what);
    assert.equal(steam.steamReturnWaiting(), false, `${what}: the state is used up`);
  }
});

test('Steam says the reply is not valid: failed, nothing saved', async () => {
  steam.resetSteamForTests();
  assert.equal(await steam.finishSignIn(begin().q, invalid), 'failed');
  assert.equal(await steam.finishSignIn(begin().q, async () => 'garbage'), 'failed');
  assert.equal(existsSync(ACCOUNT), false);
  assert.equal((await steam.steamStatus()).result?.code, 'failed');
});

test('a nonce is good once', async () => {
  steam.resetSteamForTests();
  const first = begin({ 'openid.response_nonce': '2026-12-18T10:00:00Zsame' });
  assert.equal(await steam.finishSignIn(first.q, valid), 'signed-in');
  const again = begin({ 'openid.response_nonce': '2026-12-18T10:00:00Zsame' });
  assert.equal(await steam.finishSignIn(again.q, valid), 'failed');
  await steam.signOut();
});

test('cancelled on Steam, cancelled in the app, no connection, too late', async () => {
  steam.resetSteamForTests();
  assert.equal(await steam.finishSignIn(begin({ 'openid.mode': 'cancel' }).q, valid), 'cancelled');
  assert.equal((await steam.steamStatus()).result?.message, 'Sign-in cancelled. Nothing was saved.');

  begin();
  steam.cancelSignIn();
  assert.equal(steam.steamReturnWaiting(), false);
  assert.equal((await steam.steamStatus()).result?.code, 'cancelled');

  const r = begin();
  assert.equal(await steam.finishSignIn(r.q, async () => { throw new TypeError('fetch failed'); }), 'offline');
  assert.match((await steam.steamStatus()).result!.message, /could not be reached/);

  const t0 = Date.now() - steam.WAIT_MS - 1000;
  const late = begin({}, t0);
  assert.equal(await steam.finishSignIn(late.q, valid), 'not-waiting');
  assert.equal((await steam.steamStatus()).result?.code, 'expired');
  assert.equal(existsSync(ACCOUNT), false);
});

test('a broken account file counts as signed out', async () => {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(ACCOUNT, '{"steamId64":"123"}');
  assert.equal(await steam.readAccount(), null);
  writeFileSync(ACCOUNT, 'not json');
  assert.equal(await steam.readAccount(), null);
  await steam.signOut();
});

// ------------------------------------------------------------------ over HTTP

async function withServer(fn: (port: number) => Promise<void>) {
  const server = http.createServer((req, res) => { void api.handleApi(req, res).then((done) => { if (!done) { res.statusCode = 404; res.end(); } }); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try { await fn((server.address() as AddressInfo).port); } finally { server.close(); }
}

function get(port: number, p: string, headers: Record<string, string> = {}, method = 'GET', body?: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const CROSS = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const JSON_POST = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };

test('only Steam\'s redirect may come from another site, only to the return route, only while a sign-in waits', async () => {
  steam.resetSteamForTests();
  await withServer(async (port) => {
    // nothing waits: refused like any other cross-site request
    assert.equal((await get(port, '/api/steam/return?state=x', CROSS)).status, 403);

    const start = await get(port, '/api/steam/signin', JSON_POST, 'POST', '{}');
    assert.equal(start.status, 200);
    const sent = new URL(JSON.parse(start.body).url).searchParams;
    assert.equal(sent.get('openid.realm'), `http://127.0.0.1:${port}/`, 'the realm is the address the browser reaches');
    const returnTo = new URL(sent.get('openid.return_to')!);

    // while waiting: the return route as a page load from another site is let through
    const wrong = await get(port, '/api/steam/return?state=nope&openid.mode=id_res', CROSS);
    assert.equal(wrong.status, 409);
    assert.match(wrong.body, /No sign-in is waiting/);
    // but not as a script request, not with an Origin, not as a POST, and no other route
    assert.equal((await get(port, '/api/steam/return?state=nope', { ...CROSS, 'Sec-Fetch-Mode': 'cors' })).status, 403);
    assert.equal((await get(port, '/api/steam/return?state=nope', { ...CROSS, Origin: 'https://evil.example' })).status, 403);
    assert.equal((await get(port, '/api/steam/return?state=nope', { ...CROSS, 'Content-Type': 'application/json' }, 'POST', '{}')).status, 403);
    assert.equal((await get(port, '/api/steam', CROSS)).status, 403);
    assert.equal((await get(port, '/api/steam/signout', { ...CROSS, 'Content-Type': 'application/json' }, 'POST', '{}')).status, 403);
    assert.equal((await get(port, '/api/config', CROSS)).status, 403);
    assert.equal((await get(port, '/api/steam/return?state=nope', { ...CROSS, Host: 'evil.example' })).status, 403);
    assert.equal(steam.steamReturnWaiting(), true, 'a wrong state does not end the sign-in');

    // Steam's cancel arrives: the page says so, without the reply in it
    const cancel = await get(port, `${returnTo.pathname}${returnTo.search}&openid.mode=cancel&openid.ns=${encodeURIComponent('http://specs.openid.net/auth/2.0')}`, CROSS);
    assert.equal(cancel.status, 200);
    assert.match(cancel.body, /Sign-in cancelled/);
    assert.doesNotMatch(cancel.body, /openid\.|state=/);
    assert.equal(cancel.headers['referrer-policy'], 'no-referrer');
    assert.equal(cancel.headers['cache-control'], 'no-store');
    // closed again
    assert.equal((await get(port, `${returnTo.pathname}${returnTo.search}`, CROSS)).status, 403);

    // the app's own page reads the status
    const st = JSON.parse((await get(port, '/api/steam', { 'Sec-Fetch-Site': 'same-origin' })).body);
    assert.equal(st.result.code, 'cancelled');
    // sign-in, cancel and sign-out take JSON only
    assert.equal((await get(port, '/api/steam/signin', { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'text/plain' }, 'POST', '{}')).status, 415);
  });
});

test('the reply and its address are never written to the console', async () => {
  steam.resetSteamForTests();
  const written: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  const out = process.stdout.write.bind(process.stdout), err = process.stderr.write.bind(process.stderr);
  const keep = (...a: unknown[]) => { written.push(a.map(String).join(' ')); };
  Object.assign(console, { log: keep, error: keep, warn: keep, info: keep });
  process.stdout.write = ((c: string | Uint8Array) => { written.push(String(c)); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array) => { written.push(String(c)); return true; }) as typeof process.stderr.write;
  try {
    await withServer(async (port) => {
      const start = JSON.parse((await get(port, '/api/steam/signin', JSON_POST, 'POST', '{}')).body);
      const returnTo = new URL(new URL(start.url).searchParams.get('openid.return_to')!);
      // a reply that fails the checks (this test must not reach Steam) and a broken one
      await get(port, `${returnTo.pathname}${returnTo.search}&openid.mode=id_res&openid.claimed_id=x`, CROSS);
      await get(port, `/api/steam/return?state=${'%'.repeat(3)}`, CROSS);
    });
  } finally {
    Object.assign(console, saved);
    process.stdout.write = out;
    process.stderr.write = err;
  }
  assert.deepEqual(written.filter((w) => /openid|state=|steam\/return/i.test(w)), []);
});
