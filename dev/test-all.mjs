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
  ['terrain', [node, 'dev/terrain-smoke.mjs']],
  ['lerobot', [node, 'dev/lerobot-smoke.mjs']],
  ['twin', [node, 'dev/twin-smoke.mjs']],
  // The real console gateway (from the twin repo, skipped without it) fed by the field.
  ['gateway', [node, 'dev/twin-gateway-e2e.mjs']],
  ['party', [node, 'dev/party-smoke.mjs']],
  // The Isaac Sim stage; opened with OpenUSD when a Python has pxr (WEBXR_USD_PYTHON).
  ['isaac', [node, 'dev/isaac-smoke.mjs']],
  ...(quick
    ? []
    : [
        ['boot', [node, 'dev/page-smoke.mjs', 'dev/boot-smoke.js']],
        ['xr', [node, 'dev/page-smoke.mjs', 'dev/xr-smoke.js']],
        ['mp', [node, 'dev/page-smoke.mjs', 'dev/mp-smoke.js']],
        ['tasks', [node, 'dev/page-smoke.mjs', 'dev/tasks-smoke.js'], { SMOKE_BUDGET_MS: '400000' }],
        // The field map, bare (no vegetation) so software GL keeps up.
        ['field', [node, 'dev/page-smoke.mjs', 'dev/field-smoke.js'], { SMOKE_QUERY: 'site=yangpyeong&real=0&veg=0', SMOKE_BUDGET_MS: '500000' }],
        // Synthetic RGB/depth/labels, with the trees (instance ids need them).
        ['synth', [node, 'dev/page-smoke.mjs', 'dev/synth-smoke.js'], { SMOKE_QUERY: 'site=yangpyeong&real=0&veg=1', SMOKE_BUDGET_MS: '400000' }],
        // The bulk generator end to end, one condition and one view.
        ['batch', [node, 'dev/batch-smoke.mjs']],
        // The moving actors recorded off the field onto the Isaac stage (twice: same ticks, same run).
        ['actors', [node, 'dev/isaac-actors-smoke.mjs']],
        // A small WebXR batch against Blender's render of the same stage (skips without Blender).
        ['compare', [node, 'dev/compare-smoke.mjs']],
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
