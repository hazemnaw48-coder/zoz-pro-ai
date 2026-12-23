// Auth matrix for zoz-pro-voiceover-render-once.
// Counts every backend call the function makes: provider, storage, signed URL.
// Anything that leaves the mock is refused and counted, so an accidental outbound
// call cannot pass as a pass.
//
// Run: LABEL=branch FN_PATH=<index.ts with the jsr import line removed> \
//      node --experimental-strip-types test/auth-matrix.mjs
import http from 'node:http';

const OWNER_ID = '3361f235-cf85-4678-b7ab-87068f06c207';
const OTHER_ID = '11111111-2222-3333-4444-555555555555';
const BUCKET_PATH = '/storage/v1/object/zoz-pro-intake/public-preview/egyptian-blue-30s-voiceover.wav';

let calls = [];
let external = [];
let objectExists = false;

function send(res, code, obj) {
  const b = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(b);
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    calls.push({ m: req.method, p });
    if (p === '/auth/v1/user') {
      const a = req.headers['authorization'] || '';
      if (a === 'Bearer owner-token') return send(res, 200, { id: OWNER_ID, email: 'hazemnaw48@gmail.com', email_confirmed_at: '2026-01-01T00:00:00Z' });
      if (a === 'Bearer stranger-token') return send(res, 200, { id: OTHER_ID, email: 'stranger@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' });
      return send(res, 401, { msg: 'invalid token' });
    }
    if (p === BUCKET_PATH && req.method === 'HEAD') return objectExists ? res.writeHead(200).end() : send(res, 400, { error: 'not found' });
    if (p === BUCKET_PATH && req.method === 'POST') { objectExists = true; return send(res, 200, { Key: 'ok' }); }
    if (p.startsWith('/storage/v1/object/sign/')) return send(res, 200, { signedURL: '/object/sign/x?token=abc' });
    if (p.startsWith('/rest/v1/rpc/zoz_check_autopilot_secret')) return send(res, 200, true);
    return send(res, 404, { error: 'unmocked ' + p });
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const BASE = `http://127.0.0.1:${PORT}`;

// The speech provider is mocked so a successful render can be exercised offline.
// Every other host is refused and counted.
const WAV = (() => {
  const bytes = new Uint8Array(2048);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
})();

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = typeof input === 'string' ? input : input.url;
  if (u.startsWith('https://generativelanguage.googleapis.com/')) {
    external.push(u);
    return Promise.resolve(new Response(JSON.stringify({ steps: [{ type: 'model_output', content: [{ type: 'audio', data: WAV }] }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }
  if (!u.startsWith(BASE)) { external.push('blocked:' + u); return Promise.reject(new Error('external fetch blocked: ' + u)); }
  return realFetch(input, init);
};

Object.assign(process.env, {
  SUPABASE_URL: BASE,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
  GEMINI_API_KEY: 'test-gemini-key',
});
globalThis.Deno = { env: { get: k => process.env[k] ?? '' }, serve: h => { globalThis.__handler = h; } };
await import('file://' + process.env.FN_PATH);
const handler = globalThis.__handler;

async function call(rawBody, headers) {
  calls = []; external = [];
  const req = new Request(BASE + '/functions/v1/zoz-pro-voiceover-render-once', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody,
  });
  const r = await handler(req);
  const t = await r.text();
  return {
    status: r.status,
    body: t.slice(0, 80),
    provider: external.length,
    storage: calls.filter(c => c.p.startsWith('/storage/v1/') && !c.p.includes('/sign/')).length,
    sign: calls.filter(c => c.p.includes('/object/sign/')).length,
  };
}

const OWNER = { authorization: 'Bearer owner-token' };
const STRANGER = { authorization: 'Bearer stranger-token' };
const RENDER = JSON.stringify({ action: 'render_once' });

const tests = [
  { n: 'بلا مصادقة / render_once', body: RENDER, h: {}, want: 401, zero: true },
  { n: 'جلسة غير المالك / render_once', body: RENDER, h: STRANGER, want: 401, zero: true },
  { n: 'السر الداخلي القديم / render_once', body: RENDER, h: { 'x-zoz-autopilot-token': 'test-autopilot-secret' }, want: 401, zero: true },
  { n: 'مالك / جسم فاضي', body: '', h: OWNER, want: 400, zero: true },
  { n: 'مالك / JSON غير صالح', body: '{not json', h: OWNER, want: 400, zero: true },
  { n: 'مالك / بلا action', body: JSON.stringify({ slot: 'x' }), h: OWNER, want: 400, zero: true },
  { n: 'مالك / action غلط', body: JSON.stringify({ action: 'render_many' }), h: OWNER, want: 400, zero: true },
  { n: 'مالك / render_once (ينشئ الملف)', body: RENDER, h: OWNER, want: 200, zero: false },
  { n: 'مالك / render_once (ملف موجود)', body: RENDER, h: OWNER, want: 200, zero: false, reused: true },
];

let pass = 0, fail = 0;
const label = process.env.LABEL;
for (const t of tests) {
  objectExists = Boolean(t.reused);
  const r = await call(t.body, t.h);
  const checks = [['status', r.status === t.want, `${r.status}/${t.want}`]];
  if (t.zero) {
    checks.push(['مزوّد', r.provider === 0, `${r.provider}`]);
    checks.push(['تخزين', r.storage === 0, `${r.storage}`]);
    checks.push(['توقيع', r.sign === 0, `${r.sign}`]);
  } else if (t.reused) {
    checks.push(['مزوّد', r.provider === 0, `${r.provider}`]);
    checks.push(['توقيع', r.sign === 1, `${r.sign}`]);
    checks.push(['خارجي مرفوض', !external.some(x => x.startsWith('blocked:')), `${external.filter(x => x.startsWith('blocked:')).length}`]);
  } else {
    checks.push(['مزوّد', r.provider === 1, `${r.provider}`]);
    checks.push(['تخزين', r.storage >= 2, `${r.storage}`]);
    checks.push(['توقيع', r.sign === 1, `${r.sign}`]);
  }
  const ok = checks.every(c => c[1]);
  ok ? pass++ : fail++;
  console.log(`${label} | ${ok ? 'PASS' : 'FAIL'} | ${t.n.padEnd(32)} | ${checks.map(c => `${c[0]}:${c[2]}`).join(' · ')} | ${r.body}`);
}
console.log(`${label} | الإجمالي ${tests.length} · ناجح ${pass} · فاشل ${fail}`);
server.close();
process.exit(fail === 0 ? 0 : 1);
