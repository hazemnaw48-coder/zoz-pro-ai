// Auth matrix for zoz-pro-youtube-analytics.
// Proves the three credential paths and their scopes:
//   owner session  -> every action
//   internal secret -> only the five allowed actions
//   intake token    -> only the intake actions
// A refused request must not reach the dispatcher: the harness counts backend
// calls and refuses (and counts) any host it does not mock.
//
// Run: LABEL=branch FN_PATH=<index.ts with the jsr import line removed> \
//      node --experimental-strip-types test/auth-matrix.mjs
import http from 'node:http';

const OWNER_ID = '3361f235-cf85-4678-b7ab-87068f06c207';
const OTHER_ID = '11111111-2222-3333-4444-555555555555';
const AUTOPILOT = 'test-autopilot-secret';
const INTAKE = 'i'.repeat(40);

let calls = [];
let external = [];
let innerCalls = [];
let innerStatuses = [];

function send(res, code, obj) {
  const b = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(b);
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', async () => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    calls.push({ m: req.method, p, q: url.search });
    if (p === '/auth/v1/user') {
      const a = req.headers['authorization'] || '';
      if (a === 'Bearer owner-token') return send(res, 200, { id: OWNER_ID, email: 'hazemnaw48@gmail.com', email_confirmed_at: '2026-01-01T00:00:00Z' });
      if (a === 'Bearer stranger-token') return send(res, 200, { id: OTHER_ID, email: 'stranger@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' });
      return send(res, 401, { msg: 'invalid token' });
    }
    if (p === '/rest/v1/rpc/zoz_check_autopilot_secret') {
      let t = null; try { t = JSON.parse(body).p_token; } catch {}
      return send(res, 200, t === AUTOPILOT);
    }
    if (p === '/rest/v1/rpc/zoz_internal_owner_id') return send(res, 200, OWNER_ID);
    if (p === '/rest/v1/zoz_pro_video_intake_sources') {
      if (url.search.includes('secret_hash=eq.')) {
        const sha = url.search.split('secret_hash=eq.')[1].split('&')[0];
        if (sha === globalThis.__intakeHash) return send(res, 200, [{ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', owner_id: OWNER_ID, channel_id: 'UC_test', source_name: 'test', expires_at: null }]);
        return send(res, 200, []);
      }
      return send(res, 200, []);
    }
    if (p === '/functions/v1/zoz-pro-youtube-analytics') {
      // runAutopilot calls the function on itself with the same internal credential.
      // Route it back into the handler so the inner gate check is exercised too.
      innerCalls.push({ q: url.search });
      const inner = await handler(new Request(BASE + req.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(req.headers['x-zoz-autopilot-token'] ? { 'x-zoz-autopilot-token': req.headers['x-zoz-autopilot-token'] } : {}) }, body }));
      const t = await inner.text();
      innerStatuses.push({ q: url.search, status: inner.status, body: t.slice(0, 120) });
      res.writeHead(inner.status, { 'content-type': 'application/json' });
      return res.end(t);
    }
    if (p.startsWith('/rest/v1/')) {
      if (req.method === 'POST') return send(res, 201, []);
      return send(res, 200, []);
    }
    if (p.startsWith('/storage/v1/')) return send(res, 404, { error: 'not found' });
    return send(res, 404, { error: 'unmocked ' + p });
  });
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
  SUPABASE_ANON_KEY: 'test-anon-key',
  ZOZ_OWNER_EMAIL: 'hazemnaw48@gmail.com',
});
globalThis.Deno = { env: { get: k => process.env[k] ?? '' }, serve: h => { globalThis.__handler = h; } };

// The intake token is hashed with SHA-256 inside the function; mirror it here.
const { createHash } = await import('node:crypto');
globalThis.__intakeHash = createHash('sha256').update(INTAKE).digest('hex');

await import('file://' + process.env.FN_PATH);
const handler = globalThis.__handler;

async function call(action, headers, body) {
  calls = []; external = []; innerCalls = []; innerStatuses = [];
  const url = BASE + '/functions/v1/zoz-pro-youtube-analytics' + (action ? '?action=' + encodeURIComponent(action) : '');
  const req = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body ?? '{}' });
  const r = await handler(req);
  const t = await r.text();
  return {
    status: r.status,
    body: t.slice(0, 70),
    // The secret check is the gate itself; everything else is the dispatcher.
    backend: calls.filter(c => !c.p.startsWith('/auth/v1/') && !c.p.endsWith('/rpc/zoz_check_autopilot_secret')).length,
    secretChecks: calls.filter(c => c.p.endsWith('/rpc/zoz_check_autopilot_secret')).length,
    inner: innerCalls.length,
    innerRejected: innerStatuses.filter(x => x.status === 403).length,
    innerActions: [...new Set(innerCalls.map(c => (c.q.split('action=')[1] || '').split('&')[0]))],
    external: external.length,
  };
}

const OWNER = { authorization: 'Bearer owner-token' };
const STRANGER = { authorization: 'Bearer stranger-token' };
const SECRET = { 'x-zoz-autopilot-token': AUTOPILOT };
const INTAKE_H = { 'x-zoz-intake-token': INTAKE };

const tests = [
  { n: 'بلا مصادقة / analytics', a: 'analytics', h: {}, want: 401 },
  { n: 'جلسة غير المالك / analytics', a: 'analytics', h: STRANGER, want: 401 },
  { n: 'السر / بلا action', a: '', h: SECRET, want: 403, zero: true },
  { n: 'السر / internal_validate (مستبعد)', a: 'internal_validate', h: SECRET, want: 403, zero: true },
  { n: 'السر / autopilot_handoff (مستبعد)', a: 'autopilot_handoff', h: SECRET, want: 403, zero: true },
  { n: 'السر / analytics (ذاتي)', a: 'analytics', h: SECRET, wantNot: 403 },
  { n: 'السر / videos (ذاتي)', a: 'videos', h: SECRET, wantNot: 403 },
  { n: 'السر / video_analytics (ذاتي)', a: 'video_analytics', h: SECRET, wantNot: 403 },
  { n: 'السر / save_snapshot (ذاتي)', a: 'save_snapshot', h: SECRET, wantNot: 403 },
  { n: 'السر / autopilot_run (سلسلة ذاتية)', a: 'autopilot_run', h: SECRET, wantNot: 403, chain: true },
  { n: 'توكن intake / analytics (خارج النطاق)', a: 'analytics', h: INTAKE_H, want: 403, zero: true },
  { n: 'توكن intake / intake_create (مسموح)', a: 'intake_create', h: INTAKE_H, wantNot: 403 },
  { n: 'توكن intake / intake_source_list (الحارس الداخلي)', a: 'intake_source_list', h: INTAKE_H, want: 403 },
  { n: 'جلسة المالك / analytics', a: 'analytics', h: OWNER, wantNot: 403 },
];

let pass = 0, fail = 0;
const label = process.env.LABEL;
for (const t of tests) {
  const r = await call(t.a, t.h, t.body);
  const checks = [];
  if (t.want !== undefined) checks.push(['status', r.status === t.want, `${r.status}/${t.want}`]);
  if (t.wantNot !== undefined) checks.push(['status≠403', r.status !== t.wantNot, `${r.status}`]);
  if (t.chain) {
    checks.push(['سلسلة ذاتية', r.inner > 0, `${r.inner}`]);
    checks.push(['صفر 403 داخلي', r.innerRejected === 0, `${r.innerRejected}`]);
    checks.push(['الإجراء الداخلي', r.innerActions.includes('analytics'), r.innerActions.join(',')]);
  }
  if (t.zero) {
    checks.push(['نداءات خلفية', r.backend === 0, `${r.backend}`]);
    checks.push(['خارجي', r.external === 0, `${r.external}`]);
    checks.push(['فحص السر', r.secretChecks === (t.h === SECRET ? 1 : 0), `${r.secretChecks}`]);
  }
  const ok = checks.every(c => c[1]);
  ok ? pass++ : fail++;
  console.log(`${label} | ${ok ? 'PASS' : 'FAIL'} | ${t.n.padEnd(36)} | ${checks.map(c => `${c[0]}:${c[2]}`).join(' · ')} | ${r.body}`);
}
console.log(`${label} | الإجمالي ${tests.length} · ناجح ${pass} · فاشل ${fail}`);
server.close();
process.exit(fail === 0 ? 0 : 1);
