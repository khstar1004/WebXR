#!/usr/bin/env node
/**
 * Bake the 양평 훈련장 digital twin into the runtime package this app loads.
 *
 *   node tools/bake-terrain.mjs [--src <ufs-physical-ai-operations-repo>] [--out public/site/yangpyeong]
 *
 * The twin lives in a sibling repository as the `mapled-*` set: a 513²
 * heightfield sampled off the artist's unsimplified OBJ, a 4096² graded
 * orthophoto fitted to it, ~1 800 planted trees and rocks, the authored camp,
 * motor pool, range and relay installations, and the patrol polyline. That
 * repository is a Next.js console and its files are shaped for it (JSON
 * floats, map-percent coordinates, absolute `/assets/...` URLs). This turns
 * them into what a WebXR scene wants, and nothing else:
 *
 *   terrain.json    metadata, bounds, orthophoto UV fit, props, installations,
 *                   scatter (in world metres, not map percent), routes
 *   heights.bin     Int16 centimetres, row-major (z rows, x columns), 513²
 *   surfaces.bin    one bit per cell: 1 = road surface
 *   ortho.webp      the graded orthophoto, copied verbatim
 *   models/*.glb    the Kenney (CC0) vegetation and site-works models used
 *
 * 2.1 MB of JSON heights becomes 526 kB of Int16; the road mask goes from
 * 263 k JSON numbers to 33 kB of bits. Nothing is resampled: the sampler in
 * `src/world/Heightfield.js` reads the same 513² the console reads, so a
 * ground height here and a ground height there agree to the centimetre.
 *
 * Three site-works models the twin references are *not* copied: the K9, the
 * KM900 and the target-mannequin cluster carry unrecorded provenance in the
 * source repository. The motor pool gets Kenney vehicle shelters instead and
 * the range targets are built procedurally at runtime.
 */

import { mkdir, readFile, writeFile, copyFile, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const SRC = resolve(arg('--src', 'C:/Users/USER/Desktop/ufs-physical-ai-operations-repo'));
const OUT = resolve(ROOT, arg('--out', 'public/site/yangpyeong'));
const exists = (p) => access(p).then(() => true, () => false);

/** Which runtime model stands in for each authored installation, by id prefix. */
const INSTALLATION_MODEL = [
  ['CAMP-TENT-0', 'tentLong'],
  ['CAMP-TENT-1', 'tentClosedLong'],
  ['CAMP-GARAGE', 'pitsGarage'],
  ['MOTORPOOL', 'shelter_militaryA'],
  ['RANGE-TARGET', null], // procedural target boards
  ['RELAY', 'radarEquipment'],
];

/** Every GLB the runtime package ships, id -> path inside the twin repo. */
const MODELS = {
  // vegetation (Kenney Nature Kit, CC0) and the owner-supplied broadleaf trees
  tree_leafyA: 'public/assets/3d-bundles/vegetation/models/tree_leafyA.glb',
  tree_leafyA_far: 'public/assets/3d-bundles/vegetation/models/tree_leafyA_far.glb',
  tree_leafyB: 'public/assets/3d-bundles/vegetation/models/tree_leafyB.glb',
  tree_leafyB_far: 'public/assets/3d-bundles/vegetation/models/tree_leafyB_far.glb',
  tree_leafyC: 'public/assets/3d-bundles/vegetation/models/tree_leafyC.glb',
  tree_leafyC_far: 'public/assets/3d-bundles/vegetation/models/tree_leafyC_far.glb',
  tree_canopyBroad: 'public/assets/3d-bundles/vegetation/models/tree_canopyBroad.glb',
  tree_canopyBroad_far: 'public/assets/3d-bundles/vegetation/models/tree_canopyBroad_far.glb',
  plant_bushDetailed: 'public/assets/3d-bundles/vegetation/models/plant_bushDetailed.glb',
  plant_bushLargeTriangle: 'public/assets/3d-bundles/vegetation/models/plant_bushLargeTriangle.glb',
  grass_leafsLarge: 'public/assets/3d-bundles/vegetation/models/grass_leafsLarge.glb',
  stump_roundDetailed: 'public/assets/3d-bundles/vegetation/models/stump_roundDetailed.glb',
  log: 'public/assets/3d-bundles/vegetation/models/log.glb',
  rock_largeC: 'public/assets/3d-bundles/vegetation/models/rock_largeC.glb',
  rock_smallD: 'public/assets/3d-bundles/vegetation/models/rock_smallD.glb',
  rock_tallE: 'public/assets/3d-bundles/vegetation/models/rock_tallE.glb',
  // site works (Kenney Racing Kit + Survival Kit, CC0)
  tentLong: 'public/assets/3d-bundles/siteworks/models/tentLong.glb',
  tentClosedLong: 'public/assets/3d-bundles/siteworks/models/tentClosedLong.glb',
  pitsGarage: 'public/assets/3d-bundles/siteworks/models/pitsGarage.glb',
  shelter_militaryA: 'public/assets/3d-bundles/siteworks/models/shelter_militaryA.glb',
  radarEquipment: 'public/assets/3d-bundles/siteworks/models/radarEquipment.glb',
  tent_militaryA: 'public/assets/3d-bundles/siteworks/models/tent_militaryA.glb',
  container_isoA: 'public/assets/3d-bundles/siteworks/models/container_isoA.glb',
  barrier_jerseyA: 'public/assets/3d-bundles/siteworks/models/barrier_jerseyA.glb',
  barrel: 'public/assets/3d-bundles/siteworks/models/barrel.glb',
  'box-large': 'public/assets/3d-bundles/siteworks/models/box-large.glb',
  flagRed: 'public/assets/3d-bundles/siteworks/models/flagRed.glb',
  signpost: 'public/assets/3d-bundles/siteworks/models/signpost.glb',
  pylon: 'public/assets/3d-bundles/siteworks/models/pylon.glb',
  fenceStraight: 'public/assets/3d-bundles/siteworks/models/fenceStraight.glb',
  lightPostLarge: 'public/assets/3d-bundles/siteworks/models/lightPostLarge.glb',
  overhead: 'public/assets/3d-bundles/siteworks/models/overhead.glb',
  barrierWall: 'public/assets/3d-bundles/siteworks/models/barrierWall.glb',
  barrierRed: 'public/assets/3d-bundles/siteworks/models/barrierRed.glb',
  barrierWhite: 'public/assets/3d-bundles/siteworks/models/barrierWhite.glb',
  'fence-fortified': 'public/assets/3d-bundles/siteworks/models/fence-fortified.glb',
  'structure-metal-wall': 'public/assets/3d-bundles/siteworks/models/structure-metal-wall.glb',
};

/** Photographic detail maps (Poly Haven, CC0) the twin prepared for close range. */
const TEXTURES = {
  'detail-albedo.webp': 'public/textures/yangpyeong/forest-albedo.webp',
  'detail-normal.webp': 'public/textures/yangpyeong/forest-normal.webp',
  'detail-arm.webp': 'public/textures/yangpyeong/forest-arm.webp',
  'track-albedo.webp': 'public/textures/yangpyeong/track-albedo.webp',
};

const r3 = (n) => Math.round(n * 1000) / 1000;

async function main() {
  const hfPath = join(SRC, 'public/mapled-heightfield.json');
  if (!(await exists(hfPath))) {
    console.error(`no heightfield at ${hfPath}\n  pass --src <path to ufs-physical-ai-operations-repo>`);
    process.exit(2);
  }
  await mkdir(join(OUT, 'models'), { recursive: true });

  const hf = JSON.parse(await readFile(hfPath, 'utf8'));
  const pl = JSON.parse(await readFile(join(SRC, 'public/mapled-placements.json'), 'utf8'));
  const rt = JSON.parse(await readFile(join(SRC, 'public/mapled-routes.json'), 'utf8'));
  const g = hf.gridSize;
  const b = hf.bounds;
  const W = b.maxX - b.minX;
  const D = b.maxZ - b.minZ;
  const pct = (left, top) => [b.minX + (left / 100) * W, b.minZ + (top / 100) * D];

  /* ---- heights: Int16 centimetres ------------------------------------- */
  const heights = new Int16Array(g * g);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < g * g; i++) {
    const h = hf.heights[i];
    heights[i] = Math.round(h * 100);
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  await writeFile(join(OUT, 'heights.bin'), Buffer.from(heights.buffer));

  /* ---- surfaces: one bit per cell -------------------------------------- */
  const bits = new Uint8Array(Math.ceil((g * g) / 8));
  let road = 0;
  for (let i = 0; i < g * g; i++) {
    if (hf.surfaces[i] === 1) {
      bits[i >> 3] |= 1 << (i & 7);
      road++;
    }
  }
  await writeFile(join(OUT, 'surfaces.bin'), Buffer.from(bits.buffer));

  /* ---- orthophoto ---------------------------------------------------------- */
  await copyFile(join(SRC, 'public/mapled-ortho.webp'), join(OUT, 'ortho.webp'));

  /* ---- scatter: map percent -> world metres ---------------------------- */
  // Two instance tables share one model list: `instances` is the planted
  // woodland, `installations` the site works (tents, barriers, flags, fences
  // -- and the three vehicles we do not ship, which are simply dropped).
  const models = pl.scatter.models.map((m) => ({ id: m.id, kind: m.kind }));
  const convert = (list) => {
    const out = [];
    let dropped = 0;
    for (const [mi, left, top, h, yaw] of list) {
      const m = pl.scatter.models[mi];
      if (!m || !MODELS[m.id]) {
        dropped++;
        continue;
      }
      const [x, z] = pct(left, top);
      out.push([mi, r3(x), r3(z), r3(h), r3(yaw)]);
    }
    return { out, dropped };
  };
  const planted = convert(pl.scatter.instances);
  const works = convert(pl.scatter.installations);

  /* ---- props ------------------------------------------------------------------ */
  const rocks = pl.props
    .filter((p) => p.kind === 'rock')
    .map((p) => ({ x: r3(p.position.x), z: r3(p.position.z), r: r3(p.radiusMeters), h: r3(p.heightMeters) }));
  // The authored footprints: what the walk mask has to keep the operator out
  // of. The picture of each comes from the `installations` instances above;
  // this table only says where the ground is taken.
  const footprints = pl.props
    .filter((p) => p.kind === 'installation')
    .map((p) => {
      const model = (INSTALLATION_MODEL.find(([prefix]) => p.id.startsWith(prefix)) || [null, null])[1];
      const work = pl.siteWorks.find((w) => w.role && p.id.toLowerCase().startsWith(w.role.replace('-', '').slice(0, 4)));
      return {
        id: p.id,
        model,
        x: r3(p.position.x),
        z: r3(p.position.z),
        yaw: r3(work?.yaw ?? 0),
        w: p.footprint.width,
        d: p.footprint.depth,
        h: p.heightMeters,
      };
    });
  const marker = pl.props.find((p) => p.kind === 'marker');
  // The artist's own tree objects. The twin marks every one an obstacle; about
  // half stand where the scatter has no tree, so without them WebXR walks
  // through trees the console routes round. `r` is the authored footprint
  // (crown-wide, from the bark mesh bounds), kept for reference; the site
  // blocks a trunk-sized disc and draws a scatter model in the gaps.
  const trunks = pl.props
    .filter((p) => p.kind === 'tree-trunk')
    .map((p) => ({ id: p.id, x: r3(p.position.x), z: r3(p.position.z), r: r3(p.radiusMeters), h: r3(p.heightMeters) }));

  /* ---- routes ---------------------------------------------------------------- */
  const routes = rt.routes.map((r) => ({
    id: r.id,
    kind: r.kind,
    lengthMeters: r.lengthMeters,
    // Every point, with the twin's own elevation of it: [x, z, elevation].
    // A route with its heights is a grade profile the console plans with.
    format: ['x', 'z', 'elevation'],
    points: r.points.map((p) => {
      const [x, z] = pct(p.left, p.top);
      return [r3(x), r3(z), r3(p.elevation ?? p.groundY)];
    }),
  }));

  /* ---- models ------------------------------------------------------------------ */
  const shipped = {};
  for (const [id, rel] of Object.entries(MODELS)) {
    const from = join(SRC, rel);
    if (!(await exists(from))) {
      console.warn(`  skip  ${id}: ${rel} not in the twin repo`);
      continue;
    }
    await copyFile(from, join(OUT, 'models', `${id}.glb`));
    shipped[id] = `models/${id}.glb`;
  }

  const textures = {};
  for (const [name, rel] of Object.entries(TEXTURES)) {
    const from = join(SRC, rel);
    if (!(await exists(from))) continue;
    await copyFile(from, join(OUT, name));
    textures[name.replace(/\.webp$/, '')] = name;
  }

  const out = {
    id: 'yangpyeong',
    formatVersion: 1,
    source: 'ufs-physical-ai-operations-repo public/mapled-* (Blender OBJ export, NGII orthophoto)',
    units: 'meters',
    up: 'Y',
    grid: g,
    bounds: { minX: r3(b.minX), maxX: r3(b.maxX), minZ: r3(b.minZ), maxZ: r3(b.maxZ), minY: r3(lo), maxY: r3(hi) },
    heights: { file: 'heights.bin', encoding: 'int16-cm', order: 'row-major z, x' },
    surfaces: { file: 'surfaces.bin', encoding: 'bits', codes: { terrain: 0, road: 1 }, roadCells: road },
    ortho: { file: 'ortho.webp', projection: 'planar-xz', u: hf.ortho.u, v: hf.ortho.v },
    models: shipped,
    textures,
    scatter: {
      models,
      format: ['model', 'x', 'z', 'heightMeters', 'yaw'],
      rows: planted.out,
      installations: works.out,
    },
    props: {
      rocks,
      footprints,
      trunks,
      marker: marker ? { x: r3(marker.position.x), z: r3(marker.position.z), r: r3(marker.radiusMeters), h: r3(marker.heightMeters) } : null,
    },
    siteWorks: pl.siteWorks.map((w) => ({ ...w, x: r3(w.x), z: r3(w.z), yaw: w.yaw === undefined ? undefined : r3(w.yaw) })),
    routes,
  };
  await writeFile(join(OUT, 'terrain.json'), JSON.stringify(out));

  console.log(
    `terrain ${g}x${g} · ${W.toFixed(0)} x ${D.toFixed(0)} m · heights ${lo.toFixed(1)}..${hi.toFixed(1)} m · ${road} road cells\n` +
      `scatter ${planted.out.length} plants (${planted.dropped} dropped) · ${works.out.length} site works (${works.dropped} dropped) · ` +
      `${rocks.length} rocks · ${trunks.length} trunks · ${footprints.length} footprints · ${routes.length} route(s), ${routes.reduce((n, r) => n + r.points.length, 0)} route points\n` +
      `${Object.keys(shipped).length} models -> ${OUT}`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
