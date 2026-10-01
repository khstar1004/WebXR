/**
 * Where the sun is over 양평, and how much light it makes.
 *
 * The field's weather presets fixed one sun direction for every session, so a
 * frame recorded at "rain, 07:10 in December" and one at "rain, noon in June"
 * carried the same shadows and the same label. The operations console prices
 * its optical impact off the real sun for the site; this is that model,
 * ported from the twin's `app/environment-model.ts`:
 *
 *  - NOAA ESRL *Solar Calculation Details* -- fractional-year series for the
 *    equation of time and the declination, quoted verbatim, hour angle from
 *    true solar time.
 *  - horizontal illuminance: clear-sky E ~= 128 000 sin(h)^1.05 by day, a
 *    log-lux interpolation through the published twilight marks below it,
 *    times a cloud transmission.
 *  - optical impact: the console's EO-camera calibration (usable ~10 lx,
 *    comfortable above 200, thermal below 1), capped by visibility.
 *
 * Scene frame as the twin declares it: north is -Z, east is +X.
 *
 * Pure module: the clock is an argument, never read here.
 */

const DEG = Math.PI / 180;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(v, 0, 1);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, v) => {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * The site as the twin geolocates it (`app/site-profiles.ts` yangpyeong):
 * the centre of the nine z15 basemap tiles, KST.
 */
export const YANGPYEONG_SITE = { latitude: 37.526816294295, longitude: 127.49536884238, utcOffsetHours: 9 };

const fractionalYear = (doy, hour) => ((2 * Math.PI) / 365) * (doy - 1 + (hour - 12) / 24);

export function equationOfTimeMinutes(doy, hour = 12) {
  const g = fractionalYear(doy, hour);
  return 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
}

export function solarDeclinationRad(doy, hour = 12) {
  const g = fractionalYear(doy, hour);
  return (
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g)
  );
}

/** Altitude and compass azimuth to a scene direction (north -Z, east +X). */
export function skyDirection(altitudeDeg, azimuthDeg) {
  const a = altitudeDeg * DEG;
  const z = azimuthDeg * DEG;
  const h = Math.cos(a);
  return [h * Math.sin(z), Math.sin(a), -h * Math.cos(z)];
}

/** The sun for a site, a day of the year (1..366) and a local minute of the day. */
export function solarPosition(site, doy, minuteOfDay) {
  const minute = ((minuteOfDay % 1440) + 1440) % 1440;
  const hour = minute / 60;
  const eq = equationOfTimeMinutes(doy, hour);
  const decl = solarDeclinationRad(doy, hour);
  const tst = minute + eq + 4 * site.longitude - 60 * site.utcOffsetHours;
  const ha = (tst / 4 - 180) * DEG;
  const lat = site.latitude * DEG;
  const alt = Math.asin(clamp(Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha), -1, 1));
  // From due south, positive west, then onto the compass; atan2 keeps it
  // continuous across midnight.
  const fromSouth = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat));
  const azimuthDeg = ((fromSouth / DEG + 180) % 360 + 360) % 360;
  const altitudeDeg = alt / DEG;
  return { altitudeDeg, azimuthDeg, direction: skyDirection(altitudeDeg, azimuthDeg) };
}

/** Local minute the sun crosses the meridian. */
export function solarNoonMinute(site, doy) {
  return 720 - 4 * site.longitude - equationOfTimeMinutes(doy) + site.utcOffsetHours * 60;
}

/** Horizontal illuminance in lux, sun only (no moon: the field has no lunar model). */
export function illuminanceLux(sunAltitudeDeg, cloudCover) {
  const T = 1 - 0.86 * clamp01(cloudCover);
  if (sunAltitudeDeg > 0) {
    const lux = 128000 * Math.pow(Math.sin(sunAltitudeDeg * DEG), 1.05) * T;
    return Math.max(lux, 400 * T * smoothstep(0, 3, sunAltitudeDeg));
  }
  const marks = [
    [-18, Math.log10(0.0006)],
    [-12, Math.log10(0.008)],
    [-6, Math.log10(3.4)],
    [0, Math.log10(400)],
  ];
  let log = marks[0][1];
  for (let i = 1; i < marks.length; i++) {
    if (sunAltitudeDeg <= marks[i][0]) {
      if (sunAltitudeDeg >= marks[i - 1][0]) log = lerp(marks[i - 1][1], marks[i][1], (sunAltitudeDeg - marks[i - 1][0]) / (marks[i][0] - marks[i - 1][0]));
      break;
    }
  }
  return Math.max(Math.pow(10, log) * T, 0.0003);
}

export function daylightPhase(alt) {
  if (alt >= 10) return 'day';
  if (alt >= -0.833) return 'golden';
  if (alt >= -6) return 'civil';
  if (alt >= -12) return 'nautical';
  if (alt >= -18) return 'astronomical';
  return 'night';
}
export const PHASE_KO = { day: '주간', golden: '일출·일몰', civil: '시민박명', nautical: '항해박명', astronomical: '천문박명', night: '야간' };

/**
 * What the light and the air leave an EO camera, 0..1, with the console's
 * verdict bands. The visibility ramp is rescaled to this field: the twin's
 * 150..2500 m belongs to its 2.9 km AO, here the far corner is 270 m away.
 */
export function opticalImpact(lux, visibilityM) {
  const light = clamp01(Math.log10(Math.max(lux, 0.001) / 0.5) / Math.log10(200 / 0.5));
  const range = clamp01(smoothstep(15, 260, visibilityM));
  const factor = Math.min(light, range);
  const verdict = factor >= 0.75 ? 'GO' : factor >= 0.4 ? 'LIMITED' : 'NO_GO';
  const limit = range < light ? 'visibility' : 'light';
  return { factor: Math.round(factor * 100) / 100, verdict, limit };
}

const SUN_RAMP = [
  [-6, 0x2d1b2a],
  [-1, 0x8f3f22],
  [2, 0xff8a3c],
  [6, 0xffb066],
  [14, 0xffdcae],
  [30, 0xffedcc],
  [60, 0xfff6e6],
];
/** The twin's sun-colour ramp on altitude, as 0xRRGGBB. */
export function sunColorAt(alt) {
  if (alt <= SUN_RAMP[0][0]) return SUN_RAMP[0][1];
  for (let i = 1; i < SUN_RAMP.length; i++) {
    if (alt <= SUN_RAMP[i][0]) {
      const t = (alt - SUN_RAMP[i - 1][0]) / (SUN_RAMP[i][0] - SUN_RAMP[i - 1][0]);
      return mixHex(SUN_RAMP[i - 1][1], SUN_RAMP[i][1], t);
    }
  }
  return SUN_RAMP[SUN_RAMP.length - 1][1];
}
export function mixHex(a, b, t) {
  const ch = (h, s) => (h >> s) & 255;
  const m = (s) => Math.round(lerp(ch(a, s), ch(b, s), clamp01(t)));
  return (m(16) << 16) | (m(8) << 8) | m(0);
}

/** Day of year (1..366) of a calendar date. */
export function dayOfYear(y, m, d) {
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 86400000);
}

/**
 * The field clock for a session: `?date=YYYY-MM-DD` and `?time=HH:MM` if
 * given, else today's date in KST at a working-day 10:30 -- a session opened
 * at midnight should not go dark unless the night preset or the URL asks.
 * @param {URLSearchParams} q
 * @param {number} now epoch ms
 */
export function fieldClock(q, now, site = YANGPYEONG_SITE) {
  const local = new Date(now + site.utcOffsetHours * 3600000);
  let [y, mo, d] = [local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate()];
  let source = 'default';
  const qd = q?.get?.('date');
  if (qd && /^\d{4}-\d{2}-\d{2}$/.test(qd)) {
    [y, mo, d] = qd.split('-').map(Number);
    source = 'query';
  }
  let minute = 10 * 60 + 30;
  const qt = q?.get?.('time');
  if (qt && /^\d{1,2}:\d{2}$/.test(qt)) {
    const [h, mm] = qt.split(':').map(Number);
    minute = clamp(h, 0, 23) * 60 + clamp(mm, 0, 59);
    source = 'query';
  }
  return { date: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, doy: dayOfYear(y, mo, d), minute, source };
}

/* ---- the season (the twin's `environment-model.ts`) ---------------------- */

const SEASONS = [
  { id: 'spring', ko: '봄', start: 60, end: 151 },
  { id: 'summer', ko: '여름', start: 152, end: 243 },
  { id: 'autumn', ko: '가을', start: 244, end: 334 },
  { id: 'winter', ko: '겨울', start: 335, end: 59 },
];
export function seasonAt(doy) {
  for (const s of SEASONS) {
    const wraps = s.start > s.end;
    if (wraps ? doy >= s.start || doy <= s.end : doy >= s.start && doy <= s.end) return { id: s.id, ko: s.ko };
  }
  return { id: 'winter', ko: '겨울' };
}

/** Leaf-on fraction of the broadleaf wood: what is left on the branches, 0.34..1. */
export function foliageDensityAt(doy) {
  const out = smoothstep(85, 125, doy);
  const fall = 1 - smoothstep(292, 330, doy);
  return clamp(0.34 + 0.66 * Math.min(out, fall), 0.34, 1);
}

const FOLIAGE_RAMP = [
  [1, 0x6e6a55], [70, 0x7a7350], [105, 0x8fc65c], [150, 0x62a844], [200, 0x3f7a33],
  [255, 0x5f8a35], [288, 0xc8802c], [305, 0xb4552a], [330, 0x8a6a41], [365, 0x6e6a55],
];
/** Canopy colour through the year, keyed on the day so the turn is a gradient. */
export function foliageColorAt(doy) {
  for (let i = 1; i < FOLIAGE_RAMP.length; i++) {
    if (doy <= FOLIAGE_RAMP[i][0]) return mixHex(FOLIAGE_RAMP[i - 1][1], FOLIAGE_RAMP[i][1], (doy - FOLIAGE_RAMP[i - 1][0]) / (FOLIAGE_RAMP[i][0] - FOLIAGE_RAMP[i - 1][0]));
  }
  return FOLIAGE_RAMP[FOLIAGE_RAMP.length - 1][1];
}
/** The ramp's midsummer colour: leaf textures were authored in leaf, so this is "no tint". */
export const FOLIAGE_REFERENCE = 0x3f7a33;

/**
 * Air temperature, degrees C, the twin's curve: 양평's annual normal (mean
 * 11.8, half-range 13.5, warmest ~27 July) plus a diurnal range of 11 degrees
 * under a clear sky and 4 under cloud, driven by the sun's own altitude. Its
 * latitude term is zero here (this is 양평).
 */
export function temperatureAt(doy, sunAltitudeDeg, cloudCover) {
  const annual = 11.8 + 13.5 * Math.cos((2 * Math.PI * (doy - 208)) / 365);
  const range = lerp(11, 4, clamp01(cloudCover));
  const drive = clamp01((sunAltitudeDeg + 6) / 50);
  return annual + range * (drive - 0.45);
}

/**
 * What falls, and what lies (the twin's `environment-model.ts`): the air
 * decides -- rain at -1 C or below comes down as snow, up to +2 C as sleet --
 * and cover is accumulation times melt, so a spring blizzard leaves a dusting
 * and a January one leaves the ground white. A wet surface below +0.5 C with
 * little snow on it is ice.
 * @param {'rain'|'snow'|null} wants the preset's precipitation
 */
export function precipitationAt(wants, rate, temperatureC) {
  const kind = !wants || rate <= 0.01 ? 'none' : wants === 'snow' ? 'snow' : temperatureC <= -1 ? 'snow' : temperatureC <= 2 ? 'sleet' : 'rain';
  const falling = kind === 'snow' ? clamp01(0.25 + rate * 0.75) : kind === 'sleet' ? rate * 0.25 : 0;
  const melt = 1 - smoothstep(0.5, 7, temperatureC);
  const winterBase = temperatureC <= -1 ? 0.12 * smoothstep(0, -6, temperatureC) : 0;
  const cover = clamp01((falling + winterBase) * melt);
  return { kind, cover };
}

export const formatClock = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(Math.round(minute % 60)).padStart(2, '0')}`;
