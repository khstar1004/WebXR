/**
 * A long-wave infrared (LWIR, 8-14 um) picture of a synthetic frame.
 *
 * The twin's optical verdict sends a camera to thermal below about a lux, and
 * a night collection with only RGB labels teaches a perception model nothing
 * about the sensor it will actually use. This turns a frame's labels and
 * depth into apparent temperatures. It is an engineering approximation, not
 * a radiometric simulation -- per-class surface temperature from the air, the
 * sun and the sky, the slope's aspect to the sun, path attenuation toward the
 * air, and sensor noise -- and every sample says so.
 *
 * Inputs it reads, all already in the twin's frame and the field's state:
 *  - air temperature (the twin's 양평 annual + diurnal curve, `Sun.temperatureAt`),
 *  - sun altitude and direction, cloud cover, snow cover, wetness, visibility;
 *  - per pixel: class, instance, view depth, and the terrain normal at the
 *    pixel's world point (rebuilt from depth, intrinsics and pose).
 *
 * Model, per class (deltas over air, degrees C):
 *  - solar gain  G = Gmax * absorptivity * sin(alt)^0.8 * (1 - 0.75 cloud),
 *    times max(0.2, n . sun) on the ground -- a scarp facing the sun runs hot;
 *  - night radiative cooling  C = Cmax * (1 - 0.8 cloud) on what sees the sky;
 *  - snow and ice cannot exceed 0 C; vegetation transpires and stays near air;
 *    thin metal swings widest and reads cold at night (low emissivity sees the
 *    sky); robots and hands carry their own heat;
 *  - sky: air - (22 clear .. 5 overcast);
 *  - path: apparent = tau T + (1 - tau) T_air, tau = exp(-d / (5 V)), V the
 *    visibility -- LWIR sees roughly five times past the visible in haze;
 *  - NETD 50 mK Gaussian noise.
 *
 * Pure module (no three.js, no DOM).
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Per class id (SyntheticCapture.CLASSES): [absorptivity, max solar gain C, night cooling C, kind]. */
const SURFACE = {
  1: [0.8, 14, 4, 'ground'], // terrain
  2: [0.9, 18, 3, 'ground'], // road
  3: [0.6, 3, 1.5, 'veg'], // tree
  4: [0.6, 4, 2, 'veg'], // undergrowth
  5: [0.7, 12, 1, 'mass'], // rock: slow, warm at night
  6: [0.75, 20, 6, 'metal'], // structure
  7: [0.75, 16, 5, 'metal'], // station equipment
  8: [0.7, 8, 2, 'object'], // task object
  9: [0, 0, 0, 'robot'], // humanoid
  10: [0, 0, 0, 'skin'], // operator hand
  11: [0.7, 8, 3, 'ground'], // backdrop
  12: [0.8, 12, 3, 'object'], // range target (plywood)
  13: [0.85, 7, 2, 'ground'], // mud: evaporative
  14: [0.2, 2, 4, 'snow'], // snow
  15: [0.3, 2, 3, 'snow'], // ice
};

export const THERMAL_SENSOR = { band: 'LWIR 8-14 um', netdK: 0.05, encoding: 'uint16 centikelvin (K x 100), 0 = no data' };

/** Rotate v by unit quaternion q = [x, y, z, w]. */
function rot(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}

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

/** Surface temperature (C) of one class under `env`, before path and noise. */
export function surfaceTemperature(cls, env, sunFacing = 1, instHash = 0) {
  const T = env.airC;
  const day = Math.max(0, Math.sin((env.sunAltDeg * Math.PI) / 180));
  const sky = 1 - 0.75 * clamp(env.cloud, 0, 1);
  const night = env.sunAltDeg < 0 ? 1 - 0.8 * clamp(env.cloud, 0, 1) : 0;
  if (cls === 0) return T - (22 - 17 * clamp(env.cloud, 0, 1));
  if (cls === 9) return T + 16 + instHash * 2; // motors and electronics run warm
  if (cls === 10) return Math.max(T + 6, 31 + instHash); // skin, cooled in the cold
  if (cls === 16) return Math.max(T + 9, 24 + instHash); // a clothed person: warm through the kit
  if (cls === 17) return T + 9 + 10 * Math.pow(day, 0.8) * sky + instHash; // engine and a sunlit body
  if (cls === 18) return T + 12 + instHash; // a walking robot's actuators
  const s = SURFACE[cls] || SURFACE[7];
  const [abs, gain, cool, kind] = s;
  const facing = kind === 'ground' || kind === 'mass' || kind === 'snow' ? Math.max(0.2, sunFacing) : 0.7;
  let t = T + gain * abs * Math.pow(day, 0.8) * sky * facing - cool * night + instHash * 0.6;
  if (kind === 'mass' && env.sunAltDeg < 0) t += 2.5; // rock gives back the day's heat
  if (kind === 'veg') t = T + (t - T) * 0.5; // transpiration holds a leaf near the air
  if (env.wet > 0.5 && kind !== 'snow') t = T + (t - T) * 0.6; // evaporation
  if (kind === 'snow') t = Math.min(t, 0);
  // Thin snow over ground pulls it toward 0 C.
  if ((kind === 'ground' || kind === 'mass') && env.snowCover > 0) t = t + (Math.min(t, 0) - t) * clamp(env.snowCover, 0, 1) * 0.6;
  return t;
}

/**
 * Apparent temperature per pixel.
 * @param {object} f  { cls:Uint8Array, inst:Uint16Array, depth:Uint16Array (cm), width, height, fx, fy, cx, cy, position:[3], quaternion:[4] }
 * @param {object} env { airC, sunAltDeg, sunDir:[3], cloud, snowCover, wet, visibilityM }
 * @param {{normalAt?:(x:number,z:number)=>number[], seed?:number}} [opt]
 * @returns {{ cK: Uint16Array, minC:number, maxC:number, byClass: Record<number, number> }}
 */
export function thermalImage(f, env, { normalAt = null, seed = 1 } = {}) {
  const { width: W, height: H } = f;
  const out = new Uint16Array(W * H);
  const rnd = prng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
  const vis = Math.max(6, env.visibilityM || 400);
  const sun = env.sunDir || [0, 1, 0];
  let minC = Infinity;
  let maxC = -Infinity;
  const sum = {};
  const n = {};
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const c = f.cls[i];
      const d = f.depth[i] / 100;
      let facing = 1;
      if (normalAt && d > 0 && (c === 1 || c === 2 || c === 13 || c === 14 || c === 15 || c === 5)) {
        // The pixel's world point, from view depth through the pinhole.
        const v = [((x + 0.5 - f.cx) / f.fx) * d, (-(y + 0.5 - f.cy) / f.fy) * d, -d];
        const r = rot(f.quaternion, v);
        const nrm = normalAt(f.position[0] + r[0], f.position[2] + r[2]);
        facing = nrm[0] * sun[0] + nrm[1] * sun[1] + nrm[2] * sun[2];
      }
      const h = f.inst[i] ? (((f.inst[i] * 2654435761) >>> 0) / 4294967296) * 2 - 1 : 0;
      let t = surfaceTemperature(c, env, facing, h);
      if (c && d > 0) {
        const tau = Math.exp(-d / (5 * vis));
        t = tau * t + (1 - tau) * env.airC;
      }
      t += gauss() * THERMAL_SENSOR.netdK;
      out[i] = clamp(Math.round((t + 273.15) * 100), 1, 65535);
      if (t < minC) minC = t;
      if (t > maxC) maxC = t;
      sum[c] = (sum[c] || 0) + t;
      n[c] = (n[c] || 0) + 1;
    }
  }
  const byClass = {};
  for (const k of Object.keys(sum)) byClass[k] = Math.round((sum[k] / n[k]) * 10) / 10;
  return { cK: out, minC, maxC, byClass };
}

/** Ironbow false colour for a preview, auto-ranged to the frame. */
export function ironbow(t01) {
  const t = clamp(t01, 0, 1);
  const stops = [
    [0, [0, 0, 10]],
    [0.25, [70, 0, 130]],
    [0.5, [200, 30, 90]],
    [0.75, [250, 140, 10]],
    [1, [255, 255, 220]],
  ];
  for (let k = 1; k < stops.length; k++) {
    if (t <= stops[k][0]) {
      const [a, ca] = stops[k - 1];
      const [b, cb] = stops[k];
      const u = (t - a) / (b - a);
      return ca.map((v, j) => Math.round(v + (cb[j] - v) * u));
    }
  }
  return stops[stops.length - 1][1];
}
