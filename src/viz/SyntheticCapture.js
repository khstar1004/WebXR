import * as THREE from 'three';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { thermalImage, ironbow, THERMAL_SENSOR } from './Thermal.js';
import { frameDetections, CLASS_FILL } from './Detections.js';

/**
 * Synthetic perception frames off the 양평 twin: RGB, metric depth, semantic
 * class and instance id, from one camera, in one frame, with the intrinsics,
 * the pose in the twin's own metre frame and the conditions that made them.
 *
 * This is the "Synthetic Data (CAM RGB / Depth / Semantic·Instance Label)"
 * item of the Physical AI plan: the field is already measured ground with
 * every tree, rock and site work placed from the twin, so a label here is a
 * fact about the scene graph, not a guess about pixels. The camera panel's
 * feeds are for watching; these are for training.
 *
 * Three extra passes, each a material swap on the same scene and camera:
 *  - RGB: the scene as drawn into a linear half-float target, then the
 *    renderer's own tone mapping and sRGB encode (`OutputPass`) -- three only
 *    tone-maps the canvas, so a plain target would be a different picture.
 *  - depth: view-space distance along -Z, centimetres, packed into two bytes
 *    (0 = no hit; 655 m range, 1 cm steps -- the far corner is 270 m off).
 *  - labels: class id in R, instance id in G/B. Instanced vegetation reads
 *    its slot from a per-instance attribute; every slot names the row of
 *    `terrain.json` it came from (`instance.scatter[].source`), so a tree's
 *    id is the same in every frame and points back to the twin.
 * No MSAA on the label targets, so no pixel is ever a blend of two ids.
 *
 * The flat passes keep what the picture's own materials cut away -- the leaf
 * cards' alpha and the season's leaf thinning -- so a crown is the same shape
 * in the labels, the depth and the RGB. Known gap, stated in every frame's
 * meta: trees are labelled without their wind sway (a few cm at the tips).
 */

/** Fixed class table. Ids are stable across sessions; append, never renumber. */
export const CLASSES = [
  { id: 0, name: 'void', ko: '하늘·없음', color: 0x000000 },
  { id: 1, name: 'terrain', ko: '비포장 지면', color: 0x8c6d46 },
  { id: 2, name: 'road', ko: '도로', color: 0x808080 },
  { id: 3, name: 'tree', ko: '수목', color: 0x2e8b3a },
  { id: 4, name: 'undergrowth', ko: '관목·초본', color: 0x9acd32 },
  { id: 5, name: 'rock', ko: '암석', color: 0x6b6459 },
  { id: 6, name: 'structure', ko: '시설물', color: 0xd2691e },
  { id: 7, name: 'equipment', ko: '스테이션 장비', color: 0x4682b4 },
  { id: 8, name: 'task_object', ko: '과업 물체', color: 0xffd700 },
  { id: 9, name: 'humanoid', ko: '휴머노이드', color: 0xdc143c },
  { id: 10, name: 'operator_hand', ko: '조작자 손', color: 0xff69b4 },
  { id: 11, name: 'backdrop', ko: '외곽 배경(추정)', color: 0x3d4a2f },
  { id: 12, name: 'range_target', ko: '사격 표적', color: 0xff4500 },
  { id: 13, name: 'mud', ko: '진흙', color: 0x5a4632 },
  { id: 14, name: 'snow', ko: '적설', color: 0xe8edf2 },
  { id: 15, name: 'ice', ko: '빙판', color: 0x9fd3e6 },
  { id: 16, name: 'person', ko: '인원', color: 0xff1493 },
  { id: 17, name: 'vehicle', ko: '차량', color: 0x8a2be2 },
  { id: 18, name: 'quadruped_robot', ko: '사족로봇', color: 0x00ced1 },
];
const KIND_CLASS = { broadleaf: 3, conifer: 3, undergrowth: 4, rock: 5, installation: 6 };

/**
 * Where the camera is. `eye` is the operator's head as tracked; the robot
 * rigs put a forward-looking body camera at the platform's own height over
 * the same spot, on the operator's heading -- the view the policy trained on
 * this episode would have had.
 */
export const RIGS = {
  eye: { id: 'eye', ko: '조작자 시점', height: null, pitch: null, fov: null },
  quadruped: { id: 'quadruped', ko: '사족보행 전면 카메라', height: 0.55, pitch: -0.12, fov: 70 },
  humanoid: { id: 'humanoid', ko: '휴머노이드 머리 카메라', height: 1.3, pitch: -0.2, fov: 62 },
  // The manipulator's eye on the object: the operator's hand, looking down the
  // back of it the way the camera panel's wrist feeds do.
  wrist_left: { id: 'wrist_left', ko: '왼손목 카메라', hand: 'left', fov: 78 },
  wrist_right: { id: 'wrist_right', ko: '오른손목 카메라', hand: 'right', fov: 78 },
  // A small UAV holding over the operator, camera straight down: the
  // overhead the console's orthophoto is, from the air at this moment.
  uav: { id: 'uav', ko: 'UAV 하향 카메라', height: 25, pitch: -Math.PI / 2, fov: 70 },
};

/**
 * Stereo RGB-D depth error, the D435-class model the depth channel is noised
 * with: axial RMS error z^2 * subpixel / (fx * baseline), no return past
 * `maxM` or nearer than `minM`, dropout on depth discontinuities (stereo
 * fails at occluding edges) and a small random speckle. Published-figure
 * order of magnitude (Intel RealSense D435: 50 mm baseline, ~0.08 px subpixel
 * at its default preset, 0.3..10 m usable), not a calibration of a unit.
 */
export const DEPTH_SENSOR = { model: 'stereo D435-class', baselineM: 0.05, subpixel: 0.08, minM: 0.3, maxM: 10, edgeJump: 0.08, speckle: 0.01 };

/** mulberry32: a seeded PRNG, so a sample's noise is the same every time it is regenerated. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Clean view depth (cm) to what the stereo sensor would report (cm, 0 = no return). */
export function noisyDepth(depth, width, height, fx, seed, S = DEPTH_SENSOR) {
  const rnd = prng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
  const out = new Uint16Array(depth.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const d = depth[i];
      if (!d) continue;
      const z = d / 100;
      if (z < S.minM || z > S.maxM) continue;
      let edge = false;
      // Four neighbours, inside the image: x +- 1 must not wrap to the next row.
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= depth.length) continue;
        const n = depth[j];
        if (!n || Math.abs(n - d) / d > S.edgeJump) {
          edge = true;
          break;
        }
      }
      if (edge || rnd() < S.speckle) continue;
      const sigma = (z * z * S.subpixel) / (fx * S.baselineM);
      out[i] = Math.max(1, Math.min(65535, Math.round((z + gauss() * sigma) * 100)));
    }
  }
  return out;
}
/** Samples kept in memory before the oldest go; each is ~100-200 kB at 320x200. */
export const BUFFER_MAX = 240;

const DEPTH_VS = /* glsl */ `
  #include <common>
  #include <skinning_pars_vertex>
  varying float vDepth;
  void main() {
    #include <skinbase_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>
    #include <project_vertex>
    vDepth = -mvPosition.z;
  }
`;
const DEPTH_FS = /* glsl */ `
  varying float vDepth;
  void main() {
    float cm = clamp(floor(vDepth * 100.0 + 0.5), 1.0, 65535.0);
    float hi = floor(cm / 256.0);
    float lo = cm - hi * 256.0;
    gl_FragColor = vec4(hi / 255.0, lo / 255.0, 1.0, 1.0);
  }
`;

/**
 * What of a surface's own transparency the flat passes must keep: an
 * alpha-tested texture (leaf cards are mostly air), and the season's leaf
 * thinning (`Terrain`'s clumped discard). Without it the labels and the depth
 * filled whole leaf cards and kept winter crowns the picture had dropped.
 */
function cutOf(mat, leafOn) {
  const m = Array.isArray(mat) ? mat[0] : mat;
  if (!m) return null;
  const map = m.alphaTest > 0 && m.map ? m.map : null;
  const leaf = !!m.userData?.leaf && !!leafOn;
  if (!map && !leaf) return null;
  if (map) map.updateMatrix();
  return { map, test: m.alphaTest || 0.5, leaf, leafOn, key: `${map ? map.uuid : '-'}|${leaf ? 1 : 0}` };
}

const CUT_VS_DECL = 'varying vec2 vCutUv;\nvarying vec3 vLeafCell;\nuniform mat3 uCutUvT;';
const CUT_VS_MAIN = `
        vCutUv = (uCutUvT * vec3(uv, 1.0)).xy;
        #ifdef USE_INSTANCING
        vLeafCell = floor(position * 6.0) + mod(floor(instanceMatrix[3].xyz), 97.0) * 7.0;
        #else
        vLeafCell = floor(position * 6.0);
        #endif`;
const CUT_FS_DECL = 'varying vec2 vCutUv;\nvarying vec3 vLeafCell;\nuniform sampler2D uCutMap;\nuniform float uCutTest;\nuniform float uHasMap;\nuniform float uLeafOn;';
// The same hash and threshold as the picture's leaf shader (Terrain prepareModel).
const CUT_FS_MAIN = `
        if (uHasMap > 0.5 && texture2D(uCutMap, vCutUv).a < uCutTest) discard;
        {
          vec3 hp = fract(vLeafCell * 0.1031);
          hp += dot(hp, hp.zyx + 31.32);
          if (uLeafOn < 0.999 && fract((hp.x + hp.y) * hp.z) > uLeafOn) discard;
        }`;
const cutUniforms = (cut) => ({
  uCutMap: { value: cut?.map || null },
  uCutTest: { value: cut?.test ?? 0.5 },
  uHasMap: { value: cut?.map ? 1 : 0 },
  uCutUvT: { value: cut?.map ? cut.map.matrix : new THREE.Matrix3() },
  uLeafOn: cut?.leaf ? cut.leafOn : { value: 1 },
});

function depthMaterial(cut = null) {
  return new THREE.ShaderMaterial({
    uniforms: cutUniforms(cut),
    vertexShader: DEPTH_VS.replace('varying float vDepth;', `varying float vDepth;\n${cut ? CUT_VS_DECL : ''}`).replace('vDepth = -mvPosition.z;', `vDepth = -mvPosition.z;${cut ? CUT_VS_MAIN : ''}`),
    fragmentShader: DEPTH_FS.replace('varying float vDepth;', `varying float vDepth;\n${cut ? CUT_FS_DECL : ''}`).replace('void main() {', `void main() {${cut ? CUT_FS_MAIN : ''}`),
    side: THREE.DoubleSide,
  });
}

/**
 * One label material per (class, instance) for plain meshes, one per
 * instanced mesh (instance = base + its scatter row), and the terrain's own,
 * which splits road from ground. With `roadMask` that is the twin's own rule
 * at every pixel -- the road bit of the grid node nearest the point
 * (`Heightfield.surfaceAt`) -- rather than the drawn mesh's per-vertex
 * `road` attribute, which samples every second node and blurs the edge
 * (road IoU against the twin's bits 0.89; the Blender check found it).
 */
function labelMaterial({ cls = 0, inst = 0, instanced = false, terrain = false, ground = 1, road = 2, cut = null, roadMask = null }) {
  const mask = terrain && roadMask;
  return new THREE.ShaderMaterial({
    uniforms: {
      uCls: { value: cls },
      uInst: { value: inst },
      ...cutUniforms(cut),
      ...(mask ? { uRoadMask: { value: roadMask.texture }, uRoadMap: { value: roadMask.map }, uGrid: { value: roadMask.grid } } : {}),
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      ${instanced ? 'attribute float instIndex;' : ''}
      ${terrain ? 'attribute float road;' : ''}
      varying float vInst;
      varying float vRoad;
      ${mask ? 'varying vec2 vXZ;' : ''}
      uniform float uInst;
      ${cut ? CUT_VS_DECL : ''}
      void main() {
        #include <skinbase_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        vInst = ${instanced ? 'uInst + instIndex' : 'uInst'};
        vRoad = ${terrain ? 'road' : '0.0'};
        ${mask ? 'vXZ = (modelMatrix * vec4(transformed, 1.0)).xz;' : ''}
        ${cut ? CUT_VS_MAIN : ''}
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uCls;
      varying float vInst;
      varying float vRoad;
      ${mask ? `varying vec2 vXZ;
      uniform sampler2D uRoadMask;
      uniform vec4 uRoadMap;
      uniform float uGrid;` : ''}
      ${cut ? CUT_FS_DECL : ''}
      void main() {
        ${cut ? CUT_FS_MAIN : ''}
        ${mask ? `vec2 node = clamp(floor((vXZ - uRoadMap.xy) * uRoadMap.zw + 0.5), 0.0, uGrid - 1.0);
        float onRoad = texture2D(uRoadMask, (node + 0.5) / uGrid).r;` : `float onRoad = vRoad;`}
        float cls = ${terrain ? `onRoad > 0.5 ? ${road.toFixed(1)} : ${ground.toFixed(1)}` : 'uCls'};
        float id = floor(vInst + 0.5);
        float hi = floor(id / 256.0);
        float lo = id - hi * 256.0;
        gl_FragColor = vec4(cls / 255.0, hi / 255.0, lo / 255.0, 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

const b64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

export class SyntheticCapture {
  /**
   * @param {object} engine
   * @param {object} o
   * @param {object} o.terrain TerrainSite
   * @param {object} o.world interactables (grabbables)
   * @param {object} [o.factory] stations
   * @param {() => object|null} [o.replay] the replay humanoid, read late
   * @param {THREE.Object3D[]} [o.hide] never in any synthetic frame (spatial UI)
   * @param {() => object} [o.context] conditions/sun/episode for the meta
   */
  constructor(engine, { terrain, world, factory = null, replay = () => null, hide = [], context = () => ({}), hands = null, actors = () => null }) {
    this.engine = engine;
    this.actors = actors;
    this.hands = hands;
    this.terrain = terrain;
    this.world = world;
    this.factory = factory;
    this.replay = replay;
    this.hide = hide;
    this.context = context;
    this.count = 0;
    this.last = null;
    /** Automatic capture while an episode records: seconds between samples, 0 = off. */
    this.every = 0;
    /** Vegetation in a sample: 'lod' as the view draws it, or 'full' (every tree detailed, none culled). */
    this.detail = 'lod';
    this.rig = 'eye';
    this.size = [320, 200];
    this.buffer = [];
    this.dropped = 0;
    this._acc = 0;
    this._cam = new THREE.PerspectiveCamera(62, 1.6, 0.05, 520);
    this._depthMat = depthMaterial();
  }

  /**
   * Instance ids for this capture. Instanced scatter gets a stable block per
   * model (base + row, in `terrain.json` order); everything else is numbered
   * after the scatter in scene order. 0 is "no instance".
   */
  _plan() {
    const T = this.terrain;
    const plan = new Map(); // mesh -> {cls, inst, instanced, terrain, mat}
    const table = [];
    let next = 1;
    for (const inst of T._instancers || []) {
      const cls = KIND_CLASS[inst.kind] ?? 6;
      const base = next;
      next += inst.n;
      // id = base + slot; `source[slot]` is the row in terrain.json it came from.
      table.push({ base, count: inst.n, cls, model: inst.id, kind: inst.kind, source: inst.list.map((r) => r[4] ?? null) });
      for (const set of [inst.near, inst.far]) {
        for (const part of set || []) plan.set(part.im, { cls, inst: base, instanced: true });
      }
    }
    const objects = [];
    const claim = (root, cls, label) => {
      if (!root) return;
      const id = next++;
      const p = new THREE.Vector3();
      root.getWorldPosition(p);
      objects.push({ id, cls, label, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) });
      root.traverse((o) => {
        if (o.isMesh && !plan.has(o)) plan.set(o, { cls, inst: id });
      });
    };
    if (T.mesh) plan.set(T.mesh, { terrain: true, inst: 0 });
    if (T.backdrop) plan.set(T.backdrop, { cls: 11, inst: 0 });
    const targets = T.root.getObjectByName('range_targets');
    if (targets) for (const o of targets.children) claim(o, 12, 'range_target');
    claim(T.root.getObjectByName('range_marker'), 12, 'range_marker');
    for (const g of this.world?.grabbables || []) if (g.object?.visible) claim(g.object, 8, g.tag || g.label || 'object');
    // Moving actors: one instance each, with their own class.
    for (const a of this.actors?.()?.actors || []) claim(a.obj, a.obj.userData.actorClass, a.id);
    const robot = this.replay?.();
    if (robot?.group) claim(robot.group, 9, 'replay_humanoid');
    this.engine.scene.traverse((o) => {
      if (/^hand_(left|right)$/.test(o.name) || /forearm/i.test(o.name)) claim(o, 10, o.name);
    });
    for (const st of this.factory?.stations || []) claim(st.group, 7, `station_${st.spec?.id ?? ''}`);
    return { plan, table, objects };
  }

  /**
   * The field's moving actors as yawed world boxes, matched to their instance
   * ids. Each body's own extent is measured once from its geometry (Box3 at
   * the origin, limbs at rest, upright or lying), then placed with the actor's
   * yaw; pitch on a slope is left out, as the twin leaves it.
   */
  _actorBoxes(objects) {
    const out = [];
    const KIND = { person: 'person', quadruped: 'quadruped', vehicle: 'vehicle' };
    this._boxes ??= new Map();
    for (const a of this.actors?.()?.actors || []) {
      const rec = objects.find((o) => o.label === a.id);
      if (!rec || !KIND[a.kind]) continue;
      const key = a.id + (a.down ? '|down' : '');
      let local = this._boxes.get(key);
      if (!local) {
        const o = a.obj;
        const pos = o.position.clone();
        const rot = o.rotation.clone();
        // Limbs at rest: a box measured mid-stride is a different box each time.
        const limbs = [...(o.userData.limbs || []).map((l) => l.j), ...(o.userData.legs || [])];
        const swing = limbs.map((j) => j.rotation.x);
        limbs.forEach((j) => (j.rotation.x = 0));
        o.position.set(0, 0, 0);
        o.rotation.set(a.down ? -Math.PI / 2 : 0, 0, 0, 'YXZ');
        o.updateMatrixWorld(true);
        const b = new THREE.Box3().setFromObject(o);
        limbs.forEach((j, i) => (j.rotation.x = swing[i]));
        o.position.copy(pos);
        o.rotation.copy(rot);
        o.updateMatrixWorld(true);
        local = { size: b.getSize(new THREE.Vector3()), center: b.getCenter(new THREE.Vector3()) };
        this._boxes.set(key, local);
      }
      const c = Math.cos(a.yaw);
      const sn = Math.sin(a.yaw);
      const p = a.obj.position;
      out.push({
        id: a.id,
        kind: KIND[a.kind],
        cls: a.obj.userData.actorClass,
        instance: rec.id,
        box: {
          center: { x: p.x + local.center.x * c + local.center.z * sn, y: p.y + local.center.y, z: p.z - local.center.x * sn + local.center.z * c },
          size: { x: local.size.x, y: local.size.y, z: local.size.z },
          yaw: a.yaw,
        },
      });
    }
    return out;
  }

  /** What every label pass leaves out: UI, overlays, particles, lines. */
  /**
   * The app's diagnostic overlays -- the analysis layer's places and pads,
   * mission-route strips, keep-out rings and signs, the casualty marker. They
   * are the console's drawing on the world, not the world, so neither the
   * picture nor the labels carry them.
   */
  _overlays() {
    const T = this.terrain;
    const out = [];
    if (T._layerGroup?.visible) out.push(T._layerGroup);
    if (T._routeGroup?.visible) out.push(T._routeGroup);
    const zones = this.engine.scene.getObjectByName('keepout_zones');
    if (zones?.visible) out.push(zones);
    const memory = this.engine.scene.getObjectByName('detection_memory');
    if (memory?.visible) out.push(memory);
    for (const o of T.billboards || []) if (o.visible) out.push(o);
    return out;
  }

  _hidden() {
    const out = [];
    const T = this.terrain;
    for (const o of this.hide) if (o?.visible) out.push(o);
    out.push(...this._overlays());
    this.engine.scene.traverse((o) => {
      // The sky dome is a mesh, but it is the absence of a surface: void in
      // the labels and no hit in the depth.
      if (o.visible && (o.isPoints || o.isLine || o.isSprite || o.name === 'sky')) out.push(o);
    });
    return out;
  }

  /**
   * Capture one synthetic frame from `camera` (default: the operator's eye).
   * @returns {object} the sample: meta plus base64 payloads
   */
  capture({ width = 640, height = 400, camera = null, rig = 'eye', detail = this.detail } = {}) {
    const E = this.engine;
    const r = E.renderer;
    const scene = E.scene;
    const src = camera || (rig !== 'eye' ? this.rigCamera(rig) : E.camera);
    // A wrist rig with no tracked hand has no view to give.
    if (!src) return null;
    src.updateWorldMatrix(true, false);
    const cam = new THREE.PerspectiveCamera(src.fov || 70, width / height, Math.max(0.05, src.near || 0.05), Math.max(src.far || 520, 520));
    src.getWorldPosition(cam.position);
    src.getWorldQuaternion(cam.quaternion);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    // The wood as seen from this camera, not from wherever the last LOD tick
    // put the head: after a jump the instances could still be 150 m behind.
    // `detail: 'full'` draws every tree with its detailed model and none culled
    // for this frame only (the batch uses it; a headset keeps its budget).
    const full = detail === 'full';
    const regrown = this.terrain?.refreshVegetation?.(cam.position, { full });

    const xrWas = r.xr.enabled;
    r.xr.enabled = false;
    const prevTarget = r.getRenderTarget();
    const shadowsWere = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    const prevClear = r.getClearColor(new THREE.Color());
    const prevAlpha = r.getClearAlpha();

    const hdrRT = new THREE.WebGLRenderTarget(width, height, { depthBuffer: true, samples: 4, type: THREE.HalfFloatType });
    const rgbRT = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false });
    rgbRT.texture.colorSpace = THREE.NoColorSpace;
    const rawRT = new THREE.WebGLRenderTarget(width, height, { depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    rawRT.texture.colorSpace = THREE.NoColorSpace;
    const read = (rt) => {
      const px = new Uint8Array(width * height * 4);
      r.readRenderTargetPixels(rt, 0, 0, width, height, px);
      return px;
    };

    // RGB, as the operator sees it but without the console floating in it.
    // ...nor the analysis overlays, and not the layer's tint on the ground.
    const ui = [...this.hide.filter((o) => o?.visible), ...this._overlays()];
    for (const o of ui) o.visible = false;
    const tint = this.terrain._layerUniforms?.uLayerK;
    const tintWas = tint?.value ?? 0;
    if (tint) tint.value = 0;
    r.setRenderTarget(hdrRT);
    // Instances that were just given to the near/far sets are left out of
    // the first draw that uses their new buffers (seen under SwiftShader:
    // the first capture after a jump had the tree and the rock in its labels
    // and not in its RGB; the second had both). One discarded draw first.
    if (regrown) {
      r.clear();
      r.render(scene, cam);
    }
    r.clear();
    r.render(scene, cam);
    this._out ||= new OutputPass();
    this._out.render(r, rgbRT, hdrRT);
    const rgb = read(rgbRT);
    for (const o of ui) o.visible = true;
    if (tint) tint.value = tintWas;

    // Label passes: no fog, no background, no particles, flat materials.
    const hidden = this._hidden();
    for (const o of hidden) o.visible = false;
    const fog = scene.fog;
    const bg = scene.background;
    scene.fog = null;
    scene.background = null;
    r.setClearColor(0x000000, 0);

    const leafOn = this.terrain._leafOn;
    const depthMats = new Map();
    const dSwap = [];
    scene.traverse((o) => {
      if (!o.isMesh) return;
      const cut = cutOf(o.material, leafOn);
      let m = this._depthMat;
      if (cut) {
        m = depthMats.get(cut.key);
        if (!m) depthMats.set(cut.key, (m = depthMaterial(cut)));
      }
      dSwap.push([o, o.material]);
      o.material = m;
    });
    r.setRenderTarget(rawRT);
    r.clear();
    r.render(scene, cam);
    const depthPx = read(rawRT);
    for (const [o, m] of dSwap) o.material = m;
    for (const m of depthMats.values()) m.dispose();

    const { plan, table, objects } = this._plan();
    // The ground class is the site's own surface rule: snow, ice, mud or bare.
    const tw = this.terrain.weather || {};
    const ground = tw.icy ? 15 : (tw.snowCover || 0) >= 0.35 ? 14 : (tw.wet ?? 0) >= 1 ? 13 : 1;
    const road = tw.icy ? 15 : (tw.snowCover || 0) >= 0.7 ? 14 : 2;
    const swapped = [];
    const mats = new Map();
    const voidMat = labelMaterial({ cls: 0 });
    scene.traverse((o) => {
      if (!o.isMesh) return;
      const p = plan.get(o);
      const cut = cutOf(o.material, leafOn);
      let m;
      if (!p) {
        const key = `equip|${cut?.key ?? ''}`;
        m = mats.get(key);
        if (!m) mats.set(key, (m = labelMaterial({ cls: 7, cut })));
      } else {
        const key = p.terrain ? `terrain|${ground}|${road}` : `${p.cls}|${p.inst}|${!!p.instanced}|${cut?.key ?? ''}`;
        m = mats.get(key);
        if (!m) mats.set(key, (m = labelMaterial({ ...p, ground, road, cut, roadMask: p.terrain ? this._roadMask() : null })));
      }
      if (o.isInstancedMesh && !o.geometry.getAttribute('instIndex')) m = voidMat;
      swapped.push([o, o.material]);
      o.material = m;
    });
    r.setRenderTarget(rawRT);
    r.clear();
    r.render(scene, cam);
    const labelPx = read(rawRT);
    for (const [o, m] of swapped) o.material = m;
    for (const m of mats.values()) m.dispose();
    voidMat.dispose();

    scene.fog = fog;
    scene.background = bg;
    for (const o of hidden) o.visible = true;
    r.setClearColor(prevClear, prevAlpha);
    r.setRenderTarget(prevTarget);
    r.shadowMap.autoUpdate = shadowsWere;
    r.xr.enabled = xrWas;
    // Back to the frame budget around the operator.
    if (full) this.terrain.refreshVegetation(E.camera.getWorldPosition(new THREE.Vector3()));
    hdrRT.dispose();
    rgbRT.dispose();
    rawRT.dispose();

    // Unpack, flipping GL's bottom-up rows to image order.
    const N = width * height;
    const depth = new Uint16Array(N);
    const cls = new Uint8Array(N);
    const inst = new Uint16Array(N);
    const hist = new Array(CLASSES.length).fill(0);
    const seen = new Set();
    let valid = 0;
    let dMin = Infinity;
    let dMax = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const s = ((height - 1 - y) * width + x) * 4;
        const d = y * width + x;
        if (depthPx[s + 2] > 127) {
          const cm = depthPx[s] * 256 + depthPx[s + 1];
          depth[d] = cm;
          valid++;
          if (cm < dMin) dMin = cm;
          if (cm > dMax) dMax = cm;
        }
        const c = labelPx[s + 3] > 127 ? labelPx[s] : 0;
        cls[d] = c;
        const id = labelPx[s + 1] * 256 + labelPx[s + 2];
        inst[d] = c ? id : 0;
        if (c < hist.length) hist[c]++;
        if (c && id) seen.add(id);
      }
    }

    const fy = height / 2 / Math.tan((cam.fov * Math.PI) / 360);
    const seed = (Date.now() ^ (this.count * 2654435761)) >>> 0;
    const noisy = noisyDepth(depth, width, height, fy, seed);
    // LWIR from the same labels and depth, under the field's air, sun and sky.
    const T = this.terrain;
    const sun = T.sun;
    const thermEnv = {
      airC: tw.temperatureC ?? T.season?.temperatureC ?? 15,
      sunAltDeg: sun?.altitudeDeg ?? 30,
      sunDir: sun?.direction ?? [0, 1, 0],
      cloud: T.cloudCover ?? 0.5,
      snowCover: tw.snowCover || 0,
      wet: tw.wet || 0,
      visibilityM: tw.visibility || 400,
    };
    const thermal = thermalImage(
      { cls, inst, depth, width, height, fx: fy, fy, cx: width / 2, cy: height / 2, position: cam.position.toArray(), quaternion: cam.quaternion.toArray() },
      thermEnv,
      { normalAt: (x, z) => T.field.normal(x, z), seed: seed ^ 0x9e3779b9 },
    );
    let noisyValid = 0;
    for (let i = 0; i < N; i++) if (noisy[i]) noisyValid++;
    const meta = {
      id: `yp-synth-${Date.now().toString(36)}-${++this.count}`,
      site: this.terrain.spec.id,
      frame: 'mapled',
      width,
      height,
      vegetation_detail: full ? 'full' : 'lod',
      camera: {
        model: 'pinhole',
        convention: 'OpenGL (-Z forward, +Y up, +X right); pose is camera-to-world',
        fx: +fy.toFixed(3),
        fy: +fy.toFixed(3),
        cx: width / 2,
        cy: height / 2,
        near_m: cam.near,
        far_m: cam.far,
        position: cam.position.toArray().map((v) => +v.toFixed(4)),
        quaternion: cam.quaternion.toArray().map((v) => +v.toFixed(6)),
      },
      depth: { encoding: 'uint16 little-endian, centimetres along -Z (view depth), 0 = no hit', valid_px: valid, min_m: valid ? dMin / 100 : null, max_m: valid ? dMax / 100 : null },
      depth_noisy: { ...DEPTH_SENSOR, seed, valid_px: noisyValid, encoding: 'as depth; 0 = no return (range, edge, speckle)' },
      thermal: {
        ...THERMAL_SENSOR,
        model: 'per-class surface temperature from air, sun, sky and aspect; path attenuation to air; an engineering approximation, not radiometric',
        air_c: Math.round(thermEnv.airC * 10) / 10,
        min_c: Math.round(thermal.minC * 10) / 10,
        max_c: Math.round(thermal.maxC * 10) / 10,
        mean_c_by_class: Object.fromEntries(Object.entries(thermal.byClass).map(([k, v]) => [CLASSES[k]?.name ?? k, v])),
      },
      semantic: { encoding: 'uint8 class id per pixel (CLASSES)', classes: CLASSES.map(({ id, name, ko }) => ({ id, name, ko })), histogram: Object.fromEntries(CLASSES.map((c) => [c.name, hist[c.id]])) },
      instance: {
        encoding: 'uint16 little-endian instance id per pixel, 0 = none',
        scatter: table, // id = base + slot; source[slot] = 'rows:i' | 'installations:i' | 'footprints:ID' | 'trunks:ID'
        objects,
        visible_ids: seen.size,
      },
      context: this.context(),
      notes: ['tree crowns are labelled without wind sway (few cm at the tips)'],
    };
    // Detection labels for the moving actors (`Detections.js`, the twin's
    // detection projection): cuboid and boxes projected through this camera,
    // what the instance mask saw, and the detector's report.
    meta.detections = {
      model: 'cuboid projected through this camera (ground truth); visibility = visible px / class fill of the projected cuboid; detector score and one seeded box wobble per the twin (detection-projection.ts)',
      box_order: '[x, y, width, height] px, image top-left origin',
      class_fill: CLASS_FILL,
      objects: frameDetections(this._actorBoxes(objects), {
        viewProjection: new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements,
        width,
        height,
        inst,
        linkQuality: this.terrain?.analysis?.linkToRelay?.(cam.position.x, cam.position.z)?.quality ?? 100,
        frameIndex: this.count,
      }),
    };

    // A palette preview of the labels and a turbo-ish preview of the depth,
    // so a person can look at the sample without tooling.
    const rgbImg = new Uint8ClampedArray(N * 4);
    const semImg = new Uint8ClampedArray(N * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const s = ((height - 1 - y) * width + x) * 4;
        const d = (y * width + x) * 4;
        rgbImg[d] = rgb[s];
        rgbImg[d + 1] = rgb[s + 1];
        rgbImg[d + 2] = rgb[s + 2];
        rgbImg[d + 3] = 255;
        const col = CLASSES[cls[y * width + x]]?.color ?? 0;
        semImg[d] = (col >> 16) & 255;
        semImg[d + 1] = (col >> 8) & 255;
        semImg[d + 2] = col & 255;
        semImg[d + 3] = 255;
      }
    }
    const png = (data) => {
      if (typeof document === 'undefined') return null;
      const cv = document.createElement('canvas');
      cv.width = width;
      cv.height = height;
      cv.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
      return cv.toDataURL('image/png');
    };
    const sample = {
      meta,
      rgb_png: png(rgbImg),
      semantic_preview_png: png(semImg),
      depth_cm_u16_b64: b64(new Uint8Array(depth.buffer)),
      depth_noisy_cm_u16_b64: b64(new Uint8Array(noisy.buffer)),
      thermal_ck_u16_b64: b64(new Uint8Array(thermal.cK.buffer)),
      thermal_preview_png: (() => {
        const img = new Uint8ClampedArray(N * 4);
        const lo = thermal.minC;
        const span = Math.max(1, thermal.maxC - lo);
        for (let i = 0; i < N; i++) {
          const c = ironbow((thermal.cK[i] / 100 - 273.15 - lo) / span);
          img[i * 4] = c[0];
          img[i * 4 + 1] = c[1];
          img[i * 4 + 2] = c[2];
          img[i * 4 + 3] = 255;
        }
        return png(img);
      })(),
      class_u8_b64: b64(cls),
      instance_u16_b64: b64(new Uint8Array(inst.buffer)),
    };
    this.last = { meta, depth, noisy, cls, inst, thermal: thermal.cK };
    return sample;
  }

  /**
   * The twin's road bits as a texture, one texel per grid node, for the
   * terrain's label pass (see `labelMaterial`). Built once.
   */
  _roadMask() {
    if (this._roadMaskCache !== undefined) return this._roadMaskCache;
    const f = this.terrain?.field;
    if (!f?.bits) return (this._roadMaskCache = null);
    const g = f.grid;
    const data = new Uint8Array(g * g);
    for (let i = 0; i < g * g; i++) data[i] = (f.bits[i >> 3] >> (i & 7)) & 1 ? 255 : 0;
    const texture = new THREE.DataTexture(data, g, g, THREE.RedFormat, THREE.UnsignedByteType);
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    const b = f.bounds;
    return (this._roadMaskCache = { texture, grid: g, map: new THREE.Vector4(b.minX, b.minZ, (g - 1) / (b.maxX - b.minX), (g - 1) / (b.maxZ - b.minZ)) });
  }

  /** A body camera at the rig's height over the operator's spot and heading. */
  rigCamera(id) {
    const R = RIGS[id] || RIGS.eye;
    const E = this.engine;
    const cam = this._cam;
    if (R.hand) {
      const H = this.hands;
      const h = E.mode === 'xr' ? H?.xrHands?.find((x) => x.id === R.hand && x.active) : H?.desktopHand;
      if (!h?.active) return null;
      cam.position.copy(h.position);
      cam.quaternion.copy(h.quaternion);
      cam.rotateX(-0.9);
      cam.translateZ(0.06);
      cam.fov = R.fov;
      cam.updateMatrixWorld(true);
      return cam;
    }
    E.camera.updateWorldMatrix(true, false);
    E.camera.getWorldPosition(cam.position);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(E.camera.getWorldQuaternion(new THREE.Quaternion()));
    const yaw = Math.atan2(-fwd.x, -fwd.z);
    cam.position.y = this.terrain.groundY(cam.position.x, cam.position.z) + R.height;
    cam.rotation.set(R.pitch, yaw, 0, 'YXZ');
    cam.fov = R.fov;
    cam.updateMatrixWorld(true);
    return cam;
  }

  /**
   * Called every frame. While the logger records and `every` > 0, take one
   * sample per period and file it against the episode at the logger's clock,
   * so sample `ts` lines up with frame `ts` in the same episode.
   * @param {number} dt
   * @param {{recording:boolean, t:number, episode:object|null, event:Function}} logger
   */
  update(dt, logger) {
    if (!this.every || !logger?.recording) {
      this._acc = this.every;
      return null;
    }
    this._acc += dt;
    if (this._acc < this.every) return null;
    this._acc = 0;
    const sample = this.capture({ width: this.size[0], height: this.size[1], rig: this.rig });
    if (!sample) return null;
    sample.meta.episode = logger.episode?.id ?? null;
    sample.meta.ts = Math.round(logger.t * 1e4) / 1e4;
    sample.meta.rig = this.rig;
    this.buffer.push(sample);
    if (this.buffer.length > BUFFER_MAX) {
      this.buffer.shift();
      this.dropped++;
    }
    logger.event('synthetic_frame', { id: sample.meta.id, ts: sample.meta.ts, rig: this.rig, instances: sample.meta.instance.visible_ids });
    return sample;
  }

  /** The automatic samples as one JSONL file: a header line, then one sample per line. */
  exportJSONL() {
    const head = {
      t: 'synthetic_set',
      site: this.terrain.spec.id,
      frame: 'mapled',
      classes: CLASSES.map(({ id, name, ko }) => ({ id, name, ko })),
      rigs: Object.values(RIGS),
      samples: this.buffer.length,
      dropped: this.dropped,
      episodes: [...new Set(this.buffer.map((x) => x.meta.episode))],
    };
    return [JSON.stringify(head), ...this.buffer.map((x) => JSON.stringify({ t: 'synthetic', ...x }))].join('\n');
  }

  downloadSet() {
    if (!this.buffer.length) return 0;
    const blob = new Blob([this.exportJSONL()], { type: 'application/x-ndjson' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `yp-synthetic-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return this.buffer.length;
  }

  /** Capture and hand the sample to the browser as one JSON file. */
  download(opts = {}) {
    const sample = this.capture({ rig: this.rig, ...opts });
    if (!sample) return null;
    const blob = new Blob([JSON.stringify(sample)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${sample.meta.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return sample.meta;
  }
}
