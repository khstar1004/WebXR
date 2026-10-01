/**
 * `npm run test:synth`: the synthetic-frame page smoke with the query it
 * needs -- the field map with its trees, since the instance check reads them.
 */
import { spawnSync } from 'node:child_process';

const r = spawnSync(process.execPath, ['dev/page-smoke.mjs', 'dev/synth-smoke.js'], {
  stdio: 'inherit',
  env: { ...process.env, SMOKE_QUERY: process.env.SMOKE_QUERY ?? 'site=yangpyeong&real=0&veg=1', SMOKE_BUDGET_MS: process.env.SMOKE_BUDGET_MS ?? '400000' },
});
process.exit(r.status ?? 1);
