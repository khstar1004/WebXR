#!/usr/bin/env node
/**
 * Fetch the CC0 PBR surface library the procedural props are skinned with.
 *
 *   node tools/fetch-textures.mjs            # 1k source, baked to WebP
 *   node tools/fetch-textures.mjs --force    # re-download and re-bake
 *
 * Every prop the task code manipulates -- radios, batteries, racks, line
 * cards, the UGV -- is built from boxes and cylinders, and until now those
 * carried flat colour plus a synthetic noise normal. That is the loudest "this
 * is a game" signal left in the hall: real paint has drips and chips, real
 * steel has mill scale and scratches, real nylon has a twill. This script
 * downloads captured surfaces from Poly Haven and bakes each into three WebP
 * maps the triplanar material in `src/world/pbr.js` reads without UVs:
 *
 *   diff  colour, *neutralised* -- chroma pulled toward grey and the mean
 *         brightness pinned, so the palette colour a prop asks for still comes
 *         through (map * color) while the scratches, stains and weathering
 *         stay. A green tank surface tints red exactly as well as it tints
 *         olive.
 *   nor   tangent-space normal, OpenGL convention (what three.js expects)
 *   arm   AO / roughness / metal packed R/G/B (the glTF convention; three
 *         reads aoMap.r, roughnessMap.g, metalnessMap.b from the same texture)
 *
 * Output lands in public/textures/<id>/ with a manifest that records each
 * set's real-world size so the shader can tile it in metres.
 */

import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const sharp = createRequire(import.meta.url)('sharp');

const OUT = 'public/textures';
const API = 'https://api.polyhaven.com';
const FORCE = process.argv.includes('--force');

/**
 * id -> Poly Haven slug + how to bake it.
 *   size    physical metres the texture spans (from the asset's own metadata,
 *           overridden where the capture is much finer than its nominal scale)
 *   chroma  fraction of the original saturation to keep (0 = grey)
 *   mean    target mean brightness of the neutralised diffuse, 0..1
 *   px      bake resolution; hand-scale surfaces read at 40 cm and need less
 *   q       webp quality
 */
const SETS = {
  // powder-coat / enamel: the default skin of nearly every prop
  paint: { slug: 'painted_metal_shutter', size: 2.0, chroma: 0.15, mean: 0.66, px: 1024, q: 82 },
  // tank green -- kept for its chips and rust bloom, hue comes from the palette
  olive: { slug: 'green_metal_rust', size: 1.0, chroma: 0.25, mean: 0.62, px: 1024, q: 82 },
  // bare mill steel: frames, legs, wrench heads
  steel: { slug: 'metal_plate_02', size: 2.0, chroma: 0.2, mean: 0.7, px: 1024, q: 82 },
  // scratched painted plate: dark structural metal, benches, racks
  plate: { slug: 'blue_metal_plate', size: 2.5, chroma: 0.1, mean: 0.64, px: 1024, q: 82 },
  // moulded rubber: tracks, feet, grips, strain reliefs
  rubber: { slug: 'rubberized_track', size: 0.6, chroma: 0.0, mean: 0.6, px: 512, q: 80 },
  // scuffed housing plastic: radio shells, meters, cards
  plastic: { slug: 'polystyrene', size: 0.8, chroma: 0.0, mean: 0.68, px: 512, q: 80 },
  // cordura / webbing / canvas: vests, pouches, straps, litter deck
  fabric: { slug: 'denim_fabric_06', size: 0.254, chroma: 0.1, mean: 0.62, px: 512, q: 80 },
  // the hangar slab
  concrete: { slug: 'hangar_concrete_floor', size: 2.0, chroma: 0.6, mean: 0.6, px: 1024, q: 82 },
  // the hangar walls
  wall: { slug: 'corrugated_iron_02', size: 2.7, chroma: 0.3, mean: 0.62, px: 1024, q: 82 },
};

const exists = (p) => access(p).then(() => true, () => false);

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}
async function getBuf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

/** pick the 1k jpg of a map, trying the names Poly Haven has used over time */
function pick(files, ...names) {
  for (const n of names) {
    const f = files[n]?.['1k']?.jpg;
    if (f?.url) return f.url;
  }
  return null;
}

/**
 * Pull the colour toward grey and pin the mean, so `map * color` lands on the
 * palette colour instead of on the capture's own hue.
 */
async function neutralise(buf, { chroma, mean, px, q }) {
  const base = sharp(buf).resize(px, px, { fit: 'cover' }).modulate({ saturation: chroma });
  const { channels } = await base.clone().stats();
  const cur = channels.slice(0, 3).reduce((a, c) => a + c.mean, 0) / 3 / 255;
  const gain = mean / Math.max(0.05, cur);
  return base.linear(gain, 0).webp({ quality: q, effort: 5 }).toBuffer();
}

async function bake(id, spec) {
  const dir = path.join(OUT, id);
  const done = await Promise.all(['diff', 'nor', 'arm'].map((k) => exists(path.join(dir, k + '.webp'))));
  if (!FORCE && done.every(Boolean)) {
    console.log(`  skip  ${id} (${spec.slug}) already baked`);
    return true;
  }
  process.stdout.write(`  ${id.padEnd(9)} ${spec.slug} ... `);
  const [files, info] = await Promise.all([
    getJSON(`${API}/files/${spec.slug}`),
    getJSON(`${API}/info/${spec.slug}`).catch(() => ({})),
  ]);
  const diffUrl = pick(files, 'Diffuse', 'diff', 'diffuse');
  const norUrl = pick(files, 'nor_gl', 'normal_gl', 'Normal');
  let armUrl = pick(files, 'arm', 'ARM');
  if (!diffUrl || !norUrl) throw new Error('no diffuse/normal at 1k');

  await mkdir(dir, { recursive: true });
  const [diff, nor] = await Promise.all([getBuf(diffUrl), getBuf(norUrl)]);
  await writeFile(path.join(dir, 'diff.webp'), await neutralise(diff, spec));
  // A normal map is data, not colour: no resampling tricks, mild compression.
  await writeFile(
    path.join(dir, 'nor.webp'),
    await sharp(nor).resize(spec.px, spec.px, { fit: 'cover' }).webp({ quality: 90, effort: 5 }).toBuffer(),
  );

  let arm;
  if (armUrl) {
    arm = sharp(await getBuf(armUrl));
  } else {
    // Older sets ship AO and Rough separately: pack them the same way.
    const aoUrl = pick(files, 'AO', 'ao');
    const roughUrl = pick(files, 'Rough', 'rough', 'Roughness');
    if (!roughUrl) throw new Error('no roughness map');
    const rough = await sharp(await getBuf(roughUrl)).resize(spec.px, spec.px).greyscale().raw().toBuffer({ resolveWithObject: true });
    const ao = aoUrl
      ? await sharp(await getBuf(aoUrl)).resize(spec.px, spec.px).greyscale().raw().toBuffer()
      : Buffer.alloc(rough.data.length, 255);
    const n = rough.info.width * rough.info.height;
    const packed = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      packed[i * 3] = ao[i];
      packed[i * 3 + 1] = rough.data[i];
      packed[i * 3 + 2] = 0;
    }
    arm = sharp(packed, { raw: { width: rough.info.width, height: rough.info.height, channels: 3 } });
  }
  await writeFile(
    path.join(dir, 'arm.webp'),
    await arm.resize(spec.px, spec.px, { fit: 'cover' }).webp({ quality: spec.q, effort: 5 }).toBuffer(),
  );

  const authors = info.authors ? Object.keys(info.authors).join(', ') : '';
  console.log(`ok  (${authors})`);
  return { authors, name: info.name || spec.slug };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const manifest = {};
  const credits = [];
  for (const [id, spec] of Object.entries(SETS)) {
    try {
      const r = await bake(id, spec);
      manifest[id] = { dir: id, size: spec.size, slug: spec.slug };
      if (r && r.authors !== undefined) credits.push({ id, ...spec, ...r });
    } catch (e) {
      console.log(`FAILED  ${e.message}`);
    }
  }
  await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // Provenance travels with the assets, like the models and the probes.
  let existing = '';
  try {
    existing = await readFile(path.join(OUT, 'CREDITS.md'), 'utf8');
  } catch {}
  const lines = Object.entries(SETS).map(([id, s]) => {
    const c = credits.find((x) => x.id === id);
    const prev = existing.split('\n').find((l) => l.includes(`\`${id}\``));
    if (c) return `- **${c.name}** (\`${id}\`) — Poly Haven, CC0${c.authors ? ` — ${c.authors}` : ''}\n  https://polyhaven.com/a/${s.slug}`;
    return prev || `- **${s.slug}** (\`${id}\`) — Poly Haven, CC0\n  https://polyhaven.com/a/${s.slug}`;
  });
  await writeFile(
    path.join(OUT, 'CREDITS.md'),
    `# Surface credits\n\nAll surfaces below are from [Poly Haven](https://polyhaven.com/textures) and are\nreleased under CC0. Downloaded at 1k and baked to WebP by \`tools/fetch-textures.mjs\`;\nthe colour maps are neutralised (see the script) so the palette tints them.\n\n${lines.join('\n')}\n`,
  );
  console.log(`\n${Object.keys(manifest).length} surface set(s) in ${OUT}/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
