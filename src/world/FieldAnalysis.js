/**
 * What the 양평 ground means to a machine, not just where it is.
 *
 * The terrain package gives height, grade and a road bit. The operations
 * console the field was baked from reads far more off the same numbers -- how
 * fast each platform can make way across a cell and why not faster, and
 * whether a radio at a bay reaches the relay mast over the ridge and through
 * the wood. Without those the dataset says "7° grade, terrain" where the
 * console says "SLOW-GO for the UGV, limited by surface; link degraded, 11 m
 * of canopy in the path", and an episode recorded here cannot be lined up
 * against a mission planned there.
 *
 * Ported from the twin, not reinvented:
 *  - mobility: `app/mobility-map.ts` `mobilityAt()` -- NRMM-style
 *    speed-made-good from a resistance limit (grade + rolling resistance on
 *    one power budget), the surface's own speed ceiling and a ride limit on
 *    terrain roughness, with hard NO-GO on gradeability and traction. Platform
 *    and surface constants are the twin's (`NAVIGATION_AGENT_PROFILES`,
 *    `PLATFORM_PROFILES`, `classifyRoverSurfacePixel`).
 *  - radio: `app/tactical-analysis.ts` -- log-distance path loss, ITU-R P.526
 *    knife-edge diffraction summed over Deygout's three edges, ITU-R P.833
 *    foliage loss through a canopy raster of the planted woodland, and the
 *    console's dB-to-percent calibration.
 *
 * One deliberate difference: the twin runs its analysis on the 193 m block
 * scaled up 15.1x into a 2.9 km area of operations. Everything here is in the
 * package's own metres (`frame: "mapled"`), the frame the operator walks in.
 * Grades and the roughness tolerance (a ratio of the cell size) survive that
 * unchanged; the radio design range does not, and is this app's own figure
 * (`LINK_DESIGN_RANGE_M`).
 *
 * Pure module: no three.js, no DOM, no clock -- the browser and the Node smoke
 * test compute the same numbers.
 */

import { gnssAt, FIX_CODES, FIX_KO, CROWN_OPACITY } from './Gnss.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ================================================================== */
/* mobility                                                            */
/* ================================================================== */

/**
 * Surfaces by what the field knows: the two heightfield codes, plus the mud
 * the site turns unpaved ground into once it is soaked (`TerrainSite.surfaceAt`).
 * `terrain` is the twin's probe for code 0, which classifies as its default
 * soil; `road` is the probe for code 1; `mud` is the twin's own mud class.
 */
export const SURFACES = {
  terrain: { material: 'soil', friction: 0.78, rollingResistance: 0.055, speedLimit: 1 },
  road: { material: 'road', friction: 0.98, rollingResistance: 0.035, speedLimit: 1 },
  mud: { material: 'mud', friction: 0.42, rollingResistance: 0.25, speedLimit: 0.42 },
  // The twin's traction figures, as surfaces: fresh snow takes about half the
  // grip and adds the resistance of pushing through it; ice is the case that
  // is dangerous rather than slow.
  snow: { material: 'snow', friction: 0.4, rollingResistance: 0.12, speedLimit: 0.55 },
  ice: { material: 'ice', friction: 0.16, rollingResistance: 0.03, speedLimit: 0.3 },
};

/**
 * The platforms a field episode is labelled for. `maxGrade` (rise/run) is the
 * twin's router limit, `maxSpeedMps` its whole-body profile, `traction` the
 * multiplier on surface friction (tracks 1.45, legs 1.3, wheels 1) and
 * `ride` the roughness, in cells, that halves the speed.
 */
export const PLATFORMS = {
  HUMANOID: { id: 'HUMANOID', ko: '휴머노이드', maxGrade: 1.15, maxSpeedMps: 1.8, traction: 1.3, ride: 0.34 },
  QUADRUPED: { id: 'QUADRUPED', ko: '사족보행', maxGrade: 0.95, maxSpeedMps: 2.6, traction: 1.3, ride: 0.4 },
  UGV: { id: 'UGV', ko: '차륜형 UGV', maxGrade: 0.82, maxSpeedMps: 3, traction: 1, ride: 0.16 },
  TRACKED: { id: 'TRACKED', ko: '궤도형', maxGrade: 0.62, maxSpeedMps: 4.2, traction: 1.45, ride: 0.28 },
};
export const PLATFORM_IDS = Object.keys(PLATFORMS);

/** Banding on speed-made-good, the twin's NRMM thresholds. */
export const NO_GO_SPEED_RATIO = 0.1;
export const SLOW_GO_SPEED_RATIO = 0.5;
export const MOBILITY_CODES = { GO: 0, SLOW_GO: 1, NO_GO: 2 };

/** Steepest-ascent grade (rise/run) by central difference at the cell size. */
export function gradeAt(field, x, z) {
  const s = field.cell;
  const gx = (field.groundY(x + s, z) - field.groundY(x - s, z)) / (2 * s);
  const gz = (field.groundY(x, z + s) - field.groundY(x, z - s)) / (2 * s);
  return Math.hypot(gx, gz);
}

/**
 * RMS residual of the eight neighbouring cells about the local plane, metres.
 * Removing the plane is what makes this roughness rather than slope measured
 * twice: a smooth steep bank has a large grade and almost no residual.
 */
export function roughnessAt(field, x, z) {
  const s = field.cell;
  const c = field.groundY(x, z);
  const gx = (field.groundY(x + s, z) - field.groundY(x - s, z)) / (2 * s);
  const gz = (field.groundY(x, z + s) - field.groundY(x, z - s)) / (2 * s);
  let sum = 0;
  for (let r = -1; r <= 1; r++) {
    for (let k = -1; k <= 1; k++) {
      if (!r && !k) continue;
      const e = field.groundY(x + k * s, z + r * s) - (c + gx * k * s + gz * r * s);
      sum += e * e;
    }
  }
  return Math.sqrt(sum / 8);
}

/* ================================================================== */
/* traversability                                                      */
/* ================================================================== */

/**
 * Footprint-scale filters, the twin's `app/terrain-traversability.ts`: slope,
 * step height and roughness, each scored 1 (flat) .. 0 (at its critical
 * value) and averaged with equal weights -- the structure of ETH/ANYbotics
 * `traversability_estimation` (Wermelinger, Fankhauser et al., IROS 2016).
 *
 * Two things differ from the twin, both because this field is in true metres
 * on a 0.38 m posting where the twin's is a 5.7 m posting of a 15x scaled AO:
 *  - the critical values are the machine's, not the twin's (wheeled step
 *    0.9 m over a 12 m footprint). Step is what each platform can climb: a G1
 *    humanoid's stair rise, Spot/ANYmal's ~30 cm, a 6x6 wheeled UGV's ~20 cm wheel
 *    radius, a tracked UGV's ~40 cm. Roughness tolerance is half the step, so
 *    a clean break trips the step filter first and roughness is left to
 *    ground that is broken everywhere. The slope filter uses the platform's
 *    router limit (`maxGrade`), so it agrees with the mobility GRADE NO-GO.
 *  - step is measured the way the reference measures it, on a small window,
 *    and not as the twin's residual after a plane fit: at this posting there
 *    is a small window to use, and the plane fit absorbs part of a break as
 *    slope (a 30 cm curb read 18 cm).
 */
export const TRAVERSABILITY = {
  HUMANOID: { footprintRadiusM: 0.4, criticalStepM: 0.25, criticalRoughnessM: 0.125 },
  QUADRUPED: { footprintRadiusM: 0.55, criticalStepM: 0.3, criticalRoughnessM: 0.15 },
  UGV: { footprintRadiusM: 0.7, criticalStepM: 0.2, criticalRoughnessM: 0.1 },
  TRACKED: { footprintRadiusM: 0.9, criticalStepM: 0.4, criticalRoughnessM: 0.2 },
};
export const TRAV_LIMITS = ['slope', 'step', 'roughness'];
export const TRAV_LIMIT_KO = { slope: '경사', step: '단차', roughness: '거칠기' };

/** The eight ring offsets the footprint is sampled on; symmetric, so the plane fit separates. */
const RING = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
];

/** The four grid lines through a node the step stencil runs along, in cells. */
const LINES = [[1, 0], [0, 1], [1, 1], [1, -1]];
const _line = new Float64Array(33);

const filterScore = (v, critical) => (critical > 0 ? clamp(1 - v / critical, 0, 1) : 0);

/**
 * Slope, step and roughness under a platform's footprint at (x, z).
 *
 * Slope and roughness come from the least-squares plane through a ring at the
 * footprint radius: its gradient, and the RMS of what it does not explain.
 *
 * Step is the largest second difference, h(t + 2d) - 2h(t + d) + h(t), along
 * the four grid lines (two axes, two diagonals) through the grid node nearest
 * the centre, every phase t from -2d to 0: zero on any plane whatever its
 * grade, and the full height of a break between two nodes. The stencil sits
 * on the nodes because the field is bilinear between them -- a break is drawn
 * across one cell, and a stencil off the nodes straddles it and reads a
 * fraction of it. `d` is half the footprint rounded to whole cells, at least
 * one; a rise spread wider than that is a ramp, and the slope filter's. A
 * crease (a crest, a ditch bottom) reads as its change of grade times `d`,
 * the approach angle a vehicle meets there anyway.
 *
 * A footprint that would hang off the field is moved in until it fits: past
 * the edge the sampler clamps to a flat apron, and that kink is not ground.
 */
export function traversabilityAt(field, x, z, platform) {
  const p = typeof platform === 'string' ? PLATFORMS[platform] : platform;
  const t = TRAVERSABILITY[p.id];
  const R = t.footprintRadiusM;
  const cell = field.cell || R / 2;
  const n = Math.min(8, Math.max(1, Math.round(R / 2 / cell)));
  const b = field.bounds;
  if (b) {
    const m = Math.max(R, 2 * n * cell * Math.SQRT2);
    x = clamp(x, b.minX + m, b.maxX - m);
    z = clamp(z, b.minZ + m, b.maxZ - m);
  }
  const c = field.groundY(x, z);
  const e = new Float64Array(8);
  let gxn = 0;
  let gzn = 0;
  for (let k = 0; k < 8; k++) {
    const [ux, uz] = RING[k];
    e[k] = field.groundY(x + ux * R, z + uz * R) - c;
    gxn += ux * e[k];
    gzn += uz * e[k];
  }
  const ox = b ? b.minX : 0;
  const oz = b ? b.minZ : 0;
  const nx = ox + Math.round((x - ox) / cell) * cell;
  const nz = oz + Math.round((z - oz) / cell) * cell;
  let stepM = 0;
  for (const [ux, uz] of LINES) {
    for (let j = 0; j <= 4 * n; j++) _line[j] = field.groundY(nx + ux * (j - 2 * n) * cell, nz + uz * (j - 2 * n) * cell);
    for (let j = 0; j <= 2 * n; j++) {
      const kink = Math.abs(_line[j + 2 * n] - 2 * _line[j + n] + _line[j]);
      if (kink > stepM) stepM = kink;
    }
  }
  // The ring is symmetric about the centre, so sum(ux^2) = sum(uz^2) = 4 and
  // the cross terms vanish: two independent 1-D fits are the plane.
  const gx = gxn / (4 * R);
  const gz = gzn / (4 * R);
  let sq = 0;
  for (let k = 0; k < 8; k++) {
    const r = e[k] - (gx * RING[k][0] + gz * RING[k][1]) * R;
    sq += r * r;
  }
  const slope = Math.hypot(gx, gz);
  const roughnessM = Math.sqrt(sq / 8);
  const slopeScore = filterScore(slope, p.maxGrade);
  const stepScore = filterScore(stepM, t.criticalStepM);
  const roughnessScore = filterScore(roughnessM, t.criticalRoughnessM);
  const limiting = slopeScore <= stepScore && slopeScore <= roughnessScore ? 'slope' : stepScore <= roughnessScore ? 'step' : 'roughness';
  return {
    slope,
    stepM,
    roughnessM,
    slopeScore,
    stepScore,
    roughnessScore,
    // Equal weights, as the reference configuration ships them.
    index: (slopeScore + stepScore + roughnessScore) / 3,
    traversable: slopeScore > 0 && stepScore > 0 && roughnessScore > 0,
    limiting,
  };
}

/**
 * Traversability along a straight leg: the worst cell says whether the leg is
 * possible at all, the mean how hard it is. The leg's length is the caller's.
 */
export function traversabilityAlong(field, from, to, platform, samples = 24) {
  const n = Math.max(2, Math.round(samples));
  let minIndex = 1;
  let sum = 0;
  let ok = 0;
  let limiting = 'slope';
  let worstAt = 0;
  let maxSlope = 0;
  let maxStepM = 0;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const s = traversabilityAt(field, from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t, platform);
    sum += s.index;
    if (s.traversable) ok++;
    if (s.index < minIndex) {
      minIndex = s.index;
      limiting = s.limiting;
      worstAt = t;
    }
    maxSlope = Math.max(maxSlope, s.slope);
    maxStepM = Math.max(maxStepM, s.stepM);
  }
  return { minIndex, meanIndex: sum / n, traversableRatio: ok / n, limiting, worstAt, maxSlope, maxStepM };
}

/** The power a platform has per unit weight, pinned so road at maxGrade is exactly NO-GO. */
function powerPerWeight(p) {
  const t = Math.atan(p.maxGrade);
  return (Math.sin(t) + SURFACES.road.rollingResistance * Math.cos(t)) * NO_GO_SPEED_RATIO * p.maxSpeedMps;
}

/**
 * Speed-made-good for one platform at one point.
 * A footprint the platform cannot stand on (`trav`, from `traversabilityAt`)
 * is NO-GO by STEP or ROUGHNESS whatever the grade: a 40 cm break in a road
 * deck is a gentle grade at the cell size and still a wall to a small wheel.
 * @param {string} surfaceId 'terrain' | 'road' | 'mud' | 'snow' | 'ice'
 * @param {{stepScore:number, roughnessScore:number}|null} [trav]
 * @returns {{speedMps:number, ratio:number, cls:'GO'|'SLOW_GO'|'NO_GO', limit:string, grade:number, roughnessM:number}}
 */
export function mobilityAt(field, x, z, platform, surfaceId = 'terrain', grade = gradeAt(field, x, z), roughnessM = roughnessAt(field, x, z), trav = null) {
  const p = typeof platform === 'string' ? PLATFORMS[platform] : platform;
  const surf = SURFACES[surfaceId] || SURFACES.terrain;
  const noGo = (limit) => ({ speedMps: 0, ratio: 0, cls: 'NO_GO', limit, grade, roughnessM });
  if (grade > p.maxGrade) return noGo('GRADE');
  if (trav && trav.stepScore <= 0) return noGo('STEP');
  if (trav && trav.roughnessScore <= 0) return noGo('ROUGHNESS');
  const theta = Math.atan(grade);
  const required = Math.sin(theta) / Math.max(0.05, Math.cos(theta)) + surf.rollingResistance;
  if (surf.friction * p.traction < required) return noGo('TRACTION');

  const gradeR = Math.sin(theta);
  const surfR = surf.rollingResistance * Math.cos(theta);
  const resist = powerPerWeight(p) / Math.max(1e-4, gradeR + surfR);
  const ceiling = p.maxSpeedMps * surf.speedLimit;
  const ride = p.maxSpeedMps / (1 + roughnessM / Math.max(0.01, p.ride * field.cell));
  let v = p.maxSpeedMps;
  let limit = 'NONE';
  if (resist < v) {
    v = resist;
    limit = gradeR >= surfR ? 'GRADE' : 'SURFACE';
  }
  if (ceiling < v) {
    v = ceiling;
    limit = 'SURFACE';
  }
  if (ride < v) {
    v = ride;
    limit = 'ROUGHNESS';
  }
  const ratio = clamp(v / p.maxSpeedMps, 0, 1);
  const cls = ratio < NO_GO_SPEED_RATIO ? 'NO_GO' : ratio < SLOW_GO_SPEED_RATIO ? 'SLOW_GO' : 'GO';
  return { speedMps: v, ratio, cls, limit, grade, roughnessM };
}

/* ================================================================== */
/* canopy                                                              */
/* ================================================================== */

/**
 * The planted woodland as a canopy-height raster: each cell takes the tallest
 * crown over it (two trees side by side make a wider stand, not a taller one)
 * and a cover fraction from crown area. Crown radius is a third of the
 * height, the proportion the twin's ingest plants at.
 */
export function buildCanopy(meta, field, cellM = 1.5) {
  const b = field.bounds;
  const nx = Math.ceil(field.w / cellM) + 1;
  const nz = Math.ceil(field.d / cellM) + 1;
  const heights = new Float32Array(nx * nz);
  const covered = new Float32Array(nx * nz);
  const kinds = meta.scatter.models.map((m) => m.kind);
  let stands = 0;
  for (const [mi, x, z, h] of meta.scatter.rows) {
    if (kinds[mi] !== 'broadleaf' && kinds[mi] !== 'conifer') continue;
    if (!(h > 0)) continue;
    stands++;
    const r = h / 3;
    const c0 = Math.round((x - b.minX) / cellM);
    const r0 = Math.round((z - b.minZ) / cellM);
    const rc = Math.floor(r / cellM);
    const cells = [];
    for (let dr = -rc; dr <= rc; dr++) {
      for (let dc = -rc; dc <= rc; dc++) {
        const rr = r0 + dr;
        const cc = c0 + dc;
        if (rr < 0 || rr >= nz || cc < 0 || cc >= nx || dr * dr + dc * dc > rc * rc) continue;
        cells.push(rr * nx + cc);
      }
    }
    if (!cells.length && r0 >= 0 && r0 < nz && c0 >= 0 && c0 < nx) cells.push(r0 * nx + c0);
    const per = (Math.PI * r * r) / Math.max(1, cells.length);
    for (const i of cells) {
      covered[i] += per;
      if (h > heights[i]) heights[i] = h;
    }
  }
  const density = new Float32Array(nx * nz);
  for (let i = 0; i < density.length; i++) density[i] = Math.min(1, covered[i] / (cellM * cellM));
  const idx = (x, z) => {
    const c = Math.round((x - b.minX) / cellM);
    const r = Math.round((z - b.minZ) / cellM);
    return c < 0 || c >= nx || r < 0 || r >= nz ? -1 : r * nx + c;
  };
  return {
    cellM,
    nx,
    nz,
    stands,
    heights,
    density,
    heightAt: (x, z) => {
      const i = idx(x, z);
      return i < 0 ? 0 : heights[i];
    },
    densityAt: (x, z) => {
      const i = idx(x, z);
      return i < 0 ? 0 : density[i];
    },
  };
}

/* ================================================================== */
/* radio                                                               */
/* ================================================================== */

export const LINK_FREQ_GHZ = 2.4;
export const WAVELENGTH_M = 299792458 / (LINK_FREQ_GHZ * 1e9);
export const PATH_LOSS_EXPONENT = 3;
export const LINK_FULL_SCALE_DB = 40;
export const MIN_DIRECT_LINK_QUALITY = 80;
export const MIN_USABLE_LINK_QUALITY = 45;
const LINK_REFERENCE_MARGIN_DB = (MIN_DIRECT_LINK_QUALITY / 100) * LINK_FULL_SCALE_DB;
/**
 * The range at which a clear path lands exactly on "direct". The twin's 260 m
 * belongs to its 2.9 km scaled AO; on the field at its true 193 m a squad
 * handset reaching the far corner unobstructed is the honest default, so a
 * degraded figure here is the terrain or the wood talking, not the distance.
 */
export const LINK_DESIGN_RANGE_M = 300;
/** Antenna heights above ground: a handset at the shoulder, the relay's mast. */
export const HANDSET_HEIGHT_M = 1.5;
export const RELAY_MAST_M = 6;
export const FOLIAGE_DB_PER_M = 0.4;
export const FOLIAGE_MAX_DB = 18;

export const fresnelRadius = (span) => 8.657 * Math.sqrt(Math.max(span, 1) / 1000 / LINK_FREQ_GHZ);
export const pathLossDb = (d) => 20 * Math.log10((4 * Math.PI) / WAVELENGTH_M) + 10 * PATH_LOSS_EXPONENT * Math.log10(Math.max(1, d));
export const foliageLossDb = (m) => (m > 0 ? FOLIAGE_MAX_DB * (1 - Math.exp(-(m * FOLIAGE_DB_PER_M) / FOLIAGE_MAX_DB)) : 0);

function fresnelKirchhoff(h, d1, d2) {
  d1 = Math.max(1, d1);
  d2 = Math.max(1, d2);
  return h * Math.sqrt((2 * (d1 + d2)) / (WAVELENGTH_M * d1 * d2));
}
/** ITU-R P.526 single knife edge; 6 dB at grazing, nothing well clear of zone 1. */
export function knifeEdgeDb(v) {
  if (v <= -0.78) return 0;
  const s = v - 0.1;
  return 6.9 + 20 * Math.log10(Math.sqrt(s * s + 1) + s);
}

function edge(field, a, ya, b, yb, n) {
  let h = -Infinity;
  let t0 = 0.5;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const d = field.groundY(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t) - (ya + (yb - ya) * t);
    if (d > h) {
      h = d;
      t0 = t;
    }
  }
  return { h: Number.isFinite(h) ? h : 0, t: t0 };
}

/** Deygout: the principal edge, then the worst edge either side of it. */
function deygoutDb(field, a, ya, b, yb, span, n) {
  const p = edge(field, a, ya, b, yb, n);
  const d1 = Math.max(1, span * p.t);
  const d2 = Math.max(1, span - d1);
  const main = knifeEdgeDb(fresnelKirchhoff(p.h, d1, d2));
  if (p.h <= 0) return main;
  const peak = { x: a.x + (b.x - a.x) * p.t, z: a.z + (b.z - a.z) * p.t };
  const py = ya + (yb - ya) * p.t + p.h;
  const m = Math.max(3, Math.round(n / 2));
  const L = edge(field, a, ya, peak, py, m);
  const R = edge(field, peak, py, b, yb, m);
  const l1 = Math.max(1, d1 * L.t);
  const r1 = Math.max(1, d2 * R.t);
  return main + knifeEdgeDb(fresnelKirchhoff(L.h, l1, Math.max(1, d1 - l1))) + knifeEdgeDb(fresnelKirchhoff(R.h, r1, Math.max(1, d2 - r1)));
}

/**
 * The ground and the wood between two antennas.
 * @param {{x:number,z:number}} a
 * @param {{x:number,z:number}} b
 */
export function lineOfSight(field, a, ha, b, hb, canopy = null, spacing = 1) {
  const span = Math.hypot(b.x - a.x, b.z - a.z);
  const ya = field.groundY(a.x, a.z) + ha;
  const yb = field.groundY(b.x, b.z) + hb;
  const n = clamp(Math.round(span / spacing), 4, 400);
  let worst = -Infinity;
  let worstT = 0.5;
  let foliage = 0;
  const step = span / n;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const g = field.groundY(x, z);
    const s = ya + (yb - ya) * t;
    if (g - s > worst) {
      worst = g - s;
      worstT = t;
    }
    if (canopy) {
      const top = g + canopy.heightAt(x, z);
      if (s < top && s > g) foliage += step * canopy.densityAt(x, z);
    }
  }
  return {
    distanceM: span,
    blocked: worst > 0,
    obstructionM: Math.max(0, worst),
    clearanceM: Math.max(0, -worst),
    controllingT: worstT,
    fresnelM: fresnelRadius(span),
    diffractionDb: deygoutDb(field, a, ya, b, yb, span, n),
    foliageM: foliage,
  };
}

/** Margin left as 0..100, calibrated so a clear path at the design range reads 80. */
export function linkQuality(los, designRange = LINK_DESIGN_RANGE_M) {
  const budget = pathLossDb(designRange) + LINK_REFERENCE_MARGIN_DB;
  const margin = budget - (pathLossDb(los.distanceM) + los.diffractionDb + foliageLossDb(los.foliageM));
  return clamp(Math.round((margin / LINK_FULL_SCALE_DB) * 100), 0, 100);
}
export const linkState = (q) => (q >= MIN_DIRECT_LINK_QUALITY ? 'direct' : q >= MIN_USABLE_LINK_QUALITY ? 'degraded' : 'blocked');
export const LINK_KO = { direct: '직접 통신', degraded: '통신 저하', blocked: '통신 두절' };

/**
 * Seeing is not the radio: light does not diffract round a ridge, and a few
 * metres of crown hide a man where a 2.4 GHz link loses a few dB. A target is
 * visible when the ground leaves the sightline open and the density-weighted
 * canopy in it is under this many metres -- this app's figure, not the twin's.
 */
export const VISUAL_FOLIAGE_OPAQUE_M = 8;
export const OBSERVER_EYE_M = 1.7;

/* ================================================================== */
/* the field, analysed once                                            */
/* ================================================================== */

/** Site works by role and checkpoint, out of the baked twin. */
export function namedPlaces(meta) {
  const KO = { camp: '숙영지', 'motor-pool': '차량 정비장', range: '사격장', relay: '중계소' };
  return (meta.siteWorks || []).map((w) => {
    const id = w.role ? w.role.toUpperCase() : w.id;
    const ko = w.role ? KO[w.role] || w.role : `검문소 ${w.id.split('-').pop()}`;
    return { id, role: w.role || 'checkpoint', ko, x: w.x, z: w.z, r: w.clearingMeters, yaw: w.yaw ?? 0 };
  });
}

/**
 * Everything above, bound to one field. Rasters are built lazily per
 * platform at `mapCell` metres and cached, so asking for a frame's class is a
 * lookup; the radio link is solved on demand and cached on a 2 m grid.
 */
export class FieldAnalysis {
  /**
   * @param {import('./Heightfield.js').Heightfield} field
   * @param {object} meta terrain.json
   * @param {{surfaceAt?:(x:number,z:number)=>string, mapCell?:number}} [opts]
   */
  constructor(field, meta, { surfaceAt = null, mapCell = 1 } = {}) {
    this.field = field;
    this.meta = meta;
    this.surfaceAt = surfaceAt || ((x, z) => field.surfaceAt(x, z));
    this.places = namedPlaces(meta);
    const relay = this.places.find((p) => p.role === 'relay');
    this.relay = relay ? { x: relay.x, z: relay.z, mast: RELAY_MAST_M } : null;
    this.canopy = buildCanopy(meta, field);
    // Crowns for the GNSS sky mask: the planted broadleaves, and the artist's
    // trees where the scatter has none (the ones the site draws).
    const kinds = meta.scatter.models.map((m) => m.kind);
    const planted = meta.scatter.rows.filter((r) => kinds[r[0]] === 'broadleaf' || kinds[r[0]] === 'conifer');
    this.crowns = planted.map((r) => ({ x: r[1], z: r[2], h: r[3], r: r[3] / 3 }));
    for (const t of meta.props?.trunks || []) {
      if (!planted.some((r) => Math.hypot(r[1] - t.x, r[2] - t.z) < 1)) this.crowns.push({ x: t.x, z: t.z, h: t.h, r: t.h / 3 });
    }
    this._gnss = new Map();
    /** Leaf-on fraction of the broadleaf wood (`Sun.foliageDensityAt`); 1 = full leaf. */
    this.foliage = 1;
    /**
     * How wet the crowns are, 0..1. ITU-R P.833 puts wet vegetation several dB
     * above dry over the same path; the twin charges 2.6 dB at fully wet, on a
     * path that crosses the wood at all.
     */
    this.canopyWet = 0;
    // The range's marker cone stands where the twin's range is overseen from;
    // it is the observation post a bounding move is exposed to.
    const mk = meta.props?.marker;
    const rng = this.places.find((p) => p.role === 'range');
    this.observer = mk ? { id: 'OP-RANGE', x: mk.x, z: mk.z } : rng ? { id: 'OP-RANGE', x: rng.x, z: rng.z } : null;
    this.mapCell = mapCell;
    this.nx = Math.ceil(field.w / mapCell) + 1;
    this.nz = Math.ceil(field.d / mapCell) + 1;
    this._maps = new Map();
    this._links = new Map();
    this._ground = null;
  }

  /** Grade and roughness per raster cell, shared by every platform. */
  _groundRaster() {
    if (this._ground) return this._ground;
    const { nx, nz, mapCell: s, field: f } = this;
    const grade = new Float32Array(nx * nz);
    const rough = new Float32Array(nx * nz);
    for (let r = 0; r < nz; r++) {
      for (let c = 0; c < nx; c++) {
        const x = f.bounds.minX + c * s;
        const z = f.bounds.minZ + r * s;
        grade[r * nx + c] = gradeAt(f, x, z);
        rough[r * nx + c] = roughnessAt(f, x, z);
      }
    }
    return (this._ground = { grade, rough });
  }

  /**
   * One platform's footprint traversability per raster cell: the index
   * (0..100), the limiting filter (TRAV_LIMITS order) and which filters are
   * at their critical value (bit 1 step, bit 2 roughness). Ground does not
   * change with the weather, so this is built once per platform.
   */
  traversabilityMap(platformId) {
    this._trav ??= new Map();
    if (this._trav.has(platformId)) return this._trav.get(platformId);
    const { nx, nz, mapCell: s, field: f } = this;
    const p = PLATFORMS[platformId];
    const index = new Uint8Array(nx * nz);
    const limit = new Uint8Array(nx * nz);
    const blocked = new Uint8Array(nx * nz);
    let sum = 0;
    let stepCells = 0;
    for (let r = 0; r < nz; r++) {
      for (let c = 0; c < nx; c++) {
        const i = r * nx + c;
        const t = traversabilityAt(f, f.bounds.minX + c * s, f.bounds.minZ + r * s, p);
        index[i] = Math.round(t.index * 100);
        limit[i] = TRAV_LIMITS.indexOf(t.limiting);
        blocked[i] = (t.stepScore <= 0 ? 1 : 0) | (t.roughnessScore <= 0 ? 2 : 0);
        if (blocked[i] & 1) stepCells++;
        sum += t.index;
      }
    }
    const map = { platform: platformId, nx, nz, cell: s, index, limit, blocked, meanIndex: sum / (nx * nz), stepBlocked: stepCells / (nx * nz) };
    this._trav.set(platformId, map);
    return map;
  }

  /** Every platform's traversability index at a point, 0..100, in PLATFORM_IDS order. */
  traversabilityIndicesAt(x, z) {
    const { nx, nz, mapCell: s, field: f } = this;
    const c = clamp(Math.round((x - f.bounds.minX) / s), 0, nx - 1);
    const r = clamp(Math.round((z - f.bounds.minZ) / s), 0, nz - 1);
    return PLATFORM_IDS.map((id) => this.traversabilityMap(id).index[r * nx + c]);
  }

  /** The full footprint sample, for the panel and the episode card. */
  traversabilityAt(x, z, platformId) {
    return traversabilityAt(this.field, x, z, PLATFORMS[platformId]);
  }

  /**
   * GO / SLOW-GO / NO-GO raster for a platform under the current surface
   * function (so rain's mud shows up). `key` lets the caller invalidate on a
   * weather change without rebuilding the ground raster.
   */
  mobilityMap(platformId, key = 'dry') {
    const id = `${platformId}|${key}`;
    if (this._maps.has(id)) return this._maps.get(id);
    const { nx, nz, mapCell: s, field: f } = this;
    const { grade, rough } = this._groundRaster();
    const p = PLATFORMS[platformId];
    const trav = this.traversabilityMap(platformId);
    const cls = new Uint8Array(nx * nz);
    const ratio = new Uint8Array(nx * nz);
    const counts = [0, 0, 0];
    for (let r = 0; r < nz; r++) {
      for (let c = 0; c < nx; c++) {
        const i = r * nx + c;
        const x = f.bounds.minX + c * s;
        const z = f.bounds.minZ + r * s;
        const b = trav.blocked[i];
        const m = mobilityAt(f, x, z, p, this.surfaceAt(x, z), grade[i], rough[i], b ? { stepScore: b & 1 ? 0 : 1, roughnessScore: b & 2 ? 0 : 1 } : null);
        cls[i] = MOBILITY_CODES[m.cls];
        ratio[i] = Math.round(m.ratio * 100);
        counts[cls[i]]++;
      }
    }
    const n = nx * nz;
    const map = { platform: platformId, key, nx, nz, cell: s, cls, ratio, go: counts[0] / n, slowGo: counts[1] / n, noGo: counts[2] / n };
    this._maps.set(id, map);
    return map;
  }

  invalidate() {
    this._maps.clear();
  }

  /**
   * The season's leaf cover. A bare broadleaf wood passes a radio, a GNSS
   * signal and a line of sight that a wood in leaf does not; every canopy term
   * below scales with it. Clears the cached links and fixes when it changes.
   */
  setCanopyWet(wet) {
    const w = clamp(wet, 0, 1);
    if (Math.abs(w - this.canopyWet) < 1e-3) return false;
    this.canopyWet = w;
    this._links.clear();
    return true;
  }

  setFoliage(density) {
    const d = clamp(density, 0, 1);
    if (Math.abs(d - this.foliage) < 1e-3) return false;
    this.foliage = d;
    this._links.clear();
    this._gnss.clear();
    return true;
  }

  /** Every platform's class at a point, as codes in PLATFORM_IDS order. */
  mobilityCodesAt(x, z, key = 'dry') {
    const { nx, nz, mapCell: s, field: f } = this;
    const c = clamp(Math.round((x - f.bounds.minX) / s), 0, nx - 1);
    const r = clamp(Math.round((z - f.bounds.minZ) / s), 0, nz - 1);
    return PLATFORM_IDS.map((id) => this.mobilityMap(id, key).cls[r * nx + c]);
  }

  /** Full mobility sample for the panel and the episode card. */
  mobilityAt(x, z, platformId) {
    const f = this.field;
    return mobilityAt(f, x, z, PLATFORMS[platformId], this.surfaceAt(x, z), gradeAt(f, x, z), roughnessAt(f, x, z), traversabilityAt(f, x, z, PLATFORMS[platformId]));
  }

  /** A handset at (x, z) to the relay mast. Cached on a 2 m grid. */
  linkToRelay(x, z, height = HANDSET_HEIGHT_M) {
    if (!this.relay) return null;
    const k = `${Math.round(x / 2)},${Math.round(z / 2)},${height}`;
    let hit = this._links.get(k);
    if (!hit) {
      const los = lineOfSight(this.field, { x, z }, height, this.relay, this.relay.mast, this.canopy);
      // P.833's loss is for foliage in leaf; a bare stand is charged its leaf-on share.
      const wetDb = los.foliageM > 0 ? 2.6 * this.canopyWet : 0;
      const quality = Math.max(0, Math.round(linkQuality({ ...los, foliageM: los.foliageM * this.foliage }) - (wetDb / LINK_FULL_SCALE_DB) * 100));
      hit = { ...los, quality, state: linkState(quality), leafOn: this.foliage };
      if (this._links.size > 4096) this._links.clear();
      this._links.set(k, hit);
    }
    return hit;
  }

  /**
   * Can the observation post see a head at (x, z), `height` m above ground?
   * @returns {{visible:boolean, distanceM:number, obstructionM:number, foliageM:number}|null}
   */
  exposure(x, z, height) {
    const o = this.observer;
    if (!o) return null;
    const los = lineOfSight(this.field, o, OBSERVER_EYE_M, { x, z }, height, this.canopy, 0.5);
    return {
      visible: !los.blocked && los.foliageM * this.foliage < VISUAL_FOLIAGE_OPAQUE_M,
      distanceM: los.distanceM,
      obstructionM: los.obstructionM,
      foliageM: los.foliageM,
    };
  }

  /**
   * The GNSS fix a receiver `antennaM` up at (x, z) gets at `epochSeconds`
   * (`Gnss.js`, the twin's model). Cached per 2 m cell and per minute: the
   * constellation moves a degree in four.
   */
  // No RTK by default: nothing in the twin says the field has a base station,
  // so a fix is code-phase (sigma = HDOP x 2.5 m) unless a caller says so.
  gnssAt(x, z, epochSeconds, geo, { antennaM = 1.6, corrections = false } = {}) {
    const k = `${Math.round(x / 2)},${Math.round(z / 2)},${Math.round(epochSeconds / 60)},${antennaM},${corrections}`;
    let hit = this._gnss.get(k);
    if (!hit) {
      const g = gnssAt(this.field, this.crowns, geo, x, z, Math.round(epochSeconds / 60) * 60, { antennaM, corrections, crown: CROWN_OPACITY * this.foliage });
      hit = {
        fix: g.fix,
        code: FIX_CODES[g.fix],
        ko: FIX_KO[g.fix],
        used: g.usedCount,
        above_mask: g.aboveMask,
        terrain_blocked: g.terrainBlocked,
        canopy_blocked: g.canopyBlocked,
        hdop: Number.isFinite(g.dop.hdop) ? Math.round(g.dop.hdop * 100) / 100 : null,
        sigma_h_m: Number.isFinite(g.sigmaHorizontalM) ? Math.round(g.sigmaHorizontalM * 100) / 100 : null,
        canopy_cover: Math.round(g.canopyCover * 100) / 100,
      };
      if (this._gnss.size > 8192) this._gnss.clear();
      this._gnss.set(k, hit);
    }
    return hit;
  }

  /** Where the observation post sees a head `height` m up, per `cell` m cell. */
  viewshedMap(cell = 2, height = 1.7) {
    const f = this.field;
    const nx = Math.ceil(f.w / cell) + 1;
    const nz = Math.ceil(f.d / cell) + 1;
    const seen = new Uint8Array(nx * nz);
    let n = 0;
    for (let r = 0; r < nz; r++) {
      for (let c = 0; c < nx; c++) {
        const e = this.exposure(f.bounds.minX + c * cell, f.bounds.minZ + r * cell, height);
        if (e?.visible) {
          seen[r * nx + c] = 1;
          n++;
        }
      }
    }
    return { nx, nz, cell, seen, seenFrac: n / (nx * nz) };
  }

  /** Link quality to the relay over the field, 0..100 per `cell` m cell. */
  coverageMap(cell = 4) {
    const f = this.field;
    const nx = Math.ceil(f.w / cell) + 1;
    const nz = Math.ceil(f.d / cell) + 1;
    const q = new Uint8Array(nx * nz);
    const counts = { direct: 0, degraded: 0, blocked: 0 };
    for (let r = 0; r < nz; r++) {
      for (let c = 0; c < nx; c++) {
        const x = f.bounds.minX + c * cell;
        const z = f.bounds.minZ + r * cell;
        const l = this.linkToRelay(x, z);
        q[r * nx + c] = l ? l.quality : 0;
        counts[l ? l.state : 'blocked']++;
      }
    }
    const n = nx * nz;
    return { nx, nz, cell, q, direct: counts.direct / n, degraded: counts.degraded / n, blocked: counts.blocked / n };
  }

  /** The nearest named place and how far it is, for "where was this recorded". */
  placeAt(x, z) {
    let best = null;
    for (const p of this.places) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (!best || d < best.d) best = { ...p, d };
    }
    return best && { id: best.id, ko: best.ko, d: Math.round(best.d * 10) / 10, inside: best.d <= best.r };
  }
}
