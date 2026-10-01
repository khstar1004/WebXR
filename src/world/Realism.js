import * as THREE from 'three';
import { reapplyTriplanar } from './pbr.js';

/**
 * The pass that stops the hall reading as computer graphics.
 *
 * Nothing here adds a single new prop. What makes a WebGL scene look
 * synthetic is rarely the models -- it is four things that are all cheap to
 * fix and are all missing by default:
 *
 *   1. **Light with no shape.** A procedural room probe surrounds everything
 *      with the same flat white. Real light arrives from a few bright places,
 *      unevenly, with colour. A captured HDRI fixes every material at once.
 *   2. **Edges of zero width.** `BoxGeometry` has infinitely sharp corners,
 *      which nothing manufactured has. A 2 mm chamfer catches a highlight and
 *      the object stops being a diagram of a box.
 *   3. **Nothing touching anything.** Shadow maps miss the small contact
 *      darkening under an object, and without it every prop hovers.
 *   4. **Perfect repetition.** Eight identical stools with identical roughness
 *      is a spreadsheet, not a room. Real ones differ.
 *
 * Everything is applied after the world is built, by walking it -- so no prop
 * builder has to know this exists, and turning it off (`?real=0`) puts the
 * scene back exactly as it was.
 */

/* ================================================================== */
/* 1. environment                                                      */
/* ================================================================== */

/**
 * Light the scene from a captured place.
 *
 * The probe is pre-filtered once into a small mip chain, so the per-frame cost
 * is identical to the procedural probe it replaces -- this is purely a
 * question of which pixels the roughness lobes read from.
 *
 * @param {import('../core/Engine.js').Engine} engine
 * @param {string} url  .hdr in public/hdri
 * @param {number} intensity
 */
export async function loadEnvironment(engine, url, intensity = 0.5, { background = false, backgroundIntensity = 1, rotation = Math.PI * 0.35 } = {}) {
  const { RGBELoader } = await import('three/addons/loaders/RGBELoader.js');
  const hdr = await new RGBELoader().loadAsync(url);
  hdr.mapping = THREE.EquirectangularReflectionMapping;

  const pmrem = new THREE.PMREMGenerator(engine.renderer);
  pmrem.compileEquirectangularShader();
  const env = pmrem.fromEquirectangular(hdr);
  pmrem.dispose();

  engine.scene.environment = env.texture;
  engine.scene.environmentIntensity = intensity;
  // A captured probe carries the room's own orientation; turning it puts the
  // brightest part of the ceiling where this hall's key light actually is.
  if (engine.scene.environmentRotation) engine.scene.environmentRotation.y = rotation;
  if (background) {
    // Outdoors the same capture is the sky itself: clouds, a sun, a horizon
    // the gradient dome could only gesture at. Kept through XR sessions by
    // the engine, which otherwise clears the background on entry.
    engine.scene.background = hdr;
    engine.scene.backgroundIntensity = backgroundIntensity;
    if (engine.scene.backgroundRotation) engine.scene.backgroundRotation.y = rotation;
    engine.skyBackground = hdr;
  } else {
    hdr.dispose();
  }
  return env.texture;
}

/* ================================================================== */
/* 2. chamfers                                                         */
/* ================================================================== */

/**
 * Replace sharp box corners with a small chamfer.
 *
 * Only untextured boxes are touched. `RoundedBoxGeometry` lays its UVs out
 * differently from `BoxGeometry`, so anything carrying a map keeps the
 * geometry it was authored against -- and those are the props that already
 * look manufactured anyway. The radius is capped at a fraction of the
 * smallest side, so a 4 cm bolt head does not turn into a pill.
 *
 * @returns {number} meshes chamfered
 */
export async function chamferEdges(root, { radius = 0.008, maxFrac = 0.16, limit = 3000 } = {}) {
  const { RoundedBoxGeometry } = await import('three/addons/geometries/RoundedBoxGeometry.js');
  const cache = new Map();
  let n = 0;

  root.traverse((o) => {
    if (n >= limit) return;
    if (!o.isMesh || o.userData.noChamfer || !o.visible) return;
    const g = o.geometry;
    if (!g || g.type !== 'BoxGeometry') return;
    const p = g.parameters;
    if (!p) return;
    // `RoundedBoxGeometry` *extends* BoxGeometry and reports the parameters of
    // the unit cube it was built from, so running this twice over the same
    // scene would resize every prop to 1 m. Both guards catch that: our own
    // mark, and the subdivision a plain authored box never has.
    if (g.userData.chamfered) return;
    if ((p.widthSegments ?? 1) !== 1 || (p.heightSegments ?? 1) !== 1) return;
    // A mesh that samples a texture through UVs has UVs worth keeping. A
    // triplanar surface (`userData.tp`) never reads them, so it is free to go.
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.some((m) => m && !m.userData?.tp && (m.map || m.normalMap || m.roughnessMap || m.aoMap))) return;
    // Multi-material boxes rely on the six-group layout a rounded box loses.
    if (mats.length > 1) return;

    // `box()` sizes a shared unit cube through the mesh scale, so the real
    // dimensions are the parameters times that scale -- and the chamfer has to
    // be cut at real size and the scale folded away, or an 8 mm radius on the
    // unit cube becomes 16 mm along a bench and a hair along its thickness.
    const s = o.scale;
    const w = (p.width ?? 1) * s.x;
    const h = (p.height ?? 1) * s.y;
    const d = (p.depth ?? 1) * s.z;
    const r = Math.min(radius, Math.min(w, h, d) * maxFrac);
    if (r < 0.0015) return; // below a pixel at arm's length; not worth the tris

    const key = `${w.toFixed(4)}|${h.toFixed(4)}|${d.toFixed(4)}|${r.toFixed(4)}`;
    let geo = cache.get(key);
    if (!geo) {
      // One segment is a chamfer rather than a fillet, which is both what a
      // machined edge looks like and a fifth of the triangles.
      geo = new RoundedBoxGeometry(w, h, d, 1, r);
      geo.userData.chamfered = true;
      cache.set(key, geo);
    }
    o.geometry = geo;
    o.scale.set(1, 1, 1);
    n++;
  });
  return n;
}

/* ================================================================== */
/* 3. contact shadows                                                  */
/* ================================================================== */

const shadowTexture = (() => {
  let tex = null;
  return () => {
    if (tex) return tex;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d');
    // Not a linear falloff: contact darkening is tight under the object and
    // washes out fast, which is what makes it read as contact rather than fog.
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, 'rgba(0,0,0,0.85)');
    grad.addColorStop(0.35, 'rgba(0,0,0,0.42)');
    grad.addColorStop(0.72, 'rgba(0,0,0,0.10)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
})();

/**
 * Per-instance opacity, which `InstancedMesh` does not offer -- `instanceColor`
 * multiplies RGB only, and a black shadow multiplied by anything is still
 * black. One attribute and two string splices; if a chunk name ever moves,
 * `replace` returns the shader untouched and the shadows simply stop fading
 * rather than failing to compile.
 */
function patchInstanceAlpha(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'attribute float aAlpha;\nvarying float vAlpha;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvAlpha = aAlpha;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'varying float vAlpha;\nvoid main() {')
      .replace(
        '#include <dithering_fragment>',
        '#include <dithering_fragment>\n\tgl_FragColor.a *= vAlpha;',
      );
  };
  material.customProgramCacheKey = () => 'instanceAlpha';
}

/**
 * A soft darkening where an object meets the surface it rests on.
 *
 * The shadow map already handles the cast shadow; what it cannot resolve at
 * this scale is the ambient occlusion in the last centimetre of contact, and
 * that is exactly the cue the eye uses to decide whether something is sitting
 * on the floor or floating above it. One instanced quad per object.
 */
export class ContactShadows {
  /** @param {THREE.Object3D} scene */
  constructor(scene, cap = 160) {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: shadowTexture(),
      color: 0x000000,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      toneMapped: false,
    });
    patchInstanceAlpha(mat);
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    geo.setAttribute(
      'aAlpha',
      new THREE.InstancedBufferAttribute(new Float32Array(cap).fill(1), 1),
    );
    this.alpha = geo.getAttribute('aAlpha');
    this.mesh.name = 'contactShadows';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.count = 0;
    scene.add(this.mesh);

    this.cap = cap;
    /** @type {{object:THREE.Object3D, w:number, d:number, y:number}[]} */
    this.entries = [];
    this._m = new THREE.Matrix4();
    this._p = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3();
    this._box = new THREE.Box3();
  }

  /**
   * Register anything that should be grounded. The footprint is measured once
   * from the object's own bounds; only its position is read afterwards.
   */
  add(object, { spread = 1.55, minSize = 0.05 } = {}) {
    if (this.entries.length >= this.cap) return false;
    this._box.setFromObject(object);
    if (!isFinite(this._box.min.y)) return false;
    this._box.getSize(this._s);
    if (Math.max(this._s.x, this._s.z) < minSize) return false;
    this.entries.push({
      object,
      w: this._s.x * spread,
      d: this._s.z * spread,
      // how far the object's origin sits above the surface it rests on
      drop: object.getWorldPosition(this._p).y - this._box.min.y,
    });
    return true;
  }

  /**
   * @param {number} floorY the plane objects rest on when they are not held
   * @param {(x:number,z:number)=>number} [groundAt] the terrain under each object, if the floor is not flat
   */
  update(floorY = 0, groundAt = null) {
    let n = 0;
    for (const e of this.entries) {
      const o = e.object;
      if (!o.visible || o.parent === null) continue;
      o.getWorldPosition(this._p);
      const base = this._p.y - e.drop;
      const floor = groundAt ? groundAt(this._p.x, this._p.z) : floorY;
      // Fade and shrink with height, so a carried object's shadow retreats the
      // way a real one does instead of following it around like a sticker.
      const lift = Math.max(0, base - floor);
      if (lift > 1.2) continue;
      const k = 1 - Math.min(1, lift / 1.2);
      this._p.y = floor + 0.004 + n * 1e-5; // beat z-fighting between blobs
      this._s.set(e.w * (1 + lift * 0.55), 1, e.d * (1 + lift * 0.55));
      this._m.compose(this._p, _IDQ, this._s);
      this.mesh.setMatrixAt(n, this._m);
      this.alpha.setX(n, k * k);
      n++;
      if (n >= this.cap) break;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.removeFromParent();
  }
}

const _IDQ = new THREE.Quaternion();

/* ================================================================== */
/* 4. material variation + grime                                       */
/* ================================================================== */

/** Deterministic per-object jitter: the same prop looks the same every run. */
function hashPos(o) {
  const p = o.getWorldPosition(_HV);
  const x = Math.sin(p.x * 12.9898 + p.y * 78.233 + p.z * 37.719) * 43758.5453;
  return x - Math.floor(x);
}
const _HV = new THREE.Vector3();

/**
 * Break the perfect repetition, and put dirt where dirt collects.
 *
 * Two things happen per mesh. Its material is cloned and nudged -- roughness
 * up or down a little, colour a hair warmer or cooler -- so eight identical
 * stools stop being eight copies of one stool. Then the geometry gets a vertex
 * colour ramp that darkens toward its base, because grime accumulates at the
 * bottom of everything that stands in a workshop and nothing renders as new
 * forever.
 *
 * Materials are shared aggressively by the prop builders, so the clone is
 * cached per (material, bucket) pair: eight stools cost at most a handful of
 * extra materials, not eight.
 */
export function dressMaterials(root, opts = {}) {
  const {
    rough = 0.12, // +/- roughness
    tint = 0.05, // +/- lightness
    grime = 0.22, // how dark the base of an object gets
    grimeHeight = 0.28, // metres over which it fades out
    env = 0.35, // envMapIntensity spread
  } = opts;

  const cache = new Map();
  let touched = 0;

  // Grime first, materials second. A material with `vertexColors` enabled over
  // a geometry that has no colour attribute renders black -- so whether the
  // attribute exists has to be known before the variant is built, and it has
  // to be part of the cache key.
  const eligible = (g) =>
    g && !g.attributes.color && g.attributes.position && g.attributes.position.count <= 20000;

  if (grime > 0) {
    const seen = new Set();
    root.traverse((o) => {
      if (!o.isMesh || o.isSkinnedMesh || o.userData.noDress) return;
      const g = o.geometry;
      if (!g || seen.has(g.uuid) || !eligible(g)) return;
      seen.add(g.uuid);
      const pos = g.attributes.position;
      g.computeBoundingBox();
      const y0 = g.boundingBox.min.y;
      const col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const t = Math.min(1, (pos.getY(i) - y0) / grimeHeight);
        const v = 1 - grime * (1 - t) * (1 - t);
        col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    });
  }

  root.traverse((o) => {
    if (!o.isMesh || o.userData.noDress) return;
    const m = o.material;
    if (!m || Array.isArray(m) || !m.isMeshStandardMaterial) return;
    if (m.userData?.noDress) return;

    const hasColor = !!o.geometry?.attributes.color;
    // Quantised, so the cache actually hits.
    const bucket = Math.floor(hashPos(o) * 7);
    const key = `${m.uuid}|${bucket}|${hasColor ? 1 : 0}`;
    let variant = cache.get(key);
    if (!variant) {
      variant = m.clone();
      const t = bucket / 6 - 0.5; // -0.5 .. +0.5
      variant.roughness = THREE.MathUtils.clamp(variant.roughness + t * 2 * rough, 0.04, 1);
      variant.color.offsetHSL(t * 0.012, -t * 0.02, t * 2 * tint * 0.5);
      variant.envMapIntensity = 1 + t * 2 * env;
      variant.vertexColors = hasColor;
      variant.userData.dressed = true;
      // The clone carries the captured surface's maps but not its shader hook.
      reapplyTriplanar(variant);
      cache.set(key, variant);
    }
    o.material = variant;
    touched++;
  });

  return touched;
}

/* ================================================================== */
/* 5. shadow quality                                                   */
/* ================================================================== */

/**
 * Tighten every shadow-casting light onto the part of the hall that is
 * actually looked at. A 4096 map spread over a 60 m frustum resolves worse
 * than a 2048 map over 20 m, and costs four times as much to fill.
 */
export function tuneShadows(scene, { size = 2048, radius = 3.2, bias = -0.0009 } = {}) {
  let n = 0;
  scene.traverse((o) => {
    if (!o.isLight || !o.castShadow || !o.shadow) return;
    o.shadow.mapSize.set(size, size);
    o.shadow.bias = bias;
    o.shadow.normalBias = 0.02; // kills the acne that bias alone leaves on thin props
    if ('radius' in o.shadow) o.shadow.radius = radius;
    o.shadow.map?.dispose();
    o.shadow.map = null;
    n++;
  });
  return n;
}
