/**
 * The page half of `npm run synth:batch`: walk a grid of field conditions and
 * viewpoints, take one synthetic sample per (condition, viewpoint, rig), and
 * stream each back over the console for `tools/synth-batch.mjs` to write.
 *
 * The plan arrives in the URL (`?batch=<base64 JSON>`):
 *   { presets:[...], dates:[...], times:["HH:MM"], views:N, rigs:[...], size:[w,h], seed }
 * Viewpoints are every bay's stand point facing its bench, then `views` more
 * drawn on the walk mask from `seed` -- the same seed gives the same set.
 */
import { batchViews } from '/dev/batch-views.js';

const TAG = '[smoke]';
const CHUNK = 6000;

export async function run() {
  const A = window.AAF;
  const T = A.terrain;
  const S = A.synthetic;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!T || !S) {
    console.log(`${TAG} FAIL the batch needs the field site with synthetic capture`);
    console.log(`${TAG} done: 0/1 passed`);
    return;
  }
  const plan = JSON.parse(atob(new URLSearchParams(location.search).get('batch') || 'e30='));
  const presets = plan.presets || ['clear'];
  const dates = plan.dates || ['2026-10-01'];
  const times = (plan.times || ['10:30']).map((t) => {
    const [h, m] = t.split(':').map(Number);
    return { label: t, minute: h * 60 + m };
  });
  const rigs = plan.rigs || ['eye'];
  const [W, H] = plan.size || [320, 200];
  // The vegetation detail the plan asks for: 'lod' as the view draws it, or 'full'.
  S.detail = plan.detail || 'lod';
  document.getElementById('btn-desktop')?.click();
  await sleep(300);

  // Viewpoints: the bays, then seeded walkable points with a heading each.
  const limit = batchViews(A, T, { views: plan.views ?? 4, seed: plan.seed ?? 7, maxViews: plan.maxViews });

  let n = 0;
  let failed = 0;
  for (const preset of presets) {
    for (const date of dates) {
      for (const time of times) {
        // Through the same recorded paths the panel uses, so main applies the
        // lighting, sky and fog for each condition.
        T.setClock({ date, minute: time.minute }, { source: 'batch' });
        T.clearConditionEvent?.('batch');
        T.setConditions(preset, { source: 'batch', reason: `batch:${preset}` });
        await sleep(250);
        for (const v of limit) {
          A.desktop.teleport(v.x, v.z, v.lookX, v.lookZ);
          A.desktop.pitch = v.pitch;
          await sleep(120);
          A.engine.renderFrame?.();
          for (const rig of rigs) {
            const sample = S.capture({ width: W, height: H, rig });
            if (!sample) {
              failed++;
              continue;
            }
            sample.meta.condition = { preset, date, time: time.label, precip: T.weather.precip, snow_cover: T.weather.snowCover, temperature_c: T.weather.temperatureC };
            sample.meta.view = v.id;
            sample.meta.rig = rig;
            const text = JSON.stringify(sample);
            const parts = Math.ceil(text.length / CHUNK);
            for (let k = 0; k < parts; k++) console.log(`${TAG} synth ${n} ${k}/${parts} ${btoa(unescape(encodeURIComponent(text.slice(k * CHUNK, (k + 1) * CHUNK))))}`);
            n++;
          }
        }
      }
    }
  }
  console.log(`${TAG} ok   batch wrote ${n} samples${failed ? `, ${failed} rig views declined` : ''}`);
  console.log(`${TAG} done: 1/1 passed`);
}
