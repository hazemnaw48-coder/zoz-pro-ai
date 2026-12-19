import http from 'node:http';

const OWNER_ID = '3361f235-cf85-4678-b7ab-87068f06c207';
let stateMode = 'ok';      // ok | expired
let exchangeMode = 'ok';   // ok | fail
let linkedMode = 'none';   // none | other-slot
const calls = [];

function send(res, code, obj, headers = {}) {
  const b = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', ...headers });
  res.end(b);
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    calls.push({ m: req.method, p, q: url.search });

    if (p === '/rest/v1/rpc/zoz_pro_tiktok_get_app_credentials')
      return send(res, 200, { client_key: 'ck', client_secret: 'cs' });

    if (p === '/rest/v1/zoz_pro_tiktok_oauth_states') {
      if (req.method === 'PATCH') return send(res, 200, [{ id: 'st1' }], { 'content-type': 'application/json' });
      if (stateMode === 'expired') return send(res, 200, []);
      return send(res, 200, [{ owner_id: OWNER_ID, slot_key: 'tiktok_1', scopes: ['user.info.basic'] }]);
    }

    if (p === '/rest/v1/zoz_pro_social_channels') {
      if (linkedMode === 'other-slot') return send(res, 200, [{ slot_key: 'tiktok_2', display_name: 'Fekra' }]);
      return send(res, 200, []);
    }

    if (p === '/rest/v1/rpc/zoz_pro_tiktok_store_credentials') return send(res, 200, { ok: true });
    if (p.startsWith('/rest/v1/')) {
      if (req.method === 'POST') return send(res, 201, [{}]);
      return send(res, 204, undefined);
    }
    return send(res, 404, { error: 'unmocked ' + p });
  });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = typeof input === 'string' ? input : input.url;
  if (u.startsWith(BASE)) return realFetch(input, init);
  if (u.startsWith('https://open.tiktokapis.com/v2/oauth/token/')) {
    if (exchangeMode === 'fail')
      return Promise.resolve(new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }), { status: 400, headers: { 'content-type': 'application/json' } }));
    return Promise.resolve(new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', open_id: 'openid-1', scope: 'user.info.basic,video.list', expires_in: 7200, refresh_expires_in: 15552000 }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }
  if (u.startsWith('https://open.tiktokapis.com/v2/user/info/')) {
    return Promise.resolve(new Response(JSON.stringify({ error: { code: 'ok' }, data: { user: { open_id: 'openid-1', display_name: 'Hazem Now' } } }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }
  return Promise.reject(new Error('external fetch blocked: ' + u));
};

Object.assign(process.env, {
  SUPABASE_URL: BASE,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  SUPABASE_ANON_KEY: 'test-anon-key',
  ZOZ_OWNER_EMAIL: 'hazemnaw48@gmail.com',
});
globalThis.Deno = { env: { get: (k) => process.env[k] ?? '' }, serve: (h) => { globalThis.__handler = h; } };
await import('file://' + process.env.FN_PATH);
const handler = globalThis.__handler;

async function get(pathAndQuery) {
  calls.length = 0;
  const req = new Request(BASE + pathAndQuery, { method: 'GET' });
  const r = await handler(req);
  const text = await r.text();
  const loc = r.headers.get('location') || '';
  const u = loc ? new URL(loc) : null;
  return {
    status: r.status,
    contentType: r.headers.get('content-type') || '',
    location: loc,
    result: u ? u.searchParams.get('tiktok') : null,
    reason: u ? u.searchParams.get('reason') : null,
    page: u ? u.searchParams.get('page') : null,
    mode: u ? u.searchParams.get('mode') : null,
    bodyBytes: text.length,
    calls: calls.length,
  };
}

const cases = [];
async function run(name, pathAndQuery, setup, expect) {
  if (setup) setup();
  const r = await get(pathAndQuery);
  const checks = [
    ['status', r.status === expect.status, String(r.status)],
    ['content-type', !/text\/html/.test(r.contentType), r.contentType || '(none)'],
    ['result', r.result === expect.result, String(r.result)],
  ];
  if (expect.reason !== undefined) checks.push(['reason', r.reason === expect.reason, String(r.reason)]);
  if (expect.result === 'connected') checks.push(['center page', r.page === 'tiktok' && r.mode === 'full', `${r.page}/${r.mode}`]);
  const ok = checks.every((c) => c[1]);
  cases.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name.padEnd(46)} | ${checks.map((c) => `${c[0]}:${c[2]}`).join(' · ')}`);
  if (ok && r.location) console.log(`       → ${r.location}`);
}

const CB = '/functions/v1/zoz-pro-tiktok/callback';

await run('success: code+state valid', `${CB}?code=CODE&state=STATE`, () => { stateMode = 'ok'; exchangeMode = 'ok'; linkedMode = 'none'; }, { status: 302, result: 'connected' });
await run('user denied on TikTok', `${CB}?error=access_denied&error_description=user_denied`, null, { status: 302, result: 'error', reason: 'denied' });
await run('no code at all', `${CB}`, null, { status: 302, result: 'error', reason: 'missing_code' });
await run('state expired/used', `${CB}?code=CODE&state=STATE`, () => { stateMode = 'expired'; }, { status: 302, result: 'error', reason: 'state_expired' });
await run('token exchange rejected', `${CB}?code=CODE&state=STATE`, () => { stateMode = 'ok'; exchangeMode = 'fail'; }, { status: 302, result: 'error', reason: 'exchange_failed' });
await run('identity belongs to the other slot', `${CB}?code=CODE&state=STATE`, () => { exchangeMode = 'ok'; linkedMode = 'other-slot'; }, { status: 302, result: 'error', reason: 'account_mismatch' });
await run('root path with code+state (no /callback)', `/functions/v1/zoz-pro-tiktok?code=CODE&state=STATE`, () => { linkedMode = 'none'; }, { status: 302, result: 'connected' });
await run('plain GET on root stays a JSON 404', `/functions/v1/zoz-pro-tiktok`, null, { status: 404, result: null });

const pass = cases.filter(Boolean).length;
console.log(`TOTAL ${cases.length} · PASS ${pass} · FAIL ${cases.length - pass}`);
server.close();
process.exit(pass === cases.length ? 0 : 1);
