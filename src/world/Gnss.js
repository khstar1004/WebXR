/**
 * What a GNSS receiver on the 양평 ground can see of the sky, and the fix it
 * gets for it.
 *
 * A robot under the wood or against the range's slope does not get the fix it
 * gets on the camp road, and a localization policy trained on this field has
 * to know which frames those were. The twin prices that per point; this is its
 * model, ported verbatim so the two agree:
 *
 *  - `app/gnss-model.ts`: a 24-satellite 6-plane 55° Walker-style
 *    constellation on circular orbits with one sidereal term, a 10° elevation
 *    mask, terrain and canopy masking, DOP from the normal matrix of the
 *    line-of-sight design rows, fix type from the geometry (RTK only with
 *    corrections and a good HDOP), sigma = DOP x UERE.
 *  - `app/sky-occlusion.ts`: the skyline as a march along each bearing, and
 *    canopy opacity per bearing from each crown's angular width and reach.
 *
 * Differences, all from the frame: the skyline is marched to the field's own
 * edge in true metres (the twin's 1.4 km belongs to its scaled AO); the
 * canopy reads tree heights against true distances; and a crown masks only
 * up to the elevation it actually reaches. The twin lets any crown in a
 * bearing mask every satellite below 45° there, which its 15x-scaled
 * distances keep small; at true distances a tree 50 m off that rises 7° would
 * block a 40° satellite, and every clearing on the field read as "no fix".
 * Bearings are clockwise from north; north is -Z.
 *
 * Pure module: the epoch is an argument.
 */

const DEG = Math.PI / 180;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const CONSTELLATION_PLANES = 6;
export const SATELLITES_PER_PLANE = 4;
export const ORBIT_INCLINATION_DEG = 55;
export const ORBIT_RADIUS_M = 26_560_000;
export const ORBIT_PERIOD_S = 43_082;
export const EARTH_RADIUS_M = 6_378_137;
export const ELEVATION_MASK_DEG = 10;
export const USER_EQUIVALENT_RANGE_ERROR_M = 2.5;
export const RTK_FIXED_MAX_HDOP = 1.4;
export const RTK_FLOAT_MAX_HDOP = 2.5;
export const FIX_CODES = { NONE: 0, '2D': 1, '3D': 2, RTK_FLOAT: 3, RTK_FIXED: 4 };
export const FIX_KO = { NONE: '측위 불가', '2D': '2차원', '3D': '3차원', RTK_FLOAT: 'RTK 부동', RTK_FIXED: 'RTK 고정' };

/** Satellite sky positions at an instant (`app/gnss-model.ts` constellationAt). */
export function constellationAt(epochSeconds, latitudeDeg, longitudeDeg) {
  const lat = latitudeDeg * DEG;
  const inc = ORBIT_INCLINATION_DEG * DEG;
  const n = (2 * Math.PI) / ORBIT_PERIOD_S;
  const earth = (2 * Math.PI * epochSeconds) / 86_164 + longitudeDeg * DEG;
  const sky = [];
  for (let plane = 0; plane < CONSTELLATION_PLANES; plane++) {
    const raan = (2 * Math.PI * plane) / CONSTELLATION_PLANES;
    for (let slot = 0; slot < SATELLITES_PER_PLANE; slot++) {
      const phase = (2 * Math.PI * slot) / SATELLITES_PER_PLANE + (2 * Math.PI * plane * 2) / (CONSTELLATION_PLANES * SATELLITES_PER_PLANE);
      const u = n * epochSeconds + phase;
      const xo = ORBIT_RADIUS_M * Math.cos(u);
      const yo = ORBIT_RADIUS_M * Math.sin(u);
      const yi = yo * Math.cos(inc);
      const zi = yo * Math.sin(inc);
      const xe = xo * Math.cos(raan) - yi * Math.sin(raan);
      const ye = xo * Math.sin(raan) + yi * Math.cos(raan);
      const xf = xe * Math.cos(-earth) - ye * Math.sin(-earth);
      const yf = xe * Math.sin(-earth) + ye * Math.cos(-earth);
      const zf = zi;
      const dx = xf - EARTH_RADIUS_M * Math.cos(lat);
      const dy = yf;
      const dz = zf - EARTH_RADIUS_M * Math.sin(lat);
      const east = dy;
      const north = -dx * Math.sin(lat) + dz * Math.cos(lat);
      const up = dx * Math.cos(lat) + dz * Math.sin(lat);
      const el = Math.atan2(up, Math.hypot(east, north)) / DEG;
      let az = Math.atan2(east, north) / DEG;
      if (az < 0) az += 360;
      sky.push({ azimuthDeg: az, elevationDeg: el });
    }
  }
  return sky;
}

export function estimateCn0(elevationDeg, canopyOpacity) {
  const e = clamp(elevationDeg, 0, 90);
  return Math.max(0, 34 + (e / 90) * 14 - canopyOpacity * 18);
}

export function maskSky(sky, { horizonAt, canopyAt = null }) {
  return sky.map((v, i) => {
    const id = `${String.fromCharCode(65 + Math.floor(i / SATELLITES_PER_PLANE))}${(i % SATELLITES_PER_PLANE) + 1}`;
    const op = canopyAt ? clamp(canopyAt(v.azimuthDeg, v.elevationDeg), 0, 1) : 0;
    let maskedBy;
    if (v.elevationDeg < ELEVATION_MASK_DEG) maskedBy = 'HORIZON';
    else if (v.elevationDeg < horizonAt(v.azimuthDeg)) maskedBy = 'TERRAIN';
    else if (op > 0.6) maskedBy = 'CANOPY';
    return { id, ...v, visible: !maskedBy, maskedBy, cn0DbHz: maskedBy ? 0 : estimateCn0(v.elevationDeg, op) };
  });
}

function invert4(m) {
  const w = m.map((row, i) => [...row, ...[0, 1, 2, 3].map((c) => (c === i ? 1 : 0))]);
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(w[r][c]) > Math.abs(w[p][c])) p = r;
    const piv = w[p][c];
    if (!Number.isFinite(piv) || Math.abs(piv) < 1e-12) return null;
    [w[c], w[p]] = [w[p], w[c]];
    for (let k = 0; k < 8; k++) w[c][k] /= piv;
    for (let r = 0; r < 4; r++) {
      if (r === c || w[r][c] === 0) continue;
      const f = w[r][c];
      for (let k = 0; k < 8; k++) w[r][k] -= f * w[c][k];
    }
  }
  return w.map((row) => row.slice(4));
}

/** HDOP/VDOP/TDOP/PDOP/GDOP from the satellites in use. */
export function computeDop(sats) {
  const bad = { gdop: Infinity, pdop: Infinity, hdop: Infinity, vdop: Infinity, tdop: Infinity, degenerate: true };
  if (sats.length < 4) return bad;
  const N = [0, 1, 2, 3].map(() => [0, 0, 0, 0]);
  for (const s of sats) {
    const e = s.elevationDeg * DEG;
    const a = s.azimuthDeg * DEG;
    const row = [-Math.cos(e) * Math.sin(a), -Math.cos(e) * Math.cos(a), -Math.sin(e), 1];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) N[i][j] += row[i] * row[j];
  }
  const Q = invert4(N);
  if (!Q) return bad;
  const hdop = Math.sqrt(Math.max(0, Q[0][0] + Q[1][1]));
  const vdop = Math.sqrt(Math.max(0, Q[2][2]));
  const tdop = Math.sqrt(Math.max(0, Q[3][3]));
  if (![hdop, vdop, tdop].every(Number.isFinite)) return bad;
  const pdop = Math.hypot(hdop, vdop);
  return { gdop: Math.hypot(pdop, tdop), pdop, hdop, vdop, tdop, degenerate: false };
}

export function solveGnss({ epochSeconds, latitudeDeg, longitudeDeg, mask, correctionsAvailable = false }) {
  const satellites = maskSky(constellationAt(epochSeconds, latitudeDeg, longitudeDeg), mask);
  const used = satellites.filter((s) => s.visible);
  const dop = computeDop(used);
  let fix;
  if (used.length < 3 || (!Number.isFinite(dop.hdop) && used.length < 4)) fix = used.length >= 3 ? '2D' : 'NONE';
  else if (used.length < 4 || dop.degenerate) fix = '2D';
  else if (correctionsAvailable && dop.hdop <= RTK_FIXED_MAX_HDOP) fix = 'RTK_FIXED';
  else if (correctionsAvailable && dop.hdop <= RTK_FLOAT_MAX_HDOP) fix = 'RTK_FLOAT';
  else fix = '3D';
  const uere = fix === 'RTK_FIXED' ? 0.02 : fix === 'RTK_FLOAT' ? 0.35 : USER_EQUIVALENT_RANGE_ERROR_M;
  const aboveMask = satellites.filter((s) => s.elevationDeg >= ELEVATION_MASK_DEG).length;
  return {
    satellites,
    usedCount: used.length,
    aboveMask,
    terrainBlocked: satellites.filter((s) => s.maskedBy === 'TERRAIN').length,
    canopyBlocked: satellites.filter((s) => s.maskedBy === 'CANOPY').length,
    dop,
    fix,
    sigmaHorizontalM: dop.degenerate ? Infinity : dop.hdop * uere,
    sigmaVerticalM: dop.degenerate ? Infinity : dop.vdop * uere,
  };
}

/* ---- the sky over a point of this field (`app/sky-occlusion.ts`) ------------ */

/** Skyline elevation angle per bearing bucket, marched over the heightfield to its edge. */
export function horizonProfile(field, x, z, { buckets = 36, antennaM = 1.6, spacingM = 2 } = {}) {
  const eye = field.groundY(x, z) + antennaM;
  const angles = new Array(buckets).fill(0);
  for (let k = 0; k < buckets; k++) {
    const b = ((k / buckets) * 360) * DEG;
    const ex = Math.sin(b);
    const ez = -Math.cos(b);
    let hi = 0;
    for (let d = spacingM; d < 300; d += spacingM) {
      const px = x + ex * d;
      const pz = z + ez * d;
      if (!field.inside(px, pz)) break;
      const ang = Math.atan2(field.groundY(px, pz) - eye, d) / DEG;
      if (ang > hi) hi = ang;
    }
    angles[k] = hi;
  }
  return angles;
}

/** One crown in leaf passes about a quarter of what reaches it at L1. */
export const CROWN_OPACITY = 0.75;

/**
 * Canopy over a point, per bearing bucket: the crowns in that direction, each
 * as the elevation its top reaches and its opacity (radius h/3, the ingest's
 * proportion). `canopyOpacity(profile, az, el)` answers for one satellite.
 */
export function canopyProfile(trees, x, z, { buckets = 36, antennaM = 1.6, rangeM = 60 } = {}) {
  const prof = Array.from({ length: buckets }, () => []);
  const bw = 360 / buckets;
  for (const t of trees) {
    const dx = t.x - x;
    const dz = t.z - z;
    const d = Math.hypot(dx, dz);
    if (d > rangeM) continue;
    if (d < Math.max(0.5, t.r)) {
      // Under the crown: it covers the sky up to straight overhead.
      if (t.h > antennaM) for (const b of prof) b.push(90);
      continue;
    }
    let bearing = Math.atan2(dx, -dz) / DEG;
    if (bearing < 0) bearing += 360;
    const half = Math.atan2(t.r, d) / DEG;
    const reach = Math.atan2(Math.max(0, t.h - antennaM), d - t.r) / DEG;
    if (reach <= 0 || half <= 0) continue;
    const spread = Math.max(0, Math.round(half / bw));
    const c = Math.round(bearing / bw);
    for (let o = -spread; o <= spread; o++) prof[(((c + o) % buckets) + buckets) % buckets].push(reach);
  }
  return prof;
}

/** Opacity a satellite at (az, el) meets: every crown in its bearing that reaches above it. */
export function canopyOpacity(prof, az, el, crown = CROWN_OPACITY) {
  const n = prof.length;
  const b = prof[Math.floor(((((az % 360) + 360) % 360) / 360) * n) % n];
  let pass = 1;
  for (const reach of b) if (reach > el) pass *= 1 - crown;
  return 1 - pass;
}

const atBucket = (profile, bearing) => {
  const n = profile.length;
  const p = ((((bearing % 360) + 360) % 360) / 360) * n;
  const lo = Math.floor(p) % n;
  const hi = (lo + 1) % n;
  const t = p - Math.floor(p);
  return profile[lo] * (1 - t) + profile[hi] * t;
};

/** The fix a receiver `antennaM` above (x, z) gets at `epochSeconds`. */
export function gnssAt(field, trees, site, x, z, epochSeconds, { antennaM = 1.6, corrections = false, crown = CROWN_OPACITY } = {}) {
  const horizon = horizonProfile(field, x, z, { antennaM });
  const canopy = canopyProfile(trees, x, z, { antennaM });
  const fix = solveGnss({
    epochSeconds,
    latitudeDeg: site.latitude,
    longitudeDeg: site.longitude,
    correctionsAvailable: corrections,
    mask: { horizonAt: (az) => atBucket(horizon, az), canopyAt: (az, el) => canopyOpacity(canopy, az, el, crown) },
  });
  // Share of the sky ring below 30° the wood is taking, for the record.
  let cov = 0;
  for (let k = 0; k < canopy.length; k++) cov += canopyOpacity(canopy, (k + 0.5) * (360 / canopy.length), 15, crown);
  return { ...fix, skylineMaxDeg: Math.max(...horizon), canopyCover: cov / canopy.length };
}
