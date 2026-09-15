#!/usr/bin/env node
/**
 * Pull downloadable Creative-Commons models from Sketchfab into the prop
 * pipeline, for the military-specific kit Poly Haven does not have.
 *
 *   SKETCHFAB_TOKEN=xxxx node tools/fetch-sketchfab.mjs            # the curated list
 *   SKETCHFAB_TOKEN=xxxx node tools/fetch-sketchfab.mjs --search "an/prc-152 radio"
 *   SKETCHFAB_TOKEN=xxxx node tools/fetch-sketchfab.mjs --uid <uid> --as gear_helmet
 *   npm run bake:props                                              # then pack them
 *
 * The token is the API token from https://sketchfab.com/settings/password
 * (any free account has one). Searching needs no token; downloading does.
 *
 * Licensing is checked per model, not assumed: only CC0 / CC-BY / CC-BY-SA
 * are accepted, and every accepted model is written to
 * public/models/CREDITS.md with its author and licence, because CC-BY means
 * the exhibit has to say so somewhere.
 *
 * Downloads land in assets-src/models/sf_<id>/ as scene.gltf + textures, and
 * the manifest points there until `bake-props` packs each into a single .glb
 * -- exactly the path the Poly Haven props take. The ids follow props.js:
 * anything named `gear_<kind>` becomes that kit item's body, `radioShell`
 * becomes the radio's housing, and so on (see the hybrid builders there).
 */

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import path from 'node:path';

const OUT = 'assets-src/models';
const PUB = 'public/models';
const API = 'https://api.sketchfab.com/v3';
const TOKEN = process.env.SKETCHFAB_TOKEN;
const OK_LICENSES = new Set(['cc0', 'by', 'by-sa']);

/**
 * Curated picks. Every uid here was found through the public search API;
 * the licence is re-checked at download time and anything that is not CC is
 * skipped with a note. Replace or extend freely -- `--search` prints
 * candidates in this exact shape.
 */
const PICKS = [
  { uid: '00e19a0326c84dabb2a995d92985470b', as: 'radioShell', why: 'AN/PRC-152 handheld' },
  { uid: 'ed14bb49bdf94cd7b572daf206f1ccfb', as: 'gear_nvg', why: 'AN/PVS-14 monocular' },
  { uid: '3ed4db6157194c1c9021ae2dd9af74b6', as: 'gear_helmet', why: 'ACH helmet' },
  { uid: '72b06590aa4b4b6ab324dc7e0c11b884', as: 'gear_magazine', why: 'STANAG magazines' },
  { uid: '42afc71afb2943078c61b183898eca9d', as: 'gear_ifak', why: 'IFAK MOLLE pouch' },
  { uid: '39d3b162b14444d487eb39186268e7a7', as: 'vestShell', why: 'plate carrier' },
];

const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};

async function api(p, auth = false) {
  const headers = auth ? { Authorization: `Token ${TOKEN}` } : {};
  const r = await fetch(`${API}${p}`, { headers });
  if (!r.ok) throw new Error(`${r.status} ${p}`);
  return r.json();
}

/* ---- search ------------------------------------------------------------ */

if (opt('--search')) {
  const q = encodeURIComponent(opt('--search'));
  const j = await api(`/search?type=models&q=${q}&downloadable=true&count=12&sort_by=-likeCount`);
  for (const r of j.results || []) {
    // the search payload omits the licence; fetch it so the list is honest
    const m = await api(`/models/${r.uid}`).catch(() => null);
    const lic = m?.license?.slug || '?';
    const ok = OK_LICENSES.has(lic) ? 'ok ' : '-- ';
    console.log(`${ok}{ uid: '${r.uid}', as: '', why: '${r.name.replace(/'/g, '')}' }  // ${lic}, ${r.faceCount} faces, by ${r.user.username}`);
  }
  process.exit(0);
}

/* ---- download ---------------------------------------------------------- */

if (!TOKEN) {
  console.error('SKETCHFAB_TOKEN is not set (https://sketchfab.com/settings/password)');
  process.exit(2);
}

/** Minimal ZIP reader: central directory -> inflateRaw. Enough for a glTF export. */
function unzip(buf) {
  const files = new Map();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/')) continue;
    const lnlen = buf.readUInt16LE(off + 26);
    const lelen = buf.readUInt16LE(off + 28);
    const start = off + 30 + lnlen + lelen;
    const raw = buf.subarray(start, start + csize);
    files.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
  }
  return files;
}

const picks = opt('--uid') ? [{ uid: opt('--uid'), as: opt('--as') || opt('--uid'), why: '' }] : PICKS;
const mfPath = path.join(PUB, 'manifest.json');
let manifest = {};
if (existsSync(mfPath)) {
  try {
    manifest = JSON.parse(await readFile(mfPath, 'utf8'));
  } catch {}
}
const credits = [];

for (const pick of picks) {
  process.stdout.write(`  ${pick.as.padEnd(16)} ${pick.uid} ... `);
  try {
    const m = await api(`/models/${pick.uid}`);
    const lic = m.license?.slug;
    if (!OK_LICENSES.has(lic)) {
      console.log(`skipped: licence "${m.license?.label || lic}" is not CC0/BY/BY-SA`);
      continue;
    }
    const dl = await api(`/models/${pick.uid}/download`, true);
    const url = dl.gltf?.url;
    if (!url) throw new Error('no glTF download offered');
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${r.status} downloading`);
    const files = unzip(Buffer.from(await r.arrayBuffer()));
    const gltfName = [...files.keys()].find((k) => k.endsWith('.gltf'));
    if (!gltfName) throw new Error('zip has no .gltf');
    const dir = path.join(OUT, `sf_${pick.as}`);
    for (const [name, data] of files) {
      const dest = path.join(dir, name);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, data);
    }
    manifest[pick.as] = `sf_${pick.as}/${gltfName}`;
    credits.push(
      `- **${m.name}** (\`${pick.as}\`) — Sketchfab, CC ${m.license.label} — ${m.user?.displayName || m.user?.username}` +
        `\n  https://sketchfab.com/3d-models/${m.uid}`,
    );
    console.log(`ok  ${m.license.label}, ${m.faceCount} faces`);
  } catch (e) {
    console.log(`FAILED ${e.message}`);
  }
}

await writeFile(mfPath, JSON.stringify(manifest, null, 2) + '\n');
if (credits.length) {
  const cp = path.join(PUB, 'CREDITS.md');
  let prev = '';
  try {
    prev = await readFile(cp, 'utf8');
  } catch {}
  const block = `\n## Sketchfab\n\nAttribution required (CC-BY / CC-BY-SA): show these credits in the exhibit.\n\n${credits.join('\n')}\n`;
  await writeFile(cp, prev.replace(/\n## Sketchfab[\s\S]*$/, '') + block);
}
console.log(`\n${credits.length} model(s) staged in ${OUT}/ -- run \`npm run bake:props\` to pack them.`);
