#!/usr/bin/env node
/**
 * Stage 1 of the site bake: re-encode textures to WebP.
 *
 * This is a separate process from the geometry stage on purpose. sharp is
 * installed twice in this tree -- once at the top level (0.34.5, working) and
 * once nested under ndarray-pixels, which @gltf-transform/functions pulls in
 * (0.35.4, whose native binding fails to dlopen here). Loading both in one
 * process makes every encode fail with "colourspace: parameter space not set".
 * Keeping the stages in separate processes means only one binding is ever
 * loaded, and this file must never import @gltf-transform/functions.
 *
 *   node tools/compress-textures.mjs <in.glb> <out.glb> [--size 1024] [--quality 88]
 */

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { createRequire } from 'node:module';
import { stat } from 'node:fs/promises';

const sharp = createRequire(import.meta.url)('sharp');

const [src, dst] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const num = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const SIZE = num('--size', 1024);
const QUALITY = num('--quality', 88);

if (!src || !dst) {
  console.error('usage: compress-textures.mjs <in.glb> <out.glb>');
  process.exit(1);
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(src);

let saved = 0;
let done = 0;
let failed = 0;
for (const tex of doc.getRoot().listTextures()) {
  const img = tex.getImage();
  if (!img) continue;
  const before = img.byteLength;
  try {
    // Resize before any colour-space call: libvips loses the interpretation on
    // these 16-bit PNGs if toColourspace() runs first, and then refuses them.
    const out = await sharp(Buffer.from(img))
      .resize(SIZE, SIZE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: QUALITY, effort: 4 })
      .toBuffer();
    tex.setImage(out).setMimeType('image/webp');
    saved += before - out.byteLength;
    done++;
  } catch (e) {
    failed++;
    console.warn(`  ! ${tex.getName()}: ${String(e.message).split(String.fromCharCode(10))[0]}`);
  }
}

await io.write(dst, doc);
const mb = (b) => (b / 1048576).toFixed(1);
console.log(
  `textures: ${done} -> webp${failed ? `, ${failed} skipped` : ''}, ` +
    `saved ${mb(saved)} MB  (${mb((await stat(src)).size)} -> ${mb((await stat(dst)).size)} MB)`,
);
