#!/usr/bin/env node
/**
 * Stage 2 of the site bake: clear the bays, then optimise geometry.
 *
 * The source Pangyo scene is a cinematic export: 178 MB, 8.56 M triangles,
 * 602 materials, and the same 93 k-triangle mesh duplicated twenty times. It
 * only runs on a desktop because frustum culling hides most of it, and it does
 * not run on a Quest at all.
 *
 * Two things happen here, and the order matters:
 *
 *  1. Furniture standing where a bay goes is *deleted*, not hidden. Hiding is a
 *     runtime trick that only works while each desk is still its own mesh, and
 *     step 2 deliberately merges meshes -- so the clearing has to be baked in
 *     first.
 *  2. dedup, GPU instancing, material palette + join (this is what collapses
 *     the draw calls), simplify, and meshopt compression.
 *
 * Run both stages with `npm run bake:site`. This file must never import sharp:
 * see the note in tools/compress-textures.mjs.
 */

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import {
  dedup, instance, flatten, join, palette, prune, simplify, weld, getBounds,
} from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { readFile, stat } from 'node:fs/promises';

const [src, dst] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
// The 178 MB source lives outside public/ on purpose: Vite copies public/
// verbatim into dist, and shipping the unbaked scene made the build 192 MB.
const SRC = src || 'assets-src/Pangyo_cinematic.glb';
const DST = dst || 'public/site/pangyo.opt.glb';

const num = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
// Zone-joining changes what these mean. Simplify now runs on a handful of large
// merged meshes rather than hundreds of small ones, and a merged mesh hits the
// `error` bound long before it hits the ratio -- so `error` is the real control
// here. Measured on the full office:
//
//   0.20 / 0.015  1.59 M tris, 21.3 MB
//   0.15 / 0.02   1.21 M tris, 17.2 MB
//   0.12 / 0.025   982 k tris, 14.7 MB  (measured 10-14 ms standing in the open plan)
//   0.09 / 0.03    756 k tris, 12.2 MB  <- door frames and mullions still hold up
//   0.06 / 0.05    510 k tris,  9.3 MB  (5 cm of drift, visibly soft up close)
//   0.04 / 0.09    377 k tris,  7.8 MB
//
// Zone-joining is what makes the higher budget affordable: only the two or
// three zones in front of you are drawn, so the number that matters is not the
// 960 k in the file but the ~200 k on screen.
const RATIO = num('--ratio', 0.09);
const ERROR = num('--error', 0.03);

// Scene units are ~147 per metre. Bay coordinates are metres and come from
// tools/solve-bays.mjs, which is also what src/world/Site.js reads -- one
// source of truth, so the cleared footprints cannot drift from the bays.
const SCALE = 0.0072;
const BAYS = JSON.parse(await readFile('src/world/pangyo.bays.json', 'utf8'));
const HALF_W = BAYS.bay.w / 2;
const HALF_D = BAYS.bay.d / 2;

// Merging is a trade between draw calls and frustum culling, and where the
// balance sits changed when the factory moved out of one room and into the
// whole building:
//
//   join everything   12 meshes, all drawn from anywhere -- 250 k tris/frame
//                     even when facing a blank wall at the far end
//   join nothing      737 meshes, culled well but 1278 draw calls standing in
//                     the middle of the floor
//
// So: join *within a zone*. Cut the floor into ZONE-metre squares, give each
// zone its own copy of every material, and join() can then only merge meshes
// that are near each other. Each result has a zone-sized bounding box, so the
// frustum still throws away the rooms behind you.
const ZONE = num('--zone', 10);

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

console.log('reading', SRC);
const doc = await io.read(SRC);
const root = doc.getRoot();
const before = {
  bytes: (await stat(SRC)).size,
  meshes: root.listMeshes().length,
  materials: root.listMaterials().length,
};

/* ---- 1. empty the bays -------------------------------------------- */

// Furniture standing where a bay goes is *deleted*, not hidden. Hiding is a
// runtime trick that only works while each desk is still its own mesh, and the
// optimise pass below merges and re-indexes everything.
//
// Structure is never touched: a bay that ate a wall would open the building up
// in a way the occupancy solve never accounted for.
const bays = BAYS.stations.map((st) => ({
  x0: st.x - HALF_W, x1: st.x + HALF_W,
  z0: st.z - HALF_D, z1: st.z + HALF_D,
}));

let cleared = 0;
let kept = 0;
for (const scene of root.listScenes()) {
  const drop = [];
  scene.traverse((node) => {
    if (!node.getMesh()) return;
    const b = getBounds(node); // world space, scene units
    const x0 = b.min[0] * SCALE, x1 = b.max[0] * SCALE;
    const y0 = b.min[1] * SCALE, y1 = b.max[1] * SCALE;
    const z0 = b.min[2] * SCALE, z1 = b.max[2] * SCALE;
    const sx = x1 - x0, sz = z1 - z0, sy = y1 - y0;
    if (sx > 18 && sz > 12) return; // the floor slab: keep, it is the ground

    // Same test the solver uses for `structure`, so the two agree about what a
    // wall is.
    if (sy > 1.9 && Math.min(sx, sz) < 1.0 && Math.max(sx, sz) > 1.2) {
      kept++;
      return;
    }
    // Overlap, not centre: a long desk run centred outside a bay still cuts
    // straight through it.
    if (bays.some((k) => x1 > k.x0 && x0 < k.x1 && z1 > k.z0 && z0 < k.z1)) {
      drop.push(node);
      cleared++;
    }
  });
  for (const n of drop) n.dispose();
}
console.log(`bays: removed ${cleared} furniture nodes, protected ${kept} structural`);

/* ---- 2. optimise -------------------------------------------------- */

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

await doc.transform(
  dedup(),
  // The office repeats itself heavily -- the same desk twenty times over -- and
  // instancing is the one win that costs nothing in culling.
  instance({ min: 3 }),
  // palette merges the 600-odd materials into a few atlases, which is what
  // makes joining possible at all.
  palette({ min: 3 }),
);

/* ---- 3. fence the materials by zone -------------------------------- */

// join() has no spatial opinion: it merges any two primitives that share a
// material. Giving each zone its own copy of each material is what turns it
// into a local merge, with no change to how anything looks.
let zoneCount = 0;
if (ZONE > 0) {
  const clones = new Map(); // Material -> Map<zoneKey, Material>
  const zones = new Set();
  for (const scene of root.listScenes()) {
    scene.traverse((node) => {
      const mesh = node.getMesh();
      if (!mesh) return;
      const b = getBounds(node);
      const cx = ((b.min[0] + b.max[0]) / 2) * SCALE;
      const cz = ((b.min[2] + b.max[2]) / 2) * SCALE;
      const zk = `${Math.floor(cx / ZONE)},${Math.floor(cz / ZONE)}`;
      zones.add(zk);
      for (const prim of mesh.listPrimitives()) {
        const mat = prim.getMaterial();
        if (!mat) continue;
        let byZone = clones.get(mat);
        if (!byZone) clones.set(mat, (byZone = new Map([[zk, mat]])));
        let m = byZone.get(zk);
        if (!m) {
          m = mat.clone().setName(`${mat.getName() || 'mat'}_z${zk}`);
          byZone.set(zk, m);
        }
        prim.setMaterial(m);
      }
    });
  }
  zoneCount = zones.size;
  console.log(`zones: ${zoneCount} of ${ZONE} m, materials fenced per zone`);
}

await doc.transform(
  flatten(),
  join({ keepNamed: false }),
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: RATIO, error: ERROR }),
  prune({ keepAttributes: false, keepLeaves: false }),
);

doc.createExtension(EXTMeshoptCompression)
  .setRequired(true)
  .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });

await io.write(DST, doc);

let tris = 0;
let prims = 0;
for (const m of root.listMeshes()) {
  for (const p of m.listPrimitives()) {
    prims++;
    const idx = p.getIndices();
    tris += idx ? idx.getCount() / 3 : p.getAttribute('POSITION').getCount() / 3;
  }
}
const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
console.log(`
             before        after
size      ${mb(before.bytes).padStart(10)}   ${mb((await stat(DST)).size).padStart(10)}
meshes    ${String(before.meshes).padStart(10)}   ${String(root.listMeshes().length).padStart(10)}
materials ${String(before.materials).padStart(10)}   ${String(root.listMaterials().length).padStart(10)}
draw calls${''.padStart(10)}   ${String(prims).padStart(10)}
triangles ${''.padStart(10)}   ${String(Math.round(tris)).padStart(10)}

wrote ${DST}`);
