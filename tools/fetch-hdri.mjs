/**
 * Fetch the CC0 environment probes the hall is lit with.
 *
 *   node tools/fetch-hdri.mjs
 *
 * A procedurally generated room probe (three's `RoomEnvironment`) gives every
 * material the same flat white surround, which is most of why a WebGL scene
 * reads as "computer graphics" rather than as a photograph of a room: real
 * light arrives from a shape, unevenly, with colour. A captured HDRI costs one
 * download and one PMREM pass at startup and fixes that in a single step.
 *
 * Poly Haven publishes everything CC0, so the files can be committed and shipped
 * with the exhibit. 1k is deliberate: the probe is only ever read through a
 * pre-filtered mip chain, and 2k doubles the download for no visible gain.
 */

import { mkdir, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'hdri');

/** Probes worth having, in the order the site would plausibly use them. */
const HDRIS = [
  {
    slug: 'empty_warehouse_01',
    file: 'warehouse_1k.hdr',
    why: 'the hall itself: a big shed with roof lights and pale walls',
    author: 'Greg Zaal',
  },
  {
    slug: 'machine_shop_02',
    file: 'workshop_1k.hdr',
    why: 'closer, warmer, more metal -- for the maintenance bays',
    author: 'Sergej Majboroda, Jarod Guest',
  },
  {
    slug: 'kloofendal_48d_partly_cloudy_puresky',
    file: 'sky_1k.hdr',
    why: 'an open sky with a low sun -- the field site at 양평 is lit by this',
    author: 'Greg Zaal',
  },
];

const url = (slug) => `https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/${slug}_1k.hdr`;

const exists = (p) => access(p).then(() => true, () => false);

async function main() {
  await mkdir(OUT, { recursive: true });
  const got = [];

  for (const h of HDRIS) {
    const dest = join(OUT, h.file);
    if (await exists(dest)) {
      console.log(`  skip  ${h.file} (already present)`);
      got.push(h);
      continue;
    }
    process.stdout.write(`  get   ${h.slug} ... `);
    const res = await fetch(url(h.slug));
    if (!res.ok) {
      console.log(`FAILED ${res.status}`);
      continue;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await writeFile(dest, buf);
    console.log(`${(buf.length / 1024 / 1024).toFixed(2)} MB -> public/hdri/${h.file}`);
    got.push(h);
  }

  // Provenance travels with the asset, the way it does for the models.
  const credits =
    '# Environment probes\n\n' +
    'All CC0 from [Poly Haven](https://polyhaven.com/hdris). No attribution is\n' +
    'required; it is recorded here because knowing where a file came from is\n' +
    'part of being able to replace it.\n\n' +
    got
      .map(
        (h) =>
          `- **${h.file}** — [${h.slug}](https://polyhaven.com/a/${h.slug}) by ${h.author}\n` +
          `  <br>${h.why}`,
      )
      .join('\n') +
    '\n';
  await writeFile(join(OUT, 'CREDITS.md'), credits);

  const manifest = Object.fromEntries(got.map((h) => [h.slug.split('_')[0], h.file]));
  await writeFile(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`\n${got.length} probe(s) in public/hdri/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

