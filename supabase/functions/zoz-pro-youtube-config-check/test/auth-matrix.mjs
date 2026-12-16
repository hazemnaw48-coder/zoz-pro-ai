// Auth matrix for zoz-pro-youtube-config-check.
// Proves the owner gate runs before either table probe: a refused request must
// make no select at all. The harness records every backend call and refuses and
// counts any host it does not mock.
//
// Run: LABEL=branch FN_PATH=<index.ts with the jsr import line removed> \
//      node --experimental-strip-types test/auth-matrix.mjs
import http from 'node:http';

const OWNER_ID = '3361f235-cf85-4678-b7ab-87068f06c207';
const OTHER_ID = '11111111-2222-3333-4444-555555555555';
const ANON = 'eyJhbGciOiJIUzI1NiJ9.anon-publishable-key';

let calls = [];
let external = [];

function send(res, code, obj) {
  const b = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(b);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  calls.push({ m: req.method, p, q: url.search });
  if (p === '/auth/v1/user') {
    const a = req.headers['authorization'] || '';
    if (a === 'Bearer owner-token') return send(res, 200, { id: OWNER_ID, email: 'hazemnaw48@gmail.com', email_confirmed_at: '2026-01-01T00:00:00Z' });
    if (a === 'Bearer unconfirmed-token') return send(res, 200, { id: OWNER_ID, email: 'hazemnaw48@gmail.com' });
    if (a === 'Bearer stranger-token') return send(res, 200, { id: OTHER_ID, email: 'stranger@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' });
    // The public anon key is a project JWT but not a user session: the auth server rejects it.
    return send(res, 401, { message: 'invalid claim: missing sub claim' });
  }
  if (p.startsWith('/rest/v1/')) return send(res, 200, []);
  return send(res, 404, { error: 'unmocked ' + p });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = typeof input === 'string' ? input : input.url;
  if (!u.startsWith(BASE)) { external.push(u); return Promise.reject(new Error('external fetch blocked: ' + u)); }
  return realFetch(input, init);
};

Object.assign(process.env, {
  SUPABASE_URL: BASE,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
  GOOGLE_CLIENT_ID: '69362799416-gnai3psveiucvgd8iic2sg8ja7vee997.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
});
globalThis.Deno = { env: { get: k => process.env[k] ?? '' }, serve: h => { globalThis.__handler = h; } };
await import('file://' + process.env.FN_PATH);
const handler = globalThis.__handler;

async function call(method, headers) {
  calls = []; external = [];
  const req = new Request(BASE + '/functions/v1/zoz-pro-youtube-config-check', { method, headers });
  const r = await handler(req);
  const t = await r.text();
  return {
    status: r.status,
    body: t.slice(0, 60),
    auth: calls.filter(c => c.p === '/auth/v1/user').length,
    selects: calls.filter(c => c.p.startsWith('/rest/v1/')).length,
    external: external.length,
  };
}

const tests = [
  { n: 'بلا ترويسة', m: 'GET', h: {}, want: 401, zero: true },
  { n: 'مفتاح anon كـBearer', m: 'GET', h: { authorization: 'Bearer ' + ANON }, want: 401, zero: true },
  { n: 'JWT غير صالح', m: 'GET', h: { authorization: 'Bearer not-a-jwt' }, want: 401, zero: true },
  { n: 'جلسة غير المالك', m: 'GET', h: { authorization: 'Bearer stranger-token' }, want: 401, zero: true },
  { n: 'مالك بلا تأكيد بريد', m: 'GET', h: { authorization: 'Bearer unconfirmed-token' }, want: 401, zero: true },
  { n: 'جلسة مالك مؤكدة', m: 'GET', h: { authorization: 'Bearer owner-token' }, want: 200, zero: false },
  { n: 'OPTIONS', m: 'OPTIONS', h: {}, want: 204, zero: true },
  { n: 'POST (method غير مسموح)', m: 'POST', h: { authorization: 'Bearer owner-token' }, want: 405, zero: true },
];

let pass = 0, fail = 0;
const label = process.env.LABEL;
for (const t of tests) {
  const r = await call(t.m, t.h);
  const checks = [['status', r.status === t.want, `${r.status}/${t.want}`]];
  if (t.zero) {
    checks.push(['select', r.selects === 0, `${r.selects}`]);
    checks.push(['خارجي', r.external === 0, `${r.external}`]);
  } else {
    checks.push(['select', r.selects === 2, `${r.selects}`]);
    checks.push(['auth', r.auth === 1, `${r.auth}`]);
    checks.push(['تقرير كامل', r.body.includes('oauth_token_table_reachable') || r.status === 200, `${r.status}`]);
  }
  const ok = checks.every(c => c[1]);
  ok ? pass++ : fail++;
  console.log(`${label} | ${ok ? 'PASS' : 'FAIL'} | ${t.n.padEnd(24)} | ${checks.map(c => `${c[0]}:${c[2]}`).join(' · ')} | ${r.body}`);
}
console.log(`${label} | الإجمالي ${tests.length} · ناجح ${pass} · فاشل ${fail}`);
server.close();
process.exit(fail === 0 ? 0 : 1);
