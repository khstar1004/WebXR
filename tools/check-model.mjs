/**
 * Does this GLB actually drop in?
 *
 *   node tools/check-model.mjs radio path/to/radio.glb
 *   node tools/check-model.mjs --contract          # what every prop must expose
 *   node tools/check-model.mjs --audit             # check everything in the manifest
 *
 * Every prop in the hall has a procedural fallback, and any of them can be
 * replaced by an authored model listed in `public/models/manifest.json`. The
 * catch is that the replacement is total: `fromModel()` returns the GLB and the
 * procedural builder never runs, so a model that does not carry the same
 * anchors and parts takes its task down with it. `rack.userData.anchors.slots`
 * on a model with no `anchor_slot0` is `undefined`, and bay 08 stops working.
 *
 * The contract is not written down anywhere -- it is whatever the procedural
 * builder assigns to `userData.anchors` / `userData.parts`. So this reads that
 * straight out of `props.js` rather than duplicating it in a table that would
 * drift, and checks a GLB's node names against it. No GPU, no three, no parse:
 * a .glb is a JSON chunk with a binary chunk stapled to it, and the node names
 * are in the JSON.
 *
 * What it reports is what the *procedural* version exposes, which is an upper
 * bound on what is needed: `medCase` publishes `anchors.slots`, but bay 02
 * builds its own anchor and never reads it, so the plain library model in the
 * manifest is fine. Absent hooks are therefore something to check against the
 * task that uses the prop, not an automatic failure -- the one thing this can
 * say for certain is which hooks are not there.
 */

import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROPS = join(ROOT, 'src', 'world', 'props.js');
const MODELS = join(ROOT, 'public', 'models');

/* ---- the contract, read out of the procedural builders --------------- */

/**
 * Walk `props.js` and, for every `export function name()` that calls
 * `fromModel('key')`, collect the keys it later assigns to `userData.anchors`
 * and `userData.parts`.
 */
export async function readContract() {
  const src = await readFile(PROPS, 'utf8');
  // Split on function boundaries so assignments are attributed to the builder
  // they belong to rather than to whichever one happens to be above them.
  const fns = [...src.matchAll(/^(?:export )?function\s+([a-zA-Z0-9_]+)\s*\(/gm)];
  const contract = {};

  for (let i = 0; i < fns.length; i++) {
    const start = fns[i].index;
    const end = i + 1 < fns.length ? fns[i + 1].index : src.length;
    const body = src.slice(start, end);
    const key = body.match(/fromModel\('([a-zA-Z0-9_]+)'\)/)?.[1];
    if (!key) continue;

    const want = { anchors: new Set(), parts: new Set() };
    for (const m of body.matchAll(/userData\.(anchors|parts)\s*=\s*\{([^}]*)\}/g)) {
      const [, kind, inner] = m;
      // Field names only. `{ battery: aBattery }` declares `battery`; reading
      // the identifier on the right would ask an author for `anchor_aBattery`,
      // which is a local variable name and means nothing outside this file.
      for (const entry of inner.split(',')) {
        const t = entry.trim();
        if (!t || t.startsWith('...')) continue;
        const name = (t.includes(':') ? t.slice(0, t.indexOf(':')) : t).trim();
        if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name)) want[kind].add(name);
      }
    }
    contract[key] = {
      builder: fns[i][1],
      anchors: [...want.anchors].filter((n) => n !== 'g'),
      parts: [...want.parts].filter((n) => n !== 'g'),
    };
  }
  return contract;
}

/* ---- reading node names out of a .glb -------------------------------- */

/** @returns {{nodes:string[], meshes:number, tris:number|null}} */
export async function glbNodes(file) {
  const buf = await readFile(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${basename(file)} is not a .glb`);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const nodes = (json.nodes || []).map((n) => n.name || '');
  // Triangle count, where the accessors make it cheap to know.
  let tris = 0;
  for (const m of json.meshes || []) {
    for (const prim of m.primitives || []) {
      const acc = json.accessors?.[prim.indices ?? prim.attributes?.POSITION];
      if (acc) tris += Math.floor(acc.count / 3);
    }
  }
  return { nodes, meshes: (json.meshes || []).length, tris, json };
}

/* ---- checking --------------------------------------------------------- */

function checkOne(key, spec, nodes) {
  const named = new Set(nodes.filter(Boolean));
  const has = (prefix, name) => {
    if (named.has(`${prefix}_${name}`)) return true;
    // `slots` and `ports` are collections: slot0.. / port_x
    if (name === 'slots') return [...named].some((n) => /^anchor_slot\d+$/.test(n));
    if (name === 'ports') return [...named].some((n) => /^anchor_port_/.test(n));
    return false;
  };
  const missing = [
    ...spec.anchors.filter((a) => !has('anchor', a)).map((a) => `anchor_${a}`),
    ...spec.parts.filter((p) => !has('part', p)).map((p) => `part_${p}`),
  ];
  return missing;
}

/* ---- cli --------------------------------------------------------------- */

const args = process.argv.slice(2);
const contract = await readContract();

if (args[0] === '--contract' || args.length === 0) {
  console.log('\nWhat an authored replacement has to expose\n');
  const keys = Object.keys(contract).sort();
  for (const k of keys) {
    const c = contract[k];
    const need = [
      ...c.anchors.map((a) => `anchor_${a}`),
      ...c.parts.map((p) => `part_${p}`),
    ];
    console.log(
      `  ${k.padEnd(16)} ${need.length ? need.join(', ') : '(nothing -- pure scenery, drop any model in)'}`,
    );
  }
  console.log(
    '\n  slots -> anchor_slot0, anchor_slot1, ...   ports -> anchor_port_<name>\n' +
      '\n  Usage: node tools/check-model.mjs <key> <file.glb>\n',
  );
  process.exit(0);
}

if (args[0] === '--audit') {
  const manifest = JSON.parse(await readFile(join(MODELS, 'manifest.json'), 'utf8'));
  let bad = 0;
  let warn = 0;
  console.log('\nAuditing public/models/manifest.json\n');
  for (const [key, file] of Object.entries(manifest)) {
    const spec = contract[key];
    const path = join(MODELS, file);
    let info;
    try {
      info = await glbNodes(path);
    } catch (e) {
      console.log(`  ${'FAIL'.padEnd(5)} ${key.padEnd(16)} ${e.message}`);
      bad++;
      continue;
    }
    if (!spec) {
      console.log(`  ${'-'.padEnd(5)} ${key.padEnd(16)} no prop asks for this key (unused)`);
      continue;
    }
    const missing = checkOne(key, spec, info.nodes);
    const size = `${(info.tris / 1000).toFixed(1)}k tris`;
    if (missing.length) {
      console.log(`  ${'check'.padEnd(5)} ${key.padEnd(16)} ${size.padEnd(11)} no ${missing.join(', ')}`);
      warn++;
    } else {
      console.log(`  ${'ok'.padEnd(5)} ${key.padEnd(16)} ${size}`);
    }
  }
  const files = (await readdir(MODELS)).filter((f) => f.endsWith('.glb'));
  const listed = new Set(Object.values(JSON.parse(await readFile(join(MODELS, 'manifest.json'), 'utf8'))));
  const orphans = files.filter((f) => !listed.has(f));
  if (orphans.length) console.log(`\n  ${orphans.length} .glb not in the manifest: ${orphans.join(', ')}`);
  if (warn) {
    console.log(
      `\n  ${warn} model(s) lack a hook their procedural version publishes. That is only a\n` +
        '  problem if the task reads it -- open the bay and check before shipping.',
    );
  }
  console.log(bad ? `\n${bad} model(s) could not be read.\n` : '\nEvery listed model loads.\n');
  process.exit(bad ? 1 : 0);
}

const [key, file] = args;
const spec = contract[key];
if (!spec) {
  console.error(`Unknown prop key '${key}'. Run --contract for the list.`);
  process.exit(1);
}
const info = await glbNodes(file);
const missing = checkOne(key, spec, info.nodes);
console.log(`\n${basename(file)} -> ${key}  (${info.meshes} meshes, ${(info.tris / 1000).toFixed(1)}k tris)`);
const authored = info.nodes.filter((n) => /^(anchor|part)_/.test(n));
console.log(`  authored hooks: ${authored.length ? authored.join(', ') : 'none'}`);
if (missing.length) {
  console.log(`\n  ABSENT: ${missing.join(', ')}`);
  console.log(
    `  The procedural ${key} publishes these. If the bay that uses it reads one it\n` +
      '  gets undefined -- author them as empties in Blender and re-export.\n',
  );
  process.exit(1);
}
console.log('\n  ok -- every hook the procedural version publishes is present.\n');
