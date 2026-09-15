#!/usr/bin/env node
/**
 * Fetch photogrammetry-grade props from Poly Haven into public/models/.
 *
 * Everything on Poly Haven is CC0, so these can ship in an exhibition build
 * with no attribution obligation (attribution is still recorded in
 * public/models/CREDITS.md because it is the decent thing to do).
 *
 * Each asset arrives as a .gltf plus a .bin and its textures, so it is written
 * into its own folder and the manifest points at the .gltf inside it. Props not
 * listed here keep their procedural version -- the app never depends on a
 * download having happened.
 *
 *   node tools/fetch-assets.mjs            # default 1k textures
 *   node tools/fetch-assets.mjs --res 2k
 */

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

// Downloads land outside public/ on purpose: Vite copies public/ verbatim into
// dist, and thirteen unbaked Poly Haven folders made the build 33 MB heavier
// than the baked .glb files the app actually loads. Only the manifest and the
// baked output live under public/.
const OUT = 'assets-src/models';
const PUB = 'public/models';
const API = 'https://api.polyhaven.com';

/** polyhaven id -> the prop id in src/world/props.js it replaces */
const ASSETS = [
  // hand tools and containers the tasks manipulate
  { ph: 'adjustable_wrench', as: 'wrench' },
  { ph: 'old_military_crate', as: 'crate' },
  { ph: 'medical_box', as: 'medCase' },
  { ph: 'tool_cart', as: 'toolCart' },
  { ph: 'ammo_box', as: 'ammoBox' },
  { ph: 'metal_toolbox', as: 'toolbox' },
  { ph: 'plastic_crate_01', as: 'plasticCrate' },
  // the booth itself: every bay is built from these
  { ph: 'metal_office_desk', as: 'workbench' },
  { ph: 'steel_frame_shelves_01', as: 'shelfUnit' },
  { ph: 'metal_stool_01', as: 'stool' },
  { ph: 'desk_lamp_arm_01', as: 'deskLamp' },
  // room dressing
  { ph: 'korean_fire_extinguisher_01', as: 'fireExtinguisher' },
  { ph: 'potted_plant_01', as: 'plant' },

  // ---- shells the hybrid builders in props.js dress with their own
  //      interactive parts (bay, knob, bolts, display ...) ----------------
  { ph: 'vintage_radio_transceiver', as: 'radioShell' },
  { ph: 'portable_generator', as: 'gensetShell' },
  { ph: 'retro_multimeter', as: 'meterShell' },
  { ph: 'circuit_board', as: 'cardBoard' },
  { ph: 'security_camera_02', as: 'sensorHead' },
  // issued kit the inspection / loadout bays sort
  { ph: 'signal_flashlight', as: 'gear_flashlight' },
  { ph: 'seadogs_compass', as: 'gear_compass' },
  { ph: 'plastic_thermos', as: 'gear_canteen' },
  { ph: 'binoculars', as: 'gear_binoculars' },
  { ph: 'old_gas_mask', as: 'gear_gasmask' },
  // ---- bay dressing: what actually stands around a maintenance station --
  { ph: 'metal_jerrycan_green', as: 'jerrycan' },
  { ph: 'plastic_jerrycan', as: 'jerrycanPlastic' },
  { ph: 'propane_tank', as: 'propaneTank' },
  { ph: 'cardboard_box_01', as: 'cardboardBox' },
  { ph: 'hand_truck', as: 'handTruck' },
  { ph: 'ladder_sectioned_01', as: 'ladder' },
  { ph: 'metal_tool_chest', as: 'toolChest' },
  { ph: 'wooden_military_crate', as: 'woodCrate' },
  { ph: 'cement_bag', as: 'sandbag' },
  { ph: 'vintage_crutches_01', as: 'crutches' },
  { ph: 'wheelchair_01', as: 'wheelchair' },
  { ph: 'clipboard', as: 'clipboard' },
  { ph: 'garden_gloves_01', as: 'gloves' },
  { ph: 'rubber_boots', as: 'boots' },
  { ph: 'caged_hanging_light', as: 'cagedLight' },
  { ph: 'old_tyre', as: 'tyre' },
  { ph: 'pliers', as: 'pliers' },
  { ph: 'combination_wrench', as: 'spanner' },
  { ph: 'power_box_01', as: 'powerBox' },
  { ph: 'oil_tin', as: 'oilTin' },
  { ph: 'lubricant_spray', as: 'spray' },
  { ph: 'industrial_pastic_container', as: 'plasticTub' },
  { ph: 'medical_tape', as: 'medTape' },
  { ph: 'worn_metal_rack', as: 'metalRack' },
  { ph: 'old_military_compressor', as: 'compressor' },
  { ph: 'portable_welding_cart', as: 'weldingCart' },
  { ph: 'WetFloorSign_01', as: 'floorSign' },
];

const res = (() => {
  const i = process.argv.indexOf('--res');
  return i > 0 ? process.argv[i + 1] : '1k';
})();

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

async function download(url, dest) {
  await mkdir(path.dirname(dest), { recursive: true });
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await writeFile(dest, buf);
  return buf.length;
}

const credits = [];
const manifest = {};
let totalBytes = 0;

const FORCE = process.argv.includes('--force');

for (const { ph, as } of ASSETS) {
  // Already baked into public/models by bake-props: keep the manifest entry
  // and skip the download, unless asked to refresh.
  if (!FORCE && existsSync(path.join(PUB, `${ph}.glb`))) {
    manifest[as] = `${ph}.glb`;
    const info = await getJSON(`${API}/info/${ph}`).catch(() => ({}));
    credits.push(
      `- **${info.name || ph}** (\`${as}\`) — Poly Haven, CC0` +
        (info.authors ? ` — ${Object.keys(info.authors).join(', ')}` : '') +
        `\n  https://polyhaven.com/a/${ph}`,
    );
    console.log(`  ${ph} -> ${as}  (baked, skipped)`);
    continue;
  }
  try {
    const [files, info] = await Promise.all([
      getJSON(`${API}/files/${ph}`),
      getJSON(`${API}/info/${ph}`).catch(() => ({})),
    ]);
    const pool = files.gltf?.[res] || files.gltf?.['1k'];
    if (!pool?.gltf) {
      console.warn(`! ${ph}: no gltf at ${res}, skipped`);
      continue;
    }
    const main = pool.gltf;
    const dir = path.join(OUT, ph);
    let bytes = await download(main.url, path.join(dir, path.basename(main.url)));

    for (const [rel, f] of Object.entries(main.include || {})) {
      bytes += await download(f.url, path.join(dir, rel));
    }
    totalBytes += bytes;

    manifest[as] = `${ph}/${path.basename(main.url)}`;
    credits.push(
      `- **${info.name || ph}** (\`${as}\`) — Poly Haven, CC0` +
        (info.authors ? ` — ${Object.keys(info.authors).join(', ')}` : '') +
        `\n  https://polyhaven.com/a/${ph}`,
    );
    console.log(`  ${ph} -> ${as}  ${(bytes / 1048576).toFixed(1)} MB`);
  } catch (e) {
    console.warn(`! ${ph}: ${e.message}`);
  }
}

// merge rather than clobber: hand-authored overrides stay put
const mfPath = path.join(PUB, 'manifest.json');
let existing = {};
if (existsSync(mfPath)) {
  try {
    existing = JSON.parse(await readFile(mfPath, 'utf8'));
  } catch {}
}
await writeFile(mfPath, JSON.stringify({ ...existing, ...manifest }, null, 2) + '\n');

await mkdir(PUB, { recursive: true });
await writeFile(
  path.join(PUB, 'CREDITS.md'),
  `# Model credits\n\nAll models below are from [Poly Haven](https://polyhaven.com) and are\nreleased under CC0 (public domain). Downloaded at ${res} texture resolution by\n\`tools/fetch-assets.mjs\`.\n\n${credits.join('\n')}\n`,
);

console.log(
  `\n${Object.keys(manifest).length} assets, ${(totalBytes / 1048576).toFixed(1)} MB total -> ${OUT}`,
);
