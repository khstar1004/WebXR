/**
 * Every smoke test, in order, with one summary at the end.
 *
 *   npm test
 *   npm test -- --quick      # the Node-only tests; no browser
 *
 * The page tests share a dev-server port, so they run one after another.
 */
import { spawnSync } from 'node:child_process';

const quick = process.argv.includes('--quick');
const node = process.execPath;
const SUITES = [
  ['hud', [node, 'dev/hud-smoke.mjs']],
  ['paint', [node, 'dev/paint-smoke.mjs']],
  ['data', [node, 'dev/data-smoke.mjs']],
  ['party', [node, 'dev/party-smoke.mjs']],
  ...(quick
    ? []
    : [
        ['boot', [node, 'dev/page-smoke.mjs', 'dev/boot-smoke.js']],
        ['xr', [node, 'dev/page-smoke.mjs', 'dev/xr-smoke.js']],
        ['mp', [node, 'dev/page-smoke.mjs', 'dev/mp-smoke.js']],
        ['tasks', [node, 'dev/page-smoke.mjs', 'dev/tasks-smoke.js'], { SMOKE_BUDGET_MS: '400000' }],
      ]),
];

const rows = [];
for (const [name, [cmd, ...args], env = {}] of SUITES) {
  const t0 = Date.now();
  process.stdout.write(`\n=== ${name} ===\n`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  rows.push({ name, ok: r.status === 0, s: ((Date.now() - t0) / 1000).toFixed(0) });
}

console.log('\n' + rows.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(6)} ${r.s}s`).join('\n'));
const failed = rows.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} suite(s) failed` : '\nall suites passed');
process.exit(failed ? 1 : 0);
