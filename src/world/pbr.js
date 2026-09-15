import * as THREE from 'three';

/**
 * Captured surfaces for procedural geometry.
 *
 * Every prop the tasks manipulate is assembled from boxes and cylinders, and
 * those carry no usable UVs: `box()` scales one unit cube, so a 2 m bench top
 * and a 4 cm bolt head both map the same 0..1 square across each face. Giving
 * them real photographed surfaces therefore cannot go through UVs at all.
 *
 * This module does it in the shader instead. A material dressed here samples
 * its colour, normal and roughness/AO maps *triplanarly* -- projected along
 * the object's own three axes and blended by the surface normal -- in the
 * mesh's local space scaled to metres. That gives every surface in the hall
 * the same texel density regardless of how it was built, keeps the texture
 * stuck to a prop when it is picked up (local space, not world space), and
 * survives the static merge, which bakes transforms into geometry with scale
 * one.
 *
 * The maps come from `tools/fetch-textures.mjs` (Poly Haven, CC0). The colour
 * maps were neutralised at bake time, so the palette colour a prop asks for is
 * still what you see; the capture contributes the chips, streaks and grain.
 *
 * Cost: three texture reads per map instead of one. The props are small on
 * screen and the number of maps per material is unchanged, so on a desktop
 * this is free; `?pbr=0` turns it off for a headset that cannot afford it.
 */

const BASE = '/textures/';

/** id -> { map, normalMap, armMap, size } once `loadSurfaces` has resolved. */
const SETS = new Map();
let ready = false;

export function surfacesReady() {
  return ready;
}

/**
 * Fetch the manifest and every map in it. Resolves even if nothing could be
 * loaded -- `mat()` then keeps its synthetic detail and the hall still builds.
 */
export async function loadSurfaces() {
  let manifest;
  try {
    const res = await fetch(BASE + 'manifest.json', { cache: 'no-cache' });
    if (!res.ok) return 0;
    manifest = await res.json();
  } catch {
    return 0;
  }
  const loader = new THREE.TextureLoader();
  const tex = async (url, srgb) => {
    const t = await loader.loadAsync(url);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  await Promise.all(
    Object.entries(manifest).map(async ([id, spec]) => {
      try {
        const dir = `${BASE}${spec.dir || id}/`;
        const [map, normalMap, armMap] = await Promise.all([
          tex(dir + 'diff.webp', true),
          tex(dir + 'nor.webp', false),
          tex(dir + 'arm.webp', false),
        ]);
        SETS.set(id, { map, normalMap, armMap, size: spec.size || 1 });
      } catch (e) {
        console.warn(`[pbr] surface "${id}" failed to load`, e);
      }
    }),
  );
  ready = SETS.size > 0;
  if (ready) console.info(`[pbr] ${SETS.size} captured surfaces: ${[...SETS.keys()].join(', ')}`);
  return SETS.size;
}

/**
 * Which surface a material gets, from its own parameters.
 *
 * Explicit `detail` wins. Otherwise: shiny things are steel, half-metallic
 * things are painted plate, very matte things are cloth, olive-hued things
 * are tank paint, everything else is enamel. The point of deciding here is
 * that the two hundred `mat()` call sites in the prop builders do not change.
 */
export function pickSurface(rough, metal, color, want) {
  if (want === false) return null;
  if (want && SETS.has(want)) return want;
  if (want === 'metal') return SETS.has('steel') ? 'steel' : null;
  if (metal >= 0.7) return 'steel';
  if (metal >= 0.4) return 'plate';
  if (rough >= 0.92) return 'fabric';
  if (color !== undefined) {
    const c = new THREE.Color(color);
    const hsl = c.getHSL({});
    // 60..170 degrees with some saturation: olive drab, tank green, khaki
    if (hsl.s > 0.08 && hsl.h > 0.16 && hsl.h < 0.47 && SETS.has('olive')) return 'olive';
  }
  return 'paint';
}

const GLSL_PARS_VERT = /* glsl */ `
varying vec3 vTpPos;
varying vec3 vTpNrm;
varying mat3 vTpNM;
`;

const GLSL_VERT = /* glsl */ `
#include <begin_vertex>
{
	vec3 tpS = vec3( length( modelMatrix[ 0 ].xyz ), length( modelMatrix[ 1 ].xyz ), length( modelMatrix[ 2 ].xyz ) );
	vec3 tpP = position;
	vTpNM = normalMatrix;
	#ifdef USE_INSTANCING
		vec3 tpSi = vec3( length( instanceMatrix[ 0 ].xyz ), length( instanceMatrix[ 1 ].xyz ), length( instanceMatrix[ 2 ].xyz ) );
		tpP = tpP * tpSi + instanceMatrix[ 3 ].xyz;
		vTpNM = normalMatrix * mat3( instanceMatrix );
	#endif
	vTpPos = tpP * tpS;
	vTpNrm = normal;
}
`;

const GLSL_PARS_FRAG = /* glsl */ `
varying vec3 vTpPos;
varying vec3 vTpNrm;
varying mat3 vTpNM;
uniform float uTpScale;
vec3 tpWeights( vec3 n ) {
	vec3 w = abs( n );
	w = w * w * w * w * w * w;
	return w / max( 1e-5, w.x + w.y + w.z );
}
vec4 tpTex( sampler2D t, vec3 p, vec3 w ) {
	return texture2D( t, p.zy ) * w.x + texture2D( t, p.xz ) * w.y + texture2D( t, p.xy ) * w.z;
}
`;

const GLSL_MAP = /* glsl */ `
vec3 tpN = normalize( vTpNrm );
vec3 tpW = tpWeights( tpN );
vec3 tpP = vTpPos * uTpScale;
#ifdef USE_MAP
	diffuseColor *= tpTex( map, tpP, tpW );
#endif
`;

const GLSL_ROUGH = /* glsl */ `
float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
	roughnessFactor *= tpTex( roughnessMap, tpP, tpW ).g;
#endif
`;

// Whiteout blend (Golus): each projection's tangent-space normal is swizzled
// into object space and the three are weighted the same way as the colour.
const GLSL_NORMAL = /* glsl */ `
#ifdef USE_NORMALMAP
{
	vec3 n = tpN * faceDirection;
	vec3 tx = texture2D( normalMap, tpP.zy ).xyz * 2.0 - 1.0;
	vec3 ty = texture2D( normalMap, tpP.xz ).xyz * 2.0 - 1.0;
	vec3 tz = texture2D( normalMap, tpP.xy ).xyz * 2.0 - 1.0;
	tx.xy *= normalScale;
	ty.xy *= normalScale;
	tz.xy *= normalScale;
	tx = vec3( tx.xy + n.zy, abs( tx.z ) * n.x );
	ty = vec3( ty.xy + n.xz, abs( ty.z ) * n.y );
	tz = vec3( tz.xy + n.xy, abs( tz.z ) * n.z );
	vec3 tpOn = normalize( tx.zyx * tpW.x + ty.xzy * tpW.y + tz.xyz * tpW.z );
	normal = normalize( vTpNM * tpOn );
}
#endif
`;

const GLSL_AO = /* glsl */ `
#ifdef USE_AOMAP
	float ambientOcclusion = ( tpTex( aoMap, tpP, tpW ).r - 1.0 ) * aoMapIntensity + 1.0;
	reflectedLight.indirectDiffuse *= ambientOcclusion;
	#if defined( USE_ENVMAP ) && defined( STANDARD )
		float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
		reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
	#endif
#endif
`;

/** Per-material shader uniforms, kept out of userData so clones stay JSON-safe. */
const uniformsOf = new WeakMap();

/**
 * Dress a MeshStandardMaterial with a captured surface.
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {string} id       surface id from the manifest
 * @param {number} [tiles]  multiplier on the capture's physical size (2 = twice as fine)
 * @returns {boolean} whether a surface was applied
 */
export function applyTriplanar(material, id, tiles = 1) {
  const set = SETS.get(id);
  if (!set || !material?.isMeshStandardMaterial) return false;

  material.map = set.map;
  material.normalMap = set.normalMap;
  material.roughnessMap = set.armMap;
  material.aoMap = set.armMap;
  // The metal channel is deliberately left off: a painted capture would zero
  // the metalness of every dark-steel frame that borrowed it for its scratches.
  material.metalnessMap = null;
  if (!material.normalScale) material.normalScale = new THREE.Vector2(1, 1);
  material.userData.tp = { id, tiles };

  const u = { uTpScale: { value: tiles / set.size } };
  uniformsOf.set(material, u);

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + GLSL_PARS_VERT)
      .replace('#include <begin_vertex>', GLSL_VERT);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLSL_PARS_FRAG)
      .replace('#include <map_fragment>', GLSL_MAP)
      .replace('#include <roughnessmap_fragment>', GLSL_ROUGH)
      .replace('#include <normal_fragment_maps>', GLSL_NORMAL)
      .replace('#include <aomap_fragment>', GLSL_AO);
  };
  material.customProgramCacheKey = () => 'triplanar';
  material.needsUpdate = true;
  return true;
}

/**
 * `Material.clone()` copies the maps and the userData but not the compile
 * hook, so a dressed material's clone would sample its maps through UVs it
 * does not have. Anything that clones one calls this on the copy.
 */
export function reapplyTriplanar(material) {
  const tp = material?.userData?.tp;
  if (!tp) return false;
  return applyTriplanar(material, tp.id, tp.tiles);
}

/** Change the tiling of an already-dressed material (e.g. a floor). */
export function setTiles(material, tiles) {
  const tp = material?.userData?.tp;
  const set = tp && SETS.get(tp.id);
  const u = uniformsOf.get(material);
  if (!set || !u) return;
  tp.tiles = tiles;
  u.uTpScale.value = tiles / set.size;
}
