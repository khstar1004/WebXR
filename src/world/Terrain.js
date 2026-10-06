import * as THREE from 'three';
import { Heightfield, WalkMask } from './Heightfield.js';
import { preserveAlphaCoverage } from './AlphaMips.js';
import { FieldAnalysis, PLATFORMS, LINK_KO } from './FieldAnalysis.js';
import { routeEnergy } from './Energy.js';
import { ribbonGeometry } from './Wayfinding.js';
import { buildRouteGraph, planRoute, assessRoute, MISSION_SCORERS } from './RouteGraph.js';
import { CONNECTOR_KO } from './Charging.js';
import { DRILL_JAMMERS, EW_LEVELS, noiseFloorAt, classifyDegradation, findDefilade, bearingKo } from './Ew.js';
import { YANGPYEONG_SITE, solarPosition, illuminanceLux, daylightPhase, PHASE_KO, opticalImpact, sunColorAt, mixHex, fieldClock, formatClock, dayOfYear, seasonAt, foliageDensityAt, foliageColorAt, FOLIAGE_REFERENCE, temperatureAt, precipitationAt } from './Sun.js';

/**
 * Cloud cover per preset, for the illuminance model's transmission
 * (1 - 0.86 cover). Fog and dust are in the air rather than overhead, so they
 * cost the light a little and the visibility a lot.
 */
const CLOUD = { clear: 0.1, overcast: 0.85, rain: 0.95, fog: 0.7, dust: 0.45, night: 0.2, snow: 0.95 };
/** The night preset's own hour, when no clock was given in the URL. */
const NIGHT_MINUTE = 22 * 60 + 30;

/**
 * What the analysis overlay can paint over the ground, in the order the key
 * cycles through. `null` is the photograph alone.
 */
export const ANALYSIS_LAYERS = [
  null,
  { id: 'mob:HUMANOID', ko: '기동성 · 휴머노이드', en: 'MOBILITY · HUMANOID', platform: 'HUMANOID' },
  { id: 'mob:QUADRUPED', ko: '기동성 · 사족보행', en: 'MOBILITY · QUADRUPED', platform: 'QUADRUPED' },
  { id: 'mob:UGV', ko: '기동성 · 차륜형 UGV', en: 'MOBILITY · WHEELED UGV', platform: 'UGV' },
  { id: 'comms', ko: '통신 커버리지 · 중계소', en: 'COMMS · RELAY COVERAGE' },
  { id: 'viewshed', ko: '관측소 가시권 · 사격장 OP', en: 'VIEWSHED · RANGE OP' },
  { id: 'ew', ko: '전자 방해 · 잡음 상승', en: 'EW · NOISE RISE' },
];
/**
 * Corner-cutting for drawing a lattice path: the plan steps cell to cell on an
 * eight-connected 3 m grid, which reads as a staircase along a curving road.
 * Drawing only -- the plan and its figures are the node path's.
 */
function chaikin(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    out.push([0.75 * ax + 0.25 * bx, 0.75 * az + 0.25 * bz], [0.25 * ax + 0.75 * bx, 0.25 * az + 0.75 * bz]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Route line colour per platform on the mobility layers. */
const ROUTE_RGB = { HUMANOID: '#7fd1ff', QUADRUPED: '#c49bff', UGV: '#ffe066', TRACKED: '#ff9f6b' };
const LAYER_RGB = {
  GO: [57, 217, 138],
  SLOW_GO: [255, 138, 40],
  NO_GO: [255, 95, 109],
};

/**
 * The 양평 training area, as a place to stand in.
 *
 * The Pangyo site is a building: one GLB, a flat floor, walls to keep out of.
 * This one is a hillside -- 193 m of measured ground, a photograph draped over
 * it, eighteen hundred trees, a camp, a motor pool and a range -- and almost
 * nothing that worked for the office works here. The floor is a function of
 * where you are, not a number. Where you may walk is decided by slope and
 * trunks, not partitions. A bench put down on a 7° grade has one leg in the
 * air unless the ground is levelled under it first.
 *
 * All of it is read from the same digital twin the operations console draws
 * (`tools/bake-terrain.mjs`), in the twin's own metres and frame, so a point
 * recorded here is a point on that console's map without a transform. That is
 * the whole reason to use the twin rather than model another field.
 *
 * Interface-compatible with `Site` where main.js cares: `spec`, `root`,
 * `colliders`, `walkable()`, `clearZone()`, `stats` -- plus the things a
 * hillside has and a floor does not: `groundY()`, `slopeAt()`, `surfaceAt()`,
 * `weather`, and a per-frame `update()` for tree detail and rain.
 */

export const YANGPYEONG = {
  id: 'yangpyeong',
  kind: 'terrain',
  name: '양평 훈련장 야전 데이터 수집소',
  en: 'YANGPYEONG FIELD DATA STATION',
  url: '/site/yangpyeong/terrain.json',
  floorY: 0, // never read directly on a terrain site; see groundY()
  /**
   * Eight field stations on a walk round the training area: the camp, the
   * road west of it, the motor pool, then the range clearing. Found with a
   * slope/tree/footprint scan of the baked field, not by eye -- every one is
   * on ground under 6° with no trunk inside its pad, before levelling.
   *
   * `rot` is the yaw the station faces; the operator stands at +Z local.
   */
  stations: [
    { x: 412, z: 22, rot: Math.PI / 2 }, // 01 road west of camp
    { x: 433, z: 28, rot: 0 }, // 02 camp, between the tent rows
    { x: 450, z: 42, rot: -Math.PI / 2 }, // 03 camp north-east
    { x: 452, z: 62, rot: 0 }, // 04 between camp and motor pool
    { x: 458, z: 86, rot: Math.PI }, // 05 motor pool
    { x: 530, z: -48, rot: -Math.PI / 2 }, // 06 range, west edge (the slope)
    { x: 544, z: -62, rot: 0 }, // 07 range clearing
    { x: 558, z: -40, rot: Math.PI }, // 08 range, by the targets
  ],
  spawn: [432, 40],
  spawnYaw: Math.PI / 2, // facing west, down the tent lane toward bay 01
  /** The capture board and the replay humanoid stand by the spawn. */
  boardAt: { x: 436.5, z: 45, ry: Math.PI * 0.85 },
  replay: { x: 428.5, z: 43 },
  /** Radius levelled under each station, and the blend out to the hillside. */
  padRadius: 4.2,
  padBlend: 3.2,
};

/**
 * Conditions are deliberately data, not just a renderer switch. The same
 * values drive the picture, locomotion context, and every recorded frame, so a
 * degraded-visibility demonstration can be replayed and compared later.
 * `visibility` is the useful operator-facing range in metres; `fogLevel`,
 * `dust`, `wind`, and `glare` are normalized controls for the director.
 */
export const WEATHER = {
  clear: { id: 'clear', ko: '맑음', en: 'clear', sky: [0x3a7bc8, 0xd6e4ef, 0x8a9a7a], fog: [130, 420], visibility: 420, fogLevel: 0.04, wind: 0.18, dust: 0, glare: 0.14, light: 1, sun: 2.4, sunColor: 0xfff1d6, hemi: 1.05, exposure: 1.0, wet: 0, rain: 0, rainRate: 0 },
  overcast: { id: 'overcast', ko: '흐림', en: 'overcast', sky: [0x7d8791, 0xb8bfc4, 0x7c8474], fog: [100, 340], visibility: 340, fogLevel: 0.10, wind: 0.32, dust: 0.04, glare: 0.03, light: 0.82, sun: 1.1, sunColor: 0xe8ecf2, hemi: 1.2, exposure: 1.02, wet: 0.2, rain: 0, rainRate: 0 },
  // Rain keeps the sky light: a wet day is grey, not dark, and a scene that
  // reads as dusk hides the very ground the wet-litter detail is there for.
  rain: { id: 'rain', ko: '우천', en: 'rain', sky: [0x5b6670, 0x98a1a6, 0x6c7468], fog: [60, 240], visibility: 240, fogLevel: 0.22, wind: 0.68, dust: 0.02, glare: 0.01, light: 0.60, sun: 0.7, sunColor: 0xdfe6ee, hemi: 1.45, exposure: 1.02, wet: 1, rain: 1, rainRate: 0.78 },
  fog: { id: 'fog', ko: '안개', en: 'fog', sky: [0xaab3b8, 0xc9cfd2, 0x9aa39c], fog: [22, 120], visibility: 120, fogLevel: 0.72, wind: 0.10, dust: 0.10, glare: 0, light: 0.56, sun: 0.5, sunColor: 0xe6eaee, hemi: 1.25, exposure: 1.0, wet: 0.5, rain: 0, rainRate: 0 },
  dust: { id: 'dust', ko: '황사·먼지', en: 'dust', sky: [0x9b8d73, 0xc9bfa6, 0x7e725b], fog: [16, 92], visibility: 92, fogLevel: 0.82, wind: 0.86, dust: 0.94, glare: 0.04, light: 0.72, sun: 0.82, sunColor: 0xffd19a, hemi: 1.15, exposure: 0.94, wet: 0.05, rain: 0, rainRate: 0 },
  // Snow: grey-white sky and haze, the light thrown back off the ground.
  // `snowRate` is what falls; the cover it leaves is the twin's accumulation
  // against the air temperature (`Sun.precipitationAt`), not a fixed figure.
  snow: { id: 'snow', ko: '눈', en: 'snow', sky: [0x9aa3ab, 0xd5dadd, 0xbfc5c8], fog: [45, 180], visibility: 180, fogLevel: 0.36, wind: 0.3, dust: 0, glare: 0.1, light: 0.78, sun: 0.9, sunColor: 0xeef2f6, hemi: 1.45, exposure: 0.98, wet: 0, rain: 0, rainRate: 0, snowRate: 0.6 },
  night: { id: 'night', ko: '야간', en: 'night', sky: [0x081322, 0x283646, 0x141c18], fog: [38, 170], visibility: 170, fogLevel: 0.34, wind: 0.22, dust: 0.02, glare: 0.18, light: 0.22, sun: 0.18, sunColor: 0x9eb7d4, hemi: 0.44, exposure: 0.66, wet: 0.1, rain: 0, rainRate: 0 },
};

/** Short incidents that can be injected without replacing the base weather. */
export const CONDITION_EVENTS = {
  whiteout: {
    id: 'whiteout',
    ko: '시야 상실',
    en: 'WHITEOUT',
    duration: 8,
    patch: { visibility: 9, fogLevel: 0.98, dust: 1, glare: 0, light: 0.48 },
  },
  rainBurst: {
    id: 'rainBurst',
    ko: '돌풍성 폭우',
    en: 'RAIN BURST',
    duration: 10,
    patch: { visibility: 32, fogLevel: 0.82, dust: 0.02, wind: 1, rain: 1, rainRate: 1, wet: 1, light: 0.42 },
  },
  blackout: {
    id: 'blackout',
    ko: '조명 상실',
    en: 'LIGHT LOSS',
    duration: 7,
    patch: { visibility: 24, fogLevel: 0.66, light: 0.08, glare: 0 },
  },
};

const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));
const clampVisibility = (n) => Math.max(6, Math.min(420, Number(n) || 420));

/** Soft circular sprite so airborne dust reads as haze, not square pixels. */
function softParticleTexture() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255,255,255,0.72)');
  grad.addColorStop(0.28, 'rgba(255,255,255,0.30)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(cv);
}

/** A serializable, stable snapshot for frame and event records. */
export function conditionSnapshot(c) {
  if (!c) return null;
  return {
    id: c.id,
    preset: c.preset || c.id,
    ko: c.ko || c.id,
    en: c.en || c.id,
    visibility_m: Math.round(clampVisibility(c.visibility) * 10) / 10,
    fog: Math.round(clamp01(c.fogLevel) * 100) / 100,
    rain: Math.round(clamp01(c.rainRate ?? c.rain) * 100) / 100,
    dust: Math.round(clamp01(c.dust) * 100) / 100,
    wind: Math.round(clamp01(c.wind) * 100) / 100,
    wet: Math.round(clamp01(c.wet) * 100) / 100,
    glare: Math.round(clamp01(c.glare) * 100) / 100,
    light: Math.round(clamp01(c.light) * 100) / 100,
    precip: c.precip || 'none',
    snow_cover: Math.round(clamp01(c.snowCover) * 100) / 100,
    icy: !!c.icy,
    event: c.event || null,
  };
}

/** Which weather a session gets: `?weather=` if given, else the day decides. */
export function drawWeather(query = new URLSearchParams(location.search)) {
  const q = query.get('weather');
  if (q && WEATHER[q]) return WEATHER[q];
  const day = Math.floor(Date.now() / 86400000);
  const pool = ['clear', 'clear', 'overcast', 'rain', 'fog'];
  return WEATHER[pool[day % pool.length]];
}

const MESH_STEP = 2; // 513 -> 257 vertices a side; see docs/site-terrain-pipeline in the twin
const TRUNK_R = 0.26; // metres of trunk the walk mask keeps the body out of
const FAR_CULL = 150; // metres past which no instance is drawn (the fog has it)
const SLOPE_ROCK = 0.55; // radians (~31.5 deg): ground this steep is bare rock, not lawn

/**
 * Paint two things the orthophoto cannot: a scarp too steep for the drone to
 * have shot straight-down colour for, and a road under running rain.
 *
 * Both `road` and `slope` are baked per-vertex onto the ground mesh already
 * (see `_buildMesh`) and were going unread by the material -- an overhead
 * photograph has no opinion on either, so without this every scarp reads as
 * the same flat green a lawn does, and a wet road looks exactly as dry as
 * the field either side of it.
 */
function tintByGroundKind(material, wet) {
  const rock = new THREE.Color(0x6b6459);
  const wetRoad = new THREE.Color(0x33312c);
  const wetUniform = typeof wet === 'object' ? wet : { value: wet };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWet = wetUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', 'attribute float road;\nattribute float slope;\nvarying float vRoad;\nvarying float vSlope;\n#include <common>')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvRoad = road;\n\tvSlope = slope;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', 'uniform float uWet;\nvarying float vRoad;\nvarying float vSlope;\n#include <common>')
      .replace(
        '#include <map_fragment>',
        '#include <map_fragment>\n\t' +
          `diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${rock.r.toFixed(3)}, ${rock.g.toFixed(3)}, ${rock.b.toFixed(3)}), smoothstep(0.45, 0.85, vSlope));\n\t` +
          `diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${wetRoad.r.toFixed(3)}, ${wetRoad.g.toFixed(3)}, ${wetRoad.b.toFixed(3)}), vRoad * uWet);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\n\troughnessFactor = mix(roughnessFactor, 0.98, smoothstep(0.45, 0.85, vSlope));\n\troughnessFactor = mix(roughnessFactor, 0.35, vRoad * uWet);',
      );
  };
  material.customProgramCacheKey = () => 'terrainKindWet';
}

export class TerrainSite {
  constructor(engine, spec) {
    this.engine = engine;
    this.spec = { ...spec };
    this.root = new THREE.Group();
    this.root.name = 'site_' + spec.id;
    this.colliders = [];
    this.hidden = [];
    this.weather = { ...WEATHER.clear, sky: [...WEATHER.clear.sky], fog: [...WEATHER.clear.fog] };
    this.weather.preset = this.weather.id;
    this.onConditionsChange = null;
    this._event = null;
    this._eventRestore = null;
    this._instancers = [];
    this._lodT = 0;
    this._lodForce = true;
    this._quality = 0;
    this._rain = null;
    this._dust = null;
    this._wetUniform = { value: this.weather.wet };
    this._snowUniform = { value: 0 };
    this._windStrength = { value: 0.018 };
    /** Leaf-on fraction, shared by every crown's leaf shader (`_applySeason`). */
    this._leafOn = { value: 1 };
    this._head = new THREE.Vector3();
    /** Seconds, for the leaves' sway; one uniform shared by every canopy. */
    this.windTime = { value: 0 };
    /** Where the site is on the globe and what the clock says there. */
    this.geo = spec.geo || YANGPYEONG_SITE;
    this.clock = fieldClock(null, Date.now(), this.geo);
    /** Field seconds since load: the satellites keep moving even when the sun is held. */
    this.elapsed = 0;
    /** The EW drill: declared emitters (`Ew.js`), off until the director turns them on. */
    this.ew = { jammers: DRILL_JAMMERS.map((j) => ({ ...j })) };
    this._ewCache = new Map();
    this.onEwChange = null;
  }

  static async load(engine, spec = YANGPYEONG, onProgress, { vegetation = true, weather = null } = {}) {
    const site = new TerrainSite(engine, spec);
    if (typeof location !== 'undefined') site.clock = fieldClock(new URLSearchParams(location.search), Date.now(), site.geo);
    site.setConditions(weather || drawWeather(), { emit: false, source: 'initial' });
    const say = (loaded, total) => onProgress?.({ loaded, total, lengthComputable: !!total });

    const { meta, field } = await Heightfield.fetch(spec.url);
    site.meta = meta;
    site.field = field;
    say(1, 6);

    site._prepareGround();
    site._buildMesh();
    site._buildBackdrop();
    site._buildRangeTargets();
    say(2, 6);
    site._buildMask();
    site._buildAnalysis();
    site._solveLegs();
    say(3, 6);

    const base = spec.url.slice(0, spec.url.lastIndexOf('/') + 1);
    const tex = new THREE.TextureLoader();
    const optional = (key) => (meta.textures?.[key] ? tex.loadAsync(base + meta.textures[key]).catch(() => null) : null);
    const [ortho, detailN, detailArm, detailA, trackA] = await Promise.all([
      tex.loadAsync(base + meta.ortho.file),
      optional('detail-normal'),
      optional('detail-arm'),
      optional('detail-albedo'),
      optional('track-albedo'),
    ]);
    site._applyTextures(ortho, detailN, detailArm, detailA, trackA);
    site._installLayerShader();
    say(4, 6);

    if (vegetation) {
      try {
        await site._loadModels(base);
      } catch (e) {
        console.warn('[terrain] vegetation failed to load; the hillside is bare', e);
      }
    }
    say(5, 6);
    site._applySeason();
    site._buildRain();
    engine.scene.add(site.root);
    say(6, 6);
    return site;
  }

  /* ---- ground ------------------------------------------------------- */

  groundY(x, z) {
    return this.field.groundY(x, z);
  }
  slopeAt(x, z) {
    return this.field.slope(x, z);
  }
  /**
   * 'road' | 'terrain' | 'mud' (terrain, soaked) | 'snow' (cover over a third
   * on open ground, over two thirds on the road, which is driven clear first)
   * | 'ice' (wet and freezing with little snow on it -- the twin's rule).
   */
  surfaceAt(x, z) {
    const s = this.field.surfaceAt(x, z);
    const w = this.weather;
    if (w.icy) return 'ice';
    if ((w.snowCover || 0) >= (s === 'road' ? 0.7 : 0.35)) return 'snow';
    return s === 'terrain' && w.wet >= 1 ? 'mud' : s;
  }

  /**
   * Turn the preset's precipitation into what actually falls and lies at
   * today's temperature, and what that does to the crowns and the ground.
   */
  _applyPrecipitation() {
    const w = this.weather;
    if (!this.clock) return;
    const doy = this.clock.doy;
    const sun = this.sun;
    const t = temperatureAt(doy, sun.altitudeDeg, CLOUD[w.preset] ?? 0.5);
    const wants = w.snowRate > 0.01 ? 'snow' : w.rainRate > 0.01 ? 'rain' : null;
    const p = precipitationAt(wants, wants === 'snow' ? w.snowRate : w.rainRate, t);
    w.precip = p.kind;
    w.snowCover = p.cover;
    w.temperatureC = t;
    // A soaked or sleeting surface below +0.5 C with little snow over it.
    w.icy = t <= 0.5 && (w.wet > 0.25 || p.kind === 'sleet') && p.cover < 0.35;
    // Rain at -1 C is snow: the particles, the wet and the mud follow the air.
    if (p.kind === 'snow' && wants === 'rain') {
      w.snowRate = w.rainRate;
      w.rainRate = 0;
      w.rain = 0;
      w.wet = Math.min(w.wet, 0.3);
    }
    this._wetUniform.value = w.wet;
    this._snowUniform.value = p.cover;
    this.analysis?.setCanopyWet(p.kind === 'rain' || p.kind === 'sleet' ? w.wet : p.kind === 'snow' ? 0.6 * p.cover : 0) && this._layerCache?.delete('comms');
  }

  /**
   * Apply a preset or a live patch. This is the only mutation point for field
   * conditions, which keeps the rendered state and the dataset state aligned.
   */
  setConditions(patch = {}, { source = 'operator', reason = 'manual', emit = true } = {}) {
    const preset = typeof patch === 'string' ? patch : patch?.preset || patch?.id;
    const base = preset && WEATHER[preset] ? WEATHER[preset] : this.weather;
    const next = {
      ...base,
      ...(typeof patch === 'object' ? patch : {}),
      sky: [...(patch?.sky || base.sky || WEATHER.clear.sky)],
      fog: [...(patch?.fog || base.fog || WEATHER.clear.fog)],
    };
    next.preset = WEATHER[preset] ? preset : this.weather.preset || this.weather.id;
    next.id = patch?.id && !WEATHER[patch.id] ? patch.id : next.preset;
    next.visibility = clampVisibility(next.visibility ?? next.fog?.[1] ?? 120);
    next.fogLevel = clamp01(next.fogLevel ?? 0.2);
    next.wind = clamp01(next.wind);
    next.dust = clamp01(next.dust);
    next.glare = clamp01(next.glare);
    next.light = clamp01(next.light ?? 1);
    next.wet = clamp01(next.wet);
    next.rainRate = clamp01(next.rainRate ?? next.rain);
    next.snowRate = clamp01(next.snowRate ?? 0);
    next.rain = next.rainRate > 0.01 ? 1 : 0;
    Object.assign(this.weather, next);
    this._applyPrecipitation();
    this._wetUniform.value = this.weather.wet;
    this._windStrength.value = 0.018 * (1 + 2.6 * this.weather.wind + 0.8 * this.weather.rainRate);
    this._applyConditionVisuals();
    if (this.analysis && !this.analysis._maps.has(`HUMANOID|${this.mobilityKey}`)) {
      for (const id of Object.keys(PLATFORMS)) this.analysis.mobilityMap(id, this.mobilityKey);
    }
    if (this.layer?.platform && this._layerKey !== this.layer.id + '|' + this.mobilityKey) this._paintLayer();
    if (this._instancers?.length) this._applySeason();
    if (emit) this.onConditionsChange?.(conditionSnapshot(this.weather), { source, reason });
    return this.weather;
  }

  /** Start a bounded incident and restore the operator's previous state when it ends. */
  triggerConditionEvent(id, duration = null, source = 'operator') {
    const def = CONDITION_EVENTS[id];
    if (!def) return false;
    // Replacing one injected incident with another must still restore the
    // operator's baseline, not the first incident's degraded state.
    if (!this._event) {
      this._eventRestore = { ...this.weather, sky: [...this.weather.sky], fog: [...this.weather.fog] };
    }
    this._event = { id: def.id, ko: def.ko, en: def.en, remaining: duration ?? def.duration };
    this.setConditions({ ...def.patch, id: def.id, event: def.id }, {
      source,
      reason: `event:${def.id}:start`,
    });
    return true;
  }

  clearConditionEvent(source = 'operator') {
    if (!this._event) return false;
    const restore = this._eventRestore || WEATHER.clear;
    const ended = this._event;
    this._event = null;
    this._eventRestore = null;
    this.setConditions({ ...restore, id: restore.preset || 'clear', event: null }, {
      source,
      reason: `event:${ended.id}:end`,
    });
    return true;
  }

  get conditionEvent() {
    return this._event ? { ...this._event } : null;
  }
  walkable(x, z) {
    return this.mask.walkable(x, z);
  }
  /**
   * The ground under a point, for the recording: height, grade and surface.
   * Written into every frame of a field episode (`frame.g`), so a locomotion
   * sample carries the terrain it was made on. Surface codes: 0 terrain,
   * 1 road, 2 mud.
   */
  terrainAt(x, z) {
    const s = this.surfaceAt(x, z);
    return [
      Math.round(this.groundY(x, z) * 100) / 100,
      Math.round(this.slopeAt(x, z) * 57.2958 * 10) / 10,
      s === 'road' ? 1 : s === 'mud' ? 2 : s === 'snow' ? 3 : s === 'ice' ? 4 : 0,
    ];
  }
  /**
   * What the ground means to each platform and to the radio, for the
   * recording (`frame.m`): one mobility code per platform in
   * `FieldAnalysis` PLATFORM_IDS order (0 GO, 1 SLOW-GO, 2 NO-GO, under the
   * current weather), then the handset's link quality to the relay, 0..100,
   * then GNSS: fix code (0 none, 1 2D, 2 3D, 3 RTK float, 4 RTK fixed),
   * HDOP x10 (-1 when there is no geometry) and satellites used, then the
   * EW reading (noise rise dB x10, cause code, effective link), then each
   * platform's footprint traversability index, 0..100, in the same order.
   * The same numbers the operations console plans with, at the same point.
   */
  fieldAt(x, z) {
    const a = this.analysis;
    if (!a) return null;
    const link = a.linkToRelay(x, z);
    const g = this.gnssAt(x, z);
    return [
      ...a.mobilityCodesAt(x, z, this.mobilityKey),
      link ? link.quality : -1,
      g ? g.code : -1,
      g?.hdop != null ? Math.min(999, Math.round(g.hdop * 10)) : -1,
      g ? g.used : 0,
      ...(() => {
        const e = this.ewAt(x, z);
        return e ? [Math.round(e.noiseRiseDb * 10), e.code, e.effective] : [0, -1, link ? link.quality : -1];
      })(),
      ...a.traversabilityIndicesAt(x, z),
    ];
  }

  get ewActive() {
    return this.ew.jammers.some((j) => j.active);
  }

  /** The drill level: 0 off, 1 training, 2 barrage (`EW_LEVELS`). */
  get ewLevel() {
    return this.ew.level || 0;
  }

  /**
   * Switch the EW drill (recorded through `onEwChange`). `true` is the
   * training level; a number picks an `EW_LEVELS` entry.
   */
  setJammer(active, { source = 'operator' } = {}) {
    const level = active === true ? 1 : active === false ? 0 : Math.max(0, Math.min(EW_LEVELS.length - 1, active | 0));
    this.ew.level = level;
    for (const j of this.ew.jammers) {
      j.active = level > 0;
      if (level > 0) j.erpDbm = EW_LEVELS[level].erpDbm;
    }
    this._ewCache.clear();
    this._layerCache?.delete('ew');
    if (this.layer?.id === 'ew' || this.layer?.id === 'comms') this._paintLayer();
    this.onEwChange?.({ active: this.ewActive, level: EW_LEVELS[level].id, jammers: this.ew.jammers.filter((j) => j.active).map(({ id, label, x, z, erpDbm }) => ({ id, label, x, z, erp_dbm: erpDbm })) }, { source });
    return this.ewActive;
  }

  /**
   * The relay link at a point, read the twin's way: what the path supports
   * against the noise the declared emitters put on it. Null when the drill is
   * off. Cached per 2 m cell; the defilade search runs only when asked.
   */
  ewAt(x, z) {
    const a = this.analysis;
    if (!a || !this.ewActive || !a.relay) return null;
    const k = `${Math.round(x / 2)},${Math.round(z / 2)}`;
    let hit = this._ewCache.get(k);
    if (!hit) {
      const link = a.linkToRelay(x, z);
      const noise = noiseFloorAt(this.field, x, z, this.ew.jammers);
      // No radio here, so the signal side is the prediction (the twin's own
      // arrangement); the noise reading is what carries the discrimination.
      hit = classifyDegradation(link.quality, link.quality, noise);
      if (this._ewCache.size > 8192) this._ewCache.clear();
      this._ewCache.set(k, hit);
    }
    return hit;
  }

  /** Quiet ground near (x, z) that still reaches the relay, for a jammed operator. */
  defiladeFrom(x, z) {
    const a = this.analysis;
    if (!a || !this.ewActive) return null;
    const d = findDefilade(this.field, x, z, this.ew.jammers, a.relay, a.canopy, { maxMoveM: 45, step: 3, walkable: this.mask ? (px, pz) => this.mask.walkable(px, pz) : null });
    return d && { ...d, ko: `${bearingKo(d.bearingDeg)}쪽 ${d.moveM} m` };
  }

  /**
   * UTC epoch seconds of the field clock: the clock's date and local minute,
   * plus the session's elapsed time. The sun reads the clock alone (lighting
   * is set, not drifting); the constellation reads this.
   */
  get epochSeconds() {
    const [y, mo, d] = this.clock.date.split('-').map(Number);
    return Date.UTC(y, mo - 1, d) / 1000 + this.clock.minute * 60 - this.geo.utcOffsetHours * 3600 + this.elapsed;
  }

  /**
   * The GNSS fix at a point now, for a receiver at a robot's mast height.
   * Code-phase unless `rtk` says the field has a correction source (`?rtk=1`):
   * nothing in the twin places a base station here.
   */
  gnssAt(x, z, antennaM = 1.6) {
    return this.analysis?.gnssAt(x, z, this.epochSeconds, this.geo, { antennaM, corrections: !!this.rtk }) ?? null;
  }

  /** Mobility rasters are cached per surface regime: soaked ground is mud. */
  get mobilityKey() {
    const w = this.weather;
    return w.icy ? 'ice' : (w.snowCover || 0) >= 0.35 ? `snow${(w.snowCover || 0) >= 0.7 ? '+road' : ''}` : w.wet >= 1 ? 'wet' : 'dry';
  }

  /**
   * The analysis at a point, readable: every platform's class and limiting
   * term, the link to the relay and the place it is in. For the dataset card,
   * the radio task and the conditions panel.
   */
  analysisAt(x, z) {
    const a = this.analysis;
    if (!a) return null;
    const mobility = {};
    for (const id of Object.keys(PLATFORMS)) {
      const m = a.mobilityAt(x, z, id);
      const t = a.traversabilityAt(x, z, id);
      mobility[id] = {
        cls: m.cls,
        limit: m.limit,
        speed_mps: Math.round(m.speedMps * 100) / 100,
        trav: Math.round(t.index * 100) / 100,
        trav_limit: t.limiting,
        step_m: Math.round(t.stepM * 100) / 100,
      };
    }
    const l = a.linkToRelay(x, z);
    return {
      place: a.placeAt(x, z),
      gnss: this.gnssAt(x, z),
      ew: (() => {
        const e = this.ewAt(x, z);
        return e && { cause: e.cause, ko: e.ko, noise_rise_db: Math.round(e.noiseRiseDb * 10) / 10, effective: e.effective, emitter: e.attributed[0]?.label ?? null };
      })(),
      mobility,
      link: l && {
        quality: l.quality,
        state: l.state,
        ko: LINK_KO[l.state],
        distance_m: Math.round(l.distanceM),
        obstruction_m: Math.round(l.obstructionM * 10) / 10,
        diffraction_db: Math.round(l.diffractionDb * 10) / 10,
        foliage_m: Math.round(l.foliageM * 10) / 10,
      },
    };
  }

  clearZone() {
    return 0;
  }
  restoreZone() {}

  /* ---- analysis ------------------------------------------------------------ */

  /**
   * Built on the levelled field, so a bay pad reads as the flat ground it now
   * is; the surface function is the site's own, so rain's mud counts.
   */
  _buildAnalysis() {
    this.analysis = new FieldAnalysis(this.field, this.meta, { surfaceAt: (x, z) => this.surfaceAt(x, z) });
    // Every platform's raster now, on the loading screen: built lazily they
    // landed on the first recorded frame as a single 13 ms (desktop) stall.
    for (const id of Object.keys(PLATFORMS)) this.analysis.mobilityMap(id, this.mobilityKey);
    this._layerCache = new Map();
    this._layerJob = null;
    this.layer = null;
    this._layerUniforms = {
      uLayer: { value: null },
      uLayerK: { value: 0 },
      uLayerMin: { value: new THREE.Vector2(this.field.bounds.minX, this.field.bounds.minZ) },
      uLayerSize: { value: new THREE.Vector2(this.field.w, this.field.d) },
    };
  }

  /**
   * The overlay in the ground shader: a texture over the field's bounds,
   * blended into the photograph. Composed onto whatever `onBeforeCompile` the
   * material already has, the same way the detail maps are.
   */
  _installLayerShader() {
    const m = this.material;
    const u = this._layerUniforms;
    if (!m || !u) return;
    const prev = m.onBeforeCompile;
    const prevKey = m.customProgramCacheKey;
    m.onBeforeCompile = (shader) => {
      prev?.(shader);
      shader.uniforms.uLayer = u.uLayer;
      shader.uniforms.uLayerK = u.uLayerK;
      shader.uniforms.uSnow = this._snowUniform;
      shader.uniforms.uLayerMin = u.uLayerMin;
      shader.uniforms.uLayerSize = u.uLayerSize;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', 'varying vec2 vLayerXZ;\n#include <common>')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvLayerXZ = position.xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          'uniform sampler2D uLayer;\nuniform float uLayerK;\nuniform vec2 uLayerMin;\nuniform vec2 uLayerSize;\nuniform float uSnow;\nvarying vec2 vLayerXZ;\n#include <common>',
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
	if (uSnow > 0.0) {
		// Snow lies on the flat first and slides off the scarps; the road is
		// driven clear until the cover is deep. Patchy at low cover.
		float sn = uSnow * (1.0 - smoothstep(0.35, 0.8, vSlope)) * mix(1.0, smoothstep(0.55, 0.9, uSnow), vRoad);
		// ('patch' is a reserved word in GLSL ES 3.0.)
		float snowPatch = smoothstep(0.25, 0.75, fract(sin(dot(floor(vLayerXZ * 0.7), vec2(12.9898, 78.233))) * 43758.5453) + uSnow * 1.2 - 0.6);
		sn *= mix(snowPatch, 1.0, smoothstep(0.5, 0.9, uSnow));
		diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.88, 0.91), sn);
	}
	if (uLayerK > 0.0) {
		vec4 lay = texture2D(uLayer, (vLayerXZ - uLayerMin) / uLayerSize);
		float a = lay.a * uLayerK;
		diffuseColor.rgb = mix(diffuseColor.rgb, lay.rgb, a * 0.7);
		totalEmissiveRadiance += lay.rgb * a * 0.06;
	}`,
        );
    };
    m.customProgramCacheKey = () => `${prevKey ? prevKey.call(m) : ''}|terrainLayer`;
    m.needsUpdate = true;
  }

  /**
   * Paint an analysis layer over the ground (`ANALYSIS_LAYERS` id), or `null`
   * for the photograph alone. Also shows the named places and the patrol
   * route, which only mean something with an analysis to read them against.
   * @returns {object|null} the layer now shown
   */
  setLayer(id) {
    const def = ANALYSIS_LAYERS.find((l) => l && l.id === id) || null;
    this.layer = def;
    const u = this._layerUniforms;
    if (!u) return null;
    if (!def) {
      u.uLayerK.value = 0;
      if (this._layerGroup) this._layerGroup.visible = false;
      if (this._routeGroup) this._routeGroup.visible = false;
      return null;
    }
    this._paintLayer();
    u.uLayerK.value = 1;
    this._showPlaces();
    return def;
  }

  /** Step to the next layer in `ANALYSIS_LAYERS`. */
  cycleLayer() {
    const i = ANALYSIS_LAYERS.findIndex((l) => (l?.id ?? null) === (this.layer?.id ?? null));
    return this.setLayer(ANALYSIS_LAYERS[(i + 1) % ANALYSIS_LAYERS.length]?.id ?? null);
  }

  /**
   * Paint the current layer. Mobility is a lookup into a raster built at load
   * and is drawn at once. Comms, viewshed and EW solve a sightline per cell --
   * 90-110 ms for the whole field on a desktop, several times that on a
   * headset CPU -- so they fill a few rows a frame inside a time budget
   * (`update`), sweeping in instead of freezing the view, and the finished
   * raster is kept until what it depends on changes.
   */
  _paintLayer() {
    const def = this.layer;
    const a = this.analysis;
    if (!def || !a) return;
    this._layerJob = null;
    if (def.platform) {
      const map = a.mobilityMap(def.platform, this.mobilityKey);
      const rgba = new Uint8Array(map.nx * map.nz * 4);
      const names = ['GO', 'SLOW_GO', 'NO_GO'];
      for (let i = 0; i < map.nx * map.nz; i++) {
        rgba.set(LAYER_RGB[names[map.cls[i]]], i * 4);
        // GO stays faint, so the eye goes to the ground that is not.
        rgba[i * 4 + 3] = map.cls[i] === 0 ? 28 : map.cls[i] === 1 ? 140 : 245;
      }
      this._layerKey = def.id + '|' + this.mobilityKey;
      this._setLayerTexture(rgba, map.nx, map.nz);
      this._showRoutes(def.platform);
      return;
    }
    if (this._routeGroup) this._routeGroup.visible = false;
    this._layerKey = def.id;
    const cached = this._layerCache.get(def.id);
    if (cached) {
      this._setLayerTexture(cached.rgba, cached.nx, cached.nz);
      return;
    }
    const { cell, paint } = this._cellPainter(def.id);
    const f = this.field;
    const nx = Math.ceil(f.w / cell) + 1;
    const nz = Math.ceil(f.d / cell) + 1;
    const rgba = new Uint8Array(nx * nz * 4);
    const tex = this._setLayerTexture(rgba, nx, nz);
    this._layerJob = { id: def.id, cell, paint, nx, nz, rgba, tex, row: 0, col: 0 };
  }

  /** What one cell of a sightline layer is, as RGBA into `out` at `i`. */
  _cellPainter(id) {
    const a = this.analysis;
    if (id === 'ew') {
      // Noise rise from the declared emitters: clear where it is quiet, amber
      // from the 3 dB threshold, red past 10. Empty while the drill is off.
      return {
        cell: 3,
        paint: (x, z, out, i) => {
          if (!this.ewActive) return;
          const n = noiseFloorAt(this.field, x, z, this.ew.jammers).riseDb;
          if (n < 3) return;
          out.set(n >= 10 ? LAYER_RGB.NO_GO : LAYER_RGB.SLOW_GO, i);
          out[i + 3] = Math.min(230, 110 + n * 8);
        },
      };
    }
    if (id === 'viewshed') {
      // Where the range OP sees a standing head (1.7 m): terrain and, in leaf,
      // the wood between. Red is seen; the rest is dead ground.
      return {
        cell: 2,
        paint: (x, z, out, i) => {
          if (!a.exposure(x, z, 1.7)?.visible) return;
          out.set(LAYER_RGB.NO_GO, i);
          out[i + 3] = 150;
        },
      };
    }
    return {
      cell: 2,
      paint: (x, z, out, i) => {
        const q = a.linkToRelay(x, z)?.quality ?? 0;
        out.set(q >= 80 ? LAYER_RGB.GO : q >= 45 ? LAYER_RGB.SLOW_GO : LAYER_RGB.NO_GO, i);
        out[i + 3] = q >= 80 ? 20 + (100 - q) * 4 : q >= 45 ? 150 : 220;
      },
    };
  }

  /** Advance the layer being painted by up to `budgetMs`; true when it is done. */
  _stepLayerJob(budgetMs) {
    const j = this._layerJob;
    if (!j) return true;
    const b = this.field.bounds;
    const t0 = performance.now();
    // Resumable mid-row and checked every few cells: a viewshed row is over a
    // millisecond on its own, which is most of a headset's slice.
    j.col ??= 0;
    while (j.row < j.nz) {
      const z = b.minZ + j.row * j.cell;
      j.paint(b.minX + j.col * j.cell, z, j.rgba, (j.row * j.nx + j.col) * 4);
      if (++j.col >= j.nx) {
        j.col = 0;
        j.row++;
      }
      if ((j.col & 7) === 0 && performance.now() - t0 >= budgetMs) break;
    }
    j.tex.needsUpdate = true;
    if (j.row < j.nz) return false;
    this._layerCache.set(j.id, { rgba: j.rgba, nx: j.nx, nz: j.nz });
    this._layerJob = null;
    return true;
  }

  /** Finish the layer now, for a caller that cannot wait for frames (tests, captures). */
  finishLayer() {
    while (!this._stepLayerJob(1e9));
  }

  _setLayerTexture(rgba, nx, nz) {
    const tex = new THREE.DataTexture(rgba, nx, nz, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this._layerUniforms.uLayer.value?.dispose?.();
    this._layerUniforms.uLayer.value = tex;
    return tex;
  }

  /** Named places from the twin's site works, and the patrol road, drawn once. */
  /* ---- mission routes ------------------------------------------------------ */

  /** A platform's route graph under the ground as it is now, cached per surface regime. */
  routeGraph(platform) {
    const key = this.mobilityKey;
    this._routeGraphs ??= new Map();
    const id = `${platform}|${key}`;
    if (!this._routeGraphs.has(id)) this._routeGraphs.set(id, buildRouteGraph(this.analysis, platform, { key }));
    return this._routeGraphs.get(id);
  }

  /**
   * The twin's mission route for a platform between two points (`RouteGraph.js`):
   * time, road preference, the relay link and the grade ceiling, assessed for
   * energy, footing and link. `path` is the full node path, for drawing.
   */
  missionRoute(platform, from, to) {
    if (!this.analysis) return null;
    const g = this.routeGraph(platform);
    const plan = planRoute(g, from, to, { scorers: MISSION_SCORERS, linkAt: (i) => this.analysis.linkToRelay(g.nodes[i].x, g.nodes[i].z)?.quality ?? 0 });
    return plan ? { ...assessRoute(this.analysis, plan), path: plan.waypoints } : null;
  }

  /**
   * From the motor pool, where the machines are kept, to (x, z), for every
   * platform: the route a mission planned on the console to this point would
   * take, under the ground as it is now. Null for a platform with no route.
   * Cached per point and regime: the card panel repaints on a timer.
   */
  missionRoutesTo(x, z) {
    const depot = this.analysis?.places.find((p) => p.role === 'motor-pool');
    if (!depot) return null;
    const k = `${Math.round(x)},${Math.round(z)},${this.mobilityKey}`;
    this._routesTo ??= new Map();
    if (this._routesTo.has(k)) return this._routesTo.get(k);
    if (this._routesTo.size > 64) this._routesTo.clear();
    const out = { from: depot.id, regime: this.mobilityKey, routes: {} };
    for (const id of Object.keys(PLATFORMS)) {
      const r = this.missionRoute(id, depot, { x, z });
      if (r) delete r.path;
      out.routes[id] = r;
    }
    this._routesTo.set(k, out);
    return out;
  }

  /**
   * Draw the shown platform's routes from the motor pool to every named place,
   * with ETA, energy and road share at each destination. Solved one route a
   * frame (`_stepRouteJob`), so a mobility layer in a headset does not stall.
   */
  async _showRoutes(platform) {
    const tag = `${platform}|${this.mobilityKey}`;
    if (this._routeTag === tag && this._routeGroup) {
      this._routeGroup.visible = true;
      return;
    }
    this._routeTag = tag;
    if (this._routeGroup) {
      this.root.remove(this._routeGroup);
      this._routeGroup.traverse((o) => {
        o.geometry?.dispose?.();
        o.material?.map?.dispose?.();
        o.material?.dispose?.();
      });
    }
    const g = new THREE.Group();
    g.name = 'mission_routes';
    this._routeGroup = g;
    this.root.add(g);
    const { makeLabel } = await import('./materials.js');
    if (this._routeTag !== tag) return;
    const depot = this.analysis.places.find((p) => p.role === 'motor-pool');
    if (!depot) return;
    const todo = this.analysis.places.filter((p) => p !== depot);
    this.routeSummary = { platform, regime: this.mobilityKey, from: depot.id, routes: {} };
    this._routeJob = { tag, platform, depot, todo, makeLabel, group: g, built: false };
  }

  /** One step of the route overlay: the graph first, then one route a frame. */
  _stepRouteJob() {
    const j = this._routeJob;
    if (!j || j.tag !== this._routeTag) {
      this._routeJob = null;
      return;
    }
    if (!j.built) {
      this.routeGraph(j.platform);
      j.built = true;
      return;
    }
    const p = j.todo.shift();
    if (!p) {
      this._routeJob = null;
      return;
    }
    const r = this.missionRoute(j.platform, j.depot, p);
    this.routeSummary.routes[p.id] = r && { ...r, path: undefined };
    const color = ROUTE_RGB[j.platform] ?? '#ffffff';
    const y = this.groundY(p.x, p.z);
    if (r) {
      // A strip on the ground, not a line: a GL line is one pixel wide at any range.
      const strip = new THREE.Mesh(
        ribbonGeometry(chaikin(chaikin(r.path)), 1.2, 0, (x, z) => this.groundY(x, z) + 0.3),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }),
      );
      strip.renderOrder = 3;
      strip.userData.route = p.id;
      j.group.add(strip);
    }
    const text = r ? `${Math.floor(r.eta_s / 60)}분 ${r.eta_s % 60}초 · ${r.wh} Wh` : '경로 없음';
    const sub = r ? `${PLATFORMS[j.platform].ko} · ${Math.round(r.distance_m)} m · 도로 ${r.road_pct}% · 통신 최저 ${r.worst_link}` : `${PLATFORMS[j.platform].ko} · ${this.mobilityKey}`;
    const lbl = j.makeLabel(text, { width: 5.2, height: 1.25, color: '#e6edf4', sub, accent: color, bg: 'rgba(13,19,25,0.85)', px: 200 });
    lbl.position.set(p.x, y + 4.2, p.z);
    lbl.userData.routeLabel = p.id;
    lbl.userData.billboard = true;
    j.group.add(lbl);
  }

  async _showPlaces() {
    if (this._layerGroup) {
      this._layerGroup.visible = true;
      return;
    }
    const g = new THREE.Group();
    g.name = 'analysis_places';
    this._layerGroup = g;
    this.root.add(g);
    const { makeLabel } = await import('./materials.js');
    for (const p of this.analysis.places) {
      const y = this.groundY(p.x, p.z);
      const accent = p.role === 'relay' ? '#4cc3ff' : p.role === 'checkpoint' ? '#ffb547' : '#39d98a';
      const lbl = makeLabel(p.ko, { width: 3.2, height: 0.9, color: '#e6edf4', sub: `${p.id} · ${Math.round(p.r)} m`, accent, bg: 'rgba(13,19,25,0.82)', px: 160 });
      lbl.position.set(p.x, y + 7, p.z);
      lbl.userData.billboard = true;
      g.add(lbl);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.04, 6.5, 6),
        new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.55 }),
      );
      pole.position.set(p.x, y + 3.25, p.z);
      g.add(pole);
      // The clearing the twin sited the works in, as a ring on the ground.
      const pts = [];
      for (let i = 0; i <= 64; i++) {
        const t = (i / 64) * Math.PI * 2;
        const x = p.x + Math.cos(t) * p.r;
        const z = p.z + Math.sin(t) * p.r;
        pts.push(new THREE.Vector3(x, this.groundY(x, z) + 0.25, z));
      }
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.7 })));
    }
    // The charging network (`Charging.js`), sited on the walk mask by the app.
    for (const st of this.chargingStations || []) {
      const y = this.groundY(st.x, st.z);
      const accent = st.kind === 'DEPOT' ? '#4cc3ff' : st.kind === 'FORWARD_PAD' ? '#39d98a' : '#ffd166';
      const pad = new THREE.Mesh(new THREE.CircleGeometry(1.1, 24), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(st.x, y + 0.06, st.z);
      g.add(pad);
      const lbl = makeLabel(`⚡ ${st.name}`, { width: 3.4, height: 0.8, color: '#e6edf4', sub: `${st.id} · ${CONNECTOR_KO[st.connector]} ${st.bayPowerKw} kW × ${st.bays} · 공급 ${st.supplyKw} kW`, accent, bg: 'rgba(13,19,25,0.82)', px: 160 });
      lbl.position.set(st.x, y + 3, st.z);
      lbl.userData.billboard = true;
      g.add(lbl);
    }
    const route = this.meta.routes?.[0];
    if (route?.points?.length) {
      const pts = route.points.map(([x, z]) => new THREE.Vector3(x, this.groundY(x, z) + 0.3, z));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0x4cc3ff, dashSize: 1.2, gapSize: 0.8 }));
      line.computeLineDistances();
      line.name = 'patrol_route';
      g.add(line);
    }
    g.visible = !!this.layer;
  }

  /**
   * Level a pad under every station and the spawn, and work out where the
   * board and the humanoid stand once the ground under them is known.
   */
  _prepareGround() {
    const s = this.spec;
    const f = this.field;
    s.pads = [];
    for (const st of s.stations) {
      st.y = f.flatten(st.x, st.z, s.padRadius, s.padBlend);
      s.pads.push({ x: st.x, z: st.z, r: s.padRadius, y: st.y });
    }
    const [sx, sz] = s.spawn;
    f.flatten(sx, sz, 5.5, 3.5);
    f.flatten(s.boardAt.x, s.boardAt.z, 2.2, 2);
    f.flatten(s.replay.x, s.replay.z, 1.6, 1.6);
    s.board = [s.boardAt.x, f.groundY(s.boardAt.x, s.boardAt.z) + 2.05, s.boardAt.z, s.boardAt.ry];
    const b = f.bounds;
    const inset = 2.5;
    s.bounds = { x0: b.minX + inset, x1: b.maxX - inset, z0: b.minZ + inset, z1: b.maxZ - inset };
    // Where the operator stands at each bay, for the leg solver and the tour.
    s.standPoints = s.stations.map((st) => ({
      x: st.x + Math.sin(st.rot) * 1.25,
      z: st.z + Math.cos(st.rot) * 1.25,
    }));
  }

  /* ---- the mesh --------------------------------------------------------- */

  _buildMesh() {
    const f = this.field;
    const g = f.grid;
    const n = Math.floor((g - 1) / MESH_STEP) + 1;
    const pos = new Float32Array(n * n * 3);
    const nrm = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    const road = new Float32Array(n * n);
    // 0 at flat ground, 1 at and past SLOPE_ROCK: how much of the photograph
    // to give up for a bare-rock tint. The orthophoto is shot from directly
    // above, so a slope steeper than the sun ever climbed reads as the same
    // flat green a footpath does -- this is what tells a scarp from a lawn.
    const slope = new Float32Array(n * n);
    const { u: U, v: V } = this.meta.ortho;
    let k = 0;
    for (let r = 0; r < n; r++) {
      const row = Math.min(g - 1, r * MESH_STEP);
      const z = f.bounds.minZ + row * f.cell;
      for (let c = 0; c < n; c++) {
        const col = Math.min(g - 1, c * MESH_STEP);
        const x = f.bounds.minX + col * f.cell;
        const y = f.at(col, row);
        pos[k * 3] = x;
        pos[k * 3 + 1] = y;
        pos[k * 3 + 2] = z;
        const N = f.normal(x, z);
        nrm[k * 3] = N[0];
        nrm[k * 3 + 1] = N[1];
        nrm[k * 3 + 2] = N[2];
        uv[k * 2] = x * U.scale + U.offset;
        uv[k * 2 + 1] = z * V.scale + V.offset;
        road[k] = f.surfaceAt(x, z) === 'road' ? 1 : 0;
        slope[k] = Math.min(1, f.slope(x, z) / SLOPE_ROCK);
        k++;
      }
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    k = 0;
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const a = r * n + c;
        const b = a + 1;
        const d = a + n;
        const e = d + 1;
        // wound so the face normal is +Y
        idx[k++] = a;
        idx[k++] = d;
        idx[k++] = b;
        idx[k++] = b;
        idx[k++] = d;
        idx[k++] = e;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('road', new THREE.BufferAttribute(road, 1));
    geo.setAttribute('slope', new THREE.BufferAttribute(slope, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();

    const wet = this.weather.wet;
    this._wetUniform.value = wet;
    this.material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(1, 1, 1).multiplyScalar(1 - 0.22 * wet),
      roughness: 0.94 - 0.36 * wet,
      metalness: 0,
    });
    this.material.userData.noDress = true;
    tintByGroundKind(this.material, this._wetUniform);
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = 'terrain';
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    // Neither merged nor chamfered nor dressed: it is the ground.
    this.mesh.userData.noDress = true;
    this.mesh.userData.isLabel = true;
    this.root.add(this.mesh);
    // Not a collider for the raycast path: 131 k triangles under a ray per
    // free object per frame is exactly the cost `world.groundAt` exists to avoid.
    this.floor = this.mesh;
  }

  _applyTextures(ortho, detailN, detailArm, detailA = null, trackA = null) {
    ortho.colorSpace = THREE.SRGBColorSpace;
    ortho.anisotropy = 8;
    ortho.wrapS = ortho.wrapT = THREE.ClampToEdgeWrapping;
    this.material.map = ortho;
    // The photograph's UVs are a planar fit; the detail tiles on a plain
    // 0..1 field. All of the detail maps live on `uv`, so the tiling has to
    // be expressed in the photograph's units: one metre is 1/193 of the
    // field either way.
    const U = this.meta.ortho.u;
    const detailRepeat = 1 / (3.2 * Math.abs(U.scale));
    if (detailN) {
      // A photographed leaf-litter normal at ~3 m tiles, riding under the
      // orthophoto: close up the 4.7 cm/px photograph is a blur, and this is
      // what gives the ground under the boots a surface.
      detailN.wrapS = detailN.wrapT = THREE.RepeatWrapping;
      detailN.anisotropy = 4;
      this.material.normalMap = detailN;
      this.material.normalScale.set(0.55, 0.55);
      detailN.repeat.set(detailRepeat, detailRepeat);
    }
    if (detailArm) {
      // Packed ambient-occlusion/roughness/metalness at the same tiling as
      // the normal detail: the orthophoto alone shades every blade of grass
      // the same flat grey, this is what puts the litter and root shadow
      // back in at boot distance. Ground has no metal in it, so only AO (R)
      // and roughness (G) are read; the scalar roughness stays the base to
      // multiply against.
      detailArm.wrapS = detailArm.wrapT = THREE.RepeatWrapping;
      detailArm.anisotropy = 4;
      detailArm.repeat.set(detailRepeat, detailRepeat);
      this.material.aoMap = detailArm;
      this.material.aoMapIntensity = 0.85;
      this.material.roughnessMap = detailArm;
    }
    if (detailA || trackA) {
      // The photograph's *colour* up close: leaf litter on the hillside, a
      // stony track where the road mask says road, multiplied into the
      // orthophoto (normalised so it modulates rather than darkens) and faded
      // out between 6 and 28 m, so the far slope stays the survey and the
      // near ground stops being a texture-mapped plane. Composed on top of
      // whatever `onBeforeCompile` the material already carries (the slope
      // and wet-road tint), which also declares `vRoad`.
      const tile = (t, metres) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = 4;
        t.repeat.set(1 / (metres * Math.abs(U.scale)), 1 / (metres * Math.abs(U.scale)));
        return t;
      };
      const litter = tile(detailA || trackA, 3.2);
      const track = tile(trackA || detailA, 2.4);
      const u = {
        detailMap: { value: litter },
        trackMap: { value: track },
        detailRepeat: { value: litter.repeat },
        trackRepeat: { value: track.repeat },
        detailGain: { value: 2.3 },
      };
      const prev = this.material.onBeforeCompile;
      const prevKey = this.material.customProgramCacheKey;
      this.material.onBeforeCompile = (shader) => {
        prev?.(shader);
        Object.assign(shader.uniforms, u);
        if (!/varying float vRoad/.test(shader.vertexShader)) {
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', 'attribute float road;\nvarying float vRoad;\n#include <common>')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvRoad = road;');
          shader.fragmentShader = shader.fragmentShader.replace('#include <common>', 'varying float vRoad;\n#include <common>');
        }
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            'uniform sampler2D detailMap;\nuniform sampler2D trackMap;\nuniform vec2 detailRepeat;\nuniform vec2 trackRepeat;\nuniform float detailGain;\n#include <common>',
          )
          .replace(
            '#include <map_fragment>',
            `#include <map_fragment>
	{
		float dDist = length(vViewPosition);
		float dK = 1.0 - smoothstep(6.0, 28.0, dDist);
		vec3 dLitter = texture2D(detailMap, vMapUv * detailRepeat).rgb;
		vec3 dTrack = texture2D(trackMap, vMapUv * trackRepeat).rgb;
		vec3 dMix = mix(dLitter, dTrack, clamp(vRoad, 0.0, 1.0));
		diffuseColor.rgb *= mix(vec3(1.0), dMix * detailGain, dK * 0.85);
	}`,
          );
      };
      this.material.customProgramCacheKey = () => `${prevKey ? prevKey.call(this.material) : ''}|terrainDetail`;
    }
    this.material.needsUpdate = true;
  }

  /**
   * Inferred scenery past the measured edge. The twin stops at 193 m; the eye
   * does not, and a hillside ending in a cliff to nothing reads as a bug. A
   * ring follows the field's own edge heights inward and rolls off into gentle
   * hills outward, in the photograph's mean colour, and the fog does the rest.
   * Nothing samples it: it is not ground, it is a horizon.
   */
  _buildBackdrop() {
    const f = this.field;
    const b = f.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const half = f.w / 2;
    const SEG = 96;
    const RINGS = [1.0, 1.35, 2.2, 4.5, 9.0];
    const pos = [];
    const idx = [];
    let mean = 0;
    for (let i = 0; i < SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      // the edge point: where the ray from the centre leaves the square
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      const t = half / Math.max(Math.abs(dx), Math.abs(dz));
      const ex = cx + dx * t;
      const ez = cz + dz * t;
      const ey = f.groundY(Math.min(b.maxX, Math.max(b.minX, ex)), Math.min(b.maxZ, Math.max(b.minZ, ez)));
      mean += ey / SEG;
      RINGS.forEach((k, r) => {
        // ring 0 sits on the edge, ring 1 carries its height out flat, and the
        // rest roll off into low hills that owe nothing to the survey
        const t01 = Math.max(0, (r - 1) / (RINGS.length - 2));
        const hills = (Math.sin(a * 5 + 1.3) * 6 + Math.sin(a * 11) * 3 + 9) * t01;
        const y = r === 0 ? ey - 0.02 : ey * (1 - t01) + hills;
        pos.push(cx + dx * t * k, y, cz + dz * t * k);
      });
    }
    const R = RINGS.length;
    for (let i = 0; i < SEG; i++) {
      const j = (i + 1) % SEG;
      for (let r = 0; r < R - 1; r++) {
        const a = i * R + r;
        const bb = j * R + r;
        idx.push(a, bb, a + 1, bb, bb + 1, a + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0x3d4a2f, roughness: 1, metalness: 0 });
    mat.userData.noDress = true;
    const m = new THREE.Mesh(geo, mat);
    m.name = 'backdrop';
    m.receiveShadow = false;
    m.userData.noDress = true;
    m.userData.isLabel = true;
    m.frustumCulled = false;
    this.root.add(m);
    this.backdrop = m;
  }

  /**
   * The range's three target lines. The twin stands mannequin clusters there
   * that we do not ship, so three plywood silhouettes on posts hold the line.
   */
  _buildRangeTargets() {
    const mk = this.meta.props.marker;
    if (mk) {
      // The twin's range marker (Cone.001): a traffic cone at its height.
      const h = mk.h || 0.5;
      const cone = new THREE.Mesh(new THREE.ConeGeometry((mk.r || 0.25) * 0.8, h, 16), new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.6 }));
      cone.position.set(mk.x, this.groundY(mk.x, mk.z) + h / 2, mk.z);
      cone.castShadow = true;
      cone.name = 'range_marker';
      this.root.add(cone);
    }
    const boards = this.meta.props.footprints.filter((p) => p.id.startsWith('RANGE-TARGET'));
    if (!boards.length) return;
    const ply = new THREE.MeshStandardMaterial({ color: 0x8b7a55, roughness: 0.9 });
    const post = new THREE.MeshStandardMaterial({ color: 0x3a3a38, roughness: 0.7, metalness: 0.4 });
    const group = new THREE.Group();
    group.name = 'range_targets';
    for (const b of boards) {
      for (let i = -1; i <= 1; i++) {
        const ox = i * 1.5;
        const x = b.x + Math.cos(b.yaw) * ox;
        const z = b.z - Math.sin(b.yaw) * ox;
        const y = this.groundY(x, z);
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.2, 0.06), post);
        p.position.set(x, y + 0.6, z);
        const s = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.95, 0.02), ply);
        s.position.set(x, y + 1.5, z);
        s.rotation.y = b.yaw;
        p.castShadow = s.castShadow = true;
        group.add(p, s);
      }
    }
    this.root.add(group);
  }

  /* ---- walking ------------------------------------------------------------ */

  _buildMask() {
    const m = this.meta;
    const trunks = m.scatter.rows
      .filter((r) => /^tree/.test(m.scatter.models[r[0]].id))
      .map((r) => ({ x: r[1], z: r[2], r: TRUNK_R }));
    const rocks = m.props.rocks.map((r) => ({ x: r.x, z: r.z, r: r.r }));
    // The artist's tree objects and the range marker, both obstacles in the twin.
    const authored = (m.props.trunks || []).map((t) => ({ x: t.x, z: t.z, r: TRUNK_R }));
    if (m.props.marker?.r) authored.push({ x: m.props.marker.x, z: m.props.marker.z, r: Math.max(0.2, m.props.marker.r) });
    const big = m.scatter.rows
      .filter((r) => /^(rock_largeC|rock_tallE|stump)/.test(m.scatter.models[r[0]].id))
      .map((r) => ({ x: r[1], z: r[2], r: 0.45 }));
    const works = m.scatter.installations
      .filter((r) => /^(barrierWhite|barrierRed|barrel|box-large|pylon|structure|fence|lightPost|radar|signpost|flag)/.test(m.scatter.models[r[0]].id))
      .map((r) => ({ x: r[1], z: r[2], r: /barrier|fence|structure/.test(m.scatter.models[r[0]].id) ? 0.9 : 0.4 }));
    const rects = m.props.footprints.map((p) => ({ x: p.x, z: p.z, yaw: p.yaw, w: p.w, d: p.d }));
    const [sx, sz] = this.spec.spawn;
    this.mask = new WalkMask(this.field, {
      cell: 0.5,
      maxSlope: 0.62,
      discs: [...trunks, ...rocks, ...big, ...works, ...authored],
      rects,
      // Grown by a slim body: a trunk you brush past must not stop you dead,
      // and the tents keep their own margin through `rects`.
      body: 0.18,
    });
    // A levelled pad is open ground whatever stood there; then the flood.
    for (const p of this.spec.pads) this.mask.openDisc(p.x, p.z, p.r - 0.4);
    this.mask.floodFrom(sx, sz);
    this.spec.walkStats = { reachable: this.mask.reachable, openFrac: this.mask.openFrac };
  }

  /**
   * Guide lines between the bays, solved on the walk mask.
   *
   * Straight lines would run through the tent rows and the thick of the wood.
   * A* on the same 0.5 m grid the feet are tested against gives a path that
   * is walkable by construction, then the corners are pulled tight so the
   * ribbon reads as a route rather than a staircase.
   */
  _solveLegs() {
    const s = this.spec;
    const legs = [];
    const eta = [];
    const weight = this._legWeights();
    let from = { x: s.spawn[0], z: s.spawn[1] };
    for (const to of s.standPoints) {
      const path = astar(this.mask, from, to, weight);
      legs.push(path ? simplify(this.mask, path, weight) : null);
      eta.push(path ? Math.round(pathSeconds(this.mask, path, weight)) : null);
      from = to;
    }
    s.legs = legs;
    s.legEta = eta;
    // What each leg costs the humanoid's pack on dry ground, by the twin's
    // energy model -- the same dry regime the leg was routed on.
    s.legWh = legs.map((l) => (l ? Math.round(routeEnergy(this.field, l, 'HUMANOID').wh * 10) / 10 : null));
  }

  /**
   * Seconds per metre for a walker on each mask cell, the twin's route cost
   * (`route-graph.ts`): distance over the humanoid's speed-made-good from the
   * mobility model, plus 0.06 s for every off-road metre; NO-GO is refused.
   * With it the guide ribbon takes the road where the road is the quicker
   * walk, instead of the straightest line the mask allows.
   */
  _legWeights() {
    const a = this.analysis;
    const m = this.mask;
    if (!a) return null;
    const mob = a.mobilityMap('HUMANOID', 'dry');
    const vmax = PLATFORMS.HUMANOID.maxSpeedMps;
    const w = new Float32Array(m.open.length);
    const b = this.field.bounds;
    for (let j = 0; j < m.nz; j++) {
      for (let i = 0; i < m.nx; i++) {
        const k = j * m.nx + i;
        const x = m.x0 + i * m.cell;
        const z = m.z0 + j * m.cell;
        const c = Math.min(mob.nx - 1, Math.max(0, Math.round((x - b.minX) / mob.cell)));
        const r = Math.min(mob.nz - 1, Math.max(0, Math.round((z - b.minZ) / mob.cell)));
        const q = r * mob.nx + c;
        if (mob.cls[q] === 2) {
          w[k] = Infinity;
          continue;
        }
        const speed = Math.max(0.05, (mob.ratio[q] / 100) * vmax);
        w[k] = 1 / speed + (this.field.surfaceAt(x, z) === 'road' ? 0 : 0.06);
      }
    }
    w.min = 1 / vmax;
    return w;
  }

  /* ---- vegetation and site works ------------------------------------------- */

  async _loadModels(base) {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const m = this.meta;
    const wanted = new Set();
    for (const r of m.scatter.rows) wanted.add(m.scatter.models[r[0]].id);
    for (const r of m.scatter.installations) wanted.add(m.scatter.models[r[0]].id);
    for (const p of m.props.footprints) if (p.model && m.models[p.model]) wanted.add(p.model);
    const ids = [...wanted].filter((id) => m.models[id]);
    const files = [];
    for (const id of ids) {
      files.push(id);
      if (m.models[id + '_far']) files.push(id + '_far');
    }
    const loaded = new Map();
    const wind = { time: this.windTime, strength: this._windStrength, leafOn: this._leafOn };
    await Promise.all(
      files.map(async (id) => {
        try {
          const gltf = await loader.loadAsync(base + m.models[id]);
          loaded.set(id, prepareModel(gltf.scene, /^tree/.test(id) ? wind : null));
        } catch (e) {
          console.warn(`[terrain] ${id} failed`, e);
        }
      }),
    );

    // Instances per model id: [x, z, height, yaw]. Anything standing on a
    // levelled pad or the spawn is dropped -- the pad was cleared to build on.
    const clear = [...this.spec.pads, { x: this.spec.spawn[0], z: this.spec.spawn[1], r: 5.5 }];
    const onPad = (x, z) => clear.some((p) => Math.hypot(p.x - x, p.z - z) < p.r + 1.2);
    const byModel = new Map();
    // The fifth element is where the instance came from in `terrain.json`
    // ('rows:12', 'installations:3', 'footprints:ID', 'trunks:ID'), which is
    // what a synthetic instance label points back to.
    const push = (id, x, z, h, yaw, src) => {
      if (onPad(x, z)) return;
      if (!byModel.has(id)) byModel.set(id, []);
      byModel.get(id).push([x, z, h, yaw, src]);
    };
    m.scatter.rows.forEach(([mi, x, z, h, yaw], i) => push(m.scatter.models[mi].id, x, z, h, yaw, `rows:${i}`));
    m.scatter.installations.forEach(([mi, x, z, h, yaw], i) => push(m.scatter.models[mi].id, x, z, h, yaw, `installations:${i}`));
    // The artist's trees where the scatter has none: drawn with a scatter
    // model at the twin's height, so the wood the console routes round is
    // the wood the operator sees.
    const planted = m.scatter.rows.filter((r) => /^tree/.test(m.scatter.models[r[0]].id));
    const treeIds = ['tree_leafyA', 'tree_leafyB', 'tree_leafyC'].filter((id) => loaded.has(id));
    let filled = 0;
    for (const t of m.props.trunks || []) {
      if (!treeIds.length || planted.some((r) => Math.hypot(r[1] - t.x, r[2] - t.z) < 1)) continue;
      const pick = treeIds[Math.abs(Math.round(t.x * 7 + t.z * 13)) % treeIds.length];
      push(pick, t.x, t.z, t.h, (t.x * 3.1 + t.z) % (Math.PI * 2), `trunks:${t.id}`);
      filled++;
    }
    // Footprints whose picture the twin drew with a model we do not ship.
    for (const p of m.props.footprints) {
      if (!p.model || !loaded.has(p.model)) continue;
      const drawn = m.scatter.installations.some((r) => Math.hypot(r[1] - p.x, r[2] - p.z) < 1.5);
      if (!drawn) push(p.model, p.x, p.z, p.h, p.yaw, `footprints:${p.id}`);
    }

    let instances = 0;
    for (const [id, list] of byModel) {
      const near = loaded.get(id);
      if (!near) continue;
      const far = loaded.get(id + '_far') || null;
      const kind = m.scatter.models.find((x) => x.id === id)?.kind || 'installation';
      const inst = new Instancer(id, kind, near, far, list, (x, z) => this.groundY(x, z));
      this.root.add(inst.group);
      this._instancers.push(inst);
      instances += list.length;
    }
    this.spec.vegetation = { models: byModel.size, instances, authoredTrees: filled };
  }

  /* ---- weather ------------------------------------------------------------- */

  /**
   * The sun over the field right now: NOAA position for the site and the
   * field clock, horizontal illuminance under the preset's cloud, scaled by
   * any injected light loss, and what that leaves an EO camera.
   */
  get sun() {
    const w = this.weather;
    const preset = WEATHER[w.preset] || WEATHER.clear;
    const minute = w.preset === 'night' && this.clock.source === 'default' ? NIGHT_MINUTE : this.clock.minute;
    const pos = solarPosition(this.geo, this.clock.doy, minute);
    const cut = preset.light > 0 ? Math.min(1.5, w.light / preset.light) : 1;
    const lux = illuminanceLux(pos.altitudeDeg, CLOUD[w.preset] ?? 0.5) * cut;
    const phase = daylightPhase(pos.altitudeDeg);
    return { ...pos, minute, lux, phase, optical: opticalImpact(lux, w.visibility) };
  }

  /** Cloud cover of the current preset, 0..1 (what the illuminance and the sky see). */
  get cloudCover() {
    return CLOUD[this.weather.preset] ?? 0.5;
  }

  /** The season on the field clock's date: leaf cover, canopy colour, air temperature. */
  get season() {
    const doy = this.clock.doy;
    const s = seasonAt(doy);
    const sun = this.sun;
    return {
      ...s,
      leafOn: foliageDensityAt(doy),
      color: foliageColorAt(doy),
      temperatureC: temperatureAt(doy, sun.altitudeDeg, CLOUD[this.weather.preset] ?? 0.5),
    };
  }

  /**
   * Put the season on the wood: the analysis charges a bare canopy less, and
   * the leaf cards take the twin's canopy colour and thin as the leaves fall
   * (a higher alpha cut drops the sparser texels first).
   */
  _applySeason() {
    const s = this.season;
    if (this.analysis?.setFoliage(s.leafOn)) {
      this._layerCache?.delete('comms');
      this._layerCache?.delete('viewshed');
    }
    if (this.layer?.id === 'comms' || this.layer?.id === 'viewshed') this._paintLayer();
    const tint = [16, 8, 0].map((sh) => {
      const k = ((s.color >> sh) & 255) / Math.max(1, (FOLIAGE_REFERENCE >> sh) & 255);
      return 1 + (Math.min(2.2, Math.max(0.5, k)) - 1) * 0.65;
    });
    // The twin's leaf-on floor (0.34) is what a bare stand still costs a radio
    // or a GNSS signal -- branches and stems, which the bark meshes already
    // draw. The leaf cards are the rest: none in midwinter, all of them in leaf.
    this._leafOn.value = Math.min(1, Math.max(0, (s.leafOn - 0.34) / 0.66));
    const tc = new THREE.Color(tint[0], tint[1], tint[2]).lerp(new THREE.Color(1.3, 1.3, 1.35), 0.35 * (this.weather.snowCover || 0));
    for (const inst of this._instancers) {
      if (inst.kind !== 'broadleaf') continue;
      for (const set of [inst.near, inst.far]) {
        for (const { im } of set || []) {
          for (const mat of Array.isArray(im.material) ? im.material : [im.material]) {
            if (!mat?.userData.leaf) continue;
            mat.userData.baseColor ||= mat.color.clone();
            mat.color.copy(mat.userData.baseColor).multiply(tc);
          }
        }
      }
    }
    this.seasonApplied = { id: s.id, leafOn: Math.round(s.leafOn * 100) / 100 };
  }

  /** For the frame record and the card: the sun, rounded. */
  sunSnapshot() {
    const s = this.sun;
    const se = this.season;
    return {
      season: se.id,
      leaf_on: Math.round(se.leafOn * 100) / 100,
      temperature_c: Math.round(se.temperatureC * 10) / 10,
      date: this.clock.date,
      clock: formatClock(s.minute),
      clock_source: this.clock.source,
      sun_alt_deg: Math.round(s.altitudeDeg * 10) / 10,
      sun_az_deg: Math.round(s.azimuthDeg * 10) / 10,
      lux: s.lux >= 10 ? Math.round(s.lux) : Math.round(s.lux * 1000) / 1000,
      daylight: s.phase,
      optical: s.optical.verdict,
      optical_factor: s.optical.factor,
    };
  }

  /**
   * Set the field clock (`minute` of the local day, `date` YYYY-MM-DD) through
   * the same recorded path as the weather.
   */
  setClock({ minute = this.clock.minute, date = this.clock.date } = {}, { source = 'operator', emit = true } = {}) {
    const [y, mo, d] = date.split('-').map(Number);
    this.clock = { date, doy: dayOfYear(y, mo, d), minute: ((minute % 1440) + 1440) % 1440, source: 'set' };
    this._applyPrecipitation();
    this._applySeason();
    this._applyConditionVisuals();
    if (emit) this.onConditionsChange?.(conditionSnapshot(this.weather), { source, reason: `clock:${formatClock(this.clock.minute)}` });
    return this.clock;
  }

  get daylightKo() {
    return PHASE_KO[this.sun.phase];
  }

  /** Sky, fog and light for the drawn weather; applied by main once the atmosphere exists. */
  get lighting() {
    const w = this.weather;
    const sun = this.sun;
    // A key light below the horizon would light the hillside from beneath;
    // past dusk the preset's own (moon-ish) light keeps a low, real bearing.
    const dir = solarPosition(this.geo, this.clock.doy, sun.minute).direction;
    if (sun.altitudeDeg < 6) {
      const a = 6 * Math.PI / 180;
      const h = Math.hypot(dir[0], dir[2]) || 1;
      dir[0] = (dir[0] / h) * Math.cos(a);
      dir[2] = (dir[2] / h) * Math.cos(a);
      dir[1] = Math.sin(a);
    }
    const day = w.preset !== 'night' && sun.altitudeDeg > -1;
    // Presets were tuned under a mid-morning sun; a low one is warmer and weaker.
    const low = day ? 1 - Math.min(1, Math.max(0, (sun.altitudeDeg - 8) / 27)) : 0;
    const sunColor = day ? mixHex(w.sunColor, sunColorAt(sun.altitudeDeg), low) : w.sunColor;
    const sunK = day ? 0.45 + 0.55 * Math.min(1, Math.max(0, sun.altitudeDeg / 40)) : 1;
    // A daytime preset asked for at an hour the sun is down (`?time=21:00`):
    // the twilight takes the light with it, down to a moonlit floor.
    const dusk = w.preset === 'night' ? 1 : 0.2 + 0.8 * Math.min(1, Math.max(0, (sun.altitudeDeg + 6) / 12));
    // The sky dome dims with the sun too: on a log scale of the clear-sky
    // illuminance, so 07:00 (~10 klx) reads as morning and noon (~80 klx) as the
    // presets were tuned. Not applied at night, which has its own levels.
    const clearLux = illuminanceLux(sun.altitudeDeg, 0);
    const skyK = w.preset === 'night' ? 1 : Math.min(1, Math.max(0.3, 0.45 + 0.55 * Math.log10(Math.max(1, clearLux) / 1000) / Math.log10(80)));
    const hemiSky = day ? mixHex(w.sky[1], sunColorAt(sun.altitudeDeg), 0.3 * low) : w.sky[1];
    const visibility = clampVisibility(w.visibility ?? w.fog?.[1]);
    const fogNear = Math.max(0.8, Math.min(w.fog?.[0] ?? visibility * 0.28, visibility * 0.35));
    return {
      // At a low sun the dome takes the sun's colour at the horizon and dims
      // overhead; the captured noon HDRI is not used then (see main).
      sky: {
        top: mixHex(w.sky[0], 0x0b1626, day ? 0.55 * low * (1 - skyK) + 0.25 * (1 - dusk) : 0),
        horizon: day ? mixHex(w.sky[1], sunColorAt(sun.altitudeDeg), 0.5 * low) : w.sky[1],
        ground: w.sky[2],
      },
      fog: { color: w.sky[1], near: fogNear, far: visibility },
      sun: { color: sunColor, intensity: w.sun * sunK * dusk * (0.52 + w.light * 0.48), dir, altitude: sun.altitudeDeg, azimuth: sun.azimuthDeg },
      hemi: { sky: hemiSky, ground: 0x4a5236, intensity: w.hemi * dusk * skyK * (0.55 + w.light * 0.45) },
      exposure: w.exposure * (0.6 + 0.4 * dusk) * (0.8 + 0.2 * skyK) * (0.42 + w.light * 0.58),
      envIntensity: (0.28 + 0.62 * (1 - w.wet)) * skyK * (0.45 + w.light * 0.55),
      skyK,
      /** Whether a photographed midday sky can stand for this sun. */
      daySky: sun.altitudeDeg >= 12,
    };
  }

  _buildRain() {
    const N = 1400;
    const pos = new Float32Array(N * 3);
    const box = 18;
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * box;
      pos[i * 3 + 1] = Math.random() * 9;
      pos[i * 3 + 2] = (Math.random() - 0.5) * box;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xd8e2ea,
      size: 0.045,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      toneMapped: false,
    });
    this._rain = new THREE.Points(geo, mat);
    this._rain.name = 'rain';
    this._rain.frustumCulled = false;
    this._rainBox = box;
    this.root.add(this._rain);
    this._buildDust();
    this._applyConditionVisuals();
  }

  _buildDust() {
    const N = 760;
    const pos = new Float32Array(N * 3);
    const box = 20;
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * box;
      pos[i * 3 + 1] = Math.random() * 5.5 + 0.2;
      pos[i * 3 + 2] = (Math.random() - 0.5) * box;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xc9b78d,
      map: softParticleTexture(),
      size: 0.065,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      alphaTest: 0.008,
      toneMapped: false,
    });
    this._dust = new THREE.Points(geo, mat);
    this._dust.name = 'airborneDust';
    this._dust.frustumCulled = false;
    this._dustBox = box;
    this.root.add(this._dust);
  }

  _applyConditionVisuals() {
    const w = this.weather;
    if (this.material) {
      this.material.color.setRGB(1, 1, 1).multiplyScalar(1 - 0.22 * w.wet);
      this.material.roughness = 0.94 - 0.36 * w.wet;
      this.material.needsUpdate = true;
    }
    if (this._rain) {
      const snowing = w.precip === 'snow' || w.precip === 'sleet';
      const rate = snowing ? w.snowRate || w.rainRate : w.rainRate;
      this._rain.visible = rate > 0.01;
      this._rain.material.opacity = snowing ? 0.55 + rate * 0.35 : 0.12 + rate * 0.48;
      this._rain.material.size = snowing ? 0.1 + rate * 0.06 : 0.025 + rate * 0.035;
      this._rain.material.color.set(snowing ? 0xffffff : 0xd8e2ea);
      // A flake is a soft disc, not a pixel; rain stays a streak of points.
      const want = snowing ? (this._flake ||= softParticleTexture()) : null;
      if (this._rain.material.map !== want) {
        this._rain.material.map = want;
        this._rain.material.alphaTest = snowing ? 0.02 : 0;
        this._rain.material.needsUpdate = true;
      }
    }
    if (this.material) {
      // Snow is bright and matte; under it the wet darkening does not show.
      const s = w.snowCover || 0;
      this.material.roughness = Math.min(0.98, this.material.roughness + 0.3 * s);
    }
    if (this._dust) {
      this._dust.visible = w.dust > 0.01;
      this._dust.material.opacity = w.dust * 0.34;
      this._dust.material.size = 0.035 + w.dust * 0.055;
    }
  }

  /**
   * The rain falls around the head and the trees swap detail with distance.
   * @param {number} dt
   * @param {THREE.Vector3} head
   */
  update(dt, head) {
    if (this._event) {
      this._event.remaining -= dt;
      if (this._event.remaining <= 0) this.clearConditionEvent('timer');
    }
    if (this._rain) {
      const p = this._rain.geometry.attributes.position;
      const a = p.array;
      const half = this._rainBox / 2;
      const gy = this.groundY(head.x, head.z);
      this._rain.position.set(head.x, gy, head.z);
      const snowing = this.weather.precip === 'snow' || this.weather.precip === 'sleet';
      const rate = snowing ? this.weather.snowRate || this.weather.rainRate : this.weather.rainRate;
      for (let i = 1; i < a.length; i += 3) {
        // Rain drops at 5-10 m/s; a flake at about 1, and wanders.
        a[i] -= (snowing ? 0.9 + rate * 0.5 + (i % 5) * 0.08 : 5.5 + rate * 4 + (i % 7) * 0.3) * dt;
        a[i - 1] += (snowing ? 0.2 + this.weather.wind * 1.4 + Math.sin(this.windTime.value * 1.3 + i) * 0.35 : 0.35 + this.weather.wind * 1.8) * dt;
        if (a[i] < 0) {
          a[i] = 9;
          a[i - 1] = (Math.random() - 0.5) * this._rainBox;
          a[i + 1] = (Math.random() - 0.5) * this._rainBox;
        }
        if (a[i - 1] > half) a[i - 1] -= this._rainBox;
      }
      p.needsUpdate = true;
    }
    if (this._dust) {
      const p = this._dust.geometry.attributes.position;
      const a = p.array;
      const half = this._dustBox / 2;
      const gy = this.groundY(head.x, head.z);
      this._dust.position.set(head.x, gy, head.z);
      const drift = (0.2 + this.weather.wind * 2.2) * dt;
      for (let i = 0; i < a.length; i += 3) {
        a[i] += drift;
        a[i + 1] += Math.sin(this.windTime.value * 0.9 + i) * 0.04 * dt;
        if (a[i] > half) a[i] -= this._dustBox;
        if (a[i + 1] < 0.15) a[i + 1] = 5.5;
        else if (a[i + 1] > 5.8) a[i + 1] = 0.2;
      }
      p.needsUpdate = true;
    }
    if (this._layerJob) this._stepLayerJob(this.engine?.mode === 'xr' ? 1.5 : 3);
    else if (this._routeJob) this._stepRouteJob();
    // Labels turn to the reader about the vertical, like a sign would: the
    // places, the route ETAs, and any the app hands over (`billboards`).
    const face = (o) => {
      if (o.userData.billboard) o.rotation.y = Math.atan2(head.x - o.position.x, head.z - o.position.z);
    };
    if (this._layerGroup?.visible) this._layerGroup.children.forEach(face);
    if (this._routeGroup?.visible) this._routeGroup.children.forEach(face);
    this.billboards?.forEach(face);
    this.windTime.value += dt;
    this.elapsed += dt;
    this._lodT += dt;
    if (this._lodT > 0.4 || this._lodForce) this.refreshVegetation(head);
  }

  /**
   * Draw the wood around `at` now rather than at the next 0.4 s LOD tick.
   * A camera that jumps -- a synthetic capture at a far viewpoint, a
   * teleport -- would otherwise render the instances chosen for where the
   * head was, which past the far cull is nothing at all.
   */
  refreshVegetation(at, { full = false } = {}) {
    this._lodT = 0;
    this._lodForce = false;
    // `full`: every instance with its detailed model and nothing culled -- for
    // a synthetic frame, whose labels should be the wood as it stands rather
    // than as a frame budget draws it. Far too heavy to leave on in a headset;
    // the next LOD tick puts the budget back.
    const R = full ? Infinity : this._quality === 0 ? 30 : this._quality === 1 ? 22 : 14;
    const farR = full ? Infinity : undefined;
    let changed = false;
    for (const inst of this._instancers) changed = inst.refresh(at, R, farR) || changed;
    return changed;
  }

  /**
   * 0 full, 1 fewer near trees, 2 far models only and no undergrowth.
   * Driven by the headset's frame governor.
   */
  setQuality(level) {
    this._quality = level;
    for (const inst of this._instancers) inst.setQuality(level);
    this._lodForce = true;
  }

  get stats() {
    let meshes = 0;
    let tris = 0;
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      const g = o.geometry;
      const n = (g.index ? g.index.count : g.attributes.position.count) / 3;
      tris += o.isInstancedMesh ? n * o.count : n;
    });
    return { meshes, tris: Math.round(tris), hidden: 0, ...this.spec.vegetation };
  }
}

/* ================================================================== */
/* instancing                                                          */
/* ================================================================== */

/**
 * A loaded model, flattened: every mesh with its transform baked relative to
 * the model root, the base on y = 0, and its height for scaling by.
 */
function prepareModel(scene, wind = null) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const lift = -box.min.y;
  const height = Math.max(0.01, box.max.y - box.min.y);
  const parts = [];
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.matrixWorld.clone();
    m.premultiply(new THREE.Matrix4().makeTranslation(0, lift, 0));
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const mat of mats) {
      if (!mat) continue;
      // Leaves come through as alpha-tested cards; keep them two-sided and
      // out of the material dressing pass, which would clone every one.
      // Foliage: alpha-tested cards, or -- on a tree model -- any surface that
      // is not bark. tree_canopyBroad's crown loads as an opaque glTF material
      // and was being left in full leaf all winter.
      const leaf = mat.transparent || mat.alphaTest > 0 || (!!wind && !/bark/i.test(mat.name || ''));
      mat.userData.leaf = leaf;
      if (leaf) {
        mat.side = THREE.DoubleSide;
        mat.alphaTest = Math.max(mat.alphaTest, 0.45);
        // Mip levels that keep the leaves past the cut at a distance (AlphaMips.js).
        if (mat.map && mat.map.image) preserveAlphaCoverage(mat.map, mat.alphaTest);
        mat.transparent = false;
        mat.depthWrite = true;
      }
      mat.userData.noDress = true;
      // A canopy that holds perfectly still is the one thing on a hillside
      // that says "render". A few centimetres of sway, phased by where the
      // tree stands so the wood does not move as one, more of it in rain.
      if (wind && !mat.userData.wind) {
        mat.userData.wind = true;
        const k = leaf ? 1 : 0.35;
        // Leaf fall thins the crown in clumps: a stable hash of ~40 cm cells of
        // the model (offset per tree) against the season's leaf-on fraction.
        // Raising the alpha cut instead turned the mip-filtered card edges
        // into a speckle at distance.
        const thin = leaf && wind.leafOn;
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uWindTime = wind.time;
          shader.uniforms.uWindBase = wind.strength;
          if (thin) {
            shader.uniforms.uLeafOn = wind.leafOn;
            shader.vertexShader = shader.vertexShader
              .replace('#include <common>', 'varying vec3 vLeafCell;\n#include <common>')
              .replace(
                '#include <begin_vertex>',
                `#include <begin_vertex>
	#ifdef USE_INSTANCING
	vLeafCell = floor(position * 6.0) + mod(floor(instanceMatrix[3].xyz), 97.0) * 7.0;
	#else
	vLeafCell = floor(position * 6.0);
	#endif`,
              );
            shader.fragmentShader = shader.fragmentShader
              .replace('#include <common>', 'uniform float uLeafOn;\nvarying vec3 vLeafCell;\n#include <common>')
              .replace(
                '#include <alphatest_fragment>',
                `#include <alphatest_fragment>
	{
		// Hoskins' hash13, no sin(): a sin() hash collapses to one value per
		// tree at these magnitudes in fp32, which is how the crowns stayed full.
		vec3 hp = fract(vLeafCell * 0.1031);
		hp += dot(hp, hp.zyx + 31.32);
		if (uLeafOn < 0.999 && fract((hp.x + hp.y) * hp.z) > uLeafOn) discard;
	}`,
              );
          }
          shader.vertexShader = shader.vertexShader
            .replace('void main() {', 'uniform float uWindTime;\nuniform float uWindBase;\nvoid main() {')
            .replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
	{
		#ifdef USE_INSTANCING
		float wPhase = (instanceMatrix[3].x + instanceMatrix[3].z) * 0.37;
		#else
		float wPhase = 0.0;
		#endif
		float wLift = clamp(position.y / max(${height.toFixed(3)}, 0.01), 0.0, 1.0);
		float wSway = (sin(uWindTime * 1.35 + wPhase) + 0.45 * sin(uWindTime * 2.9 + wPhase * 1.7)) * (uWindBase * ${k.toFixed(2)}) * wLift * wLift;
		transformed.x += wSway;
		transformed.z += wSway * 0.55;
	}`,
            );
        };
        mat.customProgramCacheKey = () => `wind${k}${thin ? 'leaf' : ''}`;
      }
    }
    parts.push({ geometry: o.geometry, material: o.material, matrix: m });
  });
  return { parts, height };
}

class Instancer {
  /**
   * @param {string} id
   * @param {string} kind broadleaf | undergrowth | rock | installation
   * @param {{parts:object[],height:number}} near
   * @param {{parts:object[],height:number}|null} far
   * @param {number[][]} list [x, z, height, yaw]
   * @param {(x:number,z:number)=>number} groundY
   */
  constructor(id, kind, near, far, list, groundY) {
    this.id = id;
    this.kind = kind;
    this.list = list;
    this.group = new THREE.Group();
    this.group.name = 'inst_' + id;
    this.group.userData.isLabel = true; // never merged
    this.n = list.length;
    this.quality = 0;
    // The per-instance transform, once.
    this.matrices = new Array(this.n);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    for (let i = 0; i < this.n; i++) {
      const [x, z, h, yaw] = list[i];
      const k = h > 0 ? h / near.height : 1;
      q.setFromAxisAngle(_UP, yaw || 0);
      s.set(k, k, k);
      p.set(x, groundY(x, z), z);
      this.matrices[i] = m.compose(p, q, s).clone();
    }
    this.near = this._make(near, true);
    this.far = far ? this._make(far, false) : null;
    // Nothing is drawn until the first `refresh` says where the head is.
  }

  _make(model, shadows) {
    const set = [];
    for (const part of model.parts) {
      const im = new THREE.InstancedMesh(part.geometry, part.material, this.n);
      im.name = `${this.id}${shadows ? '' : '_far'}`;
      im.castShadow = shadows && this.kind !== 'undergrowth';
      im.receiveShadow = true;
      im.frustumCulled = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.count = 0;
      im.userData.noDress = true;
      im.userData.isLabel = true;
      // Which scatter row each drawn slot is, for synthetic instance labels
      // (`SyntheticCapture`): the slots are reshuffled on every refresh.
      // Parts sharing a geometry are in the same set, so they write the same rows.
      if (!im.geometry.getAttribute('instIndex')) {
        im.geometry.setAttribute('instIndex', new THREE.InstancedBufferAttribute(new Float32Array(this.n), 1).setUsage(THREE.DynamicDrawUsage));
      }
      this.group.add(im);
      set.push({ im, local: part.matrix });
    }
    return set;
  }

  _write(set, rows) {
    for (const { im, local } of set) {
      const ids = im.geometry.getAttribute('instIndex');
      for (let i = 0; i < rows.length; i++) {
        _m.multiplyMatrices(this.matrices[rows[i]], local);
        im.setMatrixAt(i, _m);
        ids.array[i] = rows[i];
      }
      im.count = rows.length;
      im.instanceMatrix.needsUpdate = true;
      ids.needsUpdate = true;
    }
  }

  setQuality(level) {
    this.quality = level;
    if (this.kind === 'undergrowth') this.group.visible = level < 2;
  }

  /** Split the instances into near (detailed) and far by distance to the head. */
  refresh(head, R, farR = FAR_CULL) {
    const near = [];
    const far = [];
    const r2 = R * R;
    // Past `farR` nothing is drawn at all: the fog has it by then, and 1 800
    // trees at full count was the single biggest line item on a laptop GPU.
    // Things with no far model (rocks, bushes, site works) live within `farR`
    // too, or the whole hillside's undergrowth is drawn from anywhere.
    const f2 = (this.far ? farR : farR * 0.5) ** 2;
    for (let i = 0; i < this.n; i++) {
      const [x, z] = this.list[i];
      const dx = x - head.x;
      const dz = z - head.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > f2) continue;
      if (!this.far || (this.quality < 2 && d2 < r2)) near.push(i);
      else far.push(i);
    }
    // Whether the drawn set changed: a capture right after one has to warm
    // the new instance buffers up first (see SyntheticCapture.capture).
    const key = `${near.length}:${near[0]}:${near.at(-1)}|${far.length}:${far[0]}:${far.at(-1)}`;
    const changed = key !== this._drawnKey;
    this._drawnKey = key;
    this._write(this.near, near);
    if (this.far) this._write(this.far, far);
    return changed;
  }
}

const _UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();

/* ================================================================== */
/* path solving on the walk mask                                       */
/* ================================================================== */

/** A* over the mask's cells, 8-connected, no corner cutting. Returns [x,z][] or null. */
/**
 * A* on the walk mask. `weight` (optional) is a cost per metre for each cell;
 * an edge costs its length times the mean of its two cells, and the heuristic
 * is scaled by the cheapest cell so it stays admissible.
 */
function astar(mask, from, to, weight = null) {
  const nx = mask.nx;
  const wMin = weight ? weight.min ?? 1 : 1;
  const start = mask.index(from.x, from.z);
  const goal = mask.index(to.x, to.z);
  if (start < 0 || goal < 0) return null;
  if (!mask.open[start] || !mask.open[goal]) return null;
  const gScore = new Float32Array(mask.open.length).fill(Infinity);
  const came = new Int32Array(mask.open.length).fill(-1);
  const closed = new Uint8Array(mask.open.length);
  const gi = goal % nx;
  const gj = (goal - gi) / nx;
  const h = (k) => {
    const i = k % nx;
    const j = (k - i) / nx;
    const dx = Math.abs(i - gi);
    const dz = Math.abs(j - gj);
    return (Math.max(dx, dz) + 0.4142 * Math.min(dx, dz)) * wMin;
  };
  const heap = new Heap();
  gScore[start] = 0;
  heap.push(start, h(start));
  const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142]];
  let expanded = 0;
  while (heap.size) {
    const k = heap.pop();
    if (k === goal) break;
    if (closed[k]) continue;
    closed[k] = 1;
    if (++expanded > 400000) return null;
    const i = k % nx;
    const j = (k - i) / nx;
    for (const [di, dj, cost] of dirs) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= mask.nz) continue;
      const nk = nj * nx + ni;
      if (!mask.open[nk] || closed[nk]) continue;
      // diagonal only if both orthogonal neighbours are open
      if (di && dj && (!mask.open[j * nx + ni] || !mask.open[nj * nx + i])) continue;
      const step = weight ? cost * mask.cell * 0.5 * (weight[k] + weight[nk]) : cost;
      if (!Number.isFinite(step)) continue;
      const g = gScore[k] + step;
      if (g < gScore[nk]) {
        gScore[nk] = g;
        came[nk] = k;
        heap.push(nk, g + h(nk));
      }
    }
  }
  if (came[goal] < 0 && goal !== start) return null;
  const out = [];
  for (let k = goal; k >= 0; k = came[k]) {
    const i = k % nx;
    const j = (k - i) / nx;
    out.push([mask.x0 + i * mask.cell, mask.z0 + j * mask.cell]);
    if (k === start) break;
  }
  out.reverse();
  out[0] = [from.x, from.z];
  out[out.length - 1] = [to.x, to.z];
  return out;
}

/** Seconds to walk a path under `weight` (s/m per cell); metres when there is none. */
function pathSeconds(mask, path, weight) {
  let t = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1];
    const [bx, bz] = path[i];
    const d = Math.hypot(bx - ax, bz - az);
    const ka = mask.index(ax, az);
    const kb = mask.index(bx, bz);
    const w = weight && ka >= 0 && kb >= 0 ? 0.5 * (weight[ka] + weight[kb]) : 1;
    t += d * (Number.isFinite(w) ? w : 1);
  }
  return t;
}

/** Pull the corners tight: keep a point only where the straight line ahead leaves the mask. */
function simplify(mask, path, weight = null) {
  const clear = (a, b) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (mask.cell * 0.5));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (!mask.walkable(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false;
    }
    return true;
  };
  // With a cost, a shortcut must also be no dearer than the path it replaces
  // (3 % slack), or pulling corners tight would cut the road bends off again.
  const wAt = (x, z) => {
    const k = mask.index(x, z);
    const w = k >= 0 ? weight[k] : Infinity;
    return Number.isFinite(w) ? w : 1e3;
  };
  const lineCost = (a, b) => {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(d / mask.cell));
    let c = 0;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      c += wAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
    }
    return (c / n) * d;
  };
  const prefix = [0];
  if (weight) for (let k = 1; k < path.length; k++) prefix.push(prefix[k - 1] + lineCost(path[k - 1], path[k]));
  const cheap = (i, j) => !weight || lineCost(path[i], path[j]) <= (prefix[j] - prefix[i]) * 1.03;
  const out = [path[0]];
  let i = 0;
  while (i < path.length - 1) {
    let j = path.length - 1;
    while (j > i + 1 && !(clear(path[i], path[j]) && cheap(i, j))) j--;
    out.push(path[j]);
    i = j;
  }
  return out;
}

class Heap {
  constructor() {
    this.k = [];
    this.p = [];
  }
  get size() {
    return this.k.length;
  }
  push(key, pri) {
    const k = this.k;
    const p = this.p;
    k.push(key);
    p.push(pri);
    let i = k.length - 1;
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (p[j] <= p[i]) break;
      [k[i], k[j]] = [k[j], k[i]];
      [p[i], p[j]] = [p[j], p[i]];
      i = j;
    }
  }
  pop() {
    const k = this.k;
    const p = this.p;
    const top = k[0];
    const lk = k.pop();
    const lp = p.pop();
    if (k.length) {
      k[0] = lk;
      p[0] = lp;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < k.length && p[l] < p[m]) m = l;
        if (r < k.length && p[r] < p[m]) m = r;
        if (m === i) break;
        [k[i], k[m]] = [k[m], k[i]];
        [p[i], p[m]] = [p[m], p[i]];
        i = m;
      }
    }
    return top;
  }
}

export { astar as solvePath };
