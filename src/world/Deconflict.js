/**
 * Keeping the field's moving actors apart.
 *
 * The patrol quadruped and the utility vehicle share the twin's road and
 * shuttle it at different periods (about 317 s and 109 s), so they are bound
 * to meet; the soldiers' paths cross the road too. Ported from the twin's
 * `app/route-deconfliction.ts`:
 *
 *  - closest point of approach, exactly, on each interval where both move
 *    uniformly: t* = -(dr . dv) / |dv|^2, separation |dr + dv t*| -- the ARPA /
 *    TCAS computation; no separation missed between two samples;
 *  - required separation = the minimum plus a 95 % navigation-error buffer,
 *    K * hypot(sigmaA, sigmaB) with K = sqrt(-2 ln 0.05) (2.45);
 *  - two parked bodies are not a conflict.
 *
 * What differs is the resolution. The twin plans one-off missions and holds
 * one at the start line; two endless shuttles at incommensurate periods
 * cannot be cleared by any start delay. So this resolves tactically, the way
 * right-of-way does on a range road: look a few seconds ahead, and the lower
 * priority actor (vehicle > soldier > patrol robot) holds and steps aside
 * until the prediction is clear.
 *
 * Pure module.
 */

export const SEPARATION_CONFIDENCE_K = Math.sqrt(-2 * Math.log(0.05));
/** Body radius (m) and right-of-way rank per actor kind. */
export const ACTOR_SEPARATION = {
  vehicle: { radius: 2.4, rank: 3 },
  person: { radius: 0.35, rank: 2 },
  quadruped: { radius: 0.45, rank: 1 },
};
export const SEPARATION_MARGIN_M = 0.8;
/** Navigation error per actor, metres: this app's figure for a GNSS/odometry track. */
export const POSITION_SIGMA_M = 0.3;

export function requiredSeparationM(kindA, kindB, sigmaA = POSITION_SIGMA_M, sigmaB = POSITION_SIGMA_M) {
  return ACTOR_SEPARATION[kindA].radius + ACTOR_SEPARATION[kindB].radius + SEPARATION_MARGIN_M + SEPARATION_CONFIDENCE_K * Math.hypot(sigmaA, sigmaB);
}

/**
 * Closest approach of two sampled trajectories (same time base), exact within
 * each interval where both move uniformly. `a`, `b`: arrays of [x, z].
 * @returns {{ separationM:number, index:number, t:number }} t in interval units
 */
export function closestApproach(a, b) {
  let best = { separationM: Infinity, index: 0, t: 0 };
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const dx = a[i][0] - b[i][0];
    const dz = a[i][1] - b[i][1];
    const d = Math.hypot(dx, dz);
    if (d < best.separationM) best = { separationM: d, index: i, t: i };
    if (i + 1 >= a.length || i + 1 >= b.length) break;
    const dvx = a[i + 1][0] - a[i][0] - (b[i + 1][0] - b[i][0]);
    const dvz = a[i + 1][1] - a[i][1] - (b[i + 1][1] - b[i][1]);
    const vv = dvx * dvx + dvz * dvz;
    if (vv < 1e-12) continue;
    const ts = -(dx * dvx + dz * dvz) / vv;
    if (ts > 0 && ts < 1) {
      const s = Math.hypot(dx + dvx * ts, dz + dvz * ts);
      if (s < best.separationM) best = { separationM: s, index: i, t: i + ts };
    }
  }
  return best;
}
