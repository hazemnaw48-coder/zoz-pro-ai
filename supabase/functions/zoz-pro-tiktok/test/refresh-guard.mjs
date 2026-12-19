import http from 'node:http';

const OWNER_ID = '3361f235-cf85-4678-b7ab-87068f06c207';
let mode = 'rotate';
let credReads = 0;
let tokenCalls = 0;
let storeCalls = 0;
let revokePatches = [];
const CREDS_A = { access_token: 'access-A', refresh_token: 'refresh-A', open_id: 'openid-1', token_type: 'Bearer' };
const CREDS_B = { access_token: 'access-B', refresh_token: 'refresh-B', open_id: 'openid-1', token_type: 'Bearer' };

function send(res, code, obj) {
  const b = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(b);
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/auth/v1/user') return send(res, 200, { id: OWNER_ID, email: 'hazemnaw48@gmail.com', email_confirmed_at: '2026-01-01T00:00:00Z' });
    if (p === '/rest/v1/rpc/zoz_pro_tiktok_get_app_credentials') return send(res, 200, { client_key: 'ck', client_secret: 'cs' });
    if (p === '/rest/v1/rpc/zoz_pro_tiktok_get_credentials') {
      credReads++;
      return send(res, 200, mode === 'concurrent' && credReads > 1 ? CREDS_B : CREDS_A);
    }
    if (p === '/rest/v1/rpc/zoz_pro_tiktok_store_credentials') { storeCalls++; return send(res, 200, { ok: true }); }

    if (p === '/rest/v1/zoz_pro_social_channels') {
      if (req.method === 'PATCH') {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch {}
        if (parsed.connection_status === 'needs_reconnect') revokePatches.push(parsed);
        return send(res, 200, [{}]);
      }
      return send(res, 200, [{
        slot_key: 'tiktok_1', platform_user_id: 'openid-1', scopes: ['user.info.basic', 'user.info.stats', 'video.list'],
        token_expires_at: '2026-12-19T00:00:00Z', metadata: {}, connection_status: 'connected'
      }]);
    }
    if (p === '/rest/v1/zoz_pro_tiktok_analytics_snapshots') return send(res, 201, [{}]);
    if (p.startsWith('/rest/v1/')) { return req.method === 'POST' ? send(res, 201, [{}]) : send(res, 204, undefined); }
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
    tokenCalls++;
    if (mode === 'revoked') return Promise.resolve(new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token revoked' }), { status: 400, headers: { 'content-type': 'application/json' } }));
    return Promise.resolve(new Response(JSON.stringify({ access_token: 'access-new', refresh_token: 'refresh-new', open_id: 'openid-1', scope: 'user.info.basic,user.info.stats,video.list', expires_in: 86400, refresh_expires_in: 15552000 }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }
  if (u.startsWith('https://open.tiktokapis.com/v2/user/info/')) return Promise.resolve(new Response(JSON.stringify({ error: { code: 'ok' }, data: { user: { open_id: 'openid-1', display_name: 'Hazem Now', follower_count: 10, likes_count: 5, video_count: 2 } } }), { status: 200, headers: { 'content-type': 'application/json' } }));
  if (u.startsWith('https://open.tiktokapis.com/v2/video/list/')) return Promise.resolve(new Response(JSON.stringify({ error: { code: 'ok' }, data: { videos: [] } }), { status: 200, headers: { 'content-type': 'application/json' } }));
  return Promise.reject(new Error('external fetch blocked: ' + u));
};

Object.assign(process.env, { SUPABASE_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_ANON_KEY: 'a', ZOZ_OWNER_EMAIL: 'hazemnaw48@gmail.com' });
globalThis.Deno = { env: { get: (k) => process.env[k] ?? '' }, serve: (h) => { globalThis.__handler = h; } };
await import('file://' + process.env.FN_PATH);
const handler = globalThis.__handler;

async function run(label, m) {
  mode = m; credReads = 0; tokenCalls = 0; storeCalls = 0; revokePatches = [];
  const req = new Request(BASE + '/functions/v1/zoz-pro-tiktok', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner-token', apikey: 'a' },
    body: JSON.stringify({ action: 'analytics', slot_key: 'tiktok_1' })
  });
  const r = await handler(req);
  const t = await r.text();
  return { status: r.status, body: t.slice(0, 120), tokenCalls, storeCalls, revokes: revokePatches.length, revoke: revokePatches[0] || null, credReads };
}

let ok = true;
function check(name, cond, detail) {
  if (!cond) ok = false;
  console.log(`${cond ? 'PASS' : 'FAIL'} | ${name.padEnd(52)} | ${detail}`);
}

const a = await run('concurrent', 'concurrent');
check('another path already rotated the token → no second rotation', a.tokenCalls === 0 && a.status === 200, `status:${a.status} tiktokTokenCalls:${a.tokenCalls} credReads:${a.credReads}`);

const b = await run('rotate', 'rotate');
check('expired token → exactly one rotation, one store', b.tokenCalls === 1 && b.storeCalls === 1 && b.revokes === 0 && b.status === 200, `status:${b.status} tokenCalls:${b.tokenCalls} storeCalls:${b.storeCalls} revokes:${b.revokes}`);

const c = await run('revoked', 'revoked');
check('revoked grant → connection_status downgraded, no store', c.tokenCalls === 1 && c.storeCalls === 0 && c.revokes === 1 && c.status === 500, `status:${c.status} tokenCalls:${c.tokenCalls} storeCalls:${c.storeCalls} revokes:${c.revokes}`);
check('downgrade sets needs_reconnect + authorization_invalid', c.revoke?.connection_status === 'needs_reconnect' && c.revoke?.metadata?.authorization_invalid === true, JSON.stringify(c.revoke?.metadata || {}).slice(0, 80));

console.log(ok ? 'ALL REFRESH-GUARD CHECKS PASS' : 'REFRESH-GUARD CHECKS FAILED');
server.close();
process.exit(ok ? 0 : 1);
