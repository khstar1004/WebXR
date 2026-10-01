#!/usr/bin/env node
/**
 * The 양평 훈련장 field as an Isaac Sim stage.
 *
 *   npm run export:isaac -- [--out dist/isaac/yangpyeong] [--step 1]
 *                           [--date 2026-05-15] [--time 13:00]
 *   then in Isaac Sim:  File > Open  dist/isaac/yangpyeong/yangpyeong.usda
 *
 * Reads the baked package this app loads (`public/site/yangpyeong`, see
 * `tools/bake-terrain.mjs`) and writes plain-text USD -- no USD library on
 * this side, nothing to install -- that Isaac Sim opens as it is:
 *
 *   yangpyeong.usda      the stage: ground and road meshes on the twin's 513²
 *                        heightfield with the orthophoto, the wood and the
 *                        site works as PointInstancers, invisible colliders,
 *                        range targets, the patrol route, a NOAA sun
 *   models/<id>.usda     one prototype per GLB actually placed
 *   textures/*           the orthophoto (JPEG) and the model textures (PNG):
 *                        Isaac's texture loader does not read WebP
 *   manifest.json        what was written, counted, for checking
 *
 * Frame. Z up, metres (`metersPerUnit = 1`), X east, Y north, origin at the
 * block's centre, Z the twin's elevation unchanged -- the frame the
 * `isaac_bridge.py` reference in the twin repository reads poses in, so a
 * prim's world translation is already ENU. The console's map is a *scale
 * model* of this block (`src/net/twinFrame.js`): a pose read off this stage
 * must be multiplied by `customLayerData.webxr:twinFrame.scale` (east, up)
 * and `scaleNorth` (north) before it goes to the gateway, exactly as
 * `TwinLink` does. Physics here stays at true size; `tools/isaac/yangpyeong_frame.py`
 * does that conversion on the Isaac side.
 *
 * The ground is the twin's own heightfield, not this app's: the levelled
 * pads under the training stations are a WebXR fixture and are not in it.
 * Every placement is the one `Terrain._loadModels` draws, from the same
 * `terrain.json` rows, on the same bilinear ground height; the colliders are
 * the obstacles `Terrain._buildMask` keeps the operator out of. Labels are
 * the synthetic-capture class table (`src/viz/SyntheticCapture.js`), authored
 * both as the `SemanticsAPI` Isaac Sim 4.x Replicator reads and the
 * `SemanticsLabelsAPI` of 5.x, and each instancer carries `webxr:source`,
 * the `terrain.json` row of every instance -- the same back-reference the
 * capture's instance table has.
 */

import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Heightfield } from '../src/world/Heightfield.js';
import { twinFrame } from '../src/net/twinFrame.js';
import { solarPosition, dayOfYear, YANGPYEONG_SITE } from '../src/world/Sun.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const SRC = resolve(ROOT, arg('--src', 'public/site/yangpyeong'));
const OUT = resolve(ROOT, arg('--out', 'dist/isaac/yangpyeong'));
const STEP = Math.max(1, Math.round(Number(arg('--step', 1))));
const DATE = arg('--date', '2026-05-15');
const TIME = arg('--time', '13:00');
/** A recording from `npm run actors:tracks` (tracks.json + models/<kind>.glb), or none. */
const ACTORS = arg('--actors', null) && resolve(ROOT, arg('--actors'));

/** Same constants the runtime uses (`src/world/Terrain.js`). */
const TRUNK_R = 0.26;
/** Synthetic-capture classes (`SyntheticCapture.CLASSES`) by scatter kind. */
const KIND_CLASS = { broadleaf: 'tree', conifer: 'tree', undergrowth: 'undergrowth', rock: 'rock', installation: 'structure' };
/** Friction for the two surfaces: packed earth and the gravel track. */
const SURFACE = {
  terrain: { cls: 'terrain', staticFriction: 0.8, dynamicFriction: 0.7, restitution: 0.05, roughness: 0.95 },
  road: { cls: 'road', staticFriction: 0.7, dynamicFriction: 0.6, restitution: 0.05, roughness: 0.85 },
};

/* ---- USDA writing --------------------------------------------------------- */

const f6 = (v) => {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? '0' : String(r);
};
const vec = (a) => `(${a.map(f6).join(', ')})`;
const list = (items, per = 1, fmt = f6) => {
  const out = [];
  for (let i = 0; i < items.length; i += per) out.push(per === 1 ? fmt(items[i]) : `(${Array.from({ length: per }, (_, k) => fmt(items[i + k])).join(', ')})`);
  return `[${out.join(', ')}]`;
};
const str = (s) => JSON.stringify(String(s));
/** A USD prim name from anything. */
const ident = (s) => {
  const t = String(s).replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(t) ? t : `_${t}`;
};

/** Both semantic schemas, for Replicator on Isaac Sim 4.x and 5.x. */
const semanticSchemas = ['SemanticsAPI:Semantics', 'SemanticsLabelsAPI:class'];
const semanticAttrs = (cls, pad) =>
  [`${pad}string semantic:Semantics:params:semanticData = ${str(cls)}`, `${pad}string semantic:Semantics:params:semanticType = "class"`, `${pad}token[] semantics:labels:class = [${str(cls)}]`].join('\n');
const apiSchemas = (names) => `prepend apiSchemas = [${names.map(str).join(', ')}]`;

/** WebXR (x east, y up, z south) to the stage (X east, Y north, Z up), about the block centre. */
let F;
const toStage = (x, y, z) => [x - F.cx, -(z - F.cz), y];
/** WebXR heading (from +z toward +x) as a rotation about stage +Z: the same angle, see header. */
const yawQuat = (yaw) => [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)];

/* ---- the GLB models -------------------------------------------------------- */

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

/**
 * Read a GLB that may name an external texture the package does not ship
 * (some Kenney models point at a `Textures/colormap.png` they were exported
 * beside). Those images are dropped, so the material falls back to its
 * colour factor -- what the runtime ends up drawing too.
 */
async function readGlb(path) {
  const bytes = new Uint8Array(await readFile(path));
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
  let bin = null;
  if (20 + jsonLen < bytes.length) {
    const binLen = dv.getUint32(20 + jsonLen, true);
    bin = bytes.subarray(28 + jsonLen, 28 + jsonLen + binLen);
  }
  const missing = [];
  for (const img of json.images || []) {
    if (img.uri && !img.uri.startsWith('data:')) {
      missing.push(img.uri);
      delete img.uri;
      img.bufferView = undefined;
    }
  }
  if (missing.length) {
    // An image with neither uri nor bufferView is invalid: drop the textures that use it.
    const bad = new Set(json.images.map((im, i) => (im.uri || im.bufferView !== undefined ? -1 : i)).filter((i) => i >= 0));
    const badTex = new Set((json.textures || []).map((t, i) => (bad.has(t.source) ? i : -1)).filter((i) => i >= 0));
    for (const m of json.materials || []) {
      const pbr = m.pbrMetallicRoughness || {};
      for (const slot of ['baseColorTexture', 'metallicRoughnessTexture']) if (pbr[slot] && badTex.has(pbr[slot].index)) delete pbr[slot];
      for (const slot of ['normalTexture', 'occlusionTexture', 'emissiveTexture']) if (m[slot] && badTex.has(m[slot].index)) delete m[slot];
    }
    for (const t of json.textures || []) if (bad.has(t.source)) delete t.source;
    json.images = json.images.map((im) => (im.uri || im.bufferView !== undefined ? im : { mimeType: 'image/png', uri: PIXEL }));
  }
  const resources = bin ? { '@glb.bin': bin } : {};
  if (bin) for (const b of json.buffers || []) if (!b.uri) b.uri = '@glb.bin';
  if (missing.length) resources[PIXEL] = PIXEL_PNG;
  const doc = await io.readJSON({ json, resources });
  return { doc, missing };
}
const PIXEL = '__webxr_missing__.png';
const PIXEL_PNG = new Uint8Array(await sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).png().toBuffer());

/** 4x4 column-major multiply (glTF matrices). */
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const xf = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
const xn = (m, x, y, z) => {
  // Normals by the inverse transpose; the models only carry rotation and
  // uniform-ish scale, so the upper 3x3 renormalised is the same thing.
  const v = [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
  const l = Math.hypot(...v) || 1;
  return v.map((c) => c / l);
};

/**
 * One prototype layer per model: meshes flattened to the model root with the
 * runtime's lift (base on z = 0), glTF Y-up turned to Z-up, materials as
 * UsdPreviewSurface. Returns its height, what the instance scale divides by.
 */
async function writePrototype(id, glbPath, cls) {
  const { doc, missing } = await readGlb(glbPath);
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  const parts = [];
  const walk = (node, parent) => {
    const m = mul(parent, node.getMatrix());
    const mesh = node.getMesh();
    if (mesh) for (const prim of mesh.listPrimitives()) parts.push({ prim, m, name: mesh.getName() || node.getName() || 'mesh' });
    for (const c of node.listChildren()) walk(c, m);
  };
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const n of scene.listChildren()) walk(n, I);

  // Bounds in the model's own Y-up frame, as `prepareModel` takes them.
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { prim, m } of parts) {
    const p = prim.getAttribute('POSITION');
    const a = [];
    for (let i = 0; i < p.getCount(); i++) {
      const [, y] = xf(m, ...p.getElement(i, a));
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const lift = -minY;
  const height = Math.max(0.01, maxY - minY);

  const mats = new Map();
  const texFiles = [];
  const matName = (mat) => {
    if (!mat) return null;
    if (mats.has(mat)) return mats.get(mat).name;
    const name = ident(mat.getName() || `material_${mats.size}`) + (([...mats.values()].some((v) => v.name === ident(mat.getName() || '')) && `_${mats.size}`) || '');
    mats.set(mat, { name, mat });
    return name;
  };
  const meshes = [];
  for (const [n, { prim, m, name }] of parts.entries()) {
    const P = prim.getAttribute('POSITION');
    const N = prim.getAttribute('NORMAL');
    const T = prim.getAttribute('TEXCOORD_0');
    const ix = prim.getIndices();
    const count = P.getCount();
    const pts = [];
    const nrm = [];
    const st = [];
    const a = [];
    for (let i = 0; i < count; i++) {
      const [x, y, z] = xf(m, ...P.getElement(i, a));
      pts.push(x, -z, y + lift);
      if (N) {
        const [nx, ny, nz] = xn(m, ...N.getElement(i, a));
        nrm.push(nx, -nz, ny);
      }
      if (T) {
        const [u, v] = T.getElement(i, a);
        st.push(u, 1 - v);
      }
    }
    const idx = ix ? Array.from(ix.getArray()) : Array.from({ length: count }, (_, i) => i);
    const mat = prim.getMaterial();
    meshes.push({ name: `${ident(name)}_${n}`, pts, nrm, st, idx, mat: matName(mat), doubleSided: !!mat?.getDoubleSided() || mat?.getAlphaMode() === 'MASK' });
  }

  const looks = [];
  for (const { name, mat } of mats.values()) {
    const base = mat.getBaseColorFactor();
    const tex = mat.getBaseColorTexture();
    let file = null;
    if (tex && tex.getImage() && tex.getURI() !== PIXEL) {
      file = `textures/${ident(id)}_${name}.png`;
      texFiles.push({ file, image: tex.getImage() });
    }
    const mask = mat.getAlphaMode() === 'MASK';
    const cutoff = mask ? Math.max(mat.getAlphaCutoff(), 0.45) : 0;
    const roughness = mat.getRoughnessFactor();
    const metallic = mat.getMetallicFactor();
    const sh = `/${ident(id)}/Looks/${name}`;
    const lines = [
      `        def Material "${name}"`,
      `        {`,
      `            token outputs:surface.connect = <${sh}/Surface.outputs:surface>`,
      `            def Shader "Surface"`,
      `            {`,
      `                uniform token info:id = "UsdPreviewSurface"`,
      file ? `                color3f inputs:diffuseColor.connect = <${sh}/Albedo.outputs:rgb>` : `                color3f inputs:diffuseColor = ${vec(base.slice(0, 3))}`,
      mask && file ? `                float inputs:opacity.connect = <${sh}/Albedo.outputs:a>` : `                float inputs:opacity = ${f6(base[3])}`,
      `                float inputs:opacityThreshold = ${f6(cutoff)}`,
      `                float inputs:roughness = ${f6(Math.min(1, Math.max(0.35, roughness)))}`,
      `                float inputs:metallic = ${f6(metallic)}`,
      `                token outputs:surface`,
      `            }`,
    ];
    if (file) {
      lines.push(
        `            def Shader "Albedo"`,
        `            {`,
        `                uniform token info:id = "UsdUVTexture"`,
        `                asset inputs:file = @../${file}@`,
        `                token inputs:sourceColorSpace = "sRGB"`,
        `                float4 inputs:scale = ${vec(base)}`,
        `                token inputs:wrapS = "repeat"`,
        `                token inputs:wrapT = "repeat"`,
        `                float2 inputs:st.connect = <${sh}/St.outputs:result>`,
        `                float3 outputs:rgb`,
        `                float outputs:a`,
        `            }`,
        `            def Shader "St"`,
        `            {`,
        `                uniform token info:id = "UsdPrimvarReader_float2"`,
        `                string inputs:varname = "st"`,
        `                float2 outputs:result`,
        `            }`,
      );
    }
    lines.push(`        }`);
    looks.push(lines.join('\n'));
  }

  const body = meshes.map((me) => {
    const tri = me.idx.length / 3;
    const L = [
      `    def Mesh "${me.name}" (`,
      `        ${apiSchemas(['MaterialBindingAPI'])}`,
      `    )`,
      `    {`,
      `        uniform bool doubleSided = ${me.doubleSided ? 1 : 0}`,
      `        int[] faceVertexCounts = ${list(new Array(tri).fill(3), 1, String)}`,
      `        int[] faceVertexIndices = ${list(me.idx, 1, String)}`,
      `        point3f[] points = ${list(me.pts, 3)}`,
    ];
    if (me.nrm.length) L.push(`        normal3f[] normals = ${list(me.nrm, 3)} (`, `            interpolation = "vertex"`, `        )`);
    if (me.st.length) L.push(`        texCoord2f[] primvars:st = ${list(me.st, 2)} (`, `            interpolation = "vertex"`, `        )`);
    L.push(`        uniform token subdivisionScheme = "none"`);
    if (me.mat) L.push(`        rel material:binding = </${ident(id)}/Looks/${me.mat}>`);
    L.push(`    }`);
    return L.join('\n');
  });

  const usda = [
    '#usda 1.0',
    '(',
    `    defaultPrim = "${ident(id)}"`,
    `    doc = "${id} from public/site/yangpyeong (tools/export-isaac.mjs). Base on z = 0, Z up, metres."`,
    '    metersPerUnit = 1',
    '    upAxis = "Z"',
    '    customLayerData = {',
    `        double "webxr:heightMeters" = ${f6(height)}`,
    '    }',
    ')',
    '',
    `def Xform "${ident(id)}" (`,
    '    kind = "component"',
    `    ${apiSchemas(semanticSchemas)}`,
    ')',
    '{',
    semanticAttrs(cls, '    '),
    '',
    '    def Scope "Looks"',
    '    {',
    looks.join('\n'),
    '    }',
    '',
    body.join('\n'),
    '}',
    '',
  ].join('\n');
  await writeFile(join(OUT, 'models', `${id}.usda`), usda);
  for (const { file, image } of texFiles) await sharp(Buffer.from(image)).png().toFile(join(OUT, file));
  const all = meshes.flatMap((me) => me.pts);
  const ext = [0, 1, 2].map((k) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = k; i < all.length; i += 3) (lo = Math.min(lo, all[i])), (hi = Math.max(hi, all[i]));
    return [lo, hi];
  });
  return { height, extent: ext, meshes: meshes.length, triangles: meshes.reduce((s, m) => s + m.idx.length / 3, 0), textures: texFiles.length, missing };
}

/* ---- the field ------------------------------------------------------------- */

const meta = JSON.parse(await readFile(join(SRC, 'terrain.json'), 'utf8'));
const field = new Heightfield(meta, new Int16Array((await readFile(join(SRC, meta.heights.file))).buffer.slice(0)), meta.surfaces ? new Uint8Array(await readFile(join(SRC, meta.surfaces.file))) : null);
F = twinFrame(meta.bounds);
// `--as-webxr`: the field as this app draws it rather than as the twin has
// it -- the pads under the stations, the spawn and the boards levelled into
// the ground, and what stood on them cleared (`Terrain._prepareGround`,
// `Terrain._loadModels`). For checking WebXR samples against the stage
// (`npm run synth:compare`); for simulation, the twin's own ground is the one.
const AS_WEBXR = process.argv.includes('--as-webxr');
let onPad = () => false;
if (AS_WEBXR) {
  const { YANGPYEONG, TerrainSite } = await import('../src/world/Terrain.js');
  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  const clear = [...live.spec.pads, { x: live.spec.spawn[0], z: live.spec.spawn[1], r: 5.5 }];
  onPad = (x, z) => clear.some((p) => Math.hypot(p.x - x, p.z - z) < p.r + 1.2);
}
await rm(OUT, { recursive: true, force: true });
await mkdir(join(OUT, 'models'), { recursive: true });
await mkdir(join(OUT, 'textures'), { recursive: true });
const groundY = (x, z) => field.groundY(x, z);

/**
 * The ground as two meshes on one grid, split by the twin's road bit per
 * cell: Replicator labels by prim, and the two take different friction.
 */
function groundMeshes() {
  const g = meta.grid;
  const cols = [];
  for (let c = 0; c < g; c += STEP) cols.push(c);
  if (cols.at(-1) !== g - 1) cols.push(g - 1);
  const n = cols.length;
  const b = meta.bounds;
  const dx = (b.maxX - b.minX) / (g - 1);
  const dz = (b.maxZ - b.minZ) / (g - 1);
  const U = meta.ortho.u;
  const V = meta.ortho.v;
  // Half-grid indices: even = a grid node of the mesh, odd = halfway to the next.
  const node = (h) => (h % 2 === 0 ? cols.at(h / 2) : (cols.at((h - 1) / 2) + cols.at((h + 1) / 2)) / 2);
  const vert = (R, C) => {
    const nc = node(C);
    const nr = node(R);
    const x = b.minX + nc * dx;
    const z = b.minZ + nr * dz;
    const y = Number.isInteger(nc) && Number.isInteger(nr) ? field.at(nc, nr) : field.groundY(x, z);
    const N = field.normal(x, z);
    return { p: toStage(x, y, z), nrm: [N[0], -N[2], N[1]], st: [x * U.scale + U.offset, z * V.scale + V.offset] };
  };
  // The twin's rule for a point: the road bit of its nearest grid node.
  const bit = (r, c) => {
    const i = cols.at(r) * g + cols.at(c);
    return field.bits ? (field.bits[i >> 3] >> (i & 7)) & 1 : 0;
  };
  const out = { terrain: { faces: [], map: new Map(), verts: [] }, road: { faces: [], map: new Map(), verts: [] } };
  const use = (m, R, C) => {
    const k = R * (2 * n) + C;
    let i = m.map.get(k);
    if (i === undefined) {
      i = m.verts.length;
      m.map.set(k, i);
      m.verts.push(vert(R, C));
    }
    return i;
  };
  // Counter-clockwise seen from +Z: a higher row is further south (smaller Y).
  const quad = (m, R0, C0, R1, C1) => m.faces.push(use(m, R1, C0), use(m, R1, C1), use(m, R0, C1), use(m, R0, C0));
  let split = 0;
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const corners = [bit(r, c), bit(r, c + 1), bit(r + 1, c), bit(r + 1, c + 1)];
      if (corners.every((v) => v === corners[0])) {
        quad(corners[0] ? out.road : out.terrain, 2 * r, 2 * c, 2 * r + 2, 2 * c + 2);
        continue;
      }
      // A cell on the road's edge: four quarters, each its own corner's. The
      // halfway points lie on the cell's edges, so a whole neighbour meets them
      // without a gap.
      split++;
      for (const [dr, dc] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
        const m = corners[dr * 2 + dc] ? out.road : out.terrain;
        quad(m, 2 * r + dr, 2 * c + dc, 2 * r + dr + 1, 2 * c + dc + 1);
      }
    }
  }
  return { out, n, split };
}

const { out: ground, n: gridN, split: splitQuads } = groundMeshes();
const orthoFile = 'textures/ortho.jpg';
await sharp(join(SRC, meta.ortho.file)).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toFile(join(OUT, orthoFile));

/* ---- placements, as `Terrain._loadModels` makes them ----------------------- */

const shipped = (id) => !!meta.models[id];
const kindOf = (id) => meta.scatter.models.find((x) => x.id === id)?.kind || 'installation';
const byModel = new Map();
const push = (id, x, z, h, yaw, src) => {
  if (!shipped(id) || onPad(x, z)) return;
  if (!byModel.has(id)) byModel.set(id, []);
  byModel.get(id).push([x, z, h, yaw, src]);
};
meta.scatter.rows.forEach(([mi, x, z, h, yaw], i) => push(meta.scatter.models[mi].id, x, z, h, yaw, `rows:${i}`));
meta.scatter.installations.forEach(([mi, x, z, h, yaw], i) => push(meta.scatter.models[mi].id, x, z, h, yaw, `installations:${i}`));
const planted = meta.scatter.rows.filter((r) => /^tree/.test(meta.scatter.models[r[0]].id));
const treeIds = ['tree_leafyA', 'tree_leafyB', 'tree_leafyC'].filter(shipped);
for (const t of meta.props.trunks || []) {
  if (!treeIds.length || planted.some((r) => Math.hypot(r[1] - t.x, r[2] - t.z) < 1)) continue;
  const pick = treeIds[Math.abs(Math.round(t.x * 7 + t.z * 13)) % treeIds.length];
  push(pick, t.x, t.z, t.h, (t.x * 3.1 + t.z) % (Math.PI * 2), `trunks:${t.id}`);
}
for (const p of meta.props.footprints) {
  if (!p.model || !shipped(p.model)) continue;
  const drawn = meta.scatter.installations.some((r) => Math.hypot(r[1] - p.x, r[2] - p.z) < 1.5);
  if (!drawn) push(p.model, p.x, p.z, p.h, p.yaw, `footprints:${p.id}`);
}
const skipped = new Map();
for (const r of [...meta.scatter.rows, ...meta.scatter.installations]) {
  const id = meta.scatter.models[r[0]].id;
  if (!shipped(id)) skipped.set(id, (skipped.get(id) || 0) + 1);
}

const protos = {};
for (const id of byModel.keys()) {
  const cls = KIND_CLASS[kindOf(id)] || 'structure';
  protos[id] = { ...(await writePrototype(id, join(SRC, meta.models[id]), cls)), cls, kind: kindOf(id) };
}

/* ---- the stage ------------------------------------------------------------- */

const L = [];
const sunAt = (() => {
  const [y, mo, d] = DATE.split('-').map(Number);
  const [hh, mm] = TIME.split(':').map(Number);
  const pos = solarPosition(YANGPYEONG_SITE, dayOfYear(y, mo, d), hh * 60 + mm);
  const [sx, sy, sz] = pos.direction; // toward the sun, WebXR frame
  return { ...pos, enu: [sx, -sz, sy] };
})();
/** The rotation taking a DistantLight's -Z onto the direction the sunlight travels. */
function lightOrient(toSun) {
  const d = toSun.map((c) => -c);
  const from = [0, 0, -1];
  const cross = [from[1] * d[2] - from[2] * d[1], from[2] * d[0] - from[0] * d[2], from[0] * d[1] - from[1] * d[0]];
  const dot = from[0] * d[0] + from[1] * d[1] + from[2] * d[2];
  const q = [1 + dot, ...cross];
  const l = Math.hypot(...q) || 1;
  return q.map((c) => c / l);
}

const groundMesh = (name, m, surf) => {
  const s = SURFACE[surf];
  const pts = m.verts.flatMap((v) => v.p);
  const nrm = m.verts.flatMap((v) => v.nrm);
  const st = m.verts.flatMap((v) => v.st);
  return [
    `        def Mesh "${name}" (`,
    `            ${apiSchemas(['PhysicsCollisionAPI', 'PhysicsMeshCollisionAPI', 'MaterialBindingAPI', ...semanticSchemas])}`,
    `        )`,
    `        {`,
    `            uniform bool doubleSided = 0`,
    `            int[] faceVertexCounts = ${list(new Array(m.faces.length / 4).fill(4), 1, String)}`,
    `            int[] faceVertexIndices = ${list(m.faces, 1, String)}`,
    `            point3f[] points = ${list(pts, 3)}`,
    `            normal3f[] normals = ${list(nrm, 3)} (`,
    `                interpolation = "vertex"`,
    `            )`,
    `            texCoord2f[] primvars:st = ${list(st, 2)} (`,
    `                interpolation = "vertex"`,
    `            )`,
    `            uniform token subdivisionScheme = "none"`,
    `            uniform token physics:approximation = "none"`,
    `            rel material:binding = </World/Looks/${surf}>`,
    `            rel material:binding:physics = </World/Looks/${surf}_physics> (`,
    `                bindMaterialAs = "weakerThanDescendants"`,
    `            )`,
    semanticAttrs(s.cls, '            '),
    `        }`,
  ].join('\n');
};

const surfaceLook = (surf) => {
  const s = SURFACE[surf];
  const sh = `/World/Looks/${surf}`;
  return [
    `        def Material "${surf}"`,
    `        {`,
    `            token outputs:surface.connect = <${sh}/Surface.outputs:surface>`,
    `            def Shader "Surface"`,
    `            {`,
    `                uniform token info:id = "UsdPreviewSurface"`,
    `                color3f inputs:diffuseColor.connect = <${sh}/Ortho.outputs:rgb>`,
    `                float inputs:roughness = ${s.roughness}`,
    `                float inputs:metallic = 0`,
    `                token outputs:surface`,
    `            }`,
    `            def Shader "Ortho"`,
    `            {`,
    `                uniform token info:id = "UsdUVTexture"`,
    `                asset inputs:file = @./${orthoFile}@`,
    `                token inputs:sourceColorSpace = "sRGB"`,
    `                token inputs:wrapS = "clamp"`,
    `                token inputs:wrapT = "clamp"`,
    `                float2 inputs:st.connect = <${sh}/St.outputs:result>`,
    `                float3 outputs:rgb`,
    `            }`,
    `            def Shader "St"`,
    `            {`,
    `                uniform token info:id = "UsdPrimvarReader_float2"`,
    `                string inputs:varname = "st"`,
    `                float2 outputs:result`,
    `            }`,
    `        }`,
    `        def Material "${surf}_physics" (`,
    `            ${apiSchemas(['PhysicsMaterialAPI'])}`,
    `        )`,
    `        {`,
    `            float physics:staticFriction = ${s.staticFriction}`,
    `            float physics:dynamicFriction = ${s.dynamicFriction}`,
    `            float physics:restitution = ${s.restitution}`,
    `        }`,
  ].join('\n');
};

// Instancers: one per model, prototype referenced from its own layer.
const instancers = [];
let instanceCount = 0;
for (const [id, items] of byModel) {
  const p = protos[id];
  const pos = [];
  const rot = [];
  const scl = [];
  for (const [x, z, h, yaw] of items) {
    pos.push(...toStage(x, groundY(x, z), z));
    rot.push(...yawQuat(yaw || 0));
    const k = h > 0 ? h / p.height : 1;
    scl.push(k, k, k);
  }
  instanceCount += items.length;
  const name = ident(id);
  instancers.push(
    [
      `        def PointInstancer "${name}" (`,
      `            ${apiSchemas(semanticSchemas)}`,
      `        )`,
      `        {`,
      `            point3f[] positions = ${list(pos, 3)}`,
      `            quath[] orientations = ${list(rot, 4)}`,
      `            float3[] scales = ${list(scl, 3)}`,
      `            int[] protoIndices = ${list(new Array(items.length).fill(0), 1, String)}`,
      `            rel prototypes = </World/Wood/${name}/Prototype>`,
      `            string[] webxr:source = [${items.map((it) => str(it[4])).join(', ')}]`,
      `            custom string webxr:kind = ${str(p.kind)}`,
      semanticAttrs(p.cls, '            '),
      ``,
      `            def Xform "Prototype" (`,
      `                instanceable = true`,
      `                references = @./models/${id}.usda@`,
      `            )`,
      `            {`,
      `            }`,
      `        }`,
    ].join('\n'),
  );
}

// Moving actors: the recorded run, as time samples on kinematic bodies.
const ACTOR_CLASS = { 16: 'person', 17: 'vehicle', 18: 'quadruped_robot' };
const actorPrims = [];
let actorRec = null;
if (ACTORS) {
  actorRec = JSON.parse(await readFile(join(ACTORS, 'tracks.json'), 'utf8'));
  const kinds = {};
  for (const a of actorRec.actors) {
    if (kinds[a.kind]) continue;
    const id = `actor_${a.kind}`;
    kinds[a.kind] = { id, ...(await writePrototype(id, join(ACTORS, 'models', `${a.kind}.glb`), ACTOR_CLASS[a.cls] || 'structure')) };
  }
  const tc = (t) => Math.round(t * actorRec.hz * 1000) / 1000;
  for (const a of actorRec.actors) {
    const k = kinds[a.kind];
    const cls = ACTOR_CLASS[a.cls] || 'structure';
    const tr = [];
    const ori = [];
    for (const [t, x, z, yaw, pitch] of a.samples) {
      tr.push(`${tc(t)}: ${vec(toStage(x, groundY(x, z), z))}`);
      // Heading about stage Z, then pitch about the body's own axle (three's YXZ).
      const [cz, sz, cx, sx] = [Math.cos(yaw / 2), Math.sin(yaw / 2), Math.cos(pitch / 2), Math.sin(pitch / 2)];
      ori.push(`${tc(t)}: ${vec([cz * cx, cz * sx, sz * sx, sz * cx])}`);
    }
    const [[x0, x1], [y0, y1], [, z1]] = k.extent;
    actorPrims.push(
      [
        `        def Xform "${ident(a.id)}" (`,
        `            ${apiSchemas(['PhysicsRigidBodyAPI', ...semanticSchemas])}`,
        `        )`,
        `        {`,
        `            bool physics:kinematicEnabled = 1`,
        semanticAttrs(cls, '            '),
        `            custom string webxr:actor = ${str(a.id)}`,
        `            custom string webxr:kind = ${str(a.kind)}`,
        `            double3 xformOp:translate.timeSamples = {${tr.join(', ')}}`,
        `            quatf xformOp:orient.timeSamples = {${ori.join(', ')}}`,
        `            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`,
        `            def Xform "Body" (`,
        `                instanceable = true`,
        `                references = @./models/${k.id}.usda@`,
        `            )`,
        `            {`,
        `            }`,
        `            def Cube "Collider" (`,
        `                ${apiSchemas(['PhysicsCollisionAPI'])}`,
        `            )`,
        `            {`,
        `                double size = 1`,
        `                token visibility = "invisible"`,
        `                double3 xformOp:translate = ${vec([(x0 + x1) / 2, (y0 + y1) / 2, z1 / 2])}`,
        `                float3 xformOp:scale = ${vec([x1 - x0, y1 - y0, z1])}`,
        `                uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]`,
        `            }`,
        `        }`,
      ].join('\n'),
    );
  }
}
const endTime = actorRec ? Math.round(actorRec.durationS * actorRec.hz) : 0;

// The synthetic batch's viewpoints, one camera per body rig, read off the
// WebXR capture (`viewpoints.json` beside the tracks). A three.js camera and
// a USD camera both look down their own -Z with +Y up, so the stage
// orientation is the frame change (+90 deg about X: y up -> Z up, z south ->
// -Y) times the camera's own. Height is kept over the ground, not absolute:
// the bays stand on WebXR pads the twin's ground does not have.
const CAM_W = Number(arg('--width', 320));
const CAM_H = Number(arg('--height', 200));
const cameraPrims = [];
let viewRec = null;
if (ACTORS) {
  viewRec = JSON.parse(await readFile(join(ACTORS, 'viewpoints.json'), 'utf8').catch(() => 'null'));
  const H_AP = 20.955;
  const V_AP = (H_AP * CAM_H) / CAM_W;
  const qm = [Math.SQRT1_2, Math.SQRT1_2, 0, 0];
  const qmul = ([aw, ax, ay, az], [bw, bx, by, bz]) => [aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw];
  for (const c of viewRec?.cameras || []) {
    const [x, , z] = c.position;
    const [qx, qy, qz, qw] = c.quaternion;
    const q = qmul(qm, [qw, qx, qy, qz]);
    const focal = V_AP / (2 * Math.tan((c.fovDeg * Math.PI) / 360));
    cameraPrims.push(
      [
        `        def Camera "${ident(`${c.view}_${c.rig}`)}"`,
        `        {`,
        `            float focalLength = ${f6(focal)}`,
        `            float horizontalAperture = ${H_AP}`,
        `            float verticalAperture = ${f6(V_AP)}`,
        `            float2 clippingRange = (${f6(Math.max(0.05, c.near || 0.05))}, ${f6(Math.max(520, c.far || 520))})`,
        `            custom string webxr:view = ${str(c.view)}`,
        `            custom string webxr:rig = ${str(c.rig)}`,
        `            custom double webxr:fovDeg = ${f6(c.fovDeg)}`,
        `            custom int webxr:width = ${CAM_W}`,
        `            custom int webxr:height = ${CAM_H}`,
        `            double3 xformOp:translate = ${vec(toStage(x, groundY(x, z) + c.aboveGroundM, z))}`,
        `            quatf xformOp:orient = ${vec(q)}`,
        `            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`,
        `        }`,
      ].join('\n'),
    );
  }
}

// Colliders: the walk mask's obstacles (`Terrain._buildMask`), invisible.
const colliders = [];
const disc = (name, x, z, r, h, why) => {
  const [X, Y, Z] = toStage(x, groundY(x, z), z);
  colliders.push(
    [
      `        def Cylinder "${ident(name)}" (`,
      `            ${apiSchemas(['PhysicsCollisionAPI'])}`,
      `        )`,
      `        {`,
      `            uniform token axis = "Z"`,
      `            double radius = ${f6(r)}`,
      `            double height = ${f6(h)}`,
      `            token visibility = "invisible"`,
      `            custom string webxr:source = ${str(why)}`,
      `            double3 xformOp:translate = ${vec([X, Y, Z + h / 2])}`,
      `            uniform token[] xformOpOrder = ["xformOp:translate"]`,
      `        }`,
    ].join('\n'),
  );
};
const box = (name, x, z, yaw, w, d, h, why) => {
  const [X, Y, Z] = toStage(x, groundY(x, z), z);
  colliders.push(
    [
      `        def Cube "${ident(name)}" (`,
      `            ${apiSchemas(['PhysicsCollisionAPI'])}`,
      `        )`,
      `        {`,
      `            double size = 1`,
      `            token visibility = "invisible"`,
      `            custom string webxr:source = ${str(why)}`,
      `            double3 xformOp:translate = ${vec([X, Y, Z + h / 2])}`,
      `            quatf xformOp:orient = ${vec(yawQuat(yaw || 0))}`,
      `            float3 xformOp:scale = ${vec([w, d, h])}`,
      `            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]`,
      `        }`,
    ].join('\n'),
  );
};
meta.scatter.rows.forEach((r, i) => {
  const id = meta.scatter.models[r[0]].id;
  if (/^tree/.test(id)) disc(`trunk_rows_${i}`, r[1], r[2], TRUNK_R, Math.max(2, r[3] * 0.6), `rows:${i}`);
  else if (/^(rock_largeC|rock_tallE|stump)/.test(id)) disc(`rock_rows_${i}`, r[1], r[2], 0.45, Math.max(0.4, r[3] || 0.8), `rows:${i}`);
});
for (const [i, t] of (meta.props.trunks || []).entries()) disc(`trunk_${t.id}_${i}`, t.x, t.z, TRUNK_R, Math.max(2, t.h * 0.6), `trunks:${t.id}`);
for (const [i, r] of meta.props.rocks.entries()) disc(`rock_${i}`, r.x, r.z, r.r, Math.max(0.15, r.h), `rocks:${i}`);
meta.scatter.installations.forEach((r, i) => {
  const id = meta.scatter.models[r[0]].id;
  if (!/^(barrierWhite|barrierRed|barrel|box-large|pylon|structure|fence|lightPost|radar|signpost|flag)/.test(id)) return;
  disc(`works_${i}`, r[1], r[2], /barrier|fence|structure/.test(id) ? 0.9 : 0.4, Math.max(0.5, r[3] || 1), `installations:${i}`);
});
for (const p of meta.props.footprints) box(`footprint_${p.id}`, p.x, p.z, p.yaw, p.w, p.d, p.h, `footprints:${p.id}`);
const mk = meta.props.marker;
if (mk?.r) disc('range_marker', mk.x, mk.z, Math.max(0.2, mk.r), mk.h || 0.5, 'marker');

// Range targets, as `Terrain._buildRange` builds them: three boards per footprint.
const targets = [];
for (const b of meta.props.footprints.filter((p) => p.id.startsWith('RANGE-TARGET'))) {
  for (let i = -1; i <= 1; i++) {
    const x = b.x + Math.cos(b.yaw) * i * 1.5;
    const z = b.z - Math.sin(b.yaw) * i * 1.5;
    const [X, Y, Z] = toStage(x, groundY(x, z), z);
    const q = yawQuat(b.yaw);
    const nm = ident(`${b.id}_${i + 1}`);
    targets.push(
      [
        `        def Xform "${nm}" (`,
        `            ${apiSchemas(semanticSchemas)}`,
        `        )`,
        `        {`,
        semanticAttrs('range_target', '            '),
        `            custom string webxr:source = ${str(`footprints:${b.id}`)}`,
        `            double3 xformOp:translate = ${vec([X, Y, Z])}`,
        `            quatf xformOp:orient = ${vec(q)}`,
        `            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`,
        `            def Cube "Post" (`,
        `                ${apiSchemas(['PhysicsCollisionAPI'])}`,
        `            )`,
        `            {`,
        `                double size = 1`,
        `                color3f[] primvars:displayColor = [(0.227, 0.227, 0.22)]`,
        `                double3 xformOp:translate = (0, 0, 0.6)`,
        `                float3 xformOp:scale = (0.06, 0.06, 1.2)`,
        `                uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]`,
        `            }`,
        `            def Cube "Board" (`,
        `                ${apiSchemas(['PhysicsCollisionAPI'])}`,
        `            )`,
        `            {`,
        `                double size = 1`,
        `                color3f[] primvars:displayColor = [(0.545, 0.478, 0.333)]`,
        // three's BoxGeometry(0.5 wide on x, 0.95 tall, 0.02 thick on z): z south is stage -Y.
        `                double3 xformOp:translate = (0, 0, 1.5)`,
        `                float3 xformOp:scale = (0.5, 0.02, 0.95)`,
        `                uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]`,
        `            }`,
        `        }`,
      ].join('\n'),
    );
  }
}
if (mk?.h) {
  const [X, Y, Z] = toStage(mk.x, groundY(mk.x, mk.z), mk.z);
  targets.push(
    [
      `        def Cone "range_marker" (`,
      `            ${apiSchemas(semanticSchemas)}`,
      `        )`,
      `        {`,
      // As SyntheticCapture labels it: the range marker is part of the range.
      semanticAttrs('range_target', '            '),
      `            uniform token axis = "Z"`,
      `            double radius = ${f6((mk.r || 0.25) * 0.8)}`,
      `            double height = ${f6(mk.h)}`,
      `            color3f[] primvars:displayColor = [(1, 0.353, 0.122)]`,
      `            double3 xformOp:translate = ${vec([X, Y, Z + mk.h / 2])}`,
      `            uniform token[] xformOpOrder = ["xformOp:translate"]`,
      `        }`,
    ].join('\n'),
  );
}

// Routes and the start of each, where a robot is put down facing along it.
const routes = [];
for (const r of meta.routes || []) {
  const pts = r.points.flatMap(([x, z]) => {
    const [X, Y, Z] = toStage(x, groundY(x, z), z);
    return [X, Y, Z + 0.05];
  });
  const [x0, z0] = r.points[0];
  const [x1, z1] = r.points[Math.min(5, r.points.length - 1)];
  const yaw = Math.atan2(x1 - x0, z1 - z0); // WebXR heading
  const [X, Y, Z] = toStage(x0, groundY(x0, z0), z0);
  routes.push(
    [
      `        def BasisCurves "${ident(r.id)}"`,
      `        {`,
      `            uniform token type = "linear"`,
      `            uniform token purpose = "guide"`,
      `            int[] curveVertexCounts = [${r.points.length}]`,
      `            point3f[] points = ${list(pts, 3)}`,
      `            float[] widths = [0.3] (`,
      `                interpolation = "constant"`,
      `            )`,
      `            color3f[] primvars:displayColor = [(1, 0.8, 0)]`,
      `            custom string webxr:kind = ${str(r.kind)}`,
      `            custom double webxr:lengthMeters = ${r.lengthMeters}`,
      `        }`,
      `        def Xform "${ident(r.id)}_start"`,
      `        {`,
      `            custom string webxr:note = "Put a robot down here: on the route's first point, facing along it."`,
      `            double3 xformOp:translate = ${vec([X, Y, Z])}`,
      `            quatf xformOp:orient = ${vec(yawQuat(yaw))}`,
      `            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`,
      `        }`,
    ].join('\n'),
  );
}

const frame = {
  originMapledX: F.cx,
  originMapledZ: F.cz,
  scale: F.scale,
  scaleNorth: F.scaleNorth,
  aoMetersAcross: 2909.7497575957941,
  note: 'stage metres are the twin block at true size; console ENU = (X*scale, Y*scaleNorth, Z*scale), yaw unchanged',
};
L.push(
  '#usda 1.0',
  '(',
  '    defaultPrim = "World"',
  `    doc = """양평 훈련장 digital twin field for Isaac Sim, from the WebXR baked package (tools/export-isaac.mjs).
Z up, metres, X east, Y north, origin at the block centre. See customLayerData webxr:twinFrame for the console's scale."""`,
  '    metersPerUnit = 1',
  '    upAxis = "Z"',
  '    startTimeCode = 0',
  `    endTimeCode = ${endTime}`,
  `    timeCodesPerSecond = ${actorRec ? actorRec.hz : 24}`,
  `    framesPerSecond = ${actorRec ? 30 : 24}`,
  '    customLayerData = {',
  '        dictionary "webxr:twinFrame" = {',
  `            double originMapledX = ${f6(frame.originMapledX)}`,
  `            double originMapledZ = ${f6(frame.originMapledZ)}`,
  `            double scale = ${frame.scale}`,
  `            double scaleNorth = ${frame.scaleNorth}`,
  `            double aoMetersAcross = ${frame.aoMetersAcross}`,
  `            string note = ${str(frame.note)}`,
  '        }',
  `        string "webxr:source" = ${str(meta.source)}`,
  `        string "webxr:variant" = ${str(AS_WEBXR ? 'webxr (station pads levelled and cleared)' : 'twin')}`,
  `        string "webxr:sun" = ${str(`${DATE} ${TIME} KST, altitude ${sunAt.altitudeDeg.toFixed(1)}°, azimuth ${sunAt.azimuthDeg.toFixed(1)}°`)}`,
  '    }',
  ')',
  '',
  'def Xform "World" (',
  '    kind = "assembly"',
  ')',
  '{',
  '    def PhysicsScene "PhysicsScene"',
  '    {',
  '        vector3f physics:gravityDirection = (0, 0, -1)',
  '        float physics:gravityMagnitude = 9.81',
  '    }',
  '',
  '    def Scope "Looks"',
  '    {',
  surfaceLook('terrain'),
  surfaceLook('road'),
  '    }',
  '',
  '    def Xform "Ground"',
  '    {',
  groundMesh('Terrain', ground.terrain, 'terrain'),
  groundMesh('Road', ground.road, 'road'),
  '    }',
  '',
  '    def Xform "Wood"',
  '    {',
  instancers.join('\n'),
  '    }',
  '',
  '    def Xform "Range"',
  '    {',
  targets.join('\n'),
  '    }',
  '',
  '    def Xform "Colliders"',
  '    {',
  '        custom string webxr:note = "The walk mask obstacles of Terrain._buildMask: trunks, rocks, site works, footprints. Invisible; the drawn models above carry no collision."',
  colliders.join('\n'),
  '    }',
  '',
  '    def Xform "Routes"',
  '    {',
  routes.join('\n'),
  '    }',
  '',
  ...(actorPrims.length
    ? [
        '    def Xform "Actors"',
        '    {',
        `        custom string webxr:note = ${str(`The field's moving actors over ${actorRec.durationS} s from t = 0 (tools/actor-tracks.mjs), kinematic: press Play and they drive their recorded tracks. Rest pose only; the gait is not exported.`)}`,
        actorPrims.join('\n'),
        '    }',
        '',
      ]
    : []),
  ...(cameraPrims.length
    ? [
        '    def Xform "Cameras"',
        '    {',
        `        custom string webxr:note = ${str(`The synthetic batch's viewpoints (seed ${viewRec.seed}), one camera per body rig, as the WebXR capture places them. Render at ${CAM_W}x${CAM_H} (the aperture is set for that aspect); tools/isaac/replicator_yangpyeong.py does.`)}`,
        cameraPrims.join('\n'),
        '    }',
        '',
      ]
    : []),
  '    def Scope "Robots"',
  '    {',
  '        custom string webxr:note = "Put robots here (e.g. /World/Robots/QDOG_03) and pass that path to isaac_bridge.py --prim."',
  '    }',
  '',
  '    def Xform "Lights"',
  '    {',
  '        def DistantLight "Sun"',
  '        {',
  '            float inputs:angle = 0.53',
  `            float inputs:intensity = ${sunAt.altitudeDeg > 0 ? 3000 : 0}`,
  '            color3f inputs:color = (1, 0.97, 0.92)',
  `            custom string webxr:sun = ${str(`NOAA position for ${DATE} ${TIME} KST at the site`)}`,
  `            quatf xformOp:orient = ${vec(lightOrient(sunAt.enu))}`,
  '            uniform token[] xformOpOrder = ["xformOp:orient"]',
  '        }',
  '        def DomeLight "Sky"',
  '        {',
  '            float inputs:intensity = 600',
  '            color3f inputs:color = (0.75, 0.85, 1)',
  '        }',
  '    }',
  '}',
  '',
);
await writeFile(join(OUT, 'yangpyeong.usda'), L.join('\n'));
await copyFile(join(SRC, 'CREDITS.md'), join(OUT, 'CREDITS.md')).catch(() => {});

const manifest = {
  stage: 'yangpyeong.usda',
  variant: AS_WEBXR ? 'webxr: station pads levelled and cleared, as the WebXR field draws it' : 'twin',
  frame,
  grid: { source: meta.grid, step: STEP, vertsPerSide: gridN, roadEdgeCellsSplit: splitQuads },
  ground: {
    terrain: { faces: ground.terrain.faces.length / 4, points: ground.terrain.verts.length },
    road: { faces: ground.road.faces.length / 4, points: ground.road.verts.length },
  },
  bounds: { minX: meta.bounds.minX, maxX: meta.bounds.maxX, minZ: meta.bounds.minZ, maxZ: meta.bounds.maxZ },
  instancers: Object.fromEntries([...byModel].map(([id, items]) => [id, { instances: items.length, class: protos[id].cls, heightMeters: protos[id].height, triangles: protos[id].triangles, textures: protos[id].textures, missingTextures: protos[id].missing }])),
  instances: instanceCount,
  colliders: colliders.length,
  rangeTargets: targets.length,
  routes: (meta.routes || []).map((r) => ({ id: r.id, points: r.points.length })),
  skippedModels: Object.fromEntries(skipped),
  cameras: cameraPrims.length ? { count: cameraPrims.length, width: CAM_W, height: CAM_H, seed: viewRec.seed, views: [...new Set(viewRec.cameras.map((c) => c.view))] } : null,
  actors: actorRec ? { hz: actorRec.hz, durationS: actorRec.durationS, endTimeCode: endTime, ids: actorRec.actors.map((a) => a.id) } : null,
  sun: { date: DATE, time: TIME, altitudeDeg: sunAt.altitudeDeg, azimuthDeg: sunAt.azimuthDeg, towardSunEnu: sunAt.enu },
};
await writeFile(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(
  `[export-isaac] ${OUT}\n  ground ${manifest.ground.terrain.faces + manifest.ground.road.faces} quads (${manifest.ground.road.faces} road), ` +
    `${byModel.size} prototypes, ${instanceCount} instances, ${colliders.length} colliders, ${targets.length} range props` +
    (actorRec ? `, ${actorRec.actors.length} actors over ${actorRec.durationS} s` : '') +
    (cameraPrims.length ? `, ${cameraPrims.length} rig cameras` : '') +
    (skipped.size ? `\n  not exported (unshipped models): ${[...skipped].map(([k, v]) => `${k}×${v}`).join(', ')}` : ''),
);
