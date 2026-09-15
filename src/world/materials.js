import * as THREE from 'three';
import { PALETTE } from '../config.js';
import { paintDetail, metalDetail, wallDetail, fabricDetail, concreteDetail } from './textures.js';
import { surfacesReady, pickSurface, applyTriplanar } from './pbr.js';

const DETAIL = {
  paint: paintDetail,
  metal: metalDetail,
  wall: wallDetail,
  fabric: fabricDetail,
  concrete: concreteDetail,
};

/**
 * How much relief each captured surface gets. A photographed normal map at
 * full strength turns enamel into hammered tin; paint and plastic want a
 * hint, cloth and concrete the real thing.
 */
const RELIEF = {
  paint: 0.55,
  olive: 0.7,
  steel: 0.6,
  plate: 0.65,
  rubber: 0.8,
  plastic: 0.5,
  fabric: 0.9,
  concrete: 1.0,
  wall: 1.0,
};

/**
 * Pick surface detail from the material's own parameters. Doing it here rather
 * than at 200 call sites means every prop in the hall gains micro-roughness
 * without any of them having to ask for it.
 */
function detailFor(rough, metal, want) {
  if (want === false) return null;
  const key = want || (metal > 0.4 ? 'metal' : rough > 0.88 ? 'fabric' : 'paint');
  return DETAIL[key]?.() || null;
}

const cache = new Map();

/** Shared standard material -- deduped so the whole hall stays cheap on Quest. */
export function mat(color, rough = 0.75, metal = 0.05, extra = {}) {
  const key = `${color}|${rough}|${metal}|${JSON.stringify(extra)}`;
  if (cache.has(key)) return cache.get(key);
  const { detail, tiles = 1, ...rest } = extra;
  const m = new THREE.MeshStandardMaterial({
    color,
    roughness: rough,
    metalness: metal,
    emissive: 0x000000,
    ...rest,
  });

  // A captured surface when the library has loaded, the synthetic grain when
  // it has not. Either way no call site knows which it got.
  if (surfacesReady() && !rest.map && detail !== false) {
    const id = pickSurface(rough, metal, color, detail);
    if (id && applyTriplanar(m, id, tiles)) {
      const k = RELIEF[id] ?? 0.7;
      m.normalScale.set(k, k);
      cache.set(key, m);
      return m;
    }
  }

  const d = detailFor(rough, metal, detail);
  if (d && !rest.map) {
    m.normalMap = d.normalMap;
    m.roughnessMap = d.roughnessMap;
    // Metal carries the strongest relief: its specular is what actually shows
    // the grain, whereas matte paint only needs a hint of tooth.
    const k = detail === 'wall' ? 1.3 : metal > 0.4 ? 0.8 : 0.9;
    m.normalScale.set(k, k);
  }
  cache.set(key, m);
  return m;
}

/** Unlit glowing material for indicators, decals and light panels. */
export function glow(color, opacity = 1) {
  const key = `glow|${color}|${opacity}`;
  if (cache.has(key)) return cache.get(key);
  const m = new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    toneMapped: false,
  });
  cache.set(key, m);
  return m;
}

export const M = {
  get metal() {
    return mat(PALETTE.metal, 0.42, 0.85);
  },
  get metalDark() {
    return mat(PALETTE.metalDark, 0.55, 0.75);
  },
  get olive() {
    return mat(PALETTE.olive, 0.85, 0.05);
  },
  get oliveDark() {
    return mat(PALETTE.oliveDark, 0.88, 0.04);
  },
  get rubber() {
    return mat(PALETTE.rubber, 0.95, 0.0, { detail: 'rubber' });
  },
  get tan() {
    return mat(PALETTE.tan, 0.85, 0.02);
  },
  get white() {
    return mat(PALETTE.white, 0.6, 0.05);
  },
  get red() {
    return mat(PALETTE.red, 0.6, 0.05);
  },
  get wall() {
    return mat(PALETTE.wall, 0.9, 0.05);
  },
  get truss() {
    return mat(PALETTE.truss, 0.7, 0.6);
  },
};

/* ---------------------------------------------------------------- */
/* canvas-texture label                                              */
/* ---------------------------------------------------------------- */

const labelCache = new Map();

/**
 * Flat text plane. Used for every sign, bin label and floor decal in the hall.
 * @returns {THREE.Mesh}
 */
export function makeLabel(text, opts = {}) {
  const {
    width = 1,
    height = 0.25,
    color = '#dfe7ef',
    bg = null,
    font = 700,
    align = 'center',
    px = 320,
    sub = null,
    subColor = '#8b9aab',
    accent = null,
  } = opts;

  const key = JSON.stringify([text, opts]);
  let tex = labelCache.get(key);
  if (!tex) {
    const cv = document.createElement('canvas');
    const ar = width / height;
    cv.width = Math.round(px * ar);
    cv.height = px;
    const g = cv.getContext('2d');
    if (bg) {
      g.fillStyle = bg;
      g.fillRect(0, 0, cv.width, cv.height);
    }
    if (accent) {
      g.fillStyle = accent;
      g.fillRect(0, 0, cv.width, Math.max(3, px * 0.035));
    }
    const cx = align === 'left' ? px * 0.12 : cv.width / 2;
    g.textAlign = align;
    g.textBaseline = 'middle';
    const maxW = cv.width * (align === 'left' ? 0.82 : 0.92);

    // Shrink to fit rather than overflow -- Korean labels vary a lot in width
    // and every sign in the hall goes through here.
    const fit = (str, size, weight, family) => {
      let s = size;
      for (let i = 0; i < 24; i++) {
        g.font = `${weight} ${s}px ${family}`;
        if (g.measureText(str).width <= maxW || s < 8) break;
        s *= 0.93;
      }
      return s;
    };

    const SANS = '"Pretendard","Noto Sans KR",system-ui,sans-serif';
    const MONO = '"SF Mono",ui-monospace,Consolas,monospace';

    const mainY = sub ? cv.height * 0.4 : cv.height * 0.52;
    fit(text, sub ? px * 0.34 : px * 0.46, font, SANS);
    g.fillStyle = color;
    g.fillText(text, cx, mainY);

    if (sub) {
      fit(sub, px * 0.17, 500, MONO);
      g.fillStyle = subColor;
      g.fillText(sub, cx, cv.height * 0.74);
    }
    tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    labelCache.set(key, tex);
  }

  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({
      map: tex,
      transparent: !bg,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  m.userData.isLabel = true;
  return m;
}

/** Repaint an existing label mesh in place (used by live status boards). */
export function setLabelText(mesh, text, opts = {}) {
  const fresh = makeLabel(text, { ...mesh.userData.labelOpts, ...opts });
  mesh.material.map = fresh.material.map;
  mesh.material.needsUpdate = true;
  fresh.geometry.dispose();
}
