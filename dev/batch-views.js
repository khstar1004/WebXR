/**
 * The synthetic batch's viewpoints, shared by `dev/synth-batch.js` (WebXR
 * samples) and `dev/actor-tracks.js` (the same views as Isaac Sim cameras):
 * every bay's stand point facing its bench, then `views` more drawn on the
 * walk mask from `seed` -- the same seed gives the same set.
 */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function batchViews(A, T, { views = 4, seed = 7, maxViews } = {}) {
  const out = A.factory.stations.map((st, i) => ({ id: `bay${String(i + 1).padStart(2, '0')}`, x: st.standPoint.x, z: st.standPoint.z, lookX: st.position.x, lookZ: st.position.z, pitch: -0.15 }));
  const rnd = prng(seed);
  const b = T.spec.bounds;
  let tries = 0;
  while (out.length < A.factory.stations.length + views && tries++ < 5000) {
    const x = b.x0 + rnd() * (b.x1 - b.x0);
    const z = b.z0 + rnd() * (b.z1 - b.z0);
    if (!T.walkable(x, z)) continue;
    const yaw = rnd() * Math.PI * 2;
    out.push({ id: `rnd${String(out.length).padStart(3, '0')}`, x, z, lookX: x + Math.sin(yaw) * 10, lookZ: z + Math.cos(yaw) * 10, pitch: -0.05 - rnd() * 0.25 });
  }
  return maxViews ? out.slice(0, maxViews) : out;
}
