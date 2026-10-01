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
const TAG = '[smoke]';
const CHUNK = 6000;

function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
  document.getElementById('btn-desktop')?.click();
  await sleep(300);

  // Viewpoints: the bays, then seeded walkable points with a heading each.
  const views = A.factory.stations.map((st, i) => ({ id: `bay${String(i + 1).padStart(2, '0')}`, x: st.standPoint.x, z: st.standPoint.z, lookX: st.position.x, lookZ: st.position.z, pitch: -0.15 }));
  const rnd = prng(plan.seed ?? 7);
  const b = T.spec.bounds;
  let tries = 0;
  while (views.length < A.factory.stations.length + (plan.views ?? 4) && tries++ < 5000) {
    const x = b.x0 + rnd() * (b.x1 - b.x0);
    const z = b.z0 + rnd() * (b.z1 - b.z0);
    if (!T.walkable(x, z)) continue;
    const yaw = rnd() * Math.PI * 2;
    views.push({ id: `rnd${String(views.length).padStart(3, '0')}`, x, z, lookX: x + Math.sin(yaw) * 10, lookZ: z + Math.cos(yaw) * 10, pitch: -0.05 - rnd() * 0.25 });
  }
  const limit = plan.maxViews ? views.slice(0, plan.maxViews) : views;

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
