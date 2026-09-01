#!/usr/bin/env node
/**
 * Pack the downloaded props into single optimised .glb files.
 *
 * Poly Haven ships each model as a .gltf plus a .bin plus three 1k JPEGs in a
 * folder -- five HTTP requests and ~2.5 MB per prop. Baked here into one .glb
 * with WebP textures and meshopt geometry, a prop is one request and a few
 * hundred KB, and the manifest is rewritten to point at it.
 *
 * Geometry is only lightly simplified: these are hand-held objects the operator
 * inspects at 30 cm, so silhouette matters far more than it does for the
 * building. Textures are the real win.
 *
 *   npm run bake:props
 */

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, join, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { readFile, writeFile, stat, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const DIR = 'public/models';        // baked output, served to the app
const SRC = 'assets-src/models';    // the downloaded Poly Haven folders
const MF = path.join(DIR, 'manifest.json');
const TEX_SIZE = 512; // props are seen at arm's length, not filling the screen
// Most props hold their shape at a quarter of their triangles. Foliage does
// not -- a leaf is already two triangles -- so the plant is cut on volume
// instead, and it is dressing at the end of an aisle, not something you inspect.
const RATIO = { plant: 0.06 };
const DEFAULT_RATIO = 0.25;
const REPORT_TRIS = true;

const manifest = JSON.parse(await readFile(MF, 'utf8'));
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

const dirSize = async (dir) => {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await dirSize(p) : (await stat(p)).size;
  }
  return total;
};

const out = {};
let beforeTotal = 0;
let afterTotal = 0;

for (const [id, rel] of Object.entries(manifest)) {
  if (rel.endsWith('.glb')) {
    out[id] = rel;
    continue; // already baked
  }
  const srcPath = path.join(SRC, rel);
  const folder = path.dirname(srcPath);
  const dstRel = `${path.basename(folder)}.glb`;
  const dstPath = path.join(DIR, dstRel);

  try {
    const before = await dirSize(folder);
    // Texture compression runs in its own process: see compress-textures.mjs.
    const tmp = path.join(SRC, `.${path.basename(folder)}.tex.glb`);
    execFileSync(
      process.execPath,
      ['tools/compress-textures.mjs', srcPath, tmp, '--size', String(TEX_SIZE), '--quality', '86'],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );

    const doc = await io.read(tmp);
    await doc.transform(
      dedup(),
      join({ keepNamed: true }),
      weld(),
      // These are seen from 0.3-2 m, so silhouette matters -- but a library
      // model carries film-grade density. `error` keeps the shape honest while
      // the ratio takes the redundancy out.
      simplify({ simplifier: MeshoptSimplifier, ratio: RATIO[id] ?? DEFAULT_RATIO, error: 0.006 }),
      prune({ keepAttributes: false, keepLeaves: false }),
    );
    doc.createExtension(EXTMeshoptCompression)
      .setRequired(true)
      .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
    await io.write(dstPath, doc);

    let tris = 0;
    for (const m of doc.getRoot().listMeshes()) {
      for (const pr of m.listPrimitives()) {
        const idx = pr.getIndices();
        tris += idx ? idx.getCount() / 3 : pr.getAttribute('POSITION').getCount() / 3;
      }
    }
    const after = (await stat(dstPath)).size;
    beforeTotal += before;
    afterTotal += after;
    out[id] = dstRel;
    const kb = (b) => (b / 1024).toFixed(0) + ' KB';
    console.log(`  ${id.padEnd(18)} ${kb(before).padStart(9)} -> ${kb(after).padStart(9)}  ${String(Math.round(tris)).padStart(7)} tris`);
    await import('node:fs/promises').then((fs) => fs.unlink(tmp).catch(() => {}));
  } catch (e) {
    console.warn(`  ! ${id}: ${e.message}`);
    out[id] = rel; // keep the unbaked path so the prop still loads
  }
}

await writeFile(MF, JSON.stringify(out, null, 2) + '\n');
const mb = (b) => (b / 1048576).toFixed(1);
console.log(`\nprops: ${mb(beforeTotal)} MB -> ${mb(afterTotal)} MB`);
