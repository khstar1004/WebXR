/**
 * `npm run test:field`: the field-map page smoke with the query it needs.
 * Vegetation is left out so headless software GL keeps up; the trees are
 * exercised by the boot smoke with SMOKE_QUERY=site=yangpyeong.
 */
import { spawnSync } from 'node:child_process';

const r = spawnSync(process.execPath, ['dev/page-smoke.mjs', 'dev/field-smoke.js'], {
  stdio: 'inherit',
  env: { ...process.env, SMOKE_QUERY: process.env.SMOKE_QUERY ?? 'site=yangpyeong&real=0&veg=0', SMOKE_BUDGET_MS: process.env.SMOKE_BUDGET_MS ?? '500000' },
});
process.exit(r.status ?? 1);
