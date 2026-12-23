// Runs every edge-function auth matrix (supabase/functions/<fn>/test/auth-matrix.mjs)
// with FN_PATH pointing at a copy of that function's index.ts whose jsr: type import
// is removed, so Node can load it under --experimental-strip-types.
//
// The harnesses need FN_PATH, so `npm test` does not pick them up (package.json runs
// node --test over test/*.test.js and test/*.test.mjs only); this script is the one
// place CI executes them, and a failing case fails the job.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const fnRoot = path.join(process.cwd(), 'supabase', 'functions');
const work = mkdtempSync(path.join(tmpdir(), 'zoz-auth-matrix-'));

const matrices = readdirSync(fnRoot)
  .map((fn) => ({
    fn,
    harness: path.join(fnRoot, fn, 'test', 'auth-matrix.mjs'),
    source: path.join(fnRoot, fn, 'index.ts'),
  }))
  .filter((m) => existsSync(m.harness) && existsSync(m.source));

if (matrices.length === 0) {
  console.log('No auth matrix harnesses found.');
  process.exit(0);
}

let failed = 0;
for (const { fn, harness, source } of matrices) {
  const code = readFileSync(source, 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('import "jsr:'))
    .join('\n');
  const fnPath = path.join(work, `${fn}.ts`);
  writeFileSync(fnPath, code);
  console.log(`\n=== auth matrix: ${fn}`);
  try {
    execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', harness], {
      stdio: 'inherit',
      env: { ...process.env, FN_PATH: fnPath, LABEL: fn },
    });
  } catch (e) {
    failed += 1;
    console.error(`auth matrix FAILED: ${fn} (exit ${e.status ?? 'signal ' + e.signal})`);
  }
}
console.log(`\nauth matrices: ${matrices.length - failed}/${matrices.length} passed`);
process.exit(failed === 0 ? 0 : 1);
